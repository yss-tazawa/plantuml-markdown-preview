/**
 * @module find-query
 * @description Search conditions of the find bar and the pattern built from them (no DOM).
 *
 * Key behaviors:
 * - A pattern that could hang the page is refused before it runs: a regular expression
 *   cannot be interrupted once it backtracks
 * - Whole words are bounded by Unicode letters and digits, so they also work in languages
 *   for which `\b` never matches
 */

/** What the find bar searches for. */
export interface FindQuery {
    text: string;
    caseSensitive: boolean;
    regex: boolean;
    wholeWord: boolean;
}

/** The conditions of a find bar that has not been used. */
export const EMPTY_FIND_QUERY: FindQuery = { text: '', caseSensitive: false, regex: false, wholeWord: false };

/**
 * Whether two sets of conditions are the same.
 *
 * @param a - Conditions.
 * @param b - Conditions to compare with.
 */
export function sameFindQuery(a: FindQuery, b: FindQuery): boolean {
    return a.text === b.text && a.caseSensitive === b.caseSensitive && a.regex === b.regex && a.wholeWord === b.wholeWord;
}

/** Whether a value (from a message) is a set of conditions. */
export function isFindQuery(value: unknown): value is FindQuery {
    const query = value as Partial<FindQuery> | null | undefined;
    return typeof query?.text === 'string' && typeof query.caseSensitive === 'boolean' && typeof query.regex === 'boolean' && typeof query.wholeWord === 'boolean';
}

/** Why a pattern is not run; null when it can be. */
export type PatternProblem = 'too-long' | 'too-complex' | 'invalid' | null;

/** Longest regular expression, in UTF-16 units: the longer it is, the more ways it can backtrack. */
export const MAX_REGEX_LENGTH = 256;
/** Longest plain text, in UTF-16 units. */
export const MAX_TEXT_LENGTH = 1024;
/** Most matches shown; the count then ends with "+". */
export const MAX_MATCHES = 5000;
/** Where the search stops: one more than {@link MAX_MATCHES}, to tell "exactly" from "more". */
export const MATCH_SCAN_LIMIT = MAX_MATCHES + 1;

/** Mark the group the scan is in. */
function markGroup(stack: boolean[]): void {
    if (stack.length > 0) stack[stack.length - 1] = true;
}

/**
 * Look for a back reference, or a repeated group that itself holds a repetition or an
 * alternative (`(a+)+`, `(a|aa)*`): these can take exponential time. Some safe patterns
 * (`(foo|bar)+`) are refused as well.
 *
 * @param source - Source of the regular expression.
 */
function hasNestedQuantifier(source: string): boolean {
    // Per open group: whether it holds a repetition, and whether it holds an alternative.
    const quantified: boolean[] = [false];
    const branched: boolean[] = [false];
    let inClass = false;
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (ch === '\\') {
            const next = source[i + 1] ?? '';
            if (next >= '1' && next <= '9') return true;
            i++;
            // The braces of \p{L}, \P{L} and \u{1F600} are not a repetition.
            if ((next === 'p' || next === 'P' || next === 'u') && source[i + 1] === '{') {
                const close = source.indexOf('}', i + 1);
                if (close !== -1) i = close;
            }
            continue;
        }
        if (inClass) {
            if (ch === ']') inClass = false;
            continue;
        }
        if (ch === '[') {
            inClass = true;
        } else if (ch === '(') {
            quantified.push(false);
            branched.push(false);
            // The "?" of "(?:", "(?=" and the like repeats nothing.
            if (source[i + 1] === '?') i++;
        } else if (ch === ')') {
            const innerQuantified = quantified.pop() ?? false;
            const innerBranched = branched.pop() ?? false;
            // "?" after the group repeats it at most once, so it does not multiply the ways to match.
            const after = source[i + 1] ?? '';
            const repeated = after === '*' || after === '+' || after === '{';
            if (repeated && (innerQuantified || innerBranched)) return true;
            // Tell the group around it, or one more pair of parentheses would hide the repetition.
            if (repeated || innerQuantified || innerBranched) markGroup(quantified);
        } else if (ch === '|') {
            markGroup(branched);
        } else if (ch === '*' || ch === '+' || ch === '{' || ch === '?') {
            // Something that may be left out ("?") makes the length of the group vary, like a repetition.
            markGroup(quantified);
        }
    }
    return false;
}

/**
 * Decide whether the conditions can be run as they are.
 *
 * @param query - Conditions of the find bar.
 * @returns The problem to show, or null.
 */
export function patternProblem(query: FindQuery): PatternProblem {
    if (query.text === '') return null;
    if (query.text.length > (query.regex ? MAX_REGEX_LENGTH : MAX_TEXT_LENGTH)) return 'too-long';
    if (!query.regex) return null;
    if (hasNestedQuantifier(query.text)) return 'too-complex';
    try {
        new RegExp(query.text);
    } catch {
        return 'invalid';
    }
    return null;
}

/**
 * Step past a match of nothing. A pattern with the "u" flag that is told to start inside a surrogate pair starts at
 * the pair again, so a step of one would find the same place forever.
 *
 * @param pattern - The pattern that matched nothing.
 * @param text - The text it is run on.
 */
export function skipEmptyMatch(pattern: RegExp, text: string): void {
    pattern.lastIndex += (text.codePointAt(pattern.lastIndex) ?? 0) > 0xffff ? 2 : 1;
}

/**
 * Build the pattern to search with.
 *
 * @param query - Conditions of the find bar.
 * @returns A global pattern, or null for an empty text or a pattern that is not run.
 */
export function buildFindPattern(query: FindQuery): RegExp | null {
    if (!query.text || patternProblem(query) !== null) return null;
    const flags = query.caseSensitive ? 'g' : 'gi';
    const pattern = query.regex ? query.text : query.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try {
        if (!query.wholeWord) return new RegExp(pattern, flags);
        try {
            return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`, `${flags}u`);
        } catch {
            // A pattern the "u" flag does not accept.
            return new RegExp(`\\b(?:${pattern})\\b`, flags);
        }
    } catch {
        return null;
    }
}
