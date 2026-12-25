/**
 * @module table-scroll-hint
 * @description Edge shadows and a scrollbar held at the bottom of the window for Markdown tables
 * that scroll sideways, in the preview and the Reading View (runs in the browser context).
 *
 * Key behaviors:
 * - The same rules as TABLE_SCROLL_SCRIPT (table-scroll-script.ts), which exported HTML and the
 *   revision preview run; this one also follows body updates, through {@link refreshTableScroll}
 * - Only a table frame of the shape markdown-rules.ts writes is handled: a div with two children,
 *   the table and the hidden `div.table-scroll-bar` with a div child and a div grandchild
 * - Positions and widths are compared within one element, and the top and bottom edges in
 *   on-screen coordinates, so the preview zoom is not divided out
 */
import {
    TABLE_MORE_LEFT_ATTR, TABLE_MORE_RIGHT_ATTR, TABLE_SCROLL_BAR_CLASS, TABLE_SCROLL_FRAME_CLASS,
} from '../table-scroll-script.js';

/** Whether a table overflows, and whether it has more to its left and to its right. */
export interface TableScrollEdges {
    over: boolean;
    left: boolean;
    right: boolean;
}

/**
 * Decide the edges from a table's scroll position and widths (the same as TABLE_SCROLL_EDGES_FUNCTION).
 *
 * @param left - scrollLeft of the table.
 * @param width - scrollWidth of the table.
 * @param client - clientWidth of the table.
 * @returns Whether it overflows (by more than 1px) and has more to each side.
 */
export function tableScrollEdges(left: number, width: number, client: number): TableScrollEdges {
    const over = width > client + 1;
    return { over, left: over && left > 1, right: over && left < width - client - 1 };
}

/** Least height (on-screen px) between a table's top and the bottom of the window for the scrollbar to show. */
const BAR_MIN_TOP = 40;

/** A table frame and its children. */
export interface TableScrollParts {
    frame: HTMLDivElement;
    /** The table, which scrolls sideways (the frame's first child). */
    table: HTMLTableElement;
    /** The scrollbar held at the bottom of the window (the frame's second child). */
    bar: HTMLDivElement;
    /** The scrollbar's child, which scrolls sideways. */
    child: HTMLDivElement;
    /** The scrollbar's grandchild, as wide as the table's scrollWidth. */
    grand: HTMLDivElement;
}

/**
 * The children of a table frame of the shape markdown-rules.ts writes.
 *
 * @param frame - Element with the table frame class.
 * @returns Its parts, or null when its shape differs.
 */
export function tableScrollPartsOf(frame: Element): TableScrollParts | null {
    if (!(frame instanceof HTMLDivElement) || frame.childElementCount !== 2) return null;
    const table = frame.firstElementChild;
    const bar = frame.lastElementChild;
    if (!(table instanceof HTMLTableElement) || !(bar instanceof HTMLDivElement)) return null;
    if (!bar.classList.contains(TABLE_SCROLL_BAR_CLASS)) return null;
    const child = bar.firstElementChild;
    const grand = child?.firstElementChild;
    if (!(child instanceof HTMLDivElement) || !(grand instanceof HTMLDivElement)) return null;
    return { frame, table, bar, child, grand };
}

/** A table frame being followed, and what was last decided for it. */
interface Entry {
    parts: TableScrollParts;
    /** Whether the table overflowed when last measured. */
    over: boolean;
    /** Whether the scrollbar shows. */
    shown: boolean;
    /** The position written to the scrollbar to follow the table; NaN once the scroll event of the scrollbar has come. */
    barWritten: number;
    /** The position written to the table to follow the scrollbar; NaN once the scroll event of the table has come. */
    tableWritten: number;
}

const byTable = new Map<Element, Entry>();
const byChild = new Map<Element, Entry>();
/** Tables whose top is at least 40px above the bottom of the window (from the IntersectionObserver). */
const recorded = new Set<Entry>();
/** Tables whose shadows and scrollbar width are decided again on the next frame. */
const dirty = new Set<Entry>();
/** Whether the next frame decides again which scrollbars show. */
let barCheck = false;
let pending = 0;
let resizeObserver: ResizeObserver | null = null;
let intersectionObserver: IntersectionObserver | null = null;

function schedule(): void {
    if (pending === 0) pending = requestAnimationFrame(run);
}

/** Show or hide the scrollbar; when it shows, its child takes the table's scroll position. */
function show(entry: Entry, on: boolean, left: number): void {
    if (entry.shown === on) return;
    entry.shown = on;
    entry.parts.bar.hidden = !on;
    if (on) writeBar(entry, left);
}

/** Move the scrollbar to the table's scroll position. */
function writeBar(entry: Entry, left: number): void {
    const { child } = entry.parts;
    const before = child.scrollLeft;
    sync(child, left);
    if (child.scrollLeft !== before) entry.barWritten = child.scrollLeft;
}

/**
 * Move the table to the scrollbar's position, unless this script wrote that position (the scroll event
 * comes on the next frame, and a table that has scrolled on since then would jump back) or the scrollbar
 * is hidden (its position reads 0).
 */
function readBar(entry: Entry): void {
    const { table, child } = entry.parts;
    const left = child.scrollLeft;
    const written = left === entry.barWritten;
    entry.barWritten = NaN;
    if (!entry.shown || written) return;
    const before = table.scrollLeft;
    sync(table, left);
    if (table.scrollLeft !== before) entry.tableWritten = table.scrollLeft;
}

/** Decide the shadows of a table that has scrolled, and move the scrollbar, unless this script moved the table to it. */
function readTable(entry: Entry): void {
    const size = measure(entry);
    const written = size.left === entry.tableWritten;
    entry.tableWritten = NaN;
    apply(entry, size);
    if (entry.shown && !written) writeBar(entry, size.left);
}

/** Set scrollLeft only when it differs by 1px or more (at a zoom other than 100% it is fractional and reads back differently). */
function sync(el: Element, left: number): void {
    if (Number.isFinite(left) && Math.abs(el.scrollLeft - left) >= 1) el.scrollLeft = left;
}

function measure(entry: Entry): { left: number; width: number; client: number } {
    const { table } = entry.parts;
    return { left: table.scrollLeft, width: table.scrollWidth, client: table.clientWidth };
}

/** Set the shadow attributes and the scrollbar width; a table that does not overflow hides its scrollbar. */
function apply(entry: Entry, size: { left: number; width: number; client: number }): void {
    const { frame, grand } = entry.parts;
    const edges = tableScrollEdges(size.left, size.width, size.client);
    frame.toggleAttribute(TABLE_MORE_LEFT_ATTR, edges.left);
    frame.toggleAttribute(TABLE_MORE_RIGHT_ATTR, edges.right);
    const width = `${size.width}px`;
    if (grand.style.width !== width) grand.style.width = width;
    entry.over = edges.over;
    if (!edges.over) show(entry, false, 0);
}

/** Decide the marked tables and scrollbars once a frame: every measurement first, then every change. */
function run(): void {
    pending = 0;
    const entries = Array.from(dirty).filter(e => e.parts.table.isConnected);
    dirty.clear();
    const sizes = entries.map(measure);
    const bars: { entry: Entry; near: boolean; left: number }[] = [];
    if (barCheck || entries.length > 0) {
        barCheck = false;
        const bottom = document.documentElement.clientHeight;
        for (const entry of recorded) {
            const rect = entry.parts.table.getBoundingClientRect();
            bars.push({ entry, near: rect.top <= bottom - BAR_MIN_TOP && rect.bottom > bottom, left: entry.parts.table.scrollLeft });
        }
    }
    entries.forEach((entry, i) => apply(entry, sizes[i]!));
    for (const { entry, near, left } of bars) show(entry, entry.over && near, left);
}

/** Stop following a table frame (its table was replaced or no longer has the frame's shape). */
function remove(entry: Entry): void {
    const { table, child } = entry.parts;
    byTable.delete(table);
    byChild.delete(child);
    resizeObserver?.unobserve(table);
    intersectionObserver?.unobserve(table);
    recorded.delete(entry);
    dirty.delete(entry);
}

/**
 * Start following a table frame. A frame that replaces one of the old body takes over its overflow,
 * its scrollbar and the scrollbar's width before it is first drawn (otherwise the scrollbar hides and
 * the shadow fades in again until the next frame decides); any other frame's scrollbar stays hidden
 * until then.
 *
 * @param parts - The table frame to follow.
 * @param from - The frame of the old body in the same order, if any.
 */
function add(parts: TableScrollParts, from?: Entry): void {
    if (byTable.has(parts.table)) return;
    const entry: Entry = { parts, over: from?.over ?? false, shown: from?.shown ?? false, barWritten: NaN, tableWritten: NaN };
    parts.bar.hidden = !entry.shown;
    if (from) {
        // The new table's scrollLeft is 0, so it has more to its right exactly when it overflows.
        parts.frame.toggleAttribute(TABLE_MORE_RIGHT_ATTR, from.over);
        parts.grand.style.width = from.parts.grand.style.width;
    }
    byTable.set(parts.table, entry);
    byChild.set(parts.child, entry);
    resizeObserver?.observe(parts.table);
    intersectionObserver?.observe(parts.table);
    dirty.add(entry);
}

/**
 * Scrolls of the window, the tables and the scrollbars (scroll does not bubble, so one capturing
 * listener on the document takes them all). A vertical scroll decides only which scrollbars show.
 */
function onScroll(event: Event): void {
    const target = event.target;
    if (target === document) {
        barCheck = true;
        schedule();
        return;
    }
    const entry = target instanceof Element ? byTable.get(target) : undefined;
    if (entry) {
        readTable(entry);
        return;
    }
    const fromBar = target instanceof Element ? byChild.get(target) : undefined;
    if (fromBar) readBar(fromBar);
}

/** Create the observers and the listeners, once per page. */
function start(): void {
    if (resizeObserver) return;
    resizeObserver = new ResizeObserver(records => {
        for (const { target } of records) {
            const entry = byTable.get(target);
            if (entry) dirty.add(entry);
        }
        // Nothing is written inside the callback (a ResizeObserver loop error); the next frame decides.
        schedule();
    });
    // root: document, not the default (the top-level viewport), so that rootMargin applies in the webview's frame.
    intersectionObserver = new IntersectionObserver(records => {
        for (const { target, isIntersecting } of records) {
            const entry = byTable.get(target);
            if (!entry) continue;
            if (isIntersecting) recorded.add(entry);
            else {
                // A table that left the window within one frame does not keep its scrollbar.
                recorded.delete(entry);
                show(entry, false, 0);
            }
        }
        barCheck = true;
        schedule();
    }, { root: document, rootMargin: `0px 0px -${BAR_MIN_TOP}px 0px` });
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    // A taller or shorter window fires no scroll and no intersection change.
    window.addEventListener('resize', () => {
        barCheck = true;
        schedule();
    }, { passive: true });
}

/**
 * Follow the table frames in `container` and decide every table again on the next frame. Call it once
 * the page has loaded, after the body is replaced (the tables of the old body are dropped), and after
 * diagrams are patched or drawn and images load (the tables move).
 *
 * @param container - Element holding the body (#preview-content), or null to only drop replaced tables.
 */
export function refreshTableScroll(container: ParentNode | null): void {
    start();
    // The dropped frames, in the order of the old body, hand their state to the new frames in order.
    const dropped: Entry[] = [];
    for (const entry of Array.from(byTable.values())) {
        if (!entry.parts.frame.isConnected || tableScrollPartsOf(entry.parts.frame)?.table !== entry.parts.table) {
            remove(entry);
            dropped.push(entry);
        }
    }
    if (container) {
        let next = 0;
        for (const frame of container.querySelectorAll(`.${TABLE_SCROLL_FRAME_CLASS}`)) {
            const parts = tableScrollPartsOf(frame);
            if (parts && !byTable.has(parts.table)) add(parts, dropped[next++]);
        }
    }
    for (const entry of byTable.values()) dirty.add(entry);
    barCheck = true;
    schedule();
}
