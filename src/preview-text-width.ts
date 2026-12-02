/**
 * @module preview-text-width
 * @description The text width setting shared by the Markdown preview, every Markdown
 * Reading View and every revision preview, and the text column each of them reports.
 *
 * Key behaviors:
 * - Sends `{ type: 'setTextWidth', mode }` to the tracked webviews when the setting changes
 * - Keeps the column and the width of the text each panel last reported (`textColumnChanged`)
 * - Shows that width in the status bar for the visible panel that was active last
 * - Gives the Current Layout HTML export the column of the panel showing the file
 */
import * as vscode from 'vscode';
import { DEFAULT_PREVIEW_TEXT_WIDTH, type PreviewTextWidth } from './config.js';

/** A tracked panel, the file it draws, and the column and width it last reported. */
interface TrackedPanel {
    panel: vscode.WebviewPanel;
    filePath: () => string | null;
    report: { column: number | 'full'; width: number } | null;
}

/** The current setting. */
let mode: PreviewTextWidth = DEFAULT_PREVIEW_TEXT_WIDTH;
/** Panels of the preview, the Markdown Reading Views and the revision previews, in the order they were last active
 *  (a panel is added at the end when it is tracked, active or not). */
const tracked: TrackedPanel[] = [];
/** Status bar item showing the width of the text; null before {@link initPreviewTextWidth}. */
let statusItem: vscode.StatusBarItem | null = null;

/**
 * Create the status bar item.
 *
 * @param context - Extension context; receives the disposables.
 * @param initial - Setting read at activation.
 */
export function initPreviewTextWidth(context: vscode.ExtensionContext, initial: PreviewTextWidth): void {
    mode = initial;
    // Its own id: items of one extension without ids share one, and hiding one hides the others.
    // Left of the zoom item (100).
    statusItem = vscode.window.createStatusBarItem('previewTextWidth', vscode.StatusBarAlignment.Right, 101);
    statusItem.name = vscode.l10n.t('Text Width');
    context.subscriptions.push(statusItem, { dispose: disposePreviewTextWidth });
    refreshStatus();
}

/** Drop the state (deactivation). */
function disposePreviewTextWidth(): void {
    tracked.length = 0;
    statusItem = null;
}

/**
 * The setting a page built now starts with.
 *
 * @returns The setting.
 */
export function getPreviewTextWidth(): PreviewTextWidth {
    return mode;
}

/**
 * Track the panel of the preview, of a Markdown Reading View or of a revision preview: it receives setting
 * changes, and while it is visible the status bar can show its width.
 *
 * @param panel - The panel.
 * @param filePath - The file it draws now, or null.
 * @returns Disposable that stops tracking it (when the view stops drawing into it).
 */
export function trackTextWidthPanel(panel: vscode.WebviewPanel, filePath: () => string | null): vscode.Disposable {
    const entry: TrackedPanel = { panel, filePath, report: null };
    tracked.push(entry);
    const viewState = panel.onDidChangeViewState(() => {
        if (panel.active) {
            tracked.splice(tracked.indexOf(entry), 1);
            tracked.push(entry);
        }
        refreshStatus();
    });
    const disposed = panel.onDidDispose(() => untrack());
    function untrack(): void {
        viewState.dispose();
        disposed.dispose();
        const at = tracked.indexOf(entry);
        if (at >= 0) tracked.splice(at, 1);
        refreshStatus();
    }
    refreshStatus();
    return { dispose: untrack };
}

/**
 * Take the column and the width of the text a webview reported.
 *
 * @param panel - Panel of the webview that reported them.
 * @param column - The step (px) or `full`.
 * @param width - Width of the text (CSS px before the zoom).
 */
export function handleTextColumnChanged(panel: vscode.WebviewPanel, column: unknown, width: unknown): void {
    if (!(column === 'full' || (typeof column === 'number' && column > 0))) return;
    if (typeof width !== 'number' || !Number.isFinite(width)) return;
    const entry = tracked.find(t => t.panel === panel);
    if (!entry) return;
    entry.report = { column, width };
    refreshStatus();
}

/**
 * Take the setting after a settings change and pass it to every tracked webview.
 *
 * @param next - The setting.
 */
export function applyPreviewTextWidthSetting(next: PreviewTextWidth): void {
    if (next === mode) return;
    mode = next;
    for (const { panel } of tracked) postPreviewTextWidth(panel);
}

/**
 * Send the setting to one webview, e.g. one VS Code recreated from HTML built with an
 * older setting. The webview ignores the setting it already has.
 *
 * @param panel - The panel.
 * @param loaded - True when the page has just loaded, so it shows no width badge.
 */
export function postPreviewTextWidth(panel: vscode.WebviewPanel, loaded = false): void {
    void panel.webview.postMessage(loaded ? { type: 'setTextWidth', mode, loaded: true } : { type: 'setTextWidth', mode });
}

/**
 * The visible panel that was active last, optionally among those drawing a file.
 *
 * @param filePath - The file, or undefined for any.
 * @returns The panel, or undefined when none is visible.
 */
function latestVisible(filePath?: string): TrackedPanel | undefined {
    for (let i = tracked.length - 1; i >= 0; i--) {
        const entry = tracked[i];
        if (!entry.panel.visible) continue;
        if (filePath === undefined || entry.filePath() === filePath) return entry;
    }
    return undefined;
}

/**
 * The column the Current Layout HTML export of a file uses: the one last reported by the
 * visible panel drawing the file that was active last.
 *
 * @param filePath - The exported file.
 * @returns The step or `full`, or undefined when no visible panel draws the file or the
 *   one chosen has not reported yet.
 */
export function getCurrentTextColumn(filePath: string): number | 'full' | undefined {
    return latestVisible(filePath)?.report?.column;
}

/** Show or hide the status bar item and update its text. */
function refreshStatus(): void {
    if (!statusItem) return;
    const report = latestVisible()?.report;
    if (!report) {
        statusItem.hide();
        return;
    }
    statusItem.text = `${report.width} px`;
    statusItem.tooltip = vscode.l10n.t('Text Width');
    statusItem.show();
}

/**
 * The setting and the status bar item's state (observation point for integration tests).
 *
 * @returns The setting, whether the item is shown, and its text.
 */
export function getPreviewTextWidthStatus(): { mode: PreviewTextWidth; shown: boolean; text: string } {
    return { mode, shown: !!statusItem && !!latestVisible()?.report, text: statusItem?.text ?? '' };
}
