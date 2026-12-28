/**
 * @module revision-preview
 * @description Read-only preview of a Markdown file at a Git revision.
 *
 * Opens beside the ordinary preview so a changed diagram can be compared rendered,
 * side by side, instead of by reading PlantUML source in a text diff.
 *
 * Deliberately separate from PreviewManager. A revision does not follow the file being
 * edited: it has no editor to scroll with, and must not be confused with the working
 * tree. Keeping it apart means none of the live-preview machinery — editor scroll sync,
 * debounced re-render on edits, save and change handlers — applies or can regress.
 * The page runs the preview's webview script, so the zoom, the text width, the width
 * badge, the navigation buttons, the tables and the diagram viewer work as in the preview, and a
 * link to a file opens it in a new tab of the panel's group, as from a Reading View.
 * An open panel is rendered again only when the settings change or the revision itself
 * moves: a commit moves HEAD, and `git add` changes the index.
 *
 * A Reading View of a revision document (the left side of a Git diff) is rendered here too,
 * in the panel VS Code handed over; its content comes from the document, not from git.
 */
import * as vscode from 'vscode';
import path from 'path';
import fs from 'fs';
import { renderHtmlAsync } from './exporter.js';
import { getNonce, escapeHtml, errorPage, rootFolderOf } from './utils.js';
import { findImageFiles, foldersOutside, resolveLocalImagePaths } from './local-images.js';
import { readFileAtRevision, findRepositoryRoot, findGitDirectories, isGitAvailable, type Revision } from './git.js';
import { RENDER_KEYS, SYNC_MASTER_TIMEOUT_MS, nextPreviewId, changeMarkdownTheme, acceptLinkHref, openLinkAsReadingView } from './preview.js';
import { getScrollSyncScriptTag } from './scroll-sync.js';
import { clearCache } from './plantuml.js';
import { clearServerCache } from './plantuml-server.js';
import { diffViewRendered, handleDiffMessage, trackDiffView } from './diff-views.js';
import { handleServerEvent } from './local-server.js';
import { updateDiagramViewer, closeStaleViewers, disposeViewersOf, setPendingSaveDiagram, handlePngFromPreview, handleCopyResult } from './diagram-viewer.js';
import { trackFindPanel } from './page-find-host.js';
import { clearOutline, trackOutlinePanel } from './outline-view.js';
import { trackZoomPanel, handleZoomChanged, getPreviewZoom, postPreviewZoom } from './preview-zoom.js';
import { trackTextWidthPanel, handleTextColumnChanged, getPreviewTextWidth, postPreviewTextWidth } from './preview-text-width.js';
import { getNavButtonsShown, postNavButtons, trackNavButtonsPanel } from './nav-buttons.js';
import type { Config } from './config.js';

/** View type for the revision preview panels. */
const VIEW_TYPE = 'plantumlMarkdownRevisionPreview';

/** How long the repository must stay unchanged before an open panel reads its revision
 *  again, so the several files one commit or `git add` writes cause a single render. */
const REFRESH_DELAY_MS = 300;

/** One open file-at-revision panel. */
interface RevisionPanel {
    panel: vscode.WebviewPanel;
    /** Preview id owning the diagram viewers opened from this panel. */
    id: number;
    /** Whether its diagrams open in the diagram viewer (`enableDiagramViewer` when the panel opened). */
    enableDiagramViewer: boolean;
    /** Whether the panel shows an error page, which has no script. */
    showsError: boolean;
    filePath: string;
    revision: Revision;
    /** The document a Reading View shows, or null for a panel opened by the command. VS Code owns the panel of a document. */
    document: vscode.TextDocument | null;
    /** Content at the revision last read, or null when the file does not exist there. */
    content: string | null;
    /** Content the page shows, or null when it shows an error page or nothing yet. */
    renderedText: string | null;
    /** Pending read after a change in the repository. */
    refreshTimer: ReturnType<typeof setTimeout> | null;
    /** Sequence number of the latest read; an older read that finishes later is dropped. */
    readSeq: number;
    /** Sequence number of the latest render; an older render that finishes later is dropped. */
    renderSeq: number;
    /** Watchers of the files git writes when HEAD moves or the index changes, or of the changes of the document. */
    watchers: vscode.Disposable[];
}

/** Open panels keyed by `<filePath>\n<ref>` so re-running the command reuses a panel. */
const panels = new Map<string, RevisionPanel>();

/** Configuration the panels were last rendered with. */
let lastConfig: Config | null = null;

/** Output channel for logging (shared with the extension). */
let outputChannel: vscode.OutputChannel | null = null;

/**
 * Set the shared output channel for logging.
 *
 * @param channel - VS Code output channel to write log messages to.
 */
export function setRevisionPreviewOutputChannel(channel: vscode.OutputChannel): void {
    outputChannel = channel;
}

/** Key identifying one file-at-revision panel. */
function panelKey(filePath: string, revision: Revision): string {
    return `${filePath}\n${revision.ref}`;
}

/** Build the panel title, e.g. `design.md (HEAD)`. */
function makeTitle(filePath: string, revision: Revision): string {
    return `${path.basename(filePath)} (${revision.label})`;
}

/** Roots the webview may load local files from. Mirrors the live preview: the workspace
 *  folder when the file is inside one, otherwise the file's own directory. Without this
 *  the webview blocks every local image the document references. */
function buildLocalResourceRoots(filePath: string, config: Config): vscode.Uri[] {
    const roots = [vscode.Uri.file(__dirname)];
    if (!config.allowLocalImages) return roots;
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
    roots.push(workspaceFolder ? workspaceFolder.uri : vscode.Uri.file(path.dirname(filePath)));
    return roots;
}

/** Assemble the render options a webview needs (CSP, Mermaid, KaTeX, the preview's script). */
async function buildRenderOptions(
    panel: vscode.WebviewPanel, config: Config, nonce: string, enableDiagramViewer: boolean,
): Promise<Record<string, unknown>> {
    const mermaidUri = panel.webview
        .asWebviewUri(vscode.Uri.file(path.join(__dirname, 'mermaid.min.js'))).toString();
    const scrollSyncUri = panel.webview
        .asWebviewUri(vscode.Uri.file(path.join(__dirname, 'scroll-sync-webview.js'))).toString();

    let katexCssHtml = '';
    if (config.enableMath) {
        try {
            let katexCss = await fs.promises.readFile(path.join(__dirname, 'katex.min.css'), 'utf-8');
            const fontsBaseUri = panel.webview
                .asWebviewUri(vscode.Uri.file(path.join(__dirname, 'fonts'))).toString();
            katexCss = katexCss.replace(/url\(fonts\//g, `url(${fontsBaseUri}/`);
            katexCssHtml = `\n  <style id="katex-css">${katexCss}</style>`;
        } catch { /* KaTeX CSS not found — skip */ }
    }

    return {
        showFrontMatter: config.showFrontMatter,
        // The line anchors keep the line in place when the zoom or the text column changes.
        sourceMap: true,
        // The preview's script, without an initial position (no editor); links to files open as from a Reading View.
        scriptHtml: getScrollSyncScriptTag(-1, -1, nonce, vscode.l10n.t('Rendering...'), SYNC_MASTER_TIMEOUT_MS, scrollSyncUri, '', false, enableDiagramViewer, false, true),
        cspNonce: nonce,
        cspSource: panel.webview.cspSource,
        lang: vscode.env.language,
        allowHttpImages: config.allowHttpImages,
        mermaidScriptUri: mermaidUri,
        mermaidTheme: config.mermaidTheme,
        mermaidLayout: config.mermaidLayout,
        mermaidScale: config.mermaidScale,
        navTopTitle: vscode.l10n.t('Go to top'),
        navBottomTitle: vscode.l10n.t('Go to bottom'),
        navReloadTitle: vscode.l10n.t('Reload'),
        navTocTitle: vscode.l10n.t('Table of Contents'),
        katexCssHtml,
        enableMath: config.enableMath,
        previewZoom: getPreviewZoom(),
        previewTextWidth: getPreviewTextWidth(),
        showNavButtons: getNavButtonsShown(),
        textWidthFullLabel: vscode.l10n.t('Full'),
        fontAliasing: config.fontAliasing,
    };
}

/** Content of `entry` now: the text of its document, or the file at its revision. */
async function readContent(entry: RevisionPanel): Promise<string | null> {
    return entry.document ? entry.document.getText() : readFileAtRevision(entry.filePath, entry.revision);
}

/** Banner marking the panel as a fixed snapshot, so it is never mistaken for the file. */
function revisionBanner(filePath: string, revision: Revision): string {
    const text = vscode.l10n.t(
        'Read-only snapshot of {0} at {1}. It does not follow your edits.',
        path.basename(filePath), revision.label,
    );
    // The page leaves 46px above the document; the banner rises 30px into it to sit where it did before.
    return `<div style="position:sticky;top:0;z-index:10;padding:6px 12px;margin:-30px 0 1em;`
        + `border-bottom:1px solid rgba(127,127,127,0.4);opacity:0.85;font-size:0.85em;">`
        + `${escapeHtml(text)}</div>`;
}

/** Whether `entry` is still the open panel for its file and revision. */
function isOpen(entry: RevisionPanel): boolean {
    return panels.get(panelKey(entry.filePath, entry.revision)) === entry;
}

/** Stop the pending read and the watchers of a panel that is closing. */
function releasePanel(entry: RevisionPanel): void {
    if (entry.refreshTimer) { clearTimeout(entry.refreshTimer); entry.refreshTimer = null; }
    for (const watcher of entry.watchers) watcher.dispose();
    entry.watchers = [];
}

/**
 * Render the content of `entry` with `config`. A render overtaken by a later one, or
 * finishing after the panel closed, leaves the panel alone.
 *
 * @param entry - Panel to render.
 * @param config - Configuration to render with.
 */
async function renderPanel(entry: RevisionPanel, config: Config): Promise<void> {
    const { panel, filePath, revision, content } = entry;
    const mySeq = ++entry.renderSeq;

    let page: string;
    let isErrorPage = false;
    let imageFolders: Iterable<string> = [];
    if (content === null) {
        // The revision moved past the file (removed, or unstaged from the index).
        page = errorPage(vscode.l10n.t('{0} does not exist at {1}.', path.basename(filePath), revision.label));
        isErrorPage = true;
    } else {
        try {
            const nonce = getNonce();
            const options = { ...await buildRenderOptions(panel, config, nonce, entry.enableDiagramViewer), mayBeInDiff: entry.document !== null };
            const title = makeTitle(filePath, revision);
            let html = await renderHtmlAsync(content, title, config, options);
            if (config.allowLocalImages) {
                // Images are taken from the working tree, not from the revision: extracting
                // every referenced blob would mean a git call per image, and a stale-looking
                // picture beats a broken one. Diagrams — the point of this panel — are
                // rendered from the revision's own source either way.
                const webview = panel.webview;
                const images = await findImageFiles(html, path.dirname(filePath), rootFolderOf(filePath));
                imageFolders = images.folders;
                html = resolveLocalImagePaths(
                    html,
                    images.files,
                    (absPath) => webview.asWebviewUri(vscode.Uri.file(absPath)).toString(),
                );
            }
            // Safe as a plain replace: the template's own <body> precedes any rendered
            // content, and replace() without /g substitutes only that first match.
            // A Reading View has no banner: the tab names the revision, and both sides of a diff start at the same height.
            page = entry.document ? html : html.replace(/<body([^>]*)>/, `<body$1>${revisionBanner(filePath, revision)}`);
        } catch (err) {
            page = errorPage((err as Error).message);
            isErrorPage = true;
        }
    }
    if (entry.renderSeq !== mySeq || !isOpen(entry)) return;
    // The error page has no script to update the viewers opened from the panel.
    if (isErrorPage) disposeViewersOf(entry.id);
    entry.showsError = isErrorPage;
    if (isErrorPage) clearOutline(entry.panel);
    // Settings may have changed since the panel was created.
    const roots = buildLocalResourceRoots(filePath, config);
    panel.webview.options = {
        enableScripts: true,
        localResourceRoots: [...roots, ...foldersOutside(imageFolders, roots.map(uri => uri.fsPath)).map(folder => vscode.Uri.file(folder))],
    };
    panel.webview.html = page;
    entry.renderedText = isErrorPage ? null : content;
    diffViewRendered(panel);
}

/** A message the page's script posts (scroll-sync-webview.ts); the others are for the preview's editor sync. */
interface PageMessage {
    type?: string;
    zoom?: unknown;
    column?: unknown;
    width?: unknown;
    diagramIndex?: number;
    svg?: string;
    bgColor?: string;
    count?: number;
    diagramType?: string;
    plantumlIndex?: number;
    svgFile?: string;
    data?: string;
    success?: boolean;
    href?: unknown;
    line?: unknown;
}

/**
 * Handle a message from the page of a panel: a page load gets the current zoom and text
 * width (the page ignores the ones it has), and the zoom, the column, the reload button
 * and the diagram viewer are handled as in the preview. A link to a file opens from the
 * working tree, taken from the folder of the file, as from a Reading View.
 *
 * @param entry - Panel whose page posted the message.
 * @param message - The message.
 */
function handlePageMessage(entry: RevisionPanel, message: PageMessage): void {
    if (handleDiffMessage(entry.panel, message)) return;
    if (message.type === 'webviewReady') {
        diffViewRendered(entry.panel);
        postPreviewZoom(entry.panel);
        postPreviewTextWidth(entry.panel, true);
        postNavButtons(entry.panel);
    } else if (message.type === 'zoomChanged') {
        handleZoomChanged(entry.panel, message.zoom);
    } else if (message.type === 'textColumnChanged') {
        handleTextColumnChanged(entry.panel, message.column, message.width);
    } else if (message.type === 'reload') {
        void reloadPanel(entry);
    } else if (message.type === 'openLink') {
        const log = (line: string): void => { outputChannel?.appendLine(line); };
        if (acceptLinkHref(message.href, log)) void openLinkAsReadingView(message.href, entry.filePath, entry.panel.viewColumn, log);
    } else if (entry.enableDiagramViewer && message.type === 'updateDiagramViewer') {
        updateDiagramViewer(entry.id, message.diagramIndex!, message.svg!, message.bgColor);
    } else if (entry.enableDiagramViewer && message.type === 'diagramCount') {
        closeStaleViewers(entry.id, message.count!);
    } else if (entry.enableDiagramViewer && message.type === 'saveDiagramContext') {
        setPendingSaveDiagram(entry.id, makeTitle(entry.filePath, entry.revision), message.svg!, message.diagramIndex!, message.bgColor, message.diagramType, message.plantumlIndex, message.svgFile, entry.filePath);
    } else if (entry.enableDiagramViewer && message.type === 'exportDiagramFromPreview') {
        void handlePngFromPreview(message.data!);
    } else if (entry.enableDiagramViewer && message.type === 'copyDiagramFromPreview') {
        handleCopyResult(!!message.success);
    }
}

/** Read the revision of `entry` again and render it, changed or not, with the diagram caches
 *  cleared and a stopped local server started again (the page's reload button, as in the preview). */
async function reloadPanel(entry: RevisionPanel): Promise<void> {
    clearCache();
    clearServerCache();
    // Before the render: a server that stopped retrying starts again, and this render waits for that start.
    if (lastConfig) handleServerEvent(lastConfig, { checkJava: true });
    const mySeq = ++entry.readSeq;
    const content = await readContent(entry);
    if (entry.readSeq !== mySeq || !isOpen(entry) || !lastConfig) return;
    entry.content = content;
    await renderPanel(entry, lastConfig);
}

/** Read the revision of `entry` again and render it when its content changed. */
async function refreshPanel(entry: RevisionPanel): Promise<void> {
    const mySeq = ++entry.readSeq;
    const content = await readContent(entry);
    if (entry.readSeq !== mySeq || !isOpen(entry) || !lastConfig) return;
    // git also rewrites the index when it only refreshes file timestamps (`git status`
    // does), so an unchanged content is not rendered again.
    if (content === entry.content) return;
    entry.content = content;
    await renderPanel(entry, lastConfig);
}

/**
 * Read the revision of `entry` again once the repository has stayed unchanged for
 * {@link REFRESH_DELAY_MS}; a change during the wait postpones the read.
 */
function scheduleRefresh(entry: RevisionPanel): void {
    if (entry.refreshTimer) clearTimeout(entry.refreshTimer);
    entry.refreshTimer = setTimeout(() => {
        entry.refreshTimer = null;
        void refreshPanel(entry);
    }, REFRESH_DELAY_MS);
}

/**
 * Watch the files git writes when HEAD moves or the index changes, and read the
 * revision of `entry` again after each change.
 *
 * @param entry - Panel to keep current.
 */
async function watchRepository(entry: RevisionPanel): Promise<void> {
    const dirs = await findGitDirectories(entry.filePath);
    if (!dirs || !isOpen(entry)) return;
    const patterns = [
        // HEAD and the index belong to the working tree (a linked worktree has its own).
        new vscode.RelativePattern(vscode.Uri.file(dirs.gitDir), '{HEAD,index}'),
        // A commit moves the branch HEAD names, not HEAD itself; branches are shared by every worktree.
        new vscode.RelativePattern(vscode.Uri.file(dirs.commonDir), '{packed-refs,refs/**}'),
    ];
    for (const pattern of patterns) {
        const watcher = vscode.workspace.createFileSystemWatcher(pattern);
        const onChange = (): void => scheduleRefresh(entry);
        watcher.onDidCreate(onChange);
        watcher.onDidChange(onChange);
        watcher.onDidDelete(onChange);
        entry.watchers.push(watcher);
    }
    // Pick up a commit or `git add` made between the first read and the watchers being registered.
    scheduleRefresh(entry);
}

/**
 * Register a new panel: it follows the shared zoom and text width, as the preview does, and
 * its page's messages are handled until the panel closes.
 *
 * @param entry - Panel to register.
 */
function trackPanel(entry: RevisionPanel): void {
    const { panel, filePath } = entry;
    const key = panelKey(filePath, entry.revision);
    panels.set(key, entry);
    trackZoomPanel(panel);
    trackTextWidthPanel(panel, () => filePath);
    trackNavButtonsPanel(panel);
    trackOutlinePanel(panel, () => makeTitle(filePath, entry.revision), () => `${makeTitle(filePath, entry.revision)}\n${filePath}`);
    const messages = panel.webview.onDidReceiveMessage((message: PageMessage) => handlePageMessage(entry, message));
    // Only clear the entry if it still points at this panel, so a disposal can never
    // evict a newer panel that has since taken the key.
    panel.onDidDispose(() => {
        messages.dispose();
        disposeViewersOf(entry.id);
        releasePanel(entry);
        if (panels.get(key) === entry) panels.delete(key);
    });
}

/**
 * Show a Markdown document that is not a file (`git:` and other revisions) in the panel VS Code
 * handed over for a Reading View, such as the left side of a Git diff.
 *
 * @param document - The document of the tab.
 * @param panel - The panel VS Code handed over; VS Code disposes it.
 * @param config - Current extension configuration.
 * @returns Settles when the first render ends.
 */
export async function showRevisionDocument(
    document: vscode.TextDocument, panel: vscode.WebviewPanel, config: Config,
): Promise<void> {
    const id = nextPreviewId();
    const entry: RevisionPanel = {
        panel, id,
        enableDiagramViewer: vscode.workspace.getConfiguration('plantumlMarkdownPreview').get<boolean>('enableDiagramViewer', true),
        showsError: false,
        filePath: document.uri.fsPath,
        // The id keeps apart the panels of one document (VS Code can split a custom editor).
        revision: { ref: `${document.uri.toString()}\n${id}`, label: document.uri.scheme },
        document, content: document.getText(), renderedText: null, refreshTimer: null, readSeq: 0, renderSeq: 0, watchers: [],
    };
    trackPanel(entry);
    // The provider of the document changes its text when the revision moves.
    entry.watchers.push(vscode.workspace.onDidChangeTextDocument(event => {
        if (event.document === document) scheduleRefresh(entry);
    }));
    trackDiffView({ panel, uri: document.uri, renderedText: () => entry.renderedText });
    lastConfig = config;
    await renderPanel(entry, config);
}

/**
 * Open (or focus) a read-only preview of `filePath` at `revision`.
 *
 * @param filePath - Absolute path to the Markdown file in the working tree.
 * @param revision - Revision to render.
 * @param getConfig - Reads the current extension configuration.
 */
export async function openRevisionPreview(
    filePath: string, revision: Revision, getConfig: () => Config,
): Promise<void> {
    if (!await findRepositoryRoot(filePath)) {
        // Distinguish "no git on this machine" from "this file is not in a repository":
        // both fail the same way, and blaming the workspace for a missing git is a dead end.
        const message = await isGitAvailable()
            ? vscode.l10n.t('{0} is not inside a Git repository.', path.basename(filePath))
            : vscode.l10n.t('Git was not found. Install Git or make sure it is on your PATH.');
        vscode.window.showErrorMessage(message);
        return;
    }

    // Read before touching the panel. A ref is not fixed over time — HEAD moves on every
    // commit and the index changes on every `git add` — so re-running the command on an
    // already-open panel must show the ref's current content, not what it held when the
    // panel was first opened.
    const content = await readFileAtRevision(filePath, revision);
    if (content === null) {
        vscode.window.showErrorMessage(vscode.l10n.t(
            '{0} does not exist at {1}.', path.basename(filePath), revision.label));
        return;
    }
    // Read the config after the git waits, so a setting changed in the meantime is not overwritten by the older value.
    const config = getConfig();

    // Everything that can yield has happened by now. Looking the panel up and registering
    // it must stay a single synchronous run: introduce an `await` between the two and
    // concurrent invocations of the command would each create a panel, the later one
    // orphaning the earlier.
    const key = panelKey(filePath, revision);
    let entry = panels.get(key);
    if (entry) {
        entry.panel.reveal(entry.panel.viewColumn, true);
        scheduleRefresh(entry);
    } else {
        const panel = vscode.window.createWebviewPanel(
            VIEW_TYPE,
            makeTitle(filePath, revision),
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
            {
                enableScripts: true,
                localResourceRoots: buildLocalResourceRoots(filePath, config),
                // The panel re-renders only when the settings or the revision change, so
                // keeping it alive while hidden costs little and avoids a blank panel on revisit.
                retainContextWhenHidden: true,
            },
        );
        trackFindPanel(panel);
        const created: RevisionPanel = {
            panel, id: nextPreviewId(),
            enableDiagramViewer: vscode.workspace.getConfiguration('plantumlMarkdownPreview').get<boolean>('enableDiagramViewer', true),
            showsError: false,
            filePath, revision, document: null, content, renderedText: null, refreshTimer: null, readSeq: 0, renderSeq: 0, watchers: [],
        };
        entry = created;
        trackPanel(created);
        void watchRepository(created);
    }
    // Drop the result of a refresh read still in flight; the scheduled refresh reads the revision again.
    entry.readSeq++;
    entry.content = content;
    lastConfig = config;
    await renderPanel(entry, config);
}

/**
 * Render every open revision preview again when a setting that affects rendering changed.
 *
 * @param config - New configuration.
 */
export function updateRevisionPreviewConfig(config: Config): void {
    const previous = lastConfig;
    lastConfig = config;
    if (previous && !RENDER_KEYS.some(key => previous[key] !== config[key])) return;
    for (const entry of panels.values()) void renderPanel(entry, config);
}

/**
 * The revision preview in front, for the commands of its right-click menu and of the Command Palette.
 *
 * @returns Its preview id, its panel, the file it shows, the revision's label, the content at the revision and whether it
 *   shows an error page, or undefined when none is active.
 */
export function getActiveRevisionPreview(): { id: number; panel: vscode.WebviewPanel; filePath: string; label: string; content: string | null; showsError: boolean } | undefined {
    for (const entry of panels.values()) {
        if (entry.panel.active) {
            return { id: entry.id, panel: entry.panel, filePath: entry.filePath, label: entry.revision.label, content: entry.content, showsError: entry.showsError };
        }
    }
    return undefined;
}

/**
 * Show the theme QuickPick for the revision preview in front, as the preview's title bar button does.
 *
 * @returns False when no revision preview is active.
 */
export function changeActiveRevisionTheme(): boolean {
    for (const entry of panels.values()) {
        if (!entry.panel.active) continue;
        void changeMarkdownTheme(lastConfig, () => isOpen(entry));
        return true;
    }
    return false;
}

/** Title and markup of every open revision preview. Observation point for integration
 *  tests: VS Code offers no API to read a webview panel's HTML from outside. */
export function getOpenRevisionPreviews(): { title: string; html: string }[] {
    return [...panels.values()].map(({ panel }) => ({ title: panel.title, html: panel.webview.html }));
}

/** Dispose every open revision preview. Called on extension deactivation. */
export function disposeRevisionPreviews(): void {
    for (const entry of panels.values()) {
        releasePanel(entry);
        if (!entry.document) entry.panel.dispose();
    }
    panels.clear();
    lastConfig = null;
}
