/**
 * @module preview
 * @description WebviewPanel-based Markdown preview manager.
 *
 * Responsibilities:
 * - Create / reuse a WebviewPanel and render Markdown with PlantUML inline SVG
 * - Two-stage debounce: no-diagram-change -> debounceNoDiagramChangeMs,
 *   diagram-change -> debounceDiagramChangeMs
 * - Immediate refresh on file save (cancels pending debounce)
 * - Bidirectional scroll sync between editor and preview (syncMaster state machine)
 * - Re-render on settings change via updateConfig()
 * - Opens the file a link points to in a new tab: the source in the source's editor group from the preview, a Reading View in its own editor group from a Reading View
 */
import * as vscode from 'vscode';
import path from 'path';
import fs from 'fs';
import { renderHtmlAsync, renderBodyAsync, readSourceDiagrams, type SourceDiagrams, getThemeCss, VSCODE_THEME_KEYS, LIGHT_THEME_KEYS, DARK_THEME_KEYS } from './exporter.js';
import { listThemesAsync, prefetchThemes, clearCache, resolveIncludePath, collectIncludePaths, renderAllLocal } from './plantuml.js';
import { clearServerCache, renderToSvgServer } from './plantuml-server.js';
import { getLocalServerUrl, isLocalServerRunning, handleServerEvent } from './local-server.js';
import { scalePlantUmlSvg, scaleD2Svg } from './renderer.js';
import { extractD2ErrorMessage, renderD2ToSvg } from './d2-renderer.js';
import { getScrollSyncScriptTag } from './scroll-sync.js';
import { getNonce, INCLUDE_DIRECTIVE_RE, escapeHtml, errorHtml, errorPage, buildThemeItems, showThemeQuickPick, isLiveSourceUri, findLiveSourceDocument, rootFolderOf, pathKey } from './utils.js';
import { fileNameWithoutExtension, isMarkdownFile } from './markdown-files.js';
import { CONFIG_SECTION, MERMAID_THEME_KEYS, D2_THEME_KEYS, D2_THEME_MAP, type Config } from './config.js';
import { updateDiagramViewer, closeStaleViewers, disposeViewersOf, releaseDiagramsOf, setPendingSaveDiagram, getPendingDiagramContext, handlePngFromPreview, handleCopyResult } from './diagram-viewer.js';
import type { AdoptedPanel, MarkdownReadingView } from './reading-view.js';
import { takeSourcePosition, takeSourceMovedByReadingView, setLinkFragment, takeLinkFragment, clearLinkFragment } from './reading-view-position.js';
import { LOADING_OVERLAY_ID } from './loading-overlay.js';
import { trackFindPanel } from './page-find-host.js';
import { trackOutlinePanel } from './outline-view.js';
import { trackZoomPanel, handleZoomChanged, getPreviewZoom, postPreviewZoom } from './preview-zoom.js';
import { trackTextWidthPanel, handleTextColumnChanged, getPreviewTextWidth, postPreviewTextWidth } from './preview-text-width.js';
import { getNavButtonsShown, postNavButtons, trackNavButtonsPanel } from './nav-buttons.js';
import type { PreviewTextWidth } from './config.js';
import {
    MAX_LINK_HREF_LENGTH, resolveLinkHref, markdownFallbackPath, classifyLinkTarget, parseLineFragment, rootedPath,
    type LinkPath, type LinkPathEnv, type LinkTargetKind,
} from './link-open.js';
import { findImageFiles, foldersOutside, resolveLocalImagePaths, searchesDiskRoot } from './local-images.js';
import { READING_VIEW_TYPES, readingViewTypeForFile } from './preview-editor.js';
import { allReadingViews } from './preview-registry.js';
import { diffViewRendered, handleDiffMessage } from './diff-views.js';

/** Config keys that affect &lt;head&gt; content and require a full HTML reload. */
const HEAD_KEYS = new Set(['allowLocalImages', 'allowHttpImages', 'mermaidScale', 'enableMath', 'tableVerticalAlign', 'fontAliasing', 'previewFontFamily', 'previewFontSize', 'previewCodeFontFamily']);

/** Scroll sync state: which side currently owns the scroll. */
type SyncMaster = 'none' | 'editor' | 'preview';

/** Timeout (ms) for auto-resetting syncMaster to 'none'. Shared with scroll-sync.ts. */
export const SYNC_MASTER_TIMEOUT_MS = 300;


/** Property keys that affect rendering output. */
export const RENDER_KEYS = ['plantumlJarPath', 'javaPath', 'dotPath', 'plantumlTheme', 'plantumlScale', 'previewTheme', 'allowLocalImages', 'allowHttpImages', 'mode', 'plantumlServerUrl', 'plantumlLocalServerPort', 'mermaidTheme', 'mermaidLayout', 'mermaidScale', 'enableMath', 'tableVerticalAlign', 'showFrontMatter', 'plantumlIncludePath', 'd2Theme', 'd2Layout', 'd2Scale', 'fontAliasing', 'previewFontFamily', 'previewFontSize', 'previewCodeFontFamily'] as const;

/** Source of preview ids; each PreviewManager and each revision preview takes the next one. */
let previewIdSeq = 0;

/**
 * Take the next preview id, which owns the diagram viewers opened from that preview.
 *
 * @returns The id.
 */
export function nextPreviewId(): number {
    return ++previewIdSeq;
}

/** The diagrams of a text that has none. */
const NO_DIAGRAMS: SourceDiagrams = { plantuml: [], mermaid: [], d2: [], rest: '' };

// =====================================================================
// Links to files
// =====================================================================

/** Path functions and the Markdown test the links are resolved with. */
const LINK_PATH_ENV: LinkPathEnv = { path, isMarkdown: isMarkdownFile };

/** A link's target: its path, the text after `#`, and how it opens. */
interface LinkTarget {
    path: string;
    fragment: string;
    kind: LinkTargetKind;
}

/**
 * What is at a path.
 *
 * @param filePath - Absolute path.
 * @returns Whether a file or a folder is there, and whether it is a folder.
 */
async function statLinkPath(filePath: string): Promise<{ exists: boolean; isDirectory: boolean }> {
    try {
        const stat = await fs.promises.stat(filePath);
        return { exists: true, isDirectory: stat.isDirectory() };
    } catch {
        return { exists: false, isDirectory: false };
    }
}

/**
 * Look up the path a link resolved to: the whole link as a name, then the link read with a `#`,
 * or the name with `.md`.
 *
 * @param resolved - The path, and the reading with a `#` if there is one.
 * @returns The path that was found, or the last one tried or the path itself when nothing is there.
 */
async function lookUpLinkPath(resolved: { path: string; atHash?: LinkPath }): Promise<LinkPath & { exists: boolean; isDirectory: boolean }> {
    let targetPath = vscode.Uri.file(resolved.path).fsPath;
    let fragment = '';
    let state = await statLinkPath(targetPath);
    if (!state.exists && resolved.atHash) {
        // No file named with the `#`: [Notes](a.md#h) opens a.md at the heading h.
        targetPath = vscode.Uri.file(resolved.atHash.path).fsPath;
        fragment = resolved.atHash.fragment;
        state = await statLinkPath(targetPath);
    } else if (!state.exists) {
        // The built-in preview also tries the name with .md: [Setup](setup) opens setup.md.
        const fallback = markdownFallbackPath(targetPath, LINK_PATH_ENV);
        const fallbackState = fallback ? await statLinkPath(fallback) : null;
        if (fallback && fallbackState?.exists) {
            targetPath = vscode.Uri.file(fallback).fsPath;
            state = fallbackState;
        }
    }
    return { path: targetPath, fragment, ...state };
}

/**
 * Find where a link of a view points and how its target opens. A path starting with `/` while no
 * workspace is open shows an error instead. Except on Windows, a path starting with `/` that is not in the
 * workspace folder is looked up from the root of the disk.
 *
 * @param href - The link's `href`.
 * @param sourcePath - Absolute path of the file the view shows.
 * @returns The target, or null when the link opens nothing.
 */
async function findLinkTarget(href: string, sourcePath: string): Promise<LinkTarget | null> {
    const resolved = resolveLinkHref(href, sourcePath, rootFolderOf(sourcePath), LINK_PATH_ENV);
    if (!resolved) return null;
    let found = resolved.kind === 'path' ? await lookUpLinkPath(resolved) : null;
    if (!found?.exists && searchesDiskRoot() && rootedPath(href, path) !== null) {
        const onDisk = resolveLinkHref(href, sourcePath, path.sep, LINK_PATH_ENV);
        const foundOnDisk = onDisk?.kind === 'path' ? await lookUpLinkPath(onDisk) : null;
        if (foundOnDisk?.exists) found = foundOnDisk;
    }
    if (!found) {
        void vscode.window.showErrorMessage(vscode.l10n.t('Cannot locate the link target because no workspace is open: {0}', href));
        return null;
    }
    const languageId = findLiveSourceDocument(found.path)?.languageId;
    return {
        path: found.path, fragment: found.fragment,
        kind: classifyLinkTarget(found.path, { exists: found.exists, isDirectory: found.isDirectory, languageId }, LINK_PATH_ENV),
    };
}

/**
 * The lines a link to a file that is not Markdown selects.
 *
 * @param fragment - Text after `#` in the link.
 * @returns The range, or undefined when the text names no lines.
 */
function linkSelection(fragment: string): vscode.Range | undefined {
    const lines = parseLineFragment(fragment);
    return lines ? new vscode.Range(lines.startLine, lines.startCharacter, lines.endLine, lines.endCharacter) : undefined;
}

/**
 * Check the `href` a page posted with `openLink`: one that is not a string, or is longer than
 * MAX_LINK_HREF_LENGTH, opens nothing and is logged.
 *
 * @param href - The posted `href`.
 * @param log - Writes a line to the output channel.
 * @returns True when the link may be opened.
 */
export function acceptLinkHref(href: unknown, log: (line: string) => void): href is string {
    if (typeof href === 'string' && href.length <= MAX_LINK_HREF_LENGTH) return true;
    const what = typeof href === 'string' ? `of ${href.length} characters` : `of type ${typeof href}`;
    log(`[link] Did not open a link ${what}`);
    return false;
}

/**
 * Open what a link of a Reading View (or a revision preview) points to in a new tab of its
 * editor group: a Markdown or diagram file in its Reading View, any other file with `vscode.open`,
 * a folder in the Explorer. A Reading View already in the group comes to the front.
 *
 * @param href - The link's `href`.
 * @param sourcePath - Absolute path of the file the view shows; a relative link is taken from its folder.
 * @param viewColumn - Editor group of the view.
 * @param log - Writes a line to the output channel.
 */
export async function openLinkAsReadingView(href: string, sourcePath: string, viewColumn: vscode.ViewColumn | undefined, log: (line: string) => void): Promise<void> {
    const target = await findLinkTarget(href, sourcePath);
    if (!target) return;
    const uri = vscode.Uri.file(target.path);
    const options = { viewColumn, preview: false };
    try {
        if (target.kind === 'folder') {
            await vscode.commands.executeCommand('revealInExplorer', uri);
        } else if (target.kind === 'markdown' || target.kind === 'diagram') {
            const viewType = target.kind === 'markdown' ? READING_VIEW_TYPES.markdown : readingViewTypeForFile(target.path)!;
            // A tab already in the group comes to the front without rendering: it is sent the text after `#`.
            const existing = target.kind === 'markdown' && target.fragment !== '' && hasReadingViewTab(target.path, viewType, viewColumn);
            // A new tab takes the text after `#` with its first render.
            if (target.kind === 'markdown' && target.fragment !== '' && !existing) setLinkFragment(target.path, target.fragment);
            // No fragment on the URI: another fragment is another resource, which would open another tab.
            await vscode.commands.executeCommand('vscode.openWith', uri, viewType, options);
            if (existing) {
                const shown = allReadingViews().find(entry => entry.rendered && entry.view.kind === 'markdown'
                    && entry.panel.viewColumn === viewColumn && entry.panel.visible && entry.view.filePath() === target.path);
                if (shown?.rendered && shown.view.kind === 'markdown') shown.view.jumpToLinkFragment(target.fragment);
            }
        } else {
            await vscode.commands.executeCommand('vscode.open', uri, { ...options, selection: linkSelection(target.fragment) });
        }
    } catch (err) {
        clearLinkFragment(target.path);
        log(`[link] Could not open ${target.path}: ${err}`);
    }
}

/**
 * Whether an editor group has a tab of a file's Reading View.
 *
 * @param filePath - Absolute path of the file.
 * @param viewType - View type of the Reading View.
 * @param viewColumn - The editor group.
 * @returns True when the group has the tab.
 */
function hasReadingViewTab(filePath: string, viewType: string, viewColumn: vscode.ViewColumn | undefined): boolean {
    const group = vscode.window.tabGroups.all.find(g => g.viewColumn === viewColumn);
    return !!group?.tabs.some(tab => tab.input instanceof vscode.TabInputCustom
        && tab.input.viewType === viewType && tab.input.uri.fsPath === filePath);
}

// =====================================================================
// PreviewManager class
// =====================================================================

/**
 * Encapsulates all preview state and behaviour in a single Disposable class.
 *
 * The preview is instantiated once in extension.ts activate() and pushed to
 * context.subscriptions so dispose() is called automatically on deactivation.
 * A Reading View instance shows one file in a panel VS Code hands over (see
 * {@link createMarkdownReadingView}); it never disposes that panel.
 */
export class PreviewManager implements vscode.Disposable {
    // -- injected dependencies ----------------------------------------
    private readonly outputChannel: vscode.OutputChannel;
    /** Identifies this preview to the diagram viewers it opens. */
    private readonly id = nextPreviewId();
    /** True when the panel was handed over by VS Code rather than created here. */
    private readonly adopted: boolean;

    // -- panel / file -------------------------------------------------
    private panel: vscode.WebviewPanel | null = null;
    private currentFilePath: string | null = null;
    private lastConfig: Config | null = null;

    // -- event disposables --------------------------------------------
    private messageDisposable: vscode.Disposable | null = null;
    private saveDisposable: vscode.Disposable | null = null;
    private changeDisposable: vscode.Disposable | null = null;
    private scrollDisposable: vscode.Disposable | null = null;
    private disposeDisposable: vscode.Disposable | null = null;
    private viewStateDisposable: vscode.Disposable | null = null;
    /** Keeps the panel among the webviews that follow the shared zoom level. */
    private zoomTracking: vscode.Disposable | null = null;
    /** Keeps the panel among the webviews that follow the text width setting and report their column. */
    private textWidthTracking: vscode.Disposable | null = null;

    // -- timers / async -----------------------------------------------
    private debounceTimer: ReturnType<typeof setTimeout> | null = null;
    private loadingRenderTimer: ReturnType<typeof setTimeout> | null = null;
    private loadingResolve: (() => void) | null = null;
    private firstRenderResolve: (() => void) | null = null;
    private renderAbortController: AbortController | null = null;
    private suppressLoadingNotification = false;
    private syncMasterTimer: ReturnType<typeof setTimeout> | null = null;

    // -- render state -------------------------------------------------
    private lastDiagramContent = '';
    private lastScrollLine = -1;
    private lastMaxTopLine = -1;
    private lastAtBottom = false;
    /** Reading View: source line at its middle after it last scrolled, or null before it scrolls. */
    private scrolledLine: number | null = null;
    /** Whether the page in the webview reported that it could not load the Mermaid library. */
    private mermaidLoadFailed = false;
    private renderSeq = 0;
    private initialHtmlSet = false;
    private initialHtmlHadMermaid = false;
    private pendingScrollRestore = false;
    private lastRenderFailed = false;
    /** Text after `#` of the link that opened a file, until a render of that file takes it. */
    private linkFragment: { filePath: string; fragment: string } | null = null;
    /** Whether the page last assigned to `webview.html` has posted `webviewReady`.
     *  A later `webviewReady` comes from a webview VS Code recreated from that HTML. */
    private webviewLoaded = false;
    /** Token embedded in the page last assigned to `webview.html` and posted back with
     *  its `webviewReady`; null for a page without the preview script. A load reported
     *  with another token comes from a page replaced since. */
    private pageToken: string | null = null;
    /** Source of page tokens; never reset, so a token is not reused by a later page. */
    private pageSeq = 0;
    /** Zoom (%) the page last assigned to `webview.html` was built with. */
    private pageZoom = 100;
    /** Text width setting the page last assigned to `webview.html` was built with. */
    private pageTextWidth: PreviewTextWidth = 'fixed';
    /** Whether the page was built with the navigation buttons shown. */
    private pageNavButtons = true;
    /** Preview theme the page was built with. */
    private pageTheme: string | undefined;
    /** The render of the whole page in progress, or null; an edit of a diagram does not cut it short. */
    private fullRenderController: AbortController | null = null;
    /** Folders of images that are outside the other resource roots. They stay until the panel
     *  closes, so switching documents does not reload the webview again. */
    private imageRoots: string[] = [];
    private enableDiagramViewer = true;

    // -- include tracking ---------------------------------------------
    private includePaths = new Set<string>();

    // -- diagram patch mode ---------------------------------------------
    /** Diagrams of the last rendered text for patch-mode diffing. */
    private lastDiagrams: SourceDiagrams = NO_DIAGRAMS;
    /** Previous full text; null until the current file is rendered, and after a render that failed. */
    private lastRenderedText: string | null = null;

    // -- scroll sync --------------------------------------------------
    private syncMaster: SyncMaster = 'none';
    /** Tracks whether the source editor was visible at the last check. Used to
     *  pick out the first visibleRanges event after a source tab is re-displayed:
     *  when it only restores the source's position ("noise", see sourceTopLines) it
     *  is swallowed, so it isn't mistaken for a real user scroll. The editor is NOT
     *  moved on this transition — the editor is the master while the user works in it. */
    private sourceWasVisible = false;
    /** First visible line of the source editor in each editor group (by view column)
     *  the last time it was seen: a visibleRanges event from it, or the preview opening
     *  beside it. The first event after the source is re-displayed is position-restore
     *  noise only when it shows the line its group showed (or its group showed none yet):
     *  a source shown at another line moved (the line a Reading View switched back to it at). */
    private sourceTopLines = new Map<vscode.ViewColumn | undefined, number>();
    private visibleEditorsDisposable: vscode.Disposable | null = null;
    /** Snapshot of lastScrollLine taken when the preview becomes hidden.
     *  On visible+active restore, comparing against the current lastScrollLine
     *  tells us whether the source scrolled while the preview was hidden — if so
     *  the preview must re-sync to the source's current position. -1 = no snapshot. */
    private scrollLineWhenHidden = -1;
    /** Set when a render is requested while the preview is hidden. Rendering while
     *  hidden (especially a full reload from a document switch) would bake a stale
     *  scroll position into the HTML; instead we defer and re-render when shown. */
    private pendingShowRender = false;
    /** Whether the panel was hidden since it was last shown. */
    private hiddenSinceShown = false;
    /** Last scroll instruction handed to the webview. Observation point for tests. */
    private lastPostedScroll: { line: number; maxTopLine: number; atBottom: boolean; force: boolean; instant: boolean } | null = null;
    /** Theme CSS last handed to the webview. A theme change arrives by message, so it
     *  never shows up in the panel HTML; this is where tests observe it. */
    private lastPostedThemeCss: string | null = null;
    /** Markup of the last completed render — the full document on a fresh panel, the
     *  replacement body on a reuse. Observation point for tests, which cannot read
     *  the webview once updates start arriving by message. */
    private lastRenderedHtml: string | null = null;

    /**
     * @param outputChannel - Channel for render errors.
     * @param adopted - Panel handed over by VS Code and the file it shows; omitted for
     *                  the preview, which creates its own panel in {@link open}.
     */
    constructor(outputChannel: vscode.OutputChannel, adopted?: AdoptedPanel) {
        this.outputChannel = outputChannel;
        this.adopted = !!adopted;
        if (adopted) {
            this.panel = adopted.panel;
            this.currentFilePath = adopted.filePath;
        }
    }

    // -- pure / stateless helpers --------------------------------------

    /** Read the diagrams of a text with the current settings. */
    private readDiagrams(text: string): SourceDiagrams {
        return this.lastConfig ? readSourceDiagrams(text, this.lastConfig) : NO_DIAGRAMS;
    }

    /** Join all diagram blocks (PlantUML, Mermaid, D2) for change detection. */
    private extractDiagramContent(text: string): string {
        const { plantuml, mermaid, d2 } = this.readDiagrams(text);
        return [...plantuml, ...mermaid, ...d2].map(b => b.trim()).join('\n---\n');
    }

    /** Collect all `!include` paths from PlantUML blocks and update the tracking set. */
    private updateIncludePaths(text: string): void {
        if (!this.lastConfig) { this.includePaths = new Set<string>(); return; }
        this.includePaths = new Set([...collectIncludePaths(this.readDiagrams(text).plantuml, this.lastConfig)].map(file => pathKey(file)));
    }

    /** Calculate the maximum scroll top-line for proportional mapping. */
    private calcMaxTopLine(lineCount: number, visibleLineCount: number): number {
        const BOTTOM_OVERLAP_RATIO = 3 / 4;
        return Math.max(0, lineCount - Math.ceil(visibleLineCount * BOTTOM_OVERLAP_RATIO));
    }

    /** Derive the editor->preview sync values (mid line, max top line, bottom snap)
     *  from an editor's visible range. Shared by the scroll handler and the
     *  preview-restore path so both compute the position identically. */
    private calcScrollSync(topLine: number, bottomLine: number, lineCount: number):
            { midLine: number; maxTopLine: number; atBottom: boolean } {
        const visibleLineCount = bottomLine - topLine + 1;
        const maxTopLine = this.calcMaxTopLine(lineCount, visibleLineCount);
        let midLine: number;
        if (topLine === 0) midLine = 0;
        else if (bottomLine >= lineCount - 1) midLine = bottomLine;
        else midLine = Math.floor((topLine + bottomLine) / 2);
        const atBottom = topLine >= maxTopLine && topLine > 0;
        return { midLine, maxTopLine, atBottom };
    }

    /** Build the panel title from the current file name. */
    private makeTitle(): string {
        const name = this.currentFilePath ? fileNameWithoutExtension(this.currentFilePath) : 'Untitled';
        return name + ' ' + (this.adopted ? vscode.l10n.t('[Reading View]') : vscode.l10n.t('(Preview)'));
    }

    /** Build the localResourceRoots array based on the file location.
     *  For files inside a workspace folder, use the workspace root (which already
     *  covers every subfolder) instead of the file's own dir. This keeps the roots
     *  identical across document switches within the same workspace, so switching
     *  between same-named files in different subfolders does NOT change the webview
     *  options and therefore does NOT force a full reload — it stays a body-only
     *  update. (A full reload mid-switch caused stale anchors / wrong scroll pos.) */
    private buildLocalResourceRoots(filePath: string): vscode.Uri[] {
        const roots: vscode.Uri[] = [vscode.Uri.file(__dirname)];
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
        if (workspaceFolder) {
            roots.push(workspaceFolder.uri);
        } else {
            // Outside any workspace: fall back to the file's own directory.
            roots.push(vscode.Uri.file(path.dirname(filePath)));
        }
        roots.push(...this.imageRoots.map(folder => vscode.Uri.file(folder)));
        return roots;
    }

    /** Return the set of rendering-related config keys that differ between two configs. */
    private changedRenderKeys(a: Config, b: Config): Set<string> {
        const changed = new Set<string>();
        for (const key of RENDER_KEYS) {
            if (a[key] !== b[key]) changed.add(key);
        }
        return changed;
    }

    // -- state management helpers ------------------------------------

    /** Set the scroll-sync owner and start the auto-reset timer. */
    private setSyncMaster(who: 'editor' | 'preview'): void {
        this.syncMaster = who;
        if (this.syncMasterTimer) clearTimeout(this.syncMasterTimer);
        this.syncMasterTimer = setTimeout(() => { this.syncMaster = 'none'; this.syncMasterTimer = null; }, SYNC_MASTER_TIMEOUT_MS);
    }

    /** Find the visible editor showing the previewed file. Diff editors showing the
     *  same path under the `git:` scheme are excluded — their line numbers belong to
     *  a different revision, so syncing against them scrolls to the wrong place. */
    private findSourceEditor(): vscode.TextEditor | undefined {
        if (!this.currentFilePath) return undefined;
        return vscode.window.visibleTextEditors.find(
            e => isLiveSourceUri(e.document.uri) && e.document.uri.fsPath === this.currentFilePath
        );
    }

    /** Force the preview to sync to the paired source editor's current position.
     *  Used when the preview regains focus after the source scrolled while it was
     *  hidden. Returns false if the source editor isn't visible (nothing to sync). */
    private syncPreviewToSourceNow(): boolean {
        if (!this.panel) return false;
        const editor = this.findSourceEditor();
        if (!editor || editor.visibleRanges.length === 0) return false;

        const topLine = editor.visibleRanges[0].start.line;
        const bottomLine = editor.visibleRanges[0].end.line;
        const { midLine, maxTopLine, atBottom } = this.calcScrollSync(topLine, bottomLine, editor.document.lineCount);

        this.setSyncMaster('editor');
        this.lastScrollLine = midLine;
        this.lastMaxTopLine = maxTopLine;
        this.lastAtBottom = atBottom;
        // force: the webview just became visible and its layout-shift scroll event
        // may have set its syncMaster to 'preview', which would make it drop a
        // normal scrollToLine. This is an explicit restore, so bypass that guard.
        // instant: a restore has no motion worth showing — animating here is the same
        // "the preview scrolls by itself" effect, just triggered by coming back to the tab.
        this.postScrollToLine(midLine, maxTopLine, atBottom, true, true);
        return true;
    }

    /** Send a scroll instruction to the webview, recording it for integration tests.
     *  A test cannot read what the webview received, so the last instruction sent is
     *  kept here as the observation point for editor -> preview sync. */
    private postScrollToLine(line: number, maxTopLine: number, atBottom: boolean, force = false, instant = false): void {
        if (!this.panel) return;
        this.lastPostedScroll = { line, maxTopLine, atBottom, force, instant };
        void this.panel.webview.postMessage({
            type: 'scrollToLine', line, maxTopLine, atBottom,
            ...(force ? { force: true } : {}),
            // Separate from `force`, which only bypasses the preview-master guard. This
            // says the preview should land on the position rather than travel to it —
            // true for restores, false while following the editor as the user scrolls.
            ...(instant ? { instant: true } : {}),
        });
    }

    /** Update webview localResourceRoots if changed. Returns true if updated. */
    private applyWebviewOptions(): boolean {
        if (!this.panel || !this.lastConfig || !this.currentFilePath) return false;
        const newRoots = this.lastConfig.allowLocalImages
            ? this.buildLocalResourceRoots(this.currentFilePath)
            : [vscode.Uri.file(__dirname)];
        const old = this.panel.webview.options.localResourceRoots;
        // A panel handed over by VS Code starts without scripts.
        if (this.panel.webview.options.enableScripts && old && old.length === newRoots.length
            && old.every((u, i) => u.toString() === newRoots[i].toString())) {
            return false;
        }
        this.panel.webview.options = { enableScripts: true, localResourceRoots: newRoots };
        return true;
    }

    /**
     * Add folders of images to the resource roots; applyWebviewOptions lets the webview load from them.
     *
     * @param folders - Folders of the images outside the other resource roots.
     * @returns True if a folder was added.
     */
    private addImageFolders(folders: Iterable<string>): boolean {
        if (!this.currentFilePath) return false;
        const roots = this.buildLocalResourceRoots(this.currentFilePath).map(uri => uri.fsPath);
        const added = foldersOutside(folders, roots);
        this.imageRoots.push(...added);
        return added.length > 0;
    }

    /** Dispose event subscriptions and cancel pending timers/renders. */
    private disposeEventHandlers(includePanelHandlers = false): void {
        if (includePanelHandlers) {
            if (this.disposeDisposable) { this.disposeDisposable.dispose(); this.disposeDisposable = null; }
            if (this.viewStateDisposable) { this.viewStateDisposable.dispose(); this.viewStateDisposable = null; }
            if (this.zoomTracking) { this.zoomTracking.dispose(); this.zoomTracking = null; }
            if (this.textWidthTracking) { this.textWidthTracking.dispose(); this.textWidthTracking = null; }
        }
        if (this.messageDisposable) { this.messageDisposable.dispose(); this.messageDisposable = null; }
        if (this.saveDisposable) { this.saveDisposable.dispose(); this.saveDisposable = null; }
        if (this.changeDisposable) { this.changeDisposable.dispose(); this.changeDisposable = null; }
        if (this.scrollDisposable) { this.scrollDisposable.dispose(); this.scrollDisposable = null; }
        if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
        if (this.loadingRenderTimer) { clearTimeout(this.loadingRenderTimer); this.loadingRenderTimer = null; }
        if (this.loadingResolve) { this.loadingResolve(); this.loadingResolve = null; }
        if (this.syncMasterTimer) { clearTimeout(this.syncMasterTimer); this.syncMasterTimer = null; }
        if (this.visibleEditorsDisposable) { this.visibleEditorsDisposable.dispose(); this.visibleEditorsDisposable = null; }
        if (this.renderAbortController) { this.renderAbortController.abort(); this.renderAbortController = null; }
        this.includePaths = new Set<string>();
    }

    /** Reset all instance state to initial values (called on panel dispose). */
    private resetState(): void {
        this.panel = null;
        this.currentFilePath = null;
        this.lastConfig = null;
        this.lastDiagramContent = '';
        this.lastScrollLine = -1;
        this.lastMaxTopLine = -1;
        this.lastAtBottom = false;
        this.scrolledLine = null;
        this.mermaidLoadFailed = false;
        this.imageRoots = [];
        this.initialHtmlSet = false;
        this.initialHtmlHadMermaid = false;
        this.pendingScrollRestore = false;
        this.lastRenderFailed = false;
        this.webviewLoaded = false;
        this.pageToken = null;
        this.syncMaster = 'none';
        this.sourceWasVisible = false;
        this.sourceTopLines.clear();
        this.scrollLineWhenHidden = -1;
        this.pendingShowRender = false;
        this.linkFragment = null;
        this.hiddenSinceShown = false;
        this.lastDiagrams = NO_DIAGRAMS;
        this.lastRenderedText = null;

        if (this.firstRenderResolve) { this.firstRenderResolve(); this.firstRenderResolve = null; }
        this.disposeEventHandlers(true);
    }

    /** Read file content from an open editor or disk. Returns null on failure. */
    private async readFileContent(filePath: string): Promise<string | null> {
        const doc = findLiveSourceDocument(filePath);
        if (doc) {
            return doc.getText();
        }
        try {
            const text = await fs.promises.readFile(filePath, 'utf8');
            if (this.currentFilePath !== filePath) return null;
            return text;
        } catch (err) {
            vscode.window.showErrorMessage(vscode.l10n.t('[PlantUML Markdown Preview] {0}', (err as Error).message));
            return null;
        }
    }

    /**
     * Run deferred tasks after the first render (theme prefetch, resolve firstRenderPromise).
     *
     * @param first - The firstRenderResolve of the render that ended: a render that was replaced
     *   ends too, and must not resolve the promise of the one that replaced it.
     */
    private fireDeferredWork(first: (() => void) | null): void {
        if (this.lastConfig && this.lastConfig.renderMode !== 'server') {
            prefetchThemes(this.lastConfig);
        }
        if (first && this.firstRenderResolve === first) {
            this.firstRenderResolve = null;
            first();
        }
    }

    // -- event registration ------------------------------------------

    /** Wire up webview message, save, change, and scroll event handlers. */
    private registerEventHandlers(): void {
        if (!this.panel) return;

        this.messageDisposable = this.panel.webview.onDidReceiveMessage(
            (message) => this.handleWebviewMessage(message)
        );

        this.saveDisposable = vscode.workspace.onDidSaveTextDocument((doc) => {
            if (!this.panel || !this.currentFilePath) return;

            if (doc.uri.fsPath === this.currentFilePath) {
                // Main file saved — existing behaviour
                if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
                const text = doc.getText();
                this.lastDiagramContent = this.extractDiagramContent(text);
                void this.renderPanel(text).catch(err => this.outputChannel.appendLine(`[render error] ${err}`));
                return;
            }

            if (this.includePaths.has(pathKey(doc.uri.fsPath))) {
                // Include file saved — clear caches and re-render main file
                clearCache();
                clearServerCache();
                void this.readFileContent(this.currentFilePath).then((text) => {
                    if (text === null) return;
                    void this.renderPanel(text).catch(err => this.outputChannel.appendLine(`[render error] ${err}`));
                });
            }
        });

        this.registerDocumentAndScrollHandlers();
    }

    /** Handle one message posted by the preview webview.
     *  Extracted from the listener so integration tests can drive the same code path
     *  — a test cannot make the real webview post a message. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches the
    // `any` VS Code hands to onDidReceiveMessage; payload shape varies by type.
    private handleWebviewMessage(message: any): void {
        {
            if (this.panel && handleDiffMessage(this.panel, message)) return;
            if (message.type === 'revealLine' && typeof message.line === 'number') {
                // Always track the preview's position regardless of editor visibility.
                // lastScrollLine is used by onDidChangeViewState to restore the preview's
                // position when it re-gains focus — if we don't update it here, a stale
                // editor-side value would cause the preview to jump back to that old
                // position when re-focused after scrolling while the source was hidden.
                // A Reading View keeps its own position the same way, so a webview
                // recreated from its HTML returns there.
                const prevLine = this.lastScrollLine;
                const line = Math.max(0, message.line);
                this.lastScrollLine = line;
                // A Reading View does not sync scrolling with the source: the source
                // takes its line when the tab switches to it.
                // Once it scrolled, the line rules: the bottom it may have started at no longer holds.
                if (this.adopted) {
                    this.scrolledLine = Math.round(line);
                    this.lastAtBottom = false;
                    return;
                }

                if (this.syncMaster === 'editor') return;
                // A revealLine here means the user actively scrolled the preview:
                // programmatic scrolls (tab-switch restore, re-sync, editor->preview
                // sync) set the webview's syncMaster to 'editor' and never post
                // revealLine. So this is a genuine preview-driven scroll — follow it.
                // (No panel.active check: mouse-wheel scrolling the preview does not
                // make the panel active, so that guard would wrongly drop it.)
                // The preview sends its middle line with the fraction as it scrolls; revealRange
                // takes whole lines, so the editor moves only when the rounded line changes.
                const editorLine = Math.round(line);
                if (editorLine === Math.round(prevLine)) return;
                const editor = this.findSourceEditor();
                if (!editor) return;

                this.setSyncMaster('preview');
                const range = new vscode.Range(editorLine, 0, editorLine, 0);
                editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
            } else if (this.enableDiagramViewer && message.type === 'updateDiagramViewer') {
                updateDiagramViewer(this.id, message.diagramIndex, message.svg, message.bgColor);
            } else if (this.enableDiagramViewer && message.type === 'diagramCount') {
                closeStaleViewers(this.id, message.count);
            } else if (this.enableDiagramViewer && message.type === 'saveDiagramContext') {
                setPendingSaveDiagram(this.id, path.basename(this.currentFilePath ?? ''), message.svg, message.diagramIndex, message.bgColor, message.diagramType, message.plantumlIndex, message.svgFile, this.currentFilePath ?? undefined);
            } else if (this.enableDiagramViewer && message.type === 'exportDiagramFromPreview') {
                void handlePngFromPreview(message.data);
            } else if (this.enableDiagramViewer && message.type === 'copyDiagramFromPreview') {
                handleCopyResult(!!message.success);
            } else if (message.type === 'webviewReady') {
                this.handleWebviewReady(message.token);
            } else if (message.type === 'zoomChanged') {
                if (this.panel) handleZoomChanged(this.panel, message.zoom);
            } else if (message.type === 'textColumnChanged') {
                if (this.panel) handleTextColumnChanged(this.panel, message.column, message.width);
            } else if (message.type === 'openLink') {
                void this.openLink(message.href);
            } else if (message.type === 'mermaidLoadFailed') {
                this.outputChannel.appendLine(`[preview] Could not load the Mermaid library for ${this.currentFilePath ?? 'the page'}`);
                // A body update keeps the page without the library: the next reload builds a new page.
                this.mermaidLoadFailed = true;
            } else if (message.type === 'reload') {
                clearCache();
                clearServerCache();
                if (this.mermaidLoadFailed) {
                    this.mermaidLoadFailed = false;
                    this.initialHtmlSet = false;
                }
                // Before the render: a server that stopped retrying starts again,
                // and this render waits for that start.
                if (this.lastConfig) handleServerEvent(this.lastConfig, { checkJava: true });
                if (this.currentFilePath) {
                    void this.readFileContent(this.currentFilePath).then((text) => {
                        if (text === null) return;
                        this.renderPanelWithLoading(text);
                    });
                }
            }
        }
    }

    /**
     * Handle a page load reported by the webview. The first load of the assigned HTML
     * needs nothing. A later one is a webview VS Code recreated from that HTML (e.g. a
     * hidden tab without retained context, a move to another window), which shows the
     * content, scroll position and themes the HTML was built with: render the current
     * file into it with the current scroll position and themes.
     *
     * @param token - Page token the loaded page posted.
     */
    private handleWebviewReady(token: unknown): void {
        // A load of a page replaced since, e.g. the old page reloaded by a change of the
        // webview options right before the new HTML was assigned.
        if (this.pageToken === null || token !== this.pageToken) return;
        if (this.panel) diffViewRendered(this.panel);
        // The page shows the zoom it was built with; the level may have changed since.
        if (this.panel && getPreviewZoom() !== this.pageZoom) postPreviewZoom(this.panel);
        // The same for the text width setting.
        if (this.panel && getPreviewTextWidth() !== this.pageTextWidth) postPreviewTextWidth(this.panel, true);
        // And for the navigation buttons.
        if (this.panel && getNavButtonsShown() !== this.pageNavButtons) postNavButtons(this.panel);
        if (!this.webviewLoaded) {
            this.webviewLoaded = true;
            // And for the preview theme; the body update after a later load brings it.
            if (this.lastConfig && this.lastConfig.previewTheme !== this.pageTheme) this.postTheme(this.lastConfig);
            return;
        }
        // A full rebuild is in progress, or deferred until the panel is shown
        // (pendingShowRender); the page it assigns brings the current state.
        if (!this.initialHtmlSet) return;
        if (!this.panel || !this.currentFilePath || !this.lastConfig) return;
        this.pendingShowRender = false;
        this.pendingScrollRestore = true;
        this.scrollLineWhenHidden = -1;
        // The page initialized Mermaid with the theme and layout engine in its HTML; the next render uses these.
        void this.panel.webview.postMessage({ type: 'reinitMermaid', theme: this.lastConfig.mermaidTheme || 'default', layout: this.lastConfig.mermaidLayout || 'default' });
        void this.readFileContent(this.currentFilePath).then((text) => {
            if (text === null || !this.panel || !this.lastConfig) return;
            void this.renderPanel(text).catch(err =>
                this.outputChannel.appendLine(`[re-render on webview ready] ${err}`)
            );
        });
    }

    /**
     * Replace the webview's HTML; the next `webviewReady` is the first load of that page.
     * HTML assigned while the panel is hidden may be stale by the time it is shown (and,
     * without retained context, is not loaded until then), so the panel re-renders when
     * shown (pendingShowRender); the first load of that page does nothing.
     *
     * @param html - Full HTML document to show in the webview.
     * @param pageToken - Token embedded in the page's script, or null if it has none.
     */
    private setWebviewHtml(html: string, pageToken: string | null = null): void {
        if (!this.panel) return;
        if (!this.panel.visible) this.pendingShowRender = true;
        this.panel.webview.html = html;
        this.webviewLoaded = false;
        this.mermaidLoadFailed = false;
        this.pageToken = pageToken;
    }

    /** Wire up the document-change and scroll-sync handlers. */
    private registerDocumentAndScrollHandlers(): void {
        if (!this.panel) return;

        this.changeDisposable = vscode.workspace.onDidChangeTextDocument((event) => {
            if (!this.panel || !this.currentFilePath || !this.lastConfig) return;
            // The extension host fires this for ANY tracked document, virtual ones
            // included: a `git:` diff document's content is replaced when its content
            // provider signals a change (commit, stage, checkout), which reaches us as
            // a normal change event carrying the OLD revision's text.
            if (!isLiveSourceUri(event.document.uri)) return;
            if (event.document.uri.fsPath !== this.currentFilePath) return;
            if (this.debounceTimer) clearTimeout(this.debounceTimer);
            const text = event.document.getText();
            const render = (currentDiagramContent: string): void => {
                this.debounceTimer = null;
                this.lastDiagramContent = currentDiagramContent;
                // Patch mode: if only diagram block contents changed (same counts, same surrounding text),
                // skip md.render() and innerHTML replacement — just update changed SVGs in the DOM.
                if (this.initialHtmlSet) {
                    void this.tryPatchDiagrams(text).then(patched => {
                        if (!patched) {
                            void this.renderPanel(text).catch(e => this.outputChannel.appendLine(`[render error] ${e}`));
                        }
                    }).catch(err => this.outputChannel.appendLine(`[patch error] ${err}`));
                    return;
                }
                void this.renderPanel(text).catch(err => this.outputChannel.appendLine(`[render error] ${err}`));
            };
            const { debounceNoDiagramChangeMs, debounceDiagramChangeMs } = this.lastConfig;
            const firstDelay = Math.min(debounceNoDiagramChangeMs, debounceDiagramChangeMs);
            // The diagrams are read once typing pauses, not at every change; the rest of the delay follows.
            this.debounceTimer = setTimeout(() => {
                const currentDiagramContent = this.extractDiagramContent(text);
                const delay = currentDiagramContent !== this.lastDiagramContent ? debounceDiagramChangeMs : debounceNoDiagramChangeMs;
                if (delay > firstDelay) this.debounceTimer = setTimeout(() => render(currentDiagramContent), delay - firstDelay);
                else render(currentDiagramContent);
            }, firstDelay);
        });

        // A Reading View does not sync scrolling with the source.
        if (this.adopted) return;

        this.scrollDisposable = vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
            if (!this.panel) return;
            if (!isLiveSourceUri(event.textEditor.document.uri)) return;
            if (event.textEditor.document.uri.fsPath !== this.currentFilePath) return;
            if (event.visibleRanges.length === 0) return;

            const topLine = event.visibleRanges[0].start.line;
            const column = event.textEditor.viewColumn;
            const previousTopLine = this.sourceTopLines.get(column);
            this.sourceTopLines.set(column, topLine);
            const movedByReadingView = takeSourceMovedByReadingView(this.currentFilePath);

            // Hidden -> visible transition: the source editor is being re-displayed.
            // Do NOT move it. The editor is the master while the user works in it
            // (tab switches, scrolling); moving it to the preview's position is the
            // "source scrolls on its own" bug. An event that shows the line the source
            // was last seen at in its group (or comes before any was seen there)
            // restores its position: just mark it visible again. One at another line
            // is a real move, VS Code firing no restore event for a new editor: the
            // preview follows it below. So is the line a Reading View switched back to
            // the source at, even in a group that never showed the source.
            if (!this.sourceWasVisible) {
                this.sourceWasVisible = true;
                if (!movedByReadingView && (previousTopLine === undefined || topLine === previousTopLine)) return;
            }

            if (this.syncMaster === 'preview') return;
            if (this.pendingScrollRestore) return;

            const bottomLine = event.visibleRanges[0].end.line;
            const lineCount = event.textEditor.document.lineCount;
            const { midLine, maxTopLine, atBottom } = this.calcScrollSync(topLine, bottomLine, lineCount);

            if (midLine === Math.round(this.lastScrollLine) && maxTopLine === this.lastMaxTopLine) return;
            this.setSyncMaster('editor');
            this.lastScrollLine = midLine;
            this.lastMaxTopLine = maxTopLine;
            this.lastAtBottom = atBottom;
            // Don't sync a hidden preview: its layout is collapsed (innerHeight is
            // tiny), so the line->pixel math produces a garbage scroll position.
            // lastScrollLine is still updated above; the preview re-syncs to it via
            // syncPreviewToSourceNow() when it becomes visible again.
            if (!this.panel.visible) return;
            this.postScrollToLine(midLine, maxTopLine, atBottom);
        });

        // Initial snapshot: is the source editor currently visible, and at which line?
        this.sourceWasVisible = !!this.findSourceEditor();
        this.sourceTopLines.clear();
        // A move a Reading View made before this preview showed the file is not this preview's to follow.
        if (this.currentFilePath) takeSourceMovedByReadingView(this.currentFilePath);
        for (const editor of vscode.window.visibleTextEditors) {
            if (!isLiveSourceUri(editor.document.uri) || editor.document.uri.fsPath !== this.currentFilePath) continue;
            if (editor.visibleRanges.length > 0) this.sourceTopLines.set(editor.viewColumn, editor.visibleRanges[0].start.line);
        }

        // We track source visibility so that the hidden->visible transition can
        // be detected inside onDidChangeTextEditorVisibleRanges. This subscription
        // exists mainly to reset sourceWasVisible to false when the source becomes
        // hidden (no visibleRanges event fires for a hidden editor, so we need
        // this separate signal).
        this.visibleEditorsDisposable = vscode.window.onDidChangeVisibleTextEditors((editors) => {
            if (!this.currentFilePath) return;
            const isVisible = editors.some(
                e => isLiveSourceUri(e.document.uri) && e.document.uri.fsPath === this.currentFilePath
            );
            if (!isVisible) {
                this.sourceWasVisible = false;
                // A move the source reported no visible range for (its line was in view already) is over.
                takeSourceMovedByReadingView(this.currentFilePath);
            }
        });
    }

    // -- rendering ----------------------------------------------------

    /**
     * Try patch mode: if only diagram block contents changed (same counts, same
     * surrounding text), render only changed blocks and patch the DOM directly.
     * Returns true if patch mode was used, false if full render is needed.
     */
    private async tryPatchDiagrams(text: string): Promise<boolean> {
        if (!this.panel || !this.lastConfig || !this.lastRenderedText) return false;
        // A render of the whole page is in progress (a changed setting, a saved include file): it has more to show than the edit.
        if (this.fullRenderController) return false;

        const newDiagrams = this.readDiagrams(text);
        const { plantuml: newPuml, mermaid: newMmd, d2: newD2 } = newDiagrams;
        const { plantuml: lastPuml, mermaid: lastMmd, d2: lastD2 } = this.lastDiagrams;

        // Block counts must match
        if (newPuml.length !== lastPuml.length) return false;
        if (newMmd.length !== lastMmd.length) return false;
        if (newD2.length !== lastD2.length) return false;

        // At least one block must have actually changed
        let hasChange = false;
        for (let i = 0; i < newPuml.length && !hasChange; i++) {
            if (newPuml[i].trim() !== lastPuml[i].trim()) hasChange = true;
        }
        for (let i = 0; i < newMmd.length && !hasChange; i++) {
            if (newMmd[i].trim() !== lastMmd[i].trim()) hasChange = true;
        }
        for (let i = 0; i < newD2.length && !hasChange; i++) {
            if (newD2[i].trim() !== lastD2[i].trim()) hasChange = true;
        }
        if (!hasChange) return false;

        // Non-diagram text must be identical, and so must its line numbers, which the page scrolls by
        if (newDiagrams.rest !== this.lastDiagrams.rest) {
            return false;
        }

        // The page keeps whether a diagram has an !include, which its right-click menu depends on.
        if (newPuml.some((b, i) => INCLUDE_DIRECTIVE_RE.test(b) !== INCLUDE_DIRECTIVE_RE.test(lastPuml[i]))) return false;

        // --- Patch mode confirmed: render changed blocks only ---
        if (this.renderAbortController) this.renderAbortController.abort();
        const myController = new AbortController();
        this.renderAbortController = myController;
        const signal = myController.signal;

        try {
            const pumlPatches: { index: number; svg: string }[] = [];
            const mermaidPatches: { index: number; source: string }[] = [];
            const d2Patches: { index: number; svg: string }[] = [];

            // --- PlantUML patches ---
            if (newPuml.some((b, i) => b.trim() !== lastPuml[i]?.trim())) {
                let serverConfig: Config | undefined;
                if (this.lastConfig.renderMode === 'local-server') {
                    // Not running: the full render starts the server (once) and shows
                    // the error if it cannot.
                    const localUrl = isLocalServerRunning() ? getLocalServerUrl() : null;
                    if (!localUrl) return false;
                    serverConfig = { ...this.lastConfig, plantumlServerUrl: localUrl };
                } else if (this.lastConfig.renderMode === 'server' && this.lastConfig.plantumlServerUrl) {
                    serverConfig = this.lastConfig;
                }
                // Collect changed block indices
                const changedIndices: number[] = [];
                for (let i = 0; i < newPuml.length; i++) {
                    if (newPuml[i].trim() !== lastPuml[i].trim()) changedIndices.push(i);
                }
                if (changedIndices.length > 0 && !signal.aborted) {
                    if (serverConfig) {
                        // Fast / Easy: parallel HTTP requests
                        const results = await Promise.all(
                            changedIndices.map(async i => {
                                const rawSvg = await renderToSvgServer(newPuml[i], serverConfig!, signal);
                                return { index: i, svg: scalePlantUmlSvg(rawSvg, this.lastConfig!.plantumlScale) };
                            })
                        );
                        if (signal.aborted) return true;
                        pumlPatches.push(...results);
                    } else {
                        // Secure (local): batch all changed blocks in a single JVM
                        const changedBlocks = changedIndices.map(i => newPuml[i]);
                        const svgMap = await renderAllLocal(changedBlocks, this.lastConfig, signal);
                        if (signal.aborted) return true;
                        for (const i of changedIndices) {
                            const rawSvg = svgMap.get(newPuml[i].trim()) ?? '';
                            pumlPatches.push({ index: i, svg: scalePlantUmlSvg(rawSvg, this.lastConfig!.plantumlScale) });
                        }
                    }
                }
            }

            // --- Mermaid patches (send source to webview for client-side rendering) ---
            for (let i = 0; i < newMmd.length; i++) {
                if (newMmd[i].trim() !== lastMmd[i].trim()) {
                    mermaidPatches.push({ index: i, source: newMmd[i].trim() });
                }
            }

            // --- D2 patches (Wasm rendering) ---
            for (let i = 0; i < newD2.length; i++) {
                if (signal.aborted) return true;
                if (newD2[i].trim() === lastD2[i].trim()) continue;
                try {
                    const themeID = D2_THEME_MAP.get(this.lastConfig!.d2Theme) ?? 0;
                    const rawSvg = await renderD2ToSvg(newD2[i].trim(), themeID, this.lastConfig!.d2Layout, signal);
                    if (signal.aborted) return true;
                    d2Patches.push({ index: i, svg: scaleD2Svg(rawSvg, this.lastConfig!.d2Scale) });
                } catch (err) {
                    const msg = String(err);
                    if (msg.includes('returned no diagram')) {
                        // Incomplete input during editing — keep previous SVG
                    } else {
                        d2Patches.push({ index: i, svg: errorHtml(escapeHtml(extractD2ErrorMessage(err))) });
                    }
                }
            }

            if (this.panel && !signal.aborted && (pumlPatches.length > 0 || mermaidPatches.length > 0 || d2Patches.length > 0)) {
                const mermaidScaleNum = this.lastConfig!.mermaidScale && this.lastConfig!.mermaidScale !== 'auto'
                    ? parseFloat(this.lastConfig!.mermaidScale) / 100 : 0;
                void this.panel.webview.postMessage({
                    type: 'patchDiagrams',
                    plantuml: pumlPatches,
                    mermaid: mermaidPatches,
                    mermaidScale: mermaidScaleNum,
                    d2: d2Patches,
                });
            }
            if (signal.aborted) return true;
            // No patches sent (e.g. all changes were incomplete input) — fall back to full render
            if (pumlPatches.length === 0 && mermaidPatches.length === 0 && d2Patches.length === 0) {
                return false;
            }
            this.lastDiagrams = newDiagrams;
            this.lastRenderedText = text;
            this.updateIncludePaths(text);
            if (this.panel) diffViewRendered(this.panel);
        } catch (err) {
            if (!myController.signal.aborted) {
                this.outputChannel.appendLine(`[patchDiagrams error] ${err}`);
                return false; // Fall back to full render
            }
        } finally {
            if (this.renderAbortController === myController) {
                this.renderAbortController = null;
            }
        }
        return true;
    }

    /**
     * Render Markdown content into the webview (full HTML or body-only update).
     *
     * @param text - Markdown source.
     * @param [loading=false] - True for a render that shows the loading overlay: a full page
     *   it assigns starts under the overlay and keeps it until its Mermaid diagrams are rendered.
     */
    private async renderPanel(text: string, loading = false): Promise<void> {
        if (!this.panel || !this.lastConfig) return;
        // Defer rendering while the preview is hidden. A render here (especially a
        // full reload triggered by a document switch changing localResourceRoots)
        // would bake the current — possibly stale — scroll position into the HTML,
        // and a later visible-time sync loses the race against that restore. We
        // re-render with the correct position when the preview is shown again.
        if (!this.panel.visible) {
            this.pendingShowRender = true;
            // A render in progress would show what this one replaces.
            this.renderAbortController?.abort();
            return;
        }
        if (this.renderAbortController) this.renderAbortController.abort();
        const myController = new AbortController();
        this.renderAbortController = myController;
        this.fullRenderController = myController;
        const signal = myController.signal;

        const mySeq = ++this.renderSeq;
        let htmlReplaced = false;

        // A Reading View takes its starting position in openAdopted, from the source
        // editor it replaced.
        if (!this.adopted && (!this.initialHtmlSet || this.pendingScrollRestore)) {
            const editor = vscode.window.activeTextEditor;
            if (editor && this.currentFilePath && isLiveSourceUri(editor.document.uri)
                    && editor.document.uri.fsPath === this.currentFilePath && editor.visibleRanges.length > 0) {
                // Use midLine (same as the editor->preview scroll handler), NOT the
                // top line. The webview centers the line it receives, so sending the
                // top line here would place it at the viewport center — a half-screen
                // offset versus normal sync. calcScrollSync keeps them consistent.
                const topLine = editor.visibleRanges[0].start.line;
                const bottomLine = editor.visibleRanges[0].end.line;
                const { midLine, maxTopLine, atBottom } = this.calcScrollSync(topLine, bottomLine, editor.document.lineCount);
                this.lastScrollLine = midLine;
                this.lastMaxTopLine = maxTopLine;
                this.lastAtBottom = atBottom;
            }
        }

        try {
            if (!this.initialHtmlSet) {
                const nonce = getNonce();
                const pageToken = String(++this.pageSeq);
                const mermaidPath = path.join(__dirname, 'mermaid.min.js');
                const mermaidUri = this.panel.webview.asWebviewUri(vscode.Uri.file(mermaidPath)).toString();
                const scrollSyncPath = path.join(__dirname, 'scroll-sync-webview.js');
                const scrollSyncUri = this.panel.webview.asWebviewUri(vscode.Uri.file(scrollSyncPath)).toString();

                let katexCssHtml = '';
                if (this.lastConfig.enableMath) {
                    const katexCssPath = path.join(__dirname, 'katex.min.css');
                    const fontsBaseUri = this.panel.webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, 'fonts'))).toString();
                    try {
                        let katexCss = await fs.promises.readFile(katexCssPath, 'utf-8');
                        katexCss = katexCss.replace(/url\(fonts\//g, `url(${fontsBaseUri}/`);
                        katexCssHtml = `\n  <style id="katex-css">${katexCss}</style>`;
                    } catch { /* KaTeX CSS not found — skip */ }
                    // The panel may have been closed, or a newer render begun, while the CSS was read.
                    if (!this.panel || !this.lastConfig || this.renderSeq !== mySeq || signal.aborted) return;
                }

                // The page keeps the overlay while it renders its Mermaid diagrams, when this render
                // shows the overlay or the page replaces the "Rendering..." placeholder.
                const startsLoading = (loading || this.pageToken === null) && this.readDiagrams(text).mermaid.length > 0;
                const linkFragment = this.linkFragmentOfFile();
                const previewTheme = this.lastConfig.previewTheme;
                const renderOptions = {
                    sourceMap: true,
                    showFrontMatter: this.lastConfig.showFrontMatter,
                    scriptHtml: getScrollSyncScriptTag(this.lastScrollLine, this.lastMaxTopLine, nonce, vscode.l10n.t('Rendering...'), SYNC_MASTER_TIMEOUT_MS, scrollSyncUri, pageToken, this.lastAtBottom, this.enableDiagramViewer, startsLoading, true, linkFragment),
                    cspNonce: nonce,
                    cspSource: this.panel.webview.cspSource,
                    lang: vscode.env.language,
                    allowHttpImages: this.lastConfig.allowHttpImages,
                    mermaidScriptUri: mermaidUri,
                    mermaidTheme: this.lastConfig.mermaidTheme,
                    mermaidLayout: this.lastConfig.mermaidLayout,
                    mermaidScale: this.lastConfig.mermaidScale,
                    navTopTitle: vscode.l10n.t('Go to top'),
                    navBottomTitle: vscode.l10n.t('Go to bottom'),
                    navReloadTitle: vscode.l10n.t('Reload'),
                    navTocTitle: vscode.l10n.t('Table of Contents'),
                    katexCssHtml,
                    enableMath: this.lastConfig.enableMath,
                    hideBodyInitially: this.lastScrollLine > 0 || this.lastAtBottom,
                    loadingText: startsLoading ? vscode.l10n.t('Rendering...') : undefined,
                    previewZoom: getPreviewZoom(),
                    previewTextWidth: getPreviewTextWidth(),
                    showNavButtons: getNavButtonsShown(),
                    mayBeInDiff: this.adopted,
                    textWidthFullLabel: vscode.l10n.t('Full'),
                    fontAliasing: this.lastConfig.fontAliasing,
                };

                const html = await renderHtmlAsync(text, this.makeTitle(), this.lastConfig, renderOptions, signal);
                if (!this.panel || !this.lastConfig || this.renderSeq !== mySeq || signal.aborted) return;

                let finalHtml = html;
                if (this.lastConfig.allowLocalImages && this.currentFilePath) {
                    const webview = this.panel.webview;
                    const filePath = this.currentFilePath;
                    const images = await findImageFiles(html, path.dirname(filePath), rootFolderOf(filePath));
                    if (!this.panel || !this.lastConfig || this.currentFilePath !== filePath || this.renderSeq !== mySeq || signal.aborted) return;
                    this.addImageFolders(images.folders);
                    this.applyWebviewOptions();
                    finalHtml = resolveLocalImagePaths(
                        html,
                        images.files,
                        (absPath) => webview.asWebviewUri(vscode.Uri.file(absPath)).toString()
                    );
                }
                this.setWebviewHtml(finalHtml, pageToken);
                if (linkFragment) this.sentLinkFragment();
                this.pageZoom = renderOptions.previewZoom;
                this.pageTextWidth = renderOptions.previewTextWidth;
                this.pageNavButtons = renderOptions.showNavButtons;
                this.pageTheme = previewTheme;
                this.lastRenderedHtml = finalHtml;
                this.initialHtmlSet = true;
                this.initialHtmlHadMermaid = finalHtml.includes('__renderMermaid');
                this.pendingScrollRestore = false;
                htmlReplaced = true;
                this.lastRenderFailed = false;
                // Reset to -1 after embedding the initial scroll position into the HTML.
                // The webview now owns the scroll position from here on; the next
                // onDidChangeTextEditorVisibleRanges event will re-populate these
                // fields from the editor's actual position, and the equality check
                // in the handler (midLine === Math.round(lastScrollLine)) will then correctly
                // detect real scroll changes versus the initial -1 state.
                // A Reading View has no editor to re-populate them: it keeps the position
                // it started at until its webview reports a scroll.
                if (!this.adopted) {
                    this.lastScrollLine = -1;
                    this.lastMaxTopLine = -1;
                    this.lastAtBottom = false;
                }
            } else {
                const renderOptions = { sourceMap: true, showFrontMatter: this.lastConfig.showFrontMatter };
                const { bodyHtml, hasMermaid } = await renderBodyAsync(text, this.lastConfig, renderOptions, signal);
                if (!this.panel || !this.lastConfig || this.renderSeq !== mySeq || signal.aborted) return;

                // When Mermaid is first detected after the initial HTML was built without
                // Mermaid support, rebuild from scratch so the Mermaid <script> is included.
                // The recursive call manages its own htmlReplaced / renderSeq state.
                if (hasMermaid && !this.initialHtmlHadMermaid) {
                    this.initialHtmlSet = false;
                    // Mark as replaced so the outer finally does not send a redundant hideLoading.
                    htmlReplaced = true;
                    // Clear outer controller reference before recursing so the
                    // outer finally block does not interfere with the new one.
                    if (this.renderAbortController === myController) {
                        this.renderAbortController = null;
                    }
                    return await this.renderPanel(text, loading);
                }

                let finalBody = bodyHtml;
                if (this.lastConfig.allowLocalImages && this.currentFilePath) {
                    const webview = this.panel.webview;
                    const filePath = this.currentFilePath;
                    const images = await findImageFiles(bodyHtml, path.dirname(filePath), rootFolderOf(filePath));
                    if (!this.panel || !this.lastConfig || this.currentFilePath !== filePath || this.renderSeq !== mySeq || signal.aborted) return;
                    if (this.addImageFolders(images.folders)) {
                        // The page is rebuilt with the new resource roots, as for the first Mermaid diagram.
                        this.initialHtmlSet = false;
                        htmlReplaced = true;
                        if (this.renderAbortController === myController) {
                            this.renderAbortController = null;
                        }
                        return await this.renderPanel(text, loading);
                    }
                    finalBody = resolveLocalImagePaths(
                        bodyHtml,
                        images.files,
                        (absPath) => webview.asWebviewUri(vscode.Uri.file(absPath)).toString()
                    );
                }
                const msg: Record<string, unknown> = { type: 'updateBody', html: finalBody, hasMermaid };
                const linkFragment = this.linkFragmentOfFile();
                if (linkFragment) msg.linkFragment = linkFragment;
                if (this.pendingScrollRestore && this.lastScrollLine >= 0) {
                    msg.scrollTo = { line: this.lastScrollLine, maxTopLine: this.lastMaxTopLine, atBottom: this.lastAtBottom };
                }
                if (this.pendingScrollRestore) {
                    msg.themeCss = getThemeCss(this.lastConfig.previewTheme || 'github-light');
                }
                this.pendingScrollRestore = false;
                void this.panel.webview.postMessage(msg);
                if (linkFragment) this.sentLinkFragment();
                this.lastRenderedHtml = finalBody;
                htmlReplaced = true;
                this.lastRenderFailed = false;
            }
        } catch (err) {
            this.outputChannel.appendLine(`[renderPanel error] ${err}`);
            this.lastRenderFailed = true;
            if (this.panel && this.initialHtmlSet) {
                void this.panel.webview.postMessage({
                    type: 'updateBody',
                    html: `<div style="padding:2em;color:var(--vscode-errorForeground,red);">${escapeHtml(String(err))}</div>`,
                    hasMermaid: false,
                });
                htmlReplaced = true;
            } else if (this.panel && this.adopted && this.renderSeq === mySeq) {
                // A Reading View has no preview to fall back to: show the error in place
                // of the "Rendering..." page. The page has no token, so showing the
                // panel again renders once more.
                this.setWebviewHtml(errorPage(String(err)));
            }
        } finally {
            if (this.renderAbortController === myController) {
                this.renderAbortController = null;
            }
            if (this.fullRenderController === myController) this.fullRenderController = null;
            if (!htmlReplaced && this.panel) {
                void this.panel.webview.postMessage({ type: 'hideLoading' });
            }
            if (htmlReplaced || (this.lastRenderFailed && this.renderSeq === mySeq && !signal.aborted)) {
                this.updateIncludePaths(text);
                // After a render that failed there is no diagram to patch or export: the next edit renders all of the page.
                this.lastDiagrams = this.lastRenderFailed ? NO_DIAGRAMS : this.readDiagrams(text);
                this.lastRenderedText = this.lastRenderFailed ? null : text;
                if (this.panel) diffViewRendered(this.panel);
            }
        }
    }

    /** Render with a loading overlay and optional progress notification. @returns void */
    private renderPanelWithLoading(text: string): void {
        if (!this.panel || !this.lastConfig) return;

        const first = this.firstRenderResolve;
        if (this.loadingRenderTimer) { clearTimeout(this.loadingRenderTimer); this.loadingRenderTimer = null; }
        if (this.loadingResolve) { this.loadingResolve(); this.loadingResolve = null; }

        const { plantuml, mermaid, d2 } = this.readDiagrams(text);
        const hasDiagram = plantuml.length + mermaid.length + d2.length > 0;
        if (!hasDiagram) {
            this.suppressLoadingNotification = false;
            void this.renderPanel(text).catch(err => {
                this.outputChannel.appendLine(`[render error] ${err}`);
            }).finally(() => {
                this.fireDeferredWork(first);
            });
            return;
        }

        // Only a page that reported its load gets the overlay. Until the webview exists,
        // VS Code holds messages and delivers them to the newest page, so an overlay asked
        // for then would land on the page this render assigns, with nothing to hide it.
        if (this.webviewLoaded) void this.panel.webview.postMessage({ type: 'showLoading' });

        // Reading Views never notify: reopening VS Code may restore many at once.
        const skipNotification = this.adopted || this.suppressLoadingNotification;
        this.suppressLoadingNotification = false;

        const doRender = () => {
            this.loadingRenderTimer = null;
            void this.renderPanel(text, true).catch(err => {
                this.outputChannel.appendLine(`[render error] ${err}`);
            }).finally(() => {
                if (this.loadingResolve) { this.loadingResolve(); this.loadingResolve = null; }
                this.fireDeferredWork(first);
            });
        };

        if (skipNotification) {
            this.loadingRenderTimer = setTimeout(doRender, 50);
        } else {
            void vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Rendering diagrams...') },
                () => new Promise<void>((resolve) => {
                    this.loadingResolve = resolve;
                    this.loadingRenderTimer = setTimeout(doRender, 50);
                })
            );
        }
    }

    // -- links ---------------------------------------------------------

    /**
     * Open what a link in the page points to.
     *
     * @param href - The `href` the page posted.
     */
    private async openLink(href: unknown): Promise<void> {
        const log = (line: string): void => this.outputChannel.appendLine(line);
        if (!acceptLinkHref(href, log) || !this.panel || !this.currentFilePath) return;
        if (this.adopted) {
            await openLinkAsReadingView(href, this.currentFilePath, this.panel.viewColumn, log);
            return;
        }
        await this.openLinkFromPreview(href, log);
    }

    /**
     * Open what a link in the preview points to in a new tab of the source's editor group: a
     * Markdown or diagram file as a text editor (the preview follows a Markdown file), any other
     * file with `vscode.open`, a folder in the Explorer.
     *
     * @param href - The link's `href`.
     * @param log - Writes a line to the output channel.
     */
    private async openLinkFromPreview(href: string, log: (line: string) => void): Promise<void> {
        this.linkFragment = null;
        const sourcePath = this.currentFilePath;
        if (!sourcePath) return;
        const target = await findLinkTarget(href, sourcePath);
        if (!target || !this.panel) return;
        const uri = vscode.Uri.file(target.path);
        const viewColumn = this.linkSourceColumn();
        try {
            if (target.kind === 'folder') {
                await vscode.commands.executeCommand('revealInExplorer', uri);
            } else if (target.kind === 'markdown' || target.kind === 'diagram') {
                // The preview shows the file and does not render it again when it follows: it is sent the text after `#`.
                const self = target.kind === 'markdown' && target.fragment !== '' && target.path === sourcePath && !this.lastRenderFailed;
                // Another file, or the file itself after a failed render, which the following renders: the render takes it.
                if (target.kind === 'markdown' && target.fragment !== '' && !self) this.linkFragment = { filePath: target.path, fragment: target.fragment };
                // A text editor even when a Reading View is the file's default editor; the preview follows a Markdown file.
                await vscode.window.showTextDocument(uri, { viewColumn, preview: false });
                if (self && this.currentFilePath === target.path) this.jumpToLinkFragment(target.fragment);
                // The preview did not follow the link.
                if (this.linkFragment && this.currentFilePath !== target.path) this.linkFragment = null;
            } else {
                await vscode.commands.executeCommand('vscode.open', uri, { viewColumn, preview: false, selection: linkSelection(target.fragment) });
            }
        } catch (err) {
            this.linkFragment = null;
            log(`[link] Could not open ${target.path}: ${err}`);
        }
    }

    /**
     * Editor group the preview opens a link's file in: the source's. Without a visible source
     * editor, the first group, or the group beside the preview when the preview is in the first.
     */
    private linkSourceColumn(): vscode.ViewColumn {
        const source = this.findSourceEditor();
        if (source?.viewColumn !== undefined) return source.viewColumn;
        return this.panel?.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Beside : vscode.ViewColumn.One;
    }

    /** Text after `#` of the link that opened the file this view shows, or '' when none. */
    private linkFragmentOfFile(): string {
        return this.linkFragment && this.linkFragment.filePath === this.currentFilePath ? this.linkFragment.fragment : '';
    }

    /**
     * A render took the text after `#` of the link: drop it, unless the page was assigned while
     * hidden and is rendered again when shown, and let the preview lead the scroll.
     */
    private sentLinkFragment(): void {
        if (!this.pendingShowRender) this.linkFragment = null;
        this.setSyncMaster('preview');
    }

    /**
     * Jump the page to the element whose id is the text after `#` of a link. The preview leads
     * the scroll, so a source just opened, which reports its visible range, does not take the lead.
     *
     * @param fragment - Text after `#` in the link.
     */
    jumpToLinkFragment(fragment: string): void {
        if (!this.panel) return;
        this.setSyncMaster('preview');
        void this.panel.webview.postMessage({ type: 'jumpToFragment', fragment });
    }

    // -- public API ---------------------------------------------------

    /** Return the current preview WebviewPanel, or null if not open. */
    getPanel(): vscode.WebviewPanel | null { return this.panel; }

    /** Whether the diagram right-clicked last was in this preview. */
    ownsPendingDiagram(): boolean { return getPendingDiagramContext()?.owner === this.id; }

    /** Return the Markdown file path being previewed, or null. */
    getCurrentFilePath(): string | null { return this.currentFilePath; }

    /** Whether the most recent render attempt failed. */
    getLastRenderFailed(): boolean { return this.lastRenderFailed; }

    /** Source text of the most recent completed render of the current file, or null while the
     *  page shows no render of it. Updates for both the initial full render and later
     *  body/patch updates, which reach the webview by message and so never appear in
     *  `panel.webview.html` — this is what integration tests observe to tell which
     *  revision of a file the preview is actually showing. */
    getLastRenderedText(): string | null { return this.lastRenderedText; }

    /** Markup produced by the most recent completed render. */
    getLastRenderedHtml(): string | null { return this.lastRenderedHtml; }

    /** Theme CSS most recently sent to the webview. */
    getLastPostedThemeCss(): string | null { return this.lastPostedThemeCss; }

    /** Source line at the middle of a Reading View after it last scrolled, or null when it has not scrolled. */
    getScrolledLine(): number | null { return this.scrolledLine; }

    /** Last scroll instruction sent to the webview, or null if none was sent yet. */
    getLastPostedScroll(): { line: number; maxTopLine: number; atBottom: boolean; force: boolean; instant: boolean } | null {
        return this.lastPostedScroll;
    }

    /** Which side currently owns the scroll. */
    getSyncMaster(): SyncMaster { return this.syncMaster; }

    /** Feed a message through the real webview message handler. Integration tests use
     *  this to act as the preview, which they otherwise cannot script. */
    dispatchWebviewMessageForTest(message: unknown): void {
        this.handleWebviewMessage(message);
    }

    /**
     * Open (or reuse) the preview panel for the given Markdown file.
     *
     * @param filePath - Absolute path to the Markdown file.
     * @param config - Current extension configuration snapshot.
     * @param preserveFocus - If true, keep focus on the editor.
     * @param suppressNotification - If true, skip the loading progress notification.
     */
    open(filePath: string, config: Config, preserveFocus = false, suppressNotification = false): Promise<void> {
        this.lastConfig = config;
        this.suppressLoadingNotification = suppressNotification;

        if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
        if (this.linkFragment && this.linkFragment.filePath !== filePath) this.linkFragment = null;

        if (this.currentFilePath !== filePath) {
            this.lastScrollLine = -1;
            this.lastMaxTopLine = -1;
            this.lastAtBottom = false;
            this.pendingScrollRestore = true;
            this.lastDiagramContent = '';
            this.lastDiagrams = NO_DIAGRAMS;
            this.lastRenderedText = null;
            disposeViewersOf(this.id);
        }
        this.currentFilePath = filePath;

        if (this.panel) {
            this.panel.title = this.makeTitle();
            const optionsChanged = this.applyWebviewOptions();
            this.disposeEventHandlers();
            this.registerEventHandlers();
            if (optionsChanged) {
                this.initialHtmlSet = false;
            }
            if (suppressNotification) {
                this.panel.reveal(vscode.ViewColumn.Two, preserveFocus);
            } else if (!preserveFocus) {
                this.panel.reveal(vscode.ViewColumn.Two, false);
            }
        } else {
            const pmCfg = vscode.workspace.getConfiguration('plantumlMarkdownPreview');
            this.panel = vscode.window.createWebviewPanel(
                'plantumlMarkdownPreview',
                this.makeTitle(),
                { viewColumn: vscode.ViewColumn.Two, preserveFocus },
                {
                    enableScripts: true,
                    retainContextWhenHidden: pmCfg.get<boolean>('retainPreviewContext', true),
                    localResourceRoots: config.allowLocalImages ? this.buildLocalResourceRoots(filePath) : [vscode.Uri.file(__dirname)],
                }
            );
            trackFindPanel(this.panel);
            this.setUpPanel();
        }

        // Note: the initial scroll position is captured by renderPanel's
        // (!initialHtmlSet || pendingScrollRestore) branch from the active editor —
        // no need to set lastScrollLine here as well.
        return this.renderFirst(filePath);
    }

    /**
     * Show the latest text of a file in the open preview, for an export of what the preview shows:
     * another file, an edit not rendered yet and a hidden preview are rendered first.
     *
     * @param filePath - Absolute path to the Markdown file.
     * @param config - Current extension configuration snapshot.
     * @returns Settles when the text is rendered.
     * @throws When the file cannot be read or rendered, or with the message `Aborted` when the preview is closed.
     */
    async showLatest(filePath: string, config: Config): Promise<void> {
        const panel = this.panel;
        // Each round renders the text read in it; a file that keeps changing is exported as last rendered.
        for (let renders = 0, waits = 0; ;) {
            const text = findLiveSourceDocument(filePath)?.getText() ?? await fs.promises.readFile(filePath, 'utf8');
            if (!panel || this.panel !== panel) throw new Error('Aborted');
            const shown = this.currentFilePath === filePath;
            if (shown && (this.loadingRenderTimer || this.renderAbortController || (this.debounceTimer && waits++ < 20))) {
                await new Promise(resolve => setTimeout(resolve, 50));
                continue;
            }
            if (shown && !this.pendingShowRender && this.lastRenderedText === text) return;
            if (renders === 3 || (renders > 0 && this.lastRenderFailed)) {
                if (shown && !this.pendingShowRender && this.lastRenderedText !== null) return;
                throw new Error(vscode.l10n.t('The diagram is not rendered, so it cannot be saved or copied.'));
            }
            renders++;
            // A hidden preview renders only once it is shown.
            if (!panel.visible) await this.revealPanel(panel);
            if (this.panel !== panel) throw new Error('Aborted');
            await this.open(filePath, config, true);
        }
    }

    /**
     * Bring a hidden panel to the front of its group.
     *
     * @param panel - The panel.
     * @returns Settles when it is shown or closed.
     */
    private revealPanel(panel: vscode.WebviewPanel): Promise<void> {
        return new Promise(resolve => {
            const listeners = [
                panel.onDidChangeViewState(() => { if (panel.visible) settle(); }),
                panel.onDidDispose(() => settle()),
            ];
            function settle(): void {
                for (const listener of listeners) listener.dispose();
                resolve();
            }
            panel.reveal(undefined, true);
        });
    }

    /**
     * Show the file of a Reading View in the panel VS Code handed over. Unlike
     * {@link open} it neither switches files nor reveals the panel.
     *
     * @param config - Current extension configuration snapshot.
     * @returns Settles when the first render ends.
     */
    openAdopted(config: Config): Promise<void> {
        if (!this.adopted || !this.panel || !this.currentFilePath) return Promise.resolve();
        this.lastConfig = config;
        this.panel.title = this.makeTitle();
        const fragment = takeLinkFragment(this.currentFilePath);
        if (fragment !== undefined) this.linkFragment = { filePath: this.currentFilePath, fragment };
        // Start where a source editor of the file last showed, as the built-in preview
        // does when a tab switches from the source.
        const source = takeSourcePosition(this.currentFilePath);
        if (source) {
            const { midLine, maxTopLine, atBottom } = this.calcScrollSync(source.topLine, source.bottomLine, source.lineCount);
            this.lastScrollLine = midLine;
            this.lastMaxTopLine = maxTopLine;
            this.lastAtBottom = atBottom;
        }
        // Before the first HTML: the panel comes without scripts or resource roots.
        this.applyWebviewOptions();
        this.setUpPanel();
        return this.renderFirst(this.currentFilePath);
    }

    /**
     * Prepare a panel that has no content yet: show the "Rendering..." page and
     * listen to the panel, the webview and the documents.
     */
    private setUpPanel(): void {
        if (!this.panel) return;
        const pmCfg = vscode.workspace.getConfiguration('plantumlMarkdownPreview');
        this.enableDiagramViewer = pmCfg.get<boolean>('enableDiagramViewer', true);
        this.setWebviewHtml(`<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head><body>
<div id="${LOADING_OVERLAY_ID}" style="position:fixed;top:0;left:0;width:100%;height:100%;background:var(--vscode-editor-background,#fff);display:flex;align-items:center;justify-content:center;z-index:9999;">
<div style="color:var(--vscode-editor-foreground,#333);font-size:14px;">${escapeHtml(vscode.l10n.t('Rendering...'))}</div>
</div></body></html>`);

        // A Reading View's panel is closed by VS Code; the preview's by the user.
        this.disposeDisposable = this.panel.onDidDispose(() => {
            if (this.adopted) {
                this.dispose();
                return;
            }
            // The viewer panels stay open; the viewer in the side bar explains how to show a diagram.
            releaseDiagramsOf(this.id);
            this.resetState();
        });
        if (this.zoomTracking) { this.zoomTracking.dispose(); this.zoomTracking = null; }
        this.zoomTracking = trackZoomPanel(this.panel);
        if (this.textWidthTracking) { this.textWidthTracking.dispose(); this.textWidthTracking = null; }
        this.textWidthTracking = trackTextWidthPanel(this.panel, () => this.currentFilePath);
        trackNavButtonsPanel(this.panel);
        trackOutlinePanel(this.panel, () => path.basename(this.currentFilePath ?? ''), () => this.currentFilePath ?? '');
        this.viewStateDisposable = this.panel.onDidChangeViewState(() => {
            if (!this.panel) return;
            if (!this.panel.visible) {
                // Snapshot the scroll line so a visible restore can detect whether
                // the source scrolled while we were hidden (see the active block).
                this.scrollLineWhenHidden = this.lastScrollLine;
                this.hiddenSinceShown = true;
                return;
            }
            const shownAfterHide = this.hiddenSinceShown;
            this.hiddenSinceShown = false;
            // Re-render on show when a render was deferred while hidden
            // (pendingShowRender). A webview recreated on show re-renders when it
            // reports its load (handleWebviewReady). A page without the preview
            // script (the "Rendering..." placeholder left by a failed full render)
            // never reports one, so it re-renders on show unless a render is under way.
            // This must run regardless of active state. The render pipeline's
            // pendingScrollRestore path restores to the source's current
            // position (lastScrollLine is kept up to date even while hidden).
            const placeholderShown = shownAfterHide && this.pageToken === null
                && !this.renderAbortController && !this.loadingRenderTimer;
            const willReRender = (this.pendingShowRender || placeholderShown)
                && !!this.currentFilePath && !!this.lastConfig;
            if (willReRender) {
                this.pendingShowRender = false;
                this.pendingScrollRestore = true;
                this.scrollLineWhenHidden = -1;
                void this.readFileContent(this.currentFilePath!).then((text) => {
                    if (text === null || !this.panel || !this.lastConfig) return;
                    void this.renderPanel(text).catch(err =>
                        this.outputChannel.appendLine(`[re-render on show] ${err}`)
                    );
                });
            }
            if (!this.panel.active) {
                // Preview lost focus — do NOT move the source editor here.
                // Per the user's rule, whichever side becomes current stays
                // put; the other side follows. When the source becomes the
                // new current, it is the preview that must follow, not the
                // source that gets yanked to the preview's position.
                return;
            }

            // Preview regained focus without a re-render. Two cases, by whether
            // the source scrolled while we were hidden:
            //  (B) source moved -> the source is the master; re-sync the preview
            //      to the source's current position (this is the bug we fix).
            //  (A) source unchanged -> the preview is the master. With
            //      retainContextWhenHidden=true the webview already holds its
            //      exact pixel position; sending scrollToLine (integer line)
            //      would cause sub-line round-trip drift, so send nothing.
            // (A re-render above already restored scroll via the render pipeline.)
            const sourceMovedWhileHidden = !willReRender &&
                this.scrollLineWhenHidden >= 0 && Math.round(this.lastScrollLine) !== Math.round(this.scrollLineWhenHidden);
            this.scrollLineWhenHidden = -1; // consume (avoid re-fire / false positives)
            if (sourceMovedWhileHidden && !this.adopted) {
                this.syncPreviewToSourceNow();
            }
        });
        this.registerEventHandlers();
    }

    /**
     * Read the file and render it for the first time.
     *
     * @param filePath - Absolute path to the Markdown file.
     * @returns Settles when the render ends, or when a later open supersedes it.
     */
    private renderFirst(filePath: string): Promise<void> {
        // If open() is called again before the first render completes,
        // resolve the previous promise immediately so it doesn't hang.
        return new Promise<void>((resolve) => {
            const prev = this.firstRenderResolve;
            this.firstRenderResolve = resolve;
            prev?.();

            void this.readFileContent(filePath).then((text) => {
                if (text === null) {
                    this.suppressLoadingNotification = false;
                    if (this.adopted && this.panel && this.currentFilePath === filePath) {
                        // Nothing else to show: replace the "Rendering..." page.
                        this.setWebviewHtml(errorPage(vscode.l10n.t('File not found: {0}', filePath)));
                    }
                    this.fireDeferredWork(resolve);
                    return;
                }
                if (this.currentFilePath !== filePath) {
                    this.fireDeferredWork(resolve);
                    return;
                }
                this.lastDiagramContent = this.extractDiagramContent(text);
                this.renderPanelWithLoading(text);
            }).catch(() => {
                this.suppressLoadingNotification = false;
                this.fireDeferredWork(resolve);
            });
        });
    }

    /** Apply new configuration and re-render if rendering-related keys changed. */
    updateConfig(config: Config): void {
        if (!this.panel || !this.currentFilePath) return;

        const oldConfig = this.lastConfig;
        this.lastConfig = config;

        if (!oldConfig) {
            // First config — full render
        } else {
            const changed = this.changedRenderKeys(config, oldConfig);

            if (changed.has('previewTheme')) {
                this.postTheme(config);
                if (changed.size === 1) return;
            }

            if (changed.size === 0) return;

            if (changed.has('mermaidTheme') || changed.has('mermaidLayout')) {
                void this.panel.webview.postMessage({
                    type: 'reinitMermaid',
                    theme: config.mermaidTheme || 'default',
                    layout: config.mermaidLayout || 'default'
                });
            }

            if (changed.has('allowLocalImages')) {
                this.applyWebviewOptions();
            }

            if (changed.has('mode') || changed.has('plantumlIncludePath')) {
                clearCache();
                clearServerCache();
                this.initialHtmlSet = false;
                this.setWebviewHtml(`<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head><body>
<div style="position:fixed;top:0;left:0;width:100%;height:100%;background:var(--vscode-editor-background,#fff);display:flex;align-items:center;justify-content:center;">
<div style="color:var(--vscode-editor-foreground,#333);font-size:14px;">${escapeHtml(vscode.l10n.t('Rendering...'))}</div>
</div></body></html>`);
            }

            if (changed.has('plantumlIncludePath')) {
                const resolved = resolveIncludePath(config) || '';
                if (config.plantumlIncludePath && resolved !== config.plantumlIncludePath) {
                    void vscode.window.showWarningMessage(
                        vscode.l10n.t('PlantUML include path "{0}" does not exist. Using workspace root instead.', config.plantumlIncludePath)
                    );
                }
                if (resolved) {
                    void vscode.window.showInformationMessage(
                        vscode.l10n.t('PlantUML include path changed to: {0}', resolved)
                    );
                }
                // Server restart is handled by handleLocalServerConfigChange() in extension.ts
                // via LOCAL_SERVER_KEYS — no need to restart here.
            }

            if ([...changed].some(k => HEAD_KEYS.has(k))) {
                this.initialHtmlSet = false;
            }
        }

        void this.readFileContent(this.currentFilePath).then((text) => {
            if (text === null) return;
            this.renderPanelWithLoading(text);
        }).catch(err => this.outputChannel.appendLine(`[config update error] ${err}`));
    }

    /**
     * Send the styles of the preview theme to the page.
     *
     * @param config - Configuration with the theme.
     */
    private postTheme(config: Config): void {
        const css = getThemeCss(config.previewTheme || 'github-light');
        this.lastPostedThemeCss = css;
        void this.panel?.webview.postMessage({ type: 'updateTheme', css });
    }

    /** Show a theme QuickPick and apply the selected theme. */
    async changeTheme(): Promise<void> {
        if (!this.panel) return;
        await changeMarkdownTheme(this.lastConfig, () => !!this.panel);
    }

    /**
     * Dispose the preview panel and all associated resources. A Reading View leaves
     * its panel to VS Code: it stops listening and rendering, and closes the diagram
     * viewers opened from it, which no longer receive updates.
     */
    dispose(): void {
        if (this.adopted) {
            disposeViewersOf(this.id);
            this.resetState();
            return;
        }
        if (this.panel) {
            this.panel.dispose();
        }
    }
}

/**
 * Create a Reading View of a Markdown file in a panel VS Code handed over, and start
 * its first render.
 *
 * @param adopted - The panel and the file it shows.
 * @param config - Current extension configuration snapshot.
 * @param outputChannel - Channel for render errors.
 * @returns The Reading View.
 */
export function createMarkdownReadingView(adopted: AdoptedPanel, config: Config, outputChannel: vscode.OutputChannel): MarkdownReadingView {
    const manager = new PreviewManager(outputChannel, adopted);
    const firstRender = manager.openAdopted(config);
    return {
        kind: 'markdown',
        filePath: () => adopted.filePath,
        panel: () => adopted.panel,
        firstRender,
        updateConfig: (c) => manager.updateConfig(c),
        changeTheme: () => manager.changeTheme(),
        getLastRenderedText: () => manager.getLastRenderedText(),
        ownsPendingDiagram: () => manager.ownsPendingDiagram(),
        getScrolledLine: () => manager.getScrolledLine(),
        getLastPostedScroll: () => manager.getLastPostedScroll(),
        dispatchWebviewMessage: (message) => manager.dispatchWebviewMessageForTest(message),
        jumpToLinkFragment: (fragment) => manager.jumpToLinkFragment(fragment),
        dispose: () => manager.dispose(),
    };
}

/**
 * Show a theme QuickPick and apply the selected theme (the preview, a Reading View or a
 * revision preview in front).
 *
 * @param lastConfig - Settings the view last rendered with, or null.
 * @param isOpen - Whether the view is still open; a view closed meanwhile applies nothing.
 */
export async function changeMarkdownTheme(lastConfig: Config | null, isOpen: () => boolean): Promise<void> {
    const currentPreviewTheme = lastConfig ? lastConfig.previewTheme : 'github-light';
    const currentPlantumlTheme = lastConfig ? lastConfig.plantumlTheme : 'default';
    const currentMermaidTheme = lastConfig ? lastConfig.mermaidTheme : 'default';
    const currentD2Theme = lastConfig ? lastConfig.d2Theme : 'Neutral Default';

    const plantumlThemes = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Fetching PlantUML theme list...') },
        () => listThemesAsync(lastConfig || { plantumlJarPath: '', javaPath: 'java', plantumlIncludePath: '' })
    );
    if (!isOpen()) return;

    const items = [
        { label: vscode.l10n.t('Preview Theme (Follow VS Code Color Theme)'), kind: vscode.QuickPickItemKind.Separator },
        ...buildThemeItems(VSCODE_THEME_KEYS, 'preview' as const, currentPreviewTheme),
        { label: vscode.l10n.t('Preview Theme (Light)'), kind: vscode.QuickPickItemKind.Separator },
        ...buildThemeItems(LIGHT_THEME_KEYS, 'preview' as const, currentPreviewTheme),
        { label: vscode.l10n.t('Preview Theme (Dark)'), kind: vscode.QuickPickItemKind.Separator },
        ...buildThemeItems(DARK_THEME_KEYS, 'preview' as const, currentPreviewTheme),
        { label: vscode.l10n.t('PlantUML Theme'), kind: vscode.QuickPickItemKind.Separator },
        ...buildThemeItems(['default', ...plantumlThemes], 'plantuml' as const, currentPlantumlTheme),
        { label: vscode.l10n.t('Mermaid Theme'), kind: vscode.QuickPickItemKind.Separator },
        ...buildThemeItems([...MERMAID_THEME_KEYS], 'mermaid' as const, currentMermaidTheme),
        { label: vscode.l10n.t('D2 Theme'), kind: vscode.QuickPickItemKind.Separator },
        ...buildThemeItems([...D2_THEME_KEYS], 'd2' as const, currentD2Theme),
    ];

    const selected = await showThemeQuickPick(items, vscode.l10n.t('Select theme'), 'preview', currentPreviewTheme);
    if (!isOpen()) return;

    if (!selected || !('category' in selected)) return;

    const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);

    try {
        if (selected.category === 'preview') {
            if (selected.themeKey === currentPreviewTheme) return;
            await cfg.update('previewTheme', selected.themeKey, vscode.ConfigurationTarget.Global);
        } else if (selected.category === 'plantuml') {
            if (selected.themeKey === currentPlantumlTheme) return;
            await cfg.update('plantumlTheme', selected.themeKey, vscode.ConfigurationTarget.Global);
        } else if (selected.category === 'mermaid') {
            if (selected.themeKey === currentMermaidTheme) return;
            await cfg.update('mermaidTheme', selected.themeKey, vscode.ConfigurationTarget.Global);
        } else if (selected.category === 'd2') {
            if (selected.themeKey === currentD2Theme) return;
            await cfg.update('d2Theme', selected.themeKey, vscode.ConfigurationTarget.Global);
        }
    } catch (err) {
        vscode.window.showErrorMessage(vscode.l10n.t('[PlantUML Markdown Preview] {0}', (err as Error).message));
    }
}
