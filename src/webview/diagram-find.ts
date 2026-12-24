/**
 * @module diagram-find
 * @description Finds text in a diagram and colors the matches (runs in the browser context).
 *
 * Key behaviors:
 * - A match in a `<text>` gets a `<rect>` behind it. The text itself is left alone: PlantUML
 *   fixes the drawn width with `textLength`, which wrapping a part of the text would break
 * - A match in an HTML label (`<foreignObject>`, as Mermaid draws them) is wrapped in a `<mark>`
 * - The rects are added after every text is measured: adding one makes the browser lay out again
 * - Matches are counted in the order they are seen (top to bottom, then left to right), not in
 *   the order of the SVG
 */
import { buildFindPattern, MATCH_SCAN_LIMIT, skipEmptyMatch, type FindQuery } from './find-query.js';

/** Attribute of the elements the search added; its value is the number of the match. */
export const FIND_HIT_ATTR = 'data-find-hit';
/** Class of a colored match. */
export const FIND_HIT_CLASS = 'find-hit';
/** Class of the current match, besides {@link FIND_HIT_CLASS}. */
export const FIND_CURRENT_CLASS = 'find-hit-current';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** A rect to add and the text it goes before. */
interface PendingRect { rect: Element; before: Element }

/**
 * Remove everything the search added to a diagram.
 *
 * @param root - The SVG element, or a copy of it.
 */
export function clearDiagramFind(root: Element): void {
    root.querySelectorAll(`rect[${FIND_HIT_ATTR}]`).forEach(rect => rect.remove());
    const parents = new Set<Node>();
    root.querySelectorAll(`mark[${FIND_HIT_ATTR}]`).forEach(mark => {
        const parent = mark.parentNode;
        if (!parent) return;
        while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
        mark.remove();
        parents.add(parent);
    });
    // Join the text the marks had split, so that the next search finds matches across it.
    parents.forEach(parent => parent.normalize());
}

/**
 * Take a diagram without the colors of the search, to save it or show it elsewhere.
 *
 * @param element - The SVG element, or an element that holds it.
 * @returns The element itself when it has no colors, a copy without them otherwise.
 */
export function withoutDiagramFind<T extends Element>(element: T): T {
    if (!element.querySelector(`[${FIND_HIT_ATTR}]`)) return element;
    const copy = element.cloneNode(true) as T;
    clearDiagramFind(copy);
    return copy;
}

/** Classes of a match. */
function hitClass(current: boolean): string {
    return current ? `${FIND_HIT_CLASS} ${FIND_CURRENT_CLASS}` : FIND_HIT_CLASS;
}

/**
 * Make the rect behind the characters [start, end) of one line. Makes none when the text
 * cannot be measured (a diagram that is not shown).
 */
function addRect(text: SVGTextContentElement, start: number, end: number, index: number, current: boolean, pending: PendingRect[]): void {
    let box: { x: number; y: number; height: number };
    let width: number;
    try {
        box = text.getExtentOfChar(start);
        width = text.getSubStringLength(start, end - start);
    } catch {
        return;
    }
    if (!(width > 0) || !(box.height > 0)) return;
    const pad = 1;
    const rect = text.ownerDocument.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', String(box.x - pad));
    rect.setAttribute('y', String(box.y - pad));
    rect.setAttribute('width', String(width + pad * 2));
    rect.setAttribute('height', String(box.height + pad * 2));
    rect.setAttribute('class', hitClass(current));
    rect.setAttribute(FIND_HIT_ATTR, String(index));
    // The characters are measured before the transform of the text itself.
    const transform = text.getAttribute('transform');
    if (transform) rect.setAttribute('transform', transform);
    pending.push({ rect, before: text });
}

/** Make the rects of one match: one per line, as a `<text>` can hold several lines in `<tspan>`s. */
function addRects(text: SVGTextContentElement, start: number, end: number, index: number, current: boolean, pending: PendingRect[]): void {
    let lineStart = start;
    try {
        let lineY = text.getExtentOfChar(start).y;
        for (let i = start + 1; i < end; i++) {
            const y = text.getExtentOfChar(i).y;
            if (y === lineY) continue;
            addRect(text, lineStart, i, index, current, pending);
            lineStart = i;
            lineY = y;
        }
    } catch {
        return;
    }
    addRect(text, lineStart, end, index, current, pending);
}

/** The text as the SVG measuring functions count it: white space collapsed as `xml:space="default"` does. */
function collapseWhitespace(text: string): string {
    return text.replace(/[\n\r]/g, '').replace(/\t/g, ' ').replace(/ +/g, ' ').replace(/^ +| +$/g, '');
}

/** The ranges of the matches in a text, at most `max`. */
function matchRanges(text: string, pattern: RegExp, max: number): { start: number; end: number }[] {
    const ranges: { start: number; end: number }[] = [];
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while (ranges.length < max && (match = pattern.exec(text)) !== null) {
        if (match[0].length === 0) skipEmptyMatch(pattern, text);
        else ranges.push({ start: match.index, end: match.index + match[0].length });
    }
    return ranges;
}

/** Find in one `<text>`. Returns the number of matches. */
function findInText(text: SVGTextContentElement, pattern: RegExp, first: number, current: number, max: number, pending: PendingRect[]): number {
    let content = text.textContent ?? '';
    if (!content) return 0;
    // The positions of the matches are used as character numbers, so both must count the same.
    try {
        const count = text.getNumberOfChars();
        if (count !== content.length) content = collapseWhitespace(content);
        if (count !== content.length) return 0;
    } catch {
        return 0;
    }
    const ranges = matchRanges(content, pattern, max);
    ranges.forEach(({ start, end }, i) => addRects(text, start, end, first + i, first + i === current, pending));
    return ranges.length;
}

/** Find in an HTML label. Returns the number of matches. */
function findInLabel(label: Element, pattern: RegExp, first: number, current: number, max: number): number {
    const doc = label.ownerDocument;
    const walker = doc.createTreeWalker(label, 4 /* NodeFilter.SHOW_TEXT */);
    const texts: Text[] = [];
    while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (!/^(script|style)$/i.test(node.parentElement?.localName ?? '')) texts.push(node);
    }
    let count = 0;
    for (const node of texts) {
        const text = node.data;
        const ranges = matchRanges(text, pattern, max - count);
        if (ranges.length === 0) continue;
        const parts = doc.createDocumentFragment();
        let at = 0;
        for (const { start, end } of ranges) {
            if (start > at) parts.append(text.slice(at, start));
            const index = first + count++;
            const mark = doc.createElement('mark');
            mark.className = hitClass(index === current);
            mark.setAttribute(FIND_HIT_ATTR, String(index));
            mark.append(text.slice(start, end));
            parts.append(mark);
            at = end;
        }
        if (at < text.length) parts.append(text.slice(at));
        node.replaceWith(parts);
    }
    return count;
}

/** Sort elements top to bottom, and left to right within a line. */
function inVisualOrder(elements: Element[]): Element[] {
    const items = elements.map(element => ({ element, box: element.getBoundingClientRect() }));
    items.sort((a, b) => a.box.top - b.box.top);
    const rows: (typeof items)[] = [];
    for (const item of items) {
        const row = rows[rows.length - 1];
        // Tops closer than half the lower height are one line.
        if (row && item.box.top - row[0].box.top < Math.min(row[0].box.height, item.box.height) / 2) row.push(item);
        else rows.push([item]);
    }
    return rows.flatMap(row => row.sort((a, b) => a.box.left - b.box.left).map(({ element }) => element));
}

/**
 * Color the matches in a diagram, replacing the ones colored before.
 *
 * @param svg - The SVG element.
 * @param query - Conditions of the find bar.
 * @param current - 0-based number of the current match, or -1.
 * @param limit - Most matches to find.
 * @returns The number of matches.
 */
export function findInDiagram(svg: Element, query: FindQuery, current: number, limit = MATCH_SCAN_LIMIT): number {
    clearDiagramFind(svg);
    const pattern = buildFindPattern(query);
    if (!pattern) return 0;
    const pending: PendingRect[] = [];
    let count = 0;
    for (const element of inVisualOrder(Array.from(svg.querySelectorAll('text, foreignObject')))) {
        if (count >= limit) break;
        count += element.localName.toLowerCase() === 'foreignobject'
            ? findInLabel(element, pattern, count, current, limit - count)
            : findInText(element as SVGTextContentElement, pattern, count, current, limit - count, pending);
    }
    for (const { rect, before } of pending) before.parentNode?.insertBefore(rect, before);
    return count;
}

/** What the find bar searches: the diagram here, the document in other pages. */
export interface FindTarget {
    /** Search with new conditions; the first match becomes the current one. Moves nothing. */
    setQuery(query: FindQuery): void;
    /** Bring the current match into view. */
    revealCurrent(): void;
    /** Go to the next (1) or the previous (-1) match, around the ends. */
    step(delta: 1 | -1): void;
    /** Search again after what is searched was replaced. Moves nothing. */
    refresh(): void;
    /** End the search and remove the colors. */
    clear(): void;
    /** 1-based number of the current match (0 without one) and the number of matches. */
    info(): { current: number; total: number };
}

/**
 * Make the find target of a page that shows one diagram.
 *
 * @param area - Element that holds the SVG.
 * @param reveal - Brings an element into view.
 */
export function createDiagramFindTarget(area: Element, reveal: (element: Element) => void): FindTarget {
    let query: FindQuery | null = null;
    let total = 0;
    let current = -1;

    const paint = (): void => {
        const svg = area.querySelector('svg');
        total = svg && query ? findInDiagram(svg, query, current) : 0;
    };
    const revealCurrent = (): void => {
        const hit = area.querySelector(`.${FIND_CURRENT_CLASS}[${FIND_HIT_ATTR}]`);
        if (hit) reveal(hit);
    };

    return {
        setQuery(next) {
            query = next;
            current = 0;
            paint();
            if (total === 0) current = -1;
        },
        revealCurrent,
        step(delta) {
            if (total === 0) return;
            current = (current + delta + total) % total;
            paint();
            revealCurrent();
        },
        refresh() {
            paint();
            // Fewer matches than before: the last one. The first matches: the first one.
            const next = total === 0 ? -1 : Math.min(Math.max(current, 0), total - 1);
            if (next === current) return;
            current = next;
            paint();
        },
        clear() {
            query = null;
            total = 0;
            current = -1;
            const svg = area.querySelector('svg');
            if (svg) clearDiagramFind(svg);
        },
        info: () => ({ current: current + 1, total }),
    };
}

/** Position and scale of a diagram, as pan-zoom-script.ts keeps them. */
export interface DiagramTransform { x: number; y: number; scale: number }

/**
 * Move a diagram so that a match outside the view comes to its middle. Each direction in
 * which the match is already inside stays, and so does the scale.
 *
 * @param transform - Current position and scale.
 * @param target - The match, from the top left corner of the view.
 * @param view - Size of the view.
 * @param topInset - Height at the top that is covered, at most half the view.
 */
export function revealInView(
    transform: DiagramTransform,
    target: { x: number; y: number; w: number; h: number },
    view: { w: number; h: number },
    topInset: number,
): DiagramTransform {
    const delta = (at: number, length: number, start: number, end: number): number => {
        if (at >= start && at + length <= end) return 0;
        const space = end - start;
        return (length > space ? start : start + (space - length) / 2) - at;
    };
    return {
        scale: transform.scale,
        x: transform.x + delta(target.x, target.w, 0, view.w),
        y: transform.y + delta(target.y, target.h, Math.min(topInset, view.h / 2), view.h),
    };
}
