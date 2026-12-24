/**
 * @module nav-buttons
 * @description The setting that shows the navigation buttons (Go to top, Go to bottom, Reload and
 * Table of Contents), shared by the Markdown preview, every Markdown Reading View and every
 * revision preview.
 *
 * Key behaviors:
 * - A page starts with the setting it was built with
 * - Sends `{ type: 'setNavButtons', shown }` to the tracked webviews when the setting changes
 */
import * as vscode from 'vscode';

/** The current setting. */
let shown = true;
/** Panels of the preview, the Markdown Reading Views and the revision previews. */
const tracked = new Set<vscode.WebviewPanel>();

/**
 * The setting a page built now starts with.
 *
 * @returns True when the buttons are shown.
 */
export function getNavButtonsShown(): boolean {
    return shown;
}

/**
 * Track the panel of the preview, of a Markdown Reading View or of a revision preview until it is
 * closed: it receives setting changes.
 *
 * @param panel - The panel.
 */
export function trackNavButtonsPanel(panel: vscode.WebviewPanel): void {
    if (tracked.has(panel)) return;
    tracked.add(panel);
    const disposal = panel.onDidDispose(() => {
        disposal.dispose();
        tracked.delete(panel);
    });
}

/**
 * Take the setting at activation and after a settings change, and pass a change to every tracked webview.
 *
 * @param next - The setting.
 */
export function applyNavButtonsSetting(next: boolean): void {
    if (next === shown) return;
    shown = next;
    for (const panel of tracked) postNavButtons(panel);
}

/**
 * Send the setting to one webview, e.g. one VS Code recreated from HTML built with an older setting.
 *
 * @param panel - The panel.
 */
export function postNavButtons(panel: vscode.WebviewPanel): void {
    void panel.webview.postMessage({ type: 'setNavButtons', shown });
}
