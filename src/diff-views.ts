/**
 * @module diff-views
 * @description The two Markdown Reading Views of a diff, kept together.
 *
 * - Finds the two sides: VS Code does not tell a custom editor that it is a side of a diff, but
 *   only a diff shows two of them at once in one editor group
 * - Sends each side its changes after every render (marked by diff-marks.ts)
 * - Opens the diff at its first change, as a text diff does
 * - Opens the diffs of Reading Views again after a window reload, which VS Code does not restore
 * - Switches the diff in front between the text diff and the Reading Views, and names its tab
 * - Passes a scroll of one side on to the corresponding line of the other
 * - Selects the editor group when a side is clicked, which VS Code does not do for a webview
 *   beside another one in the same tab
 */
import * as vscode from 'vscode';
import { diffLines, mapLine, type LineDiff, type LineKnots } from './diff-lines.js';

/** A Markdown Reading View that may be a side of a diff. */
export interface DiffView {
    /** The panel VS Code handed over. */
    panel: vscode.WebviewPanel;
    /** The document of the panel. */
    uri: vscode.Uri;
    /** Source text the page shows, or null when it shows none. */
    renderedText(): string | null;
}

/** The two sides of an open diff. */
interface DiffPair {
    left: DiffView;
    right: DiffView;
    /** Corresponding lines of the texts last compared, or null before both sides are rendered. */
    knots: LineKnots | null;
    /** Whether the right side has shown the first change, which a diff opens at. */
    revealed: boolean;
    /** Name of the tab. */
    label: string;
}

/** A diff of Reading Views as remembered for the next start of the window. */
interface SavedDiff { label: string; left: string; right: string }

/** Workspace state the open diffs are remembered in. */
const SAVED_DIFFS_KEY = 'openDiffs';

/** VS Code's `EditorActivation.PRESERVE`: an editor opened in another group leaves the active group as it is. */
const PRESERVE_ACTIVE_GROUP = 3;

/** Characters of a commit hash the name of a tab has at least. */
const SHORT_REF_LENGTH = 7;

/** Wait (ms) before looking for the sides: the panels of one tab are created and shown one by one. */
const PAIR_DELAY_MS = 50;

/** Messages the page of a side posts to its diff. */
const DIFF_MESSAGES = new Set(['diffScroll', 'diffFocused', 'diffRevealed']);

/** Commands selecting the editor group at a view column (1 to 8). */
const FOCUS_GROUP_COMMANDS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth']
    .map(name => `workbench.action.focus${name}EditorGroup`);

/** Open views in the order VS Code opened them. */
const views = new Set<DiffView>();
/** The pair of each view that is a side of a diff. */
const pairs = new Map<DiffView, DiffPair>();
let pairTimer: ReturnType<typeof setTimeout> | null = null;
/** Diffs whose left and right document are known, as {@link sidesKey}. */
const knownSides = new Set<string>();
/** Where the open diffs are remembered; null until {@link restoreDiffs} is done, and where it cannot open them. */
let savedDiffs: vscode.Memento | null = null;

/**
 * Add a view while its panel is open.
 *
 * @param view - The view.
 */
export function trackDiffView(view: DiffView): void {
    views.add(view);
    const viewState = view.panel.onDidChangeViewState(schedulePairing);
    view.panel.onDidDispose(() => {
        viewState.dispose();
        views.delete(view);
        const pair = pairs.get(view);
        if (pair) unpair(pair);
        saveDiffs();
    });
    schedulePairing();
}

/** Look for the sides of the open diffs once the panels have settled. */
function schedulePairing(): void {
    if (pairTimer) clearTimeout(pairTimer);
    pairTimer = setTimeout(() => {
        pairTimer = null;
        updatePairs();
    }, PAIR_DELAY_MS);
}

/** Pair the two views shown at once in an editor group, and separate those no longer shown together. */
function updatePairs(): void {
    const shown = new Map<vscode.ViewColumn, DiffView[]>();
    for (const view of views) {
        const column = view.panel.viewColumn;
        if (!view.panel.visible || column === undefined) continue;
        shown.set(column, [...shown.get(column) ?? [], view]);
    }
    for (const [first, second, ...others] of shown.values()) {
        // The same document twice is a split editor, not a diff.
        const isDiff = second !== undefined && others.length === 0 && first.uri.toString() !== second.uri.toString();
        const current = pairs.get(first);
        if (isDiff && current && current === pairs.get(second)) continue;
        for (const view of [first, second, ...others]) {
            const pair = view && pairs.get(view);
            if (pair) unpair(pair);
        }
        if (!isDiff) continue;
        const label = tabLabelIn(first.panel.viewColumn);
        const [left, right] = inOrder(first, second, label);
        const pair: DiffPair = { left, right, knots: null, revealed: false, label };
        pairs.set(left, pair);
        pairs.set(right, pair);
        comparePair(pair);
    }
    for (const view of views) if (!pairs.has(view)) tellNotInDiff(view);
    saveDiffs();
}

/** Name of the active tab of an editor group. */
function tabLabelIn(column: vscode.ViewColumn | undefined): string {
    return vscode.window.tabGroups.all.find(group => group.viewColumn === column)?.activeTab?.label ?? '';
}

/** Open tabs that may be a diff of Reading Views: VS Code gives an extension no input for one. */
function diffTabs(): vscode.Tab[] {
    return vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input === undefined);
}

/** Remember the open diffs for the next start of the window. */
function saveDiffs(): void {
    if (!savedDiffs) return;
    const shown: SavedDiff[] = [...new Set(pairs.values())]
        .map(({ label, left, right }) => ({ label, left: left.uri.toString(), right: right.uri.toString() }));
    // A restored tab has no views until it comes to the front.
    const open = new Set(diffTabs().map(tab => tab.label));
    const saved = savedDiffs.get<SavedDiff[]>(SAVED_DIFFS_KEY, []);
    const waiting = saved.filter(diff => open.has(diff.label) && !shown.some(({ left, right }) => left === diff.left && right === diff.right));
    const next = [...shown, ...waiting];
    if (JSON.stringify(next) !== JSON.stringify(saved)) void savedDiffs.update(SAVED_DIFFS_KEY, next);
}

/**
 * Open the diffs of Reading Views that were open when the window closed. VS Code restores their
 * tabs, but forgets the editor of a diff and replaces it with another one, after waiting for both
 * documents. The tabs are found by their names and opened again at their places.
 *
 * @param state - Workspace state the diffs are remembered in.
 * @param viewType - View type of the Markdown Reading View.
 */
export async function restoreDiffs(state: vscode.Memento, viewType: string): Promise<void> {
    const saved = [...state.get<SavedDiff[]>(SAVED_DIFFS_KEY, [])];
    const reopen = async (tab: vscode.Tab): Promise<void> => {
        const index = saved.findIndex(diff => diff.label === tab.label);
        if (index < 0 || tab.isDirty) return;
        const [{ label, left, right }] = saved.splice(index, 1);
        keepSides(left, right);
        const { isActive, group } = tab;
        // In place, the tab in front keeps its name and has no second tab beside it while it waits.
        if (isActive && group.isActive) await vscode.commands.executeCommand('reopenActiveEditorWith', viewType);
        else await replaceDiffTab(tab, [vscode.Uri.parse(left), vscode.Uri.parse(right)], label, viewType);
        if (isActive) closeLeftoverViews([left, right], group.viewColumn);
    };
    const tabs = diffTabs();
    // A tab behind loads nothing yet; those in front wait for their documents, the active one first:
    // its command takes the active editor.
    for (const tab of tabs.filter(({ isActive }) => !isActive)) await Promise.allSettled([reopen(tab)]);
    const inFront = tabs.filter(({ isActive }) => isActive).sort((a, b) => Number(b.group.isActive) - Number(a.group.isActive));
    await Promise.allSettled(inFront.map(reopen));
    savedDiffs = state;
    saveDiffs();
}

/**
 * Close the views of a replaced diff that VS Code leaves behind: a tab closed while it waits for
 * a document still gets a view for it, which is never closed and counts as shown in its group.
 * The view of the new diff is the last one of each document.
 */
function closeLeftoverViews(documents: string[], column: vscode.ViewColumn): void {
    for (const document of documents) {
        const shown = [...views].filter(({ panel, uri }) => panel.visible && panel.viewColumn === column && uri.toString() === document);
        for (const view of shown.slice(0, -1)) view.panel.dispose();
    }
    schedulePairing();
}

/** Revision a `git:` document is of (empty or `~` for the index), or null for any other document. */
function refOf(uri: vscode.Uri): string | null {
    if (uri.scheme !== 'git') return null;
    try {
        const { ref } = JSON.parse(uri.query) as { ref?: unknown };
        return typeof ref === 'string' ? ref : null;
    } catch {
        return null;
    }
}

/** How late a document is in the history: a commit, then the index, then the working tree. */
function age(uri: vscode.Uri): number {
    if (uri.scheme === 'file') return 2;
    const ref = refOf(uri);
    return ref === '' || ref === '~' ? 1 : 0;
}

/**
 * Whether a commit is the left side of its diff with another one: an ancestor written from the
 * other (`abc^`), or named first in the tab (`a.md (abc1234) ↔ a.md (def5678)`).
 *
 * @returns Null when neither tells.
 */
function isLeftCommit(ref: string | null, other: string | null, label: string): boolean | null {
    if (!ref || !other) return null;
    const isAncestor = (a: string, b: string): boolean => a.startsWith(b) && /^[\^~]\d*$/.test(a.slice(b.length));
    if (isAncestor(ref, other)) return true;
    if (isAncestor(other, ref)) return false;
    const [at, otherAt] = [ref, other].map(name => label.indexOf(name.slice(0, SHORT_REF_LENGTH)));
    return at < 0 || otherAt < 0 || at === otherAt ? null : at < otherAt;
}

/** Key of a diff with its left and its right document. */
function sidesKey(left: string, right: string): string {
    return `${left}\n${right}`;
}

/** Keep which document of a diff is on which side. */
function keepSides(left: string, right: string): void {
    knownSides.delete(sidesKey(right, left));
    knownSides.add(sidesKey(left, right));
}

/**
 * The left and the right side of two views given in the order they opened. The left side opens
 * first, unless its document takes longer to load: a known diff, the history and the name of
 * the tab tell better.
 */
function inOrder(first: DiffView, second: DiffView, label: string): [DiffView, DiffView] {
    const [one, other] = [first.uri.toString(), second.uri.toString()];
    if (knownSides.has(sidesKey(one, other))) return [first, second];
    if (knownSides.has(sidesKey(other, one))) return [second, first];
    const difference = age(first.uri) - age(second.uri);
    if (difference !== 0) return difference > 0 ? [second, first] : [first, second];
    return isLeftCommit(refOf(first.uri), refOf(second.uri), label) === false ? [second, first] : [first, second];
}

/** Separate the sides of a diff and remove the marks of the one still open. */
function unpair(pair: DiffPair): void {
    for (const view of [pair.left, pair.right]) {
        pairs.delete(view);
        if (views.has(view)) void view.panel.webview.postMessage({ type: 'setDiff', side: null });
    }
}

/** Compare the texts the two sides show and send each side its changes. */
function comparePair(pair: DiffPair): void {
    const left = pair.left.renderedText();
    const right = pair.right.renderedText();
    if (left === null || right === null) return;
    const diff = diffLines(left, right);
    pair.knots = diff.knots;
    void pair.left.panel.webview.postMessage({ type: 'setDiff', side: 'left', changes: diff.left });
    // Where the removed lines were, for the strip that shows the changes of both sides (diff-overview.ts).
    const removed = diff.left.changed.map(({ line }) => [mapLine(diff.knots, line, 'left'), mapLine(diff.knots, line + 1, 'left')]);
    void pair.right.panel.webview.postMessage({ type: 'setDiff', side: 'right', changes: diff.right, removed, revealLine: pair.revealed ? null : firstChange(diff) });
}

/** Line of the right side the first change of a diff is at, or null when nothing changed. */
function firstChange({ left, right, knots }: LineDiff): number | null {
    const lines: number[] = [];
    if (right.changed.length) lines.push(right.changed[0].line);
    if (left.changed.length) lines.push(mapLine(knots, left.changed[0].line, 'left'));
    return lines.length ? Math.min(...lines) : null;
}

/** The view shown in a panel, if any. */
function viewOf(panel: vscode.WebviewPanel): DiffView | undefined {
    for (const view of views) if (view.panel === panel) return view;
    return undefined;
}

/**
 * Compare a diff again after one of its sides was rendered or its page was loaded.
 *
 * @param panel - Panel that was rendered; one that is not a side of a diff is ignored.
 */
export function diffViewRendered(panel: vscode.WebviewPanel): void {
    const view = viewOf(panel);
    const pair = view && pairs.get(view);
    if (pair) comparePair(pair);
    else if (view && !pairTimer) tellNotInDiff(view);
}

/** Let the page of a view that is not a side of a diff show its scrollbar, which it keeps out of sight until then. */
function tellNotInDiff(view: DiffView): void {
    void view.panel.webview.postMessage({ type: 'notInDiff' });
}

/**
 * Select the editor group of a diff with the clicked side in focus: selecting the group alone
 * may put the focus in the other side.
 *
 * @param groupCommand - Command selecting the group.
 * @param isLeft - Whether the left side was clicked.
 */
async function focusSide(groupCommand: string, isLeft: boolean): Promise<void> {
    await vscode.commands.executeCommand(groupCommand);
    await vscode.commands.executeCommand(`workbench.action.focus${isLeft ? 'First' : 'Second'}SideEditor`);
}

/**
 * Handle a message the page of a side posts to its diff.
 *
 * @param panel - Panel whose page posted the message.
 * @param message - The message.
 * @returns True when the message is one of a diff.
 */
export function handleDiffMessage(panel: vscode.WebviewPanel, message: { type?: string; line?: unknown }): boolean {
    if (!DIFF_MESSAGES.has(message.type ?? '')) return false;
    const view = viewOf(panel);
    const pair = view && pairs.get(view);
    if (!pair) return true;
    if (message.type === 'diffFocused') {
        const column = panel.viewColumn;
        if (column === undefined || column === vscode.window.tabGroups.activeTabGroup.viewColumn) return true;
        const command = FOCUS_GROUP_COMMANDS[column - 1];
        if (command) void focusSide(command, view === pair.left);
    } else if (message.type === 'diffRevealed') {
        pair.revealed = true;
    } else if (typeof message.line === 'number' && pair.knots) {
        const from = view === pair.left ? 'left' : 'right';
        const other = view === pair.left ? pair.right : pair.left;
        void other.panel.webview.postMessage({ type: 'diffScrollTo', line: mapLine(pair.knots, message.line, from) });
    }
    return true;
}

/**
 * The webview of the other side of a diff.
 *
 * @param webview - Webview of one side.
 * @returns Undefined for a webview that is not a side of a diff.
 */
export function otherSideOf(webview: vscode.Webview): vscode.Webview | undefined {
    for (const { left, right } of pairs.values()) {
        if (left.panel.webview === webview) return right.panel.webview;
        if (right.panel.webview === webview) return left.panel.webview;
    }
    return undefined;
}

/** The diff of Reading Views in front, found by its group: VS Code may report neither side as active. */
function pairInFront(): DiffPair | undefined {
    const column = vscode.window.tabGroups.activeTabGroup.viewColumn;
    return [...pairs.values()].find(({ right: { panel } }) => panel.visible && panel.viewColumn === column);
}

/** The left and the right document of the diff in front, shown as text or in two Reading Views. */
function activeDiffDocuments(): [vscode.Uri, vscode.Uri] | undefined {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (input instanceof vscode.TabInputTextDiff) {
        keepSides(input.original.toString(), input.modified.toString());
        return [input.original, input.modified];
    }
    const pair = pairInFront();
    return pair && [pair.left.uri, pair.right.uri];
}

/**
 * Whether a diff shown in two Reading Views is in front.
 *
 * @returns True while it is the active editor of the active group.
 */
export function isDiffOfReadingViewsActive(): boolean {
    return pairInFront() !== undefined;
}

/**
 * Switch the diff in front to another editor. The name of its tab ends with "[Reading View]"
 * while it shows Reading Views. The name of an open diff cannot change, so the diff is opened
 * again at the place of its tab, with VS Code's own command behind `vscode.diff`, which also takes
 * the editor. When that fails, or the tab has unsaved changes or is pinned, the tab
 * switches in place and keeps its name.
 *
 * @param viewType - View type of the Reading View, or `default` for the text diff.
 */
export async function switchActiveDiff(viewType: string): Promise<void> {
    const group = vscode.window.tabGroups.activeTabGroup;
    const tab = group.activeTab;
    const documents = activeDiffDocuments();
    if (tab && documents && !tab.isDirty && !tab.isPinned) {
        const suffix = ` ${vscode.l10n.t('[Reading View]')}`;
        const name = tab.label.endsWith(suffix) ? tab.label.slice(0, -suffix.length) : tab.label;
        const label = viewType === 'default' ? name : name + suffix;
        if (label !== tab.label && await replaceDiffTab(tab, documents, label, viewType)) return;
    }
    await vscode.commands.executeCommand('reopenActiveEditorWith', viewType);
}

/**
 * Open a diff with a given name and editor in place of a tab.
 *
 * @returns False when VS Code cannot open it.
 */
async function replaceDiffTab(tab: vscode.Tab, [left, right]: [vscode.Uri, vscode.Uri], label: string, viewType: string): Promise<boolean> {
    const { group, isActive } = tab;
    const options = {
        override: viewType, index: group.tabs.indexOf(tab), pinned: !tab.isPreview, sticky: tab.isPinned, inactive: !isActive,
        ...(isActive && group.isActive ? {} : { preserveFocus: true, activation: PRESERVE_ACTIVE_GROUP }),
    };
    // VS Code cannot tell two tabs of one diff in the same editor apart, and would close the new one
    // of a tab behind. The tab in front closes last: its group may have no other tab and would close too.
    if (!isActive) await vscode.window.tabGroups.close(tab, true);
    try {
        await vscode.commands.executeCommand('_workbench.diff', left, right, label, [group.viewColumn - 1, options]);
    } catch {
        // The tab is closed already: at least its text diff stays open.
        if (!isActive) await vscode.commands.executeCommand('vscode.diff', left, right, label, { viewColumn: group.viewColumn, preview: !options.pinned, preserveFocus: true });
        return false;
    }
    // A preview tab was replaced by the new one.
    if (isActive && group.tabs.includes(tab)) await vscode.window.tabGroups.close(tab, true);
    return true;
}
