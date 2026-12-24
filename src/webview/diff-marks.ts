/**
 * @module diff-marks
 * @description Marks the changes of a diff in the page of one of its two Reading Views.
 *
 * - A changed block (paragraph, heading, list item, table row) gets a background and a bar at its left
 * - In a code block each changed line gets them; a changed diagram or picture gets a frame
 * - The changed words of a block that has a counterpart on the other side get a stronger background
 * - A line at the left edge of the right side parts the two sides. Its color goes by the page: that of VS Code's line between editors is made
 *   for the editor, and a dark theme may have a faint white that a white page does not show
 *
 * A block is found from the source lines it spans (`data-source-range`, exporter.ts). The words are
 * found by comparing the tokens of those lines with the tokens of the rendered text, since the Markdown
 * syntax is not in the text. They are painted with the CSS Custom Highlight API, which leaves the DOM alone.
 */
import { OVERVIEW_CLASS } from './diff-overview.js';
import { toneOf } from './page-tone.js';
import { SOURCE_RANGE_ATTR, matchSequences, tokenize, type ChangedLine, type SideChanges, type Token } from '../diff-lines.js';

/** Width (px) of the strip at the right edge of a diff, and of the room the left side leaves for it. */
export const OVERVIEW_WIDTH = 14;

const STYLE_ID = 'pmp-diff-style';
const SIDE_ATTR = 'data-pmp-diff-side';
const DARK_ATTR = 'data-pmp-diff-dark';
const BLOCK_CLASS = 'pmp-diff-block';
const FIGURE_CLASS = 'pmp-diff-figure';
const CODE_CLASS = 'pmp-diff-code';
const LINE_CLASS = 'pmp-diff-line';
/** Element added around the text of a list item that also holds a nested block. */
const OWN_CLASS = 'pmp-diff-own';
const HIGHLIGHT_NAME = 'pmp-diff-word';

const DIAGRAM_SELECTOR = '.plantuml-diagram, .mermaid-diagram, .d2-diagram';
const PICTURE_SELECTOR = 'img, picture, video, svg';
/** Rendered text that does not follow the source text. */
const SKIPPED_TEXT_SELECTOR = 'svg, .katex, style, script';
/** Blocks whose own lines hold no text: their children are marked instead. */
const CONTAINER_TAGS = new Set(['UL', 'OL', 'DL', 'BLOCKQUOTE', 'TABLE', 'THEAD', 'TBODY', 'SECTION']);

const STYLE = `
html[${SIDE_ATTR}="left"] { --pmp-diff-back: #ffebe9; --pmp-diff-bar: #cf222e; --pmp-diff-word: #ffc1bc; }
html[${SIDE_ATTR}="right"] { --pmp-diff-back: #dafbe1; --pmp-diff-bar: #1a7f37; --pmp-diff-word: #9be9a8; --pmp-diff-edge: #afb8c1; --pmp-diff-removed: #cf222e; }
html[${SIDE_ATTR}="left"][${DARK_ATTR}] { --pmp-diff-back: #3c1618; --pmp-diff-bar: #f85149; --pmp-diff-word: #8e2b2b; }
html[${SIDE_ATTR}="right"][${DARK_ATTR}] { --pmp-diff-back: #12311d; --pmp-diff-bar: #3fb950; --pmp-diff-word: #1f6f35; --pmp-diff-edge: #6e7681; --pmp-diff-removed: #f85149; }
html[${SIDE_ATTR}="right"]::before { content: ""; position: fixed; z-index: 98; top: 0; bottom: 0; left: 0; width: 1px; background: var(--pmp-diff-edge); pointer-events: none; }
html[${SIDE_ATTR}] { scrollbar-width: none; box-sizing: border-box; padding-right: ${OVERVIEW_WIDTH}px; }
html[${SIDE_ATTR}="right"] #nav-toolbar, html[${SIDE_ATTR}="right"] #toc-sidebar { right: ${OVERVIEW_WIDTH + 4}px; }
html[${SIDE_ATTR}="right"] #find-host { right: ${OVERVIEW_WIDTH}px !important; }
/* The width at which the find bar takes the place of the buttons (scroll-sync-webview.ts), with the strip. */
@media (max-width: ${265 + OVERVIEW_WIDTH}px) {
    html[${SIDE_ATTR}="right"] #find-host .find-bar { width: calc(100% - 8px); margin: 4px 4px 0; }
    html[${SIDE_ATTR}="right"]:has(#find-host .find-bar.open) #nav-toolbar { visibility: hidden; }
}
.${OVERVIEW_CLASS} { position: fixed; z-index: 97; top: 0; bottom: 0; right: 0; box-sizing: border-box; width: ${OVERVIEW_WIDTH}px; border-left: 1px solid color-mix(in srgb, var(--pmp-diff-edge) 45%, transparent); cursor: default; user-select: none; touch-action: none; }
.${OVERVIEW_CLASS} i { position: absolute; width: 50%; opacity: 0.75; }
.${OVERVIEW_CLASS} i.removed { left: 0; background: var(--pmp-diff-removed); }
.${OVERVIEW_CLASS} i.added { right: 0; background: var(--pmp-diff-bar); }
.${OVERVIEW_CLASS} b { position: absolute; left: 0; right: 0; background: rgba(110,118,129,0.32); }
.${OVERVIEW_CLASS} b:hover, .${OVERVIEW_CLASS}.dragging b { background: rgba(110,118,129,0.5); }
.${BLOCK_CLASS} { position: relative; background-color: var(--pmp-diff-back) !important; box-shadow: 0 0 0 4px var(--pmp-diff-back); }
.${BLOCK_CLASS} > pre { background-color: transparent !important; }
.${BLOCK_CLASS}::before { content: ""; position: absolute; left: -14px; top: -4px; bottom: -4px; width: 4px; background: var(--pmp-diff-bar); }
li.${BLOCK_CLASS}::before, li > .${BLOCK_CLASS}::before { left: calc(-2em - 10px); }
tr.${BLOCK_CLASS} { box-shadow: none; }
tr.${BLOCK_CLASS}::before { content: none; }
tr.${BLOCK_CLASS} > * { background-color: var(--pmp-diff-back) !important; }
tr.${BLOCK_CLASS} > :first-child { box-shadow: inset 4px 0 0 var(--pmp-diff-bar); }
.${FIGURE_CLASS} { outline: 2px solid var(--pmp-diff-bar); outline-offset: 4px; }
.${CODE_CLASS} { position: relative; z-index: 0; }
.${LINE_CLASS} { position: absolute; z-index: -1; left: 0; width: 100%; height: 1lh; background: var(--pmp-diff-back); box-shadow: inset 4px 0 0 var(--pmp-diff-bar); pointer-events: none; }
::highlight(${HIGHLIGHT_NAME}) { background-color: var(--pmp-diff-word); }
`;

/** The part of the CSS Custom Highlight API used here, which the DOM types do not have yet. */
interface HighlightApi {
    CSS?: { highlights?: { set(name: string, highlight: unknown): void; delete(name: string): void } };
    Highlight?: new (...ranges: Range[]) => unknown;
}

/** A token of the rendered text, with where it stands. */
interface TextToken { text: string; node: Text; start: number; end: number }

/** Tokens of the source lines of a block, each with whether it changed. */
interface SourceTokens { texts: string[]; changed: boolean[] }

/** Read a `start-end` range. */
function parseRange(value: string): [number, number] {
    const [start, end] = value.split('-').map(Number);
    return [start, end];
}

/** Text nodes under `root` in order, without the text that does not follow the source. */
function textNodesOf(root: Element): Text[] {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (!node.parentElement!.closest(SKIPPED_TEXT_SELECTOR)) nodes.push(node);
    }
    return nodes;
}

/** Tokens of the rendered text of the given nodes. */
function renderedTokens(nodes: Text[]): TextToken[] {
    return nodes.flatMap(node => tokenize(node.data).map(token => ({ ...token, node })));
}

/**
 * Tokens of source lines with whether each one changed.
 *
 * @param lines - Line numbers.
 * @param changes - Changes of the side.
 * @param changedAt - Changed lines by line number.
 * @returns The tokens.
 */
function sourceTokens(lines: number[], changes: SideChanges, changedAt: Map<number, ChangedLine>): SourceTokens {
    const texts: string[] = [];
    const changed: boolean[] = [];
    for (const line of lines) {
        const change = changedAt.get(line);
        const inWords = (token: Token): boolean =>
            !!change && (change.words === null || change.words.some(([start, end]) => token.start >= start && token.end <= end));
        for (const token of tokenize(changes.lines[line] ?? '')) {
            texts.push(token.text);
            changed.push(inWords(token));
        }
    }
    return { texts, changed };
}

/**
 * The parts of the rendered text that changed.
 *
 * @param source - Tokens of the source lines the text was rendered from.
 * @param rendered - Tokens of the rendered text.
 * @returns A range per run of changed tokens.
 */
function changedRanges(source: SourceTokens, rendered: TextToken[]): Range[] {
    const ranges: Range[] = [];
    let lastIndex = -2;
    for (const [from, to] of matchSequences(source.texts, rendered.map(token => token.text))) {
        if (!source.changed[from]) continue;
        const token = rendered[to];
        if (to === lastIndex + 1) {
            ranges[ranges.length - 1].setEnd(token.node, token.end);
        } else {
            const range = document.createRange();
            range.setStart(token.node, token.start);
            range.setEnd(token.node, token.end);
            ranges.push(range);
        }
        lastIndex = to;
    }
    return ranges;
}

/**
 * Put the text of a list item before its first nested block in an element of its own, so that
 * the nested blocks are not marked with it.
 *
 * @param item - The list item.
 * @returns The element to mark: the item itself when it holds no nested block.
 */
function ownPartOf(item: Element): Element {
    const nested = Array.from(item.childNodes).find(node => node instanceof Element
        && (node.hasAttribute(SOURCE_RANGE_ATTR) || node.querySelector(`[${SOURCE_RANGE_ATTR}]`) !== null));
    if (!nested) return item;
    const own = document.createElement('div');
    own.className = OWN_CLASS;
    while (item.firstChild && item.firstChild !== nested) own.appendChild(item.firstChild);
    item.insertBefore(own, nested);
    return own;
}

/**
 * Mark the changed lines of a code block.
 *
 * @param code - The element holding the code.
 * @param firstLine - Source line of the first line of the code.
 * @param changes - Changes of the side.
 * @param changedAt - Changed lines by line number.
 * @returns The changed words, or null when no line of the code changed.
 */
function markCodeLines(code: Element, firstLine: number, changes: SideChanges, changedAt: Map<number, ChangedLine>): Range[] | null {
    const nodes = textNodesOf(code);
    /** Text node and offset each line starts at. */
    const starts: { node: Text; offset: number }[] = nodes.length ? [{ node: nodes[0], offset: 0 }] : [];
    for (const node of nodes) {
        for (let at = node.data.indexOf('\n'); at >= 0; at = node.data.indexOf('\n', at + 1)) starts.push({ node, offset: at + 1 });
    }
    // The line break at the end of the code starts no line.
    const last = nodes[nodes.length - 1];
    if (last && starts[starts.length - 1].node === last && starts[starts.length - 1].offset === last.data.length) starts.pop();
    const ranges: Range[] = [];
    let marked = false;
    // From the last line on: splitting a text node leaves the offsets before the split as they are.
    for (let index = starts.length - 1; index >= 0; index--) {
        const change = changedAt.get(firstLine + index);
        if (!change) continue;
        marked = true;
        const { node, offset } = starts[index];
        const rest = offset > 0 ? node.splitText(offset) : node;
        const line = document.createElement('span');
        line.className = LINE_CLASS;
        rest.parentNode!.insertBefore(line, rest);
        if (!change.words) continue;
        const lineTokens: TextToken[] = [];
        const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
        walker.currentNode = line;
        while (walker.nextNode()) {
            const text = walker.currentNode as Text;
            const end = text.data.indexOf('\n');
            lineTokens.push(...tokenize(end < 0 ? text.data : text.data.slice(0, end)).map(token => ({ ...token, node: text })));
            if (end >= 0) break;
        }
        ranges.push(...changedRanges(sourceTokens([firstLine + index], changes, changedAt), lineTokens));
    }
    if (!marked) return null;
    const pre = code.closest('pre')!;
    pre.classList.add(CODE_CLASS);
    // The marks are as wide as the longest line, also when the block scrolls sideways.
    if (pre.scrollWidth > pre.clientWidth) {
        pre.querySelectorAll<HTMLElement>(`.${LINE_CLASS}`).forEach(line => { line.style.width = `${pre.scrollWidth}px`; });
    }
    return ranges;
}

/**
 * Mark the elements of the raw HTML blocks that changed: those between the two comments
 * exporter.ts puts around each block.
 *
 * @param root - Element holding the rendered document.
 * @param changedAt - Changed lines by line number.
 */
function markHtmlBlocks(root: Element, changedAt: Map<number, ChangedLine>): void {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    let start: Comment | null = null;
    const blocks: [Comment, Comment][] = [];
    while (walker.nextNode()) {
        const comment = walker.currentNode as Comment;
        if (comment.data.startsWith(`${SOURCE_RANGE_ATTR}=`)) {
            const [from, to] = parseRange(comment.data.slice(SOURCE_RANGE_ATTR.length + 1));
            start = null;
            for (let line = from; line < to; line++) if (changedAt.has(line)) start = comment;
        } else if (start && comment.data === `/${SOURCE_RANGE_ATTR}`) {
            blocks.push([start, comment]);
            start = null;
        }
    }
    for (const [first, last] of blocks) {
        const elements = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        elements.currentNode = first;
        let node = elements.nextNode() as Element | null;
        while (node && node.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING) {
            // The block may open an element that a later block closes: only what it holds itself is marked.
            if (node.contains(last)) { node = elements.nextNode() as Element | null; continue; }
            const picture = node.matches(PICTURE_SELECTOR) || node.querySelector(PICTURE_SELECTOR) !== null;
            node.classList.add(picture ? FIGURE_CLASS : BLOCK_CLASS);
            node = elements.nextSibling() as Element | null ?? nextAfter(elements, node);
        }
    }
}

/** The element after `node` and everything in it. */
function nextAfter(walker: TreeWalker, node: Element): Element | null {
    walker.currentNode = node;
    let next = walker.nextNode() as Element | null;
    while (next && node.contains(next)) next = walker.nextNode() as Element | null;
    return next;
}

/** Remove every mark from the page. */
export function clearDiffMarks(root: Element): void {
    document.documentElement.removeAttribute(SIDE_ATTR);
    for (const line of root.querySelectorAll(`.${LINE_CLASS}`)) {
        const parent = line.parentNode!;
        line.remove();
        parent.normalize();
    }
    for (const own of root.querySelectorAll(`.${OWN_CLASS}`)) own.replaceWith(...Array.from(own.childNodes));
    for (const name of [BLOCK_CLASS, FIGURE_CLASS, CODE_CLASS]) {
        for (const el of root.querySelectorAll(`.${name}`)) {
            el.classList.remove(name);
            if (el.classList.length === 0) el.removeAttribute('class');
        }
    }
    (window as unknown as HighlightApi).CSS?.highlights?.delete(HIGHLIGHT_NAME);
}

/** Choose the colors for a light or a dark page from its background. */
export function updateDiffColors(): void {
    document.documentElement.toggleAttribute(DARK_ATTR, toneOf(getComputedStyle(document.body).backgroundColor) === 'dark');
}

/**
 * Mark the changes of one side in the page, in place of the marks it has.
 *
 * @param root - Element holding the rendered document.
 * @param side - Side of the diff the page shows.
 * @param changes - Changes of that side.
 */
export function applyDiffMarks(root: Element, side: 'left' | 'right', changes: SideChanges): void {
    clearDiffMarks(root);
    if (!document.getElementById(STYLE_ID)) {
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = STYLE;
        document.head.appendChild(style);
    }
    document.documentElement.setAttribute(SIDE_ATTR, side);
    updateDiffColors();
    if (changes.changed.length === 0) return;

    const changedAt = new Map(changes.changed.map(change => [change.line, change]));
    /** The innermost block each line belongs to: a block comes after the blocks that hold it. */
    const owners = new Map<number, Element>();
    for (const el of root.querySelectorAll(`[${SOURCE_RANGE_ATTR}]`)) {
        const [start, end] = parseRange(el.getAttribute(SOURCE_RANGE_ATTR)!);
        for (let line = start; line < end; line++) owners.set(line, el);
    }
    const linesOf = new Map<Element, number[]>();
    for (const [line, el] of owners) {
        const lines = linesOf.get(el);
        if (lines) lines.push(line);
        else linesOf.set(el, [line]);
    }

    const words: Range[] = [];
    for (const [el, lines] of linesOf) {
        if (!lines.some(line => changedAt.has(line))) continue;
        lines.sort((a, b) => a - b);
        if (el.matches(DIAGRAM_SELECTOR)) { el.classList.add(FIGURE_CLASS); continue; }
        // The kind of an alert is in its title.
        const block = el.classList.contains('markdown-alert') ? el.querySelector('.markdown-alert-title') : el;
        if (!block || CONTAINER_TAGS.has(block.tagName)) continue;
        const code = block.querySelector(':scope > pre > code') ?? (block.tagName === 'PRE' ? block.querySelector('code') : null);
        if (code && !block.classList.contains('preview-frontmatter')) {
            // A fence has a line before its code.
            const [start] = parseRange(el.getAttribute(SOURCE_RANGE_ATTR)!);
            const ranges = markCodeLines(code, block.tagName === 'PRE' ? start : start + 1, changes, changedAt);
            if (ranges) { words.push(...ranges); continue; }
        }
        const target = block.tagName === 'LI' ? ownPartOf(block) : block;
        if (target.querySelector(PICTURE_SELECTOR) && !target.textContent!.trim()) { target.classList.add(FIGURE_CLASS); continue; }
        target.classList.add(BLOCK_CLASS);
        // A block without a counterpart is new or removed as a whole: the background says so.
        if (lines.every(line => !changes.lines[line]?.trim() || changedAt.get(line)?.words === null)) continue;
        words.push(...changedRanges(sourceTokens(lines, changes, changedAt), renderedTokens(textNodesOf(target))));
    }
    markHtmlBlocks(root, changedAt);

    const api = window as unknown as HighlightApi;
    if (words.length && api.CSS?.highlights && api.Highlight) api.CSS.highlights.set(HIGHLIGHT_NAME, new api.Highlight(...words));
}
