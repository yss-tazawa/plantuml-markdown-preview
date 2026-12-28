/**
 * @module local-images
 * @description Local images of the preview, the Reading View and the revision preview: which file
 * an `<img src>` names, and which folders the webview must be allowed to load from.
 *
 * Key behaviors:
 * - A path starting with `/` is taken from the workspace folder, as a link is; except on Windows, the same
 *   path from the root of the disk is used when the file is not in the workspace folder
 * - A `file:` URI names the file as written, and is taken from the folder of the Markdown file
 *   without `//`, `/` or a drive (`file:a.png`); one naming another host is left as it is
 * - Any other path is taken from the folder of the Markdown file, decoded first (`a%20b.png`, a
 *   name markdown-it percent-encodes); `?` and `#` stay in the name
 * - A path with another scheme (`http:`, `data:`) names no file; a Windows drive path does
 */
import path from 'path';
import fs from 'fs';
import { decodeOrKeep, resolveFileUri, rootedPath } from './link-open.js';
import { escapeHtml } from './utils.js';

/** Regex matching <img ...src="..." ...> or <img ...src='...' ...> tags, not the end of another name (`data-src`).
 *  Captures prefix, quote, src value, and suffix. */
const IMG_SRC_RE = /<img\s([^>]*?)(?<=[\s"'])src=(["'])(.*?)\2([^>]*?)>/gi;

/** A `src` starting with a scheme. A Windows drive path reads as one too: {@link WINDOWS_DRIVE_RE} tells it apart. */
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** A `file:` URI, with `//` or without. */
const FILE_URI_RE = /^file:/i;

/** A Windows drive path: one letter, `:` and a separator (markdown-it writes `\` as `%5C`). */
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;

/** The images of a page whose `src` names a file on disk. */
export interface ImageFiles {
    /** File of each `src`, keyed by the `src` as written in the HTML. */
    files: Map<string, string>;
    /** Folders of the files that are there: while a path is being typed, the folder of a shorter one is not allowed.
     *  The root of the disk is left out: allowing it would let the webview load from the whole disk. */
    folders: Set<string>;
}

/**
 * Read the character references of an attribute value back.
 *
 * `&amp;` is read back last, so `&amp;quot;` stays `&quot;`.
 *
 * @param value - The attribute value as written.
 * @returns The value with its references read back.
 */
export function decodeAttribute(value: string): string {
    return value
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

/**
 * The `src` values of the images of a page, as written in the HTML.
 *
 * @param html - Rendered HTML string.
 * @returns The values, each one once.
 */
export function imageSources(html: string): Set<string> {
    return new Set([...html.matchAll(IMG_SRC_RE)].map(match => match[3]!));
}

/**
 * Write new values over the `src` values of the images of a page.
 *
 * @param html - Rendered HTML string.
 * @param valueOf - The value to write for a `src`, not escaped, or undefined to leave the `src` as it is.
 * @returns HTML with the values written.
 */
export function replaceImageSources(html: string, valueOf: (src: string) => string | undefined): string {
    return html.replace(IMG_SRC_RE, (match, pre: string, quote: string, src: string, post: string) => {
        const value = valueOf(src);
        return value === undefined ? match : `<img ${pre}src=${quote}${escapeHtml(value)}${quote}${post}>`;
    });
}

/**
 * Whether links and images starting with `/` are also looked up from the root of the disk.
 *
 * @returns False on Windows, where a path without a drive does not say which drive it is on.
 */
export function searchesDiskRoot(): boolean {
    return process.platform !== 'win32';
}

/**
 * The paths a local `src` names, in the order the files are looked for.
 *
 * @param src - The `src` as written, with its character references read back.
 * @param baseDirPath - Folder a relative path is taken from.
 * @param workspaceFolder - Folder a path starting with `/` is taken from; undefined when no workspace is open.
 * @param searchDisk - Whether a path starting with `/` is also looked up from the root of the disk.
 * @returns The absolute paths, and none for a value that names no file: another scheme, a `file:`
 *   URI naming another host, `//host/…`, `\\host\…` and an empty value.
 */
export function imagePathsOf(src: string, baseDirPath: string, workspaceFolder: string | undefined, searchDisk = searchesDiskRoot()): string[] {
    if (src === '' || src.startsWith('//')) return [];
    if (FILE_URI_RE.test(src)) {
        const filePath = resolveFileUri(src, baseDirPath, path);
        return filePath !== null ? [filePath] : [];
    }
    const name = rootedPath(src, path);
    if (name !== null) {
        const paths = workspaceFolder === undefined ? [] : [path.join(workspaceFolder, name)];
        if (searchDisk) paths.push(path.normalize(name));
        return paths;
    }
    const decoded = decodeOrKeep(src);
    // Any other scheme names no file, except a Windows drive path: `C:/a.png` reads as the scheme `C:`.
    if (SCHEME_RE.test(src) && !WINDOWS_DRIVE_RE.test(decoded)) return [];
    if (WINDOWS_DRIVE_RE.test(decoded)) return path.isAbsolute(decoded) ? [path.normalize(decoded)] : [];
    if (decoded.startsWith('\\\\') || decoded.startsWith('//')) return [];
    return [path.resolve(baseDirPath, decoded)];
}

/** Checks not answered yet, keyed by path, so renders do not check a path again on a disk that does not answer. */
const pendingChecks = new Map<string, Promise<boolean>>();

/** Paths whose check took longer than IMAGE_STAT_TIMEOUT_MS and is not answered yet. */
const slowPaths = new Set<string>();

/** How long a render waits for a disk to tell whether an image is there. */
const IMAGE_STAT_TIMEOUT_MS = 1000;

/** Most checks running at once: each check on a disk that does not answer holds one of the few
 *  threads (4 by default) that every file operation of the extension host shares. */
const MAX_PENDING_CHECKS = 2;

/**
 * Whether a file is at a path. A disk that does not answer within IMAGE_STAT_TIMEOUT_MS counts as
 * having no file, at once in later calls until it answers.
 *
 * @param filePath - Absolute path.
 * @returns True when a file is there.
 */
async function isFile(filePath: string): Promise<boolean> {
    if (slowPaths.has(filePath) || slowPaths.size >= MAX_PENDING_CHECKS) return false;
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>(resolve => {
        timer = setTimeout(() => {
            expired = true;
            resolve(false);
        }, IMAGE_STAT_TIMEOUT_MS);
    });
    try {
        while (!pendingChecks.has(filePath) && pendingChecks.size >= MAX_PENDING_CHECKS) {
            await Promise.race([...pendingChecks.values(), timeout]);
            if (expired) return false;
        }
        let check = pendingChecks.get(filePath);
        if (!check) {
            check = fs.promises.stat(filePath).then(stat => stat.isFile(), () => false).finally(() => {
                pendingChecks.delete(filePath);
                slowPaths.delete(filePath);
            });
            pendingChecks.set(filePath, check);
        }
        const found = await Promise.race([check, timeout]);
        if (expired && pendingChecks.has(filePath)) slowPaths.add(filePath);
        return found;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Find the files of the images that name a file on disk.
 *
 * @param html - Rendered HTML string.
 * @param baseDirPath - Folder a relative path is taken from.
 * @param workspaceFolder - Folder a path starting with `/` is taken from; undefined when no workspace is open.
 * @param searchDisk - Whether a path starting with `/` is also looked up from the root of the disk.
 * @returns The files, without the images that name no file, and the folders of the files that are
 *   there: a relative image inside `baseDirPath` is there already, so its folder is not added.
 */
export async function findImageFiles(html: string, baseDirPath: string, workspaceFolder: string | undefined, searchDisk = searchesDiskRoot()): Promise<ImageFiles> {
    const files = new Map<string, string>();
    const folders = new Set<string>();
    await Promise.all([...imageSources(html)].map(async src => {
        const value = decodeAttribute(src);
        const paths = imagePathsOf(value, baseDirPath, workspaceFolder, searchDisk);
        if (paths.length === 0) return;
        const rooted = rootedPath(value, path) !== null;
        if (!rooted && !SCHEME_RE.test(value) && foldersOutside([path.dirname(paths[0]!)], [baseDirPath]).length === 0) {
            files.set(src, paths[0]!);
            return;
        }
        for (const filePath of paths) {
            if (!await isFile(filePath)) continue;
            files.set(src, filePath);
            const folder = path.dirname(filePath);
            if (folder !== path.parse(folder).root) folders.add(folder);
            return;
        }
        // Nothing is there: the first path stays in the page, so the image loads when the file appears.
        if (!rooted || workspaceFolder !== undefined) files.set(src, paths[0]!);
    }));
    return { files, folders };
}

/**
 * The folders that are in none of the folders the webview may already load from.
 *
 * @param folders - Folders the images are taken from.
 * @param roots - Folders the webview may load from, subfolders included.
 * @returns The folders to add.
 */
export function foldersOutside(folders: Iterable<string>, roots: readonly string[]): string[] {
    return [...folders].filter(folder => !roots.some(root => {
        const relative = path.relative(root, folder);
        return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    }));
}

/**
 * Write the files of the images of a page over their `src` values.
 *
 * An image with no file in `imageFiles` keeps the path it was written with.
 *
 * Note: the Webview blocks a file outside its localResourceRoots.
 *
 * @param html - Rendered HTML string.
 * @param imageFiles - Files of the images ({@link findImageFiles}).
 * @param toUri - Converts an absolute file path to a displayable URI.
 * @returns HTML with the image paths written as URIs.
 */
export function resolveLocalImagePaths(html: string, imageFiles: ReadonlyMap<string, string>, toUri: (absolutePath: string) => string): string {
    return replaceImageSources(html, src => {
        const file = imageFiles.get(src);
        return file === undefined ? undefined : toUri(file);
    });
}
