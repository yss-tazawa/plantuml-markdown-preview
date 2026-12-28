/**
 * @module extension
 * @description VS Code extension entry point.
 *
 * Responsibilities:
 * - Register commands: openPreview / exportHtml / exportHtmlAndOpen / exportHtmlWidth{640,768,960,1024,1200,1440}[AndOpen] / exportHtmlFitToWidthLeft[AndOpen] / exportHtmlWidth{640,768,960,1024,1200,1440}Left[AndOpen] / exportPdf / exportPdfAndOpen / openExportSettings / changeTheme / openDiagramViewer / saveDiagramAsPng / saveDiagramAsSvg / copyDiagramAsPng / exportAllDiagramsAsSvg / exportAllDiagramsAsPng / goToIncludeFile / openIncludeSource / reopenAsSource / reopenAsReadingView / toggleReadingView / showPreviewToSide / showPreview / reopenAsPreview / openDiagramInNewTab / openDiagramInNewWindow / openDiagramInSideBar / openDiagramViewerInNewTab / insertDiagram.* / showOutline / showFindBar / hideFindBar / findNextInPreview / findPreviousInPreview / showNavigationButtons / hideNavigationButtons
 * - Register the Reading View custom editors (src/preview-editor.ts)
 * - Stand in for the built-in Markdown preview entries while useAsDefaultPreview is on (src/default-preview.ts)
 * - Read VS Code settings (getConfig)
 * - Auto-follow active editor tab (editorTracker)
 * - Propagate settings changes to the preview (configWatcher)
 * - Inject PlantUML plugin into VS Code built-in Markdown preview (extendMarkdownIt)
 */
import * as vscode from 'vscode';
import path from 'path';
import { existsSync } from 'fs';
import { execFile } from 'child_process';
import { exportToHtml, exportToPdf, clearMdCache, handleExportEvent, readSourceBlocks, readSourceDiagrams, readSourceHeadings } from './src/exporter.js';
import { plantumlPlugin } from './src/renderer.js';
import { clearCache, stopRenders, resolveIncludePath, extractIncludeFromLine, extractIncludePaths } from './src/plantuml.js';
import { clearServerCache } from './src/plantuml-server.js';
import { checkJavaAvailability, checksJavaOnSettingsChange, announcesJavaPathChange, cancelRunningJavaChecks, javaCheckKeyChanged, notifyJavaUnavailable, setJavaCheckHandlers } from './src/java-check.js';
import type { JavaCheckResult } from './src/java-check.js';
import { getShownGuidance } from './src/notify-once.js';
import type { ShownGuidance } from './src/notify-once.js';
import { prepareLocalServer, startLocalServer, stopLocalServer, restartLocalServer, setLocalServerOutputChannel, setOnServerStateChange, setConfigGetter, setLocalServerPidStore, cleanupStaleLocalServer, setJavaAvailabilityChecker, getLocalServerDiagnostics, handleServerEvent, setServerReadyTimeoutForTest } from './src/local-server.js';
import type { LocalServerState, LocalServerDiagnostics } from './src/local-server.js';
import { createStatusBarItem, updateStatusBar, showModeQuickPick, writeMode, SELECT_MODE_COMMAND } from './src/status-bar.js';
import { initPreviewZoom, applyPreviewZoomSetting, getPreviewZoomStatus } from './src/preview-zoom.js';
import { applyNavButtonsSetting } from './src/nav-buttons.js';
import { initPreviewTextWidth, applyPreviewTextWidthSetting, getPreviewTextWidthStatus, getCurrentTextColumn } from './src/preview-text-width.js';
import { currentLayoutExportOptions } from './src/text-column.js';
import { snapPreviewZoom, DEFAULT_PREVIEW_ZOOM } from './src/preview-zoom-levels.js';
import { PreviewManager } from './src/preview.js';
import { execJava, findLiveSourceDocument, isLiveSourceUri } from './src/utils.js';
import { isMarkdownFile } from './src/markdown-files.js';
import { getActiveReadingView, allReadingViews, removeReadingView, pickTargetPath, landsOnNotice, markdownViewShowing } from './src/preview-registry.js';
import { otherSideOf, restoreDiffs } from './src/diff-views.js';
import { registerReadingViews, detectSwitchInPlace, canSwitchDiffInPlace, canSwitchInPlace, releaseSwitchInPlace, reopenAsSource, reopenAsReadingView, READING_VIEW_TYPES, noticeMessage, readingViewTypeForFile } from './src/preview-editor.js';
import { DIAGRAM_LINK_EXTENSIONS } from './src/link-open.js';
import { registerDefaultPreview, syncBuiltinReplacement, releaseBuiltinReplacement, isReplacingBuiltin } from './src/default-preview.js';
import { clearBrowserCache } from './src/browser-finder.js';
import { exportAllDiagrams, queueExport } from './src/bulk-export.js';
import {
    disposeAllViewers, diagramAction, openPendingDiagramViewer, getPendingDiagramContext, getDiagramViewers, registerDiagramViewerView, releaseDiagramViewerContext,
    openSideBarDiagramInNewTab, sideBarDiagramAction, getSideBarDiagram, SIDE_BAR_SECTION,
} from './src/diagram-viewer.js';
import { registerDiagramInsertCommands } from './src/diagram-insert.js';
import { openPumlPreview, updatePumlConfig, getCurrentPumlFilePath, disposePumlPreview, getPumlPreviewPanel, changePumlTheme, getLastPumlRender } from './src/puml-preview.js';
import type { PumlRender } from './src/puml-preview.js';
import { getOutline, registerOutlineView, releaseOutlineContext } from './src/outline-view.js';
import { findInPage, releasePageFocusContext, setOtherSideLookup, toggleFindBar } from './src/page-find-host.js';
import { setMermaidExtensionUri, setMermaidOutputChannel, openMermaidPreview, updateMermaidConfig, getCurrentMermaidFilePath, disposeMermaidPreview, getMermaidPreviewPanel, changeMermaidTheme, getLastMermaidThemePost, getLastMermaidSourcePost } from './src/mermaid-preview.js';
import type { MermaidThemePost, MermaidSourcePost } from './src/mermaid-preview.js';
import { openD2Preview, updateD2Config, getCurrentD2FilePath, disposeD2Preview, getD2PreviewPanel, changeD2Theme, getLastD2Render } from './src/d2-preview.js';
import type { D2Render } from './src/d2-preview.js';
import { initD2, disposeD2 } from './src/d2-renderer.js';
import { setRevisionPreviewOutputChannel, openRevisionPreview, updateRevisionPreviewConfig, disposeRevisionPreviews, getOpenRevisionPreviews, getActiveRevisionPreview, changeActiveRevisionTheme } from './src/revision-preview.js';
import { HEAD_REVISION, STAGED_REVISION, type Revision } from './src/git.js';
import { BODY_FONT, MONO_FONT } from './src/themes/base.js';
import { CONFIG_SECTION, MODE_PRESETS, OUTPUT_CHANNEL_NAME, isLazyDeferralActive, resolveAllowLocalImages, resolvePdfPaperSize, resolvePdfScale, resolveStartMode, resolveTableVerticalAlign, resolvePreviewTextWidth, resolveFontFamily, resolvePreviewFontSize, DEFAULT_PREVIEW_FONT_SIZE, DEFAULT_PREVIEW_TEXT_WIDTH, type Config, type HtmlImages, type Mode, type PreviewTextWidth, type TableVerticalAlign, type TableWrap } from './src/config.js';
import { ImagesFolderInUseError, ImagesFolderNameTakenError } from './src/export-images.js';
import { registerCompletionProviders } from './src/completion/register.js';
import { registerColorProviders } from './src/color/register.js';
import { rewriteLegacyAllowLocalImages } from './src/allow-local-images-legacy.js';
import { rewriteLegacyPdfScale } from './src/pdf-scale-legacy.js';
import { recordPreviewThemeIfUnset, PREVIEW_THEME_RECORDED_KEY } from './src/preview-theme-default.js';
import type MarkdownIt from 'markdown-it';

/** Module-level reference set in activate(). Used by resolveMarkdownPath(). */
let previewManager: PreviewManager;

/** Absolute path to the extension root directory, set during activate(). */
let extensionPath = '';

/**
 * Resolve the path to the bundled PlantUML jar.
 *
 * Returns an empty string when `extensionPath` is not yet set (before activate)
 * or when the bundled jar file does not exist on disk.
 *
 * @returns Absolute path to the bundled jar, or empty string if unavailable.
 */
function resolveBundledJarPath(): string {
    if (!extensionPath) return '';
    const bundled = path.join(extensionPath, 'vendor', 'plantuml.jar');
    if (!existsSync(bundled)) {
        console.warn(`Bundled PlantUML jar not found at: ${bundled}`);
        return '';
    }
    return bundled;
}

/**
 * Read extension settings from the VS Code configuration store.
 *
 * When `plantumlJarPath` is empty (default), falls back to the bundled PlantUML jar
 * located at `<extensionPath>/vendor/plantuml.jar`.
 *
 * @returns Current configuration values with defaults applied.
 */
function getConfig(): Config {
    const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const userJarPath = cfg.get<string>('plantumlJarPath', '');
    const mode = (cfg.get<string>('mode', 'fast') as Mode);
    const preset = MODE_PRESETS[mode] ?? MODE_PRESETS.fast;
    // Resolve the start mode from the new StartMode setting, honoring the legacy autoStart boolean.
    // inspect() distinguishes a user-set value (global/workspace/folder) from a package.json default,
    // so an unset StartMode does not mask a user's explicit legacy autoStart=false.
    const startModeInspect = cfg.inspect<string>('plantumlLocalServerStartMode');
    const autoStartInspect = cfg.inspect<boolean>('plantumlLocalServerAutoStart');
    const explicitStartMode = startModeInspect?.workspaceFolderValue ?? startModeInspect?.workspaceValue ?? startModeInspect?.globalValue;
    const explicitAutoStart = autoStartInspect?.workspaceFolderValue ?? autoStartInspect?.workspaceValue ?? autoStartInspect?.globalValue;
    return {
        mode,
        plantumlJarPath: (userJarPath && existsSync(userJarPath) ? userJarPath : '') || resolveBundledJarPath(),
        javaPath: cfg.get<string>('javaPath', 'java'),
        dotPath: cfg.get<string>('dotPath', 'dot'),
        debounceNoDiagramChangeMs: cfg.get<number>('debounceNoDiagramChangeMs') ?? preset.debounceNoDiagramChangeMs,
        debounceDiagramChangeMs: cfg.get<number>('debounceDiagramChangeMs') ?? preset.debounceDiagramChangeMs,
        plantumlTheme: cfg.get<string>('plantumlTheme', 'default'),
        plantumlScale: cfg.get<string>('plantumlScale', '100%'),
        previewTheme: cfg.get<string>('previewTheme', 'github-light'),
        allowLocalImages: resolveAllowLocalImages(cfg.get<string>('allowLocalImages', 'mode-default'), preset.allowLocalImages),
        allowHttpImages: cfg.get<boolean>('allowHttpImages', false),
        renderMode: preset.renderMode,
        plantumlServerUrl: cfg.get<string>('plantumlServerUrl', 'https://www.plantuml.com/plantuml'),
        plantumlLocalServerPort: cfg.get<number>('plantumlLocalServerPort', 0),
        plantumlLocalServerStartMode: resolveStartMode(explicitStartMode, explicitAutoStart),
        plantumlLocalServerHost: cfg.get<string>('plantumlLocalServerHost', '127.0.0.1'),
        plantumlLocalServerJvmHeapPreset: cfg.get<Config['plantumlLocalServerJvmHeapPreset']>('plantumlLocalServerJvmHeapPreset', 'medium'),
        plantumlLocalServerJvmInitialHeapMb: cfg.get<number>('plantumlLocalServerJvmInitialHeapMb', 16),
        plantumlLocalServerJvmMaxHeapMb: cfg.get<number>('plantumlLocalServerJvmMaxHeapMb', 512),
        mermaidTheme: cfg.get<string>('mermaidTheme', 'default'),
        mermaidLayout: cfg.get<string>('mermaidLayout', 'default'),
        mermaidScale: cfg.get<string>('mermaidScale', '80%'),
        htmlMaxWidth: cfg.get<string>('htmlMaxWidth', '960px'),
        htmlAlignment: cfg.get<string>('htmlAlignment', 'center'),
        htmlTableWrap: cfg.get<TableWrap>('htmlTableWrap', 'words'),
        htmlImages: cfg.get<HtmlImages>('htmlImages', 'embed'),
        tableVerticalAlign: resolveTableVerticalAlign(cfg.get<string>('tableVerticalAlign', 'middle')),
        enableMath: cfg.get<boolean>('enableMath', true),
        showFrontMatter: cfg.get<boolean>('showFrontMatter', true),
        showNavigationButtons: cfg.get<boolean>('showNavigationButtons', true),
        pdfScale: resolvePdfScale(cfg.get<number>('pdfScale', 100)),
        pdfPaperSize: resolvePdfPaperSize(cfg.get<string>('pdfPaperSize', 'A4')),
        previewZoom: snapPreviewZoom(cfg.get<number>('previewZoom', DEFAULT_PREVIEW_ZOOM)),
        previewTextWidth: resolvePreviewTextWidth(cfg.get<string>('previewTextWidth', DEFAULT_PREVIEW_TEXT_WIDTH)),
        fontAliasing: vscode.workspace.getConfiguration('workbench').get<string>('fontAliasing', 'default'),
        previewFontFamily: resolveFontFamily(cfg.get<string>('previewFontFamily', BODY_FONT), BODY_FONT),
        previewFontSize: resolvePreviewFontSize(cfg.get<number>('previewFontSize', DEFAULT_PREVIEW_FONT_SIZE)),
        previewCodeFontFamily: resolveFontFamily(cfg.get<string>('previewCodeFontFamily', MONO_FONT), MONO_FONT),
        plantumlIncludePath: cfg.get<string>('plantumlIncludePath', ''),
        d2Theme: cfg.get<string>('d2Theme', 'Neutral Default'),
        d2Layout: cfg.get<string>('d2Layout', 'dagre'),
        d2Scale: cfg.get<string>('d2Scale', '70%'),
        // Intentionally not declared in package.json contributes.configuration (hidden debug setting)
        debugSimulateNoJava: cfg.get<boolean>('debugSimulateNoJava', false),
    };
}

/**
 * Resolve the target Markdown file path from available sources.
 *
 * Resolution order ({@link pickTargetPath}):
 * 1. Command argument URI (right-click menu)
 * 2. Active Markdown Reading View (none when it shows the notice for a non-file document)
 * 3. Active text editor
 * 4. Currently previewed file
 *
 * The chosen path is judged by its open live document when there is one, by its
 * extension otherwise ({@link isMarkdownFile}). Returns null when it is not Markdown.
 *
 * @param [uri] - URI passed from a command invocation (e.g. explorer context menu).
 * @returns Absolute Markdown file path, or null if no Markdown source is available.
 */
function resolveMarkdownPath(uri?: vscode.Uri): string | null {
    const fsPath = pickTargetPath('markdown', uri?.fsPath, getActiveReadingView(),
        vscode.window.activeTextEditor?.document.uri.fsPath, previewManager.getCurrentFilePath());
    if (!fsPath) return null;
    return isMarkdownFile(fsPath, findLiveSourceDocument(fsPath)) ? fsPath : null;
}

/** Tell the user a command cannot act on the Reading View in front, which shows the notice. */
function showNoticeError(): void {
    vscode.window.showErrorMessage(noticeMessage());
}

/**
 * Tell the user a command found no file to act on, or, when the command landed on a
 * Reading View showing the notice ({@link landsOnNotice}), the notice's text.
 *
 * @param uri - URI the command was given, if any.
 * @param message - The localized error.
 */
function showNoFileError(uri: vscode.Uri | undefined, message: string): void {
    if (landsOnNotice(uri?.fsPath, getActiveReadingView())) {
        showNoticeError();
        return;
    }
    vscode.window.showErrorMessage(message);
}

/** PlantUML file extensions supported for standalone preview. */
const PUML_EXTENSIONS = ['.puml', '.plantuml'];

/** Check whether a file path matches any of the given extensions (case-insensitive). */
function isDiagramFile(fsPath: string, extensions: readonly string[]): boolean {
    const lower = fsPath.toLowerCase();
    return extensions.some(ext => lower.endsWith(ext));
}

/**
 * Check whether a file path has a PlantUML extension.
 */
function isPumlFile(fsPath: string): boolean {
    return isDiagramFile(fsPath, PUML_EXTENSIONS);
}

/**
 * Resolve the target PlantUML file path from available sources, in the order of
 * {@link pickTargetPath}.
 *
 * @param [uri] - URI passed from a command invocation.
 * @returns Absolute .puml file path, or null if unavailable.
 */
function resolvePumlPath(uri?: vscode.Uri): string | null {
    const fsPath = pickTargetPath('puml', uri?.fsPath, getActiveReadingView(),
        vscode.window.activeTextEditor?.document.uri.fsPath, getCurrentPumlFilePath());
    return fsPath && isPumlFile(fsPath) ? fsPath : null;
}

/** Mermaid file extensions supported for standalone preview. */
const MERMAID_EXTENSIONS = ['.mmd', '.mermaid'];

/**
 * Check whether a file path has a Mermaid extension.
 */
function isMermaidFile(fsPath: string): boolean {
    return isDiagramFile(fsPath, MERMAID_EXTENSIONS);
}

/**
 * Resolve the target Mermaid file path from available sources, in the order of
 * {@link pickTargetPath}.
 *
 * @param [uri] - URI passed from a command invocation.
 * @returns Absolute .mmd/.mermaid file path, or null if unavailable.
 */
function resolveMermaidPath(uri?: vscode.Uri): string | null {
    const fsPath = pickTargetPath('mermaid', uri?.fsPath, getActiveReadingView(),
        vscode.window.activeTextEditor?.document.uri.fsPath, getCurrentMermaidFilePath());
    return fsPath && isMermaidFile(fsPath) ? fsPath : null;
}

/** D2 file extensions supported for standalone preview. */
const D2_EXTENSIONS = ['.d2'];

/**
 * Check whether a file path has a D2 extension.
 */
function isD2File(fsPath: string): boolean {
    return isDiagramFile(fsPath, D2_EXTENSIONS);
}

/**
 * Resolve the target D2 file path from available sources, in the order of
 * {@link pickTargetPath}.
 *
 * @param [uri] - URI passed from a command invocation.
 * @returns Absolute .d2 file path, or null if unavailable.
 */
function resolveD2Path(uri?: vscode.Uri): string | null {
    const fsPath = pickTargetPath('d2', uri?.fsPath, getActiveReadingView(),
        vscode.window.activeTextEditor?.document.uri.fsPath, getCurrentD2FilePath());
    return fsPath && isD2File(fsPath) ? fsPath : null;
}

/**
 * The file an export command acts on. With no file given and a revision preview in front (its
 * right-click menu, the Command Palette), the file that preview shows and its content at the revision.
 *
 * @param [uri] - URI passed from a command invocation.
 * @returns The file, or null when there is none, and the Markdown to export in place of the file's; for a revision
 *   preview whose revision does not have the file, the reason in place of the file.
 */
function resolveExportTarget(uri?: vscode.Uri): { filePath: string | null; text?: string; missing?: string } {
    const revision = uri?.fsPath ? undefined : getActiveRevisionPreview();
    if (revision?.content === null) {
        return { filePath: null, missing: vscode.l10n.t('{0} does not exist at {1}.', path.basename(revision.filePath), revision.label) };
    }
    if (revision) return { filePath: revision.filePath, text: revision.content };
    return { filePath: resolveMarkdownPath(uri) };
}

/** Options of an export command: PDF, fit to width and its alignment, orientation. */
type ExportOptions = { fitToWidth?: boolean | number; fitToWidthAlign?: 'center' | 'left'; pdf?: boolean; landscape?: boolean };

/**
 * Validate the Markdown file path, verify jarPath setting, and run export.
 *
 * Shows user-facing error messages when validation fails (not Markdown, jarPath not set).
 *
 * @param [uri] - URI passed from a command invocation.
 * @param [options] - Export options (fitToWidth, pdf).
 * @returns Absolute path of the generated file (HTML or PDF), or null on failure.
 */
async function runExport(uri?: vscode.Uri, options?: ExportOptions): Promise<string | null> {
    const { filePath, text, missing } = resolveExportTarget(uri);
    if (missing) {
        vscode.window.showErrorMessage(vscode.l10n.t('Export failed: {0}', missing));
        return null;
    }
    if (!filePath) {
        showNoFileError(uri, vscode.l10n.t('No Markdown file is selected.'));
        return null;
    }

    const config = getConfig();

    // plantumlJarPath check is only needed for local mode
    if (config.renderMode !== 'server' && !config.plantumlJarPath) {
        const openSettingsLabel = vscode.l10n.t('Open Settings');
        const action = await vscode.window.showErrorMessage(
            vscode.l10n.t('PlantUML jar is not configured. Open settings?'),
            openSettingsLabel
        );
        if (action === openSettingsLabel) {
            void vscode.commands.executeCommand(
                'workbench.action.openSettings',
                'plantumlMarkdownPreview.plantumlJarPath'
            );
        }
        return null;
    }

    try {
        return await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: options?.pdf
                    ? vscode.l10n.t('Exporting PDF...')
                    : vscode.l10n.t('Rendering diagrams...'),
                cancellable: false,
            },
            async () => {
                if (options?.pdf) {
                    return await exportToPdf(filePath, config, undefined, options?.landscape, text);
                }
                return await exportToHtml(filePath, config, undefined, options?.fitToWidth, options?.fitToWidthAlign, text);
            }
        );
    } catch (err) {
        if (err instanceof ImagesFolderInUseError) {
            vscode.window.showWarningMessage(vscode.l10n.t('The "{0}" folder next to the document contains files this document uses, so nothing was exported. Set "plantumlMarkdownPreview.htmlImages" to "embed" or "keep".', err.folder));
            return null;
        }
        if (err instanceof ImagesFolderNameTakenError) {
            vscode.window.showWarningMessage(vscode.l10n.t('A file named "{0}" is next to the document, so nothing was exported. Rename the file or move it to another folder.', err.folder));
            return null;
        }
        vscode.window.showErrorMessage(vscode.l10n.t('Export failed: {0}', (err as Error).message));
        return null;
    }
}

/**
 * Open a file with the system's default application.
 *
 * Uses child_process.execFile to pass the native filesystem path directly,
 * avoiding percent-encoding issues with non-ASCII characters in file:// URIs.
 *
 * @param filePath - Absolute path to the file to open.
 */
function openInDefaultApp(filePath: string): void {
    if (!existsSync(filePath)) {
        vscode.window.showErrorMessage(vscode.l10n.t('File not found: {0}', filePath));
        return;
    }
    const cmd = process.platform === 'win32' ? 'explorer.exe'
        : process.platform === 'darwin' ? 'open' : 'xdg-open';
    // explorer.exe splits a path at a comma unless it is quoted, and only a path with a space is quoted by Node.
    const [args, options] = process.platform === 'win32'
        ? [[`"${filePath}"`], { windowsVerbatimArguments: true }] : [[filePath], {}];
    const child = execFile(cmd, args, options, (err) => {
        // explorer.exe returns exit code 1 on success; only show errors on non-Windows platforms
        if (err && process.platform !== 'win32') {
            vscode.window.showErrorMessage(vscode.l10n.t('Failed to open file: {0}', err.message));
        }
    });
    child.unref();
}

/** Reference to the in-flight JVM warmup child process for cleanup on deactivate. */
let warmupChild: ReturnType<typeof execJava> | null = null;

/** Last known config for detecting local-server relevant changes. */
let lastKnownConfig: Config | null = null;

/**
 * Check Java for 'local' rendering, which has no server to report a missing Java,
 * and show the guidance when Java is unusable. The guidance is not awaited, so
 * callers can await this safely.
 *
 * @param config - Current extension settings.
 * @returns The check outcome ('unknown' when the probe gave no verdict).
 */
async function checkLocalJava(config: Config): Promise<JavaCheckResult> {
    const result = await checkJavaAvailability(config);
    notifyJavaUnavailable(result, config.javaPath);
    return result;
}

/**
 * Show a confirmation dialog to switch to Easy mode.
 *
 * Warns the user that diagram source will be sent to a PlantUML server,
 * then updates the global mode setting if confirmed.
 *
 * @param config - Current extension settings (for server URL display).
 */
async function promptSwitchToEasy(config: Config): Promise<void> {
    const serverUrl = config.plantumlServerUrl || 'https://www.plantuml.com/plantuml';
    const yesLabel = vscode.l10n.t('Yes, switch to Easy mode');
    const confirm = await vscode.window.showWarningMessage(
        vscode.l10n.t('Easy mode sends diagram source to a PlantUML server ({0}). Continue?', serverUrl),
        yesLabel,
        vscode.l10n.t('Cancel')
    );
    if (confirm === yesLabel) {
        await writeMode('easy');
    }
}

/** Maximum number of entries {@link recordOutputChannel} keeps. */
const OUTPUT_LOG_LIMIT = 2000;

/**
 * Wrap an output channel so every `append`/`appendLine` is also kept in a bounded
 * in-memory log, each entry prefixed with a sequence number (`#<n>`, counting
 * from 1 since activation, never reused) and an ISO timestamp. The channel itself
 * receives exactly the original text, so what users see is unchanged.
 *
 * VS Code hands out a frozen channel object, so the methods cannot be patched in
 * place; the returned proxy forwards every other member to the real channel.
 *
 * @param channel - The channel the extension created.
 * @returns The recording channel and a reader for the recorded log.
 */
function recordOutputChannel(channel: vscode.OutputChannel): { channel: vscode.OutputChannel; read: () => string } {
    const entries: string[] = [];
    let seq = 0;
    const record = (value: unknown): void => {
        const text = String(value);
        const stamp = new Date().toISOString();
        for (const line of text.split(/\r?\n/)) entries.push(`#${++seq} ${stamp} ${line}`);
        if (entries.length > OUTPUT_LOG_LIMIT) entries.splice(0, entries.length - OUTPUT_LOG_LIMIT);
    };
    const recording = new Proxy({} as vscode.OutputChannel, {
        get(_target, prop) {
            if (prop === 'appendLine' || prop === 'append') {
                return (value: string) => { record(value); channel[prop](value); };
            }
            const member: unknown = Reflect.get(channel, prop);
            return typeof member === 'function' ? member.bind(channel) : member;
        },
    });
    return { channel: recording, read: () => entries.join('\n') };
}

/**
 * Handles exposed on the activation result purely so integration tests running in
 * a real extension host can observe preview state. VS Code offers no API to
 * enumerate webview panels, so a test cannot reach the preview any other way.
 * Nothing in the extension itself reads these.
 */
export interface TestHooks {
    /** The live preview webview panel, or null when no preview is open. */
    getPreviewPanel(): vscode.WebviewPanel | null;
    /** Absolute path of the file the preview is currently showing. */
    getPreviewFilePath(): string | null;
    /** Whether the most recent render ended in an error. */
    getLastRenderFailed(): boolean;
    /** Source text the preview most recently rendered. */
    getLastRenderedText(): string | null;
    /** Markup produced by the most recent completed render. */
    getLastRenderedHtml(): string | null;
    /** Theme CSS most recently sent to the preview webview. */
    getLastPostedThemeCss(): string | null;
    /** Last scroll instruction the preview sent to its webview. */
    getLastPostedScroll(): { line: number; maxTopLine: number; atBottom: boolean; force: boolean; instant: boolean } | null;
    /** Which side currently owns the scroll: 'none' | 'editor' | 'preview'. */
    getSyncMaster(): string;
    /** Deliver a message as if the preview webview had posted it. */
    dispatchWebviewMessage(message: unknown): void;
    /** Title and markup of every open revision preview panel. */
    getRevisionPreviews(): { title: string; html: string }[];
    /** Whether a standalone preview panel is visible and its column, or null when none is open. */
    getStandalonePreviewView(kind: 'puml' | 'mermaid' | 'd2'): { visible: boolean; viewColumn: vscode.ViewColumn | undefined } | null;
    /** Markup of the standalone PlantUML preview panel, or null when none is open. */
    getPumlPreviewHtml(): string | null;
    /** File, SVG markup (or error HTML) and background of the standalone PlantUML preview's latest render. */
    getLastPumlRender(): PumlRender | null;
    /** Markup of the standalone Mermaid preview panel, or null when none is open. */
    getMermaidPreviewHtml(): string | null;
    /** File and theme of the latest `updateMermaidTheme` sent to the standalone Mermaid preview. */
    getLastMermaidThemePost(): MermaidThemePost | null;
    /** File and source of the latest `updateSource` sent to the standalone Mermaid preview. */
    getLastMermaidSourcePost(): MermaidSourcePost | null;
    /** Markup of the standalone D2 preview panel, or null when none is open. */
    getD2PreviewHtml(): string | null;
    /** File, SVG markup (or error HTML) and background of the standalone D2 preview's latest render. */
    getLastD2Render(): D2Render | null;
    /** Guidance notifications (Java and the local server) shown since activation (most recent entries only). */
    getShownGuidance(): ShownGuidance[];
    /**
     * Everything written to the extension's output channel since activation (most
     * recent entries only), one entry per line as `#<sequence number> <ISO time> <text>`.
     * Empty in production.
     */
    getOutputLog(): string;
    /** Snapshot of the local PlantUML server state (status, URL, counters, last error). */
    getLocalServerState(): LocalServerDiagnostics;
    /** Shorten the limit for a spawned local server to answer (no value restores it). */
    setServerReadyTimeout(ms?: number): void;
    /** Run the activation step that records the preview theme when no scope sets it.
     *  `state` replaces the extension's global state (which holds the run-once marker). */
    recordPreviewThemeIfUnset(state?: vscode.Memento): Promise<boolean>;
    /** Wait for the recording step activation started; returns whether it wrote the
     *  setting and the run-once marker now held by the extension's global state. */
    getActivationThemeRecording(): Promise<{ written: boolean; marker: unknown }>;
    /** Run the step that replaces leftover boolean `allowLocalImages` values in the user and
     *  workspace settings; returns how many it rewrote. */
    rewriteLegacyAllowLocalImages(): Promise<number>;
    /** How many leftover boolean `allowLocalImages` values the activation step rewrote, and
     *  whether the first configuration activation read allows local images. */
    getActivationAllowLocalImagesRewrite(): { rewritten: number; initialAllowLocalImages: boolean };
    /** Run the step that replaces leftover scale factors of `pdfScale` in the user and
     *  workspace settings with percentages; returns how many it rewrote. */
    rewriteLegacyPdfScale(): Promise<number>;
    /** How many leftover scale factors of `pdfScale` the activation step rewrote, and the
     *  scale (%) the first configuration activation read. */
    getActivationPdfScaleRewrite(): { rewritten: number; initialPdfScale: number };
    /**
     * Every open Reading View: its view type and panel, whether it draws its file (false
     * for the notice shown for a non-file document) and, when it does, the file, the
     * source text it last rendered and, for Markdown, the last scroll instruction and a
     * way to deliver a message as if its webview had posted it.
     */
    getEditorPreviews(): EditorPreviewProbe[];
    /** Every open diagram viewer: the id of the preview or Reading View it belongs to, its diagram index and latest SVG. */
    getDiagramViewers(): { owner: number; index: number; svg: string | null }[];
    /** The diagram the viewer in the side bar shows, or null while it explains how to show one. */
    getSideBarDiagram(): { owner: number; index: number; name: string; svg: string } | null;
    /** What the outline in the side bar shows. */
    getOutline(): { message: string | undefined; headings: string[]; selected: string[]; visible: boolean };
    /** Whether in-place switching was detected, once the detection at activation ends. */
    getCanSwitchInPlace(): Promise<boolean>;
    /** Whether the built-in Markdown preview entries are replaced, once the queued updates of the context keys end. */
    getReplacingBuiltin(): Promise<boolean>;
    /** The shared preview zoom level, whether its status bar item is shown, and its text. */
    getPreviewZoomStatus(): { zoom: number; shown: boolean; text: string };
    /** The text width setting, whether the status bar item of the width of the text is shown, and its text. */
    getPreviewTextWidthStatus(): { mode: 'fixed' | 'full'; shown: boolean; text: string };
    /** Each extension a link opens as a diagram file, with the view type of the Reading View that opens it (null for none). */
    getDiagramLinkReadingViews(): { ext: string; viewType: string | null }[];
}

/** One Reading View as {@link TestHooks.getEditorPreviews} reports it. */
export interface EditorPreviewProbe {
    /** View type of the custom editor. */
    viewType: string;
    /** The panel VS Code handed over. */
    panel: vscode.WebviewPanel;
    /** Whether it draws its file (false for the notice shown for a non-file document). */
    rendered: boolean;
    /** Absolute path of the file it draws, or null for the notice. */
    filePath: string | null;
    /** Source text it last rendered, or null. */
    lastRenderedText: string | null;
    /** Last scroll instruction handed to a Markdown view's webview, or null. */
    lastPostedScroll: { line: number; maxTopLine: number; atBottom: boolean; force: boolean; instant: boolean } | null;
    /** Deliver a message to a Markdown view as if its webview had posted it; no-op otherwise. */
    dispatchWebviewMessage(message: unknown): void;
}

/** Shape returned by {@link activate}. `extendMarkdownIt` is the contract VS Code's
 *  built-in Markdown preview consumes; `__test` exists only for integration tests. */
export interface ExtensionApi {
    extendMarkdownIt: (md: MarkdownIt) => MarkdownIt;
    __test: TestHooks;
}

/**
 * Called by VS Code when the extension is activated.
 *
 * Registers all commands, the active editor tracker, and the configuration watcher.
 *
 * @param context - Extension context for managing subscriptions and storage.
 */
export async function activate(context: vscode.ExtensionContext): Promise<ExtensionApi> {
    extensionPath = context.extensionPath;

    // Create and register the shared output channel so its lifecycle is managed
    // by context.subscriptions regardless of preview panel state.
    const rawChannel = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME);
    context.subscriptions.push(rawChannel);
    // Outside production (tests, development) everything below logs through the
    // recording wrapper so the test hooks can read it; production uses the channel as is.
    const outputLog = context.extensionMode !== vscode.ExtensionMode.Production
        ? recordOutputChannel(rawChannel)
        : { channel: rawChannel, read: () => '' };
    const channel = outputLog.channel;
    // Replace leftover boolean values before the settings are read: they are no longer
    // read, so without this the first render would take the mode default for them.
    const allowLocalImagesRewrite = await rewriteLegacyAllowLocalImages(line => channel.appendLine(line));
    // Replace leftover scale factors too, so the settings show the percentages they are read as.
    const pdfScaleRewrite = await rewriteLegacyPdfScale(line => channel.appendLine(line));
    previewManager = new PreviewManager(channel);
    context.subscriptions.push(previewManager);
    // Before any Mermaid page is built: a Reading View may open before the preview.
    setMermaidExtensionUri(context.extensionUri);
    context.subscriptions.push(registerDiagramViewerView(context.extensionUri, context.workspaceState));
    context.subscriptions.push(...registerDiagramInsertCommands(context.extensionPath, source => readSourceBlocks(source, getConfig())));
    context.subscriptions.push(registerOutlineView(context.workspaceState, { otherSide: otherSideOf, readHeadings: source => readSourceHeadings(source, getConfig()) }));
    setOtherSideLookup(otherSideOf);
    setMermaidOutputChannel(channel);
    setRevisionPreviewOutputChannel(channel);
    setLocalServerOutputChannel(channel);
    setConfigGetter(getConfig);
    // "Use Easy Mode" reads the settings when chosen, not when the guidance was shown.
    setJavaCheckHandlers({
        switchToEasy: () => promptSwitchToEasy(getConfig()),
        log: (line) => channel.appendLine(line),
    });
    // Java is only required when spawning a managed server; adoption and
    // external-connect start without it. The check shows nothing itself: the
    // server decides when to show the guidance.
    setJavaAvailabilityChecker(checkJavaAvailability);
    // Persist the spawned server PID so a crashed/force-closed session can be
    // recovered next launch (VS Code may skip deactivate on hard exit).
    setLocalServerPidStore(context.globalState);
    // Kill any leftover picoweb from a dead session before starting a new one.
    void cleanupStaleLocalServer();
    registerCompletionProviders(context);
    registerColorProviders(context);

    // Status bar: show current rendering mode and server state
    const statusBarItem = createStatusBarItem();
    context.subscriptions.push(statusBarItem);
    let currentServerState: LocalServerState = 'stopped';
    setOnServerStateChange((state) => {
        currentServerState = state;
        updateStatusBar(statusBarItem, lastKnownConfig ?? getConfig(), state);
    });
    /**
     * Report the opening of a PlantUML-capable preview (Markdown, a revision, a
     * PlantUML file) before it renders: an event for the local server, which
     * checks Java while it is not running, and a Java check for 'local'. Nothing
     * waits on the checks, so the open is never delayed.
     *
     * @param config - Current extension settings.
     */
    const handleOpenEvent = (config: Config): void => {
        handleServerEvent(config, { checkJava: true });
        if (config.renderMode === 'local') {
            checkLocalJava(config).catch(() => { /* checkLocalJava shows its own guidance */ });
        }
    };
    const selectModeCmd = vscode.commands.registerCommand(SELECT_MODE_COMMAND, () => showModeQuickPick());
    context.subscriptions.push(selectModeCmd);
    // Before the Reading Views register: one restored at startup builds its page with the level.
    initPreviewZoom(context, vscode.workspace.getConfiguration(CONFIG_SECTION).get<number>('previewZoom', DEFAULT_PREVIEW_ZOOM));
    applyNavButtonsSetting(vscode.workspace.getConfiguration(CONFIG_SECTION).get<boolean>('showNavigationButtons', true));
    initPreviewTextWidth(context, resolvePreviewTextWidth(vscode.workspace.getConfiguration(CONFIG_SECTION).get<string>('previewTextWidth', DEFAULT_PREVIEW_TEXT_WIDTH)));

    registerReadingViews(context, { getConfig, handleOpenEvent, outputChannel: channel });
    context.subscriptions.push(
        vscode.commands.registerCommand('plantuml-markdown-preview.reopenAsSource', () => reopenAsSource()),
        vscode.commands.registerCommand('plantuml-markdown-preview.reopenAsReadingView', () => reopenAsReadingView()),
    );
    detectSwitchInPlace()
        .catch(err => channel.appendLine(`[reading view] could not detect in-place switching: ${err}`));
    canSwitchDiffInPlace()
        .then(canReopen => canReopen ? restoreDiffs(context.workspaceState, READING_VIEW_TYPES.markdown) : undefined)
        .catch(err => channel.appendLine(`[reading view] could not open the diffs again: ${err}`));
    /** Hide or show the built-in preview entries for the setting, once in-place switching is known. */
    const syncDefaultPreview = (): void => {
        syncBuiltinReplacement()
            .catch(err => channel.appendLine(`[default preview] could not update the built-in preview entries: ${err}`));
    };
    registerDefaultPreview(context, syncDefaultPreview);
    syncDefaultPreview();

    // Ensure builtInPreviewConfig has correct values after workspace is fully loaded
    const initialConfig = getConfig();

    // Notify if user-specified plantumlJarPath was invalid and fell back to bundled jar
    const userJarPathAtStartup = vscode.workspace.getConfiguration(CONFIG_SECTION).get<string>('plantumlJarPath', '');
    if (userJarPathAtStartup && !existsSync(userJarPathAtStartup)) {
        void vscode.window.showWarningMessage(
            vscode.l10n.t('PlantUML jar "{0}" does not exist. Using bundled jar instead.', userJarPathAtStartup)
        );
    }

    lastKnownConfig = initialConfig;
    syncBuiltInPreviewConfig(initialConfig);
    updateStatusBar(statusBarItem, initialConfig, currentServerState);

    // Record the default theme for users who never chose one, so a change to the
    // package.json default leaves their preview as it is. Runs once per installation
    // (non-blocking; failures are only logged).
    const themeRecording = recordPreviewThemeIfUnset(context.globalState, line => channel.appendLine(line));

    // Start D2 Wasm worker (non-blocking; first render awaits readiness)
    initD2().catch(err => channel.appendLine(`[d2] init error: ${err}`));

    /**
     * Register an export command.
     *
     * @param id - Command ID.
     * @param exportOptions - Options handed to the export (PDF, fit to width, orientation), or a function
     *   choosing them for the exported file when the command runs.
     * @param autoOpen - Whether to open the exported file in the default app.
     * @param showNotification - Notification shown after the export when not opened automatically.
     * @returns The command registration.
     */
    function registerExportCommand(
        id: string,
        exportOptions: ExportOptions | undefined | ((filePath: string | null) => ExportOptions | undefined),
        autoOpen: boolean,
        showNotification?: (outputPath: string) => Thenable<void>
    ): vscode.Disposable {
        return vscode.commands.registerCommand(id, async (uri?: vscode.Uri) => {
            const options = typeof exportOptions === 'function' ? exportOptions(resolveExportTarget(uri).filePath) : exportOptions;
            const outputPath = await runExport(uri, options);
            if (!outputPath) return;
            if (autoOpen) {
                openInDefaultApp(outputPath);
            } else if (showNotification) {
                await showNotification(outputPath);
            }
        });
    }

    /**
     * Tell the user the HTML was exported, with a button that opens it in the browser.
     *
     * @param outputPath - Absolute path of the exported file.
     */
    async function notifyHtmlExported(outputPath: string): Promise<void> {
        const label = vscode.l10n.t('Open in Browser');
        const action = await vscode.window.showInformationMessage(
            vscode.l10n.t('HTML exported: {0}', path.basename(outputPath)),
            label
        );
        if (action === label) openInDefaultApp(outputPath);
    }

    /**
     * Tell the user the PDF was exported, with a button that opens it.
     *
     * @param outputPath - Absolute path of the exported file.
     */
    async function notifyPdfExported(outputPath: string): Promise<void> {
        const label = vscode.l10n.t('Open');
        const action = await vscode.window.showInformationMessage(
            vscode.l10n.t('PDF exported: {0}', path.basename(outputPath)),
            label
        );
        if (action === label) openInDefaultApp(outputPath);
    }

    const exportCmd = registerExportCommand(
        'plantuml-markdown-preview.exportHtml', undefined, false, notifyHtmlExported
    );
    const exportAndOpenCmd = registerExportCommand(
        'plantuml-markdown-preview.exportHtmlAndOpen', undefined, true
    );
    const exportCurrentCmd = registerExportCommand(
        'plantuml-markdown-preview.exportHtmlCurrentSettings', undefined, false, notifyHtmlExported
    );
    const exportCurrentAndOpenCmd = registerExportCommand(
        'plantuml-markdown-preview.exportHtmlCurrentSettingsAndOpen', undefined, true
    );
    // Current Layout: the width of the text the preview, Reading View or revision preview showing the file has now.
    const currentLayoutOptions = (filePath: string | null) =>
        currentLayoutExportOptions(filePath ? getCurrentTextColumn(filePath) : undefined);
    const exportCurrentLayoutCmd = registerExportCommand(
        'plantuml-markdown-preview.exportHtmlCurrentLayout', currentLayoutOptions, false, notifyHtmlExported
    );
    const exportCurrentLayoutAndOpenCmd = registerExportCommand(
        'plantuml-markdown-preview.exportHtmlCurrentLayoutAndOpen', currentLayoutOptions, true
    );
    const widthValues = [640, 768, 960, 1024, 1200, 1440] as const;
    const exportHtmlWidthCmds = widthValues.flatMap(w => [
        registerExportCommand(`plantuml-markdown-preview.exportHtmlWidth${w}`, { fitToWidth: w }, false, notifyHtmlExported),
        registerExportCommand(`plantuml-markdown-preview.exportHtmlWidth${w}AndOpen`, { fitToWidth: w }, true),
    ]);
    const exportHtmlFitLeftCmd = registerExportCommand(
        'plantuml-markdown-preview.exportHtmlFitToWidthLeft', { fitToWidth: true, fitToWidthAlign: 'left' }, false, notifyHtmlExported
    );
    const exportHtmlFitLeftAndOpenCmd = registerExportCommand(
        'plantuml-markdown-preview.exportHtmlFitToWidthLeftAndOpen', { fitToWidth: true, fitToWidthAlign: 'left' }, true
    );
    const exportHtmlWidthLeftCmds = widthValues.flatMap(w => [
        registerExportCommand(`plantuml-markdown-preview.exportHtmlWidth${w}Left`, { fitToWidth: w, fitToWidthAlign: 'left' }, false, notifyHtmlExported),
        registerExportCommand(`plantuml-markdown-preview.exportHtmlWidth${w}LeftAndOpen`, { fitToWidth: w, fitToWidthAlign: 'left' }, true),
    ]);
    const exportPdfCmd = registerExportCommand(
        'plantuml-markdown-preview.exportPdf', { pdf: true }, false, notifyPdfExported
    );
    const exportPdfAndOpenCmd = registerExportCommand(
        'plantuml-markdown-preview.exportPdfAndOpen', { pdf: true }, true
    );
    const exportPdfLandscapeCmd = registerExportCommand(
        'plantuml-markdown-preview.exportPdfLandscape', { pdf: true, landscape: true }, false, notifyPdfExported
    );
    const exportPdfLandscapeAndOpenCmd = registerExportCommand(
        'plantuml-markdown-preview.exportPdfLandscapeAndOpen', { pdf: true, landscape: true }, true
    );
    /** Open the Settings editor filtered to the HTML and PDF export settings (the last item of the export submenus). */
    const openExportSettingsCmd = vscode.commands.registerCommand('plantuml-markdown-preview.openExportSettings', () =>
        vscode.commands.executeCommand('workbench.action.openSettings',
            ['htmlMaxWidth', 'htmlAlignment', 'htmlTableWrap', 'htmlImages', 'pdfPaperSize', 'pdfScale']
                .map(name => `@id:plantumlMarkdownPreview.${name}`).join(' '))
    );
    /**
     * Build a command that sets the showFrontMatter setting (Show Front Matter and Hide Front Matter of the
     * Markdown preview context menu), in the scope that currently decides it (a workspace value would hide a
     * user value written underneath it).
     */
    function registerFrontMatterCommand(id: string, show: boolean): vscode.Disposable {
        return vscode.commands.registerCommand(id, async () => {
            const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
            const inspect = cfg.inspect<boolean>('showFrontMatter');
            const target = inspect?.workspaceValue !== undefined
                ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
            try {
                await cfg.update('showFrontMatter', show, target);
            } catch (err) {
                void vscode.window.showErrorMessage(vscode.l10n.t('[PlantUML Markdown Preview] {0}', (err as Error).message));
            }
        });
    }
    const showFrontMatterCmd = registerFrontMatterCommand('plantuml-markdown-preview.showFrontMatter', true);
    const hideFrontMatterCmd = registerFrontMatterCommand('plantuml-markdown-preview.hideFrontMatter', false);
    /**
     * Build a command that sets the showNavigationButtons setting (Show Navigation Buttons and Hide Navigation
     * Buttons of the Markdown preview context menu, and their key), in the scope that currently decides it (a
     * workspace value would hide a user value written underneath it).
     */
    function registerNavButtonsCommand(id: string, show: boolean): vscode.Disposable {
        return vscode.commands.registerCommand(id, async () => {
            const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
            const inspect = cfg.inspect<boolean>('showNavigationButtons');
            const target = inspect?.workspaceValue !== undefined
                ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
            try {
                await cfg.update('showNavigationButtons', show, target);
            } catch (err) {
                void vscode.window.showErrorMessage(vscode.l10n.t('[PlantUML Markdown Preview] {0}', (err as Error).message));
            }
        });
    }
    const showNavButtonsCmd = registerNavButtonsCommand('plantuml-markdown-preview.showNavigationButtons', true);
    const hideNavButtonsCmd = registerNavButtonsCommand('plantuml-markdown-preview.hideNavigationButtons', false);
    /**
     * Build a command that sets the tableVerticalAlign setting (Align Table Cells to Top and Align Table Cells
     * to Middle of the Markdown preview context menu), in the scope that currently decides it (a workspace value
     * would hide a user value written underneath it).
     */
    function registerTableVerticalAlignCommand(id: string, align: TableVerticalAlign): vscode.Disposable {
        return vscode.commands.registerCommand(id, async () => {
            const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
            const inspect = cfg.inspect<string>('tableVerticalAlign');
            const target = inspect?.workspaceValue !== undefined
                ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
            try {
                await cfg.update('tableVerticalAlign', align, target);
            } catch (err) {
                void vscode.window.showErrorMessage(vscode.l10n.t('[PlantUML Markdown Preview] {0}', (err as Error).message));
            }
        });
    }
    const alignTableCellsTopCmd = registerTableVerticalAlignCommand('plantuml-markdown-preview.alignTableCellsTop', 'top');
    const alignTableCellsMiddleCmd = registerTableVerticalAlignCommand('plantuml-markdown-preview.alignTableCellsMiddle', 'middle');
    /**
     * Build a command that sets the previewTextWidth setting (Use Full Text Width and Use Fixed Text Width of the
     * Markdown preview context menu), in the scope that currently decides it (a workspace value would hide a user
     * value written underneath it).
     */
    function registerTextWidthCommand(id: string, width: PreviewTextWidth): vscode.Disposable {
        return vscode.commands.registerCommand(id, async () => {
            const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
            const inspect = cfg.inspect<string>('previewTextWidth');
            const target = inspect?.workspaceValue !== undefined
                ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
            try {
                await cfg.update('previewTextWidth', width, target);
            } catch (err) {
                void vscode.window.showErrorMessage(vscode.l10n.t('[PlantUML Markdown Preview] {0}', (err as Error).message));
            }
        });
    }
    const useFullTextWidthCmd = registerTextWidthCommand('plantuml-markdown-preview.useFullTextWidth', 'full');
    const useFixedTextWidthCmd = registerTextWidthCommand('plantuml-markdown-preview.useFixedTextWidth', 'fixed');

    /** Build a command that previews the active Markdown file at a fixed Git revision. */
    function registerRevisionPreviewCommand(id: string, revision: Revision): vscode.Disposable {
        return vscode.commands.registerCommand(id, async (uri?: vscode.Uri) => {
            const filePath = resolveMarkdownPath(uri);
            if (!filePath) {
                showNoFileError(uri, vscode.l10n.t('No Markdown file is selected.'));
                return;
            }
            const config = getConfig();
            // Awaited, not fire-and-forget: the command ends after its own render of the panel,
            // so no panel is looked up or created after a caller that awaits it goes on, and an
            // unexpected rejection reaches VS Code (the usual failures are handled inside).
            await vscode.window.withProgress(
                // Window, not Notification: opening a preview needs an immediate sign that
                // something is happening, and a webview takes a beat to paint — but a popup
                // for an action the user just took is noise. The status bar spinner appears
                // at once and clears itself when the first render lands.
                { location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Opening preview...') },
                async () => {
                    // Before the render, which then waits for a start the event began.
                    handleOpenEvent(config);
                    await openRevisionPreview(filePath, revision, getConfig);
                }
            );
        });
    }

    const revisionHeadCmd = registerRevisionPreviewCommand(
        'plantuml-markdown-preview.openHeadRevisionPreview', HEAD_REVISION
    );
    const revisionStagedCmd = registerRevisionPreviewCommand(
        'plantuml-markdown-preview.openStagedRevisionPreview', STAGED_REVISION
    );

    const previewCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.openPreview',
        async (uri?: vscode.Uri) => {
            const filePath = resolveMarkdownPath(uri);
            if (!filePath) {
                showNoFileError(uri, vscode.l10n.t('No Markdown file is selected.'));
                return;
            }
            const config = getConfig();
            // Fire-and-forget: progress notification dismissed when the async body completes
            void vscode.window.withProgress(
                // Window, not Notification: opening a preview needs an immediate sign that
                // something is happening, and a webview takes a beat to paint — but a popup
                // for an action the user just took is noise. The status bar spinner appears
                // at once and clears itself when the first render lands.
                { location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Opening preview...') },
                async () => {
                    // Before the render, which then waits for a start the event began.
                    handleOpenEvent(config);
                    await previewManager.open(filePath, config, true, true);
                }
            );
        }
    );

    const pumlPreviewCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.openPumlPreview',
        async (uri?: vscode.Uri) => {
            const filePath = resolvePumlPath(uri);
            if (!filePath) {
                showNoFileError(uri, vscode.l10n.t('No PlantUML file is selected.'));
                return;
            }
            const config = getConfig();
            void vscode.window.withProgress(
                // Window, not Notification: opening a preview needs an immediate sign that
                // something is happening, and a webview takes a beat to paint — but a popup
                // for an action the user just took is noise. The status bar spinner appears
                // at once and clears itself when the first render lands.
                { location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Opening preview...') },
                async () => {
                    // Before the render, which then waits for a start the event began.
                    handleOpenEvent(config);
                    await openPumlPreview(filePath, config);
                }
            );
        }
    );

    const mermaidPreviewCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.openMermaidPreview',
        async (uri?: vscode.Uri) => {
            const filePath = resolveMermaidPath(uri);
            if (!filePath) {
                showNoFileError(uri, vscode.l10n.t('No Mermaid file is selected.'));
                return;
            }
            const config = getConfig();
            // Mermaid draws in the webview rather than here, so this is quick — but the
            // webview itself still takes a beat to appear, and that wait should look the
            // same as it does for the other previews.
            // Awaited, not fire-and-forget: opening can reject (the render path has no
            // catch of its own), and awaiting keeps that rejection flowing out of the
            // command handler to VS Code, which is what reported it before.
            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Opening preview...') },
                () => openMermaidPreview(filePath, config),
            );
        }
    );

    const d2PreviewCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.openD2Preview',
        async (uri?: vscode.Uri) => {
            const filePath = resolveD2Path(uri);
            if (!filePath) {
                showNoFileError(uri, vscode.l10n.t('No D2 file is selected.'));
                return;
            }
            const config = getConfig();
            void vscode.window.withProgress(
                // Window, not Notification: opening a preview needs an immediate sign that
                // something is happening, and a webview takes a beat to paint — but a popup
                // for an action the user just took is noise. The status bar spinner appears
                // at once and clears itself when the first render lands.
                { location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Opening preview...') },
                async () => {
                    await openD2Preview(filePath, config);
                }
            );
        }
    );

    const changeThemeCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.changeTheme',
        () => {
            // A Reading View in front takes the command; one showing the notice says why it cannot.
            const reading = getActiveReadingView();
            if (reading) {
                if (reading.rendered) void reading.view.changeTheme();
                else showNoticeError();
                return;
            }
            if (changeActiveRevisionTheme()) return;
            if (getD2PreviewPanel()?.active) {
                void changeD2Theme();
            } else if (getMermaidPreviewPanel()?.active) {
                void changeMermaidTheme();
            } else if (getPumlPreviewPanel()?.active) {
                void changePumlTheme();
            } else {
                void previewManager.changeTheme();
            }
        }
    );

    /**
     * Dispatch a save/copy diagram command to the appropriate webview.
     *
     * @param action - 'save' (file dialog) or 'copy' (clipboard)
     * @param format - 'png' or 'svg'
     * @param clicked - `data-vscode-context` of what was right-clicked; undefined from elsewhere
     */
    function handleDiagramCommand(action: 'save' | 'copy', format: 'png' | 'svg', clicked: unknown): void {
        // First: a right-click in the side bar leaves the panel in front active.
        if ((clicked as { webviewSection?: unknown } | undefined)?.webviewSection === SIDE_BAR_SECTION) {
            sideBarDiagramAction(action, format);
            return;
        }
        const msgType = action === 'copy' ? 'copyDiagram' : 'exportDiagram';
        const revision = getActiveRevisionPreview();
        if (revision) {
            diagramAction(action, format, revision.panel);
            return;
        }
        const reading = getActiveReadingView();
        if (reading) {
            if (!reading.rendered) {
                showNoticeError();
                return;
            }
            if (reading.kind === 'markdown') diagramAction(action, format, reading.panel);
            else void reading.panel.webview.postMessage({ type: msgType, format });
            return;
        }
        const d2Panel = getD2PreviewPanel();
        if (d2Panel?.active) {
            void d2Panel.webview.postMessage({ type: msgType, format });
            return;
        }
        const mermaidPanel = getMermaidPreviewPanel();
        if (mermaidPanel?.active) {
            void mermaidPanel.webview.postMessage({ type: msgType, format });
            return;
        }
        const pumlPanel = getPumlPreviewPanel();
        if (pumlPanel?.active) {
            void pumlPanel.webview.postMessage({ type: msgType, format });
        } else {
            diagramAction(action, format, previewManager.getPanel() ?? undefined);
        }
    }

    const openViewerCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.openDiagramViewer', () => openPendingDiagramViewer());
    const openInSideBarCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.openDiagramInSideBar', () => openPendingDiagramViewer());
    const openInNewTabCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.openDiagramInNewTab', () => openPendingDiagramViewer('tab'));
    const openInNewWindowCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.openDiagramInNewWindow', () => openPendingDiagramViewer('window'));
    const openViewerInNewTabCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.openDiagramViewerInNewTab', () => openSideBarDiagramInNewTab());
    const findCmds = ([
        ['findNextInPreview', 'findNext'], ['findPreviousInPreview', 'findPrevious'],
    ] as const).map(([command, action]) => vscode.commands.registerCommand(
        `plantuml-markdown-preview.${command}`, () => findInPage(action)));
    // The menu offers the one that changes the state of the page.
    const findBarCmds = ['showFindBar', 'hideFindBar'].map(command => vscode.commands.registerCommand(`plantuml-markdown-preview.${command}`, (menu?: unknown) => toggleFindBar(menu !== undefined)));
    const savePngCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.saveDiagramAsPng', (clicked: unknown) => handleDiagramCommand('save', 'png', clicked));
    const saveSvgCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.saveDiagramAsSvg', (clicked: unknown) => handleDiagramCommand('save', 'svg', clicked));
    const copyPngCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.copyDiagramAsPng', (clicked: unknown) => handleDiagramCommand('copy', 'png', clicked));

    /** Run bulk export for a given format. */
    async function runBulkExport(uri: vscode.Uri | undefined, format: 'svg' | 'png'): Promise<void> {
        // A revision preview in front and no file given (its right-click menu, the Command Palette): its diagrams, named after the file it shows.
        const revision = uri?.fsPath ? undefined : getActiveRevisionPreview();
        const filePath = revision ? revision.filePath : resolveMarkdownPath(uri);
        if (!filePath) {
            showNoFileError(uri, vscode.l10n.t('No Markdown file is selected.'));
            return;
        }
        // The diagrams come from the Reading View in front when it shows the file,
        // from the preview otherwise.
        const view = revision ? undefined : markdownViewShowing(getActiveReadingView(), filePath);
        const panel = revision ? revision.panel : view ? view.panel() : previewManager.getPanel();
        if (!panel) {
            vscode.window.showErrorMessage(vscode.l10n.t('No preview is open. Open a preview first.'));
            return;
        }
        // The error page of a revision preview has no script to answer with the diagrams.
        if (revision?.showsError) {
            vscode.window.showErrorMessage(vscode.l10n.t('Export failed: {0}', vscode.l10n.t('No diagrams found in this file.')));
            return;
        }
        try {
            const result = await queueExport(async () => {
                if (!revision && !view) await previewManager.showLatest(filePath, getConfig());
                const renderedText = revision ? revision.content : view ? view.getLastRenderedText() : previewManager.getLastRenderedText();
                if (renderedText !== null) handleExportEvent(renderedText, getConfig());
                return vscode.window.withProgress(
                    { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Exporting diagrams...'), cancellable: false },
                    () => exportAllDiagrams(panel, filePath, format)
                );
            });
            const msg = result.failed > 0
                ? vscode.l10n.t('Exported {0} diagrams ({1} failed): {2}', result.exported, result.failed, result.outputDir)
                : vscode.l10n.t('Exported {0} diagrams: {1}', result.exported, result.outputDir);
            const openLabel = vscode.l10n.t('Open Folder');
            const action = await vscode.window.showInformationMessage(msg, openLabel);
            if (action === openLabel) openInDefaultApp(result.outputDir);
        } catch (err) {
            if ((err as Error).message !== 'Aborted') {
                vscode.window.showErrorMessage(vscode.l10n.t('Export failed: {0}', (err as Error).message));
            }
        }
    }

    const exportAllSvgCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.exportAllDiagramsAsSvg', (uri?: vscode.Uri) => runBulkExport(uri, 'svg'));
    const exportAllPngCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.exportAllDiagramsAsPng', (uri?: vscode.Uri) => runBulkExport(uri, 'png'));

    const editorTracker = vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (!editor) return;
        const filePath = editor.document.uri.fsPath;

        // Track .d2 files
        if (isD2File(filePath) && getCurrentD2FilePath()) {
            if (filePath !== getCurrentD2FilePath()) {
                void openD2Preview(filePath, getConfig());
            }
            return;
        }

        // Track .mermaid files
        if (isMermaidFile(filePath) && getCurrentMermaidFilePath()) {
            if (filePath !== getCurrentMermaidFilePath()) {
                void openMermaidPreview(filePath, getConfig());
            }
            return;
        }

        // Track .puml files
        if (isPumlFile(filePath) && getCurrentPumlFilePath()) {
            if (filePath !== getCurrentPumlFilePath()) {
                void openPumlPreview(filePath, getConfig());
            }
            return;
        }

        // Track Markdown files. A document that is not live content (a notebook cell,
        // a revision) is judged by the live document of its path, or by the extension.
        if (!previewManager.getCurrentFilePath()) return;
        const liveDocument = isLiveSourceUri(editor.document.uri) ? editor.document : findLiveSourceDocument(filePath);
        if (!isMarkdownFile(filePath, liveDocument)) return;
        if (filePath === previewManager.getCurrentFilePath() && !previewManager.getLastRenderFailed()) return;
        void previewManager.open(filePath, getConfig(), true);
    });

    const configWatcher = vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`${CONFIG_SECTION}.useAsDefaultPreview`)) syncDefaultPreview();
        // The previews draw their text the way VS Code's `workbench.fontAliasing` says.
        if (event.affectsConfiguration(CONFIG_SECTION) || event.affectsConfiguration('workbench.fontAliasing')) {
            const config = getConfig();

            // Notify if user-specified plantumlJarPath fell back to bundled jar
            const userJarPath = vscode.workspace.getConfiguration(CONFIG_SECTION).get<string>('plantumlJarPath', '');
            const jarFellBackToBundled = !!userJarPath && !existsSync(userJarPath);
            if (jarFellBackToBundled) {
                void vscode.window.showWarningMessage(
                    vscode.l10n.t('PlantUML jar "{0}" does not exist. Using bundled jar instead.', userJarPath)
                );
            }

            // Notify when javaPath or plantumlJarPath changed
            if (lastKnownConfig && announcesJavaPathChange(lastKnownConfig, config)) {
                void vscode.window.showInformationMessage(
                    vscode.l10n.t('Java path changed to: {0}', config.javaPath)
                );
            }
            if (!jarFellBackToBundled && lastKnownConfig && lastKnownConfig.plantumlJarPath !== config.plantumlJarPath) {
                void vscode.window.showInformationMessage(
                    vscode.l10n.t('PlantUML jar path changed to: {0}', config.plantumlJarPath)
                );
            }

            // Probes of the previous javaPath or folder no longer answer for these
            // settings (their starts are superseded below).
            if (lastKnownConfig && javaCheckKeyChanged(lastKnownConfig, config)) cancelRunningJavaChecks();

            // Manage local-server lifecycle on config change
            handleLocalServerConfigChange(lastKnownConfig, config);
            // A change that restarts or stops the server, or switches the render
            // mode, is an event for it: its next failure is shown again.
            if (lastKnownConfig && changesLocalServer(lastKnownConfig, config)) handleServerEvent(config);
            // 'local' has no server start to check Java, so a change into it checks here.
            if (lastKnownConfig && checksJavaOnSettingsChange(lastKnownConfig, config)) {
                checkLocalJava(config).catch(() => { /* checkLocalJava shows its own guidance */ });
            }
            lastKnownConfig = config;

            if (event.affectsConfiguration(`${CONFIG_SECTION}.previewZoom`)) applyPreviewZoomSetting(config.previewZoom);
            if (event.affectsConfiguration(`${CONFIG_SECTION}.previewTextWidth`)) applyPreviewTextWidthSetting(config.previewTextWidth);
            if (event.affectsConfiguration(`${CONFIG_SECTION}.showNavigationButtons`)) applyNavButtonsSetting(config.showNavigationButtons);
            previewManager.updateConfig(config);
            updatePumlConfig(config);
            updateMermaidConfig(config);
            updateD2Config(config);
            updateRevisionPreviewConfig(config);
            for (const reading of allReadingViews()) {
                if (reading.rendered) reading.view.updateConfig(config);
            }
            syncBuiltInPreviewConfig(config);
            updateStatusBar(statusBarItem, config, currentServerState);
        }
    });

    // Track whether the cursor is on a !include line for context menu visibility.
    const INCLUDE_LINE_CONTEXT = 'plantuml-markdown-preview.cursorOnIncludeLine';
    const includeLineRe = /^\s*!include(?:_once|_many|sub)?\s+/;
    /**
     * Set the context key telling whether the cursor is on a `!include` line.
     *
     * @param editor - The editor whose cursor to check, if any.
     */
    function updateIncludeContext(editor: vscode.TextEditor | undefined): void {
        const onInclude = !!editor && includeLineRe.test(
            editor.document.lineAt(editor.selection.active.line).text
        );
        void vscode.commands.executeCommand('setContext', INCLUDE_LINE_CONTEXT, onInclude);
    }
    updateIncludeContext(vscode.window.activeTextEditor);
    const includeContextTracker = vscode.window.onDidChangeTextEditorSelection(e => {
        updateIncludeContext(e.textEditor);
    });

    const goToIncludeCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.goToIncludeFile',
        () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;
            const line = editor.document.lineAt(editor.selection.active.line).text;
            const config = getConfig();
            const basePath = resolveIncludePath(config) ?? path.dirname(editor.document.uri.fsPath);
            const absPath = extractIncludeFromLine(line, basePath);
            if (!absPath) return;
            if (!existsSync(absPath)) {
                void vscode.window.showErrorMessage(
                    vscode.l10n.t('Include file not found: {0}', absPath)
                );
                return;
            }
            void vscode.window.showTextDocument(vscode.Uri.file(absPath));
        }
    );

    const openIncludeSourceCmd = vscode.commands.registerCommand(
        'plantuml-markdown-preview.openIncludeSource',
        async () => {
            const reading = getActiveReadingView();
            if (reading && !reading.rendered) {
                showNoticeError();
                return;
            }
            /** Nothing usable is right-clicked: say how to pick a diagram. */
            const noDiagram = () => vscode.window.showWarningMessage(vscode.l10n.t('No diagram selected. Right-click a diagram first.'));
            const noInclude = () => vscode.window.showInformationMessage(vscode.l10n.t('This diagram has no !include directives.'));
            // Only a diagram right-clicked in the revision preview or the Markdown Reading View in
            // front, or in the preview when neither is in front.
            const ctx = getPendingDiagramContext();
            const revision = getActiveRevisionPreview();
            const view = reading?.rendered && reading.view.kind === 'markdown' ? reading.view : null;
            const owned = revision ? ctx?.owner === revision.id : !(reading && !view) && (view ?? previewManager).ownsPendingDiagram();
            if (!ctx || !owned) {
                noDiagram();
                return;
            }
            // Only a PlantUML diagram can have !include directives.
            if (ctx.diagramType !== 'plantuml' || ctx.plantumlIndex == null || ctx.plantumlIndex < 0) {
                noInclude();
                return;
            }
            const filePath = revision ? revision.filePath : view ? view.filePath() : previewManager.getCurrentFilePath();
            // The diagram's number counts the diagrams of the text the view rendered, which is
            // there even after the source tab is closed (the content at the revision for a revision preview).
            const text = revision ? revision.content : view ? view.getLastRenderedText() : previewManager.getLastRenderedText();
            const block = text == null ? undefined : readSourceDiagrams(text, getConfig()).plantuml[ctx.plantumlIndex];
            if (!filePath || !block) {
                noDiagram();
                return;
            }
            const config = getConfig();
            const basePath = resolveIncludePath(config) ?? path.dirname(filePath);
            const paths = extractIncludePaths(block, basePath);
            if (paths.length === 0) {
                noInclude();
                return;
            }
            let selected: string;
            if (paths.length === 1) {
                selected = paths[0];
            } else {
                const pick = await vscode.window.showQuickPick(
                    paths.map(p => ({ label: path.basename(p), description: p, path: p })),
                    { placeHolder: vscode.l10n.t('Select include file to open') }
                );
                if (!pick) return;
                selected = pick.path;
            }
            if (!existsSync(selected)) {
                void vscode.window.showErrorMessage(vscode.l10n.t('Include file not found: {0}', selected));
                return;
            }
            void vscode.window.showTextDocument(vscode.Uri.file(selected), { viewColumn: vscode.ViewColumn.One });
        }
    );

    context.subscriptions.push(exportCmd, exportAndOpenCmd, exportCurrentCmd, exportCurrentAndOpenCmd, exportCurrentLayoutCmd, exportCurrentLayoutAndOpenCmd, ...exportHtmlWidthCmds, exportHtmlFitLeftCmd, exportHtmlFitLeftAndOpenCmd, ...exportHtmlWidthLeftCmds, exportPdfCmd, exportPdfAndOpenCmd, exportPdfLandscapeCmd, exportPdfLandscapeAndOpenCmd, openExportSettingsCmd, showFrontMatterCmd, hideFrontMatterCmd, showNavButtonsCmd, hideNavButtonsCmd, alignTableCellsTopCmd, alignTableCellsMiddleCmd, useFullTextWidthCmd, useFixedTextWidthCmd, previewCmd, revisionHeadCmd, revisionStagedCmd, pumlPreviewCmd, mermaidPreviewCmd, d2PreviewCmd, changeThemeCmd, openViewerCmd, openInSideBarCmd, openInNewTabCmd, openInNewWindowCmd, openViewerInNewTabCmd, ...findCmds, ...findBarCmds, savePngCmd, saveSvgCmd, copyPngCmd, exportAllSvgCmd, exportAllPngCmd, goToIncludeCmd, openIncludeSourceCmd, includeContextTracker, editorTracker, configWatcher);

    // Start the local PlantUML server if local-server mode is selected.
    // prepareLocalServer() pre-creates the readyPromise so that any preview
    // opened during startup will wait instead of failing immediately.
    // startLocalServer() itself decides between external-connect, adopting an
    // existing server, and spawning (Java is checked only before a spawn).
    // Start mode 'lazy': do not spawn here — defer the resident JVM until the first
    // render request (ensureLocalServerStarted). 'on' (default) spawns eagerly and 'off'
    // connects to an external server; both start eagerly here as before.
    if (initialConfig.renderMode === 'local-server' && !isLazyDeferralActive(initialConfig)) {
        prepareLocalServer();
        startLocalServer(initialConfig).catch(err =>
            channel.appendLine(`[local-server start error] ${err}`)
        );
    }

    // For 'local' (secure) mode, check Java availability at startup and warm up JVM cache.
    if (initialConfig.renderMode === 'local') {
        checkLocalJava(initialConfig).then(result => {
            if (result.status === 'ok' && initialConfig.plantumlJarPath) {
                // Same folder as renders, so a relative javaPath names the same file.
                warmupChild = execJava(initialConfig.javaPath, ['-jar', initialConfig.plantumlJarPath, '-version'],
                    { timeout: 30000, cwd: resolveIncludePath(initialConfig) }, (_err) => { warmupChild = null; });
            }
        }).catch(() => { /* checkLocalJava shows its own guidance */ });
    }

    return {
        extendMarkdownIt,
        __test: {
            getPreviewPanel: () => previewManager.getPanel(),
            getPreviewFilePath: () => previewManager.getCurrentFilePath(),
            getLastRenderFailed: () => previewManager.getLastRenderFailed(),
            getLastRenderedText: () => previewManager.getLastRenderedText(),
            getLastRenderedHtml: () => previewManager.getLastRenderedHtml(),
            getLastPostedThemeCss: () => previewManager.getLastPostedThemeCss(),
            getLastPostedScroll: () => previewManager.getLastPostedScroll(),
            getSyncMaster: () => previewManager.getSyncMaster(),
            dispatchWebviewMessage: (message) => previewManager.dispatchWebviewMessageForTest(message),
            getRevisionPreviews: () => getOpenRevisionPreviews(),
            getStandalonePreviewView: (kind) => {
                const panel = kind === 'puml' ? getPumlPreviewPanel()
                    : kind === 'mermaid' ? getMermaidPreviewPanel() : getD2PreviewPanel();
                return panel ? { visible: panel.visible, viewColumn: panel.viewColumn } : null;
            },
            getPumlPreviewHtml: () => getPumlPreviewPanel()?.webview.html ?? null,
            getLastPumlRender: () => getLastPumlRender(),
            getMermaidPreviewHtml: () => getMermaidPreviewPanel()?.webview.html ?? null,
            getLastMermaidThemePost: () => getLastMermaidThemePost(),
            getLastMermaidSourcePost: () => getLastMermaidSourcePost(),
            getD2PreviewHtml: () => getD2PreviewPanel()?.webview.html ?? null,
            getLastD2Render: () => getLastD2Render(),
            getShownGuidance: () => getShownGuidance(),
            getOutputLog: () => outputLog.read(),
            getLocalServerState: () => getLocalServerDiagnostics(),
            setServerReadyTimeout: (ms) => setServerReadyTimeoutForTest(ms),
            recordPreviewThemeIfUnset: (state) =>
                recordPreviewThemeIfUnset(state ?? context.globalState, line => channel.appendLine(line)),
            getActivationThemeRecording: () => themeRecording.then(written =>
                ({ written, marker: context.globalState.get(PREVIEW_THEME_RECORDED_KEY) })),
            rewriteLegacyAllowLocalImages: () =>
                rewriteLegacyAllowLocalImages(line => channel.appendLine(line)),
            getActivationAllowLocalImagesRewrite: () =>
                ({ rewritten: allowLocalImagesRewrite, initialAllowLocalImages: initialConfig.allowLocalImages }),
            rewriteLegacyPdfScale: () =>
                rewriteLegacyPdfScale(line => channel.appendLine(line)),
            getActivationPdfScaleRewrite: () =>
                ({ rewritten: pdfScaleRewrite, initialPdfScale: initialConfig.pdfScale }),
            getEditorPreviews: () => allReadingViews().map(reading => ({
                viewType: READING_VIEW_TYPES[reading.kind],
                panel: reading.panel,
                rendered: reading.rendered,
                filePath: reading.rendered ? reading.view.filePath() : null,
                lastRenderedText: reading.rendered ? reading.view.getLastRenderedText() : null,
                lastPostedScroll: reading.rendered && reading.view.kind === 'markdown' ? reading.view.getLastPostedScroll() : null,
                dispatchWebviewMessage: (message: unknown) => {
                    if (reading.rendered && reading.view.kind === 'markdown') reading.view.dispatchWebviewMessage(message);
                },
            })),
            getDiagramViewers: () => getDiagramViewers().map(({ owner, index, svg }) => ({ owner, index, svg })),
            getSideBarDiagram: () => getSideBarDiagram(),
            getOutline: () => getOutline(),
            getCanSwitchInPlace: () => canSwitchInPlace(),
            getReplacingBuiltin: () => isReplacingBuiltin(),
            getPreviewZoomStatus: () => getPreviewZoomStatus(),
            getPreviewTextWidthStatus: () => getPreviewTextWidthStatus(),
            getDiagramLinkReadingViews: () => DIAGRAM_LINK_EXTENSIONS.map(ext => ({ ext, viewType: readingViewTypeForFile(`a${ext}`) ?? null })),
        },
    };
}

/** Keys that affect the local-server process and require a restart when changed. */
const LOCAL_SERVER_KEYS = ['plantumlJarPath', 'javaPath', 'dotPath', 'plantumlLocalServerPort', 'plantumlLocalServerStartMode', 'plantumlLocalServerHost', 'plantumlIncludePath', 'plantumlLocalServerJvmHeapPreset', 'plantumlLocalServerJvmInitialHeapMb', 'plantumlLocalServerJvmMaxHeapMb'] as const;

/**
 * Whether a settings change restarts or stops the local server, or switches the
 * render mode: an event for the server ({@link handleServerEvent}).
 *
 * @param oldConfig - Settings before the change.
 * @param newConfig - Settings after the change.
 * @returns True when the change is an event for the server.
 */
function changesLocalServer(oldConfig: Config, newConfig: Config): boolean {
    return oldConfig.renderMode !== newConfig.renderMode
        || LOCAL_SERVER_KEYS.some(key => oldConfig[key] !== newConfig[key]);
}

/**
 * Start the local server while honoring the start mode.
 * When the mode is 'lazy', do not spawn — defer to the first render request (ensureLocalServerStarted).
 * 'on' spawns eagerly; 'off' connects to an external server (both go through startLocalServer).
 *
 * @param config - Extension settings to apply.
 */
function startOrDeferLocalServer(config: Config): void {
    if (isLazyDeferralActive(config)) return; // start mode 'lazy': defer to the first render request
    prepareLocalServer();
    startLocalServer(config).catch(() => {});
}

/**
 * Stop the running server, then restart or defer depending on the start mode.
 * When switching to 'lazy', or changing settings while in 'lazy', stop the running
 * server to free memory and let the next render request start it lazily. For 'on'/'off',
 * restart immediately as before.
 *
 * @param config - Extension settings to apply.
 */
function restartOrDeferLocalServer(config: Config): void {
    if (isLazyDeferralActive(config)) {
        // Start mode 'lazy': stop the running server to free memory; next render starts it lazily.
        stopLocalServer();
    } else {
        // 'on' or 'off' (external connect): restart immediately as before.
        restartLocalServer(config).catch(() => {});
    }
}

/**
 * Handle local-server lifecycle when configuration changes.
 *
 * - If the user switched TO local-server mode: start the server.
 * - If the user switched AWAY from local-server mode: stop the server.
 * - If the user stayed in local-server mode but changed relevant settings: restart.
 *
 * @param oldConfig - Previous configuration snapshot, or null on first run.
 * @param newConfig - Newly read configuration values.
 */
function handleLocalServerConfigChange(oldConfig: Config | null, newConfig: Config): void {
    const wasLocalServer = oldConfig?.renderMode === 'local-server';
    const isLocalServer = newConfig.renderMode === 'local-server';

    if (!wasLocalServer && isLocalServer) {
        // Switched TO local-server mode — startLocalServer handles the
        // external-connect / adopt / spawn (with Java check) dispatch itself.
        // When lazy is on, do not spawn — defer to the first render request.
        startOrDeferLocalServer(newConfig);
    } else if (wasLocalServer && !isLocalServer) {
        // Switched AWAY from local-server mode
        stopLocalServer();
    } else if (wasLocalServer && isLocalServer && oldConfig) {
        // Stayed in local-server mode — check if relevant settings changed
        const needsRestart = LOCAL_SERVER_KEYS.some(key => oldConfig[key] !== newConfig[key]);
        if (needsRestart) {
            // Lazy on: stop only (next render starts it lazily); off: restart immediately.
            restartOrDeferLocalServer(newConfig);
        }
    }
}

/**
 * Called by VS Code when the extension is deactivated.
 *
 * Disposes the preview panel and all associated event listeners via disposePreview().
 * Clears all caches (SVG render cache, theme cache, markdown-it cache).
 *
 * @returns Settles once the context keys this extension set are cleared.
 */
export function deactivate(): Promise<void> {
    cancelRunningJavaChecks();
    if (warmupChild) {
        warmupChild.kill();
        warmupChild = null;
    }
    stopLocalServer();
    clearCache();
    stopRenders();
    clearServerCache();
    clearMdCache();
    clearBrowserCache();
    disposeRevisionPreviews();
    disposeAllViewers();
    disposePumlPreview();
    disposeMermaidPreview();
    disposeD2Preview();
    // VS Code owns the Reading Views' panels: stop the views, leave the panels.
    for (const reading of allReadingViews()) {
        if (reading.rendered) reading.view.dispose();
        removeReadingView(reading);
    }
    // previewManager.dispose() is called automatically via context.subscriptions
    disposeD2();
    // The window may be going away with the extension host: a key left set does no harm.
    return Promise.all([releaseBuiltinReplacement(), releaseSwitchInPlace(), releaseDiagramViewerContext(), releaseOutlineContext(), releasePageFocusContext()]).then(() => {}, () => {});
}

/**
 * Mutable config object shared with the built-in Markdown preview.
 *
 * Initialised with safe defaults (not via getConfig()) because this module-level
 * constant is evaluated before activate() sets extensionPath.  activate() calls
 * Object.assign to populate the real values once the extension context is ready.
 *
 * The fence rule captured by plantumlPlugin reads from this object,
 * so updating its properties via Object.assign keeps the built-in
 * preview in sync with user setting changes.
 *
 * NOTE: Default values here must match the defaults in getConfig().
 */
const builtInPreviewConfig: Config = {
    mode: 'fast',
    plantumlJarPath: '',
    javaPath: 'java',
    dotPath: 'dot',
    plantumlTheme: 'default',
    plantumlScale: '100%',
    previewTheme: 'github-light',
    renderMode: 'local-server',
    plantumlServerUrl: 'https://www.plantuml.com/plantuml',
    plantumlLocalServerPort: 0,
    plantumlLocalServerStartMode: 'lazy',
    plantumlLocalServerHost: '127.0.0.1',
    plantumlLocalServerJvmHeapPreset: 'medium',
    plantumlLocalServerJvmInitialHeapMb: 16,
    plantumlLocalServerJvmMaxHeapMb: 512,
    mermaidTheme: 'default',
    mermaidLayout: 'default',
    mermaidScale: '80%',
    htmlMaxWidth: '960px',
    htmlAlignment: 'center',
    htmlTableWrap: 'words',
    htmlImages: 'embed',
    tableVerticalAlign: 'middle',
    allowLocalImages: true,
    allowHttpImages: false,
    enableMath: true,
    showFrontMatter: true,
    showNavigationButtons: true,
    pdfScale: 100,
    pdfPaperSize: 'A4',
    previewZoom: DEFAULT_PREVIEW_ZOOM,
    previewTextWidth: DEFAULT_PREVIEW_TEXT_WIDTH,
    fontAliasing: 'default',
    previewFontFamily: BODY_FONT,
    previewFontSize: DEFAULT_PREVIEW_FONT_SIZE,
    previewCodeFontFamily: MONO_FONT,
    plantumlIncludePath: '',
    d2Theme: 'Neutral Default',
    d2Layout: 'dagre',
    d2Scale: '70%',
    debounceNoDiagramChangeMs: 100,
    debounceDiagramChangeMs: 100,
    debugSimulateNoJava: false,
};

/**
 * Sync builtInPreviewConfig with the current extension settings.
 *
 * @param config - Current extension settings to apply.
 */
function syncBuiltInPreviewConfig(config: Config): void {
    Object.assign(builtInPreviewConfig, config);
}

/**
 * Inject PlantUML rendering into VS Code's built-in Markdown preview.
 *
 * Called by VS Code's markdown.markdownItPlugins contribution point.
 * Uses a mutable config reference that is updated when settings change.
 *
 * @param md - The markdown-it instance provided by VS Code.
 * @returns The same instance with the PlantUML fence rule applied.
 */
export function extendMarkdownIt(md: MarkdownIt): MarkdownIt {
    return plantumlPlugin(md, builtInPreviewConfig);
}
