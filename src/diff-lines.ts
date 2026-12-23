/**
 * @module diff-lines
 * @description Line diff of the two sides of a Markdown diff shown in two Reading Views.
 *
 * - Which lines changed on each side, and the changed words of a line that has a counterpart
 * - Which line of one side corresponds to a line of the other, for the scroll sync
 *
 * Also bundled into the webview script, which finds the changed words in the rendered text
 * with the same tokens and the same sequence diff. No dependency on vscode or the DOM.
 */

/** Attribute with the source lines a rendered block spans (`start-end`, the end exclusive). */
export const SOURCE_RANGE_ATTR = 'data-source-range';

/** A changed line of one side. */
export interface ChangedLine {
    /** Line number (0-based). */
    line: number;
    /** Changed parts as [start, end) offsets in the line, or null for a line without a counterpart. */
    words: [number, number][] | null;
}

/** What one side of a diff shows as changed. */
export interface SideChanges {
    /** The lines of the side, without line breaks. */
    lines: string[];
    /** Changed lines in ascending order; blank lines are not reported. */
    changed: ChangedLine[];
}

/** Corresponding positions of the two sides: [left line, right line], both ascending. */
export type LineKnots = [number, number][];

/** Diff of the two sides. */
export interface LineDiff {
    left: SideChanges;
    right: SideChanges;
    knots: LineKnots;
}

/** A token of a line with its offsets. */
export interface Token {
    text: string;
    start: number;
    end: number;
}

/** Most edits the sequence diff looks for; sequences further apart are taken as wholly different. */
const MAX_EDITS = 1500;
/** Most line pairs compared for similarity in one changed region. */
const MAX_REGION_PAIRS = 10000;
/** Share of common tokens from which two lines are the same line, changed. */
const MIN_SIMILARITY = 0.5;

const WIDE = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}ー';
const TOKEN_RE = new RegExp(`[${WIDE}]|(?:(?![${WIDE}])[\\p{L}\\p{M}\\p{N}_])+|[^\\s]`, 'gu');

/**
 * Split text into words; scripts written without spaces give one token per character.
 * White space gives no token.
 *
 * @param text - Text to split.
 * @returns The tokens in order.
 */
export function tokenize(text: string): Token[] {
    const tokens: Token[] = [];
    for (const match of text.matchAll(TOKEN_RE)) {
        tokens.push({ text: match[0], start: match.index!, end: match.index! + match[0].length });
    }
    return tokens;
}

/**
 * Longest common subsequence of two sequences (Myers' O(ND) algorithm).
 *
 * @param a - First sequence.
 * @param b - Second sequence.
 * @returns Index pairs of the common elements in order. Past {@link MAX_EDITS} edits, only
 *   the common start and end.
 */
export function matchSequences(a: readonly string[], b: readonly string[]): [number, number][] {
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }

    const matches: [number, number][] = [];
    for (let i = 0; i < start; i++) matches.push([i, i]);
    for (const [i, j] of matchMiddle(a.slice(start, endA), b.slice(start, endB))) matches.push([i + start, j + start]);
    for (let i = endA, j = endB; i < a.length; i++, j++) matches.push([i, j]);
    return matches;
}

/** {@link matchSequences} for sequences without a common start or end. */
function matchMiddle(a: readonly string[], b: readonly string[]): [number, number][] {
    const n = a.length;
    const m = b.length;
    if (n === 0 || m === 0) return [];
    const max = Math.min(n + m, MAX_EDITS);
    const offset = max + 1;
    const furthest = new Int32Array(2 * max + 3);
    /** Per edit count: the furthest points before that step, for diagonals -d-1 to d+1. */
    const trace: Int32Array[] = [];
    for (let d = 0; d <= max; d++) {
        trace.push(furthest.slice(offset - d - 1, offset + d + 2));
        for (let k = -d; k <= d; k += 2) {
            const down = k === -d || (k !== d && furthest[offset + k - 1] < furthest[offset + k + 1]);
            let x = down ? furthest[offset + k + 1] : furthest[offset + k - 1] + 1;
            let y = x - k;
            while (x < n && y < m && a[x] === b[y]) { x++; y++; }
            furthest[offset + k] = x;
            if (x >= n && y >= m) return backtrack(trace, n, m);
        }
    }
    return [];
}

/** Walk the furthest points back from the end and collect the diagonal steps. */
function backtrack(trace: Int32Array[], n: number, m: number): [number, number][] {
    const matches: [number, number][] = [];
    let x = n;
    let y = m;
    for (let d = trace.length - 1; d >= 0; d--) {
        const row = trace[d];
        const at = (k: number): number => row[k + d + 1];
        const k = x - y;
        const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
        const previousK = down ? k + 1 : k - 1;
        const previousX = d === 0 ? 0 : at(previousK);
        const previousY = d === 0 ? 0 : previousX - previousK;
        while (x > previousX && y > previousY) { x--; y--; matches.push([x, y]); }
        x = previousX;
        y = previousY;
    }
    return matches.reverse();
}

/** Split a document into lines, without line breaks and a leading byte order mark. */
function splitLines(text: string): string[] {
    return text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
}

/** Whether a line has nothing but white space. */
function isBlank(line: string): boolean {
    return line.trim() === '';
}

/** Share of tokens two lines have in common, from 0 to 1. */
function similarity(a: Map<string, number>, b: Map<string, number>): number {
    let common = 0;
    let total = 0;
    for (const [token, count] of a) { common += Math.min(count, b.get(token) ?? 0); total += count; }
    for (const count of b.values()) total += count;
    return total === 0 ? 0 : 2 * common / total;
}

/** Number of times each token occurs in a line. */
function tokenCounts(line: string): Map<string, number> {
    const counts = new Map<string, number>();
    for (const { text } of tokenize(line)) counts.set(text, (counts.get(text) ?? 0) + 1);
    return counts;
}

/**
 * Pair the lines of a changed region that are the same line, changed: the pairs in order
 * with the largest total similarity.
 *
 * @param left - Lines of the left side in the region.
 * @param right - Lines of the right side in the region.
 * @returns Index pairs in the region.
 */
function pairSimilarLines(left: string[], right: string[]): [number, number][] {
    const n = left.length;
    const m = right.length;
    if (n === 0 || m === 0 || n * m > MAX_REGION_PAIRS) return [];
    const countsLeft = left.map(tokenCounts);
    const countsRight = right.map(tokenCounts);
    const width = m + 1;
    /** Similarity of each pair, 0 below the threshold. */
    const scores = new Float64Array(n * m);
    /** Best total from line i and line j on. */
    const best = new Float64Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            const score = similarity(countsLeft[i], countsRight[j]);
            scores[i * m + j] = score >= MIN_SIMILARITY ? score : 0;
            best[i * width + j] = Math.max(
                best[(i + 1) * width + j], best[i * width + j + 1],
                scores[i * m + j] + best[(i + 1) * width + j + 1],
            );
        }
    }
    const pairs: [number, number][] = [];
    for (let i = 0, j = 0; i < n && j < m;) {
        const score = scores[i * m + j];
        if (score > 0 && best[i * width + j] === score + best[(i + 1) * width + j + 1]) pairs.push([i++, j++]);
        else if (best[i * width + j] === best[(i + 1) * width + j]) i++;
        else j++;
    }
    return pairs;
}

/** The parts of a line whose tokens are not in `kept`, as [start, end) offsets. */
function changedParts(tokens: Token[], kept: Set<number>): [number, number][] {
    const parts: [number, number][] = [];
    tokens.forEach((token, index) => {
        if (kept.has(index)) return;
        if (index > 0 && !kept.has(index - 1)) parts[parts.length - 1][1] = token.end;
        else parts.push([token.start, token.end]);
    });
    return parts;
}

/** Common lines of the two sides grouped into the regions between them that changed. */
function changedRegions(left: string[], right: string[]): { regions: [number, number, number, number][]; matches: [number, number][] } {
    const matches = matchSequences(left, right);
    const regions: [number, number, number, number][] = [];
    let i = 0;
    let j = 0;
    for (const [a, b] of [...matches, [left.length, right.length]]) {
        if (a > i || b > j) {
            const last = regions[regions.length - 1];
            // Regions with only blank lines in between are one change: a blank line matches any other.
            if (last && left.slice(last[1], i).every(isBlank)) { last[1] = a; last[3] = b; }
            else regions.push([i, a, j, b]);
        }
        i = a + 1;
        j = b + 1;
    }
    return { regions, matches };
}

/**
 * Compare the two sides of a diff.
 *
 * @param leftText - Text before the change.
 * @param rightText - Text after the change.
 * @returns The changed lines of each side and the corresponding lines.
 */
export function diffLines(leftText: string, rightText: string): LineDiff {
    const left = splitLines(leftText);
    const right = splitLines(rightText);
    const changedLeft: ChangedLine[] = [];
    const changedRight: ChangedLine[] = [];
    const { regions, matches } = changedRegions(left, right);
    const pairs = matches.filter(([a]) => !regions.some(([start, end]) => a >= start && a < end));

    for (const [leftStart, leftEnd, rightStart, rightEnd] of regions) {
        const partnerOfLeft = new Map<number, number>();
        const partnerOfRight = new Map<number, number>();
        for (const [i, j] of pairSimilarLines(left.slice(leftStart, leftEnd), right.slice(rightStart, rightEnd))) {
            partnerOfLeft.set(leftStart + i, rightStart + j);
            partnerOfRight.set(rightStart + j, leftStart + i);
            pairs.push([leftStart + i, rightStart + j]);
        }
        const wordsOfRight = new Map<number, [number, number][]>();
        for (let line = leftStart; line < leftEnd; line++) {
            if (isBlank(left[line])) continue;
            const partner = partnerOfLeft.get(line);
            if (partner === undefined) { changedLeft.push({ line, words: null }); continue; }
            if (left[line] === right[partner]) continue;
            const a = tokenize(left[line]);
            const b = tokenize(right[partner]);
            const kept = matchSequences(a.map(t => t.text), b.map(t => t.text));
            changedLeft.push({ line, words: changedParts(a, new Set(kept.map(([i]) => i))) });
            wordsOfRight.set(partner, changedParts(b, new Set(kept.map(([, j]) => j))));
        }
        for (let line = rightStart; line < rightEnd; line++) {
            if (isBlank(right[line])) continue;
            if (!partnerOfRight.has(line)) changedRight.push({ line, words: null });
            else if (wordsOfRight.has(line)) changedRight.push({ line, words: wordsOfRight.get(line)! });
        }
    }

    const knots: LineKnots = [[0, 0]];
    for (const [a, b] of pairs.sort((x, y) => x[0] - y[0])) knots.push([a, b], [a + 1, b + 1]);
    knots.push([left.length, right.length]);
    return { left: { lines: left, changed: changedLeft }, right: { lines: right, changed: changedRight }, knots };
}

/**
 * The position on one side that corresponds to a position on the other.
 *
 * @param knots - Corresponding positions of the two sides.
 * @param line - Line, with the fraction within it.
 * @param from - Side `line` is on.
 * @returns The line on the other side, with the fraction.
 */
export function mapLine(knots: LineKnots, line: number, from: 'left' | 'right'): number {
    const own = from === 'left' ? 0 : 1;
    const other = 1 - own;
    const last = knots[knots.length - 1];
    if (line <= 0) return 0;
    if (line >= last[own]) return last[other];
    let low = 0;
    let high = knots.length - 1;
    while (high - low > 1) {
        const middle = (low + high) >> 1;
        if (knots[middle][own] <= line) low = middle;
        else high = middle;
    }
    const a = knots[low];
    const b = knots[high];
    return a[other] + (line - a[own]) / (b[own] - a[own]) * (b[other] - a[other]);
}
