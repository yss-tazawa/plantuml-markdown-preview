/**
 * @module scroll-sync
 * @description Generates the <script> tag that loads the Webview-side scroll sync script.
 *
 * The actual scroll sync logic lives in src/webview/scroll-sync-webview.ts,
 * which is bundled by esbuild into dist/scroll-sync-webview.js.
 * Dynamic parameters are passed via data-* attributes on the <script> element.
 */
import { findBarLabelsJson } from './find-bar-labels.js';
import { escapeHtml } from './utils.js';

/**
 * Generate a `<script>` tag that loads the external scroll sync script with data-* parameters.
 *
 * @param initialLine - Editor top line to restore after re-render (-1 = no restore).
 * @param initialMaxTopLine - Editor max top line for the tail anchor.
 * @param nonce - CSP nonce string to authorize the script.
 * @param renderingText - Localized "Rendering..." text for the loading overlay.
 * @param syncMasterTimeoutMs - Timeout in ms before syncMaster resets to 'none'.
 * @param scrollSyncUri - Webview URI for the bundled scroll-sync-webview.js.
 * @param pageToken - Token identifying this page, posted back with its `webviewReady`.
 * @param [initialAtBottom=false] - If true, snap preview to bottom on initial render.
 * @param [enableDiagramViewer=true] - If true, diagrams are clickable to open in a viewer.
 * @param [initialLoading=false] - If true, the page shows the loading overlay until its Mermaid diagrams are rendered.
 * @param [enableLinkOpen=false] - If true, a click on a link to a file posts `openLink` instead of following the link.
 * @param [linkFragment=''] - Text after `#` of the link that opened the page: the page jumps to that id once shown ('' = none).
 * @returns HTML `<script>` tag string ready for insertion before `</body>`.
 */
export function getScrollSyncScriptTag(
    initialLine: number,
    initialMaxTopLine: number,
    nonce: string,
    renderingText: string,
    syncMasterTimeoutMs: number,
    scrollSyncUri: string,
    pageToken: string,
    initialAtBottom = false,
    enableDiagramViewer = true,
    initialLoading = false,
    enableLinkOpen = false,
    linkFragment = ''
): string {
    return `<script nonce="${nonce}" src="${escapeHtml(scrollSyncUri)}"` +
        ` data-initial-line="${initialLine}"` +
        ` data-initial-max-top-line="${initialMaxTopLine}"` +
        ` data-initial-at-bottom="${initialAtBottom}"` +
        ` data-rendering-text="${escapeHtml(renderingText)}"` +
        ` data-sync-master-timeout-ms="${syncMasterTimeoutMs}"` +
        ` data-page-token="${escapeHtml(pageToken)}"` +
        ` data-enable-diagram-viewer="${enableDiagramViewer}"` +
        ` data-initial-loading="${initialLoading}"` +
        ` data-enable-link-open="${enableLinkOpen}"` +
        ` data-link-fragment="${escapeHtml(linkFragment)}"` +
        ` data-find-labels="${escapeHtml(findBarLabelsJson())}"></script>`;
}
