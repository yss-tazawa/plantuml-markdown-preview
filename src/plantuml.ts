/**
 * @module plantuml
 * @description PlantUML jar wrapper — converts PlantUML text to SVG.
 *
 * Key behaviors:
 * - renderToSvg: PlantUML text -> SVG string (synchronous, SHA-256-cached LRU)
 * - renderToSvgAsync: PlantUML text -> SVG string (asynchronous via child_process.spawn, SHA-256-cached LRU)
 * - renderAllLocal: Render all PlantUML blocks in a single JVM process (batch mode) with fallback to individual rendering
 * - listThemes: Dynamically discover available PlantUML themes via `help themes`
 * - Spawns Java via spawnJava/spawnJavaSync wrappers with -Djava.awt.headless=true (no macOS Dock icon)
 * - Cache key: content + jarPath + javaPath + dotPath + plantumlTheme + Include Path (SHA-256 hash, max 200 entries)
 * - Auto-wraps with @startuml/@enduml if missing
 * - On syntax error: parses -stdrpt:1 structured stderr, displays source context
 *   with error line highlight and line number offset correction
 * - Process errors (Java not found, timeout) and syntax errors are NOT cached
 */
import * as vscode from 'vscode';
import path from 'path';
import type { ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { escapeHtml, ensureStartEndTags, startTagLine, errorHtml, LruCache, computeHash, resolveJavaCommand, spawnJava, spawnJavaSync } from './utils.js';
import type { Config } from './config.js';

/** Resolved config paths with defaults applied. */
interface ResolvedPaths {
    jarPath: string;
    javaPath: string;
    dotPath: string;
    plantumlTheme: string;
}

/**
 * Resolve jar, java, dot paths and theme from config with defaults.
 *
 * @param config - Extension configuration.
 * @returns Resolved path values.
 */
function resolveConfigPaths(config: Config): ResolvedPaths {
    return {
        jarPath: config.plantumlJarPath || '',
        javaPath: config.javaPath || 'java',
        dotPath: config.dotPath || 'dot',
        plantumlTheme: config.plantumlTheme || 'default',
    };
}

/**
 * Resolve the base directory for PlantUML `!include` directives.
 *
 * @param config - Extension configuration containing plantumlIncludePath.
 * @returns The include base directory, or undefined if no workspace is open.
 */
export function resolveIncludePath(config: Pick<Config, 'plantumlIncludePath'>): string | undefined {
    if (config.plantumlIncludePath) {
        if (existsSync(config.plantumlIncludePath)) return config.plantumlIncludePath;
    }
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/**
 * JVM system properties that every diagram-rendering Java process gets (they go before `-jar`).
 *
 * The PlantUML security profile is fixed to INTERNET_WITH_DOTSVG, so `@startdot` diagrams are drawn
 * as SVG. Files read from inside a diagram are then limited to the Include Path folder, which is
 * passed as `plantuml.include.path` (made absolute from the extension host's working directory,
 * like the child's `cwd`). PlantUML splits that property on the Java path separator, so a folder
 * containing it is not passed; without the property no local file can be read from a diagram.
 * Older PlantUML versions treat the unknown profile name as LEGACY.
 *
 * @param config - Extension configuration containing plantumlIncludePath.
 * @returns The `-D` arguments to put before `-jar`.
 */
export function plantumlSecurityArgs(config: Pick<Config, 'plantumlIncludePath'>): string[] {
    const args = ['-DPLANTUML_SECURITY_PROFILE=INTERNET_WITH_DOTSVG'];
    const includePath = resolveIncludePath(config);
    if (includePath) {
        const dir = path.resolve(includePath);
        if (!dir.includes(path.delimiter)) args.push(`-Dplantuml.include.path=${dir}`);
    }
    return args;
}

/**
 * Extract absolute file paths from `!include` directives in a PlantUML block.
 *
 * Recognises `!include`, `!include_once`, `!include_many`, and `!includesub`.
 * For `!includesub` the `file!id` syntax is handled by taking only the file part.
 * Standard-library includes (`<...>`) are ignored.
 *
 * @param block - A single PlantUML source block.
 * @param basePath - Base directory for resolving relative include paths.
 * @returns Array of resolved absolute file paths.
 */
export function extractIncludePaths(block: string, basePath: string): string[] {
    const paths: string[] = [];
    const re = /^\s*!include(?:_once|_many|sub)?\s+(.+)/gm;
    let m;
    while ((m = re.exec(block)) !== null) {
        const raw = m[1].trim();
        // Extract file part from !includesub "file!id" syntax
        const file = raw.replace(/^["']|["']$/g, '').split('!')[0];
        if (!file || file.startsWith('<')) continue; // Skip stdlib includes
        const abs = path.isAbsolute(file) ? file : path.resolve(basePath, file);
        paths.push(abs);
    }
    return paths;
}

/**
 * Extract the resolved absolute include path from a single line of PlantUML source.
 *
 * @param line - A single line of text.
 * @param basePath - Base directory for resolving relative include paths.
 * @returns The resolved absolute file path, or `null` if the line has no include directive.
 */
export function extractIncludeFromLine(line: string, basePath: string): string | null {
    const m = /^\s*!include(?:_once|_many|sub)?\s+(.+)/.exec(line);
    if (!m) return null;
    const raw = m[1].trim();
    const file = raw.replace(/^["']|["']$/g, '').split('!')[0];
    if (!file || file.startsWith('<')) return null;
    return path.isAbsolute(file) ? file : path.resolve(basePath, file);
}

/**
 * Collect all absolute `!include` file paths from the PlantUML blocks of a Markdown document.
 *
 * Resolves every `!include` directive in each block to an absolute path.
 *
 * @param blocks - PlantUML source texts.
 * @param config - Extension configuration (used to resolve the include base path).
 * @returns Set of absolute file paths referenced by `!include` directives.
 */
export function collectIncludePaths(blocks: readonly string[], config: Config): Set<string> {
    const result = new Set<string>();
    const basePath = resolveIncludePath(config);
    if (!basePath) return result;
    for (const block of blocks) {
        for (const p of extractIncludePaths(block, basePath)) {
            result.add(p);
        }
    }
    return result;
}

/** Set of currently in-flight render child processes (for cleanup on deactivate). */
const activeChildren = new Set<ChildProcess>();

/** LRU cache mapping SHA-256 hash -> SVG string. */
const cache = new LruCache<string>(200);
/** Raised when the caches are cleared: a render started before does not go into them. */
let cacheGeneration = 0;

/** Cache key for the last successful theme list fetch. Format: `jarPath + '\0' + javaPath`. */
let themeCacheKey = '';
/** Cached theme list from the last successful fetch. */
let themeCacheResult: string[] | null = null;
/** Key of the currently in-flight theme fetch, used for deduplication. */
let themePendingKey = '';
/** Promise of the currently in-flight theme fetch, used for deduplication. */
let themePendingPromise: Promise<string[]> | null = null;
/**
 * Reference to the in-flight theme fetch child process for cleanup on deactivate.
 * Managed separately from activeChildren because theme fetching is not a render
 * operation — it has its own lifecycle (clearCache kills it, deactivate kills it).
 */
let themePendingChild: ChildProcess | null = null;

/** Representative themes used when dynamic discovery fails (old PlantUML versions). */
const FALLBACK_PLANTUML_THEMES = [
    'cerulean', 'cyborg', 'mars', 'sketchy', 'vibrant',
];

/** Prepared render context extracted from config and PlantUML content. */
interface RenderContext {
    javaPath: string;
    args: string[];
    content: string;
    trimmed: string;
    /** Lines PlantUML counts before the source (its added tag); negative when the source has lines before its own. */
    lineOffset: number;
    hash: string;
    includePath: string | undefined;
}

/**
 * Extract common render context from config and PlantUML content.
 *
 * Normalises config defaults, ensures @startuml/@enduml tags, computes the
 * SHA-256 cache key, and builds the Java CLI args array.
 * Returns `{ error }` (with an error HTML string) when jarPath is missing.
 *
 * @param pumlContent - Raw PlantUML source text.
 * @param config - Paths and theme settings for the PlantUML invocation.
 * @returns Render context on success, or error HTML on failure.
 */
function prepareRenderContext(pumlContent: string, config: Config): { ctx: RenderContext } | { error: string } {
    const { jarPath, javaPath, dotPath, plantumlTheme } = resolveConfigPaths(config);

    if (!jarPath) {
        return { error: errorHtml(
            vscode.l10n.t('PlantUML jar is not configured.') + '<br>' +
            '<code>plantumlMarkdownPreview.plantumlJarPath</code>'
        ) };
    }

    const trimmed = pumlContent.trim();
    const startLine = startTagLine(trimmed);
    const lineOffset = startLine === -1 ? 1 : -startLine;
    const content = ensureStartEndTags(trimmed);
    const includePath = resolveIncludePath(config);
    const hash = computeHash(content, jarPath, resolveJavaCommand(javaPath), dotPath, plantumlTheme, includePath ?? '');

    const args = ['-Djava.awt.headless=true', ...plantumlSecurityArgs(config), '-jar', jarPath, '-pipe', '-tsvg', '-charset', 'UTF-8', '-stdrpt:1'];
    if (dotPath !== 'dot') {
        args.push('-graphvizdot', dotPath);
    }
    if (plantumlTheme !== 'default') {
        args.push('-theme', plantumlTheme);
    }

    return { ctx: { javaPath, args, content, trimmed, lineOffset, hash, includePath } };
}

/**
 * Render PlantUML text to an SVG string (synchronous).
 *
 * Used only by VS Code's built-in Markdown preview (markdown-it plugin API is synchronous
 * and cannot await Promises). The custom preview panel uses renderToSvgAsync() instead.
 *
 * Spawns `java -jar plantuml.jar -pipe -tsvg` with the given content piped via stdin.
 * Results are cached in a SHA-256-keyed LRU map (max 200 entries).
 * Process errors and syntax errors are NOT cached so re-edits are always re-evaluated.
 *
 * @param pumlContent - Raw PlantUML source text (with or without @startuml/@enduml).
 * @param config - Paths and theme settings for the PlantUML invocation.
 * @returns SVG markup on success, or a styled HTML error div on failure.
 */
export function renderToSvg(pumlContent: string, config: Config): string {
    const prepared = prepareRenderContext(pumlContent, config);
    if ('error' in prepared) return prepared.error;
    const { javaPath, args, content, trimmed, lineOffset, hash, includePath } = prepared.ctx;

    const cached = cache.get(hash);
    if (cached !== undefined) return cached;

    const result = spawnJavaSync(
        javaPath,
        args,
        {
            input: content,
            encoding: 'utf8',
            timeout: 15000,
            // SIGTERM allows Java to clean up temporary files gracefully on timeout.
            killSignal: 'SIGTERM',
            cwd: includePath,
        }
    );

    if (result.error) {
        return errorHtml(vscode.l10n.t('PlantUML execution error: {0}', escapeHtml(result.error.message)));
    }

    if (result.status !== 0) {
        return buildErrorMessage(result.stderr, trimmed, lineOffset, result.status ?? -1);
    }

    const svg = result.stdout;
    cache.set(hash, svg);
    return svg;
}

/**
 * Render PlantUML text to an SVG string (asynchronous).
 *
 * Non-blocking variant of renderToSvg(). Spawns `java -jar plantuml.jar -pipe -tsvg`
 * using the async `spawn` API so the extension host event loop is not blocked.
 * Shares the same SHA-256-keyed LRU cache as the synchronous version.
 *
 * @param pumlContent - Raw PlantUML source text (with or without @startuml/@enduml).
 * @param config - Paths and theme settings for the PlantUML invocation.
 * @param [signal] - Optional signal to cancel the child process.
 * @returns SVG markup on success, or a styled HTML error div on failure.
 */
export function renderToSvgAsync(pumlContent: string, config: Config, signal?: AbortSignal): Promise<string> {
    const prepared = prepareRenderContext(pumlContent, config);
    if ('error' in prepared) return Promise.resolve(prepared.error);
    const { javaPath, args, content, trimmed, lineOffset, hash, includePath } = prepared.ctx;

    const cached = cache.get(hash);
    if (cached !== undefined) return Promise.resolve(cached);

    if (signal?.aborted) return Promise.resolve('');

    const generation = cacheGeneration;
    return new Promise<string>((resolve) => {
        const child = spawnJava(javaPath, args, { stdio: ['pipe', 'pipe', 'pipe'], cwd: includePath });
        activeChildren.add(child);
        const stdoutBufs: Buffer[] = [];
        const stderrBufs: Buffer[] = [];
        let settled = false;

        const settle = (value: string) => {
            if (settled) return;
            settled = true;
            activeChildren.delete(child);
            resolve(value);
        };

        // Kill child process when abort signal fires
        const onAbort = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            child.kill('SIGTERM');
            settle('');
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            settle(errorHtml(vscode.l10n.t('PlantUML execution error: {0}', vscode.l10n.t('Timed out'))));
        }, 15000);

        child.stdout!.on('data', (chunk: Buffer) => { stdoutBufs.push(chunk); });
        child.stderr!.on('data', (chunk: Buffer) => { stderrBufs.push(chunk); });

        child.on('error', (err: Error) => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            settle(errorHtml(vscode.l10n.t('PlantUML execution error: {0}', escapeHtml(err.message))));
        });

        child.on('close', (code: number | null) => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            if (settled) return;

            if (code !== 0) {
                const stderr = Buffer.concat(stderrBufs).toString('utf8');
                settle(buildErrorMessage(stderr, trimmed, lineOffset, code ?? -1));
                return;
            }

            const stdout = Buffer.concat(stdoutBufs).toString('utf8');
            if (generation === cacheGeneration) cache.set(hash, stdout);
            settle(stdout);
        });

        child.stdin!.on('error', () => {}); // Suppress EPIPE when child exits before stdin is consumed
        try {
            child.stdin!.write(content);
            child.stdin!.end();
        } catch {
            // stdin closed; close/error handler will settle
        }
    });
}

/**
 * Render PlantUML text to a PNG buffer (asynchronous).
 *
 * Spawns `java -jar plantuml.jar -pipe -tpng` and collects binary stdout.
 * Unlike SVG rendering, results are NOT cached (PNG is used only for export).
 *
 * @param pumlContent - Raw PlantUML source text (with or without @startuml/@enduml).
 * @param config - Paths and theme settings for the PlantUML invocation.
 * @param [signal] - Optional signal to cancel the child process.
 * @returns PNG buffer on success, or null on failure.
 */
export function renderToPngAsync(pumlContent: string, config: Config, signal?: AbortSignal): Promise<Buffer | null> {
    const { jarPath, javaPath, dotPath, plantumlTheme } = resolveConfigPaths(config);
    if (!jarPath) return Promise.resolve(null);

    const trimmed = pumlContent.trim();
    const content = ensureStartEndTags(trimmed);
    const includePath = resolveIncludePath(config);

    const args = ['-Djava.awt.headless=true', ...plantumlSecurityArgs(config), '-jar', jarPath, '-pipe', '-tpng', '-charset', 'UTF-8'];
    if (dotPath !== 'dot') args.push('-graphvizdot', dotPath);
    if (plantumlTheme !== 'default') args.push('-theme', plantumlTheme);

    if (signal?.aborted) return Promise.resolve(null);

    return new Promise<Buffer | null>((resolve) => {
        const child = spawnJava(javaPath, args, { stdio: ['pipe', 'pipe', 'pipe'], cwd: includePath });
        activeChildren.add(child);
        const stdoutBufs: Buffer[] = [];
        let settled = false;

        const settle = (value: Buffer | null) => {
            if (settled) return;
            settled = true;
            activeChildren.delete(child);
            resolve(value);
        };

        const onAbort = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            child.kill('SIGTERM');
            settle(null);
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            settle(null);
        }, 15000);

        child.stdout!.on('data', (chunk: Buffer) => { stdoutBufs.push(chunk); });
        child.stderr!.on('data', () => {});  // drain stderr to prevent pipe buffer blocking

        child.on('error', () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            settle(null);
        });

        child.on('close', (code: number | null) => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            if (settled) return;
            if (code !== 0) { settle(null); return; }
            settle(Buffer.concat(stdoutBufs));
        });

        child.stdin!.on('error', () => {});
        try {
            child.stdin!.write(content);
            child.stdin!.end();
        } catch {
            // stdin closed; close/error handler will settle
        }
    });
}

/**
 * Delimiter PlantUML prints after each diagram in batch -pipe mode (`-pipedelimitor`).
 * ASCII on one line, without XML special characters, and not starting with `-`
 * (PlantUML takes the argument after `-pipedelimitor` as its value).
 */
export const PIPE_DELIMITER = 'PMP_PLANTUML_DIAGRAM_END';

/**
 * Split concatenated SVG output from PlantUML -pipe mode into individual SVGs.
 *
 * PlantUML prints {@link PIPE_DELIMITER} on its own line after each diagram it read, error
 * images included, so the output is split on that string (not on lines: the line end is CRLF
 * on Windows and an SVG has no trailing newline) and each part is trimmed. The part after the
 * last delimiter must be empty; anything else (for example an SVG cut off when the JVM died
 * midway) means the output does not match the input. An empty part before it (a diagram that
 * printed nothing) does not match either, so that no empty SVG is cached.
 *
 * @param stdout - Concatenated SVG output from PlantUML.
 * @returns Array of individual SVG strings, or null when a part is empty or output follows the last delimiter.
 */
export function splitSvgOutput(stdout: string): string[] | null {
    const parts = stdout.split(PIPE_DELIMITER).map(p => p.trim());
    const rest = parts.pop();
    if (rest || parts.some(p => !p)) return null;
    return parts;
}

/**
 * Detect whether an SVG is a PlantUML error diagram (syntax error, or Graphviz missing).
 *
 * Error SVGs should not be cached so that re-renders after a fix produce
 * corrected output. Uses broad OR matching so that false positives
 * (valid SVGs mistakenly flagged) are harmless — they simply trigger
 * an individual re-render that produces the correct result.
 *
 * @param svg - Individual SVG string from PlantUML.
 * @returns true if the SVG appears to be an error diagram.
 */
function isErrorSvg(svg: string): boolean {
    return /\[From string \(line \d+\)\s*\]/.test(svg) || svg.includes('Syntax Error') || svg.includes('Dot/Graphviz installation');
}

/**
 * Spawn a single JVM process for batch PlantUML rendering.
 *
 * @param javaPath - Java path config value.
 * @param args - CLI arguments for the JVM.
 * @param stdinPayload - Concatenated PlantUML content.
 * @param timeout - Process timeout in ms.
 * @param signal - Optional abort signal.
 * @param [cwd] - Working directory for the child process (PlantUML include resolution).
 * @returns Stdout content on success.
 * @throws Error on spawn failure, timeout, abort, or non-zero exit with empty stdout.
 */
function spawnBatchJvm(javaPath: string, args: string[], stdinPayload: string, timeout: number, signal?: AbortSignal, cwd?: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
        const child = spawnJava(javaPath, args, { stdio: ['pipe', 'pipe', 'pipe'], cwd });
        activeChildren.add(child);
        const stdoutBufs: Buffer[] = [];
        let settled = false;

        const settle = (value: string | Error) => {
            if (settled) return;
            settled = true;
            activeChildren.delete(child);
            if (typeof value === 'string') resolve(value);
            else reject(value);
        };

        const onAbort = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            child.kill('SIGTERM');
            settle(new Error('aborted'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            settle(new Error('Timed out'));
        }, timeout);

        child.stdout!.on('data', (chunk: Buffer) => { stdoutBufs.push(chunk); });
        const stderrBufs: Buffer[] = [];
        child.stderr!.on('data', (chunk: Buffer) => { stderrBufs.push(chunk); });

        child.on('error', (err: Error) => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            settle(err);
        });

        child.on('close', (code: number | null) => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            if (settled) return;
            const stdout = Buffer.concat(stdoutBufs).toString('utf8');
            if (code !== 0 && !stdout.trim()) {
                const stderr = Buffer.concat(stderrBufs).toString('utf8').trim();
                settle(new Error(`Process exited with code ${code ?? 'null'}${stderr ? `: ${stderr}` : ''}`));
            } else {
                // Non-zero exit with stdout: PlantUML may embed errors as SVG.
                // The caller (renderBatchLocal) detects these via isErrorSvg
                // and re-renders them individually for detailed error messages.
                settle(stdout);
            }
        });

        child.stdin!.on('error', () => {});
        try {
            child.stdin!.write(stdinPayload);
            child.stdin!.end();
        } catch {
            // stdin closed; event handler will settle
        }
    });
}

/**
 * Fall back to individual sequential rendering when batch mode fails.
 *
 * Renders each block one at a time via renderToSvgAsync, preserving the
 * per-diagram error handling (with -stdrpt:1 parsing).
 *
 * @param uncached - Blocks that were not in cache.
 * @param results - Map to populate with rendered results.
 * @param config - Paths and theme settings.
 * @param signal - Optional abort signal.
 * @returns Updated results map.
 */
async function fallbackToIndividual(
    uncached: { trimmed: string }[],
    results: Map<string, string>,
    config: Config,
    signal?: AbortSignal,
): Promise<Map<string, string>> {
    for (const block of uncached) {
        if (signal?.aborted) break;
        const svg = await renderToSvgAsync(block.trimmed, config, signal);
        results.set(block.trimmed, svg);
    }
    return results;
}

/**
 * Render multiple PlantUML blocks in a single JVM process (batch mode).
 *
 * Sends all uncached blocks to one JVM via stdin in -pipe mode. Each block
 * is wrapped with @startuml/@enduml, concatenated, and piped as a single
 * stdin payload. The concatenated SVG output is split on {@link PIPE_DELIMITER}.
 *
 * Falls back to individual rendering (via renderToSvgAsync) if the batch
 * JVM fails or produces an unexpected number of SVGs.
 *
 * @param blocks - Array of raw PlantUML source texts.
 * @param config - Paths and theme settings.
 * @param signal - Optional abort signal.
 * @returns Map of trimmed content -> SVG string.
 */
async function renderBatchLocal(blocks: string[], config: Config, signal?: AbortSignal): Promise<Map<string, string>> {
    const results = new Map<string, string>();
    const { jarPath, javaPath, dotPath, plantumlTheme } = resolveConfigPaths(config);

    if (!jarPath) {
        const err = errorHtml(
            vscode.l10n.t('PlantUML jar is not configured.') + '<br>' +
            '<code>plantumlMarkdownPreview.plantumlJarPath</code>'
        );
        for (const b of blocks) results.set(b.trim(), err);
        return results;
    }

    // Deduplicate and separate cached from uncached
    const includePath = resolveIncludePath(config);
    const seen = new Set<string>();
    const uncached: { trimmed: string; content: string; hash: string }[] = [];

    for (const raw of blocks) {
        const trimmed = raw.trim();
        if (seen.has(trimmed)) continue;
        seen.add(trimmed);
        const content = ensureStartEndTags(trimmed);
        const hash = computeHash(content, jarPath, resolveJavaCommand(javaPath), dotPath, plantumlTheme, includePath ?? '');
        const cached = cache.get(hash);
        if (cached !== undefined) {
            results.set(trimmed, cached);
        } else {
            uncached.push({ trimmed, content, hash });
        }
    }

    if (uncached.length === 0 || signal?.aborted) return results;

    // Build batch JVM args (no -stdrpt:1 — per-diagram stderr not parseable in batch)
    const args = ['-Djava.awt.headless=true', ...plantumlSecurityArgs(config), '-jar', jarPath, '-pipe', '-tsvg', '-charset', 'UTF-8',
        '-pipedelimitor', PIPE_DELIMITER];
    if (dotPath !== 'dot') args.push('-graphvizdot', dotPath);
    if (plantumlTheme !== 'default') args.push('-theme', plantumlTheme);

    // Dynamic timeout: 15s base + 5s per additional block, max 60s
    const timeout = Math.min(15000 + (uncached.length - 1) * 5000, 60000);

    const generation = cacheGeneration;
    // Concatenate all blocks into single stdin payload
    const stdinPayload = uncached.map(b => b.content).join('\n');

    try {
        const stdout = await spawnBatchJvm(javaPath, args, stdinPayload, timeout, signal, includePath);
        const svgs = splitSvgOutput(stdout);

        if (!svgs || svgs.length !== uncached.length) {
            // Output count mismatch: fall back to individual rendering
            return fallbackToIndividual(uncached, results, config, signal);
        }

        // Re-render error SVGs individually to get detailed error messages
        // (with -stdrpt:1 line numbers) instead of PlantUML's raw error SVG.
        // This also makes isErrorSvg false positives harmless — the individual
        // re-render simply produces the correct SVG and caches it normally.
        const errorIndices: number[] = [];
        for (let i = 0; i < uncached.length; i++) {
            const svg = svgs[i];
            if (isErrorSvg(svg)) {
                errorIndices.push(i);
            } else {
                if (generation === cacheGeneration) cache.set(uncached[i].hash, svg);
                results.set(uncached[i].trimmed, svg);
            }
        }
        for (const i of errorIndices) {
            if (signal?.aborted) break;
            const detailed = await renderToSvgAsync(uncached[i].trimmed, config, signal);
            results.set(uncached[i].trimmed, detailed);
        }
    } catch (e) {
        // Batch JVM failed: fall back to individual rendering
        console.warn('[plantuml] Batch rendering failed, falling back to individual rendering:', e);
        return fallbackToIndividual(uncached, results, config, signal);
    }

    return results;
}

/**
 * Render multiple PlantUML blocks to SVGs using batch mode (single JVM).
 *
 * All uncached blocks are sent to a single JVM process, eliminating the
 * per-diagram JVM startup overhead. Falls back to individual rendering
 * if batch mode fails.
 *
 * @param blocks - Array of PlantUML source texts.
 * @param config - Paths and theme settings.
 * @param [signal] - Optional signal to cancel remaining child processes.
 * @returns Map of trimmed content -> SVG string.
 */
export function renderAllLocal(blocks: string[], config: Config, signal?: AbortSignal): Promise<Map<string, string>> {
    return renderBatchLocal(blocks, config, signal);
}

/**
 * Build a user-facing error message HTML from PlantUML stderr and source code.
 *
 * Parses -stdrpt:1 structured output to extract line number and label,
 * then renders source context (first 5 lines + error neighborhood) with
 * the error line highlighted. Falls back to raw stderr when the structured
 * format is not available.
 *
 * @param stderr - Standard error output from the PlantUML process.
 * @param displayContent - Original PlantUML source (without auto-added tags).
 * @param lineOffset - Lines PlantUML counts before the source: 1 for the tag ensureStartEndTags prepends, negative for lines before the source's own `@start` tag.
 * @param exitCode - Process exit code (used in fallback message).
 * @returns Styled HTML error div ready for Webview insertion.
 */
function buildErrorMessage(stderr: string, displayContent: string, lineOffset: number, exitCode: number): string {
    if (stderr.includes('UnsupportedClassVersionError') || stderr.includes('class file version')) {
        return errorHtml(
            vscode.l10n.t('The bundled PlantUML requires Java 11 or later. Your Java version is too old. Please upgrade Java.')
        );
    }

    const parsed = parseStdrpt(stderr);
    const lines = displayContent.split('\n');

    if (parsed) {
        const lineNumber = parsed.lineNumber - lineOffset;
        const label = parsed.label;
        let msg = `<strong>${escapeHtml(label)} (line ${lineNumber + 1})</strong>`;

        if (lineNumber >= 0 && lineNumber < lines.length) {
            // Show first few lines + error context, skip middle section
            const HEAD = 5;
            const CONTEXT_BEFORE = 15;
            const CONTEXT_AFTER = 2;
            const headEnd = Math.min(HEAD - 1, lines.length - 1);
            const ctxStart = Math.max(0, lineNumber - CONTEXT_BEFORE);
            const ctxEnd = Math.min(lines.length - 1, lineNumber + CONTEXT_AFTER);
            const pad = String(ctxEnd + 1).length;
            // Don't skip if the gap is less than 3 lines
            const skipStart = headEnd + 1;
            const skipEnd = ctxStart - 1;
            const skipping = skipEnd >= skipStart + 2;

            msg += '<pre style="margin:0.5em 0 0;white-space:pre-wrap;font-size:0.85em;line-height:1.5;' +
                   'background:#fff5f5;padding:0.4em 0.6em;border-radius:3px;">';

            /**
             * Render a single source line with line number gutter and optional error highlight.
             *
             * Appends the formatted line to the `msg` accumulator. The error line
             * (matching `lineNumber`) is rendered with a red background and `>>` marker.
             *
             * @param i - Zero-based line index into the `lines` array.
             */
            const renderLine = (i: number): void => {
                const num = String(i + 1).padStart(pad);
                if (i === lineNumber) {
                    msg += `<span style="display:inline-block;width:100%;background:#fdd;color:#c00;font-weight:bold;">&gt;&gt; ${num} | ${escapeHtml(lines[i])}</span>\n`;
                } else {
                    msg += `   ${num} | ${escapeHtml(lines[i])}\n`;
                }
            };

            if (skipping) {
                for (let i = 0; i <= headEnd; i++) renderLine(i);
                const skippedCount = skipEnd - skipStart + 1;
                msg += `\n   ... ( skipping ${skippedCount} lines ) ...\n\n`;
                for (let i = ctxStart; i <= ctxEnd; i++) renderLine(i);
            } else {
                for (let i = 0; i <= ctxEnd; i++) renderLine(i);
            }

            msg += '</pre>';
        }

        return errorHtml(msg);
    }

    // Fallback when -stdrpt:1 format is not supported: show stderr as-is
    const msg = (stderr && stderr.trim()) || `exit code ${exitCode}`;
    return errorHtml(vscode.l10n.t('PlantUML error:') + `<br><pre style="margin:0.4em 0 0;white-space:pre-wrap;font-size:0.85em;">${escapeHtml(msg)}</pre>`);
}

/**
 * Parse PlantUML -stdrpt:1 formatted stderr into structured fields.
 *
 * Expected format (one key=value per line):
 *   lineNumber=42
 *   label=Syntax Error?
 *
 * @param stderr - Raw stderr from the PlantUML process.
 * @returns Parsed result with 0-indexed lineNumber (converted from PlantUML's
 *   1-indexed output), or null if the format is not recognized. The caller must
 *   further subtract lineOffset to account for any auto-prepended tags.
 */
function parseStdrpt(stderr: string): { lineNumber: number; label: string } | null {
    if (!stderr) return null;

    const lineNumberMatch = stderr.match(/^lineNumber=(\d+)$/m);
    const labelMatch = stderr.match(/^label=(.+)$/m);

    if (!lineNumberMatch) return null;

    return {
        lineNumber: parseInt(lineNumberMatch[1], 10) - 1, // 1-indexed -> 0-indexed
        label: labelMatch ? labelMatch[1] : 'Error'
    };
}

/**
 * Return cached PlantUML themes (synchronous, cache-only).
 *
 * Returns the in-memory cache populated by a prior listThemesAsync() call.
 * If no cache exists, returns a hardcoded fallback list of representative themes.
 *
 * @param config - Jar and Java paths for cache key matching.
 * @returns Array of theme name strings.
 */
export function listThemes(config: Pick<Config, 'plantumlJarPath' | 'javaPath'>): string[] {
    const jarPath = config.plantumlJarPath || '';
    const javaPath = config.javaPath || 'java';
    if (!jarPath) return FALLBACK_PLANTUML_THEMES;

    const key = jarPath + '\0' + javaPath;
    if (themeCacheKey === key && themeCacheResult) return themeCacheResult;
    return FALLBACK_PLANTUML_THEMES;
}

/**
 * Fetch PlantUML themes asynchronously via `help themes` command.
 *
 * Spawns a Java process with `@startuml\nhelp themes\n@enduml` as stdin and
 * parses the -tutxt output to extract available theme names.
 * Results are cached in memory. Concurrent calls with the same config are
 * deduplicated (returns the same in-flight Promise).
 *
 * @param config - Jar and Java paths, and the include path Java runs in.
 * @returns Resolves to an array of theme names, or fallback list on error.
 */
export function listThemesAsync(config: Pick<Config, 'plantumlJarPath' | 'javaPath' | 'plantumlIncludePath'>): Promise<string[]> {
    const jarPath = config.plantumlJarPath || '';
    const javaPath = config.javaPath || 'java';
    if (!jarPath) return Promise.resolve(FALLBACK_PLANTUML_THEMES);

    const key = jarPath + '\0' + javaPath;
    if (themeCacheKey === key && themeCacheResult) return Promise.resolve(themeCacheResult);

    // Deduplicate concurrent calls: return the in-flight promise if one exists for the same key
    if (themePendingPromise && themePendingKey === key) return themePendingPromise;

    // Kill the previous in-flight child process if config key changed
    if (themePendingChild) {
        themePendingChild.kill();
        themePendingChild = null;
    }

    themePendingKey = key;
    const promise = new Promise<string[]>((resolve) => {
        const child = spawnJava(
            javaPath,
            ['-Djava.awt.headless=true', ...plantumlSecurityArgs(config), '-jar', jarPath, '-pipe', '-tutxt', '-charset', 'UTF-8'],
            // Same folder as renders, so a relative javaPath names the same file.
            { stdio: ['pipe', 'pipe', 'pipe'], cwd: resolveIncludePath(config) }
        );
        themePendingChild = child;
        const stdoutBufs: Buffer[] = [];
        let settled = false;

        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            child.kill('SIGTERM');
            if (themePendingPromise === promise) { themePendingPromise = null; themePendingChild = null; }
            resolve(FALLBACK_PLANTUML_THEMES);
        }, 15000);

        child.stdout!.on('data', (chunk: Buffer) => { stdoutBufs.push(chunk); });
        child.stderr!.on('data', () => {}); // drain stderr

        child.on('error', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (themePendingPromise === promise) { themePendingPromise = null; themePendingChild = null; }
            resolve(FALLBACK_PLANTUML_THEMES);
        });

        child.on('close', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (themePendingPromise === promise) { themePendingPromise = null; themePendingChild = null; }
            const stdout = Buffer.concat(stdoutBufs).toString('utf8');
            if (!stdout) { resolve(FALLBACK_PLANTUML_THEMES); return; }
            const themes = parseHelpThemes(stdout);
            if (themes.length === 0) { resolve(FALLBACK_PLANTUML_THEMES); return; }
            themeCacheKey = key;
            themeCacheResult = themes;
            resolve(themes);
        });

        child.stdin!.on('error', () => {}); // suppress EPIPE
        try {
            child.stdin!.write('@startuml\nhelp themes\n@enduml');
            child.stdin!.end();
        } catch {
            // stdin closed; event handlers will settle
        }
    });
    themePendingPromise = promise;
    return themePendingPromise;
}

/**
 * Pre-fetch themes in the background (fire-and-forget).
 *
 * Call this at preview open time so the cache is warm when the user
 * opens the theme QuickPick menu. Errors are silently swallowed.
 *
 * @param config - Jar and Java paths, and the include path Java runs in.
 */
export function prefetchThemes(config: Pick<Config, 'plantumlJarPath' | 'javaPath' | 'plantumlIncludePath'>): void {
    listThemesAsync(config).catch((err) => {
        console.warn('[plantuml] Theme prefetch failed:', err);
    });
}

/** Clear all caches, so that the next render draws every diagram again. Renders in progress go on. */
export function clearCache(): void {
    cache.clear();
    cacheGeneration++;
    themeCacheKey = '';
    themeCacheResult = null;
    themePendingKey = '';
    themePendingPromise = null;
    if (themePendingChild) {
        themePendingChild.kill();
        themePendingChild = null;
    }
}

/** Kill the render child processes in progress. Called from deactivate() when the extension is unloaded. */
export function stopRenders(): void {
    for (const child of activeChildren) {
        child.kill('SIGTERM');
    }
    activeChildren.clear();
}

/**
 * Parse theme names from PlantUML `help themes` text output (-tutxt format).
 *
 * Scans for the "The possible themes are" header line, then collects all
 * subsequent non-empty, non-"_none_" lines as theme names.
 *
 * @param output - Raw text output from PlantUML `help themes`.
 * @returns Array of theme name strings (may be empty).
 */
function parseHelpThemes(output: string): string[] {
    const lines = output.split('\n');
    let inList = false;
    const themes: string[] = [];

    for (const line of lines) {
        const trimmed = line.trim();
        if (!inList) {
            if (trimmed.startsWith('The possible themes are')) {
                inList = true;
            }
            continue;
        }
        if (!trimmed || trimmed === '_none_') continue;
        themes.push(trimmed);
    }

    return themes;
}
