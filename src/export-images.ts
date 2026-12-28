/**
 * @module export-images
 * @description Local images of the HTML export: embedded in the page as data URIs, or copied to a
 * folder next to the exported HTML. The images of a PDF are always embedded.
 *
 * Key behaviors:
 * - A `src` names its files the same way as an image of the preview ({@link imagePathsOf}); the value
 *   cut at its first `?` or `#` is tried as well, so `a.png?v=1` finds `a.png`
 * - Only a candidate with an image extension is taken, and the first one that can be read or that is
 *   a file is used; a `src` with none of them keeps the path it was written with
 */
import * as vscode from 'vscode';
import fs from 'fs';
import path from 'path';
import { decodeAttribute, imagePathsOf, imageSources, replaceImageSources } from './local-images.js';

/** Image types an image is embedded as, keyed by the extension in lower case. */
const IMAGE_MIME: ReadonlyMap<string, string> = new Map([
    ['png', 'image/png'],
    ['jpg', 'image/jpeg'],
    ['jpeg', 'image/jpeg'],
    ['gif', 'image/gif'],
    ['svg', 'image/svg+xml'],
    ['webp', 'image/webp'],
    ['bmp', 'image/bmp'],
    ['ico', 'image/x-icon'],
    ['avif', 'image/avif'],
]);

/** The attributes that name a file the page uses. Captures quote and value, or a value without quotes. */
const FILE_ATTRIBUTE_RE = /(?<=[\s"'])(?:src|href|xlink:href|poster|data)=(?:(["'])(.*?)\1|([^\s"'>]+))/gi;

/** The attributes that name several files, each with its size (`a.png 1x, b.png 2x`). Captures as above. */
const FILE_LIST_ATTRIBUTE_RE = /(?<=[\s"'])(?:srcset|imagesrcset)=(?:(["'])(.*?)\1|([^\s"'>]+))/gis;

/** File names tried for a name already taken in the images folder, the first one included. */
const NAME_CANDIDATE_LIMIT = 100;

/** How often a rename of the images folder is retried when it fails, and how long each wait is: on
 *  Windows the antivirus scan of a new folder makes a rename fail for a moment. */
const RENAME_RETRIES = 3;
const RENAME_RETRY_MS = 200;

/** A file an image is taken from, and the type it is embedded as. */
interface ImageCandidate {
    readonly filePath: string;
    readonly mime: string;
}

/** The images folder to replace holds files the document itself uses. */
export class ImagesFolderInUseError extends Error {
    /** Name of the folder. */
    readonly folder: string;

    /**
     * @param folder - Name of the folder next to the exported HTML.
     */
    constructor(folder: string) {
        super(`The images folder "${folder}" holds files the document uses.`);
        this.folder = folder;
    }
}

/** A file has the name of the images folder. */
export class ImagesFolderNameTakenError extends Error {
    /** Name of the folder. */
    readonly folder: string;

    /**
     * @param folder - Name of the folder next to the exported HTML.
     */
    constructor(folder: string) {
        super(`A file has the name of the images folder "${folder}".`);
        this.folder = folder;
    }
}

/**
 * The image type of a path, from the extension after its last `.`.
 *
 * @param filePath - Path of an image file.
 * @returns The type, or undefined when the extension is not one of {@link IMAGE_MIME}.
 */
function imageMimeOf(filePath: string): string | undefined {
    return IMAGE_MIME.get(path.extname(filePath).slice(1).toLowerCase());
}

/**
 * The paths an attribute value names, in the order they are tried: the value as written and the value
 * cut at its first `?` or `#`, one after the other at every place a path is looked for.
 *
 * @param attribute - The value as written in the HTML.
 * @param baseDirPath - Folder a relative path is taken from.
 * @param workspaceFolder - Folder a path starting with `/` is taken from.
 * @returns The absolute paths, and none for a value that names no file.
 */
function pathsOf(attribute: string, baseDirPath: string, workspaceFolder: string | undefined): string[] {
    const value = decodeAttribute(attribute);
    const cutAt = value.search(/[?#]/);
    const whole = imagePathsOf(value, baseDirPath, workspaceFolder);
    const cut = cutAt > 0 ? imagePathsOf(value.slice(0, cutAt), baseDirPath, workspaceFolder) : [];
    return whole.flatMap((filePath, i) => (cut[i] === undefined ? [filePath] : [filePath, cut[i]]));
}

/**
 * The image files a `src` names, in the order they are tried.
 *
 * @param src - The `src` as written in the HTML.
 * @param baseDirPath - Folder a relative path is taken from.
 * @param workspaceFolder - Folder a path starting with `/` is taken from.
 * @returns The candidates with an image extension, and none for a `src` that names no image file.
 */
function imageCandidatesOf(src: string, baseDirPath: string, workspaceFolder: string | undefined): ImageCandidate[] {
    return pathsOf(src, baseDirPath, workspaceFolder).flatMap(filePath => {
        const mime = imageMimeOf(filePath);
        return mime === undefined ? [] : [{ filePath, mime }];
    });
}

/**
 * Embed the local images of a page as data URIs.
 *
 * A `src` with no candidate that can be read keeps the path it was written with. Every image is read
 * at the same time, each one once.
 *
 * @param html - Rendered HTML string.
 * @param baseDirPath - Folder a relative path is taken from.
 * @param workspaceFolder - Folder a path starting with `/` is taken from.
 * @returns HTML with the images written as data URIs.
 */
export async function embedImages(html: string, baseDirPath: string, workspaceFolder: string | undefined): Promise<string> {
    const values = new Map<string, string>();
    await Promise.all([...imageSources(html)].map(async src => {
        for (const { filePath, mime } of imageCandidatesOf(src, baseDirPath, workspaceFolder)) {
            try {
                const bytes = await fs.promises.readFile(filePath);
                values.set(src, `data:${mime};base64,${bytes.toString('base64')}`);
                return;
            } catch {
                // Try the next candidate.
            }
        }
    }));
    return replaceImageSources(html, src => values.get(src));
}

/**
 * The name of the images folder of an exported HTML: the file name of the HTML less its extension,
 * with `_images` added (`notes.html` → `notes_images`).
 *
 * @param htmlPath - Absolute path of the exported HTML.
 * @returns Name of the folder, next to the exported HTML.
 */
function imagesFolderName(htmlPath: string): string {
    const name = path.basename(htmlPath);
    const dotAt = name.lastIndexOf('.');
    return `${dotAt > 0 ? name.slice(0, dotAt) : name}_images`;
}

/**
 * The file names tried for an image in the images folder: `a.png`, then `a-2.png`, `a-3.png` and so
 * on, {@link NAME_CANDIDATE_LIMIT} names in all.
 *
 * @param name - File name of the image.
 * @returns The names, in order.
 */
function nameCandidates(name: string): string[] {
    const dotAt = name.lastIndexOf('.');
    const stem = dotAt > 0 ? name.slice(0, dotAt) : name;
    const extension = dotAt > 0 ? name.slice(dotAt) : '';
    return Array.from({ length: NAME_CANDIDATE_LIMIT }, (_, i) => (i === 0 ? name : `${stem}-${i + 1}${extension}`));
}

/**
 * The key that tells whether two paths name the same file, so a file is copied once. On Windows, the
 * case of the letters is ignored.
 *
 * @param filePath - Absolute path of the file.
 * @returns The key.
 */
function sameFileKey(filePath: string): string {
    const normalized = path.normalize(filePath);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/**
 * Whether a path is the folder itself or a path inside it, whatever the case of its letters.
 *
 * @param filePath - Absolute path to judge.
 * @param folder - Absolute path of the folder.
 * @returns True when the path is the folder or inside it; `a_images2` is not inside `a_images`.
 */
function isInside(filePath: string, folder: string): boolean {
    const key = path.normalize(filePath).toLowerCase();
    const folderKey = path.normalize(folder).toLowerCase();
    return key === folderKey || key.startsWith(folderKey + path.sep);
}

/**
 * Whether a file is at a path.
 *
 * @param filePath - Absolute path.
 * @returns True when a file is there.
 */
async function isFileAt(filePath: string): Promise<boolean> {
    try {
        return (await fs.promises.stat(filePath)).isFile();
    } catch {
        return false;
    }
}

/**
 * Whether the images folder holds the document or anything the page names: an image, but also a video
 * or the target of a link, which would be removed with the folder. A symbolic link counts both where
 * it is and where it leads.
 *
 * @param html - Rendered HTML string.
 * @param baseDirPath - Folder a relative path is taken from.
 * @param workspaceFolder - Folder a path starting with `/` is taken from.
 * @param folder - Absolute path of the images folder.
 * @returns True when the folder must not be replaced.
 */
async function isFolderInUse(html: string, baseDirPath: string, workspaceFolder: string | undefined, folder: string): Promise<boolean> {
    if (!await folderExists(folder)) return false;
    const realFolder = await fs.promises.realpath(folder);
    if (isInside(await fs.promises.realpath(baseDirPath), realFolder)) return true;
    const attributes = new Set([
        ...[...html.matchAll(FILE_ATTRIBUTE_RE)].map(match => match[2] ?? match[3]!),
        ...[...html.matchAll(FILE_LIST_ATTRIBUTE_RE)].flatMap(match => (match[2] ?? match[3]!).split(',').map(item => item.trim().split(/\s+/)[0]!)),
    ].filter(value => value !== ''));
    for (const filePath of [...attributes].flatMap(value => pathsOf(value, baseDirPath, workspaceFolder))) {
        // A path with nothing there has no real path; one that cannot be followed counts where it is.
        const realPath = await fs.promises.realpath(filePath).catch((err: NodeJS.ErrnoException) =>
            (err.code === 'ENOENT' || err.code === 'ENOTDIR' ? undefined : filePath));
        // A link to the images folder itself still leads to a folder after the export.
        if (realPath === undefined || realPath === realFolder) continue;
        if (isInside(filePath, folder) || isInside(realPath, realFolder)) return true;
    }
    return false;
}

/**
 * The first candidate that is a file.
 *
 * @param candidates - Paths of the images a `src` names.
 * @returns The path, or undefined when none of them is a file.
 */
async function firstExistingFile(candidates: readonly ImageCandidate[]): Promise<string | undefined> {
    for (const { filePath } of candidates) {
        if (await isFileAt(filePath)) return filePath;
    }
    return undefined;
}

/**
 * Copy one file to a folder under its own name, with a number added when the name is taken.
 *
 * @param filePath - Absolute path of the file.
 * @param folder - Absolute path of the folder to copy to.
 * @returns The name the file was copied under, or undefined when no copy was made.
 */
async function copyOneFile(filePath: string, folder: string): Promise<string | undefined> {
    for (const name of nameCandidates(path.basename(filePath))) {
        try {
            await fs.promises.copyFile(filePath, path.join(folder, name), fs.constants.COPYFILE_EXCL);
            return name;
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
                // A failure of permission or of the disk: the export goes on, this image keeps its path.
                console.error('[export-images] file copy failed:', String(err));
                return undefined;
            }
        }
    }
    return undefined;
}

/**
 * Whether a folder is at a path.
 *
 * @param folder - Absolute path.
 * @returns True when a folder is there.
 */
async function folderExists(folder: string): Promise<boolean> {
    try {
        return (await fs.promises.stat(folder)).isDirectory();
    } catch {
        return false;
    }
}

/**
 * Remove the folder of an earlier export, or a file with its name: it is moved to the trash, or deleted
 * permanently where it cannot be (a removable or a network disk).
 *
 * @param folder - Absolute path of the folder.
 */
export async function discardFolder(folder: string): Promise<void> {
    try {
        await vscode.workspace.fs.delete(vscode.Uri.file(folder), { recursive: true, useTrash: true });
    } catch {
        await fs.promises.rm(folder, { recursive: true, force: true });
    }
}

/**
 * Rename a folder, waiting and trying again {@link RENAME_RETRIES} times when the rename fails.
 *
 * @param from - Absolute path of the folder now.
 * @param to - Absolute path of the folder after the rename.
 */
export async function renameWithRetry(from: string, to: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
        try {
            await fs.promises.rename(from, to);
            return;
        } catch (err) {
            if (attempt >= RENAME_RETRIES) throw err;
            await new Promise(resolve => setTimeout(resolve, RENAME_RETRY_MS));
        }
    }
}

/**
 * Copy the local images of a page to the `<HTML name>_images` folder next to the exported HTML, and
 * write the paths of the copies over the `src` values.
 *
 * The copies are made in a temporary folder of the same parent and the folder of an earlier export is
 * removed only once the copies are made, so an error before that leaves the earlier folder as it is.
 * A failure up to that removal removes the temporary folder; a failure after it keeps it.
 *
 * @param html - Rendered HTML string.
 * @param baseDirPath - Folder a relative path is taken from.
 * @param workspaceFolder - Folder a path starting with `/` is taken from.
 * @param htmlPath - Absolute path of the exported HTML.
 * @returns HTML with the copies written as paths, or the page as it is when no image was copied.
 * @throws {@link ImagesFolderInUseError} when the folder of an earlier export holds files the document uses.
 * @throws {@link ImagesFolderNameTakenError} when a file has the name of the folder.
 */
export async function copyImages(html: string, baseDirPath: string, workspaceFolder: string | undefined, htmlPath: string): Promise<string> {
    const targets: Array<[string, string]> = [];
    for (const src of imageSources(html)) {
        const filePath = await firstExistingFile(imageCandidatesOf(src, baseDirPath, workspaceFolder));
        if (filePath !== undefined) targets.push([src, filePath]);
    }
    if (targets.length === 0) return html;

    const folder = imagesFolderName(htmlPath);
    const parent = path.dirname(htmlPath);
    const destination = path.join(parent, folder);
    if (await isFolderInUse(html, baseDirPath, workspaceFolder, destination)) throw new ImagesFolderInUseError(folder);
    // On Windows, renaming a folder to the name of a file replaces the file.
    const entry = await fs.promises.lstat(destination).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return undefined;
        throw err;
    });
    if (entry !== undefined && !await folderExists(destination)) {
        throw new ImagesFolderNameTakenError(folder);
    }
    // Not mkdtemp, whose folder only the current user can open: the exported folder is made from this one.
    const temporary = path.join(parent, `${folder}.tmp-${Math.random().toString(36).slice(2, 10)}`);
    await fs.promises.mkdir(temporary);
    // One copy at a time, so two images do not look for a free name at once.
    const placed = new Map<string, string | undefined>();
    const copied = new Map<string, string>();
    let earlierFolderDiscarded = false;
    try {
        for (const [src, filePath] of targets) {
            const key = sameFileKey(filePath);
            if (!placed.has(key)) placed.set(key, await copyOneFile(filePath, temporary));
            const name = placed.get(key);
            if (name === undefined) continue;
            try {
                copied.set(src, `${encodeURIComponent(folder)}/${encodeURIComponent(name)}`.replace(/'/g, '%27'));
            } catch {
                // A name that cannot be written in a URL: this image keeps the path it was written with.
            }
        }
        if (copied.size === 0) {
            await fs.promises.rm(temporary, { recursive: true, force: true });
            return html;
        }
        if (await folderExists(destination)) {
            await discardFolder(destination);
            earlierFolderDiscarded = true;
        }
        await renameWithRetry(temporary, destination);
    } catch (err) {
        if (!earlierFolderDiscarded) await fs.promises.rm(temporary, { recursive: true, force: true }).catch(() => {});
        throw err;
    }
    return replaceImageSources(html, src => copied.get(src));
}
