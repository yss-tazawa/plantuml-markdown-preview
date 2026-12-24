/**
 * Stop where the TOC or an in-page link (`#…`) jumps to a little below the top of the view.
 *
 * The page scrolls itself. `scrollIntoView` would go on to what is around the page: VS Code's own
 * container of the webview is a few px higher than its view, so the whole page would move up in it,
 * out of its place. Plotdown leaves the same gap (src/services/jump-top-gap.ts).
 */

/** Gap (on-screen px) left above the target. Kept below TOC_SCROLL_OFFSET (scroll-sync-webview.ts), the line the TOC takes a heading as the current one at. */
export const JUMP_TOP_GAP = 16;

/**
 * Scroll the page, at once, so that target is JUMP_TOP_GAP below the top of the view.
 * @param target - Where to jump to. The closed <details> around it are opened.
 * @param measureScale - Factor that turns a measured position into on-screen px (see `measureScale` of the scroll sync).
 */
export function jumpWithTopGap(target: Element, measureScale: number): void {
    const view = target.ownerDocument.defaultView;
    if (!view) return;
    for (let closed = target.closest('details:not([open])'); closed; closed = closed.parentElement?.closest('details:not([open])') ?? null) closed.setAttribute('open', '');
    view.scrollTo(view.scrollX, view.scrollY + target.getBoundingClientRect().top * measureScale - JUMP_TOP_GAP);
}
