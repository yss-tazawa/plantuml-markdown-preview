/**
 * @module link-open
 * @description Links in the preview, the Reading View and the revision preview that open a file:
 * which clicks the page hands to the extension, where a link points, and how its target opens.
 * Free of the `vscode` module and of Node modules so the webview script bundles it too; the
 * extension passes in the path functions and the Markdown test ({@link LinkPathEnv}).
 *
 * Key behaviors:
 * - Follows the built-in Markdown preview: a path without a scheme and a `file:` URI open,
 *   other schemes are left to the webview, `#…` jumps in the page
 * - A path starting with `/` is taken from the workspace folder; `//host/…` and `\\host\…`
 *   never open, so no path on the network is looked up
 * - A path with no extension, or one the built-in preview does not know, also tries `.md`
 */
import type { PlatformPath } from 'path';

/** Longest `href` the extension opens: PATH_MAX on Linux (4096 bytes), percent-encoded (× 3). */
export const MAX_LINK_HREF_LENGTH = 12288;

/** Extensions the built-in preview links to as they are (`knownLinkedToFileExtensions`), with the dot. */
export const KNOWN_LINKED_TO_FILE_EXTENSIONS: readonly string[] = [
    '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tiff',
];

/** Extensions of the diagram files a Reading View opens (lowercase, with the dot). */
export const DIAGRAM_LINK_EXTENSIONS: readonly string[] = ['.puml', '.plantuml', '.mmd', '.mermaid', '.d2'];

/** What a click on a link does in the page. */
export type LinkClickAction = 'inPage' | 'open' | 'block' | 'default';

/**
 * Decode percent-encoding, keeping the value as it is when it is not valid.
 *
 * @param value - Text to decode.
 * @returns The decoded text, or the text itself.
 */
function decodeOrKeep(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/**
 * Decide what a click on a link does in the page. A one-letter scheme followed by `/`, `\` or
 * `%5C` is a Windows drive (markdown-it writes `\` as `%5C`).
 *
 * @param href - The link's `href` (or `xlink:href`) attribute as written.
 * @returns `inPage` for `#…`; `open` for a path without a scheme and a `file:` URI; `block` for
 *   `//host/…` and `\\host\…` (the click does nothing); `default` for any other scheme.
 */
export function linkClickAction(href: string): LinkClickAction {
    if (href.startsWith('#')) return 'inPage';
    const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(href);
    if (scheme) {
        const rest = href.slice(scheme[0].length);
        const drive = scheme[1].length === 1 && /^(?:[\\/]|%5c)/i.test(rest);
        if (!drive) return scheme[1].toLowerCase() === 'file' ? 'open' : 'default';
    }
    if (href.startsWith('//') || decodeOrKeep(href).startsWith('\\\\')) return 'block';
    return 'open';
}

/** What the extension needs from the platform to resolve and classify a link. */
export interface LinkPathEnv {
    /** Path functions of the platform the files are on (`path`, or `path.posix` / `path.win32`). */
    path: PlatformPath;
    /** Whether the preview opens a file: `isMarkdownFile` (markdown-files.ts). */
    isMarkdown(filePath: string, document?: { languageId: string }): boolean;
}

/** Where a link points. */
export type ResolvedLink =
    /** A path on disk and the text after `#` as written (empty when none). */
    | { kind: 'path'; path: string; fragment: string }
    /** A path starting with `/` while no workspace is open. */
    | { kind: 'noWorkspace' };

/**
 * Resolve a link to a path. The text after `?` and after `#` is cut off before the
 * percent-encoding is decoded, so `%23` and `%3F` stay in the name.
 *
 * @param href - The link's `href`, one {@link linkClickAction} gives `open`.
 * @param sourcePath - Absolute path of the file the view shows; a relative path is taken from its folder.
 * @param workspaceFolder - Folder a path starting with `/` is taken from: the workspace folder
 *   of the file, or the first one when the file is in none; undefined when no workspace is open.
 * @param env - Path functions of the platform.
 * @returns Where the link points, or null for one that is not opened (`//host/…`, `\\host\…`,
 *   a `file:` URI naming another host).
 */
export function resolveLinkHref(href: string, sourcePath: string, workspaceFolder: string | undefined, env: LinkPathEnv): ResolvedLink | null {
    const p = env.path;
    const hashAt = href.indexOf('#');
    const fragment = hashAt < 0 ? '' : href.slice(hashAt + 1);
    let rest = hashAt < 0 ? href : href.slice(0, hashAt);
    const queryAt = rest.indexOf('?');
    if (queryAt >= 0) rest = rest.slice(0, queryAt);

    const fileUri = /^file:/i.test(rest);
    if (fileUri) {
        rest = rest.slice('file:'.length);
        if (rest.startsWith('//')) {
            const slashAt = rest.indexOf('/', 2);
            const host = rest.slice(2, slashAt < 0 ? rest.length : slashAt);
            if (host !== '' && host.toLowerCase() !== 'localhost') return null;
            rest = rest.slice(2 + host.length);
        }
    }
    if (rest.startsWith('//')) return null;
    let decoded = decodeOrKeep(rest);
    if (decoded.startsWith('\\\\') || decoded.startsWith('//')) return null;

    const windows = p.sep === '\\';
    const drive = /^[a-zA-Z]:[\\/]/;
    if (fileUri) {
        // file:///C:/x/a.md names C:/x/a.md.
        if (decoded.startsWith('/') && drive.test(decoded.slice(1))) decoded = decoded.slice(1);
        const filePath = p.normalize(decoded);
        // On Windows, `/\host/share` and `\/host/share` normalize to `\\host\share`.
        if (windows && filePath.startsWith('\\\\')) return null;
        return { kind: 'path', path: filePath, fragment };
    }
    if (decoded === '') return { kind: 'path', path: sourcePath, fragment };
    if (drive.test(decoded)) return { kind: 'path', path: p.normalize(decoded), fragment };
    if (decoded.startsWith('/') || (windows && decoded.startsWith('\\'))) {
        if (workspaceFolder === undefined) return { kind: 'noWorkspace' };
        return { kind: 'path', path: p.join(workspaceFolder, decoded), fragment };
    }
    return { kind: 'path', path: p.resolve(p.dirname(sourcePath), decoded), fragment };
}

/**
 * The path with `.md` added, which the built-in preview tries when a link's file or folder is
 * not there: for a path with no extension or one it does not link to as it is.
 *
 * @param filePath - Absolute path a link resolved to.
 * @param env - Path functions of the platform and the Markdown test.
 * @returns The path with `.md`, or null for a Markdown file and a known extension (`.png`).
 */
export function markdownFallbackPath(filePath: string, env: LinkPathEnv): string | null {
    if (env.isMarkdown(filePath)) return null;
    const ext = env.path.extname(filePath).toLowerCase();
    if (ext !== '' && KNOWN_LINKED_TO_FILE_EXTENSIONS.includes(ext)) return null;
    return filePath + '.md';
}

/** How a link's target opens. */
export type LinkTargetKind = 'markdown' | 'diagram' | 'file' | 'folder' | 'missing';

/** What the extension found at a link's path. */
export interface LinkTargetState {
    /** Whether a file or a folder is there. */
    exists: boolean;
    /** Whether it is a folder. */
    isDirectory: boolean;
    /** Language of the open document of the file, if any. */
    languageId?: string;
}

/**
 * Decide how a link's target opens. A Markdown file is judged as the preview judges it: an
 * open document by its language, a closed file by its extension.
 *
 * @param filePath - Absolute path the link resolved to.
 * @param state - What is at the path.
 * @param env - Path functions of the platform and the Markdown test.
 * @returns The kind of target.
 */
export function classifyLinkTarget(filePath: string, state: LinkTargetState, env: LinkPathEnv): LinkTargetKind {
    if (!state.exists) return 'missing';
    if (state.isDirectory) return 'folder';
    const document = state.languageId === undefined ? undefined : { languageId: state.languageId };
    if (env.isMarkdown(filePath, document)) return 'markdown';
    if (DIAGRAM_LINK_EXTENSIONS.includes(env.path.extname(filePath).toLowerCase())) return 'diagram';
    return 'file';
}

/** Lines (and columns) a link selects in the file it opens, zero-based. */
export interface LineSelection {
    startLine: number;
    startCharacter: number;
    endLine: number;
    endCharacter: number;
}

/**
 * Read the text after `#` of a link to a file that is not Markdown as the built-in preview
 * does: `L10`, `L10,5`, `L10-L20`, `L10,5-L20,3`, `10`, `10-20` (one-based, `L` optional). A
 * range given backwards is turned around.
 *
 * @param fragment - The text after `#`, percent-encoded or not.
 * @returns The selection, or null for any other text and for line 0.
 */
export function parseLineFragment(fragment: string): LineSelection | null {
    let text: string;
    try {
        text = decodeURIComponent(fragment);
    } catch {
        return null;
    }
    const match = /^L?(\d+)(?:,(\d+))?(?:-L?(\d+)(?:,(\d+))?)?$/i.exec(text);
    if (!match) return null;
    let startLine = parseInt(match[1], 10);
    if (!(startLine > 0)) return null;
    let startColumn = match[2] ? parseInt(match[2], 10) : 1;
    let endLine = match[3] ? parseInt(match[3], 10) : startLine;
    if (!(endLine > 0)) return null;
    let endColumn = match[3] ? (match[4] ? parseInt(match[4], 10) : 1) : startColumn;
    if (endLine < startLine || (endLine === startLine && endColumn < startColumn)) {
        [startLine, startColumn, endLine, endColumn] = [endLine, endColumn, startLine, startColumn];
    }
    return {
        startLine: startLine - 1,
        startCharacter: Math.max(0, startColumn - 1),
        endLine: endLine - 1,
        endCharacter: Math.max(0, endColumn - 1),
    };
}
