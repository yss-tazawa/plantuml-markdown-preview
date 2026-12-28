/**
 * @module link-open
 * @description Links in the preview, the Reading View and the revision preview that open a file:
 * which clicks the page hands to the extension, where a link points, and how its target opens.
 * Free of the `vscode` module and of Node modules so the webview script bundles it too; the
 * extension passes in the path functions and the Markdown test ({@link LinkPathEnv}).
 *
 * Key behaviors:
 * - Opens the same links as the built-in Markdown preview: a path without a scheme and a `file:`
 *   URI open, other schemes are left to the webview, `#…` jumps in the page
 * - A `file:` URI without `//` is a full path when `/` or a drive follows (`file:/x/a.md`), and
 *   is taken from the folder of the file otherwise (`file:a.md`, like `a.md`)
 * - A path starting with `/` is taken from the workspace folder; `//host/…` and `\\host\…`
 *   never open, so no path on the network is looked up
 * - A path, or a `file:` URI, names the file as written, `?` and `#` included; when nothing is
 *   there, a `#` after a file name with an extension starts the heading or lines (`a.md#h`,
 *   `notes.txt#L10`), and `a#1.md` stays one name
 * - A path with no extension, or one the built-in preview does not know, also tries `.md`,
 *   unless a `#` in it was read as the start of the heading or lines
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
export function decodeOrKeep(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/**
 * Read a link or an image path that starts with `/` (on Windows, also with one `\`), which is
 * taken from the workspace folder.
 *
 * @param href - The path as written, percent-encoded or not.
 * @param p - Path functions of the platform.
 * @returns The decoded path, or null for any other path, `//host/…` and `\\host\…` included.
 */
export function rootedPath(href: string, p: PlatformPath): string | null {
    if (href.startsWith('//')) return null;
    const decoded = decodeOrKeep(href);
    if (decoded.startsWith('\\\\') || decoded.startsWith('//')) return null;
    return decoded.startsWith('/') || (p.sep === '\\' && decoded.startsWith('\\')) ? decoded : null;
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

/** A path on disk and the text after the `#` that ends it in the link. */
export interface LinkPath {
    path: string;
    fragment: string;
}

/** Where a link points. */
export type ResolvedLink =
    /**
     * The whole link as the name of a path on disk, and in `atHash` the link read with a `#` as
     * the start of the text after it, which opens when nothing is at `path`.
     */
    | { kind: 'path'; path: string; atHash?: LinkPath }
    /** A path starting with `/` while no workspace is open. */
    | { kind: 'noWorkspace' };

/**
 * Whether a file name has an extension: one or more characters after its last `.` that is not
 * its first character (`a.md`, not `a.`, `..` or `.gitignore`).
 *
 * @param name - The file name.
 * @returns True when the name has an extension.
 */
function hasExtension(name: string): boolean {
    const dotAt = name.lastIndexOf('.');
    return dotAt > 0 && dotAt < name.length - 1;
}

/**
 * Resolve a link to a path. `?` and `#` stay in the name, and the percent-encoding is decoded
 * (`%23` and `%3F` included). The first `#` in the file name after a part with an extension
 * (`a.md#h`, `notes.txt#L10`, `a.md#1#2`; not `a#1.md`, `.gitignore#x` or `v1.0#old/a.md`) also
 * gives the reading in `atHash`. A `file:` URI is read the same way after the scheme and host.
 *
 * @param href - The link's `href`, one {@link linkClickAction} gives `open`.
 * @param sourcePath - Absolute path of the file the view shows; a relative path is taken from its folder.
 * @param workspaceFolder - Folder a path starting with `/` is taken from: the workspace folder
 *   of the file, or the first one when the file is in none; undefined when no workspace is open.
 * @param env - Path functions of the platform.
 * @returns Where the link points, or null for one that is not opened (`//host/…`, `\\host\…`,
 *   a `file:` URI naming another host or no path).
 */
export function resolveLinkHref(href: string, sourcePath: string, workspaceFolder: string | undefined, env: LinkPathEnv): ResolvedLink | null {
    const resolve = (value: string): ResolvedLink | null => {
        if (!/^file:/i.test(href)) return resolveLocalPath(value, sourcePath, workspaceFolder, env);
        const filePath = resolveFileUri(value, env.path.dirname(sourcePath), env.path);
        return filePath === null ? null : { kind: 'path', path: filePath };
    };
    const whole = resolve(href);
    if (whole?.kind !== 'path') return whole;
    const separator = env.path.sep === '\\' ? /[\\/]/ : /\//;
    // The name starts after the scheme and host of a `file:` URI: `file:.gitignore#x` is not split.
    const start = pathStart(href);
    for (let hashAt = href.indexOf('#', start); hashAt >= 0; hashAt = href.indexOf('#', hashAt + 1)) {
        const fragment = href.slice(hashAt + 1);
        // A `#` in a folder name: `v1.0#old/a.md` is a.md in the folder v1.0#old.
        if (separator.test(decodeOrKeep(fragment))) continue;
        const name = decodeOrKeep(href.slice(start, hashAt)).split(separator).pop()!;
        if (!hasExtension(name)) continue;
        const atHash = resolve(href.slice(0, hashAt));
        return atHash?.kind === 'path' ? { ...whole, atHash: { path: atHash.path, fragment } } : whole;
    }
    return whole;
}

/**
 * Resolve a path without a scheme to a path on disk, keeping `?` and `#` in the name.
 *
 * @param href - The path, percent-encoded or not.
 * @param sourcePath - Absolute path of the file the view shows.
 * @param workspaceFolder - Folder a path starting with `/` is taken from; undefined when no workspace is open.
 * @param env - Path functions of the platform.
 * @returns Where the path points, or null for `//host/…` and `\\host\…`.
 */
function resolveLocalPath(href: string, sourcePath: string, workspaceFolder: string | undefined, env: LinkPathEnv): ResolvedLink | null {
    const p = env.path;
    if (href.startsWith('//')) return null;
    const decoded = decodeOrKeep(href);
    if (decoded.startsWith('\\\\') || decoded.startsWith('//')) return null;
    if (decoded === '') return { kind: 'path', path: sourcePath };
    if (/^[a-zA-Z]:[\\/]/.test(decoded)) return { kind: 'path', path: p.normalize(decoded) };
    if (rootedPath(href, p) !== null) {
        if (workspaceFolder === undefined) return { kind: 'noWorkspace' };
        return { kind: 'path', path: p.join(workspaceFolder, decoded) };
    }
    return { kind: 'path', path: p.resolve(p.dirname(sourcePath), decoded) };
}

/**
 * Where the path of a link starts: after `file:` and its `//host` for a `file:` URI.
 *
 * @param href - The link's `href`.
 * @returns The index of the path in `href`; 0 for a link that is not a `file:` URI.
 */
function pathStart(href: string): number {
    if (!/^file:/i.test(href)) return 0;
    if (!href.startsWith('//', 'file:'.length)) return 'file:'.length;
    const slashAt = href.indexOf('/', 'file://'.length);
    return slashAt < 0 ? href.length : slashAt;
}

/**
 * Resolve a `file:` URI to a path on disk, keeping `?` and `#` in the name.
 *
 * @param href - The `file:` URI.
 * @param baseDirPath - Folder a URI without `//`, `/` or a drive (`file:a.md`) is taken from.
 * @param p - Path functions of the platform.
 * @returns The absolute path, or null for a URI naming another host or no path.
 */
export function resolveFileUri(href: string, baseDirPath: string, p: PlatformPath): string | null {
    const start = pathStart(href);
    const host = href.slice('file://'.length, start);
    if (host !== '' && host.toLowerCase() !== 'localhost') return null;
    const rest = href.slice(start);
    if (rest === '' || rest.startsWith('//')) return null;
    let decoded = decodeOrKeep(rest);
    if (decoded.startsWith('\\\\') || decoded.startsWith('//')) return null;

    // file:///C:/x/a.md names C:/x/a.md.
    if (decoded.startsWith('/') && /^[a-zA-Z]:[\\/]/.test(decoded.slice(1))) decoded = decoded.slice(1);
    const filePath = p.normalize(decoded);
    // On Windows, `/\host/share` and `\/host/share` normalize to `\\host\share`.
    if (p.sep === '\\' && filePath.startsWith('\\\\')) return null;
    return p.isAbsolute(filePath) ? filePath : p.join(baseDirPath, filePath);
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
