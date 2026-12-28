/**
 * @module scroll-sync-webview
 * @description Webview-side scroll sync script (runs in the browser context).
 *
 * Handles bidirectional scroll sync between editor and preview:
 * - Builds a sparse anchor array from data-source-line attributes ({line, pixel} pairs)
 * - Binary search + linear interpolation for line <-> pixel conversion
 * - syncMaster state machine ('none' | 'editor' | 'preview') prevents feedback loops
 * - expectingScrollEvent flag distinguishes programmatic scroll from user scroll
 * - Restores scroll position after re-render via INITIAL_LINE / INITIAL_MAX_TOP_LINE
 * - MutationObserver invalidates anchors when DOM content changes
 * - A body update and a settled image put back the element the TOC or a link jumped to, or else the line
 * - A click on a link to a file posts openLink; jumpToFragment jumps to a link's target as an in-page link does
 * - A page or body rendered for a link jumps to its target once, in the frame after its Mermaid diagrams are drawn
 * - In a diff of two Reading Views: marks the changes (diff-marks.ts), scrolls with the other side and reports the focus
 *
 * Dynamic parameters are passed via data-* attributes on the <script> element.
 */

import { LOADING_OVERLAY_ID, loadingOverlayHtml } from '../loading-overlay.js';
import { stepPreviewZoom, accumulateWheelZoom, snapPreviewZoom, DEFAULT_PREVIEW_ZOOM } from '../preview-zoom-levels.js';
import {
    createTextColumnWatch, textWidthValue, PREVIEW_ZOOM_VAR, TEXT_COLUMN_ATTR, TEXT_COLUMN_SCRIPT_ID, TEXT_COLUMN_VAR,
    type TextColumn, type TextColumnBadge, type TextColumnCause,
} from '../text-column.js';
import type { PreviewTextWidth } from '../config.js';
import { createDocumentFindTarget } from './document-find.js';
import { withoutDiagramFind } from './diagram-find.js';
import { installFind } from './page-find.js';
import { updatePageTone } from './page-tone.js';
import type { FindBar } from './find-bar.js';
import { jumpWithTopGap } from './jump-top-gap.js';
import { linkClickAction } from '../link-open.js';
import { refreshTableScroll } from './table-scroll-hint.js';
import { applyDiffMarks, clearDiffMarks, updateDiffColors, OVERVIEW_WIDTH } from './diff-marks.js';
import { createDiffOverview, type Span } from './diff-overview.js';
import type { SideChanges } from '../diff-lines.js';

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void; getState(): unknown; setState(state: unknown): void };

// Minimal interface for the mermaid global that this script touches.
// Only the methods actually invoked are typed.
interface MermaidLib {
    initialize(options: Record<string, unknown>): void;
    render(id: string, source: string): Promise<{ svg: string; bindFunctions?: (element: Element) => void }>;
}

// Use a typed reference to window for globals the script accesses.
interface ExtendedWindow extends Window {
    __loadingTimeout: ReturnType<typeof setTimeout> | null;
    /** Mermaid theme picked after the page was built; the page's Mermaid init reads it. */
    __mermaidTheme?: string;
    /** Mermaid layout engine set after the page was built ('default' for none); the page's Mermaid init reads it. */
    __mermaidLayout?: string;
    /** Set when the Mermaid library cannot be used: the text shown in place of each diagram. */
    __mermaidLoadError?: string;
    /** Shows __mermaidLoadError in place of each Mermaid diagram not shown yet (defined by the page). */
    __showMermaidLoadError?: () => void;
    __renderMermaid?: () => Promise<void>;
    __renderMermaidDone?: Promise<void>;
    mermaid?: MermaidLib;
}
const win = window as unknown as ExtendedWindow;

interface Anchor {
    line: number;
    pixel: number;
}

/** Place of the find bar: to the left of the navigation buttons (exporter.ts, 124px wide), which stay in the top right corner. Where it would have less than 130px, it takes their place while it is open. */
const FIND_HOST_STYLE = `
#find-host { pointer-events: none; }
#find-host .find-bar { pointer-events: auto; width: min(400px, 100% - 136px); margin: 4px 132px 0 auto; }
body.no-nav-buttons #find-host .find-bar { width: min(400px, 100% - 8px); margin-right: 4px; }
@media (max-width: 265px) {
    #find-host .find-bar { width: calc(100% - 8px); margin: 4px 4px 0; }
    body:has(#find-host .find-bar.open) #nav-toolbar { visibility: hidden; }
}
`;

(function () {
    const script = document.currentScript as HTMLScriptElement;
    const INITIAL_LINE = Number(script.dataset.initialLine);
    const INITIAL_MAX_TOP_LINE = Number(script.dataset.initialMaxTopLine);
    const INITIAL_AT_BOTTOM = script.dataset.initialAtBottom === 'true';
    const RENDERING_TEXT = script.dataset.renderingText!;
    const SYNC_MASTER_TIMEOUT_MS = Number(script.dataset.syncMasterTimeoutMs);
    const ENABLE_DIAGRAM_VIEWER = script.dataset.enableDiagramViewer !== 'false';
    /** A click on a link to a file posts openLink (the default is off, unlike the diagram viewer). */
    const ENABLE_LINK_OPEN = script.dataset.enableLinkOpen === 'true';
    /** Text after `#` of the link that opened the page ('' = none). */
    const LINK_FRAGMENT = script.dataset.linkFragment ?? '';
    /** The page shows the loading overlay until its Mermaid diagrams are rendered. */
    const INITIAL_LOADING = script.dataset.initialLoading === 'true';
    /** Identifies this page to the extension, which ignores loads of pages it replaced. */
    const PAGE_TOKEN = script.dataset.pageToken ?? '';
    /** Offset (px) for TOC active-heading detection: clears the fixed nav-toolbar. */
    const TOC_SCROLL_OFFSET = 60;
    /** Whether this Chromium zooms the legacy way: positions and sizes measured inside a
     *  zoomed element come back divided by the zoom, while scrollY, innerHeight and
     *  body.scrollHeight are on-screen px. See {@link measureScale}. */
    const LEGACY_ZOOM = detectLegacyZoom();

    const vscode = acquireVsCodeApi();

    // --- State ---
    let anchors: Anchor[] | null = null;
    /** Maximum editor top line for the synthetic tail anchor; starts from the page's own,
     *  so a page that needs no initial restore still maps its end to the editor's. */
    let lastMaxTopLine = Number.isFinite(INITIAL_MAX_TOP_LINE) && INITIAL_MAX_TOP_LINE > 0 ? INITIAL_MAX_TOP_LINE : -1;
    let lastSentLine = -1;
    /** Id of the element the TOC or a link jumped to: a body update and a settled image put it back at the
     *  top of the view instead of lastSentLine. null while lastSentLine is what they restore. */
    let jumpTargetId: string | null = null;
    /** On-screen top (px) of the element of jumpTargetId, recorded at the jump, after a programmatic scroll and
     *  at the reader's scroll; null when there is none. */
    let jumpTargetTop: number | null = null;
    let expectingScrollEvent = false;
    /** Block scrollToLine messages until the initial scroll restore completes. */
    let initialRestorePending = INITIAL_AT_BOTTOM || INITIAL_LINE > 0;
    /** Zoom (%) applied to #preview-content; the page is built with it (buildHtml). */
    let currentZoom = readInitialZoom();
    /** Wheel distance (px) not yet turned into zoom steps. */
    let wheelZoomAccumulated = 0;

    // syncMaster state machine: 'none' | 'editor' | 'preview'
    type SyncMasterState = 'none' | 'editor' | 'preview';
    let syncMasterSet: SyncMasterState = 'none';
    /** When syncMasterSet ends (performance.now()). */
    let syncMasterUntil = 0;

    /** The side of a diff this page shows; null outside a diff. */
    let diffSide: 'left' | 'right' | null = null;
    /** Lines of this side the removed lines of the other were at, as [start, end); on the right side. */
    let diffRemoved: [number, number][] = [];
    /** The strip with the places of the changes, on the right side of a diff. */
    const diffOverview = createDiffOverview(function () { setSyncMaster('preview'); });
    /** Ids of the headings sent to the outline in the side bar; null until it is opened. */
    let outlineIds: string[] | null = null;
    /** The heading the outline was told is being read. */
    let outlineActive: string | null = null;
    /** Changes to mark; null until those of the body shown arrive. */
    let diffChanges: SideChanges | null = null;
    /** Anchors of the whole document for the scroll sync of a diff; dropped with `anchors`. */
    let diffAnchors: { base: Anchor[] | null; list: Anchor[] } | null = null;

    // Coalescing state for rapid updateBody messages
    let pendingBodyUpdate: { html: string; hasMermaid: boolean; scrollTo: { line: number; maxTopLine: number; atBottom: boolean } | null; themeCss: string | null; linkFragment: string | null } | null = null;
    let bodyUpdateTimerId: ReturnType<typeof setTimeout> | null = null;

    /**
     * Set syncMaster, which is 'none' again after the timeout.
     * @param who - Origin of the current scroll action ('editor' or 'preview').
     */
    function setSyncMaster(who: 'editor' | 'preview'): void {
        syncMasterSet = who;
        syncMasterUntil = performance.now() + SYNC_MASTER_TIMEOUT_MS;
    }

    /**
     * Origin of the current scroll action. Read from the clock: a timer may run a second late in a
     * webview, and a scroll of the reader would be taken for one that follows until then.
     * @returns 'none' once the timeout has passed.
     */
    function syncMaster(): SyncMasterState {
        return performance.now() < syncMasterUntil ? syncMasterSet : 'none';
    }

    // --- Anchor-based scroll map ---

    /**
     * Build a sparse anchor array from data-source-line elements in the DOM.
     * Each anchor is a {line, pixel} pair mapping a source line number to a pixel offset in the preview.
     * Uses getBoundingClientRect() + scrollY for absolute positioning (single API call per element,
     * simpler and more robust than manual offsetParent chain traversal).
     * Appends a synthetic tail anchor at maxTopLine to guarantee editor-bottom = preview-bottom.
     * @param maxTopLine - Maximum editor top line for the synthetic tail anchor.
     * @returns Sorted, deduplicated anchor array with monotonic pixel values, or null if no anchors exist.
     */
    function buildAnchors(maxTopLine: number): Anchor[] | null {
        const elements = document.querySelectorAll('[data-source-line]');
        if (elements.length === 0) return null;

        const list: Anchor[] = [{ line: 0, pixel: 0 }];
        const scrollY = window.scrollY;
        const scale = measureScale();

        for (let i = 0; i < elements.length; i++) {
            const el = elements[i];
            // PlantUML SVG contains its own data-source-line attributes
            // (component, use-case, state diagrams). Skip them — SVG layout
            // is aesthetic, not source-order, so these anchors create
            // non-monotonic pixel values causing scroll stutter + jumps.
            // Diagrams use start/end markers for smooth linear interpolation.
            if (el.closest('svg')) continue;
            const line = parseInt(el.getAttribute('data-source-line')!, 10);
            if (!isNaN(line) && line > 0) {
                const offsetTop = Math.round(el.getBoundingClientRect().top * scale + scrollY);
                if (offsetTop > 0) {
                    list.push({ line: line, pixel: offsetTop });
                }
            }
        }

        // Synthetic tail anchor: editor bottom = preview bottom
        if (maxTopLine > 0) {
            const maxScrollTop = Math.max(0, document.body.scrollHeight - window.innerHeight);
            list.push({ line: maxTopLine, pixel: maxScrollTop });
        }

        list.sort(function (a, b) { return a.line - b.line; });

        // Deduplicate (same line number: keep the later entry)
        const deduped: Anchor[] = [list[0]];
        for (let i = 1; i < list.length; i++) {
            if (list[i].line === deduped[deduped.length - 1].line) {
                deduped[deduped.length - 1] = list[i];
            } else {
                deduped.push(list[i]);
            }
        }

        // Ensure pixel values are monotonically increasing
        for (let i = 1; i < deduped.length; i++) {
            if (deduped[i].pixel < deduped[i - 1].pixel) {
                deduped[i].pixel = deduped[i - 1].pixel;
            }
        }

        return deduped;
    }

    /**
     * Return the anchor array with caching (rebuild if not built or maxTopLine changed).
     * @param maxTopLine - Maximum editor top line for the synthetic tail anchor.
     * @returns Cached or freshly built anchor array, or null if no anchors exist.
     */
    function ensureAnchors(maxTopLine: number): Anchor[] | null {
        if (!anchors || maxTopLine !== lastMaxTopLine) {
            lastMaxTopLine = maxTopLine;
            anchors = buildAnchors(maxTopLine);
        }
        return anchors;
    }

    /**
     * Binary search the anchor array and linearly interpolate source line -> pixel position.
     * @param anc - Sorted anchor array.
     * @param topLine - Source line number to convert.
     * @returns Interpolated pixel offset in the preview.
     */
    function lineToPixel(anc: Anchor[], topLine: number): number {
        if (anc.length === 0) return 0;
        if (topLine <= anc[0].line) return anc[0].pixel;
        if (topLine >= anc[anc.length - 1].line) return anc[anc.length - 1].pixel;

        let lo = 0, hi = anc.length - 1;
        while (lo < hi - 1) {
            const mid = (lo + hi) >> 1;
            if (anc[mid].line <= topLine) lo = mid;
            else hi = mid;
        }

        const a = anc[lo], b = anc[hi];
        const t = (topLine - a.line) / (b.line - a.line);
        return a.pixel + t * (b.pixel - a.pixel);
    }

    /**
     * Binary search the anchor array and linearly interpolate pixel position -> source line.
     * @param anc - Sorted anchor array.
     * @param scrollTop - Current scroll position in pixels.
     * @returns Interpolated source line number.
     */
    function pixelToLine(anc: Anchor[], scrollTop: number): number {
        if (anc.length === 0) return 0;
        if (scrollTop <= anc[0].pixel) return anc[0].line;
        if (scrollTop >= anc[anc.length - 1].pixel) return anc[anc.length - 1].line;

        let lo = 0, hi = anc.length - 1;
        while (lo < hi - 1) {
            const mid = (lo + hi) >> 1;
            if (anc[mid].pixel <= scrollTop) lo = mid;
            else hi = mid;
        }

        const a = anc[lo], b = anc[hi];
        if (b.pixel === a.pixel) return a.line;
        const t = (scrollTop - a.pixel) / (b.pixel - a.pixel);
        return a.line + t * (b.line - a.line);
    }

    // --- Editor -> Preview sync ---

    /** Duration (ms) for smooth scroll animation. */
    const SMOOTH_SCROLL_DURATION = 100;
    /** Interval (ms) between animation frames. */
    const SMOOTH_SCROLL_INTERVAL = 10;
    /** Active smooth-scroll timer ID, or null if no animation is running. */
    let smoothScrollTimer: ReturnType<typeof setTimeout> | null = null;

    /**
     * Animate scroll from current position to targetY over SMOOTH_SCROLL_DURATION ms.
     * Sets expectingScrollEvent before each step to suppress feedback loops.
     * Falls back to instant jump when distance is tiny (< 2px).
     */
    function smoothScrollTo(targetY: number): void {
        // Cancel any in-flight animation
        if (smoothScrollTimer) { clearTimeout(smoothScrollTimer); smoothScrollTimer = null; }

        const startY = window.scrollY;
        const distance = targetY - startY;

        // Tiny distance — jump instantly to avoid unnecessary animation
        if (Math.abs(distance) < 2) {
            expectingScrollEvent = true;
            window.scrollTo({ top: targetY, behavior: 'instant' });
            requestAnimationFrame(function () { expectingScrollEvent = false; });
            return;
        }

        let remaining = SMOOTH_SCROLL_DURATION;
        function step(): void {
            if (remaining <= 0) {
                // Final frame: snap to exact target
                expectingScrollEvent = true;
                window.scrollTo({ top: targetY, behavior: 'instant' });
                smoothScrollTimer = null;
                requestAnimationFrame(function () { expectingScrollEvent = false; });
                return;
            }
            const perTick = (distance * SMOOTH_SCROLL_INTERVAL) / SMOOTH_SCROLL_DURATION;
            expectingScrollEvent = true;
            window.scrollBy(0, perTick);
            remaining -= SMOOTH_SCROLL_INTERVAL;
            smoothScrollTimer = setTimeout(step, SMOOTH_SCROLL_INTERVAL);
        }
        step();
    }

    /**
     * Scroll the preview to the position corresponding to the given source line.
     * Uses smooth JS animation with expectingScrollEvent flag on each frame.
     * @param topLine - Editor top line to scroll to.
     * @param maxTopLine - Maximum editor top line for anchor computation.
     * @param [atBottom] - When true, snap to the bottom of the preview.
     */
    function scrollToSourceLine(topLine: number, maxTopLine: number, atBottom?: boolean, instant?: boolean): void {
        // Every call here is a programmatic scroll (editor-driven sync, restore
        // after re-render/tab-switch, image-settle re-sync) — never a user action.
        // Mark the editor as master so the scroll events it produces aren't echoed
        // back as revealLine (which would move the source editor). User scrolls go
        // straight through the 'scroll' listener (not here), so they still sync.
        setSyncMaster('editor');
        // Track the current logical position so DOM-change recovery restores
        // the correct scroll position (applyPendingBodyUpdate needs lastSentLine >= 0
        // to re-sync; onImageSettled needs it to avoid falling back to INITIAL_LINE).
        lastSentLine = topLine;
        lastMaxTopLine = maxTopLine;
        jumpTargetId = null;

        // Both paths below jump straight to their target, so any animation still in
        // flight has to be cancelled first — otherwise its remaining steps keep running
        // and drag the viewport away from where we just put it. (smoothScrollTo cancels
        // it itself, so the animated path needs nothing here.)
        if (instant || atBottom) {
            if (smoothScrollTimer) { clearTimeout(smoothScrollTimer); smoothScrollTimer = null; }
        }

        if (atBottom) {
            const ms = Math.max(0, document.body.scrollHeight - window.innerHeight);
            expectingScrollEvent = true;
            window.scrollTo({ top: ms, behavior: 'instant' });
            requestAnimationFrame(function () { expectingScrollEvent = false; });
            return;
        }
        const anc = ensureAnchors(maxTopLine);
        if (!anc) return;

        const centerPixel = lineToPixel(anc, topLine);
        const targetY = Math.max(0, Math.round(centerPixel - window.innerHeight / 2));
        if (instant) {
            // Restores must land, not travel. Animating from wherever the viewport
            // happens to be is what the reader perceives as the preview scrolling by
            // itself after a render — there is no journey to show, only a position to
            // adopt. Live editor-driven sync keeps the animation, where it reads as
            // following along.
            expectingScrollEvent = true;
            window.scrollTo({ top: targetY, behavior: 'instant' });
            requestAnimationFrame(function () { expectingScrollEvent = false; });
            return;
        }
        smoothScrollTo(targetY);
    }

    // --- Preview -> Editor sync ---

    /**
     * Calculate the source line from the preview scroll position and notify the editor.
     * Skips notification if the line hasn't changed since last send.
     */
    function previewSyncSource(): void {
        jumpTargetId = null;
        const anc = ensureAnchors(lastMaxTopLine);
        if (!anc) return;

        const line = pixelToLine(anc, window.scrollY + window.innerHeight / 2);
        if (line === lastSentLine) return;
        lastSentLine = line;
        vscode.postMessage({ type: 'revealLine', line: line });
    }

    // --- Scroll sync between the two sides of a diff ---

    /**
     * Anchors from the top of the document to its end, not to the scroll position of the
     * editor's end: the two sides are matched by what is on screen.
     * @returns The anchors, or null when the page has no source lines.
     */
    function ensureDiffAnchors(): Anchor[] | null {
        if (!diffChanges) return null;
        const base = ensureAnchors(lastMaxTopLine);
        if (diffAnchors && diffAnchors.base === base) return diffAnchors.list;
        const list = buildAnchors(-1);
        if (!list) return null;
        const end = { line: diffChanges.lines.length, pixel: Math.max(document.body.scrollHeight, list[list.length - 1].pixel) };
        diffAnchors = { base: base, list: [...list.filter(a => a.line < end.line), end] };
        return diffAnchors.list;
    }

    /**
     * Point of the view the two sides are matched at, for a scroll position: the middle, moving to
     * the top edge at the top of the page and to the bottom edge at its end, so that both sides
     * reach their ends together.
     * @param scrollTop - Scroll position (px).
     * @param maxTop - Largest scroll position (px).
     * @returns The point in the document (px).
     */
    function diffPointAt(scrollTop: number, maxTop: number): number {
        const height = window.innerHeight;
        if (maxTop <= height) return scrollTop * (1 + height / Math.max(1, maxTop));
        return scrollTop + Math.max(Math.min(scrollTop, height / 2), height - (maxTop - scrollTop));
    }

    /**
     * Scroll position that shows a point where {@link diffPointAt} takes it.
     * @param point - Point in the document (px).
     * @param maxTop - Largest scroll position (px).
     * @returns The scroll position (px).
     */
    function diffScrollTopFor(point: number, maxTop: number): number {
        const height = window.innerHeight;
        if (maxTop <= height) return point / (1 + height / Math.max(1, maxTop));
        if (point <= height) return point / 2;
        return Math.min(point - height / 2, (point - height + maxTop) / 2);
    }

    /** Tell the other side of the diff which line it has to show. */
    function postDiffScroll(): void {
        const list = ensureDiffAnchors();
        if (!list) return;
        const maxTop = Math.max(0, document.body.scrollHeight - window.innerHeight);
        vscode.postMessage({ type: 'diffScroll', line: pixelToLine(list, diffPointAt(window.scrollY, maxTop)) });
    }

    /**
     * Follow a scroll of the other side of the diff.
     * @param line - The line of this side that corresponds to the one shown there.
     */
    function followDiffScroll(line: number): void {
        const list = ensureDiffAnchors();
        if (!list) return;
        const maxTop = Math.max(0, document.body.scrollHeight - window.innerHeight);
        const top = Math.round(diffScrollTopFor(lineToPixel(list, line), maxTop));
        setSyncMaster('editor');
        if (smoothScrollTimer) { clearTimeout(smoothScrollTimer); smoothScrollTimer = null; }
        jumpTargetId = null;
        if (Math.abs(top - window.scrollY) >= 1) {
            expectingScrollEvent = true;
            window.scrollTo({ top: top, behavior: 'instant' });
            requestAnimationFrame(function () { expectingScrollEvent = false; });
        }
        // A body update and a settled image put this line back in the middle of the view.
        const anc = ensureAnchors(lastMaxTopLine);
        if (anc) lastSentLine = pixelToLine(anc, window.scrollY + window.innerHeight / 2);
    }

    /**
     * Bring the first change into view when the diff opens. A page that starts at the position of
     * the source it was switched from, or that the reader has scrolled, stays where it is.
     * @param line - Line of the first change.
     */
    function revealFirstChange(line: number): void {
        vscode.postMessage({ type: 'diffRevealed' });
        if (INITIAL_LINE > 0 || INITIAL_AT_BOTTOM || window.scrollY > 0) return;
        const list = ensureDiffAnchors();
        if (list && lineToPixel(list, line + 1) > window.innerHeight) followDiffScroll(line);
    }

    /** Mark the changes in the page, or remove the marks when it is not in a diff. */
    function showDiffMarks(): void {
        const container = document.getElementById('preview-content');
        if (!container) return;
        if (diffSide && diffChanges) applyDiffMarks(container, diffSide, diffChanges);
        else clearDiffMarks(container);
        showDiffOverview();
    }

    /** Show the scrollbar of a page that kept it out of sight until it knew whether it is in a diff (exporter.ts). */
    function showScrollbar(): void {
        document.body.classList.remove('may-be-in-diff');
    }
    // In case the other side of a diff never comes.
    setTimeout(showScrollbar, 3000);

    /** Show where the changes are, or remove the strip on a page that is not the right side of a diff. */
    function showDiffOverview(): void {
        const list = diffSide === 'right' ? ensureDiffAnchors() : null;
        if (!list || !diffChanges) { diffOverview.remove(); return; }
        const span = function (start: number, end: number): Span { return [lineToPixel(list, start), lineToPixel(list, end)]; };
        diffOverview.show(diffRemoved.map(([start, end]) => span(start, end)), diffChanges.changed.map(({ line }) => span(line, line + 1)));
    }
    if (typeof ResizeObserver !== 'undefined') {
        // A picture, a diagram or the zoom moves the changes; so does the width of the page.
        let overviewFrame = 0;
        new ResizeObserver(function () {
            if (diffSide !== 'right' || overviewFrame) return;
            overviewFrame = requestAnimationFrame(function () { overviewFrame = 0; anchors = null; showDiffOverview(); });
        }).observe(document.body);
    }
    window.addEventListener('scroll', function () { diffOverview.update(); }, { passive: true });
    window.addEventListener('resize', function () { if (diffSide === 'right') showDiffOverview(); });

    // VS Code does not select the editor group when a side of a diff is clicked: ask the extension to.
    window.addEventListener('focus', function () {
        if (diffSide) vscode.postMessage({ type: 'diffFocused' });
    });

    // --- Preview zoom ---

    /**
     * Measure how this Chromium reports sizes inside a zoomed element: a 10px-high child
     * of an element at zoom 2 measures 20 the current way and 10 the legacy way.
     * @returns True for the legacy way.
     */
    function detectLegacyZoom(): boolean {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;top:0;left:0;visibility:hidden;pointer-events:none;zoom:2';
        const child = document.createElement('div');
        child.style.height = '10px';
        probe.appendChild(child);
        document.body.appendChild(probe);
        const height = child.getBoundingClientRect().height;
        probe.remove();
        return height < 15;
    }

    /**
     * Factor that turns a position or size measured inside #preview-content into
     * on-screen px, comparable with scrollY, innerHeight and body.scrollHeight.
     * @returns The zoom as a factor in the legacy way, 1 otherwise.
     */
    function measureScale(): number {
        return LEGACY_ZOOM ? currentZoom / 100 : 1;
    }

    /**
     * Read the zoom the page was built with from #preview-content.
     * @returns Zoom in percent.
     */
    function readInitialZoom(): number {
        const container = document.getElementById('preview-content');
        if (!container || !container.style.zoom) return DEFAULT_PREVIEW_ZOOM;
        return snapPreviewZoom(Math.round(parseFloat(container.style.zoom) * 100));
    }

    /**
     * Zoom #preview-content. A view at the top stays at the top, a view at the bottom
     * stays at the bottom, and otherwise the source line at the middle of the view stays there.
     * @param zoom - New zoom in percent.
     * @returns True when the zoom changed.
     */
    function applyZoom(zoom: number): boolean {
        const next = snapPreviewZoom(zoom);
        if (next === currentZoom) return false;
        const container = document.getElementById('preview-content');
        if (!container) return false;
        // At the top, keeping the middle line would push the first heading out of view
        // (and send a page shorter than the view to its end): the top stays the top.
        const atTop = window.scrollY === 0;
        // A page that fits in the view is at its top, not at its bottom.
        const atBottom = !atTop && window.scrollY + window.innerHeight >= document.body.scrollHeight - 2;
        const anc = atTop ? null : ensureAnchors(lastMaxTopLine);
        const line = anc ? pixelToLine(anc, window.scrollY + window.innerHeight / 2) : -1;
        container.style.zoom = next === 100 ? '' : String(next / 100);
        currentZoom = next;
        // The side padding follows the zoom, and the text column is chosen again for it; the
        // line kept in place below is the one for both changes.
        if (next === 100) document.documentElement.style.removeProperty(PREVIEW_ZOOM_VAR);
        else document.documentElement.style.setProperty(PREVIEW_ZOOM_VAR, String(next / 100));
        if (textColumnWatch && textWidthMode) {
            textColumnWatch.measure(textWidthMode, window.innerWidth, next, 'zoom');
            writeTextColumn(textColumnWatch.current());
            reportTextColumn();
        }
        // A style change is not a childList mutation: the observer keeps the old anchors.
        anchors = null;
        // The initial restore runs after this and measures the zoomed layout itself.
        if (atTop || initialRestorePending) return true;
        // No anchors: the page has no source lines to keep in place.
        if (line >= 0) scrollToSourceLine(line, lastMaxTopLine, atBottom, true);
        return true;
    }

    // --- Text column ---

    /** The `<head>` script that set the first column (buildHtml); null on a page without a text column. */
    const textColumnScript = document.getElementById(TEXT_COLUMN_SCRIPT_ID);
    /** The `previewTextWidth` setting, or null on a page without a text column. */
    let textWidthMode: PreviewTextWidth | null = !textColumnScript ? null
        : textColumnScript.dataset.mode === 'full' ? 'full' : 'fixed';
    /** Text the width badge shows for full width. */
    const FULL_WIDTH_LABEL = textColumnScript?.dataset.fullLabel ?? '';
    /** The column and width last posted with textColumnChanged. */
    let reportedTextColumn = '';
    /** The width badge on show, or null. */
    let textColumnBadgeEl: HTMLElement | null = null;

    /**
     * Read the column the `<head>` script set on `<html>`.
     * @returns The step, or `full` when none is set.
     */
    function readInitialTextColumn(): TextColumn {
        const step = Number(document.documentElement.getAttribute(TEXT_COLUMN_ATTR));
        return step > 0 ? step : 'full';
    }

    /**
     * Set the column on `<html>` for the current zoom: the step and its on-screen width,
     * or neither for full width.
     * @param column - The column.
     * @returns True when the attribute or the width changed.
     */
    function writeTextColumn(column: TextColumn): boolean {
        const root = document.documentElement;
        const before = root.getAttribute(TEXT_COLUMN_ATTR) + '|' + root.style.getPropertyValue(TEXT_COLUMN_VAR);
        if (typeof column === 'number') {
            root.setAttribute(TEXT_COLUMN_ATTR, String(column));
            root.style.setProperty(TEXT_COLUMN_VAR, column * currentZoom / 100 + 'px');
        } else {
            root.removeAttribute(TEXT_COLUMN_ATTR);
            root.style.removeProperty(TEXT_COLUMN_VAR);
        }
        return root.getAttribute(TEXT_COLUMN_ATTR) + '|' + root.style.getPropertyValue(TEXT_COLUMN_VAR) !== before;
    }

    /**
     * Set the column and keep the source line at the top of the view there. At the top, and
     * before the initial restore (which measures the new layout itself), the view stays.
     * The editor is not scrolled.
     * @param column - The column.
     */
    function setTextColumnKeepingTop(column: TextColumn): void {
        const anc = window.scrollY === 0 || initialRestorePending ? null : ensureAnchors(lastMaxTopLine);
        const line = anc ? pixelToLine(anc, window.scrollY) : -1;
        if (!writeTextColumn(column)) return;
        // A style change is not a childList mutation: the observer keeps the old anchors.
        anchors = null;
        if (line < 0) return;
        const next = ensureAnchors(lastMaxTopLine);
        if (!next) return;
        setSyncMaster('editor');
        if (smoothScrollTimer) { clearTimeout(smoothScrollTimer); smoothScrollTimer = null; }
        expectingScrollEvent = true;
        window.scrollTo({ top: Math.round(lineToPixel(next, line)), behavior: 'instant' });
        requestAnimationFrame(function () { expectingScrollEvent = false; });
        // A body update and a settled image put this line back in the middle of the view.
        lastSentLine = pixelToLine(next, window.scrollY + window.innerHeight / 2);
        jumpTargetId = null;
    }

    /**
     * Show the width badge in the middle of the view, outside #preview-content (no zoom),
     * or remove it.
     * @param badge - The badge, or null to remove it.
     */
    function showTextColumnBadge(badge: TextColumnBadge | null): void {
        if (!badge) {
            if (textColumnBadgeEl) { textColumnBadgeEl.remove(); textColumnBadgeEl = null; }
            return;
        }
        if (!textColumnBadgeEl) {
            textColumnBadgeEl = document.createElement('div');
            textColumnBadgeEl.className = 'pmp-text-column-badge';
            textColumnBadgeEl.setAttribute('aria-hidden', 'true');
            document.body.appendChild(textColumnBadgeEl);
        }
        textColumnBadgeEl.classList.toggle('pmp-text-column-badge-leaving', !badge.visible);
        const value = document.createElement('div');
        value.className = 'pmp-text-column-badge-value';
        if (typeof badge.column === 'number') {
            const unit = document.createElement('span');
            unit.className = 'pmp-text-column-badge-unit';
            unit.textContent = ' px';
            value.append(String(badge.column), unit);
        } else {
            value.textContent = FULL_WIDTH_LABEL;
        }
        const dimension = document.createElement('div');
        dimension.className = 'pmp-text-column-badge-dimension';
        for (const part of ['tick', 'arrow-left', 'line', 'arrow-right', 'tick']) {
            const span = document.createElement('span');
            span.className = 'pmp-text-column-badge-' + part;
            dimension.appendChild(span);
        }
        textColumnBadgeEl.replaceChildren(value, dimension);
    }

    /** Post the column and the width of the text (textWidthValue) when either changed. */
    function reportTextColumn(): void {
        if (!textColumnWatch || !(window.innerWidth > 0)) return;
        const current = textColumnWatch.current();
        const column = typeof current === 'number' ? current : 'full';
        const width = textWidthValue(current, document.documentElement.clientWidth - (diffSide ? OVERVIEW_WIDTH : 0), currentZoom);
        const key = column + '|' + width;
        if (key === reportedTextColumn) return;
        reportedTextColumn = key;
        vscode.postMessage({ type: 'textColumnChanged', column: column, width: width });
    }

    /**
     * Choose the column again and report it.
     * @param cause - Why it is chosen again.
     */
    function measureTextColumn(cause: TextColumnCause): void {
        if (!textColumnWatch || !textWidthMode) return;
        textColumnWatch.measure(textWidthMode, window.innerWidth, currentZoom, cause);
        reportTextColumn();
    }

    /** Follows the column of a page with one; applyZoom sets the column itself. */
    const textColumnWatch = textWidthMode === null ? null : createTextColumnWatch({
        apply: function (column, cause) { if (cause !== 'zoom') setTextColumnKeepingTop(column); },
        badge: showTextColumnBadge,
    }, readInitialTextColumn());

    /** Settles once the Mermaid diagrams of the latest page, body update or patch are drawn. */
    let diagramsDrawn: Promise<unknown> = Promise.resolve();

    /**
     * Export all diagrams from the preview as SVG or PNG.
     *
     * Iterates over all .plantuml-diagram, .mermaid-diagram, and .d2-diagram
     * elements, extracts SVG (for svg format) or converts to PNG via canvas
     * (same logic as single diagram export). Sends the collected data back
     * to the extension host.
     */
    function exportAllDiagramsFromWebview(format: 'svg' | 'png'): void {
        var containers = document.querySelectorAll('.plantuml-diagram, .mermaid-diagram, .d2-diagram');
        var total = containers.length;
        if (total === 0) {
            vscode.postMessage({ type: 'exportAllDiagramsResult', diagrams: [] });
            return;
        }

        var results: { data: string; index: number }[] = [];
        var completed = 0;

        function checkDone(): void {
            if (completed === total) {
                results.sort(function (a, b) { return a.index - b.index; });
                vscode.postMessage({ type: 'exportAllDiagramsResult', diagrams: results });
            }
        }

        containers.forEach(function (container, idx) {
            var svgEl = container.querySelector('svg');
            if (!svgEl) {
                results.push({ data: '', index: idx });
                completed++;
                checkDone();
                return;
            }

            if (format === 'svg') {
                // Sanitization (entities, comments) is done in export-handler.ts
                results.push({ data: new XMLSerializer().serializeToString(withoutDiagramFind(svgEl)), index: idx });
                completed++;
                checkDone();
                return;
            }

            // PNG: same canvas conversion as handleSvgAsPng, but use rendered size for scale
            var svgData = new XMLSerializer().serializeToString(withoutDiagramFind(svgEl))
                .replace(/&nbsp;/g, '&#160;')
                .replace(/<!--[\s\S]*?-->/g, '');
            // The on-screen size includes the preview zoom: take it out so the image is
            // the same at every zoom.
            var rect = svgEl.getBoundingClientRect();
            var toUnzoomed = measureScale() / (currentZoom / 100);
            var w = rect.width * toUnzoomed || 100;
            var h = rect.height * toUnzoomed || 100;
            var scale = 1.5;
            var canvas = document.createElement('canvas');
            canvas.width = w * scale;
            canvas.height = h * scale;
            var ctx = canvas.getContext('2d');
            if (!ctx) {
                results.push({ data: '', index: idx });
                completed++;
                checkDone();
                return;
            }
            var img = new Image();
            var capturedIdx = idx;
            img.onload = function () {
                ctx!.drawImage(img, 0, 0, canvas.width, canvas.height);
                try {
                    results.push({ data: canvas.toDataURL('image/png'), index: capturedIdx });
                } catch (_e) {
                    results.push({ data: '', index: capturedIdx });
                }
                completed++;
                checkDone();
            };
            img.onerror = function () {
                results.push({ data: '', index: capturedIdx });
                completed++;
                checkDone();
            };
            img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgData);
        });
    }

    /**
     * Convert SVG HTML to PNG and either save (send data URL to extension host)
     * or copy (write PNG blob to clipboard).
     *
     * NOTE: This canvas conversion logic is duplicated in pan-zoom-script.ts
     * (handleDiagramAction). The two run in separate webview contexts and
     * cannot share code directly.
     *
     * @param action - 'save' sends data URL to extension host; 'copy' writes to clipboard
     * @param svgHtml - innerHTML string containing an SVG element to convert
     */
    function handleSvgAsPng(action: 'save' | 'copy', svgHtml: string): void {
        var tmp = document.createElement('div');
        tmp.innerHTML = svgHtml;
        var svgEl = tmp.querySelector('svg');
        if (!svgEl) {
            if (action === 'copy') {
                vscode.postMessage({ type: 'copyDiagramFromPreview', success: false, format: 'png' });
            } else {
                vscode.postMessage({ type: 'exportDiagramFromPreview', data: '' });
            }
            return;
        }
        var svgData = new XMLSerializer().serializeToString(svgEl)
            .replace(/&nbsp;/g, '&#160;')
            .replace(/<!--[\s\S]*?-->/g, '');
        var vb = svgEl.getAttribute('viewBox');
        var w = 100, h = 100;
        if (vb) {
            var parts = vb.split(/[\s,]+/);
            if (parts.length === 4) { w = parseFloat(parts[2]); h = parseFloat(parts[3]); }
        }
        if (!w || !h) {
            w = parseFloat(svgEl.getAttribute('width') || '') || 100;
            h = parseFloat(svgEl.getAttribute('height') || '') || 100;
        }
        var dpr = 2;
        var canvas = document.createElement('canvas');
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        var ctx = canvas.getContext('2d');
        if (!ctx) {
            if (action === 'copy') {
                vscode.postMessage({ type: 'copyDiagramFromPreview', success: false, format: 'png' });
            } else {
                vscode.postMessage({ type: 'exportDiagramFromPreview', data: '' });
            }
            return;
        }
        var img = new Image();
        img.onload = function () {
            ctx!.drawImage(img, 0, 0, canvas.width, canvas.height);
            if (action === 'copy') {
                canvas.toBlob(function (blob) {
                    if (!blob) {
                        vscode.postMessage({ type: 'copyDiagramFromPreview', success: false, format: 'png' });
                        return;
                    }
                    // Promise.resolve().then also turns a synchronous throw (e.g. no ClipboardItem) into a failure.
                    Promise.resolve().then(function () {
                        return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                    }).then(function () {
                        vscode.postMessage({ type: 'copyDiagramFromPreview', success: true, format: 'png' });
                    }, function () {
                        vscode.postMessage({ type: 'copyDiagramFromPreview', success: false, format: 'png' });
                    });
                }, 'image/png');
            } else {
                try {
                    vscode.postMessage({ type: 'exportDiagramFromPreview', data: canvas.toDataURL('image/png') });
                } catch (e) {
                    vscode.postMessage({ type: 'exportDiagramFromPreview', data: '' });
                }
            }
        };
        img.onerror = function () {
            if (action === 'copy') {
                vscode.postMessage({ type: 'copyDiagramFromPreview', success: false, format: 'png' });
            } else {
                vscode.postMessage({ type: 'exportDiagramFromPreview', data: '' });
            }
        };
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgData);
    }

    /** Show the render progress overlay, dismissed by {@link hideLoadingOverlay} or after 10 seconds. */
    function showLoadingOverlay(): void {
        let overlay = document.getElementById(LOADING_OVERLAY_ID);
        if (!overlay) {
            document.body.insertAdjacentHTML('beforeend', loadingOverlayHtml(RENDERING_TEXT));
            overlay = document.getElementById(LOADING_OVERLAY_ID)!;
        }
        overlay.style.display = 'flex';
        // Safety timeout: auto-dismiss the overlay if nothing hides it
        if (win.__loadingTimeout) clearTimeout(win.__loadingTimeout);
        win.__loadingTimeout = setTimeout(function () {
            const ol = document.getElementById(LOADING_OVERLAY_ID);
            if (ol) ol.style.display = 'none';
            win.__loadingTimeout = null;
        }, 10000);
    }

    /** Hide the render progress overlay. */
    function hideLoadingOverlay(): void {
        if (win.__loadingTimeout) { clearTimeout(win.__loadingTimeout); win.__loadingTimeout = null; }
        const ol = document.getElementById(LOADING_OVERLAY_ID);
        if (ol) ol.style.display = 'none';
    }

    /** Whether the page has yet to run its initial Mermaid render (on DOMContentLoaded). */
    let initialRenderPending = true;
    /** Whether the initial render dismisses the loading overlay when it ends. */
    let hideAfterInitialRender = INITIAL_LOADING;

    /** When Mermaid cannot be used, show why in place of each Mermaid diagram not shown yet. */
    function showMermaidLoadError(): void {
        if (win.__mermaidLoadError && win.__showMermaidLoadError) win.__showMermaidLoadError();
    }

    // The page came with the overlay: the render that assigned it is not over until the
    // page renders its Mermaid diagrams. Arm the safety timeout for it.
    if (INITIAL_LOADING) showLoadingOverlay();

    // --- Event listeners ---

    /**
     * Handle messages from the Extension Host.
     * Dispatches: scrollToLine (editor->preview sync), jumpToFragment (the target of a link to this page),
     * updateTheme (CSS-only swap), showLoading / hideLoading (render progress overlay).
     */
    window.addEventListener('message', function (event: MessageEvent) {
        const message = event.data;
        if (message && message.type === 'scrollToLine') {
            // Always defer to an in-progress initial restore (DOMContentLoaded path)
            // to avoid a double-scroll; that path will apply the correct position.
            if (initialRestorePending) return;
            // force (explicit host restore, e.g. preview regained focus) bypasses
            // only the preview-master guard: becoming visible can fire a layout-shift
            // scroll that flips syncMaster to 'preview', which would drop the restore.
            if (syncMaster() === 'preview' && !message.force) return;
            setSyncMaster('editor');
            scrollToSourceLine(message.line, message.maxTopLine, message.atBottom, !!message.instant);
        } else if (message && message.type === 'notInDiff') {
            showScrollbar();
        } else if (message && message.type === 'setDiff') {
            showScrollbar();
            const wasInDiff = diffSide !== null;
            diffSide = message.side === 'left' || message.side === 'right' ? message.side : null;
            diffChanges = message.changes || null;
            diffRemoved = Array.isArray(message.removed) ? message.removed : [];
            diffAnchors = null;
            // A body still to be shown gets its marks with it (applyPendingBodyUpdate).
            // The marks move text into elements of their own, which empties the matches in it.
            if (!pendingBodyUpdate) { showDiffMarks(); postOutline(); refreshFind(); }
            // The left side starts, and starts again after a render, at its top: bring it to where this side is.
            if (diffSide === 'right') {
                const revealLine = typeof message.revealLine === 'number' ? message.revealLine : null;
                // The timer runs after that of a body still to be shown (applyPendingBodyUpdate).
                setTimeout(function () {
                    requestAnimationFrame(function () {
                        if (revealLine !== null) revealFirstChange(revealLine);
                        if (window.scrollY > 0) postDiffScroll();
                    });
                }, 0);
            }
            if (diffSide && !wasInDiff && document.hasFocus()) vscode.postMessage({ type: 'diffFocused' });
        } else if (message && message.type === 'diffScrollTo' && typeof message.line === 'number') {
            followDiffScroll(message.line);
        } else if (message && message.type === 'jumpToFragment' && typeof message.fragment === 'string') {
            jumpToFragment(message.fragment);
            if (message.focus) window.focus();
        } else if (message && message.type === 'updateTheme' && typeof message.css === 'string') {
            const styleEl = document.getElementById('theme-css');
            if (styleEl) styleEl.textContent = message.css;
            anchors = null;
            requestAnimationFrame(notifyDiagramViewers);
            updatePageTone();
            if (diffSide) updateDiffColors();
            if (diffSide === 'right') showDiffOverview();
        } else if (message && message.type === 'reinitMermaid' && typeof message.theme === 'string') {
            // Re-initialize Mermaid with a new theme and layout engine so the next __renderMermaid() uses them,
            // or leave them for the init that runs once the library has loaded.
            win.__mermaidTheme = message.theme;
            win.__mermaidLayout = message.layout || 'default';
            if (win.mermaid) {
                win.mermaid.initialize({ startOnLoad: false, htmlLabels: true, theme: message.theme, layout: win.__mermaidLayout === 'default' ? undefined : win.__mermaidLayout });
            }
        } else if (message && message.type === 'showLoading') {
            showLoadingOverlay();
        } else if (message && message.type === 'hideLoading') {
            hideLoadingOverlay();
        } else if (message && message.type === 'updateBody' && typeof message.html === 'string') {
            // Dismiss the loading overlay, unless the body has Mermaid diagrams that wait for
            // the library: the initial render dismisses it then.
            if (initialRenderPending && message.hasMermaid) hideAfterInitialRender = true;
            else hideLoadingOverlay();

            // Coalesce rapid updates: store latest and apply on next animation frame.
            // This prevents intermediate states from flickering when the user types
            // quickly in a large file (each debounce-triggered render completes fast
            // with postMessage, unlike the old full-HTML-replace which was throttled
            // by webview reload latency).
            // The text after `#` of a link stays with a later update that has none.
            const linkFragment = typeof message.linkFragment === 'string' ? message.linkFragment
                : pendingBodyUpdate ? pendingBodyUpdate.linkFragment : null;
            // The changes sent so far are those of the body being replaced; the new ones follow it.
            diffChanges = null;
            pendingBodyUpdate = { html: message.html, hasMermaid: !!message.hasMermaid, scrollTo: message.scrollTo || null, themeCss: message.themeCss || null, linkFragment: linkFragment };
            if (!bodyUpdateTimerId) {
                bodyUpdateTimerId = setTimeout(applyPendingBodyUpdate, 0);
            }
        } else if (message && message.type === 'patchDiagrams') {
            // The diagrams are those of a body still to be shown: show it first, or it would bring the old ones back.
            if (bodyUpdateTimerId) { clearTimeout(bodyUpdateTimerId); applyPendingBodyUpdate(); }
            // Fast path: update only changed diagrams without full innerHTML replacement.
            // Track scroll offset changes caused by SVG height changes above the viewport.
            var savedScrollY = window.scrollY;

            /**
             * Replace a diagram element's innerHTML, keeping the marker of its last line, and
             * compensate scroll position if the element is above the current viewport.
             */
            function patchElement(el: Element, newHtml: string): void {
                var rect = el.getBoundingClientRect();
                var endLineMarker = el.querySelector(':scope > span[data-source-line]');
                el.innerHTML = newHtml;
                if (endLineMarker) el.appendChild(endLineMarker);
                // If the element is above the viewport, adjust scroll to compensate
                // (on-screen px: the measured height change times measureScale).
                if (rect.bottom < 0) {
                    var delta = (el.getBoundingClientRect().height - rect.height) * measureScale();
                    if (delta !== 0) savedScrollY += delta;
                }
            }

            // PlantUML: replace SVG directly
            if (Array.isArray(message.plantuml)) {
                var pumlDiagrams = document.querySelectorAll('.plantuml-diagram');
                for (var pi = 0; pi < message.plantuml.length; pi++) {
                    var pp = message.plantuml[pi];
                    if (pp.index >= 0 && pp.index < pumlDiagrams.length) {
                        patchElement(pumlDiagrams[pp.index], pp.svg);
                    }
                }
            }
            // D2: replace SVG directly
            if (Array.isArray(message.d2)) {
                var d2Diagrams = document.querySelectorAll('.d2-diagram');
                for (var di = 0; di < message.d2.length; di++) {
                    var dp = message.d2[di];
                    if (dp.index >= 0 && dp.index < d2Diagrams.length) {
                        patchElement(d2Diagrams[dp.index], dp.svg);
                    }
                }
            }
            // Mermaid: re-render changed blocks client-side
            if (Array.isArray(message.mermaid) && message.mermaid.length > 0 && typeof win.__renderMermaid === 'function' && win.mermaid) {
                var mermaidDiagrams = document.querySelectorAll('.mermaid-diagram');
                var mermaidLib = win.mermaid;
                var mPrefix = 'mp' + Date.now() + '_';
                var mScale = typeof message.mermaidScale === 'number' ? message.mermaidScale : 0;
                // A render of all the diagrams reads the source of each from the page when its turn comes.
                const drawnBefore = diagramsDrawn.catch(function () { /* its diagrams show why */ });
                diagramsDrawn = (async function () {
                    await drawnBefore;
                    for (var mi = 0; mi < message.mermaid.length; mi++) {
                        var mp = message.mermaid[mi];
                        if (mp.index < 0 || mp.index >= mermaidDiagrams.length) continue;
                        var pre = mermaidDiagrams[mp.index].querySelector('pre.mermaid');
                        if (!pre || !pre.isConnected) continue;
                        var mRect = mermaidDiagrams[mp.index].getBoundingClientRect();
                        try {
                            var r = await mermaidLib.render(mPrefix + mi, mp.source);
                            pre.innerHTML = r.svg;
                            // The SVG string has only the places of the HTML labels.
                            if (r.bindFunctions) r.bindFunctions(pre);
                        } catch (e: any) {
                            var emsg = (e.message || String(e)).replace(/</g, '&lt;').replace(/>/g, '&gt;');
                            pre.innerHTML = '<div class="mermaid-error">' + emsg + '</div>';
                        }
                        // Apply scale (same logic as __renderMermaid init script)
                        if (mScale > 0) {
                            var svg = pre.querySelector('svg');
                            if (svg) {
                                var mw = svg.style.maxWidth;
                                var natW = mw ? parseFloat(mw) : parseFloat(svg.getAttribute('width') || '');
                                if (!isNaN(natW)) {
                                    svg.setAttribute('width', (natW * mScale) + 'px');
                                    svg.style.maxWidth = 'none';
                                    svg.removeAttribute('height');
                                    svg.style.height = 'auto';
                                }
                            }
                        }
                        // Compensate scroll for height change above viewport
                        if (mRect.bottom < 0) {
                            var mDelta = (mermaidDiagrams[mp.index].getBoundingClientRect().height - mRect.height) * measureScale();
                            if (mDelta !== 0) {
                                expectingScrollEvent = true;
                                window.scrollBy(0, mDelta);
                                requestAnimationFrame(function () { expectingScrollEvent = false; });
                            }
                        }
                    }
                    // The drawn diagrams may have moved the tables.
                    refreshTableScroll(document.getElementById('preview-content'));
                    refreshFind();
                    notifyDiagramViewers();
                })().catch(function () { /* suppress unhandled rejection */ });
            } else if (Array.isArray(message.mermaid)) {
                // Mermaid has not loaded yet (it is deferred): leave the new source in place
                // for the render the page runs once it has.
                var pendingDiagrams = document.querySelectorAll('.mermaid-diagram');
                for (var qi = 0; qi < message.mermaid.length; qi++) {
                    var qp = message.mermaid[qi];
                    if (qp.index < 0 || qp.index >= pendingDiagrams.length) continue;
                    var pendingPre = pendingDiagrams[qp.index].querySelector('pre.mermaid');
                    if (pendingPre) pendingPre.textContent = qp.source;
                }
                showMermaidLoadError();
            }
            // Restore scroll position after synchronous patches (PlantUML/D2)
            if (savedScrollY !== window.scrollY) {
                expectingScrollEvent = true;
                window.scrollTo({ top: savedScrollY, behavior: 'instant' });
                requestAnimationFrame(function () { expectingScrollEvent = false; });
            }
            anchors = null;
            // The patched diagrams may have moved the tables.
            refreshTableScroll(document.getElementById('preview-content'));
            updateDiagramCursors();
            refreshFind();
            notifyDiagramViewers();
        } else if (message && message.type === 'exportDiagramAsPng' && typeof message.svg === 'string') {
            handleSvgAsPng('save', message.svg);
        } else if (message && message.type === 'copyDiagramAsPng' && typeof message.svg === 'string') {
            handleSvgAsPng('copy', message.svg);
        } else if (message && message.type === 'exportAllDiagrams' && (message.format === 'svg' || message.format === 'png')) {
            // A body update sent before this message is applied in a timer set earlier, so it comes first.
            const exportFormat = message.format;
            let exportStarted = false;
            const exportDrawn = function (): void { exportStarted = true; exportAllDiagramsFromWebview(exportFormat); };
            // An update that arrives during the wait starts another drawing: wait for that one too.
            const exportOnceDrawn = function (): void {
                const waited = diagramsDrawn;
                const next = function (): void { if (waited === diagramsDrawn) exportDrawn(); else exportOnceDrawn(); };
                waited.then(next, next);
            };
            setTimeout(function () {
                exportOnceDrawn();
                // A hidden page does not draw: the extension shows it.
                setTimeout(function () { if (!exportStarted) vscode.postMessage({ type: 'exportAllDiagramsWaiting' }); }, 0);
            }, 0);
        } else if (message && message.type === 'setZoom' && typeof message.zoom === 'number') {
            applyZoom(message.zoom);
        } else if (message && message.type === 'startOutline') {
            outlineIds = outlineIds || [];
            // A body still to be shown sends its own headings.
            if (!pendingBodyUpdate) postOutline();
        } else if (message && message.type === 'setNavButtons') {
            document.body.classList.toggle('no-nav-buttons', message.shown === false);
        } else if (message && message.type === 'setTextWidth' && (message.mode === 'fixed' || message.mode === 'full')) {
            if (textColumnWatch && message.mode !== textWidthMode) {
                textWidthMode = message.mode;
                measureTextColumn(message.loaded === true ? 'loaded' : 'setting');
            }
        } else if (message && message.type === 'reportScrollPosition') {
            // Observation point for integration tests: where the view stands, in source
            // lines (what the scroll sync works from), the zoom, and the text column.
            const anc = ensureAnchors(lastMaxTopLine);
            vscode.postMessage({
                type: 'scrollPosition',
                line: anc ? pixelToLine(anc, window.scrollY + window.innerHeight / 2) : null,
                topLine: anc ? pixelToLine(anc, window.scrollY) : null,
                atBottom: window.scrollY + window.innerHeight >= document.body.scrollHeight - 2,
                zoom: currentZoom,
                textColumn: textColumnWatch ? textColumnWatch.current() : null,
            });
        }
    });

    /**
     * Ctrl+wheel (Windows, Linux) or Cmd+wheel (macOS) zooms the page one level once
     * WHEEL_ZOOM_STEP_PX of distance has accumulated (at most one level per event),
     * applies it at once and reports it to the extension, which passes it to the other
     * views and the setting.
     */
    window.addEventListener('wheel', function (event: WheelEvent) {
        if (!event.ctrlKey && !event.metaKey) {
            // A scroll in between: what was turned towards a zoom no longer counts.
            wheelZoomAccumulated = 0;
            return;
        }
        event.preventDefault();
        const deltaPx = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 40
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? event.deltaY * window.innerHeight
                : event.deltaY;
        const result = accumulateWheelZoom(wheelZoomAccumulated, deltaPx);
        wheelZoomAccumulated = result.accumulated;
        if (result.steps === 0) return;
        const next = stepPreviewZoom(currentZoom, result.steps);
        if (applyZoom(next)) vscode.postMessage({ type: 'zoomChanged', zoom: next });
    }, { passive: false });

    /**
     * Preview -> Editor scroll sync (50ms throttled, passive).
     * Skips programmatic scrolls (expectingScrollEvent flag), the browser's scroll anchoring and editor-initiated scrolls.
     * Sends revealLine message to Extension Host with the computed source line.
     */
    let scrollThrottle: ReturnType<typeof setTimeout> | null = null;
    /** Frame that tells the other side of a diff about a scroll, or 0. */
    let diffScrollFrame = 0;
    window.addEventListener('scroll', function () {
        const target = jumpTargetId !== null ? elementOfId(jumpTargetId) : null;
        const top = target ? target.getBoundingClientRect().top * measureScale() : null;
        // Scroll anchoring keeps the element it anchors to where it is on screen, to within a CSS or device pixel;
        // the reader moves it. Smaller moves are not recorded, so a slow scroll is taken once it adds up to a pixel.
        const unmoved = top !== null && jumpTargetTop !== null
            && Math.abs(top - jumpTargetTop) < Math.max(1, 1 / window.devicePixelRatio);
        if (expectingScrollEvent) { jumpTargetTop = top; expectingScrollEvent = false; return; }
        if (unmoved) return;
        jumpTargetTop = top;
        if (syncMaster() === 'editor') return;
        setSyncMaster('preview');
        if (diffSide && !diffScrollFrame) {
            diffScrollFrame = requestAnimationFrame(function () {
                diffScrollFrame = 0;
                if (syncMaster() !== 'editor') postDiffScroll();
            });
        }
        if (scrollThrottle) return;
        scrollThrottle = setTimeout(function () {
            scrollThrottle = null;
            if (syncMaster() !== 'editor') previewSyncSource();
        }, 50);
    }, { passive: true });

    /** Choose the text column again when the preview's width changes, and report the width of
     *  the text, which also changes when a vertical scrollbar shows or hides. Written in the
     *  next frame: writing in the notification raises ResizeObserver's loop error. */
    if (textColumnWatch && typeof ResizeObserver !== 'undefined') {
        let textColumnFrame = 0;
        const textColumnObserver = new ResizeObserver(function () {
            if (textColumnFrame !== 0) return;
            textColumnFrame = requestAnimationFrame(function () {
                textColumnFrame = 0;
                // The text wraps at other places in a new width: the anchors are measured again.
                anchors = null;
                measureTextColumn('resize');
            });
        });
        textColumnObserver.observe(document.documentElement);
        window.addEventListener('unload', function () { textColumnObserver.disconnect(); });
    }
    // The page's first measurement (no badge). It changes the column the <head> script set
    // only when the window's width changed since, and reports the column to the extension.
    measureTextColumn('resize');

    // --- Find ---

    /** The find bar; null on a page whose script tag has no texts for it. */
    const findBar = createPageFindBar();

    /** Add the find bar to the page. */
    function createPageFindBar(): FindBar | null {
        const labels = script.dataset.findLabels;
        if (!labels) return null;
        const host = document.createElement('div');
        host.id = 'find-host';
        host.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:101;';
        const style = document.createElement('style');
        style.textContent = FIND_HOST_STYLE;
        document.head.append(style);
        document.body.append(host);
        const target = createDocumentFindTarget(function () { return document.getElementById('preview-content'); }, {
            measureScale: measureScale,
            toUnzoomed: function () { return measureScale() / (currentZoom / 100); },
            coveredTop: function () { return host.getBoundingClientRect().bottom; },
        });
        return installFind({
            target: target,
            labels: labels,
            host: host,
            isDocument: true,
            post: function (message) { vscode.postMessage(message); },
            focusPage: function () { window.focus(); },
        });
    }

    /** Search again after the document or its diagrams were drawn again. */
    function refreshFind(): void {
        if (findBar) findBar.refresh();
    }

    /** Invalidate the anchor cache when DOM content changes (e.g. re-render, theme swap). */
    const observer = new MutationObserver(function () { anchors = null; });
    observer.observe(document.body, { childList: true, subtree: true });
    // A <details> opened or closed moves what follows it ('toggle' does not bubble).
    document.addEventListener('toggle', function () { anchors = null; }, true);
    window.addEventListener('unload', function () { observer.disconnect(); });

    /** On a color theme change VS Code swaps the body's theme class and theme name and
     *  rewrites the `--vscode-*` variables on <html>; between two light or two dark
     *  themes only the latter change. A theme built on those variables then changes
     *  background, so pass the new color on to open diagram viewers. */
    const themeKeyOf = () => [
        Array.from(document.body.classList).filter(c => /^vscode-(light|dark|high-contrast)/.test(c)).join(' '),
        document.body.getAttribute('data-vscode-theme-id') || '',
        document.body.getAttribute('data-vscode-theme-name') || '',
        getComputedStyle(document.body).backgroundColor,
    ].join('|');
    let lastThemeKey = themeKeyOf();
    const colorThemeObserver = new MutationObserver(function () {
        const current = themeKeyOf();
        if (current === lastThemeKey) return; // e.g. the context-menu class
        lastThemeKey = current;
        requestAnimationFrame(notifyDiagramViewers);
        updatePageTone();
        if (diffSide) updateDiffColors();
        if (diffSide === 'right') showDiffOverview();
    });
    colorThemeObserver.observe(document.body, {
        attributes: true, attributeFilter: ['class', 'data-vscode-theme-id', 'data-vscode-theme-name'],
    });
    colorThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    window.addEventListener('unload', function () { colorThemeObserver.disconnect(); });

    /** Delegated contextmenu handler: store diagram context for Save as PNG/SVG commands. */
    if (ENABLE_DIAGRAM_VIEWER) {
        document.body.addEventListener('contextmenu', function (event) {
            var target = event.target as Element | null;
            if (!target) return;
            var diagram = target.closest('.plantuml-diagram, .mermaid-diagram, .d2-diagram');
            if (!diagram) return;
            var diagrams = document.querySelectorAll('.plantuml-diagram, .mermaid-diagram, .d2-diagram');
            var index = -1;
            for (var i = 0; i < diagrams.length; i++) {
                if (diagrams[i] === diagram) { index = i; break; }
            }
            if (index < 0) return;
            var diagramType = diagram.classList.contains('plantuml-diagram') ? 'plantuml'
                : diagram.classList.contains('mermaid-diagram') ? 'mermaid' : 'd2';
            var plantumlIndex = -1;
            if (diagramType === 'plantuml') {
                var pumlDiagrams = document.querySelectorAll('.plantuml-diagram');
                for (var j = 0; j < pumlDiagrams.length; j++) {
                    if (pumlDiagrams[j] === diagram) { plantumlIndex = j; break; }
                }
            }
            const shown = withoutDiagramFind(diagram);
            const svgEl = shown.querySelector('svg');
            vscode.postMessage({
                type: 'saveDiagramContext',
                svg: shown.innerHTML,
                // For the file: XML, with the namespace of the HTML labels and `<br>` closed.
                svgFile: svgEl ? new XMLSerializer().serializeToString(svgEl) : undefined,
                diagramIndex: index + 1,
                diagramType: diagramType,
                plantumlIndex: plantumlIndex,
                bgColor: getComputedStyle(document.body).backgroundColor
            });
        });
    }

    /** Set data-vscode-context on diagram container elements for context menus.
     *  Preserves the preventDefaultContextMenuItems value set at render time. */
    function updateDiagramCursors(): void {
        if (!ENABLE_DIAGRAM_VIEWER) return;
        var diagrams = document.querySelectorAll('.plantuml-diagram, .mermaid-diagram, .d2-diagram');
        for (var i = 0; i < diagrams.length; i++) {
            var el = diagrams[i] as HTMLElement;
            var type = el.classList.contains('plantuml-diagram') ? 'plantuml'
                : el.classList.contains('mermaid-diagram') ? 'mermaid' : 'd2';
            var hasInclude = el.hasAttribute('data-has-include');
            // Preserve the preventDefaultContextMenuItems value from renderer if already set
            var preventDefault = false;
            var existing = el.getAttribute('data-vscode-context');
            if (existing) {
                try { var parsed = JSON.parse(existing); preventDefault = !!parsed.preventDefaultContextMenuItems; } catch { /* ignore */ }
            }
            var ctx: Record<string, unknown> = { webviewSection: 'diagram', diagramType: type, preventDefaultContextMenuItems: preventDefault };
            if (hasInclude) ctx.hasInclude = true;
            el.setAttribute('data-vscode-context', JSON.stringify(ctx));
        }
    }

    /** Notify extension host of current SVGs so open diagram viewers can update. */
    function notifyDiagramViewers(): void {
        const diagrams = document.querySelectorAll('.plantuml-diagram, .mermaid-diagram, .d2-diagram');
        const bgColor = getComputedStyle(document.body).backgroundColor;
        for (let i = 0; i < diagrams.length; i++) {
            vscode.postMessage({
                type: 'updateDiagramViewer',
                diagramIndex: i + 1,
                svg: withoutDiagramFind(diagrams[i]).innerHTML,
                bgColor
            });
        }
        vscode.postMessage({ type: 'diagramCount', count: diagrams.length });
    }

    /**
     * Apply the latest pending body update (coalesced via setTimeout).
     * Replaces #preview-content innerHTML, invalidates anchors, re-renders
     * Mermaid diagrams if needed, and observes new images.
     */
    function applyPendingBodyUpdate(): void {
        bodyUpdateTimerId = null;
        if (!pendingBodyUpdate) return;
        const update = pendingBodyUpdate;
        pendingBodyUpdate = null;

        // NOTE: This ID is defined in src/exporter.ts (buildHtml).
        const container = document.getElementById('preview-content');
        if (container) container.innerHTML = update.html;
        // The tables were replaced: follow the new ones for their edge shadows and scrollbar.
        refreshTableScroll(container);

        if (update.themeCss) {
            const styleEl = document.getElementById('theme-css');
            if (styleEl) styleEl.textContent = update.themeCss;
            updatePageTone();
        }

        anchors = null;
        if (diffSide) showDiffMarks();

        const linkFragment = update.linkFragment;
        /** Jump to the target of the link the body was rendered for, in the next frame. */
        const jumpToLinkFragment = function (): void {
            if (linkFragment) requestAnimationFrame(function () { jumpToFragment(linkFragment); });
        };
        // The find bar searches again once the diagrams are drawn: without them the current match would get another number.
        const mermaidRenders = update.hasMermaid && typeof win.__renderMermaid === 'function';
        if (mermaidRenders) {
            // The drawn diagrams may have moved the tables.
            const drawn = win.__renderMermaid!();
            diagramsDrawn = drawn;
            drawn.then(function () {
                refreshTableScroll(document.getElementById('preview-content'));
                updateDiagramCursors();
                refreshFind();
                notifyDiagramViewers();
                jumpToLinkFragment();
            }).catch(function () {
                refreshTableScroll(document.getElementById('preview-content'));
                updateDiagramCursors();
                refreshFind();
                notifyDiagramViewers();
                jumpToLinkFragment();
            });
        } else {
            // Mermaid that is still loading draws the diagrams of this body once it has loaded.
            diagramsDrawn = (update.hasMermaid && win.__renderMermaidDone) || Promise.resolve();
            if (update.hasMermaid) showMermaidLoadError();
            refreshFind();
            updateDiagramCursors();
            notifyDiagramViewers();
        }

        observeImages();

        // Rebuild TOC if sidebar is open
        if (tocSidebar && tocSidebar.classList.contains('open')) {
            buildToc();
            highlightToc();
        }
        postOutline();

        // Restore scroll position after body replacement.
        // scrollTo (explicit) takes priority; otherwise re-sync to the last
        // known position so layout shifts from changed SVGs don't move the viewport.
        if (update.scrollTo) {
            const st = update.scrollTo;
            requestAnimationFrame(function () {
                scrollToSourceLine(st.line, st.maxTopLine, st.atBottom, true);
            });
        } else if (jumpTargetId !== null || (lastSentLine >= 0 && lastMaxTopLine >= 0)) {
            requestAnimationFrame(restoreScrollTarget);
        }
        // Registered after the frame of the restore.
        if (!mermaidRenders) jumpToLinkFragment();
    }

    /**
     * Put the view back where it was after the DOM changed: the element the TOC or a link jumped to at
     * the top of the view, or else lastSentLine in the middle of it. Neither scroll, nor a layout shift
     * before it, is sent to the editor.
     */
    function restoreScrollTarget(): void {
        const target = jumpTargetId !== null ? elementOfId(jumpTargetId) : null;
        if (target) {
            setSyncMaster('editor');
            expectingScrollEvent = true;
            jumpWithTopGap(target, measureScale());
            requestAnimationFrame(function () { expectingScrollEvent = false; });
        } else if (lastSentLine >= 0 && lastMaxTopLine >= 0) {
            scrollToSourceLine(lastSentLine, lastMaxTopLine, false, true);
        }
    }

    /**
     * Invalidate the anchor cache when any image finishes loading or errors.
     * Image rendered height may change from 0 to its natural size, shifting
     * all subsequent anchors. Re-syncs scroll position to correct layout shift.
     */
    function onImageSettled(): void {
        anchors = null;
        // The image may have moved the tables.
        refreshTableScroll(document.getElementById('preview-content'));
        // Re-sync scroll position so the viewport corrects for the layout shift
        if (jumpTargetId !== null || (lastSentLine >= 0 && lastMaxTopLine >= 0)) {
            requestAnimationFrame(restoreScrollTarget);
        } else if (INITIAL_LINE > 0 && !initialRestorePending) {
            requestAnimationFrame(function () {
                scrollToSourceLine(INITIAL_LINE, INITIAL_MAX_TOP_LINE, false, true);
            });
        }
    }
    /** Attach load/error listeners to incomplete images so anchors are rebuilt when they settle. */
    function observeImages(): void {
        const imgs = document.querySelectorAll('img');
        for (let i = 0; i < imgs.length; i++) {
            if (!imgs[i].complete) {
                imgs[i].addEventListener('load', onImageSettled, { once: true });
                imgs[i].addEventListener('error', onImageSettled, { once: true });
            }
        }
    }
    observeImages();
    // The page's tables, for their edge shadows and the scrollbar held at the bottom of the window.
    refreshTableScroll(document.getElementById('preview-content'));

    // --- In-page links, links to files and the footnote jump frame ---
    // An in-page link (the TOC's too) jumps here with a gap above its target (jump-top-gap.ts), and the event
    // stops before VS Code's webview, which would follow the link again on its own. The URL hash never changes,
    // so :target never matches: mark the footnote definition a link jumps to instead, so it gets the same
    // frame as on GitHub (base.ts); any other in-page jump clears the mark.
    // A link to a file (a link in a diagram's SVG too) goes to the extension, which opens the file; a link with
    // another scheme is left to VS Code's webview.
    document.addEventListener('click', function (e) {
        const link = (e.target as Element | null)?.closest?.('a') as Element | null;
        if (!link) return;
        // A link in an SVG may name its target in xlink:href.
        const href = link.getAttribute('href') ?? link.getAttribute('xlink:href');
        if (href === null) return;
        const action = linkClickAction(href);
        if (action !== 'inPage') {
            if (action === 'default' || !ENABLE_LINK_OPEN) return;
            e.preventDefault();
            e.stopPropagation();
            if (action === 'open') vscode.postMessage({ type: 'openLink', href: href });
            return;
        }
        if (!jumpToFragment(href.slice(1))) return;
        e.preventDefault();
        e.stopPropagation();
    });

    /**
     * Find the element with an id. One of the document wins over one of the page itself (`## Preview Content`).
     * @param id - The id.
     * @returns The element, or null when the page has none.
     */
    function elementOfId(id: string): Element | null {
        return document.querySelector('#preview-content [id="' + CSS.escape(id) + '"]') ?? document.getElementById(id);
    }

    /**
     * Jump to the element whose id is the text after `#` of a link, as an in-page link does.
     * @param raw - The text after `#`, percent-encoded or not.
     * @returns Whether the page has the element.
     */
    function jumpToFragment(raw: string): boolean {
        let id = raw;
        try { id = decodeURIComponent(raw); } catch { /* keep the raw id */ }
        // The outline writes ids as they are (not percent-encoded), so fall back to the raw id.
        const target = raw ? elementOfId(id) ?? elementOfId(raw) : null;
        if (!target) return false;
        for (const el of document.querySelectorAll('.footnote-target')) el.classList.remove('footnote-target');
        if (target.matches('.footnote-item')) target.classList.add('footnote-target');
        // The preview leads the scroll, as with the top and bottom buttons, and a scroll still following
        // the editor stops so it does not cut the jump short.
        setSyncMaster('preview');
        if (smoothScrollTimer) { clearTimeout(smoothScrollTimer); smoothScrollTimer = null; }
        // One instant scroll: its event is skipped as the page's own, so the heading stays the target.
        expectingScrollEvent = true;
        jumpWithTopGap(target, measureScale());
        requestAnimationFrame(function () { expectingScrollEvent = false; });
        // The jump may have opened a <details>, whose 'toggle' comes later.
        anchors = null;
        previewSyncSource();
        if (diffSide) postDiffScroll();
        // Set after previewSyncSource, which records the line restored when the element is gone.
        jumpTargetId = target.id;
        jumpTargetTop = target.getBoundingClientRect().top * measureScale();
        return true;
    }

    // --- Navigation toolbar (top-right) ---
    const navTop = document.getElementById('nav-top');
    const navBottom = document.getElementById('nav-bottom');
    const navToc = document.getElementById('nav-toc');
    const tocSidebar = document.getElementById('toc-sidebar');
    const tocList = document.getElementById('toc-list');

    if (navTop) navTop.addEventListener('click', function () {
        setSyncMaster('preview');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    if (navBottom) navBottom.addEventListener('click', function () {
        setSyncMaster('preview');
        window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
    });

    const navReload = document.getElementById('nav-reload');
    if (navReload) navReload.addEventListener('click', function () {
        vscode.postMessage({ type: 'reload' });
    });

    // --- TOC sidebar ---
    interface TocNode { id: string; text: string; level: number; children: TocNode[] }

    /** The headings of the document, for the TOC sidebar and the outline in the side bar of VS Code. Gives an id to those without one. */
    function readHeadings(): { id: string; text: string; level: number }[] {
        return Array.from(document.querySelectorAll('#preview-content :is(h1, h2, h3, h4, h5, h6)'), (h, i) => {
            if (!h.id) h.id = 'toc-heading-' + i;
            // Read the text from a copy without the hidden MathML of formulas (its text and the
            // TeX source would repeat each formula); the heading itself keeps it.
            const textEl = h.cloneNode(true) as Element;
            for (const el of textEl.querySelectorAll('.katex-mathml')) el.remove();
            return { id: h.id, text: textEl.textContent || '', level: parseInt(h.tagName[1], 10) };
        });
    }

    /**
     * Build a tree of heading nodes for the TOC sidebar.
     * @returns Nested tree of TocNode objects representing the heading hierarchy.
     */
    function buildTocTree(): TocNode[] {
        const root: TocNode[] = [];
        const stack: { level: number; children: TocNode[] }[] = [{ level: 0, children: root }];
        for (const heading of readHeadings()) {
            const node: TocNode = { ...heading, children: [] };
            // Pop stack until we find a parent with lower level
            while (stack.length > 1 && stack[stack.length - 1].level >= node.level) stack.pop();
            stack[stack.length - 1].children.push(node);
            stack.push({ level: node.level, children: node.children });
        }
        return root;
    }

    /**
     * Escape a string for use inside an HTML attribute value.
     * @param s - Raw string to escape.
     * @returns Escaped string safe for attribute insertion.
     */
    function escAttr(s: string): string { return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;'); }

    /**
     * Convert a TocNode tree into nested HTML list items.
     * @param nodes - Array of TocNode objects to render.
     * @returns HTML string of nested `<li>` elements.
     */
    function renderTocHtml(nodes: TocNode[]): string {
        let html = '';
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i];
            const hasChildren = n.children.length > 0;
            const escaped = n.text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
            html += '<li class="open">';
            if (hasChildren) html += '<span class="toc-toggle"></span>';
            html += '<a href="#' + escAttr(n.id) + '" title="' + escAttr(n.text) + '" data-toc-id="' + escAttr(n.id) + '">' + escaped + '</a>';
            if (hasChildren) html += '<ul>' + renderTocHtml(n.children) + '</ul>';
            html += '</li>';
        }
        return html;
    }

    /** Id of the TOC entry marked last. */
    let markedTocId: string | null = null;

    /** Build the TOC sidebar DOM from current headings and attach toggle handlers. */
    function buildToc(): void {
        if (!tocList) return;
        const tree = buildTocTree();
        tocList.innerHTML = renderTocHtml(tree);
        markedTocId = null;
        // Attach toggle handlers
        const toggles = tocList.querySelectorAll('.toc-toggle');
        for (let i = 0; i < toggles.length; i++) {
            toggles[i].addEventListener('click', function (e) {
                e.stopPropagation();
                (e.target as HTMLElement).parentElement!.classList.toggle('open');
                highlightToc();
            });
        }
    }

    /** Id of the heading being read: the one jumped to while it is on screen, the first one above them all, the last one at the end of the document. */
    function currentHeading(ids: string[]): string {
        const scale = measureScale();
        const jumpTarget = jumpTargetId !== null && ids.includes(jumpTargetId) ? elementOfId(jumpTargetId) : null;
        if (jumpTarget) {
            const { top, bottom } = jumpTarget.getBoundingClientRect();
            if (bottom * scale > 0 && top * scale < window.innerHeight) return jumpTarget.id;
        }
        if (window.scrollY > 0 && window.scrollY + window.innerHeight >= document.body.scrollHeight - 10) return ids[ids.length - 1];
        for (let i = ids.length - 1; i > 0; i--) {
            const el = document.getElementById(ids[i]);
            if (el && el.getBoundingClientRect().top * scale <= TOC_SCROLL_OFFSET) return ids[i];
        }
        return ids[0];
    }

    /** Send the headings to the outline in the side bar, once it was opened. */
    function postOutline(): void {
        if (!outlineIds) return;
        const headings = readHeadings();
        outlineIds = headings.map(({ id }) => id);
        outlineActive = headings.length ? currentHeading(outlineIds) : null;
        vscode.postMessage({ type: 'outline', headings: headings, active: outlineActive, side: diffSide });
    }

    /** Tell the outline when another heading is being read. */
    function postOutlineActive(): void {
        if (!outlineIds || !outlineIds.length) return;
        const active = currentHeading(outlineIds);
        if (active === outlineActive) return;
        outlineActive = active;
        vscode.postMessage({ type: 'outlineActive', active: active });
    }

    /** Highlight the TOC entry corresponding to the current scroll position. In a closed branch it is the closed entry, which stays closed. */
    function highlightToc(): void {
        if (!tocList || !tocSidebar || !tocSidebar.classList.contains('open')) return;
        const links = tocList.querySelectorAll('a[data-toc-id]');
        if (links.length === 0) return;
        let activeId = currentHeading(Array.from(links, link => (link as HTMLElement).dataset.tocId!));
        const reading = Array.from(links).find(link => (link as HTMLElement).dataset.tocId === activeId);
        for (let item = reading?.parentElement?.parentElement?.closest('li'); item; item = item.parentElement?.closest('li')) {
            if (!item.classList.contains('open')) activeId = (item.querySelector('a[data-toc-id]') as HTMLElement).dataset.tocId!;
        }
        // Opening or closing another heading leaves the list where it is.
        const moved = activeId !== markedTocId;
        markedTocId = activeId;
        for (let i = 0; i < links.length; i++) {
            const link = links[i] as HTMLElement;
            if (link.dataset.tocId === activeId) {
                link.classList.add('active');
                if (!moved) continue;
                // Scroll the active item into view within the sidebar
                const box = link.getBoundingClientRect();
                const view = tocSidebar!.getBoundingClientRect();
                // Not scrollIntoView, which would also move the page in VS Code's container of it (jump-top-gap.ts).
                // 5px: the border and the padding of the list (exporter.ts).
                if (box.height > 0 && box.top < view.top + 5) tocSidebar!.scrollTop -= view.top + 5 - box.top;
                else if (box.height > 0 && box.bottom > view.bottom - 5) tocSidebar!.scrollTop += box.bottom - (view.bottom - 5);
            } else {
                link.classList.remove('active');
            }
        }
    }

    if (navToc && tocSidebar) {
        navToc.addEventListener('click', function () {
            const isOpen = tocSidebar!.classList.toggle('open');
            navToc!.classList.toggle('active', isOpen);
            if (isOpen) {
                buildToc();
                highlightToc();
            }
        });
    }
    // Follow the heading being read on scroll (throttled)
    let headingThrottle: ReturnType<typeof setTimeout> | null = null;
    window.addEventListener('scroll', function () {
        if (headingThrottle) return;
        headingThrottle = setTimeout(function () {
            headingThrottle = null;
            highlightToc();
            postOutlineActive();
        }, 100);
    }, { passive: true });

    /** Restore scroll position after re-render using values embedded by renderPanel().
     *  Body is already hidden via style="visibility:hidden" on the <body> tag
     *  (set by hideBodyInitially in buildHtml) so the user never sees position 0. */
    if (INITIAL_AT_BOTTOM || INITIAL_LINE > 0) {
        var restoreScroll = function () {
            requestAnimationFrame(function () {
                scrollToSourceLine(INITIAL_LINE, INITIAL_MAX_TOP_LINE, INITIAL_AT_BOTTOM, true);
                document.body.style.visibility = '';
                initialRestorePending = false;
            });
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', restoreScroll);
        } else {
            restoreScroll();
        }
    }

    /** Whether this page jumped to the target of its link in an earlier load of the same webview. */
    function linkJumpDone(): boolean {
        const state = vscode.getState() as { linkJumpPage?: unknown } | undefined;
        return !!state && state.linkJumpPage === PAGE_TOKEN;
    }

    /** On initial HTML load: set diagram cursor styles and, once Mermaid has rendered, hide the overlay the page started with. */
    var onInitialLoad = function () {
        var finish = function () {
            initialRenderPending = false;
            if (hideAfterInitialRender) hideLoadingOverlay();
            if (win.__mermaidLoadError) vscode.postMessage({ type: 'mermaidLoadFailed' });
            showMermaidLoadError();
            // The drawn diagrams may have moved the tables.
            refreshTableScroll(document.getElementById('preview-content'));
            updateDiagramCursors();
            refreshFind();
            notifyDiagramViewers();
            // The target of the link that opened the page, in the frame after the restore's. A webview VS Code
            // recreates from the same page loads it again: its saved state names the page, which jumped already.
            if (LINK_FRAGMENT && !linkJumpDone()) {
                vscode.setState({ linkJumpPage: PAGE_TOKEN });
                requestAnimationFrame(function () { jumpToFragment(LINK_FRAGMENT); });
            }
        };
        var done = win.__renderMermaidDone;
        // A failed render still ends the wait for it.
        if (done && typeof done.then === 'function') {
            diagramsDrawn = done;
            done.then(finish, finish);
        } else finish();
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', onInitialLoad);
    } else {
        onInitialLoad();
    }

    // Report each page load now that the message listener is installed. VS Code
    // recreates the webview from its HTML in some cases (e.g. a hidden tab without
    // retained context, a move to another window); the extension then sends the
    // current state.
    vscode.postMessage({ type: 'webviewReady', token: PAGE_TOKEN });
})();
