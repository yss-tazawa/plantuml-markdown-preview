/**
 * markdown-it rules that bring the rendering closer to GitHub (cmark-gfm):
 *
 * - strikethroughPlugin: `~text~` and `~~text~~` strikethrough with cmark-gfm pairing.
 * - autolinkPlugin: GFM autolinks (`http://`, `https://`, `www.`, e-mail, `mailto:` and `xmpp:`)
 *   with cmark-gfm's rules, in place of markdown-it's linkify.
 * - fileLinkPlugin: allows `file:` destinations, which markdown-it rejects, in links and images.
 * - listLooseClassPlugin: adds the `list-loose` class to lists whose items are separated
 *   by blank lines (loose lists); render time only, the token stream is unchanged.
 * - footnotePlugin: GFM footnotes (`[^label]` / `[^label]: text`) laid out as on GitHub.
 * - alertPlugin: GitHub alerts (`> [!NOTE]` etc.) on quotes at the top level of the document.
 * - tableScrollFramePlugin: puts each Markdown table in a table frame with a hidden scrollbar
 *   (render time only; see table-scroll-script.ts).
 * - frontMatterPlugin: the YAML front matter at the top of the document, rendered as a block of its
 *   own or not at all, instead of a horizontal rule, a setext heading and paragraphs.
 */

import type MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { TABLE_SCROLL_BAR_HTML, TABLE_SCROLL_FRAME_CLASS } from './table-scroll-script.js';

type Token = ReturnType<MarkdownIt['parse']>[number];
type RuleInline = Parameters<MarkdownIt['inline']['ruler']['at']>[1];
type StateInline = Parameters<RuleInline>[0];
type Delimiter = StateInline['delimiters'][number];

const TILDE = 0x7e;

/**
 * Inline rule: reads a run of `~`. A run of 1 or 2 becomes a delimiter; 3 or more stay text.
 *
 * @param state - Inline parse state.
 * @param silent - Validation-only mode.
 * @returns Whether the rule consumed input.
 */
const tokenize: RuleInline = (state, silent) => {
    const start = state.pos;
    if (silent || state.src.charCodeAt(start) !== TILDE) return false;
    const scanned = state.scanDelims(start, true);
    const length = scanned.length;
    if (length > 2 || !(scanned.can_open || scanned.can_close)) {
        // A run that cannot be a delimiter joins the surrounding text token.
        state.pending += '~'.repeat(length);
        state.pos += length;
        return true;
    }
    const token = state.push('text', '', 0);
    token.content = '~'.repeat(length);
    const delimiter: Delimiter = {
        marker: TILDE,
        length,
        token: state.tokens.length - 1,
        end: -1,
        open: scanned.can_open,
        close: scanned.can_close,
    };
    state.delimiters.push(delimiter);
    state.pos += length;
    return true;
};

/**
 * Pair delimiters (a port of markdown-it's balance_pairs plus the `~` run-length rule).
 * Closers are visited left to right and the nearest earlier opener is searched. A matched
 * range is skipped via `jumps`, so delimiters inside it are invisible to later closers
 * (as cmark discards them). For `~` with different run lengths the range is skipped the
 * same way but not paired: both stay text. The `~` rule is ported from cmark-gfm's
 * extensions/strikethrough.c (BSD-2-Clause, see third-party-licenses/cmark-gfm-LICENSE.txt).
 *
 * @param delimiters - Delimiter list of one inline state.
 */
function processDelimiters(delimiters: Delimiter[]): void {
    const openersBottom: Record<number, number[]> = {};
    const max = delimiters.length;
    if (!max) return;
    // Start of the run (same marker, adjacent tokens) the closer belongs to.
    let headerIdx = 0;
    let lastTokenIdx = -2;
    const jumps: number[] = [];
    for (let closerIdx = 0; closerIdx < max; closerIdx++) {
        const closer = delimiters[closerIdx]!;
        jumps.push(0);
        if (delimiters[headerIdx]!.marker !== closer.marker || lastTokenIdx !== closer.token - 1) headerIdx = closerIdx;
        lastTokenIdx = closer.token;
        closer.length = closer.length || 0;
        if (!closer.close) continue;
        openersBottom[closer.marker] ??= [-1, -1, -1, -1, -1, -1];
        const bottomKey = (closer.open ? 3 : 0) + (closer.length % 3);
        const minOpenerIdx = openersBottom[closer.marker]![bottomKey]!;
        let openerIdx = headerIdx - jumps[headerIdx]! - 1;
        let newMinOpenerIdx = openerIdx;
        for (; openerIdx > minOpenerIdx; openerIdx -= jumps[openerIdx]! + 1) {
            const opener = delimiters[openerIdx]!;
            if (opener.marker !== closer.marker) continue;
            if (!opener.open || opener.end >= 0) continue;
            // When either side can both open and close, a length sum that is a multiple of 3
            // does not pair (unless both lengths are multiples of 3).
            const oddMatch = (opener.close || closer.open) &&
                (opener.length + closer.length) % 3 === 0 &&
                (opener.length % 3 !== 0 || closer.length % 3 !== 0);
            if (oddMatch) continue;
            const lastJump = openerIdx > 0 && !delimiters[openerIdx - 1]!.open ? jumps[openerIdx - 1]! + 1 : 0;
            jumps[closerIdx] = closerIdx - openerIdx + lastJump;
            jumps[openerIdx] = lastJump;
            closer.open = false;
            opener.close = false;
            if (closer.marker === TILDE && opener.length !== closer.length) {
                // A `~` pair of different run lengths: both stay text.
                opener.open = false;
            } else {
                opener.end = closerIdx;
            }
            newMinOpenerIdx = -1;
            lastTokenIdx = -2;
            break;
        }
        if (newMinOpenerIdx !== -1) openersBottom[closer.marker]![bottomKey] = newMinOpenerIdx;
    }
}

/**
 * Inline post-processing rule replacing balance_pairs.
 *
 * @param state - Inline parse state.
 * @returns Always false (post-processing rule).
 */
const balancePairs = (state: StateInline): boolean => {
    processDelimiters(state.delimiters);
    for (const meta of state.tokens_meta) {
        if (meta?.delimiters) processDelimiters(meta.delimiters);
    }
    return false;
};

/**
 * Turn the tokens of paired `~` delimiters into s_open / s_close.
 *
 * @param state - Inline parse state.
 * @param delimiters - Delimiter list to process.
 */
function postProcess(state: StateInline, delimiters: Delimiter[]): void {
    for (const open of delimiters) {
        if (open.marker !== TILDE || open.end < 0) continue;
        const close = delimiters[open.end]!;
        const markup = '~'.repeat(open.length);
        for (const [index, type, nesting] of [[open.token, 's_open', 1], [close.token, 's_close', -1]] as const) {
            const token = state.tokens[index]!;
            token.type = type;
            token.tag = 's';
            token.nesting = nesting;
            token.markup = markup;
            token.content = '';
        }
    }
}

/**
 * Post-process rule that converts paired `~` delimiters into strikethrough tokens.
 *
 * @param state - Inline parse state.
 * @returns Always false (post-processing rule).
 */
const strikethroughPostProcess = (state: StateInline): boolean => {
    postProcess(state, state.delimiters);
    for (const meta of state.tokens_meta) {
        if (meta?.delimiters) postProcess(state, meta.delimiters);
    }
    return false;
};

/**
 * Replace markdown-it's strikethrough with GFM's rules (`~` and `~~`, equal run lengths only),
 * ported from cmark-gfm's extensions/strikethrough.c (BSD-2-Clause, see
 * third-party-licenses/cmark-gfm-LICENSE.txt).
 *
 * @param md - markdown-it instance.
 */
export function strikethroughPlugin(md: MarkdownIt): void {
    md.inline.ruler.at('strikethrough', tokenize);
    md.inline.ruler2.at('balance_pairs', balancePairs);
    md.inline.ruler2.at('strikethrough', strikethroughPostProcess);
}

/**
 * Number of characters GFM (cmark-gfm) removes from the end of an autolink `link`:
 * trailing `? ! . , : * _ ~ ' "`, an unbalanced `)`, and a trailing entity-like `&...;`.
 * Ported from `autolink_delim` of cmark-gfm's extensions/autolink.c (BSD-2-Clause, see
 * third-party-licenses/cmark-gfm-LICENSE.txt), and used for URLs, `www.` and e-mail addresses.
 *
 * @param link - Autolink text.
 * @returns Count of trailing characters to drop.
 */
function gfmTrailingTrim(link: string): number {
    let end = link.indexOf('<');
    if (end < 0) end = link.length;
    let opening = 0;
    let closing = 0;
    for (let i = 0; i < end; i++) {
        if (link[i] === '(') opening++;
        else if (link[i] === ')') closing++;
    }
    while (end > 0) {
        const c = link[end - 1]!;
        if (c === ')') {
            if (closing <= opening) break;
            closing--;
            end--;
        } else if ('?!.,:*_~\'"'.includes(c)) {
            end--;
        } else if (c === ';') {
            let start = end - 2;
            while (start > 0 && /[A-Za-z]/.test(link[start]!)) start--;
            end = start < end - 2 && link[start] === '&' ? start : end - 1;
        } else {
            break;
        }
    }
    return link.length - end;
}

// GFM autolinks, ported from cmark-gfm's extensions/autolink.c (BSD-2-Clause, see
// third-party-licenses/cmark-gfm-LICENSE.txt). As in cmark-gfm, URLs and `www.` are read by an
// inline rule while the text is parsed, and e-mail addresses afterwards in the joined text.

const ASTERISK = 0x2a;
const OPEN_PAREN = 0x28;
const DASH = 0x2d;
const DOT = 0x2e;
const BACKSLASH = 0x5c;
const UNDERSCORE = 0x5f;
const PLUS = 0x2b;
const COLON = 0x3a;
const SLASH = 0x2f;
const AT = 0x40;
const LESS_THAN = 0x3c;
const LOWER_W = 0x77;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;

/** Characters that end markdown-it's text rule (a copy of its isTerminatorChar). */
const TEXT_TERMINATORS = new Uint8Array(128);
for (const c of '\n!#$%&*+-:<=>@[\\]^_`{}~') TEXT_TERMINATORS[c.charCodeAt(0)] = 1;

/** Whether `code` is an ASCII letter (cmark's cmark_isalpha). */
function isAsciiAlpha(code: number): boolean {
    return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

/** Whether `code` is an ASCII letter or digit (cmark's cmark_isalnum). */
function isAsciiAlnum(code: number): boolean {
    return isAsciiAlpha(code) || (code >= 0x30 && code <= 0x39);
}

/** Whether `code` is ASCII whitespace (cmark's cmark_isspace). */
function isAsciiSpace(code: number): boolean {
    return code === 0x20 || (code >= 0x09 && code <= 0x0d);
}

/** Whether `code` may come right before `www.`: ASCII whitespace, `*`, `_`, `~` or `(`. */
function mayPrecedeWww(code: number): boolean {
    return isAsciiSpace(code) || code === ASTERISK || code === UNDERSCORE || code === TILDE || code === OPEN_PAREN;
}

/**
 * Whether a `www.` link may start at `pos`: `www.` in lowercase, at the start of the text or
 * after a character of {@link mayPrecedeWww}.
 *
 * @param src - Inline source.
 * @param pos - Position of the first `w`.
 * @param max - End of the source to read.
 * @returns True when a `www.` link may start at `pos`.
 */
function wwwMayStart(src: string, pos: number, max: number): boolean {
    return src.charCodeAt(pos) === LOWER_W
        && (pos === 0 || mayPrecedeWww(src.charCodeAt(pos - 1)))
        && max - pos >= 4 && src.startsWith('www.', pos);
}

/**
 * Inline rule replacing markdown-it's text rule: it also stops where a `www.` link may start, as
 * markdown-it reads the text between terminator characters in one go and would read past
 * `www.` after a space or `(` (cmark-gfm stops at every `w` for the same reason).
 *
 * @param state - Inline parse state.
 * @param silent - Validation-only mode.
 * @returns Whether the rule consumed input.
 */
const textTokenize: RuleInline = (state, silent) => {
    const src = state.src;
    const max = state.posMax;
    let pos = state.pos;
    while (pos < max) {
        const code = src.charCodeAt(pos);
        if ((code < 128 && TEXT_TERMINATORS[code]) || wwwMayStart(src, pos, max)) break;
        pos++;
    }
    if (pos === state.pos) return false;
    if (!silent) state.pending += src.slice(state.pos, pos);
    state.pos = pos;
    return true;
};

/**
 * Length of the host at `start` (cmark-gfm's `check_domain`): it ends at the first character that
 * is not a letter, a digit, `-`, `_` or `.` (a backslash skips the character after it), and is
 * rejected when one of its last two segments has `_`, unless it has more than 10 dots. As in
 * cmark-gfm, the first character is not read (the caller checked it) and nor is the last character
 * of the text. cmark-gfm reads bytes and stops at the second byte of a non-ASCII character, so a
 * non-ASCII character ends the host here; when the first character is not ASCII, nothing after it
 * is read (`http://例a_b.com` is a link, as on GitHub).
 *
 * @param src - Inline source.
 * @param start - Start of the host.
 * @param end - End of the text to read.
 * @param allowShort - Whether a host without a dot is accepted (URLs; `www.` needs a dot).
 * @returns The length read, or 0 when it is not a host.
 */
function checkDomain(src: string, start: number, end: number, allowShort: boolean): number {
    const size = end - start;
    let dots = 0;
    let underscoresBefore = 0;
    let underscores = 0;
    let i = 1;
    const firstIsAscii = src.charCodeAt(start) < 128;
    for (; firstIsAscii && i < size - 1; i++) {
        if (src.charCodeAt(start + i) === BACKSLASH && i < size - 2) i++;
        const code = src.charCodeAt(start + i);
        if (code === UNDERSCORE) {
            underscores++;
        } else if (code === DOT) {
            underscoresBefore = underscores;
            underscores = 0;
            dots++;
        } else if (code !== DASH && !isAsciiAlnum(code)) {
            break;
        }
    }
    if ((underscoresBefore > 0 || underscores > 0) && dots <= 10) return 0;
    return allowShort || dots > 0 ? i : 0;
}

/**
 * Whether the character at `pos` may be in a host (cmark-gfm's `is_valid_hostchar`): not
 * whitespace and not punctuation (ASCII punctuation or a Unicode punctuation character; Unicode
 * symbols such as emoji are host characters).
 *
 * @param state - Inline parse state.
 * @param pos - Position of the character.
 * @returns True for a host character.
 */
function isHostChar(state: StateInline, pos: number): boolean {
    const code = state.src.codePointAt(pos);
    if (code === undefined) return false;
    const utils = state.md.utils;
    return !utils.isWhiteSpace(code) && !utils.isMdAsciiPunct(code)
        && !(utils.lib.ucmicro as { P: RegExp }).P.test(String.fromCodePoint(code));
}

/**
 * End of an autolink whose host was read up to `pos`: the link goes on to ASCII whitespace or
 * `<`, and then loses its trailing characters by {@link gfmTrailingTrim}.
 *
 * @param src - Inline source.
 * @param from - Where the trailing characters are counted from.
 * @param pos - End of the host.
 * @param max - End of the text to read.
 * @returns The end of the link.
 */
function autolinkEnd(src: string, from: number, pos: number, max: number): number {
    let end = pos;
    while (end < max && !isAsciiSpace(src.charCodeAt(end)) && src.charCodeAt(end) !== LESS_THAN) end++;
    return end - gfmTrailingTrim(src.slice(from, end));
}

/** An autolink found in the inline source. */
interface FoundLink {
    /** Number of characters of the link before `state.pos` (the scheme, already read as text). */
    rewind: number;
    /** End of the link in the source. */
    end: number;
    /** Link text, as in the source. */
    text: string;
    /** Link target, before percent-encoding. */
    url: string;
    /** The token of a backslash and the first letter of the scheme (`\h`), when the scheme starts there. */
    escaped?: Token;
}

/**
 * A URL at the `://` at `state.pos` (cmark-gfm's `url_match`). The scheme is the run of ASCII
 * letters right before, at the end of the pending text (and the letter of a `\h` token right
 * before it), and must be `http` or `https` in any
 * case: cmark-gfm also links `ftp://`, GitHub does not.
 *
 * @param state - Inline parse state.
 * @returns The link, or null.
 */
function matchUrl(state: StateInline): FoundLink | null {
    const src = state.src;
    const pos = state.pos;
    const max = state.posMax;
    if (max - pos < 4 || src.charCodeAt(pos + 1) !== SLASH || src.charCodeAt(pos + 2) !== SLASH) return null;
    const pending = state.pending;
    let rewind = 0;
    // Only `http` and `https` are taken, so reading stops after 6 letters.
    while (rewind <= 5 && rewind < pending.length && isAsciiAlpha(pending.charCodeAt(pending.length - rewind - 1))) rewind++;
    // markdown-it reads a backslash and the letter after it (`\h`) as one token outside the pending
    // text; cmark-gfm reads that letter as part of the scheme (`\http://a.com` is a link,
    // `\xhttp://a.com` is not).
    const before = rewind === pending.length ? state.tokens[state.tokens.length - 1] : undefined;
    const escaped = before && before.type === 'text_special' && before.info === 'escape' && before.content.length === 2
        && before.content.charCodeAt(0) === BACKSLASH && isAsciiAlpha(before.content.charCodeAt(1)) ? before : undefined;
    const scheme = (escaped ? escaped.content[1] : '') + pending.slice(pending.length - rewind);
    if (scheme.length !== 4 && scheme.length !== 5) return null;
    const lower = scheme.toLowerCase();
    if (lower !== 'http' && lower !== 'https') return null;
    if (!isHostChar(state, pos + 3)) return null;
    const host = checkDomain(src, pos + 3, max, true);
    if (host === 0) return null;
    const end = autolinkEnd(src, pos, pos + 3 + host, max);
    const text = scheme + src.slice(pos, end);
    return { rewind, end, text, url: text, escaped };
}

/**
 * A `www.` link at `state.pos` (cmark-gfm's `www_match`); its target gets `http://`.
 *
 * @param state - Inline parse state.
 * @returns The link, or null.
 */
function matchWww(state: StateInline): FoundLink | null {
    const src = state.src;
    const pos = state.pos;
    const max = state.posMax;
    if (!wwwMayStart(src, pos, max)) return null;
    const host = checkDomain(src, pos, max, false);
    if (host === 0) return null;
    const end = autolinkEnd(src, pos, pos + host, max);
    if (end === pos) return null;
    const text = src.slice(pos, end);
    return { rewind: 0, end, text, url: `http://${text}` };
}

/** Per inline parse state, the `[` that became text and that no `]` has closed yet. */
const openBrackets = new WeakMap<StateInline, number>();

/**
 * Inline rule after all the others, so it sees only a `[` that starts no link or image and a `]`
 * that closes none: it counts them as cmark-gfm's bracket stack does (a `]` closes the last open
 * `[`), so that no URL or `www.` link is made while a `[` is open, as on GitHub (`[www.a.com]`,
 * `[ www.a.com`).
 *
 * @param state - Inline parse state.
 * @param silent - Validation-only mode.
 * @returns Whether the rule consumed input.
 */
const bracketTokenize: RuleInline = (state, silent) => {
    if (silent) return false;
    const code = state.src.charCodeAt(state.pos);
    const open = openBrackets.get(state) ?? 0;
    if (code === OPEN_BRACKET) openBrackets.set(state, open + 1);
    else if (code === CLOSE_BRACKET) openBrackets.set(state, Math.max(open - 1, 0));
    else return false;
    state.pending += state.src[state.pos];
    state.pos++;
    return true;
};

/** Characters mdurl.encode leaves as they are: its default set and `%`, which GitHub keeps too (`50%`). */
const HREF_KEEP = ";/?:@&=+$,-_.!~*'()#%";

/**
 * The link, text and close tokens of an autolink. The text is the source as is; the target is
 * percent-encoded as GitHub does (markdown-it's normalizeLink would also turn a non-ASCII host into
 * punycode, which GitHub does not: `www.例え.jp` links to `http://www.%E4%BE%8B%E3%81%88.jp`).
 *
 * @param md - markdown-it instance.
 * @param make - Creates a token, as `state.push` or `new state.Token` does.
 * @param url - Link target.
 * @param text - Link text.
 */
function autolinkTokens(md: MarkdownIt, make: (type: string, tag: string, nesting: Token['nesting']) => Token, url: string, text: string): void {
    const open = make('link_open', 'a', 1);
    open.attrs = [['href', md.utils.lib.mdurl.encode(url, HREF_KEEP)]];
    open.markup = 'linkify';
    open.info = 'auto';
    make('text', '', 0).content = text;
    const close = make('link_close', 'a', -1);
    close.markup = 'linkify';
    close.info = 'auto';
}

/**
 * Inline rule replacing markdown-it's linkify: a URL at `:` and a `www.` link at `w`. As in
 * cmark-gfm, nothing is linked in link text or while a `[` is open. Silent mode is only used to
 * skip over a link label (inside `[`), so nothing is linked there either, and the label still ends
 * at its `]`.
 *
 * @param state - Inline parse state.
 * @param silent - Validation-only mode.
 * @returns Whether the rule consumed input.
 */
const autolinkTokenize: RuleInline = (state, silent) => {
    const code = state.src.charCodeAt(state.pos);
    if (code !== COLON && code !== LOWER_W) return false;
    // linkLevel exists on markdown-it 14 states but is missing from the type definitions.
    if (silent || (state as StateInline & { linkLevel?: number }).linkLevel) return false;
    if ((openBrackets.get(state) ?? 0) > 0) return false;
    const link = code === COLON ? matchUrl(state) : matchWww(state);
    if (!link) return false;
    if (link.rewind > 0) state.pending = state.pending.slice(0, -link.rewind);
    autolinkTokens(state.md, (type, tag, nesting) => state.push(type, tag, nesting), link.url, link.text);
    if (link.escaped) link.escaped.content = '\\';
    state.pos = link.end;
    return true;
};

/**
 * Whether `protocol` (`mailto:` or `xmpp:`, in lowercase) ends right before `colonEnd` and is not
 * preceded by a letter or digit (cmark-gfm's `validate_protocol`).
 *
 * @param text - Text being read.
 * @param protocol - Protocol with its `:`.
 * @param colonEnd - Position after the `:`.
 * @param available - Number of characters that may be read before `colonEnd`.
 * @returns True when the protocol is there.
 */
function isProtocolBefore(text: string, protocol: string, colonEnd: number, available: number): boolean {
    const start = colonEnd - protocol.length;
    if (protocol.length > available || !text.startsWith(protocol, start)) return false;
    return protocol.length === available || !isAsciiAlnum(text.charCodeAt(start - 1));
}

/** An e-mail autolink found in a text. */
interface EmailLink {
    /** Start of the link in the text. */
    start: number;
    /** End of the link in the text. */
    end: number;
    /** Link target. */
    url: string;
}

/**
 * The e-mail autolinks of a text (cmark-gfm's `postprocess_text`). From each `@`, the link reaches
 * back over letters, digits and `.+-_`, and over a `:` that ends a lowercase `mailto:` or `xmpp:`
 * (then the target has no `mailto:` added). It goes on over letters, digits, `-`, `_`, a `.`
 * followed by a letter or digit, and `/` after `xmpp:`; it needs such a `.` and must end with a
 * letter or `.`, and then loses its trailing characters by {@link gfmTrailingTrim}. A second `@`
 * starts the search again from it, keeping what a protocol before the first one set, as
 * cmark-gfm does (`xmpp:a@b.com/c@d.e` links `c@d.e` to `c@d.e`).
 *
 * @param text - Text of a text token.
 * @returns The links, in order.
 */
function findEmails(text: string): EmailLink[] {
    const links: EmailLink[] = [];
    const length = text.length;
    let start = 0;
    let offset = 0;
    search: while (start + offset < length) {
        const at = text.indexOf('@', start + offset);
        if (at < 0) break;
        let autoMailto = true;
        let xmpp = false;
        let dots = 0;
        let maxRewind = at - start - offset;
        for (;;) {
            const atPos = start + offset + maxRewind;
            let rewind = 0;
            for (; rewind < maxRewind; rewind++) {
                const c = text.charCodeAt(atPos - rewind - 1);
                if (isAsciiAlnum(c) || c === DOT || c === PLUS || c === DASH || c === UNDERSCORE) continue;
                if (c === COLON) {
                    if (isProtocolBefore(text, 'mailto:', atPos - rewind, maxRewind - rewind)) {
                        autoMailto = false;
                        continue;
                    }
                    if (isProtocolBefore(text, 'xmpp:', atPos - rewind, maxRewind - rewind)) {
                        autoMailto = false;
                        xmpp = true;
                        continue;
                    }
                }
                break;
            }
            if (rewind === 0) {
                offset += maxRewind + 1;
                continue search;
            }
            let linkEnd = 1;
            let nextAt = false;
            for (; atPos + linkEnd < length; linkEnd++) {
                const c = text.charCodeAt(atPos + linkEnd);
                if (isAsciiAlnum(c)) continue;
                if (c === AT) {
                    nextAt = true;
                    break;
                }
                if (c === DOT && atPos + linkEnd + 1 < length && isAsciiAlnum(text.charCodeAt(atPos + linkEnd + 1))) dots++;
                else if (c === SLASH && xmpp) continue;
                else if (c !== DASH && c !== UNDERSCORE) break;
            }
            if (nextAt) {
                offset += maxRewind + 1;
                maxRewind = linkEnd - 1;
                continue;
            }
            const last = text.charCodeAt(atPos + linkEnd - 1);
            if (linkEnd < 2 || dots === 0 || (!isAsciiAlpha(last) && last !== DOT)) {
                offset += maxRewind + linkEnd;
                continue search;
            }
            linkEnd -= gfmTrailingTrim(text.slice(atPos, atPos + linkEnd));
            const linkStart = atPos - rewind;
            const end = atPos + linkEnd;
            const url = text.slice(linkStart, end);
            // GitHub's HTML filter removes a link whose scheme it does not allow, so a protocol
            // read past (`a.mailto:b@c.com`, scheme `a.mailto`) leaves the text alone.
            if (autoMailto) links.push({ start: linkStart, end, url: `mailto:${url}` });
            else if (!url.includes(':') || url.startsWith('mailto:') || url.startsWith('xmpp:')) links.push({ start: linkStart, end, url });
            start = end;
            offset = 0;
            continue search;
        }
    }
    return links;
}

/** Raw HTML that opens or closes a link, as markdown-it's core linkify reads it. */
const HTML_LINK_OPEN_RE = /^<a[>\s]/i;
const HTML_LINK_CLOSE_RE = /^<\/a\s*>/i;

/**
 * Core rule after text_join (so `a&#64;b.com` and `a\@b.com` are one text, as in cmark-gfm's
 * postprocess): links the e-mail addresses of {@link findEmails} in the text tokens of each inline
 * token, outside links and outside raw `<a>` elements.
 *
 * @param state - markdown-it core state.
 */
const emailAutolinkRule: RuleCore = (state) => {
    for (const block of state.tokens) {
        if (block.type !== 'inline' || !block.children) continue;
        const children = block.children;
        let result: Token[] | undefined;
        let linkLevel = 0;
        let htmlLinkLevel = 0;
        for (let i = 0; i < children.length; i++) {
            const token = children[i]!;
            if (token.type === 'link_open') linkLevel++;
            else if (token.type === 'link_close') linkLevel--;
            else if (token.type === 'html_inline') {
                if (HTML_LINK_OPEN_RE.test(token.content)) htmlLinkLevel++;
                else if (HTML_LINK_CLOSE_RE.test(token.content) && htmlLinkLevel > 0) htmlLinkLevel--;
            }
            const links = token.type === 'text' && linkLevel === 0 && htmlLinkLevel === 0 && token.content.includes('@')
                ? findEmails(token.content) : [];
            if (links.length === 0) {
                result?.push(token);
                continue;
            }
            result ??= children.slice(0, i);
            const nodes = result;
            let level = token.level;
            const make = (type: string, tag: string, nesting: Token['nesting']): Token => {
                const t = new state.Token(type, tag, nesting);
                if (nesting < 0) level--;
                t.level = level;
                if (nesting > 0) level++;
                nodes.push(t);
                return t;
            };
            let last = 0;
            for (const link of links) {
                if (link.start > last) make('text', '', 0).content = token.content.slice(last, link.start);
                autolinkTokens(state.md, make, link.url, token.content.slice(link.start, link.end));
                last = link.end;
            }
            if (last < token.content.length) make('text', '', 0).content = token.content.slice(last);
        }
        if (result) block.children = result;
    }
};

/**
 * GFM autolinks as cmark-gfm's autolink extension makes them, in place of markdown-it's linkify
 * (create the instance with `linkify: false`): a URL with `http://` or `https://`, a host starting
 * with a lowercase `www.` (any domain), an e-mail address, and `mailto:` and `xmpp:` addresses. A
 * bare domain (`example.com`, `other.md`), `ftp://` and `//` stay text. Ported from cmark-gfm's
 * extensions/autolink.c (BSD-2-Clause, see third-party-licenses/cmark-gfm-LICENSE.txt).
 *
 * @param md - markdown-it instance.
 */
export function autolinkPlugin(md: MarkdownIt): void {
    md.inline.ruler.at('text', textTokenize);
    md.inline.ruler.at('linkify', autolinkTokenize);
    md.inline.ruler.push('autolink_bracket', bracketTokenize);
    md.core.ruler.after('text_join', 'autolink_email', emailAutolinkRule);
}

/** Class added to lists whose items are separated by blank lines (loose lists). */
const LIST_LOOSE_CLASS = 'list-loose';

type RenderRule = NonNullable<MarkdownIt['renderer']['rules'][string]>;

/**
 * Whether the list opened at `tokens[idx]` is loose: the first item's direct paragraph is not hidden.
 *
 * @param tokens - Token stream.
 * @param idx - Index of the bullet_list_open / ordered_list_open token.
 * @returns True for a loose list.
 */
function listTokenLoose(tokens: Token[], idx: number): boolean {
    const level = tokens[idx]!.level;
    for (let i = idx + 1; i < tokens.length; i++) {
        const t = tokens[i]!;
        // Back at the same depth: the list closed.
        if (t.level <= level) return false;
        if (t.type === 'paragraph_open' && t.level === level + 2) return !t.hidden;
    }
    return false;
}

/**
 * Wrap the render rule `name` so loose lists get the `list-loose` class first.
 *
 * @param md - markdown-it instance.
 * @param name - Renderer rule name.
 */
function looseRule(md: MarkdownIt, name: string): void {
    const original = md.renderer.rules[name];
    const rule: RenderRule = (tokens, idx, options, env, self) => {
        const token = tokens[idx]!;
        const classes = (token.attrGet('class') ?? '').split(/\s+/);
        if (listTokenLoose(tokens, idx) && !classes.includes(LIST_LOOSE_CLASS)) token.attrJoin('class', LIST_LOOSE_CLASS);
        return original ? original(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
    };
    md.renderer.rules[name] = rule;
}

/**
 * Allow `file:` destinations in links and images. markdown-it rejects them along with
 * `javascript:`, `vbscript:` and most `data:` ones, which stay rejected.
 *
 * @param md - markdown-it instance.
 */
export function fileLinkPlugin(md: MarkdownIt): void {
    const base = md.validateLink.bind(md);
    md.validateLink = url => base(url) || /^file:/i.test(url);
}

/**
 * Register the loose-list class on bullet and ordered lists (render time only).
 *
 * @param md - markdown-it instance.
 */
export function listLooseClassPlugin(md: MarkdownIt): void {
    for (const name of ['bullet_list_open', 'ordered_list_open']) looseRule(md, name);
}

/**
 * Read GFM footnotes with markdown-it-footnote and render them as GitHub does: every
 * reference reads `[n]` (the plugin shows later references to the same footnote as
 * `[n:m]`; their anchor ids stay apart, so each back link still returns to its own
 * reference), and no rule is drawn above the footnote section (the section's top
 * border separates it, as on GitHub). Inline footnotes (`text^[note]`) are not GFM,
 * so they stay text as on GitHub.
 *
 * @param md - markdown-it instance.
 */
export function footnotePlugin(md: MarkdownIt): void {
    md.use(footnote);
    md.inline.ruler.disable('footnote_inline');
    md.renderer.rules.footnote_caption = (tokens, idx) => `[${Number(tokens[idx]!.meta.id) + 1}]`;
    md.renderer.rules.footnote_block_open = () => '<section class="footnotes">\n<ol class="footnotes-list">\n';
}

/** A GitHub alert type: its marker, the class key and title, and its Octicon. */
interface AlertKind {
    /** Marker inside `[!...]`, in uppercase (a marker matches in any case, as on GitHub). */
    marker: string;
    /** Lowercase key for the `markdown-alert-<key>` class. */
    key: string;
    /** Title shown in the alert's first line. */
    label: string;
    /** Octicon class name (`octicon-<name>`), as GitHub emits it. */
    icon: string;
    /** The 16px Octicon's `<path>` (@primer/octicons 19.11.0, MIT License), copied as is. */
    path: string;
}

/** The five GitHub alert types. */
const ALERT_KINDS: readonly AlertKind[] = [
    {
        marker: 'NOTE', key: 'note', label: 'Note', icon: 'info',
        path: '<path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path>',
    },
    {
        marker: 'TIP', key: 'tip', label: 'Tip', icon: 'light-bulb',
        path: '<path d="M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z"></path>',
    },
    {
        marker: 'IMPORTANT', key: 'important', label: 'Important', icon: 'report',
        path: '<path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path>',
    },
    {
        marker: 'WARNING', key: 'warning', label: 'Warning', icon: 'alert',
        path: '<path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path>',
    },
    {
        marker: 'CAUTION', key: 'caution', label: 'Caution', icon: 'stop',
        path: '<path d="M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path>',
    },
];

/**
 * A line that is only an alert marker, in any case (`[!note]` too), as on GitHub. Only ASCII
 * spaces and tabs after it, or one backslash (a hard break, so only when the paragraph goes on).
 */
const ALERT_MARKER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*|(\\))$/i;

type RuleCore = Parameters<MarkdownIt['core']['ruler']['after']>[2];

/**
 * The alert type of a quote whose first paragraph starts with `firstLine`: the line must be a
 * marker and nothing else, and something must follow the marker (a next line of the paragraph
 * or a block with content in the quote), as on GitHub.
 *
 * @param firstLine - Source of the paragraph's first line after the `>` and the ASCII spaces and
 *     tabs after it (a no-break space stays a character, as on GitHub).
 * @param linesFollow - Whether the paragraph has lines after the first.
 * @param blocksFollow - Whether the quote has blocks with content after its first paragraph.
 * @returns The alert type, or undefined for a plain quote.
 */
function alertKindOf(firstLine: string, linesFollow: boolean, blocksFollow: boolean): AlertKind | undefined {
    const match = ALERT_MARKER_RE.exec(firstLine);
    if (!match) return undefined;
    if (!linesFollow && (match[2] !== undefined || !blocksFollow)) return undefined;
    return ALERT_KINDS.find(kind => kind.marker === match[1]!.toUpperCase());
}

/**
 * Whether an HTML block counts as content of an alert. GitHub drops comments and does not count a
 * block that leaves no element (only a comment, or a comment and text after it).
 *
 * @param html - Source of the HTML block.
 */
function htmlCountsAsAlertBody(html: string): boolean {
    return /<[A-Za-z]/.test(html.replace(/<!--[\s\S]*?-->/g, ''));
}

/**
 * Whether the quote has a block with content directly in it between `from` and `close`.
 * Footnote definitions (still in place before the footnote core rule moves them) and HTML blocks
 * that leave no element do not count, as on GitHub; reference definitions leave no token.
 *
 * @param tokens - Token stream.
 * @param from - Index after the first paragraph.
 * @param close - Index of the quote's close.
 */
function hasBodyBlock(tokens: Token[], from: number, close: number): boolean {
    for (let j = from; j < close; j++) {
        const t = tokens[j]!;
        if (t.level !== 1 || t.nesting === -1) continue;
        if (t.type === 'footnote_reference_open') continue;
        if (t.type === 'html_block' && !htmlCountsAsAlertBody(t.content)) continue;
        return true;
    }
    return false;
}

/**
 * Core rule (between block and inline parsing) that turns a quote into an alert when it
 * is at the top level of the document and its first paragraph starts with a marker line.
 * Quotes in list items, quotes and footnotes stay quotes, as on GitHub.
 *
 * @param state - markdown-it core state.
 */
const alertRule: RuleCore = (state) => {
    const tokens = state.tokens;
    let lines: string[] | undefined;
    for (let i = 0; i < tokens.length; i++) {
        const open = tokens[i]!;
        // Quotes in other blocks have a level above 0.
        if (open.type !== 'blockquote_open' || open.level !== 0) continue;
        // The next top-level close is this quote's (quotes inside it close at a deeper level).
        let closeIdx = -1;
        for (let j = i + 1; j < tokens.length; j++) {
            if (tokens[j]!.type === 'blockquote_close' && tokens[j]!.level === 0) { closeIdx = j; break; }
        }
        if (closeIdx < 0) continue;
        const pOpen = tokens[i + 1];
        const inline = tokens[i + 2];
        if (pOpen?.type !== 'paragraph_open' || inline?.type !== 'inline') continue;
        // The paragraph's content is cut with trim(), which also drops no-break spaces, so the
        // first line is read from the source (a quote's first line always starts with `>`).
        if (!pOpen.map) continue;
        lines ??= state.src.split('\n');
        const firstLine = lines[pOpen.map[0]]!.replace(/^ {0,3}>[ \t]*/, '');
        const kind = alertKindOf(firstLine, pOpen.map[1] - pOpen.map[0] > 1, hasBodyBlock(tokens, i + 4, closeIdx));
        if (!kind) continue;
        open.tag = 'div';
        open.attrSet('class', `markdown-alert markdown-alert-${kind.key}`);
        tokens[closeIdx]!.tag = 'div';
        const title = new state.Token('html_block', '', 0);
        title.block = true;
        title.content = '<p class="markdown-alert-title">'
            + `<svg class="octicon octicon-${kind.icon} mr-2" viewBox="0 0 16 16" version="1.1" width="16" height="16" aria-hidden="true">`
            + `${kind.path}</svg>${kind.label}</p>\n`;
        tokens.splice(i + 1, 0, title);
        const nl = inline.content.indexOf('\n');
        if (nl < 0) {
            // A paragraph with only the marker (or lines that trim() empties) is dropped, so no
            // empty <p> is left (paragraph_open, inline, paragraph_close).
            tokens.splice(i + 2, 3);
        } else {
            // The marker line is cut off and the rest stays the first paragraph, starting one source line later.
            inline.content = inline.content.slice(nl + 1);
            pOpen.map[0] += 1;
            if (inline.map) inline.map[0] += 1;
        }
    }
};

/**
 * GitHub alerts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) in the
 * markup GitHub uses: `div.markdown-alert.markdown-alert-<type>` with a
 * `p.markdown-alert-title` holding the Octicon and the title. A marker line with other
 * text (`> [!NOTE] Title`) leaves a plain quote, as on GitHub; the marker's case does not matter.
 *
 * @param md - markdown-it instance.
 */
export function alertPlugin(md: MarkdownIt): void {
    md.core.ruler.after('block', 'github_alert', alertRule);
}

/**
 * Put each Markdown table in a table frame (`div.table-scroll-frame`): the table is its first child
 * and a hidden scrollbar (`div.table-scroll-bar`) its second, for the edge shadows and the scrollbar
 * held at the bottom of the view (table-scroll-script.ts). Render time only, so the token stream is
 * unchanged; raw HTML tables are left as they are.
 *
 * @param md - markdown-it instance.
 */
export function tableScrollFramePlugin(md: MarkdownIt): void {
    const tableOpen = md.renderer.rules.table_open;
    md.renderer.rules.table_open = (tokens, idx, options, env, self) =>
        `<div class="${TABLE_SCROLL_FRAME_CLASS}">\n`
        + (tableOpen ? tableOpen(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options));
    const tableClose = md.renderer.rules.table_close;
    md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
        (tableClose ? tableClose(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options))
        + `${TABLE_SCROLL_BAR_HTML}</div>\n`;
}

type RuleBlock = Parameters<MarkdownIt['block']['ruler']['before']>[2];

/** Fewest marker characters on the opening and closing lines of the front matter. */
const FRONT_MATTER_MIN_MARKERS = 3;

/** Render environment field read by the front matter renderer. */
export interface FrontMatterEnv {
    /** When true, the front matter is rendered; otherwise it renders nothing. */
    showFrontMatter?: boolean;
}

/**
 * Whether line `line` is made of at least three `ch` characters, with nothing but spaces or tabs after them.
 *
 * @param state - markdown-it block state.
 * @param line - Line number.
 * @param ch - Character code of the marker.
 * @returns True for a marker line.
 */
function isFrontMatterMarkerLine(state: Parameters<RuleBlock>[0], line: number, ch: number): boolean {
    const start = state.bMarks[line]! + state.tShift[line]!;
    const max = state.eMarks[line]!;
    let pos = start;
    while (pos < max && state.src.charCodeAt(pos) === ch) pos++;
    return pos - start >= FRONT_MATTER_MIN_MARKERS && state.skipSpaces(pos) >= max;
}

/**
 * Block rule that reads the YAML front matter at the top of the document into one `front_matter`
 * token: an opening line of three or more `-` on the first line, then the YAML, then a closing line
 * of `---` or `...`. Without a closing line the lines stay Markdown. A line indented by four or more
 * spaces does not close it. The token keeps the lines it spans, so the later blocks keep their own lines.
 *
 * @param state - markdown-it block state.
 * @param startLine - First line to read.
 * @param endLine - Line after the last one to read.
 * @param silent - When true, only report whether the rule matches.
 * @returns True when the front matter was read.
 */
const frontMatterRule: RuleBlock = (state, startLine, endLine, silent) => {
    // Only the first line of the document opens the front matter, outside a blockquote or a list, and only without indentation.
    if (startLine !== 0 || state.parentType !== 'root' || state.blkIndent !== 0 || state.tShift[startLine] !== 0) return false;
    if (state.src.charCodeAt(state.bMarks[startLine]!) !== DASH) return false;
    if (!isFrontMatterMarkerLine(state, startLine, DASH)) return false;
    if (silent) return true;

    let closeLine = -1;
    for (let line = startLine + 1; line < endLine; line++) {
        // A line indented by four or more spaces is code, not the closing line.
        if (state.sCount[line]! - state.blkIndent >= 4) continue;
        const ch = state.src.charCodeAt(state.bMarks[line]! + state.tShift[line]!);
        if ((ch === DASH || ch === DOT) && isFrontMatterMarkerLine(state, line, ch)) {
            closeLine = line;
            break;
        }
    }
    if (closeLine < 0) return false;

    const token = state.push('front_matter', '', 0);
    token.block = true;
    token.map = [startLine, closeLine + 1];
    token.meta = state.src.slice(state.bMarks[startLine + 1]!, state.bMarks[closeLine]!).replace(/\r?\n$/, '');
    state.line = closeLine + 1;
    return true;
};

/**
 * YAML front matter (`---` ... `---` at the top of the document), read as one block so that it is not
 * rendered as a horizontal rule, a setext heading and paragraphs. When `env.showFrontMatter` is true it
 * renders as `div.preview-frontmatter` holding the YAML as a `yaml` code block, with the token's
 * attributes (the source line, when the source map is on); otherwise it renders nothing.
 *
 * @param md - markdown-it instance.
 */
export function frontMatterPlugin(md: MarkdownIt): void {
    md.block.ruler.before('table', 'front_matter', frontMatterRule, {
        alt: ['paragraph', 'reference', 'blockquote', 'list'],
    });
    md.renderer.rules.front_matter = (tokens, idx, options, env, self) => {
        if (!(env as FrontMatterEnv | undefined)?.showFrontMatter) return '';
        const token = tokens[idx]!;
        const yaml = token.meta as string;
        // Highlight the YAML as a yaml fence; like markdown-it's fence rule, an empty result is escaped and a result
        // starting with `<pre` is used as is.
        const highlighted = options.highlight?.(yaml, 'yaml', '') || md.utils.escapeHtml(yaml);
        const pre = highlighted.startsWith('<pre')
            ? highlighted
            : `<pre><code class="language-yaml">${highlighted}</code></pre>`;
        return `<div class="preview-frontmatter"${self.renderAttrs(token)}>${pre}</div>\n`;
    };
}
