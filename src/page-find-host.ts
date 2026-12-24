/**
 * @module page-find-host
 * @description The extension's side of the find bar in the preview pages (webview/page-find.ts).
 *
 * Key behaviors:
 * - The find keys work while a page has the focus. VS Code tells an extension neither the focus
 *   of a page in the side bar nor which side of a diff has it, so the pages report theirs
 * - A page that loses the focus after another one got it changes nothing
 * - In a diff the bar is on the side that has the focus: opening it there closes the one on the
 *   other side and takes over what that one searched for
 */
import * as vscode from 'vscode';

/** Context key of the find keys: set while a page with a find bar has the focus. */
const FOCUS_CONTEXT = 'plantumlMarkdownPreview.pageFocus';
/** Context key of the key that shows and hides the navigation buttons: set while such a page shows a Markdown document. */
const DOCUMENT_FOCUS_CONTEXT = 'plantumlMarkdownPreview.documentFocus';

/** Context key that tells the key for showing the find bar from the one for hiding it: set while the bar of the page with the focus is open. */
const FIND_BAR_OPEN_CONTEXT = 'plantumlMarkdownPreview.findBarOpen';

/** What a page is asked to do: show or hide its bar, or go to a match. */
type FindAction = 'find' | 'findNext' | 'findPrevious';

/** A page with a find bar. */
interface FindPage {
    webview: vscode.Webview;
    /** Whether it shows a Markdown document, and not a diagram. */
    isDocument: boolean;
    /** Whether its bar is open, and what it searches for. */
    open: boolean;
    query: unknown;
}

const pages = new Map<vscode.Webview, FindPage>();
let focused: FindPage | null = null;
/** The page right-clicked last. */
let rightClicked: FindPage | null = null;
/** Finds the page of the other side of a diff. */
let findOtherSide: (webview: vscode.Webview) => vscode.Webview | undefined = () => undefined;
const focusListeners = new Set<() => void>();

function setOpen(page: FindPage, open: boolean): void {
    if (page.open === open) return;
    page.open = open;
    if (focused === page) void vscode.commands.executeCommand('setContext', FIND_BAR_OPEN_CONTEXT, open);
}

/** What {@link trackFindPage} gives back: the page's owner tells what the page cannot. */
export interface TrackedFindPage {
    /** The page is not shown, so it cannot have the focus. */
    hidden(): void;
    dispose(): void;
}

function setFocus(page: FindPage, hasFocus: boolean): void {
    if (hasFocus ? focused === page : focused !== page) return;
    focused = hasFocus ? page : null;
    void vscode.commands.executeCommand('setContext', FOCUS_CONTEXT, focused !== null);
    void vscode.commands.executeCommand('setContext', DOCUMENT_FOCUS_CONTEXT, focused?.isDocument === true);
    void vscode.commands.executeCommand('setContext', FIND_BAR_OPEN_CONTEXT, focused?.open === true);
    for (const listener of [...focusListeners]) listener();
}

/**
 * Follow a page with a find bar.
 *
 * @param webview - Webview of the page.
 * @param requestFocus - Gives the page the focus, and its window with it.
 */
export function trackFindPage(webview: vscode.Webview, requestFocus: () => void): TrackedFindPage {
    const page: FindPage = { webview, isDocument: false, open: false, query: undefined };
    pages.set(webview, page);
    const messages = webview.onDidReceiveMessage((message: { type?: unknown; focused?: unknown; isDocument?: unknown; open?: unknown; query?: unknown } | null) => {
        if (message?.type === 'focusChanged') {
            page.isDocument = message.isDocument === true;
            setFocus(page, message.focused === true);
        } else if (message?.type === 'requestFocus') requestFocus();
        else if (message?.type === 'contextMenu') rightClicked = page;
        else if (message?.type === 'findState') {
            page.query = message.query;
            setOpen(page, message.open === true);
        }
        // A page loaded again starts without a bar.
        else if (message?.type === 'webviewReady') setOpen(page, false);
    });
    return {
        hidden: () => setFocus(page, false),
        dispose() {
            messages.dispose();
            setFocus(page, false);
            if (rightClicked === page) rightClicked = null;
            if (pages.get(webview) === page) pages.delete(webview);
        },
    };
}

/**
 * Follow the page of a panel until the panel is closed.
 *
 * @param panel - Panel of a preview, a Reading View or a viewer.
 */
export function trackFindPanel(panel: vscode.WebviewPanel): void {
    const page = trackFindPage(panel.webview, () => panel.reveal(panel.viewColumn, false));
    const viewState = panel.onDidChangeViewState(() => { if (!panel.visible) page.hidden(); });
    const disposal = panel.onDidDispose(() => {
        viewState.dispose();
        disposal.dispose();
        page.dispose();
    });
}

/** Whether the page of a webview has the focus. */
export function hasPageFocus(webview: vscode.Webview): boolean {
    return focused?.webview === webview;
}

/** Call a listener when the focus of the pages changes. */
export function onPageFocusChange(listener: () => void): vscode.Disposable {
    focusListeners.add(listener);
    return { dispose: () => { focusListeners.delete(listener); } };
}

/**
 * Tell how to find the other side of a diff (set once on activation).
 *
 * @param lookup - Takes the webview of one side; undefined outside a diff.
 */
export function setOtherSideLookup(lookup: (webview: vscode.Webview) => vscode.Webview | undefined): void {
    findOtherSide = lookup;
}

/** Go to the next or previous match of the page that has the focus. */
export function findInPage(action: 'findNext' | 'findPrevious'): void {
    if (focused) runFind(focused, action);
}

/**
 * Show or hide the find bar of a page.
 *
 * @param fromMenu - Whether the right-click menu asks for it, which takes the focus from the page: the page
 *   right-clicked, and not the one that has the focus.
 */
export function toggleFindBar(fromMenu: boolean): void {
    const page = fromMenu ? rightClicked : focused;
    if (page) runFind(page, 'find');
}

function runFind({ webview }: FindPage, action: FindAction): void {
    if (action === 'find') {
        const otherWebview = findOtherSide(webview);
        const other = otherWebview && pages.get(otherWebview);
        if (other?.open) {
            void other.webview.postMessage({ type: 'findClose' });
            void webview.postMessage({ type: 'find', query: other.query });
            return;
        }
    }
    void webview.postMessage({ type: action });
}

/** Remove the context keys (called on extension deactivate). */
export async function releasePageFocusContext(): Promise<void> {
    await vscode.commands.executeCommand('setContext', FOCUS_CONTEXT, undefined);
    await vscode.commands.executeCommand('setContext', DOCUMENT_FOCUS_CONTEXT, undefined);
    await vscode.commands.executeCommand('setContext', FIND_BAR_OPEN_CONTEXT, undefined);
}
