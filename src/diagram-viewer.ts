/**
 * @module diagram-viewer
 * @description Diagram Viewer with pan & zoom.
 *
 * Shows a diagram from the markdown preview with interactive pan & zoom controls, in the
 * Secondary Side Bar (diagram-viewer-view.ts) or in a WebviewPanel of its own (VS Code
 * before 1.106, or when the user asks for a new tab). Receives live SVG
 * updates when the editor content changes.
 */
import os from 'os';
import path from 'path';
import * as vscode from 'vscode';
import { getNonce, escapeHtml, CSS_COLOR_RE } from './utils.js';
import { getPanZoomScript, DIAGRAM_TOOLBAR_STYLE } from './webview/pan-zoom-script.js';
import { FLOATING_BOX, floatingToneRules } from './webview/floating-bar-style.js';
import { pageToneAttribute } from './webview/page-tone.js';
import { findBarLabelsJson } from './find-bar-labels.js';
import { hasPageFocus, onPageFocusChange, trackFindPage, trackFindPanel } from './page-find-host.js';
import { closeAfterRestart, supportsSecondarySideBar } from './secondary-side-bar.js';
import { DiagramViewerView, DIAGRAM_VIEWER_VIEW_ID, diagramCaption, type ShownDiagram } from './diagram-viewer-view.js';
import { saveDiagramFile, sanitizeSvgEntities, decodePngDataUrl, reportDiagramNotRendered, reportUnsavedImage } from './export-handler.js';

/** A viewer panel and the preview it was opened from. */
interface ViewerEntry {
    /** Id of the preview that opened the viewer. */
    owner: number;
    /** 1-based diagram index within that preview. */
    index: number;
    panel: vscode.WebviewPanel;
    /** Latest SVG/bgColor, for re-sending after webview reload (e.g. panel move). */
    latest?: { svg: string; bgColor?: string };
    /** How many times its page has loaded. */
    loads: number;
    /** Whether it was opened in a window of its own. Moving it elsewhere loads the page again. */
    openedInWindow?: boolean;
}

/** View type of the viewer panels, also the `webviewId` of their pages in the `when` clauses of package.json. */
const PANEL_VIEW_TYPE = 'plantumlDiagramViewer';
/** Number of the opening of the diagram in a panel (see {@link ShownDiagram}). */
const PANEL_DIAGRAM_ID = 0;

/** A message of a viewer page. */
interface ViewerMessage { type: string; format?: string; data?: string; success?: boolean }

/** Active viewer panels keyed by {@link viewerKey}. */
const viewers = new Map<string, ViewerEntry>();

/** Context key that shows the right-click submenu with the choice of a tab, a window or the side bar. */
const SUPPORTS_SIDE_BAR_CONTEXT = 'plantumlMarkdownPreview.supportsSecondarySideBar';

/** Extension root URI, which locates the page script in dist/. */
let extensionUri: vscode.Uri | null = null;

/** Key of the workspace state that is true while the side bar shows the viewer. */
const SHOWN_IN_SIDE_BAR_KEY = 'diagramViewerShownInSideBar';
/** Workspace state; null before {@link registerDiagramViewerView}. */
let workspaceState: vscode.Memento | null = null;

/** The viewer in the Secondary Side Bar. */
const sideBarViewer = new DiagramViewerView({
    buildHtml(webview, shown) {
        webview.options = { enableScripts: true, localResourceRoots: scriptRoots() };
        return generateViewerHtml(shown?.svg ?? '', getNonce(), shown?.bgColor, { scriptUri: viewerScriptUri(webview), sideBar: { shown } });
    },
    onMessage(message) {
        const { diagram } = sideBarViewer;
        void handleViewerMessage(message as ViewerMessage, null, diagram?.index ?? 1, diagram?.owner)
            .catch(err => console.error('[diagram-viewer] message handler error:', err));
    },
    trackPage: (webview, requestFocus) => trackFindPage(webview, requestFocus),
    onVisibility: visible => { void workspaceState?.update(SHOWN_IN_SIDE_BAR_KEY, visible || undefined); },
});

/** Folder of the file each preview shows, by the id of the preview. */
const folders = new Map<number, string>();

/** The place a save dialog starts at: next to the file of the preview, or the workspace or home folder. */
function defaultUri(owner: number | undefined, name: string): vscode.Uri {
    const folder = (owner !== undefined && folders.get(owner)) || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir();
    return vscode.Uri.file(path.join(folder, name));
}

/** Pending diagram data from a preview right-click (for Save/Copy as PNG/SVG and Open in Viewer). */
let pendingSave: { owner: number; name: string; svg: string; diagramIndex: number; bgColor?: string; diagramType?: string; plantumlIndex?: number; svgFile?: string } | null = null;

/**
 * Key of the viewer for a diagram of a preview.
 *
 * @param owner - Id of the preview the diagram belongs to.
 * @param diagramIndex - 1-based diagram index within that preview.
 */
function viewerKey(owner: number, diagramIndex: number): string {
    return `${owner}:${diagramIndex}`;
}

/** Folders the pages that show one diagram load their script from. */
export function scriptRoots(): vscode.Uri[] {
    return extensionUri ? [vscode.Uri.joinPath(extensionUri, 'dist')] : [];
}

/** URI of the page script that adds the find bar. */
export function viewerScriptUri(webview: vscode.Webview): string | undefined {
    return extensionUri ? webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'diagram-viewer-webview.js')).toString() : undefined;
}

/**
 * Register the viewer in the Secondary Side Bar. Called once on activation.
 *
 * @param rootUri - Extension root URI.
 * @param state - Workspace state, which remembers whether the side bar shows the viewer.
 * @returns Disposable that removes the view provider.
 */
export function registerDiagramViewerView(rootUri: vscode.Uri, state: vscode.Memento): vscode.Disposable {
    extensionUri = rootUri;
    workspaceState = state;
    closeAfterRestart(state, SHOWN_IN_SIDE_BAR_KEY);
    if (supportsSecondarySideBar()) void vscode.commands.executeCommand('setContext', SUPPORTS_SIDE_BAR_CONTEXT, true);
    return vscode.window.registerWebviewViewProvider(DIAGRAM_VIEWER_VIEW_ID, sideBarViewer, { webviewOptions: { retainContextWhenHidden: true } });
}

/**
 * Open (or reveal) a diagram viewer panel for the given diagram of a preview.
 *
 * If a viewer for the same diagram of the same preview already exists, it is updated.
 * Otherwise a new WebviewPanel is created.
 *
 * @param owner - Id of the preview the diagram belongs to.
 * @param svg - innerHTML of the .plantuml-diagram element
 * @param diagramIndex - 1-based position of the diagram in the document
 * @param bgColor - CSS background color from the markdown preview theme
 * @param viewColumn - Where to create the panel
 */
export function openDiagramViewer(owner: number, svg: string, diagramIndex: number, bgColor?: string, viewColumn = vscode.ViewColumn.Two): void {
    const key = viewerKey(owner, diagramIndex);
    const existing = viewers.get(key);
    if (existing) {
        existing.latest = { svg, bgColor: bgColor ?? '' };
        postPanelSvg(existing);
        return;
    }

    const panel = vscode.window.createWebviewPanel(
        PANEL_VIEW_TYPE,
        vscode.l10n.t('Diagram {0} (Viewer)', diagramIndex),
        { viewColumn, preserveFocus: false },
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: scriptRoots() }
    );

    const entry: ViewerEntry = { owner, index: diagramIndex, panel, loads: 0 };
    viewers.set(key, entry);
    // Disposed explicitly in onDidDispose below (not added to a shared disposable array).
    trackFindPanel(panel);
    const messageDisposable = panel.webview.onDidReceiveMessage((msg) => {
        void handleViewerMessage(msg, entry, entry.index, entry.owner).catch(err => console.error('[diagram-viewer] message handler error:', err));
    });
    const disposeDisposable = panel.onDidDispose(() => {
        messageDisposable.dispose();
        disposeDisposable.dispose();
        if (viewers.get(key) === entry) viewers.delete(key);
    });

    const nonce = getNonce();
    panel.webview.html = generateViewerHtml(svg, nonce, bgColor, { scriptUri: viewerScriptUri(panel.webview) });
}

/**
 * Send an updated SVG to the viewers of a diagram of a preview.
 *
 * @param owner - Id of the preview the diagram belongs to.
 * @param diagramIndex - 1-based diagram index
 * @param svg - Updated innerHTML of the .plantuml-diagram element
 * @param bgColor - CSS background color from the markdown preview theme
 */
export function updateDiagramViewer(owner: number, diagramIndex: number, svg: string, bgColor?: string): void {
    const entry = viewers.get(viewerKey(owner, diagramIndex));
    if (entry) {
        entry.latest = { svg, bgColor };
        postPanelSvg(entry);
    }
    for (const request of windowRequests) if (request.owner === owner && request.index === diagramIndex) Object.assign(request, { svg, bgColor });
    sideBarViewer.update(owner, diagramIndex, svg, bgColor);
}

/** Post the latest SVG of a panel. A panel shows one diagram, so the number of its opening never changes. */
function postPanelSvg({ panel, latest }: ViewerEntry): void {
    if (latest) void panel.webview.postMessage({ type: 'updateSvg', id: PANEL_DIAGRAM_ID, svg: latest.svg, bgColor: latest.bgColor });
}

/**
 * Close the viewer panels of a preview whose index exceeds its current diagram count, and
 * clear the side bar when it shows such a diagram.
 *
 * @param owner - Id of the preview.
 * @param diagramCount - Current number of diagrams in the document.
 */
export function closeStaleViewers(owner: number, diagramCount: number): void {
    const stale = [...viewers.values()].filter(e => e.owner === owner && e.index > diagramCount);
    for (const entry of stale) {
        entry.panel.dispose();
    }
    for (const request of windowRequests) if (request.owner === owner && request.index > diagramCount) request.closed = true;
    sideBarViewer.clear(owner, diagramCount);
}

/**
 * Forget the diagram right-clicked in a preview that went away, and clear the side bar when
 * it shows a diagram of that preview. The viewer panels stay open.
 *
 * @param owner - Id of the preview.
 */
export function releaseDiagramsOf(owner: number): void {
    if (pendingSave?.owner === owner) pendingSave = null;
    sideBarViewer.clear(owner);
}

/**
 * Dispose the viewer panels opened from a preview (e.g. when it switches files,
 * or when a preview that owns no lasting panel goes away), and release its diagrams.
 *
 * @param owner - Id of the preview.
 */
export function disposeViewersOf(owner: number): void {
    for (const entry of [...viewers.values()]) {
        if (entry.owner === owner) entry.panel.dispose();
    }
    for (const request of windowRequests) if (request.owner === owner) request.closed = true;
    releaseDiagramsOf(owner);
}

/** Dispose all open viewer panels and clear the side bar (called on extension deactivate). */
export function disposeAllViewers(): void {
    for (const entry of [...viewers.values()]) {
        entry.panel.dispose();
    }
    viewers.clear();
    for (const request of windowRequests) request.closed = true;
    pendingSave = null;
    sideBarViewer.clearDiagram();
}

/** Remove the context keys of the viewers (called on extension deactivate). */
export async function releaseDiagramViewerContext(): Promise<void> {
    await sideBarViewer.release();
    await vscode.commands.executeCommand('setContext', SUPPORTS_SIDE_BAR_CONTEXT, undefined);
}

/** The diagram the viewer in the side bar shows, or null while it explains how to show one (for test hooks). */
export function getSideBarDiagram(): ShownDiagram | null {
    return sideBarViewer.diagram;
}

/**
 * The open viewer panels with the preview each belongs to (for test hooks).
 *
 * @returns One item per viewer: owning preview id, diagram index, panel and latest SVG sent after creation.
 */
export function getDiagramViewers(): { owner: number; index: number; panel: vscode.WebviewPanel; svg: string | null }[] {
    return [...viewers.values()].map(e => ({ owner: e.owner, index: e.index, panel: e.panel, svg: e.latest?.svg ?? null }));
}

/**
 * Store diagram data from a preview right-click so that the next
 * diagramAction() or openPendingDiagramViewer() call can operate
 * without requiring an open viewer panel.
 *
 * @param owner - Id of the preview the right-click came from.
 * @param name - File name of the preview, with the revision of a revision preview.
 * @param svg - innerHTML of the .plantuml-diagram / .mermaid-diagram element
 * @param diagramIndex - 1-based position of the diagram in the document
 * @param bgColor - CSS background color from the markdown preview theme
 * @param diagramType - 'plantuml', 'mermaid', or 'd2'
 * @param plantumlIndex - 0-based index among PlantUML diagrams only (-1 if not PlantUML)
 * @param svgFile - The SVG element as XML, which Save as SVG writes: `svg` is HTML, whose `<br>` an XML reader rejects
 * @param filePath - File the preview shows; a diagram is saved next to it by default
 */
export function setPendingSaveDiagram(owner: number, name: string, svg: string, diagramIndex: number, bgColor?: string, diagramType?: string, plantumlIndex?: number, svgFile?: string, filePath?: string): void {
    if (filePath) folders.set(owner, path.dirname(filePath));
    pendingSave = { owner, name, svg, diagramIndex, bgColor, diagramType, plantumlIndex, svgFile };
}

/**
 * Return the preview, diagram type and PlantUML-specific index from the most
 * recent right-click context, or null if no context has been stored.
 */
export function getPendingDiagramContext(): { owner: number; diagramType?: string; plantumlIndex?: number } | null {
    if (!pendingSave) return null;
    return { owner: pendingSave.owner, diagramType: pendingSave.diagramType, plantumlIndex: pendingSave.plantumlIndex };
}

/**
 * Open the diagram viewer using the pending diagram data stored by a
 * previous right-click (via {@link setPendingSaveDiagram}): in the Secondary
 * Side Bar, or in a panel when this VS Code does not support that.
 *
 * Called by the `openDiagramViewer`, `openDiagramInNewTab`,
 * `openDiagramInNewWindow` and `openDiagramInSideBar` commands registered in extension.ts.  Shows a
 * warning if no diagram context has been stored yet.
 *
 * @param place - Where to open it.
 */
export async function openPendingDiagramViewer(place: 'sideBar' | 'tab' | 'window' = 'sideBar'): Promise<void> {
    if (!pendingSave) {
        vscode.window.showWarningMessage(vscode.l10n.t('No diagram selected. Right-click a diagram first.'));
        return;
    }
    const { owner, name, svg, diagramIndex, bgColor } = pendingSave;
    if (place === 'tab') openDiagramPanel(owner, svg, diagramIndex, bgColor);
    else if (place === 'window') {
        const request: WindowRequest = { owner, index: diagramIndex, svg, bgColor };
        windowRequests.add(request);
        const opening = windowOpening.then(() => openDiagramWindow(request)).finally(() => windowRequests.delete(request));
        windowOpening = opening.catch(() => undefined);
        await opening;
    }
    else if (supportsSecondarySideBar()) await sideBarViewer.open({ owner, name, svg, index: diagramIndex, bgColor });
    else openDiagramViewer(owner, svg, diagramIndex, bgColor);
}

/** Open a diagram in a panel, or update its panel and bring it to the front. */
function openDiagramPanel(owner: number, svg: string, diagramIndex: number, bgColor?: string): vscode.WebviewPanel {
    openDiagramViewer(owner, svg, diagramIndex, bgColor);
    const { panel } = viewers.get(viewerKey(owner, diagramIndex))!;
    panel.reveal(panel.viewColumn);
    return panel;
}

/** How long to wait for the page of a panel to get the focus, in milliseconds. */
const PAGE_FOCUS_TIMEOUT_MS = 3000;

/** A diagram asked for in a window of its own, until its panel is there. */
interface WindowRequest {
    owner: number;
    index: number;
    svg: string;
    bgColor?: string;
    /** Whether the diagram went away meanwhile, or its preview switched to another file. */
    closed?: boolean;
}

/** The requests whose window is not open yet. */
const windowRequests = new Set<WindowRequest>();

/** The last window being opened. The next one waits for it, as the commands of VS Code work on the window in front. */
let windowOpening: Promise<void> = Promise.resolve();

/**
 * Wait for the page of a panel to get the focus.
 *
 * @param panel - The panel.
 * @returns Whether it got the focus before the timeout, with the panel still open.
 */
function waitForPageFocus(panel: vscode.WebviewPanel): Promise<boolean> {
    return new Promise(resolve => {
        const check = (): void => { if (hasPageFocus(panel.webview)) done(true); };
        const listeners = [panel.onDidDispose(() => done(false)), onPageFocusChange(check)];
        const timer = setTimeout(() => done(false), PAGE_FOCUS_TIMEOUT_MS);
        function done(result: boolean): void {
            clearTimeout(timer);
            listeners.forEach(listener => listener.dispose());
            resolve(result);
        }
        check();
    });
}

/** How long to wait for the editor group of a new window, in milliseconds. */
const WINDOW_GROUP_TIMEOUT_MS = 1000;

/**
 * Open an empty window.
 *
 * @returns The column of its editor group. The group in front may be another one, when the window does not get the focus.
 */
async function openEmptyWindow(): Promise<vscode.ViewColumn> {
    let listener: vscode.Disposable | undefined;
    let timer: NodeJS.Timeout | undefined;
    const opened = new Promise<vscode.TabGroup | undefined>(resolve => {
        listener = vscode.window.tabGroups.onDidChangeTabGroups(({ opened: [group] }) => { if (group) resolve(group); });
        timer = setTimeout(() => resolve(undefined), WINDOW_GROUP_TIMEOUT_MS);
    });
    try {
        await vscode.commands.executeCommand('workbench.action.newEmptyEditorWindow');
        return (await opened)?.viewColumn ?? vscode.ViewColumn.Active;
    } finally {
        clearTimeout(timer);
        listener?.dispose();
    }
}

/**
 * Open a diagram in a window of its own, which stays in front.
 * The window is opened empty and the panel created in it: a panel moved from the first window
 * shows there for a moment, and gives the focus back to that window, which then covers the new one.
 * A panel already in its own window stays there, with its place and pin as the user left them.
 */
async function openDiagramWindow(request: WindowRequest): Promise<void> {
    if (request.closed) return;
    const { owner, index } = request;
    const key = viewerKey(owner, index);
    const existing = viewers.get(key);
    if (existing?.openedInWindow && existing.loads <= 1) {
        openDiagramPanel(owner, request.svg, index, request.bgColor);
        return;
    }
    const viewColumn = await openEmptyWindow();
    viewers.get(key)?.panel.dispose();
    openDiagramViewer(owner, request.svg, index, request.bgColor, viewColumn);
    const entry = viewers.get(key)!;
    windowRequests.delete(request);
    if (request.closed) {
        // The window closes with its only tab.
        entry.panel.dispose();
        return;
    }
    entry.openedInWindow = true;
    // The command works on the window in front, and the pin button of the window turns it off.
    if (await waitForPageFocus(entry.panel)) await vscode.commands.executeCommand('workbench.action.enableWindowAlwaysOnTop');
}

/** Open the diagram of the side bar in a panel, or bring its panel to the front. */
export function openSideBarDiagramInNewTab(): void {
    const { diagram } = sideBarViewer;
    if (diagram) openDiagramPanel(diagram.owner, diagram.svg, diagram.index, diagram.bgColor);
}

/**
 * Save or copy the diagram of the side bar.
 *
 * @param action - 'save' (file dialog) or 'copy' (clipboard)
 * @param format - 'png' or 'svg'
 */
export function sideBarDiagramAction(action: 'save' | 'copy', format: 'png' | 'svg'): void {
    sideBarViewer.post({ type: action === 'copy' ? 'copyDiagram' : 'exportDiagram', format });
}

/**
 * Save or copy a diagram as PNG or SVG.
 *
 * If a viewer panel is active, delegates to its webview.
 * Otherwise, falls back to pending diagram data from a preview right-click.
 *
 * @param action - 'save' (file dialog) or 'copy' (clipboard)
 * @param format - 'png' or 'svg'
 * @param previewPanel - optional preview webview panel for PNG canvas conversion
 */
export function diagramAction(action: 'save' | 'copy', format: 'png' | 'svg', previewPanel?: vscode.WebviewPanel): void {
    // Only a viewer panel in front: one left open behind the preview is not what was right-clicked.
    const viewer = [...viewers.values()].find(entry => entry.panel.active);
    if (viewer) {
        const msgType = action === 'copy' ? 'copyDiagram' : 'exportDiagram';
        void viewer.panel.webview.postMessage({ type: msgType, format });
        return;
    }

    // Fall back to pending diagram data from preview right-click
    if (!pendingSave) {
        vscode.window.showWarningMessage(vscode.l10n.t('No diagram selected. Right-click a diagram or open it in the Diagram Viewer first.'));
        return;
    }
    const { owner, svg, diagramIndex, svgFile } = pendingSave;
    // The diagram shows an error instead of an image.
    const svgMatch = svg.match(/<svg[\s\S]*<\/svg>/i);
    if (!svgMatch) {
        pendingSave = null;
        reportDiagramNotRendered();
        return;
    }

    if (format === 'svg' && action === 'save') {
        void saveSvgFile(owner, svgFile ?? svgMatch[0], diagramIndex);
    } else if (format === 'svg' && action === 'copy') {
        // SVG copy is normally handled via the webview clipboard API.
        // If we reach this fallback path, notify the user.
        void vscode.window.showWarningMessage(vscode.l10n.t('SVG copy is not available from this context.'));
    } else if (format === 'png') {
        // PNG: need canvas conversion — send to preview webview
        const msgType = action === 'copy' ? 'copyDiagramAsPng' : 'exportDiagramAsPng';
        if (previewPanel) {
            void previewPanel.webview.postMessage({ type: msgType, svg });
        } else if (action === 'copy') {
            handleCopyResult(false);
        } else {
            pendingSave = null;
            reportUnsavedImage('png');
        }
    }
}


/**
 * Save an SVG to a file.
 *
 * @param owner - Id of the preview the diagram belongs to.
 * @param svg - The SVG element's markup.
 * @param diagramIndex - 1-based diagram index for the default file name.
 */
async function saveSvgFile(owner: number, svg: string, diagramIndex: number): Promise<void> {
    await saveDiagramFile(sanitizeSvgEntities(svg), defaultUri(owner, `diagram-${diagramIndex}.svg`), 'svg');
    pendingSave = null;
}

/**
 * Handle PNG data returned from the preview webview after canvas conversion.
 *
 * @param data - Base64-encoded PNG data URL string; empty when the preview could not make the image.
 */
export async function handlePngFromPreview(data: string): Promise<void> {
    if (!pendingSave) return;
    const { owner, diagramIndex } = pendingSave;
    pendingSave = null;
    const bytes = decodePngDataUrl(data);
    // The preview could not make the image.
    if (!bytes) {
        reportUnsavedImage('png');
        return;
    }
    await saveDiagramFile(bytes, defaultUri(owner, `diagram-${diagramIndex}.png`), 'png');
}

/**
 * Show a notification after a webview copy operation completes.
 *
 * @param success - Whether the clipboard copy succeeded.
 */
export function handleCopyResult(success: boolean): void {
    if (success) {
        vscode.window.showInformationMessage(vscode.l10n.t('Diagram copied as PNG'));
    } else {
        vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy diagram to clipboard'));
    }
    pendingSave = null;
}

/**
 * Handle a message posted by the viewer webview. The message is not validated as a
 * whole: each branch checks its type and the fields it uses.
 *
 * @param msg - Message posted by the webview.
 * @param viewer - Panel whose webview posted the message; null for the side bar.
 * @param index - 1-based index of its diagram, which names a saved file.
 * @param owner - Id of the preview the diagram belongs to.
 */
async function handleViewerMessage(msg: ViewerMessage, viewer: ViewerEntry | null, index: number, owner?: number): Promise<void> {
    if (msg.type === 'webviewReady') {
        // A page load: a webview recreated from its initial HTML (e.g. after a
        // move to another window) shows the first SVG, so re-send the latest one.
        if (viewer) {
            postPanelSvg(viewer);
            viewer.loads++;
        }
        return;
    }
    if (msg.type === 'copyDiagramResult') {
        handleCopyResult(!!msg.success);
        return;
    }
    if (msg.type === 'diagramNotRendered') {
        reportDiagramNotRendered();
        return;
    }
    if (msg.type !== 'exportDiagramResult' || !msg.format) return;
    if (msg.format !== 'png' && msg.format !== 'svg') return;
    const format = msg.format;
    const fileData = format === 'png' ? decodePngDataUrl(msg.data) : msg.data ? sanitizeSvgEntities(msg.data) : null;
    if (!fileData) {
        reportUnsavedImage(format);
        return;
    }
    // The viewer that sent the image names the file.
    await saveDiagramFile(fileData, defaultUri(owner, `diagram-${index}.${format}`), format);
}

/** `webviewSection` of the page in the side bar, which tells its right-click commands from the others. */
export const SIDE_BAR_SECTION = 'sideBarViewer';

/** What a page is built for. */
interface ViewerPage {
    /** URI of the page script. */
    scriptUri?: string;
    /** Given for the preview of a diagram file, whose updates have no number. */
    standalone?: boolean;
    /** Given for the page in the side bar. */
    sideBar?: { shown: ShownDiagram | null };
}

/** Style of a page that shows one diagram: the find bar beside the toolbar, or instead of the toolbar in a narrow page. */
export const VIEWER_PAGE_STYLE = `#viewer-top {
    position: fixed; top: 0; left: 0; right: 0; z-index: 100;
    display: flex; flex-wrap: wrap; column-gap: 4px; align-items: flex-start; pointer-events: none;
    /* Always one row high: where the find bar does not fit beside the toolbar, its row pushes the toolbar out of the page. */
    height: 40px; align-content: flex-end;
}
#viewer-top > * { pointer-events: auto; }
#viewer-top #toolbar { flex: none; margin: 4px 0 0 4px; }
#viewer-top .find-bar { flex: 1 1 130px; min-width: 0; max-width: min(400px, 100% - 8px); margin: 4px 4px 0 auto; }
#viewport { outline: none; }
${floatingToneRules('#viewer-top, #caption')}
`;

/** Style of the page in the side bar: the caption, and the explanation shown without a diagram. */
const SIDE_BAR_PAGE_STYLE = `#caption {
    position: fixed; left: 4px; bottom: 4px; z-index: 100; max-width: calc(100% - 8px);
    display: flex; white-space: pre; padding: 5px 7px;
    font-family: var(--vscode-font-family, sans-serif); font-size: 12px; pointer-events: none;
    ${FLOATING_BOX}
}
#caption span { flex: none; }
#caption #caption-name { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
#help { display: none; padding: 12px 20px; color: var(--vscode-foreground, #ccc); font-family: var(--vscode-font-family, sans-serif); font-size: 13px; line-height: 1.5; }
html:has(body.no-diagram), body.no-diagram { background: transparent; }
body.no-diagram #viewer-top, body.no-diagram #viewport, body.no-diagram #caption { display: none; }
body.no-diagram #help { display: block; }
`;

/** Part of the page script for a new SVG: another diagram is fitted, the same one keeps its place. */
const VIEWER_UPDATE_SCRIPT = `            var same = e.data.id === shownId;
            shownId = e.data.id;
            hasInitialFit = same;
            document.body.classList.remove('no-diagram');
            var captionEl = document.getElementById('caption');
            if (captionEl && e.data.caption) {
                captionEl.children[0].textContent = e.data.caption.before;
                captionEl.children[1].textContent = e.data.caption.name;
                captionEl.children[2].textContent = e.data.caption.after;
            }
            document.dispatchEvent(new CustomEvent('diagramchange', { detail: { same: same } }));
`;

/**
 * Part of the page script for a new SVG in a preview of a diagram file: the first one, which
 * answers the load of the page, fits the diagram unless the user has moved it meanwhile.
 */
const STANDALONE_UPDATE_SCRIPT = `            if (!fitted) hasInitialFit = true;
            document.dispatchEvent(new CustomEvent('diagramchange', { detail: { same: true } }));
`;

/**
 * Part of the inline script of a page that shows one diagram, after the pan & zoom script:
 * what the page script (webview/diagram-viewer-webview.ts) uses, and the size of the page.
 */
export const VIEWER_PAGE_SCRIPT = `    window.diagramPanZoom = {
        get: function() { return { x: translateX, y: translateY, scale: scale }; },
        set: function(t) {
            if (t.x === translateX && t.y === translateY && t.scale === scale) return;
            translateX = t.x; translateY = t.y; scale = t.scale;
            fitted = false;
            applyTransform();
        }
    };
    // A diagram that fills the page keeps filling it when the page is resized.
    new ResizeObserver(function() { if (fitted && viewport.clientWidth > 0) fitToWindow(); }).observe(viewport);
    // A click on the diagram does not move the focus by itself: the drag prevents it.
    viewport.addEventListener('mousedown', function() { viewport.focus(); });
`;

/** Part of the page script for the explanation in the side bar. */
const SIDE_BAR_PAGE_SCRIPT = `    window.addEventListener('message', function(e) {
        if (e.data.type !== 'showHelp') return;
        shownId = null;
        container.innerHTML = '';
        document.body.style.background = '';
        document.body.classList.add('no-diagram');
        document.dispatchEvent(new CustomEvent('diagramchange', { detail: { same: false } }));
    });
`;

/**
 * Generate the full HTML for a Diagram Viewer page, or for the standalone preview of a diagram file.
 *
 * @param svg - innerHTML of the .plantuml-diagram element
 * @param nonce - CSP nonce for the inline script
 * @param bgColor - Optional CSS background color from the preview theme
 * @param viewer - What the page is for: the script that adds the find bar and, in the side
 *   bar, the diagram shown (null for the explanation).
 * @returns Complete HTML string for the webview
 */
export function generateViewerHtml(svg: string, nonce: string, bgColor: string | undefined, viewer: ViewerPage): string {
    const containerBg = bgColor && CSS_COLOR_RE.test(bgColor.trim()) ? bgColor.trim() : '#fff';
    const labels = {
        fit: escapeHtml(vscode.l10n.t('Fit')),
        fitTitle: escapeHtml(vscode.l10n.t('Fit to Window')),
        actualSize: escapeHtml(vscode.l10n.t('Actual Size')),
        actualSizeTitle: escapeHtml(vscode.l10n.t('Actual Size (1:1)')),
        zoomIn: escapeHtml(vscode.l10n.t('Zoom In')),
        zoomOut: escapeHtml(vscode.l10n.t('Zoom Out')),
    };
    const { sideBar } = viewer;
    const caption = sideBar?.shown ? diagramCaption(sideBar.shown.name, sideBar.shown.index) : { before: '', name: '', after: '' };
    const context = JSON.stringify({ preventDefaultContextMenuItems: true, ...(sideBar && { webviewSection: SIDE_BAR_SECTION }) });
    const toolbar = `<div id="toolbar">
    <button id="btn-fit" title="${labels.fitTitle}">${labels.fit}</button>
    <button id="btn-100" title="${labels.actualSizeTitle}">${labels.actualSize}</button>
    <button id="btn-zoom-out" title="${labels.zoomOut}">&minus;</button>
    <span id="zoom-label">100%</span>
    <button id="btn-zoom-in" title="${labels.zoomIn}">+</button>
</div>`;
    return `<!DOCTYPE html>
<html lang="en"${pageToneAttribute(containerBg)}>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: 100%; height: 100%; overflow: hidden; background: ${containerBg}; }
${DIAGRAM_TOOLBAR_STYLE}#viewport.dragging { cursor: grabbing; }
#svg-container {
    transform-origin: 0 0;
    display: inline-block;
    position: absolute; left: 0; top: 0;
    background: ${containerBg};
}
${VIEWER_PAGE_STYLE}${sideBar ? SIDE_BAR_PAGE_STYLE : ''}</style>
</head>
<body data-vscode-context="${escapeHtml(context)}"${sideBar && !sideBar.shown ? ' class="no-diagram"' : ''}>
<div id="viewer-top">${toolbar}</div>
<div id="viewport" tabindex="-1">
    <div id="svg-container">${svg}</div>
</div>
${sideBar ? `<div id="caption"><span>${escapeHtml(caption.before)}</span><span id="caption-name">${escapeHtml(caption.name)}</span><span>${escapeHtml(caption.after)}</span></div>
<p id="help">${escapeHtml(vscode.l10n.t('Right-click a diagram in a preview or Reading View and select Open Diagram > Side Bar to show it here.'))}</p>
` : ''}<script nonce="${nonce}">
(function() {
    var vscodeApi = acquireVsCodeApi();
${getPanZoomScript()}
    // An SVG whose width is a percentage (Mermaid, D2) takes the width of its container, which
    // would shrink with a page narrower than the diagram, on top of the scale. An error has no
    // SVG and keeps the width of its text.
    function sizeContainer() { container.style.width = container.querySelector('svg') ? getSvgNaturalSize().w + 'px' : ''; }
    // Live update from extension host
    window.postToExtension = function(message) { vscodeApi.postMessage(message); };
    var hasInitialFit = false;
    // Number of the opening of the diagram shown; null while none is.
    var shownId = ${sideBar ? sideBar.shown?.id ?? null : PANEL_DIAGRAM_ID};
    window.addEventListener('message', function(e) {
        if (e.data.type === 'updateSvg') {
            container.innerHTML = e.data.svg;
            sizeContainer();
            if (e.data.bgColor && cssColorRe.test(e.data.bgColor.trim())) {
                var bg = e.data.bgColor.trim();
                container.style.background = bg;
                document.body.style.background = bg;
            }
${viewer.standalone ? STANDALONE_UPDATE_SCRIPT : VIEWER_UPDATE_SCRIPT}            // Only fit on first load; subsequent updates preserve zoom/pan
            if (!hasInitialFit) { fitToWindow(); hasInitialFit = true; }
            else { applyTransform(); }
        } else if (e.data.type === 'exportDiagram') {
            handleDiagramAction('save', e.data.format);
        } else if (e.data.type === 'copyDiagram') {
            handleDiagramAction('copy', e.data.format);
        }
    });
${VIEWER_PAGE_SCRIPT}${sideBar ? SIDE_BAR_PAGE_SCRIPT : ''}
    // Initial fit
    sizeContainer();
    fitToWindow();

    // Report each page load; a webview recreated from this HTML gets the current state.
    vscodeApi.postMessage({ type: 'webviewReady' });
})();
</script>
${viewer.scriptUri ? `<script nonce="${nonce}" src="${escapeHtml(viewer.scriptUri)}" data-labels="${escapeHtml(findBarLabelsJson())}"></script>
` : ''}</body>
</html>`;
}
