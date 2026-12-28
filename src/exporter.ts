/**
 * @module exporter
 * @description Markdown -> HTML rendering pipeline.
 *
 * Responsibilities:
 * - renderHtmlAsync: Markdown text -> full HTML document (export & preview, unified)
 *   - Pre-renders PlantUML blocks asynchronously (local or server) before md.render()
 *   - When options.sourceMap is true, adds data-source-line attributes for scroll sync
 * - exportToHtml: Markdown file -> .html file in the same directory
 * - getOrCreateMd: Cached markdown-it instance factory (with/without source map)
 * - buildHtml: Assemble <html> with theme CSS, CSP meta, and optional script
 *
 * Theme CSS is defined in src/themes/ and registered in PREVIEW_THEMES.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import url from 'url';
import crypto from 'crypto';
import { spawn } from 'child_process';
import http from 'http';
import MarkdownIt, { type Options as MarkdownItOptions } from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs' with { "resolution-mode": "import" };
import hljs from 'highlight.js/lib/core';
import { HLJS_ALIASES, HLJS_GRAMMAR_DEPS, HLJS_GRAMMAR_LOADERS } from './hljs-languages.js';
import { fenceLanguage, plantumlPlugin, type RenderEnv } from './renderer.js';
import * as vscode from 'vscode';
import { renderAllLocal } from './plantuml.js';
import { renderAllServer, MAX_LOCAL_SERVER_CONCURRENCY } from './plantuml-server.js';
import { getLocalServerUrl, waitForLocalServer, ensureLocalServerStarted, localServerUnavailableMessage, handleServerEvent } from './local-server.js';
import { escapeHtml, errorHtml, findLiveSourceDocument, rootFolderOf } from './utils.js';
import { copyImages, embedImages } from './export-images.js';
import { renderAllD2 } from './d2-renderer.js';
import { findBrowser } from './browser-finder.js';
import { exportOutputPath, fileNameWithoutExtension } from './markdown-files.js';
import { DEFAULT_PREVIEW_FONT_SIZE, MERMAID_LAYOUT_SET, MERMAID_THEME_SET, type Config, type PdfPaperSize, type PreviewTextWidth, type TableVerticalAlign, type TableWrap } from './config.js';
import { SOURCE_RANGE_ATTR } from './diff-lines.js';
import katexPlugin, { type MarkdownKatexOptions } from '@vscode/markdown-it-katex';
import taskLists from 'markdown-it-task-lists';
import { strikethroughPlugin, autolinkPlugin, imageAltPlugin, referenceLimitPlugin, mathRangePlugin, fileLinkPlugin, listLooseClassPlugin, footnotePlugin, alertPlugin, tableScrollFramePlugin, frontMatterPlugin } from './markdown-rules.js';
import { TABLE_SCROLL_FRAME_CLASS, TABLE_SCROLL_SCRIPT } from './table-scroll-script.js';
import { loadingOverlayHtml } from './loading-overlay.js';
import { PREVIEW_ZOOM_VAR, TEXT_COLUMN_SCRIPT_ID, textColumnInitScript } from './text-column.js';
import { shownScriptLoader } from './shown-script-loader.js';
import { mermaidLoadErrorLiteral, SHOW_MERMAID_LOAD_ERROR_SCRIPT } from './mermaid-load-error.js';
import { JUMP_TOP_GAP } from './webview/jump-top-gap.js';
import { FLOATING_BAR, FLOATING_BOX, floatingIconButtons, floatingToneRules } from './webview/floating-bar-style.js';
import { tocTreeStyle } from './toc-style.js';
import { pageToneAttribute } from './webview/page-tone.js';

// KaTeX plugin options. throwOnError:false renders invalid math as a katex-error
// display instead of throwing.
const KATEX_OPTIONS: MarkdownKatexOptions = {
    throwOnError: false,
};

import {
    githubLight, atomLight, oneLight, solarizedLight,
    vue, penPaperCoffee, coy, vs,
    githubDark, atomDark, oneDark, dracula, solarizedDark, monokai,
    vscodeLight2026, vscodeDark2026, followVscode,
} from './themes/index.js';
import { BODY_FONT, MONO_FONT } from './themes/base.js';

// -----------------------------------------------------------------------
// Preview theme definitions (each theme is in a separate src/themes/ file)
// -----------------------------------------------------------------------

/** Preview theme keys that follow the current VS Code color theme. */
export const VSCODE_THEME_KEYS = ['follow-vscode'] as const;

/** Light preview theme keys, ordered for display. */
export const LIGHT_THEME_KEYS = [
    'github-light', 'atom-light', 'one-light', 'solarized-light',
    'vue', 'pen-paper-coffee', 'coy', 'vs', 'vscode-light-2026',
] as const;

/** Dark preview theme keys, ordered for display. */
export const DARK_THEME_KEYS = [
    'github-dark', 'atom-dark', 'one-dark', 'dracula',
    'solarized-dark', 'monokai', 'vscode-dark-2026',
] as const;

/** Registry mapping theme key to its CSS string and background color. */
const PREVIEW_THEMES: Record<string, { css: string; bg: string }> = {
    'follow-vscode':     followVscode,
    'github-light':      githubLight,
    'atom-light':        atomLight,
    'one-light':         oneLight,
    'solarized-light':   solarizedLight,
    'vue':               vue,
    'pen-paper-coffee':  penPaperCoffee,
    'coy':               coy,
    'vs':                vs,
    'github-dark':       githubDark,
    'atom-dark':         atomDark,
    'one-dark':          oneDark,
    'dracula':           dracula,
    'solarized-dark':    solarizedDark,
    'monokai':           monokai,
    'vscode-light-2026': vscodeLight2026,
    'vscode-dark-2026':  vscodeDark2026,
};

/** Default theme used when the user's setting is invalid or missing. */
const DEFAULT_PREVIEW_THEME = 'github-light';

/**
 * Resolve the theme used when writing HTML or PDF outside VS Code.
 *
 * The `follow-vscode` theme reads VS Code's CSS variables, which an exported file does not
 * have, so it is replaced by the fixed VS Code 2026 theme matching the color theme
 * kind at export time (high contrast counts as its light or dark side).
 *
 * @param themeName - Configured preview theme key.
 * @param [kind] - Color theme kind; defaults to the active VS Code color theme.
 * @returns Theme key to export with.
 */
export function resolveExportTheme(themeName: string, kind?: vscode.ColorThemeKind): string {
    if (themeName !== 'follow-vscode') return themeName;
    const k = kind ?? vscode.window.activeColorTheme.kind;
    return k === vscode.ColorThemeKind.Light || k === vscode.ColorThemeKind.HighContrastLight
        ? 'vscode-light-2026'
        : 'vscode-dark-2026';
}

/** Grammars registered in highlight.js so far. */
const registeredGrammars = new Set<string>();

/**
 * The grammars a fence language needs: its own grammar first, then the ones it embeds
 * through subLanguage. The language is looked up case-insensitively and only among the
 * table's own keys (`constructor` and `__proto__` are not languages).
 *
 * @param lang - Language identifier from the fence info string.
 * @returns The grammar names, or null when the language is not in the table.
 */
export function grammarsFor(lang: string): readonly string[] | null {
    const key = lang.toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(HLJS_ALIASES, key)) return null;
    return HLJS_GRAMMAR_DEPS[HLJS_ALIASES[key]] ?? null;
}

/**
 * Load and register each grammar not registered yet.
 *
 * @param grammars - Grammar names from {@link grammarsFor}.
 * @throws When loading or registering a grammar fails.
 */
function registerGrammars(grammars: readonly string[]): void {
    for (const name of grammars) {
        if (registeredGrammars.has(name)) continue;
        hljs.registerLanguage(name, HLJS_GRAMMAR_LOADERS[name]());
        registeredGrammars.add(name);
    }
}

// -----------------------------------------------------------------------
// markdown-it instance cache (reused as long as jarPath + javaPath + dotPath stay the same)
// -----------------------------------------------------------------------

/** Composite key for the current markdown-it cache (jarPath + javaPath + dotPath + plantumlTheme). */
let mdCacheKey = '';
/** Cached markdown-it instance without source map core rule. */
let cachedMd: MarkdownIt | null = null;
/** Cached markdown-it instance with source map core rule. */
let cachedMdSourceMap: MarkdownIt | null = null;

/**
 * Shared markdown-it options used by all instances.
 *
 * - html: Allow raw HTML pass-through
 * - linkify: Off; autolinks are made as on GitHub by autolinkPlugin (see markdown-rules.ts)
 * - highlight: Syntax highlight via highlight.js (190+ languages)
 */
const MD_OPTIONS: MarkdownItOptions = {
    html: true,
    linkify: false,
    typographer: false,
    /**
     * Syntax-highlight a fenced code block using highlight.js.
     *
     * Returns highlighted HTML when the language is in the language table of
     * src/hljs-languages.ts, and otherwise (no language, an unknown one, or a failure
     * to load, register or run a grammar) the escaped code in the same wrapper, so every
     * code block gets the `.hljs` background and text color of the theme.
     * The grammars the language needs are loaded and registered on the first fence that
     * uses the language, so no grammars are loaded for a document without code blocks.
     *
     * @param str - Raw code block content to highlight.
     * @param lang - Language identifier from the fence info string (e.g. 'typescript', 'python').
     * @returns HTML wrapped in `<pre class="hljs"><code>`.
     */
    highlight(str, lang) {
        const grammars = lang ? grammarsFor(lang) : null;
        if (grammars) {
            try {
                registerGrammars(grammars);
                // highlight.js lets a later language take over an alias, so pass the grammar name from the table
                return `<pre class="hljs"><code class="language-${escapeHtml(lang)}">` +
                    hljs.highlight(str, { language: grammars[0], ignoreIllegals: true }).value +
                    '</code></pre>';
            } catch {
                // Fall through to the plain wrapper on a grammar or highlight.js failure
            }
        }
        const langClass = lang ? ` class="language-${escapeHtml(lang)}"` : '';
        return `<pre class="hljs"><code${langClass}>${escapeHtml(str)}</code></pre>`;
    }
};

/** Options for controlling HTML output features. */
export interface RenderOptions {
    /** When true, add data-source-line attributes for scroll sync. */
    sourceMap?: boolean;
    /** When true, render the YAML front matter (preview, Reading View and revision preview; exports never pass it). */
    showFrontMatter?: boolean;
    /** HTML string appended before </body> (e.g. scroll sync script). */
    scriptHtml?: string;
    /** CSP nonce for authorizing inline scripts. */
    cspNonce?: string;
    /** Webview CSP source for img-src directive. */
    cspSource?: string;
    /** HTML lang attribute value (e.g. 'en', 'ja'). Defaults to 'en'. */
    lang?: string;
    /** When true, add http: to CSP img-src to allow unencrypted image loading. */
    allowHttpImages?: boolean;
    /** Webview URI for mermaid.min.js (Webview preview only). */
    mermaidScriptUri?: string;
    /** Mermaid theme name (e.g. 'default', 'dark', 'forest'). */
    mermaidTheme?: string;
    /** Mermaid layout engine for diagrams that set none ('default' or 'elk'). */
    mermaidLayout?: string;
    /** Mermaid diagram scale ('auto' or '50%'–'100%'). */
    mermaidScale?: string;
    /** Maximum width of the HTML export body (e.g. '960px', '1200px'). */
    htmlMaxWidth?: string;
    /** HTML export body alignment ('center' or 'left'). */
    htmlAlignment?: string;
    /** Tooltip for "Go to top" nav button (preview only). */
    navTopTitle?: string;
    /** Tooltip for "Go to bottom" nav button (preview only). */
    navBottomTitle?: string;
    /** Tooltip for "Reload" nav button (preview only). */
    navReloadTitle?: string;
    /** Tooltip for "TOC" nav button (preview only). */
    navTocTitle?: string;
    /** When true, override scales to auto and apply 100% fit-to-width layout. When a number, apply max-width in pixels. */
    fitToWidth?: boolean | number;
    /** Alignment when fitToWidth is a number. 'center' (default) or 'left'. */
    fitToWidthAlign?: 'center' | 'left';
    /**
     * How wide tables wrap (HTML export only; unset keeps the theme's `words`). `characters` breaks CJK text
     * between characters again, so wide tables narrow to the body width. `none` never wraps cell text (only
     * `<br>` breaks lines) and lets tables grow past the body to the right, up to the window, then scroll.
     */
    tableWrap?: TableWrap;
    /** KaTeX CSS <style> block to inject into <head> (already includes @font-face with resolved URIs). */
    katexCssHtml?: string;
    /** When true, relax CSP font-src from 'none' to cspSource for KaTeX fonts. */
    enableMath?: boolean;
    /** When true, add style="visibility:hidden" to <body> for scroll-restore without flash. */
    hideBodyInitially?: boolean;
    /** When set, the page starts under the loading overlay with this text, shown before its scripts load. */
    loadingText?: string;
    /** Preview zoom (%) applied as CSS `zoom` on #preview-content (preview, Reading View and revision preview; exports never pass it). */
    previewZoom?: number;
    /** Text width setting; the page starts in its column (preview, Reading View and revision preview; exports never pass it). */
    previewTextWidth?: PreviewTextWidth;
    /** When false, the page starts with its navigation buttons hidden (preview, Reading View and revision preview). */
    showNavButtons?: boolean;
    /** When true, the page may be a side of a diff, which has no scrollbar: it leaves the scrollbar out of sight until it is told (diff-views.ts). */
    mayBeInDiff?: boolean;
    /** VS Code's `workbench.fontAliasing`, which the text follows (preview, Reading View and revision preview; exports never pass it and smooth the text). */
    fontAliasing?: string;
    /** When true, a font family list that is not the default gets the default list after it, so the page still shows a usual font on a PC without the font (HTML and PDF export; the preview, Reading View and revision preview use the list alone). */
    fontFallback?: boolean;
    /** Text the width badge shows for full width (preview, Reading View and revision preview). */
    textWidthFullLabel?: string;
    /**
     * When true, a page with a table frame gets TABLE_SCROLL_SCRIPT before `</body>`: with the nonce in a
     * Webview, allowed by its hash in the CSP otherwise (HTML export). The preview, the Reading View and the
     * revision preview run the same rules in their own script, and PDF export leaves it out.
     */
    tableScrollScript?: boolean;
}

/**
 * Invalidate the markdown-it cache when path or theme settings change.
 *
 * Compares a composite key of plantumlJarPath, javaPath, dotPath, plantumlTheme,
 * renderMode, and plantumlServerUrl. When the key differs from the cached one,
 * both markdown-it instances (with and without source map) are discarded.
 *
 * @param config - Current configuration to check against the cache.
 */
function invalidateMdCache(config: Config): void {
    const key = [
        config.plantumlJarPath,
        config.javaPath,
        config.dotPath,
        config.plantumlTheme || 'default',
        config.renderMode || 'local-server',
        config.plantumlServerUrl || '',
        config.enableMath ? '1' : '0',
    ].join('\0');
    if (mdCacheKey !== key) {
        mdCacheKey = key;
        cachedMd = null;
        cachedMdSourceMap = null;
    }
}

/**
 * Write the lines a block spans into the output of the renderers that ignore a token's
 * attributes: a math block gets the attribute, and raw HTML, which may hold any part of an
 * element, is put between two comments.
 *
 * @param md - markdown-it instance with the source_map core rule.
 */
function addRangesToRawBlocks(md: MarkdownIt): void {
    for (const name of ['math_block', 'math_inline_block', 'math_inline_bare_block']) {
        const render = md.renderer.rules[name];
        if (!render) continue;
        md.renderer.rules[name] = (tokens, idx, options, env, self) => {
            const range = tokens[idx].attrGet(SOURCE_RANGE_ATTR);
            const html = render(tokens, idx, options, env, self);
            return range ? html.replace(/^<p /, `<p ${SOURCE_RANGE_ATTR}="${range}" `) : html;
        };
    }
    const renderHtmlBlock = md.renderer.rules.html_block!;
    md.renderer.rules.html_block = (tokens, idx, options, env, self) => {
        const range = tokens[idx].attrGet(SOURCE_RANGE_ATTR);
        const html = renderHtmlBlock(tokens, idx, options, env, self);
        return range ? `<!--${SOURCE_RANGE_ATTR}=${range}-->${html}<!--/${SOURCE_RANGE_ATTR}-->` : html;
    };
}

/**
 * The text a heading shows, which its id is made from as on GitHub: the text of a link without its URL,
 * and neither the alt text of an image nor a line break.
 *
 * @param children - Inline tokens of the heading.
 * @returns The text.
 */
function headingIdText(children: readonly Token[]): string {
    return children.map(({ type, content }) => type === 'image' || type === 'html_inline' ? '' : content).join('');
}

/**
 * Return a markdown-it instance with highlight.js and plantumlPlugin applied.
 *
 * When withSourceMap is true, a core rule (`source_map`) is added to attach
 * `data-source-line` attributes to block-level opening tokens and store
 * line numbers in `token.meta.sourceLine` for fence tokens.
 * Cached instances are reused for the same path/theme settings, and recreated when the
 * cache is empty or was discarded by {@link invalidateMdCache}.
 *
 * @param config - Configuration used for PlantUML rendering.
 * @param [withSourceMap] - Whether to enable the source_map core rule.
 * @returns Configured markdown-it instance (possibly cached).
 */
function getOrCreateMd(config: Config, withSourceMap?: boolean): MarkdownIt {
    invalidateMdCache(config);

    if (withSourceMap) {
        if (cachedMdSourceMap) return cachedMdSourceMap;
    } else {
        if (cachedMd) return cachedMd;
    }

    const md = new MarkdownIt(MD_OPTIONS);
    // GitHub-style autolinks, `~`/`~~` strikethrough, footnotes and loose-list class (see markdown-rules.ts).
    md.use(autolinkPlugin);
    md.use(imageAltPlugin);
    md.use(referenceLimitPlugin);
    md.use(fileLinkPlugin);
    md.use(strikethroughPlugin);
    // GFM task lists as read-only checkboxes: enabled: false keeps the `disabled` attribute,
    // since the preview never edits the document.
    md.use(taskLists, { enabled: false, label: false });
    md.use(footnotePlugin);
    md.use(listLooseClassPlugin);
    plantumlPlugin(md, config);
    if (config.enableMath) {
        md.use(katexPlugin, KATEX_OPTIONS);
        md.use(mathRangePlugin);
    }
    // GitHub-style alerts (> [!NOTE] etc.). Emits the same markup GitHub uses
    // (div.markdown-alert + p.markdown-alert-title); styled per theme in themes/base.ts.
    md.use(alertPlugin);
    // Markdown tables in a table frame with a hidden scrollbar, for the edge shadows and the
    // scrollbar held at the bottom of the view (see table-scroll-script.ts).
    md.use(tableScrollFramePlugin);
    // YAML front matter at the top of the document, shown only when RenderOptions.showFrontMatter is true
    // and highlighted as a yaml code block (see markdown-rules.ts).
    md.use(frontMatterPlugin);

    /**
     * Indented code block renderer: the same `<pre class="hljs"><code>` wrapper the
     * highlight option gives fenced blocks, so both take the theme's code block colors.
     *
     * @param tokens - Full token array from the markdown-it parse.
     * @param idx - Index of the current code_block token.
     * @returns HTML string for the code block.
     */
    md.renderer.rules.code_block = function (tokens, idx) {
        return `<pre class="hljs"${md.renderer.renderAttrs(tokens[idx])}><code>${escapeHtml(tokens[idx].content)}</code></pre>\n`;
    };

    // Add id attributes to headings so that anchor links (#section-name) work
    // in both the preview panel and HTML export.
    /**
     * Core rule that adds id attributes to heading tokens for anchor link navigation.
     *
     * Generates the slugs GitHub does from heading text: each space becomes a hyphen, and
     * hyphens next to each other or at the ends stay (`A & B` is `a--b`). When duplicate slugs occur,
     * appends a numeric suffix (e.g. `introduction-1`, `introduction-2`) to ensure
     * each id is unique within the document, also when a heading is written `introduction-1`.
     *
     * @param state - markdown-it core state containing the token stream.
     */
    md.core.ruler.push('heading_ids', function (state) {
        const slugCount = new Map<string, number>();
        const usedIds = new Set<string>();
        for (let i = 0; i < state.tokens.length; i++) {
            const token = state.tokens[i];
            if (token.type === 'heading_open') {
                const inline = state.tokens[i + 1];
                if (inline && inline.type === 'inline' && inline.content) {
                    const slug = headingIdText(inline.children ?? [])
                        .toLowerCase()
                        .replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\- ]/gu, '')
                        .replace(/ /g, '-');
                    if (slug) {
                        let count = slugCount.get(slug) ?? 0;
                        let id = count === 0 ? slug : `${slug}-${count}`;
                        while (usedIds.has(id)) id = `${slug}-${++count}`;
                        slugCount.set(slug, count + 1);
                        usedIds.add(id);
                        token.attrSet('id', id);
                    }
                }
            }
        }
    });

    if (withSourceMap) {
        /**
         * Core rule that attaches data-source-line attributes to block-level tokens.
         *
         * For opening tokens (nesting === 1), sets the `data-source-line` HTML attribute
         * directly on the token. For fence tokens (nesting === 0), stores the line number
         * in `token.meta.sourceLine` so the renderer can wrap the output with the attribute.
         * Tokens inside the footnote section get no line: markdown-it-footnote moves the
         * definitions to the end of the document, and their lines would pin every later
         * line to the end in scroll sync.
         * Every block, in the footnote section too, also gets the lines it spans as
         * `data-source-range` (`start-end`, the end exclusive), from which a diff marks the
         * changed blocks (diff-marks.ts).
         *
         * @param state - markdown-it core state containing the token stream.
         */
        md.core.ruler.push('source_map', function (state) {
            let inFootnotes = false;
            for (const token of state.tokens) {
                if (token.type === 'footnote_block_open') inFootnotes = true;
                else if (token.type === 'footnote_block_close') inFootnotes = false;
                if (!token.map || token.map.length < 2) continue;
                if (!inFootnotes) {
                    if (token.nesting === 1) {
                        token.attrSet('data-source-line', String(token.map[0]));
                    } else if (token.nesting === 0 && token.type === 'fence') {
                        token.meta = token.meta || {};
                        token.meta.sourceLine = token.map[0];
                        token.meta.sourceLineEnd = token.map[1];
                    } else if (token.nesting === 0 && (token.type === 'hr' || token.type === 'front_matter')) {
                        token.attrSet('data-source-line', String(token.map[0]));
                    }
                }
                if (token.nesting < 0 || token.type === 'inline') continue;
                const range = `${token.map[0]}-${token.map[1]}`;
                if (token.type === 'fence') token.meta = { ...token.meta, sourceRange: range };
                else token.attrSet(SOURCE_RANGE_ATTR, range);
            }
        });
        addRangesToRawBlocks(md);
        cachedMdSourceMap = md;
    } else {
        cachedMd = md;
    }

    return md;
}

/**
 * Render Markdown to body HTML — async variant.
 *
 * Pre-renders all PlantUML blocks asynchronously (local or server mode)
 * before passing them to md.render() via env.preRenderedSvgs, so the
 * synchronous fence rule never needs to call spawnSync.
 *
 * - Server mode: renders all blocks in parallel via PlantUML server.
 * - Local mode: renders blocks sequentially via async spawn to avoid
 *   blocking the extension host event loop.
 *
 * @param source - Raw Markdown text.
 * @param config - PlantUML and theme configuration.
 * @param options - Optional flags for source map, script injection, and CSP.
 * @param signal - Optional AbortSignal to cancel in-flight rendering processes.
 * @returns Object with bodyHtml (rendered HTML string), hasMermaid flag and hasTableScrollFrame flag.
 */
export async function renderBodyAsync(
    source: string, config: Config, options?: RenderOptions, signal?: AbortSignal
): Promise<{ bodyHtml: string; hasMermaid: boolean; hasTableScrollFrame: boolean }> {
    // fs.readFile and git show keep a leading BOM, which would stop the front matter at the top from being read.
    if (source.charCodeAt(0) === 0xFEFF) source = source.slice(1);
    const { plantuml: blocks, d2: d2Blocks } = readSourceDiagrams(source, config);
    let preRenderedSvgs: Map<string, string> | undefined;

    if (blocks.length > 0) {
        if (config.renderMode === 'local-server') {
            // In lazy mode this render request is the first-start trigger (idempotent).
            ensureLocalServerStarted(config);
            await waitForLocalServer();
            const localUrl = getLocalServerUrl();
            if (localUrl) {
                const serverConfig = { ...config, plantumlServerUrl: localUrl };
                preRenderedSvgs = await renderAllServer(blocks, serverConfig, signal, MAX_LOCAL_SERVER_CONCURRENCY);
            } else {
                const msg = errorHtml(localServerUnavailableMessage(config));
                preRenderedSvgs = new Map(blocks.map(b => [b.trim(), msg]));
            }
        } else if (config.renderMode === 'server' && config.plantumlServerUrl) {
            preRenderedSvgs = await renderAllServer(blocks, config, signal);
        } else {
            preRenderedSvgs = await renderAllLocal(blocks, config, signal);
        }
    }

    // --- D2 pre-rendering ---
    let preRenderedD2Svgs: Map<string, string> | undefined;
    if (d2Blocks.length > 0 && !signal?.aborted) {
        preRenderedD2Svgs = await renderAllD2(d2Blocks, config, signal);
    }

    // If the signal fired during async rendering the preRenderedSvgs map may be
    // incomplete.  Proceeding to md.render() would cause the fence rule to fall
    // back to synchronous renderToSvg (spawnSync), freezing the extension host.
    if (signal?.aborted) return { bodyHtml: '', hasMermaid: false, hasTableScrollFrame: false };

    const md = getOrCreateMd(config, options?.sourceMap);
    const env: RenderEnv = { preRenderedSvgs, preRenderedD2Svgs, plantumlScale: config.plantumlScale, d2Scale: config.d2Scale, showFrontMatter: options?.showFrontMatter };
    const bodyHtml = md.render(source, env);
    return { bodyHtml, hasMermaid: bodyHtml.includes('mermaid-diagram'), hasTableScrollFrame: bodyHtml.includes(TABLE_SCROLL_FRAME_CLASS) };
}

/** A heading of a Markdown source. */
export interface SourceHeading {
    /** The id the page gives it. */
    id: string;
    text: string;
    level: number;
    /** 0-based line it starts at. */
    line: number;
}

/**
 * Read the headings of a Markdown source with the rules of the preview, without rendering it.
 *
 * @param source - Raw Markdown text.
 * @param config - Current extension settings.
 * @returns The headings in the order of the page. Headings written in HTML are not among them.
 */
export function readSourceHeadings(source: string, config: Config): SourceHeading[] {
    const headings: SourceHeading[] = [];
    const tokens = getOrCreateMd(config, true).parse(source, {});
    tokens.forEach((token, i) => {
        if (token.type !== 'heading_open') return;
        const text = (tokens[i + 1]?.children ?? []).map(({ type, content }) =>
            type === 'softbreak' || type === 'hardbreak' ? ' ' : type === 'image' || type === 'html_inline' ? '' : content).join('');
        headings.push({ id: token.attrGet('id') ?? `toc-heading-${headings.length}`, text: text.trim(), level: Number(token.tag[1]), line: token.map?.[0] ?? 0 });
    });
    return headings;
}

/**
 * Read where the top-level blocks of a Markdown source are, without rendering it.
 *
 * @param source - Raw Markdown text.
 * @param config - Current extension settings.
 * @returns First line and line after the last one of each block, 0-based.
 */
export function readSourceBlocks(source: string, config: Config): [number, number][] {
    return getOrCreateMd(config, true).parse(source, {}).flatMap(({ level, map }) => level === 0 && map ? [map] : []);
}

/** The diagrams of a Markdown source, each kind in the order of the page. */
export interface SourceDiagrams {
    readonly plantuml: string[];
    readonly mermaid: string[];
    readonly d2: string[];
    /** The source with the lines inside the diagrams left empty, so it also changes with their number. */
    readonly rest: string;
}

/** Matches in a source that may have a diagram, also with any space before the language (a full-width one too) and with a character reference in it; one that does not match has none. */
const DIAGRAM_FENCE_RE = /(?:```|~~~)[^\S\n]*(?:plantuml|mermaid|d2|[^\s`]*&)/i;

/** The diagrams read last, with what they were read from. */
let lastSourceDiagrams: { md: MarkdownIt; source: string; diagrams: SourceDiagrams } | null = null;

/**
 * Make the relative links of a page absolute, from the folder of the document. A PDF is printed from a
 * temporary file, which its links would otherwise be taken from.
 *
 * @param html - The page.
 * @param folder - Folder of the document.
 * @param rootFolder - Folder a link starting with `/` is taken from.
 * @returns The page with `file:` links; links to a place in the page and those with a scheme stay.
 */
export function linkFromFolder(html: string, folder: string, rootFolder: string | undefined): string {
    return html.replace(/(<a\s[^>]*?(?<=\s)href=)(["'])(?!#|\/\/|[a-z][a-z\d+.-]*:|\2)(.*?)\2/gi, (whole, start: string, quote: string, href: string) => {
        const base = href.startsWith('/') ? rootFolder : folder;
        if (base === undefined) return whole;
        try {
            return start + quote + new URL(href.replace(/^\/+/, ''), url.pathToFileURL(base + path.sep)).href + quote;
        } catch {
            return whole;
        }
    });
}

/**
 * Read the diagrams of a Markdown source with the rules of the preview, without rendering it: the
 * code blocks the page draws as diagrams, wherever they are (a list, a quote, a footnote), and no
 * example inside another code block.
 *
 * @param source - Raw Markdown text.
 * @param config - Current extension settings.
 * @returns The diagrams, each text as the renderer gets it.
 */
export function readSourceDiagrams(source: string, config: Config): SourceDiagrams {
    if (source.charCodeAt(0) === 0xFEFF) source = source.slice(1);
    if (!DIAGRAM_FENCE_RE.test(source)) return { plantuml: [], mermaid: [], d2: [], rest: source };
    const md = getOrCreateMd(config, true);
    if (lastSourceDiagrams?.md === md && lastSourceDiagrams.source === source) return lastSourceDiagrams.diagrams;
    const diagramsOf = { plantuml: [] as string[], mermaid: [] as string[], d2: [] as string[] };
    const found = new Map<string, string[]>(Object.entries(diagramsOf));
    const lines = source.split(/\r\n?|\n/);
    for (const { type, info, content, map } of md.parse(source, {})) {
        const blocks = type === 'fence' ? found.get(fenceLanguage(md, info)) : undefined;
        if (!blocks) continue;
        blocks.push(content);
        if (map) lines.fill('', map[0] + 1, map[1]);
    }
    const diagrams = { ...diagramsOf, rest: lines.join('\n') };
    lastSourceDiagrams = { md, source, diagrams };
    return diagrams;
}

/**
 * Report an export of a document with PlantUML diagrams to the local server as an
 * event ({@link handleServerEvent}), before its render: a server that stopped
 * retrying starts again, and the render waits for that start.
 *
 * @param source - Markdown text being exported.
 * @param config - Current extension settings.
 */
export function handleExportEvent(source: string, config: Config): void {
    if (readSourceDiagrams(source, config).plantuml.length > 0) handleServerEvent(config, { checkJava: true });
}

/**
 * Render Markdown source to a complete HTML document.
 *
 * Combines {@link renderBodyAsync} and {@link buildHtml} to produce a
 * standalone `<!DOCTYPE html>` page suitable for preview or export.
 *
 * @param source - Raw Markdown text.
 * @param title - Document title for the `<title>` tag.
 * @param config - PlantUML and theme configuration.
 * @param options - Optional flags for source map, script injection, CSP, and Mermaid.
 * @param signal - Optional AbortSignal to cancel in-flight rendering.
 * @returns Complete HTML document string, or empty string if aborted.
 */
export async function renderHtmlAsync(source: string, title: string, config: Config, options?: RenderOptions, signal?: AbortSignal): Promise<string> {
    const { bodyHtml, hasMermaid, hasTableScrollFrame } = await renderBodyAsync(source, config, options, signal);
    if (signal?.aborted) return '';
    return buildHtml(title, bodyHtml, config.previewTheme, options, hasMermaid, config.tableVerticalAlign, hasTableScrollFrame, buildFontStyle(config.previewFontFamily, config.previewCodeFontFamily, config.previewFontSize, options?.fontFallback));
}

/**
 * Build the export output path next to the source file.
 *
 * @param mdFilePath - Absolute path to the Markdown file.
 * @param extension - Output extension with the dot.
 * @returns Absolute output path.
 * @throws When the output path is the source file itself, so the export never overwrites its source.
 */
function requireOutputPath(mdFilePath: string, extension: string): string {
    const outputPath = exportOutputPath(mdFilePath, extension);
    if (!outputPath) {
        throw new Error(vscode.l10n.t('The output file would overwrite the source file: {0}', mdFilePath));
    }
    return outputPath;
}

/**
 * Give the local images of an exported page the handling the settings ask for.
 *
 * @param html - Rendered HTML string.
 * @param config - Extension settings.
 * @param mdFilePath - Absolute path to the Markdown file.
 * @param outputPath - Absolute path of the exported HTML.
 * @returns The HTML with the images embedded, copied or left as they are.
 * @throws {@link ImagesFolderInUseError} when the images folder to replace holds files the document uses.
 * @throws {@link ImagesFolderNameTakenError} when a file has the name of the images folder.
 */
async function exportHtmlImages(html: string, config: Config, mdFilePath: string, outputPath: string): Promise<string> {
    if (config.htmlImages === 'keep') return html;
    const baseDirPath = path.dirname(mdFilePath);
    const workspaceFolder = rootFolderOf(mdFilePath);
    return config.htmlImages === 'copy'
        ? copyImages(html, baseDirPath, workspaceFolder, outputPath)
        : embedImages(html, baseDirPath, workspaceFolder);
}

/**
 * Export a Markdown file to a standalone HTML file with PlantUML SVG inline embedding.
 *
 * Reads the Markdown file asynchronously, renders it to HTML (without source map or scripts),
 * and writes the result to the same directory with a .html extension. Local images are embedded,
 * copied to a folder next to the file or left as they are, as the `htmlImages` setting says.
 *
 * @param mdFilePath - Absolute path to the Markdown file.
 * @param config - PlantUML and theme configuration.
 * @param [signal] - Optional AbortSignal to cancel in-flight rendering processes.
 * @param [fitToWidth] - When true, override diagram scales to auto and apply 100% fit-to-width layout. When a number, apply max-width in pixels.
 * @param [fitToWidthAlign] - Alignment when fitToWidth is a number. 'center' (default) or 'left'.
 * @param [text] - Markdown to export in place of the file's (the content a revision preview shows).
 * @returns Absolute path of the generated HTML file.
 */
export async function exportToHtml(mdFilePath: string, config: Config, signal?: AbortSignal, fitToWidth?: boolean | number, fitToWidthAlign?: 'center' | 'left', text?: string): Promise<string> {
    const outputPath = requireOutputPath(mdFilePath, '.html');
    const source = text ?? findLiveSourceDocument(mdFilePath)?.getText() ?? await fs.promises.readFile(mdFilePath, 'utf8');
    handleExportEvent(source, config);
    const exportOptions: RenderOptions = {
        mermaidTheme: config.mermaidTheme,
        mermaidLayout: config.mermaidLayout,
        mermaidScale: config.mermaidScale,
        htmlMaxWidth: config.htmlMaxWidth,
        htmlAlignment: config.htmlAlignment,
        fitToWidth,
        fitToWidthAlign,
        // The full-width export (fitToWidth true) fits everything to the window, tables included.
        tableWrap: fitToWidth === true ? 'characters' : config.htmlTableWrap,
        katexCssHtml: config.enableMath ? await buildKatexCdnCssHtml() : '',
        enableMath: config.enableMath,
        tableScrollScript: true,
        fontFallback: true,
    };
    const exportConfig = { ...config, previewTheme: resolveExportTheme(config.previewTheme) };
    const fullHtml = await renderHtmlAsync(source, fileNameWithoutExtension(mdFilePath), exportConfig, exportOptions, signal);
    if (signal?.aborted || !fullHtml) throw new Error('Aborted');
    const exportedHtml = await exportHtmlImages(fullHtml, config, mdFilePath, outputPath);
    if (signal?.aborted) throw new Error('Aborted');
    await fs.promises.writeFile(outputPath, exportedHtml, 'utf8');
    return outputPath;
}

/** PDF export timeout in milliseconds. */
const PDF_TIMEOUT_MS = 30_000;

/** Timeout for the page of a PDF to load, with its images and the scripts from the CDN, and for its Mermaid diagrams (ms). */
const PDF_LOAD_TIMEOUT_MS = 60_000;

/** Page margin of the PDF, in millimeters (the `@page` rule of pdfPageCss). */
const PDF_MARGIN_MM = 15;

/**
 * Paper of each `pdfPaperSize` value: its name in the CSS `@page` `size` property and its
 * portrait width and height in millimeters. The printed content width is the paper width
 * (the height when landscape) less the page margins.
 */
const PDF_PAPERS: Readonly<Record<PdfPaperSize, { readonly cssName: string; readonly widthMm: number; readonly heightMm: number }>> = {
    A4: { cssName: 'A4', widthMm: 210, heightMm: 297 },
    Letter: { cssName: 'letter', widthMm: 215.9, heightMm: 279.4 },
    Legal: { cssName: 'legal', widthMm: 215.9, heightMm: 355.6 },
    A3: { cssName: 'A3', widthMm: 297, heightMm: 420 },
    A5: { cssName: 'A5', widthMm: 148, heightMm: 210 },
};

/**
 * Build the `@page` rule of the PDF: the paper, its orientation, the page margins and their background.
 * printToPDF is called with preferCSSPageSize, so this rule alone decides the paper and the
 * orientation (printToPDF's own landscape flag has no effect then). Chrome leaves the page margins
 * white unless the `@page` rule has a background, so a dark theme would get a white frame around each page.
 *
 * @param paperSize - Paper size to print on.
 * @param landscape - Whether the page is landscape.
 * @param background - Background of the whole page, margins included: the theme's background color.
 * @returns The `@page` rule.
 */
export function pdfPageCss(paperSize: PdfPaperSize, landscape: boolean, background: string): string {
    const size = PDF_PAPERS[paperSize].cssName + (landscape ? ' landscape' : '');
    return `@page{size:${size};margin:${PDF_MARGIN_MM}mm;background:${background}}`;
}

/**
 * Print-only CSS for the PDF. Paper cannot scroll, so content that scrolls sideways on screen
 * has to fit the page instead. Text keeps its size where it can: long code lines wrap (not the
 * Mermaid source, whose labels would inherit it), and PDF_FIT_SCRIPT breaks long words only in
 * the body cells of a table that does not fit (`pdf-break`; header cells stay whole).
 * Tables and display math that still overflow are shrunk by PDF_FIT_SCRIPT, like diagrams.
 * CJK text in tables breaks between characters again (`word-break: normal`), as on GitHub: the theme
 * keeps it whole (`keep-all`) so that wide tables scroll on screen. This also covers tables inside
 * diagrams, which the theme rule reaches too.
 * The body drops the preview's own padding, so the page margins of pdfPageCss are the only room
 * around the text and the content is exactly as wide as pdfContentWidthPx.
 * Tables show no edge shadows and no scrollbar held at the bottom. The rule is also in the theme's
 * `@media print`, but this CSS applies on screen too, where PDF_FIT_SCRIPT measures.
 * HTML export keeps the screen shapes (content-wide tables that scroll).
 */
export const PDF_PRINT_CSS = 'body{padding:0}pre:not(.mermaid):not(:where(svg *)){white-space:pre-wrap;overflow-wrap:anywhere;overflow:visible}'
    + 'table:not(:where(svg *)){overflow:visible}table{word-break:normal}td.pdf-break:not(:where(svg *)){overflow-wrap:anywhere}'
    + '.katex-display:not(:where(svg *)){overflow:visible}'
    + '.table-scroll-frame::before,.table-scroll-frame::after,.table-scroll-bar{display:none}';

/**
 * Script run in the page before printing, evaluated with the printed content width in CSS
 * pixels as `w`. It lays the page out at that width and, for each table that is wider than
 * the page, lets long words break in its widest body cells first, one column width at a time,
 * stopping as soon as the table fits (short words in narrow columns stay whole). A table that
 * breaking cannot fit (its header cells are too wide) breaks no words at all; it is shrunk with
 * `zoom`, as is a display formula that is too wide (a numbered formula is measured with room for
 * its number, so the number never overlaps it). The zoom is measured again because borders do
 * not shrink below 1px. The width is given back at the end. A table inside a table is fitted with
 * the outer one; a formula inside a table cell is fitted after the table, so the table may shrink a
 * little more than needed (rare).
 */
export const PDF_FIT_SCRIPT = `(w => {
    if (!(w > 0)) return false;
    const root = document.documentElement;
    const prev = root.style.width;
    root.style.width = w + 'px';
    try {
        const boxes = document.querySelectorAll('#preview-content table:not(:where(svg *)), #preview-content .katex-display:not(:where(svg *))');
        for (const el of boxes) {
            // A nested table is fitted with the table it is in.
            if (el.tagName === 'TABLE' && el.parentElement && el.parentElement.closest('#preview-content table')) continue;
            // A numbered formula (\\tag) has its number absolutely placed at the right, outside scrollWidth:
            // measure the formula (all its lines) plus twice the number's width, so the number never overlaps
            // the shrunk formula. KaTeX 0.16 names them .tag and .base, KaTeX 0.19 .katex-tag and .katex-base.
            const tag = el.matches('.katex-display') ? el.querySelector('.katex-html > :is(.tag, .katex-tag)') : null;
            const ratio = () => {
                if (!tag) return el.scrollWidth / el.clientWidth;
                const rects = [...el.querySelectorAll('.katex-html > :is(.base, .katex-base)')].map(b => b.getBoundingClientRect());
                if (!rects.length) return 1;
                const left = Math.min(...rects.map(r => r.left));
                const right = Math.max(...rects.map(r => r.right));
                return (right - left + 2 * tag.getBoundingClientRect().width) / el.getBoundingClientRect().width;
            };
            const over = () => el.clientWidth > 0 && (tag ? ratio() > 1.001 : el.scrollWidth > el.clientWidth + 1);
            if (el.tagName === 'TABLE') {
                let rest = [...el.querySelectorAll('td:not(:where(svg *))')];
                while (over() && rest.length) {
                    // Measure all widths first: marking a cell changes the widths of the others in its column.
                    const widths = rest.map(c => c.offsetWidth);
                    const widest = Math.max(...widths);
                    for (const c of rest.filter((_, i) => widths[i] >= widest - 1)) c.classList.add('pdf-break');
                    rest = rest.filter(c => !c.classList.contains('pdf-break'));
                }
                // Breaking did not make it fit (its header cells are too wide): unbreak and shrink instead.
                if (over()) for (const c of el.querySelectorAll('td.pdf-break')) c.classList.remove('pdf-break');
            }
            let zoom = 1;
            for (let i = 0; i < 3 && over(); i++) {
                zoom /= ratio();
                el.style.zoom = String(zoom);
            }
        }
    } finally {
        root.style.width = prev;
    }
    return true;
})`;

/**
 * Width in CSS pixels that the printed content is laid out at: the paper width (the height
 * when landscape) less the page margins, divided by the print scale (Chrome lays the page out
 * at paper size / scale). The paper is the one pdfPageCss sets.
 *
 * @param scale - Print scale passed to printToPDF.
 * @param landscape - Whether the page is landscape.
 * @param paperSize - Paper size to print on.
 * @returns Content width in CSS pixels.
 */
export function pdfContentWidthPx(scale: number, landscape: boolean, paperSize: PdfPaperSize): number {
    const paper = PDF_PAPERS[paperSize];
    const paperMm = landscape ? paper.heightMm : paper.widthMm;
    return (((paperMm - PDF_MARGIN_MM * 2) / 25.4) * 96) / scale;
}

/**
 * Make an HTTP GET request and return the response body as a string.
 */
function httpGet(reqUrl: string): Promise<string> {
    return new Promise((resolve, reject) => {
        http.get(reqUrl, res => {
            let data = '';
            res.on('data', (chunk: Buffer) => { data += chunk; });
            res.on('end', () => resolve(data));
            res.on('error', reject);
        }).on('error', reject);
    });
}

/**
 * Minimal CDP client over raw WebSocket (no external dependency).
 * Supports sending multiple commands on a single connection.
 */
export class CdpConnection {
    private socket!: import('net').Socket;
    private buf = Buffer.alloc(0);
    private nextId = 1;
    private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
    private msgBuf = ''; // accumulates text across continuation frames
    private closed = false;

    static connect(wsUrl: string): Promise<CdpConnection> {
        return new Promise((resolve, reject) => {
            const conn = new CdpConnection();
            const parsed = new URL(wsUrl);
            const key = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
            const req = http.request({
                hostname: parsed.hostname,
                port: parsed.port,
                path: parsed.pathname,
                headers: {
                    'Upgrade': 'websocket',
                    'Connection': 'Upgrade',
                    'Sec-WebSocket-Key': key,
                    'Sec-WebSocket-Version': '13',
                },
            });
            req.on('upgrade', (_res, socket) => {
                conn.socket = socket;
                socket.on('data', (chunk: Buffer) => conn.onData(chunk));
                socket.on('error', e => conn.rejectPending(e));
                // The browser ended: no answer comes to a command still waiting.
                socket.on('close', () => {
                    conn.closed = true;
                    conn.rejectPending(new Error('The browser closed the connection'));
                });
                resolve(conn);
            });
            req.on('error', reject);
            req.end();
        });
    }

    send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
        return new Promise((resolve, reject) => {
            if (this.closed) { reject(new Error('The browser closed the connection')); return; }
            const id = this.nextId++;
            this.pending.set(id, { resolve, reject });
            const payload = Buffer.from(JSON.stringify({ id, method, params }));
            // Build masked WebSocket frame (client must mask)
            let header: Buffer;
            if (payload.length < 126) {
                header = Buffer.alloc(6);
                header[0] = 0x81;
                header[1] = 0x80 | payload.length;
            } else if (payload.length < 65536) {
                header = Buffer.alloc(8);
                header[0] = 0x81;
                header[1] = 0x80 | 126;
                header.writeUInt16BE(payload.length, 2);
            } else {
                header = Buffer.alloc(14);
                header[0] = 0x81;
                header[1] = 0x80 | 127;
                // Write 64-bit length (high 32 bits then low 32 bits)
                header.writeUInt32BE(0, 2);
                header.writeUInt32BE(payload.length, 6);
            }
            // Mask key = 0 (simplest valid mask)
            const maskOffset = header.length - 4;
            header[maskOffset] = 0; header[maskOffset + 1] = 0;
            header[maskOffset + 2] = 0; header[maskOffset + 3] = 0;
            this.socket.write(Buffer.concat([header, payload]));
        });
    }

    close(): void { this.socket.destroy(); }

    private rejectPending(error: Error): void {
        for (const p of this.pending.values()) p.reject(error);
        this.pending.clear();
    }

    private onData(chunk: Buffer): void {
        this.buf = Buffer.concat([this.buf, chunk]);
        while (this.buf.length >= 2) {
            const fin = (this.buf[0] & 0x80) !== 0;
            const opcode = this.buf[0] & 0x0f;
            let payloadLen = this.buf[1] & 0x7f;
            let offset = 2;
            if (payloadLen === 126) {
                if (this.buf.length < 4) return;
                payloadLen = this.buf.readUInt16BE(2);
                offset = 4;
            } else if (payloadLen === 127) {
                if (this.buf.length < 10) return;
                // Read 64-bit length (ignore high 32 bits — safe for < 4GB)
                payloadLen = this.buf.readUInt32BE(6);
                offset = 10;
            }
            if (this.buf.length < offset + payloadLen) return;
            const frame = this.buf.subarray(offset, offset + payloadLen);
            this.buf = this.buf.subarray(offset + payloadLen);

            if (opcode === 0x1 || opcode === 0x0) {
                // Text frame or continuation frame
                this.msgBuf += frame.toString();
                if (fin) {
                    try {
                        const msg = JSON.parse(this.msgBuf);
                        const p = this.pending.get(msg.id);
                        if (p) {
                            this.pending.delete(msg.id);
                            if (msg.error) p.reject(new Error(msg.error.message));
                            else p.resolve(msg.result ?? {});
                        }
                    } catch { /* ignore */ }
                    this.msgBuf = '';
                }
            }
            // Ignore ping/pong/close frames
        }
    }
}

/**
 * Build the render options of the page the PDF is printed from: the fit-to-width HTML of the export,
 * without TABLE_SCROLL_SCRIPT (paper shows no edge shadows and no scrollbar held at the bottom).
 *
 * @param config - PlantUML and theme configuration.
 * @returns Render options for {@link renderHtmlAsync}.
 */
export async function pdfExportOptions(config: Config): Promise<RenderOptions> {
    return {
        mermaidTheme: config.mermaidTheme,
        mermaidLayout: config.mermaidLayout,
        mermaidScale: config.mermaidScale,
        htmlMaxWidth: 'none',
        htmlAlignment: 'left',
        fitToWidth: true,
        katexCssHtml: config.enableMath ? await buildKatexCdnCssHtml() : '',
        enableMath: config.enableMath,
        fontFallback: true,
    };
}

/**
 * Export a Markdown file to PDF using Chrome DevTools Protocol.
 *
 * Launches Chrome/Edge/Chromium in headless mode with a remote debugging port,
 * connects via CDP, navigates to the HTML, and calls Page.printToPDF with
 * a scale parameter so text and diagrams shrink uniformly. Local images are embedded whatever the
 * `htmlImages` setting says: the printed page is a temporary file, so a relative path finds nothing.
 *
 * @param mdFilePath - Absolute path to the Markdown file.
 * @param config - PlantUML and theme configuration.
 * @param [signal] - Optional AbortSignal to cancel in-flight rendering.
 * @param [landscape] - When true, use landscape orientation.
 * @param [text] - Markdown to export in place of the file's (the content a revision preview shows).
 * @returns Absolute path of the generated PDF file.
 * @throws When no supported browser is found or when the browser process fails.
 */
export async function exportToPdf(mdFilePath: string, config: Config, signal?: AbortSignal, landscape?: boolean, text?: string): Promise<string> {
    const outputPath = requireOutputPath(mdFilePath, '.pdf');
    const browserPath = await findBrowser();
    if (!browserPath) {
        throw new Error(vscode.l10n.t('Chrome, Edge, or Chromium is required for PDF export. No supported browser was found.'));
    }

    // Generate fit-to-width HTML to a temporary file
    const source = text ?? findLiveSourceDocument(mdFilePath)?.getText() ?? await fs.promises.readFile(mdFilePath, 'utf8');
    handleExportEvent(source, config);
    const exportOptions = await pdfExportOptions(config);
    const exportConfig = { ...config, previewTheme: resolveExportTheme(config.previewTheme) };
    const fullHtml = await renderHtmlAsync(source, fileNameWithoutExtension(mdFilePath), exportConfig, exportOptions, signal);
    if (signal?.aborted || !fullHtml) throw new Error('Aborted');

    const embeddedHtml = await embedImages(fullHtml, path.dirname(mdFilePath), rootFolderOf(mdFilePath));
    if (signal?.aborted) throw new Error('Aborted');
    const isLandscape = landscape ?? false;
    const pageCss = pdfPageCss(config.pdfPaperSize, isLandscape, getThemeBgColor(exportConfig.previewTheme));
    const printHtml = linkFromFolder(embeddedHtml, path.dirname(mdFilePath), rootFolderOf(mdFilePath)).replace('</head>', `<style>${pageCss}${PDF_PRINT_CSS}</style>\n</head>`);

    const tmpHtml = path.join(os.tmpdir(), `plantuml-md-preview-${Date.now()}.html`);

    // Launch Chrome with remote debugging on a blank page; the HTML is opened through CDP below
    const args = [
        '--headless',
        '--disable-gpu',
        '--remote-debugging-port=0',
        '--no-first-run',
        '--no-default-browser-check',
        'about:blank',
    ];

    let proc: ReturnType<typeof spawn> | undefined;
    try {
        await fs.promises.writeFile(tmpHtml, printHtml, 'utf8');

        // Start Chrome and extract the DevTools WebSocket URL from stderr
        proc = spawn(browserPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });

        let onAbort: (() => void) | undefined;
        const wsUrl = await new Promise<string>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Chrome did not start in time')), PDF_TIMEOUT_MS);
            let stderrBuf = '';
            proc!.stderr!.on('data', (chunk: Buffer) => {
                stderrBuf += chunk.toString();
                const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
                if (m) { clearTimeout(timer); resolve(m[1]); }
            });
            proc!.on('error', e => { clearTimeout(timer); reject(e); });
            proc!.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome exited with code ${code}`)); });
            if (signal) {
                onAbort = () => { clearTimeout(timer); proc!.kill(); reject(new Error('Aborted')); };
                if (signal.aborted) onAbort();
                else signal.addEventListener('abort', onAbort, { once: true });
            }
        }).finally(() => {
            if (onAbort && signal) signal.removeEventListener('abort', onAbort);
        });

        // Get the page target's WebSocket debugger URL
        const debugPort = new URL(wsUrl).port;
        const targetsJson = await httpGet(`http://127.0.0.1:${debugPort}/json`);
        const targets = JSON.parse(targetsJson) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
        const page = targets.find(t => t.type === 'page');
        if (!page?.webSocketDebuggerUrl) throw new Error('No page target found');

        const cdp = await CdpConnection.connect(page.webSocketDebuggerUrl);
        try {
            await cdp.send('Page.enable');
            await cdp.send('Runtime.enable');
            // A URL given on the command line may still be loading while the page is about:blank,
            // so the load wait below would end on about:blank and print a blank Letter page
            const nav = await cdp.send('Page.navigate', { url: url.pathToFileURL(tmpHtml).href });
            if (typeof nav.errorText === 'string') throw new Error(`Could not open the HTML for the PDF: ${nav.errorText}`);
            // Wait for page load. What has loaded is still printed when a file of the page never comes.
            const loaded = await cdp.send('Runtime.evaluate', {
                expression: `Promise.race([new Promise(r => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true)); }), new Promise(r => setTimeout(() => r(false), ${PDF_LOAD_TIMEOUT_MS}))])`,
                awaitPromise: true,
            });
            const drawn = await cdp.send('Runtime.evaluate', {
                expression: `Promise.race([Promise.resolve(window.__renderMermaidDone).then(() => true), new Promise(r => setTimeout(() => r(false), ${PDF_LOAD_TIMEOUT_MS}))])`,
                awaitPromise: true,
            });
            if ((drawn.result as { value?: unknown } | undefined)?.value === false) throw new Error('The Mermaid diagrams for the PDF were not drawn in time');
            // Extra wait for any remaining async rendering (KaTeX, etc.)
            await new Promise(r => setTimeout(r, 500));

            // Fit tables and formulas still wider than the page, then print to PDF with scale
            // (the setting is a percentage, printToPDF and the content width take a factor)
            const pdfScale = (config.pdfScale || 100) / 100;
            // Measure with the final fonts (KaTeX's come from the CDN), but do not wait forever when offline.
            await cdp.send('Runtime.evaluate', {
                expression: 'Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 5000))]).then(() => true)',
                awaitPromise: true,
            });
            // The PDF is still printed when fitting fails (wide content is then cut off at the page edge).
            try {
                const fit = await cdp.send('Runtime.evaluate', {
                    expression: `${PDF_FIT_SCRIPT}(${pdfContentWidthPx(pdfScale, isLandscape, config.pdfPaperSize)})`,
                });
                if (fit.exceptionDetails) console.warn('[exporter] PDF fit failed:', JSON.stringify(fit.exceptionDetails));
                else if ((fit.result as { value?: unknown } | undefined)?.value !== true) console.warn('[exporter] PDF fit skipped: no print width');
            } catch (err) {
                console.warn('[exporter] PDF fit failed:', err);
            }
            const result = await cdp.send('Page.printToPDF', {
                printBackground: true,
                preferCSSPageSize: true,
                scale: pdfScale,
            });

            // Write the base64-encoded PDF data to disk
            const pdfData = Buffer.from(result.data as string, 'base64');
            await fs.promises.writeFile(outputPath, pdfData);
            if ((loaded.result as { value?: unknown } | undefined)?.value === false) {
                void vscode.window.showWarningMessage(vscode.l10n.t('The PDF was exported, but some images or scripts did not finish loading within 60 seconds and may be missing.'));
            }
        } finally {
            cdp.close();
        }

        return outputPath;
    } finally {
        proc?.kill();
        await fs.promises.unlink(tmpHtml).catch(() => {});
    }
}

/**
 * In a page without the preview script (an export), an in-page link stops its target
 * JUMP_TOP_GAP below the top, as the preview script does while it jumps (src/webview/jump-top-gap.ts).
 */
const NO_SCRIPT_IN_PAGE_JUMP_STYLE = `
  <style>#preview-content [id]{scroll-margin-top:${JUMP_TOP_GAP}px}</style>`;

/**
 * Build an optional `<style>` override for HTML export layout.
 *
 * Generates CSS overrides for max-width and alignment when they differ
 * from the base theme defaults (960px centered).
 *
 * @param [htmlMaxWidth] - Body max-width value (e.g. '1200px', 'none').
 * @param [htmlAlignment] - Body alignment ('center' or 'left').
 * @returns Style tag string, or empty string when no overrides are needed.
 */
function buildLayoutOverrideStyle(htmlMaxWidth?: string, htmlAlignment?: string): string {
    const overrides: string[] = [];
    if (htmlMaxWidth && htmlMaxWidth !== '960px') overrides.push(`max-width: ${htmlMaxWidth}`);
    if (htmlAlignment === 'left') overrides.push('margin: 0');
    return overrides.length ? `\n  <style>body { ${overrides.join('; ')}; }</style>` : '';
}

/**
 * Build the `<style>` for the HTML export's table wrapping (htmlTableWrap).
 *
 * `characters` gives CJK text in tables back its breaks between characters (the theme keeps it whole
 * with `keep-all`). `none` stops wrapping in cells (inline code included, which sets its own white-space)
 * and lets a table directly in the body grow to the right past the body, keeping its left edge on the
 * body's: up to 30px (the body's side padding) before the window's right edge. The body is centered in
 * the window, or on its left edge with `left`. A Markdown table grows with its table frame, which is as
 * wide as the table up to that width; a raw HTML table grows itself. Tables in lists and quotes keep the
 * width of their box, so that the page never scrolls sideways. Tables in diagrams are left alone.
 *
 * @param [tableWrap] - The table wrapping mode; `words` or unset adds nothing.
 * @param [left] - Whether the body is on the left edge of the window rather than centered.
 * @returns Style tag string, or empty string for `words`.
 */
function buildTableWrapStyle(tableWrap?: TableWrap, left?: boolean): string {
    if (tableWrap === 'characters') return '\n  <style>table{word-break:normal}</style>';
    if (tableWrap !== 'none') return '';
    const room = left ? '100vw - 60px' : '(100vw + 100%) / 2 - 30px';
    return `\n  <style>#preview-content > .table-scroll-frame{width:max-content;max-width:max(100%, calc(${room}))}`
        + `#preview-content > table{max-width:max(100%, calc(${room}))}`
        + 'table:not(:where(svg *)) :is(th, td){white-space:nowrap}'
        + 'table:not(:where(svg *)) :is(th, td) :is(code, tt){white-space:pre}</style>';
}

/**
 * Build the `<style>` for the vertical alignment of table cells (tableVerticalAlign).
 *
 * The rule goes on the row groups, whose `middle` the cells inherit by the browser default, so that
 * `valign` on a row group, a row or a cell (which the browser maps to `vertical-align`) and a cell's own
 * `style` keep their alignment. Markdown tables and raw HTML tables are both aligned; tables in diagrams
 * are left alone.
 *
 * @param [tableVerticalAlign] - The vertical alignment; `middle` or unset adds nothing.
 * @returns Style tag string, or empty string for `middle`.
 */
function buildTableVerticalAlignStyle(tableVerticalAlign?: TableVerticalAlign): string {
    if (tableVerticalAlign !== 'top' && tableVerticalAlign !== 'bottom') return '';
    return `\n  <style>:is(thead, tbody, tfoot):not([valign]):not(:where(svg *)){vertical-align:${tableVerticalAlign}}</style>`;
}

/**
 * Build the `<style>` that smooths the text, the way VS Code draws its own text for `workbench.fontAliasing`.
 *
 * `antialiased` and `none` set that value, `auto` smooths only on screens of pixel ratio 2 and up, and
 * `default` (or any other value) adds nothing. Exports pass no value and always smooth the text, like
 * Plotdown's HTML export. The value only changes how macOS draws the text.
 *
 * @param [fontAliasing] - The `workbench.fontAliasing` value; unset for an export.
 * @returns Style tag string, or empty string when the browser's default is kept.
 */
export function buildFontSmoothingStyle(fontAliasing?: string): string {
    const value = fontAliasing === undefined ? 'antialiased' : fontAliasing;
    if (value === 'antialiased' || value === 'none') return `\n  <style>body{-webkit-font-smoothing:${value}}</style>`;
    if (value === 'auto') return '\n  <style>@media(-webkit-min-device-pixel-ratio:2),(min-resolution:192dpi){body{-webkit-font-smoothing:antialiased}}</style>';
    return '';
}

/**
 * Build the `<style>` that sets the font families of the body text and of the code and the font size of the body
 * text (previewFontFamily, previewCodeFontFamily and previewFontSize). The theme CSS reads them through
 * `--pmp-body-font`, `--pmp-code-font` and `--pmp-body-font-size`.
 *
 * A list equal to the default adds nothing. With `fontFallback` (export), any other list is followed by the
 * default list; otherwise it is written alone, because the generic `monospace` at the end of the default
 * list would make macOS draw Japanese text in Osaka again.
 *
 * @param [bodyFont] - Font family list of the body text.
 * @param [codeFont] - Font family list of the code.
 * @param [fontSize] - Font size (px) of the body text; the default size adds nothing.
 * @param [fontFallback] - When true, follow a list that is not the default with the default list.
 * @returns Style tag string, or empty string when everything is the default.
 */
export function buildFontStyle(bodyFont?: string, codeFont?: string, fontSize?: number, fontFallback?: boolean): string {
    const declarations: string[] = [];
    if (bodyFont && bodyFont !== BODY_FONT) declarations.push(`--pmp-body-font:${fontFallback ? `${bodyFont}, ${BODY_FONT}` : bodyFont}`);
    if (codeFont && codeFont !== MONO_FONT) declarations.push(`--pmp-code-font:${fontFallback ? `${codeFont}, ${MONO_FONT}` : codeFont}`);
    if (fontSize !== undefined && fontSize !== DEFAULT_PREVIEW_FONT_SIZE) declarations.push(`--pmp-body-font-size:${fontSize}px`);
    return declarations.length > 0 ? `\n  <style>:root{${declarations.join(';')}}</style>` : '';
}

/** KaTeX version injected at build time from package.json via esbuild define. */
declare const __KATEX_VERSION__: string;
/** Mermaid major version injected at build time from package.json via esbuild define. */
declare const __MERMAID_MAJOR__: string;

/**
 * Folder of Mermaid with its plugins on the CDN, which HTML export loads it from.
 * The module there loads the parts a diagram needs from the same folder.
 *
 * @returns The CDN URL for the bundled Mermaid major version, with a slash at its end.
 */
function mermaidCdnFolder(): string {
    return `https://cdn.jsdelivr.net/npm/@mermaid-js/mermaid-max@${__MERMAID_MAJOR__}/dist/`;
}

/**
 * Build a KaTeX CSS `<style>` block for HTML export using CDN font URLs.
 * Reads katex.min.css from dist/ and replaces relative font paths with CDN URLs.
 *
 * @returns `<style>` block containing the patched KaTeX CSS, or an empty string
 *          if the CSS file could not be read.
 */
async function buildKatexCdnCssHtml(): Promise<string> {
    try {
        let css = await fs.promises.readFile(path.join(__dirname, 'katex.min.css'), 'utf-8');
        css = css.replace(/url\(fonts\//g, `url(https://cdn.jsdelivr.net/npm/katex@${__KATEX_VERSION__}/dist/fonts/`);
        return `\n  <style id="katex-css">${css}</style>`;
    } catch { console.warn('[exporter] katex.min.css not found, math CSS disabled for export'); return ''; }
}

/**
 * Assemble a complete HTML document from rendered body HTML.
 *
 * Inserts theme CSS via `<style id="theme-css">`, a CSP meta tag (nonce-based for the
 * Webview, script-src only for export), the table script when asked for, and optional
 * script HTML before `</body>`.
 *
 * @param title - Document title for the <title> tag.
 * @param body - Rendered HTML body content.
 * @param [previewTheme] - Theme key for CSS selection.
 * @param [options] - CSP nonce, script HTML, and CSP source.
 * @param [hasMermaid] - Whether the body contains Mermaid diagrams.
 * @param [tableVerticalAlign] - Vertical alignment of table cells.
 * @param [hasTableScrollFrame] - Whether the body contains table frames.
 * @param [fontStyleHtml] - The `<style>` of the font settings, built by {@link buildFontStyle}; written after the theme CSS.
 * @returns Complete `<!DOCTYPE html>` document string.
 */
function buildHtml(title: string, body: string, previewTheme?: string, options?: RenderOptions, hasMermaid?: boolean, tableVerticalAlign?: TableVerticalAlign, hasTableScrollFrame?: boolean, fontStyleHtml?: string): string {
    const theme = PREVIEW_THEMES[previewTheme || ''] || PREVIEW_THEMES[DEFAULT_PREVIEW_THEME];
    const {
        scriptHtml, cspNonce, cspSource, lang, allowHttpImages,
        mermaidScriptUri, mermaidTheme, mermaidLayout, mermaidScale,
        htmlMaxWidth, htmlAlignment,
        navTopTitle, navBottomTitle, navReloadTitle, navTocTitle,
        fitToWidth, fitToWidthAlign, tableWrap, katexCssHtml, enableMath, hideBodyInitially, loadingText, previewZoom,
        previewTextWidth, showNavButtons, mayBeInDiff, textWidthFullLabel, tableScrollScript, fontAliasing,
    } = options || {};
    // Written into the page so its first paint is already zoomed; 100% writes nothing.
    const zoomStyle = typeof previewZoom === 'number' && Number.isFinite(previewZoom) && previewZoom !== 100
        ? ` style="zoom:${previewZoom / 100}"` : '';
    // The side padding of the preview's body follows the zoom; 100% writes nothing.
    const zoomVarStyle = zoomStyle ? ` style="${PREVIEW_ZOOM_VAR}:${previewZoom! / 100}"` : '';
    // Before the body: the first paint is already in the column (exports pass no setting).
    const textColumnHtml = previewTextWidth && cspNonce
        ? `\n  <script nonce="${cspNonce}" id="${TEXT_COLUMN_SCRIPT_ID}" data-mode="${previewTextWidth}" data-full-label="${escapeHtml(textWidthFullLabel ?? '')}">` +
          `${previewTextWidth === 'fixed' ? textColumnInitScript(zoomStyle ? previewZoom! : 100) : ''}</script>`
        : '';
    const fontSrc = enableMath && cspSource ? cspSource : "'none'";
    const cspMeta = cspNonce
        ? `\n  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src ${fontSrc}; img-src ${cspSource || "'self'"} https:${allowHttpImages ? ' http:' : ''} data:; script-src 'nonce-${cspNonce}'${cspSource ? ` ${cspSource}` : ''};">`
        : '';
    const mermaidThemeValue = MERMAID_THEME_SET.has(mermaidTheme || '') ? mermaidTheme! : 'default';
    const mermaidLayoutValue = MERMAID_LAYOUT_SET.has(mermaidLayout || '') ? mermaidLayout! : 'default';
    const scaleNum = mermaidScale && mermaidScale !== 'auto' ? parseFloat(mermaidScale) / 100 : 0;
    // Mermaid initialization & rendering inline script (minified).
    // 1. mermaid.initialize() — set theme and layout engine, disable startOnLoad, enable HTML in labels
    // 2. window.__renderMermaid() — iterate pre.mermaid elements, render SVG via mermaid.render(),
    //    put the HTML labels in (bindFunctions: the SVG string has only their places),
    //    apply scale factor to SVG width, show error message on failure
    // 3. Invoke immediately after definition
    const mermaidInitScript =
        `var layout=window.__mermaidLayout||'${mermaidLayoutValue}';` +
        `mermaid.initialize({startOnLoad:false,htmlLabels:true,theme:window.__mermaidTheme||'${mermaidThemeValue}',layout:layout==='default'?undefined:layout});` +
        `window.__renderMermaid=async function(){` +
        `var prefix='m'+Date.now()+'_';` +
        `var scale=${scaleNum};` +
        `var els=document.querySelectorAll('pre.mermaid');` +
        `for(var i=0;i<els.length;i++){` +
        `var el=els[i];` +
        `try{var r=await mermaid.render(prefix+i,el.textContent||'');el.innerHTML=r.svg;if(r.bindFunctions)r.bindFunctions(el)}` +
        `catch(e){var msg=(e.message||String(e)).replace(/</g,'&lt;').replace(/>/g,'&gt;');` +
        `el.innerHTML='<div class="mermaid-error">'+msg+'</div>'}` +
        `if(scale>0){var svg=el.querySelector('svg');` +
        `if(svg){var mw=svg.style.maxWidth;` +
        `var natW=mw?parseFloat(mw):parseFloat(svg.getAttribute('width'));` +
        `if(!isNaN(natW)){svg.setAttribute('width',(natW*scale)+'px');` +
        `svg.style.maxWidth='none';svg.removeAttribute('height');svg.style.height='auto'}}}` +
        `el.style.visibility='visible'}};` +
        `window.__renderMermaidDone=window.__renderMermaid();`;
    const includeMermaid = hasMermaid ?? body.includes('mermaid-diagram');
    let mermaidHtml = '';
    // HTML export: a module, which loads Mermaid from the CDN
    const mermaidExportScript = includeMermaid && !cspNonce
        ? `import mermaid from '${mermaidCdnFolder()}mermaid-max.esm.min.mjs';${mermaidInitScript}` : '';
    if (mermaidScriptUri && cspNonce && includeMermaid) {
        // Webview preview: load from local bundled file once the page is shown (with its loading
        // overlay; see shown-script-loader). __renderMermaidDone stands for the load and the render.
        // When the library cannot be used, the page shows why in place of each diagram, and
        // __mermaidLoadError keeps the text for diagrams that come later (scroll-sync-webview).
        const loadError = `window.__mermaidLoadError=${mermaidLoadErrorLiteral()};window.__showMermaidLoadError();`;
        const loader =
            `window.__renderMermaidDone=new Promise(function(resolve,reject){` +
            shownScriptLoader(cspNonce, mermaidScriptUri,
                `try{${mermaidInitScript}window.__renderMermaidDone.then(resolve,reject)}catch(e){${loadError}reject(e)}`,
                `${loadError}reject(new Error('mermaid failed to load'))`) +
            // The preview script also handles the failure; this keeps it from being reported as unhandled.
            `});window.__renderMermaidDone.catch(function(){});`;
        mermaidHtml = `\n<script nonce="${cspNonce}">${SHOW_MERMAID_LOAD_ERROR_SCRIPT}${loader}</script>`;
    } else if (mermaidExportScript) {
        mermaidHtml = `\n<script type="module">${mermaidExportScript}</script>`;
    }
    // The table script goes in as it is, with no line break or space added, so that its hash matches.
    const includeTableScroll = !!tableScrollScript && (hasTableScrollFrame ?? body.includes(TABLE_SCROLL_FRAME_CLASS));
    const tableScrollHtml = includeTableScroll
        ? `\n<script${cspNonce ? ` nonce="${cspNonce}"` : ''}>${TABLE_SCROLL_SCRIPT}</script>` : '';
    // HTML/PDF export: only the Mermaid script above with what it loads and the table script may run (none without
    // them), so scripts, event attributes and javascript: links in the Markdown and in diagram SVGs do
    // not, as in the preview. Only scripts are restricted; images, fonts and media load as before.
    const exportScriptSources = cspNonce ? [] : [
        ...(mermaidExportScript ? [mermaidCdnFolder(), `'sha256-${crypto.createHash('sha256').update(mermaidExportScript, 'utf8').digest('base64')}'`] : []),
        ...(includeTableScroll ? [`'sha256-${crypto.createHash('sha256').update(TABLE_SCROLL_SCRIPT, 'utf8').digest('base64')}'`] : []),
    ];
    const exportCspMeta = cspNonce ? '' : `\n  <meta http-equiv="Content-Security-Policy" content="script-src ${exportScriptSources.length
        ? exportScriptSources.join(' ')
        : "'none'"};">`;
    return `<!DOCTYPE html>
<html lang="${escapeHtml(lang || 'en')}"${cspNonce ? pageToneAttribute(theme.bg) : ''}${zoomVarStyle}>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">${cspMeta}${exportCspMeta}
  <title>${escapeHtml(title)}</title>
  <style id="theme-css">
${theme.css}
  </style>${buildFontSmoothingStyle(fontAliasing)}${fontStyleHtml || ''}${textColumnHtml}${katexCssHtml || ''}${buildLayoutOverrideStyle(htmlMaxWidth, htmlAlignment)}${fitToWidth ? `
  <style>${typeof fitToWidth === 'number' ? `body{max-width:${fitToWidth}px;margin:${fitToWidthAlign === 'left' ? '0' : '0 auto'}}` : `body{max-width:none;margin:0}.plantuml-diagram svg{max-width:100%;height:auto!important}.d2-diagram svg{max-width:100%;height:auto!important}pre.mermaid svg{max-width:100%!important;height:auto}img{max-width:100%;height:auto}`}</style>` : ''}${buildTableWrapStyle(tableWrap, typeof fitToWidth === 'number' ? fitToWidthAlign === 'left' : htmlAlignment === 'left')}${buildTableVerticalAlignStyle(tableVerticalAlign)}${cspNonce ? `
  <style>
#nav-toolbar{position:fixed;top:4px;right:4px;display:flex;z-index:100;
    ${FLOATING_BAR}}
${floatingIconButtons('#nav-toolbar button', '.active')}
${floatingToneRules('#nav-toolbar, #toc-sidebar, #find-host')}
#toc-sidebar{position:fixed;top:44px;right:4px;width:260px;max-width:calc(100% - 8px);max-height:calc(100% - 48px);z-index:99;overflow-y:auto;padding:4px 0;box-sizing:border-box;display:none;font-family:var(--vscode-font-family,sans-serif);font-size:13px;line-height:22px;
    ${FLOATING_BOX}}
#toc-sidebar.open{display:block}
html:has(>body.may-be-in-diff){scrollbar-color:transparent transparent!important}
body.no-nav-buttons #nav-toolbar,body.no-nav-buttons #toc-sidebar{display:none}
${tocTreeStyle('#toc-sidebar')}
  </style>` : ''}${scriptHtml ? '' : NO_SCRIPT_IN_PAGE_JUMP_STYLE}
</head>
<body${cspNonce ? ` class="preview${showNavButtons === false ? ' no-nav-buttons' : ''}${mayBeInDiff ? ' may-be-in-diff' : ''}"` : ''}${hideBodyInitially ? ' style="visibility:hidden"' : ''}>
${cspNonce ? `<div id="nav-toolbar">
  <button id="nav-top" title="${escapeHtml(navTopTitle || 'Go to top')}"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M3.5 10L8 5.5 12.5 10" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
  <button id="nav-bottom" title="${escapeHtml(navBottomTitle || 'Go to bottom')}"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M3.5 6L8 10.5 12.5 6" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
  <button id="nav-reload" title="${escapeHtml(navReloadTitle || 'Reload')}"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M13 8A5 5 0 1 1 8 3" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/><path d="M8 0.5L11 3 8 5.5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
  <button id="nav-toc" title="${escapeHtml(navTocTitle || 'Table of Contents')}"><svg width="16" height="16" viewBox="0 0 16 16"><circle cx="3" cy="4" r="1.2" fill="currentColor"/><line x1="6" y1="4" x2="13" y2="4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="3" cy="8" r="1.2" fill="currentColor"/><line x1="6" y1="8" x2="13" y2="8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="3" cy="12" r="1.2" fill="currentColor"/><line x1="6" y1="12" x2="13" y2="12" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button>
</div>
<div id="toc-sidebar"><ul id="toc-list"></ul></div>
` : ''}<!-- NOTE: This ID is also referenced in src/webview/scroll-sync-webview.ts (applyPendingBodyUpdate). -->
<div id="preview-content"${zoomStyle}>
${body}
</div>${loadingText !== undefined ? `\n${loadingOverlayHtml(loadingText)}` : ''}${mermaidHtml}${tableScrollHtml}
${scriptHtml || ''}
</body>
</html>`;
}

/**
 * Clear the cached markdown-it instances.
 *
 * Called from deactivate() to release memory when the extension is unloaded.
 */
export function clearMdCache(): void {
    mdCacheKey = '';
    cachedMd = null;
    cachedMdSourceMap = null;
}

/**
 * Return the CSS string for the given preview theme.
 *
 * Falls back to the default theme (github-light) if the given name is not found.
 *
 * @param themeName - Theme key to look up.
 * @returns Complete CSS string for the theme.
 */
export function getThemeCss(themeName: string): string {
    const theme = PREVIEW_THEMES[themeName] || PREVIEW_THEMES[DEFAULT_PREVIEW_THEME];
    return theme.css;
}

/**
 * Get the background color of a preview theme by name.
 *
 * @param themeName - Theme key (e.g. 'github-light'). Falls back to the default theme if unknown.
 * @returns CSS background color string (e.g. '#ffffff').
 */
export function getThemeBgColor(themeName: string): string {
    const theme = PREVIEW_THEMES[themeName] || PREVIEW_THEMES[DEFAULT_PREVIEW_THEME];
    return theme.bg;
}
