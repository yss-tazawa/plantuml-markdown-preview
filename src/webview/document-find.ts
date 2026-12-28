/**
 * @module document-find
 * @description Finds text in a rendered Markdown document and its diagrams (runs in the
 * browser context).
 *
 * Key behaviors:
 * - The text of a block (paragraph, list item, table cell, code block) is searched as a
 *   whole, so a match may go over the edge of bold text, a link or a colored word of code
 * - The matches in the text are painted with the CSS Custom Highlight API, which leaves the
 *   DOM alone: the scroll sync, the marks of a diff and the exports do not see them
 * - The text in diagrams is searched as in the Diagram Viewer (diagram-find.ts), and counted
 *   together with the text, from the top of the document
 * - Formulas are left out: KaTeX draws them in pieces that are not their text
 * - The source of a Mermaid diagram is left out until the diagram is drawn in its place
 */
import { clearDiagramFind, findInDiagram, FIND_CURRENT_CLASS, FIND_HIT_ATTR, type FindTarget } from './diagram-find.js';
import { buildFindPattern, MATCH_SCAN_LIMIT, skipEmptyMatch, type FindQuery } from './find-query.js';

/** Names of the highlights, which the style below colors. */
const HIGHLIGHT = 'pmp-find-hit';
const CURRENT_HIGHLIGHT = 'pmp-find-hit-current';

/** Colors of the matches in the text, the same as those in diagrams (find-bar.ts). */
const DOCUMENT_FIND_STYLE = `
::highlight(${HIGHLIGHT}) { background-color: rgba(255,220,0,0.45); }
::highlight(${CURRENT_HIGHLIGHT}) { background-color: rgba(255,150,0,0.65); }
`;

/** The part of the CSS Custom Highlight API used here, which the DOM types do not have yet. */
interface HighlightApi {
    CSS?: { highlights?: { set(name: string, highlight: unknown): void; delete(name: string): void } };
    Highlight?: new (...ranges: Range[]) => { priority: number };
}

/** Elements whose text goes on in the text around them; any other element ends the text searched at once. */
const INLINE_TAGS = new Set([
    'a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins',
    'kbd', 'label', 'mark', 'q', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time',
    'tt', 'u', 'var', 'wbr',
]);

/** A match: a range of the text, or a match of a diagram by its number there. */
type Hit = { range: Range } | { svg: Element; index: number };

/** What the target needs from the page. */
export interface DocumentFindPage {
    /** Factor that turns a measured position into on-screen px (see `measureScale` of the scroll sync). */
    measureScale(): number;
    /** Factor that turns a measured size into px without the preview zoom, which scrollLeft counts in. */
    toUnzoomed(): number;
    /** Height at the top of the view that the find bar covers, in on-screen px. */
    coveredTop(): number;
}

/** Whether an element and what is in it is left out of the text. */
function isExcluded(element: Element): boolean {
    const name = element.localName;
    return name === 'script' || name === 'style' || element.classList.contains('katex');
}

/** Text of a node as the page shows it: a line break in a paragraph is a space. The length stays the same. */
function shownText(node: Text): string {
    return node.parentElement?.closest('pre') ? node.data : node.data.replace(/[\t\n\r]/g, ' ');
}

/** Search the text of one block. */
function findInBlock(nodes: Text[], pattern: RegExp, hits: Hit[]): void {
    const text = nodes.map(shownText).join('');
    if (!text) return;
    pattern.lastIndex = 0;
    // The node the search is in, and where it starts in the text.
    let at = 0;
    let start = 0;
    /** Find the place of a position, going on from the last one. An end stays in the node it ends. */
    const place = (position: number, isEnd: boolean): [Text, number] => {
        while (at < nodes.length - 1 && (isEnd ? position > start + nodes[at].length : position >= start + nodes[at].length)) start += nodes[at++].length;
        return [nodes[at], position - start];
    };
    let match: RegExpExecArray | null;
    while (hits.length < MATCH_SCAN_LIMIT && (match = pattern.exec(text)) !== null) {
        if (match[0].length === 0) {
            skipEmptyMatch(pattern, text);
            continue;
        }
        const range = document.createRange();
        range.setStart(...place(match.index, false));
        range.setEnd(...place(match.index + match[0].length, true));
        hits.push({ range });
    }
}

/**
 * Find the matches of a document, from its top.
 *
 * @param root - Element that holds the document.
 * @param query - Conditions of the find bar.
 */
function findHits(root: Element, query: FindQuery): Hit[] {
    const hits: Hit[] = [];
    const pattern = buildFindPattern(query);
    if (!pattern) return hits;
    let nodes: Text[] = [];
    const endBlock = (): void => {
        if (nodes.length > 0) findInBlock(nodes, pattern, hits);
        nodes = [];
    };
    const visit = (parent: Element): void => {
        for (let node = parent.firstChild; node; node = node.nextSibling) {
            if (hits.length >= MATCH_SCAN_LIMIT) return;
            if (node.nodeType === 3 /* Node.TEXT_NODE */) {
                if (!parent.classList.contains('mermaid')) nodes.push(node as Text);
            } else if (node.nodeType === 1 /* Node.ELEMENT_NODE */) {
                const element = node as Element;
                const inline = INLINE_TAGS.has(element.localName) && !element.classList.contains('katex');
                if (!inline) endBlock();
                if (element.localName === 'svg') {
                    const count = findInDiagram(element, query, -1, MATCH_SCAN_LIMIT - hits.length);
                    for (let index = 0; index < count; index++) hits.push({ svg: element, index });
                } else if (!isExcluded(element)) {
                    visit(element);
                }
                if (!inline) endBlock();
            }
        }
    };
    visit(root);
    endBlock();
    return hits;
}

/** The elements that color a match of a diagram. */
function diagramHitElements({ svg, index }: { svg: Element; index: number }): Element[] {
    return [...svg.querySelectorAll(`[${FIND_HIT_ATTR}="${index}"]`)];
}

/** Where a match is on the screen, or null when it is not drawn. */
function boxOf(hit: Hit): DOMRect | null {
    const box = 'range' in hit ? hit.range.getClientRects?.()[0] ?? hit.range.getBoundingClientRect() : diagramHitElements(hit)[0]?.getBoundingClientRect();
    return box && (box.width > 0 || box.height > 0) ? box : null;
}

/** The element a match is in. */
function elementOf(hit: Hit): Element | null {
    return 'range' in hit ? hit.range.startContainer.parentElement : hit.svg;
}

/** Scroll the boxes around a match that scroll sideways (a wide code block or table), so that it shows. */
function scrollAcross(hit: Hit, toUnzoomed: number): void {
    for (let element = elementOf(hit); element && element !== document.body; element = element.parentElement) {
        if (element.scrollWidth <= element.clientWidth || !/auto|scroll/.test(getComputedStyle(element).overflowX)) continue;
        const box = boxOf(hit);
        const view = element.getBoundingClientRect();
        if (!box || (box.left >= view.left && box.right <= view.right)) continue;
        element.scrollLeft += (box.left - view.left - Math.max(0, (view.width - box.width) / 2)) * toUnzoomed;
    }
}

/**
 * Make the find target of a rendered document.
 *
 * @param getRoot - Gets the element that holds the document.
 * @param page - What the target needs from the page.
 */
export function createDocumentFindTarget(getRoot: () => Element | null, page: DocumentFindPage): FindTarget {
    const style = document.createElement('style');
    style.textContent = DOCUMENT_FIND_STYLE;
    document.head.append(style);

    let query: FindQuery | null = null;
    let hits: Hit[] = [];
    let current = -1;

    const paint = (): void => {
        const { CSS: css, Highlight } = window as unknown as HighlightApi;
        if (!css?.highlights || !Highlight) return;
        const set = (name: string, ranges: Range[]): void => {
            css.highlights!.delete(name);
            if (ranges.length === 0) return;
            const highlight = new Highlight(...ranges);
            // Over the changed words of a diff.
            highlight.priority = 1;
            css.highlights!.set(name, highlight);
        };
        set(HIGHLIGHT, hits.flatMap((hit, i) => ('range' in hit && i !== current ? [hit.range] : [])));
        const hit = hits[current];
        set(CURRENT_HIGHLIGHT, hit && 'range' in hit ? [hit.range] : []);
    };
    const markDiagram = (on: boolean): void => {
        const hit = hits[current];
        if (hit && 'svg' in hit) for (const element of diagramHitElements(hit)) element.classList.toggle(FIND_CURRENT_CLASS, on);
    };
    const select = (index: number): void => {
        markDiagram(false);
        current = index;
        markDiagram(true);
        paint();
    };
    const search = (): void => {
        const root = getRoot();
        if (root) clearDiagramFind(root);
        current = -1;
        hits = root && query ? findHits(root, query) : [];
    };

    /** Bring the current match into view. */
    const reveal = (onlyWhenHidden: boolean): void => {
        const hit = hits[current];
        if (!hit) return;
        for (let closed = elementOf(hit)?.closest('details:not([open])'); closed; closed = closed.parentElement?.closest('details:not([open])')) closed.setAttribute('open', '');
        scrollAcross(hit, page.toUnzoomed());
        const box = boxOf(hit);
        if (!box) return;
        const scale = page.measureScale();
        const [top, bottom] = [box.top * scale, box.bottom * scale];
        const covered = page.coveredTop();
        const view = window.innerHeight;
        // Some lines around the match show as well.
        const margin = onlyWhenHidden ? 0 : Math.min(160, Math.max(48, view * 0.2));
        if (top >= covered + margin && bottom <= view - margin) return;
        const target = top < covered + margin ? top - covered - Math.max(margin, 48) : bottom - view + Math.max(margin, 48);
        window.scrollTo({ top: window.scrollY + target, behavior: 'instant' });
    };

    return {
        setQuery(next) {
            query = next;
            search();
            // The first match from the top of the view on.
            const scale = page.measureScale();
            const covered = page.coveredTop();
            const near = hits.findIndex(hit => (boxOf(hit)?.bottom ?? -1) * scale > covered);
            select(hits.length === 0 ? -1 : Math.max(near, 0));
        },
        revealCurrent: () => reveal(true),
        step(delta) {
            if (hits.length === 0) return;
            select((current + delta + hits.length) % hits.length);
            reveal(false);
        },
        refresh() {
            const before = current;
            search();
            select(hits.length === 0 ? -1 : Math.min(Math.max(before, 0), hits.length - 1));
        },
        clear() {
            query = null;
            search();
            select(-1);
        },
        info: () => ({ current: current + 1, total: hits.length }),
    };
}
