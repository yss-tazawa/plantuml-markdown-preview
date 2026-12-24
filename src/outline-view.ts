/**
 * @module outline-view
 * @description The headings of a Markdown document in the Secondary Side Bar.
 *
 * Key behaviors:
 * - One outline per window. It shows what the user opened it from, and then what comes to the front: a
 *   source editor, the preview, a Reading View or a revision preview. In a diff of Reading Views it is
 *   the side that has the focus, the right one until a side is clicked
 * - A click on a heading moves what the outline shows: a source editor stays a source editor. The focus
 *   goes there too: in the outline, the clicked row would stay marked beside the heading being read
 * - The pages send their headings and the one being read, and only after the outline was opened once
 * - The heading being read is selected; inside a closed branch it is the closed heading
 * - Closed branches are kept by file, so they stay closed when a tab switches between source and Reading View
 * - The side bar comes to the front only when the user opens the outline
 */
import path from 'path';
import * as vscode from 'vscode';
import type { SourceHeading } from './exporter.js';
import { MARKDOWN_LANGUAGE_IDS } from './markdown-files.js';
import { closeAfterRestart } from './secondary-side-bar.js';

/** View id. */
export const OUTLINE_VIEW_ID = 'plantumlOutlineView';
/** Context key that shows the view: set when the outline is first opened. */
const IN_SIDE_BAR_CONTEXT = 'plantumlMarkdownPreview.outlineInSideBar';
/** Key of the workspace state that is true while the side bar shows the outline. */
const SHOWN_IN_SIDE_BAR_KEY = 'outlineShownInSideBar';
/** Wait between an edit and reading the headings of a source editor, in milliseconds. */
const EDIT_WAIT_MS = 300;
/** Wait before the explanation, in milliseconds: a tab that switches to another view closes the old one first. */
const EMPTY_WAIT_MS = 200;
/** Lines VS Code leaves above a line it scrolls to the top, for the headings it keeps there (sticky scroll). */
const TOP_LINES = 5;
/** How long the scroll of a jump in a source editor takes at most, in milliseconds. */
const JUMP_MS = 500;

/** A heading as a page sends it. */
export type OutlineHeading = Omit<SourceHeading, 'line'>;

/** A heading in the tree. */
interface OutlineNode extends OutlineHeading {
    /** Id in the tree: the file and the id of the heading. */
    key: string;
    parent: OutlineNode | null;
    children: OutlineNode[];
}

/** What the outline can show: a page or a source editor. */
interface Outlined {
    /** Name shown above the tree. */
    name: () => string;
    /** Tells the headings of the files apart in the tree. */
    file: () => string;
    /** Whether it is on screen. */
    visible: () => boolean;
    /** Go to a heading. */
    goTo: (id: string) => void;
    headings: OutlineHeading[];
    roots: OutlineNode[];
    /** The file the roots are of. */
    rootsFile: string;
    /** Id of the heading being read. */
    active: string | null;
}

/** A page with headings. */
interface OutlinedPage extends Outlined {
    panel: vscode.WebviewPanel;
    /** Whether it is the left side of a diff. */
    isLeftSide: boolean;
    /** Whether it had the focus after the other side of its diff. */
    hadFocus: boolean;
}

/** A source editor with a Markdown document. */
interface OutlinedEditor extends Outlined {
    /** The editor of the document that was active last. */
    editor: vscode.TextEditor;
    lines: SourceHeading[];
    /** The heading jumped to, which stays the one being read until the editor is scrolled. */
    jump: { id: string; time: number; top: number } | null;
    editTimer?: ReturnType<typeof setTimeout>;
}

/** A message of a page. */
interface OutlineMessage { type?: unknown; headings?: unknown; active?: unknown; side?: unknown; focused?: unknown }

const pages = new Map<vscode.Webview, OutlinedPage>();
/** The source editors that were active, by document. */
const editors = new Map<string, OutlinedEditor>();
/** What was in front last. */
let front: Outlined | null = null;
/** The page right-clicked last. */
let rightClicked: OutlinedPage | null = null;
/** What the tree shows. */
let shown: Outlined | null = null;
/** Keys of the closed branches. */
const closed = new Set<string>();
/** Whether the outline was opened once: the headings are read from then on. */
let enabled = false;
let emptyTimer: ReturnType<typeof setTimeout> | undefined;
let tree: vscode.TreeView<OutlineNode> | null = null;
/** Finds the page of the other side of a diff. */
let findOtherSide: (webview: vscode.Webview) => vscode.Webview | undefined = () => undefined;
/** Reads the headings of a source. */
let readHeadings: (source: string) => SourceHeading[] = () => [];
const changed = new vscode.EventEmitter<void>();

const provider: vscode.TreeDataProvider<OutlineNode> = {
    onDidChangeTreeData: changed.event,
    getChildren: node => (node ? node.children : shown?.roots ?? []),
    getParent: node => node.parent,
    getTreeItem: node => {
        const { None, Expanded, Collapsed } = vscode.TreeItemCollapsibleState;
        const item = new vscode.TreeItem(node.text, !node.children.length ? None : closed.has(node.key) ? Collapsed : Expanded);
        item.id = node.key;
        item.command = { command: 'plantuml-markdown-preview.goToOutlineHeading', title: '', arguments: [node.key] };
        return item;
    },
};

/** What the outline takes from the rest of the extension. */
export interface OutlineHost {
    /** Takes the webview of one side of a diff; gives undefined outside a diff. */
    otherSide: typeof findOtherSide;
    /** Reads the headings of a Markdown source. */
    readHeadings: typeof readHeadings;
}

/**
 * Register the outline. Called once on activation.
 *
 * @param state - Workspace state, which remembers whether the side bar shows the outline.
 * @param host - What the outline takes from the rest of the extension.
 * @returns Disposable that removes the view.
 */
export function registerOutlineView(state: vscode.Memento, host: OutlineHost): vscode.Disposable {
    findOtherSide = host.otherSide;
    readHeadings = host.readHeadings;
    closeAfterRestart(state, SHOWN_IN_SIDE_BAR_KEY);
    const view = tree = vscode.window.createTreeView(OUTLINE_VIEW_ID, { treeDataProvider: provider });
    showName();
    editorActivated(vscode.window.activeTextEditor);
    return vscode.Disposable.from(
        view,
        view.onDidCollapseElement(({ element }) => { closed.add(element.key); }),
        view.onDidExpandElement(({ element }) => { closed.delete(element.key); }),
        view.onDidChangeVisibility(({ visible }) => {
            void state.update(SHOWN_IN_SIDE_BAR_KEY, visible || undefined);
            if (visible) selectActive();
        }),
        vscode.window.onDidChangeActiveTextEditor(editorActivated),
        vscode.window.onDidChangeVisibleTextEditors(forgetHiddenEditors),
        vscode.window.tabGroups.onDidChangeTabs(forgetHiddenEditors),
        vscode.window.onDidChangeTextEditorVisibleRanges(({ textEditor }) => {
            const source = editors.get(textEditor.document.uri.toString());
            if (source?.editor === textEditor) editorScrolled(source);
        }),
        vscode.workspace.onDidChangeTextDocument(({ document }) => {
            const source = editors.get(document.uri.toString());
            if (!source || !enabled) return;
            clearTimeout(source.editTimer);
            source.editTimer = setTimeout(() => readEditor(source), EDIT_WAIT_MS);
        }),
        vscode.commands.registerCommand('plantuml-markdown-preview.showOutline', showOutline),
        vscode.commands.registerCommand('plantuml-markdown-preview.goToOutlineHeading', goToHeading),
        { dispose: () => { tree = null; clearTimeout(emptyTimer); } },
    );
}

/**
 * Follow the page of a Markdown preview, a Markdown Reading View or a revision preview until its panel is closed.
 *
 * @param panel - The panel.
 * @param name - Gives the file name, with the revision of a revision preview.
 * @param file - Gives what tells its headings from those of other files.
 */
export function trackOutlinePanel(panel: vscode.WebviewPanel, name: () => string, file: () => string): void {
    const { webview } = panel;
    if (pages.has(webview)) return;
    const page: OutlinedPage = {
        panel, name, file, visible: () => panel.visible, headings: [], roots: [], rootsFile: '', active: null, isLeftSide: false, hadFocus: false,
        goTo: id => {
            panel.reveal(panel.viewColumn, false);
            void webview.postMessage({ type: 'jumpToFragment', fragment: encodeURIComponent(id), focus: true });
        },
    };
    pages.set(webview, page);
    if (!front?.visible()) front = page;
    const listeners = [
        webview.onDidReceiveMessage((message: OutlineMessage | null) => handleMessage(page, message)),
        panel.onDidChangeViewState(() => {
            if (panel.active) front = page;
            else if (!panel.visible && front === page) front = onScreen() ?? page;
            update();
        }),
        panel.onDidDispose(() => {
            listeners.forEach(listener => listener.dispose());
            pages.delete(webview);
            if (rightClicked === page) rightClicked = null;
            if (front === page) front = onScreen() ?? [...pages.values()].pop() ?? null;
            update();
        }),
    ];
    update();
}

/** What is on screen, the one opened last. */
function onScreen(): Outlined | undefined {
    return [...pages.values(), ...editors.values()].filter(outlined => outlined.visible()).pop();
}

/**
 * Remove the headings of a page that has none any more and cannot tell, e.g. an error page.
 *
 * @param panel - The panel.
 */
export function clearOutline(panel: vscode.WebviewPanel): void {
    const page = pages.get(panel.webview);
    if (page) setHeadings(page, [], null);
}

/** Remove the context key (called on extension deactivate). */
export async function releaseOutlineContext(): Promise<void> {
    await vscode.commands.executeCommand('setContext', IN_SIDE_BAR_CONTEXT, undefined);
}

/** What the outline shows (for test hooks). */
export function getOutline(): { message: string | undefined; headings: string[]; selected: string[]; visible: boolean } {
    return {
        message: tree?.message, visible: tree?.visible === true,
        headings: shown?.headings.map(({ text }) => text) ?? [], selected: tree?.selection.map(({ text }) => text) ?? [],
    };
}

function handleMessage(page: OutlinedPage, message: OutlineMessage | null): void {
    if (message?.type === 'webviewReady') {
        if (enabled) void page.panel.webview.postMessage({ type: 'startOutline' });
    } else if (message?.type === 'contextMenu') {
        rightClicked = page;
    } else if (message?.type === 'focusChanged' && message.focused === true) {
        const other = otherSide(page);
        if (other) other.hadFocus = false;
        page.hadFocus = true;
        front = page;
        update();
    } else if (message?.type === 'outline' && Array.isArray(message.headings)) {
        page.isLeftSide = message.side === 'left';
        setHeadings(page, message.headings as OutlineHeading[], typeof message.active === 'string' ? message.active : null);
        update();
    } else if (message?.type === 'outlineActive' && typeof message.active === 'string') {
        page.active = message.active;
        if (page === shown) selectActive();
    }
}

function otherSide(page: OutlinedPage): OutlinedPage | undefined {
    const webview = findOtherSide(page.panel.webview);
    return webview && pages.get(webview);
}

/** Show an editor with a Markdown document that became active. */
function editorActivated(editor: vscode.TextEditor | undefined): void {
    if (!editor || !MARKDOWN_LANGUAGE_IDS.includes(editor.document.languageId) || editor.document.uri.scheme === 'vscode-notebook-cell') return;
    const { document } = editor;
    const key = document.uri.toString();
    let source = editors.get(key);
    if (source) source.editor = editor;
    else {
        source = {
            editor, name: () => path.basename(document.uri.path), file: () => (document.uri.scheme === 'file' ? document.uri.fsPath : key),
            visible: () => vscode.window.visibleTextEditors.some(e => e.document === document),
            goTo: id => void jumpInEditor(editors.get(key), id), headings: [], roots: [], rootsFile: '', active: null, lines: [], jump: null,
        };
        editors.set(key, source);
    }
    front = source;
    readEditor(source);
    update();
}

/** Whether a document still has a tab, in front or not. */
function hasTab(key: string): boolean {
    return vscode.window.tabGroups.all.some(group => group.tabs.some(tab => (tab.input as { uri?: vscode.Uri } | undefined)?.uri?.toString() === key));
}

/** Forget the editors that are not on screen, but keep the one the outline shows while nothing else is on screen and it still has its tab. */
function forgetHiddenEditors(): void {
    for (const [key, source] of editors) {
        if (source.visible() || (source === front && !onScreen() && hasTab(key))) continue;
        clearTimeout(source.editTimer);
        editors.delete(key);
        if (front === source) front = onScreen() ?? [...pages.values()].pop() ?? null;
    }
    update();
}

/** Read the headings of a source editor, once the outline was opened. */
function readEditor(source: OutlinedEditor): void {
    if (!enabled) return;
    source.lines = readHeadings(source.editor.document.getText());
    setHeadings(source, source.lines.map(({ id, text, level }) => ({ id, text, level })), currentHeading(source));
}

function editorScrolled(source: OutlinedEditor): void {
    const active = currentHeading(source);
    if (active === source.active) return;
    source.active = active;
    if (source === shown) selectActive();
}

/** Id of the heading being read in a source editor, chosen as in the pages: the one jumped to, the last one at the end of the document. */
function currentHeading(source: OutlinedEditor): string | null {
    const { editor: { visibleRanges, document }, lines, jump } = source;
    if (!lines.length || !visibleRanges.length) return null;
    const top = visibleRanges[0].start.line;
    if (jump) {
        if (Date.now() - jump.time < JUMP_MS) jump.top = top;
        if (jump.top === top && lines.some(({ id }) => id === jump.id)) return jump.id;
        source.jump = null;
    }
    if (top > 0 && visibleRanges.at(-1)!.end.line >= document.lineCount - 1) return lines.at(-1)!.id;
    // At the start of the document it is the first heading, however close the next one is.
    return (lines.filter(({ line }) => line <= top + Math.min(top, TOP_LINES)).pop() ?? lines[0]).id;
}

/** Put the cursor at a heading and the heading at the top, and give the editor the focus. An editor behind another tab comes to the front. */
async function jumpInEditor(source: OutlinedEditor | undefined, id: string): Promise<void> {
    const heading = source?.lines.find(h => h.id === id);
    if (!source || !heading) return;
    if (!source.visible()) source.editor = await vscode.window.showTextDocument(source.editor.document, { viewColumn: source.editor.viewColumn, preview: false });
    const { editor } = source;
    const at = new vscode.Position(Math.min(heading.line, editor.document.lineCount - 1), 0);
    source.jump = { id, time: Date.now(), top: -1 };
    editor.selection = new vscode.Selection(at, at);
    editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.AtTop);
    // An editor that is a side of a text diff would open in a tab of its own.
    if (editor === vscode.window.activeTextEditor) void vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    else void vscode.window.showTextDocument(editor.document, { viewColumn: editor.viewColumn });
}

/** Take headings. The same ones leave the tree as it is. */
function setHeadings(outlined: Outlined, headings: OutlineHeading[], active: string | null): void {
    outlined.active = active;
    const file = outlined.file();
    if (file !== outlined.rootsFile || JSON.stringify(headings) !== JSON.stringify(outlined.headings)) {
        Object.assign(outlined, { headings, roots: buildTree(headings, file), rootsFile: file });
        if (outlined === shown) changed.fire();
    }
    if (outlined === shown) selectActive();
}

function buildTree(headings: OutlineHeading[], file: string): OutlineNode[] {
    const roots: OutlineNode[] = [];
    const keys = new Set<string>();
    let last = null as OutlineNode | null;
    for (const heading of headings) {
        // Two headings may have the same id, written in HTML.
        let key = `${file}\n${heading.id}`;
        while (keys.has(key)) key += '+';
        keys.add(key);
        let parent: OutlineNode | null = last;
        while (parent && parent.level >= heading.level) parent = parent.parent;
        const node: OutlineNode = { ...heading, key, parent, children: [] };
        (parent ? parent.children : roots).push(node);
        last = node;
    }
    return roots;
}

/** Show what is in front. */
function update(): void {
    clearTimeout(emptyTimer);
    if (!front && shown) emptyTimer = setTimeout(show, EMPTY_WAIT_MS);
    else show();
}

function show(): void {
    // The left side of a diff only once it was clicked.
    const page = [...pages.values()].find(p => p === front);
    const next = (page?.isLeftSide && !page.hadFocus && otherSide(page)) || front;
    if (next !== shown) {
        shown = next;
        changed.fire();
        selectActive();
    }
    showName();
}

/** Show the name of the file above the tree, or how to show the headings. */
function showName(): void {
    if (tree) tree.message = shown ? shown.name() : vscode.l10n.t('Right-click the text of a preview or Reading View and select Show Outline to show its headings here.');
}

function allNodes(nodes: OutlineNode[]): OutlineNode[] {
    return nodes.flatMap(node => [node, ...allNodes(node.children)]);
}

/** Select the heading being read, or the closed heading it is under. */
function selectActive(): void {
    if (!tree?.visible || !shown) return;
    const { active, roots } = shown;
    let node = allNodes(roots).find(({ id }) => id === active) ?? null;
    if (!node) return;
    for (let parent = node.parent; parent; parent = parent.parent) if (closed.has(parent.key)) node = parent;
    // A view that is hidden would come to the front. The tree may have changed again meanwhile.
    void Promise.resolve(tree.reveal(node, { select: true, focus: false, expand: false })).catch(() => undefined);
}

/**
 * Open the outline.
 *
 * @param from - What the menu gives: the URI of the document in a source editor, an object of the page otherwise.
 */
async function showOutline(from?: object): Promise<void> {
    if (!enabled) {
        enabled = true;
        for (const webview of pages.keys()) void webview.postMessage({ type: 'startOutline' });
        for (const source of editors.values()) readEditor(source);
    }
    if (from && 'scheme' in from) {
        editorActivated(vscode.window.activeTextEditor);
    } else if (from && rightClicked) {
        front = rightClicked;
        rightClicked.hadFocus = true;
        const other = otherSide(rightClicked);
        if (other) other.hadFocus = false;
    }
    update();
    await vscode.commands.executeCommand('setContext', IN_SIDE_BAR_CONTEXT, true);
    await vscode.commands.executeCommand(`${OUTLINE_VIEW_ID}.focus`);
}

function goToHeading(key: string): void {
    const node = shown && allNodes(shown.roots).find(n => n.key === key);
    if (shown && node) shown.goTo(node.id);
}
