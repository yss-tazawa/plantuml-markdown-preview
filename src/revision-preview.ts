/**
 * @module revision-preview
 * @description Read-only preview of a Markdown file at a Git revision.
 *
 * Opens beside the ordinary preview so a changed diagram can be compared rendered,
 * side by side, instead of by reading PlantUML source in a text diff.
 *
 * Deliberately separate from PreviewManager. A revision does not follow the file being
 * edited: it has no editor to scroll with, and must not be confused with the working
 * tree. Keeping it apart means none of the live-preview machinery — scroll sync,
 * debounced re-render on edits, save and change handlers — applies or can regress.
 * An open panel is rendered again only when the settings change or the revision itself
 * moves: a commit moves HEAD, and `git add` changes the index.
 */
import * as vscode from 'vscode';
import path from 'path';
import fs from 'fs';
import { renderHtmlAsync } from './exporter.js';
import { getNonce, escapeHtml, errorPage, resolveLocalImagePaths } from './utils.js';
import { readFileAtRevision, findRepositoryRoot, findGitDirectories, isGitAvailable, type Revision } from './git.js';
import { RENDER_KEYS } from './preview.js';
import type { Config } from './config.js';

/** View type for the revision preview panels. */
const VIEW_TYPE = 'plantumlMarkdownRevisionPreview';

/** How long the repository must stay unchanged before an open panel reads its revision
 *  again, so the several files one commit or `git add` writes cause a single render. */
const REFRESH_DELAY_MS = 300;

/** One open file-at-revision panel. */
interface RevisionPanel {
    panel: vscode.WebviewPanel;
    filePath: string;
    revision: Revision;
    /** Content at the revision last read, or null when the file does not exist there. */
    content: string | null;
    /** Pending read after a change in the repository. */
    refreshTimer: ReturnType<typeof setTimeout> | null;
    /** Sequence number of the latest read; an older read that finishes later is dropped. */
    readSeq: number;
    /** Sequence number of the latest render; an older render that finishes later is dropped. */
    renderSeq: number;
    /** Watchers of the files git writes when HEAD moves or the index changes. */
    watchers: vscode.Disposable[];
}

/** Open panels keyed by `<filePath>\n<ref>` so re-running the command reuses a panel. */
const panels = new Map<string, RevisionPanel>();

/** Configuration the panels were last rendered with. */
let lastConfig: Config | null = null;

/** Key identifying one file-at-revision panel. */
function panelKey(filePath: string, revision: Revision): string {
    return `${filePath}\n${revision.ref}`;
}

/** Build the panel title, e.g. `design.md (HEAD)`. */
function makeTitle(filePath: string, revision: Revision): string {
    return `${path.basename(filePath)} (${revision.label})`;
}

/** Roots the webview may load local files from. Mirrors the live preview: the workspace
 *  folder when the file is inside one, otherwise the file's own directory. Without this
 *  the webview blocks every local image the document references. */
function buildLocalResourceRoots(filePath: string, config: Config): vscode.Uri[] {
    const roots = [vscode.Uri.file(__dirname)];
    if (!config.allowLocalImages) return roots;
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
    roots.push(workspaceFolder ? workspaceFolder.uri : vscode.Uri.file(path.dirname(filePath)));
    return roots;
}

/** Assemble the render options a webview needs (CSP, Mermaid, KaTeX). */
async function buildRenderOptions(
    panel: vscode.WebviewPanel, config: Config, nonce: string,
): Promise<Record<string, unknown>> {
    const mermaidUri = panel.webview
        .asWebviewUri(vscode.Uri.file(path.join(__dirname, 'mermaid.min.js'))).toString();

    let katexCssHtml = '';
    if (config.enableMath) {
        try {
            let katexCss = await fs.promises.readFile(path.join(__dirname, 'katex.min.css'), 'utf-8');
            const fontsBaseUri = panel.webview
                .asWebviewUri(vscode.Uri.file(path.join(__dirname, 'fonts'))).toString();
            katexCss = katexCss.replace(/url\(fonts\//g, `url(${fontsBaseUri}/`);
            katexCssHtml = `\n  <style id="katex-css">${katexCss}</style>`;
        } catch { /* KaTeX CSS not found — skip */ }
    }

    return {
        showFrontMatter: config.showFrontMatter,
        // No sourceMap: there is no editor to sync with, so line anchors serve no purpose.
        cspNonce: nonce,
        cspSource: panel.webview.cspSource,
        lang: vscode.env.language,
        allowHttpImages: config.allowHttpImages,
        mermaidScriptUri: mermaidUri,
        mermaidTheme: config.mermaidTheme,
        mermaidScale: config.mermaidScale,
        katexCssHtml,
        enableMath: config.enableMath,
        // The snapshot has no preview script, so it runs the exported page's table script (with the nonce).
        tableScrollScript: true,
    };
}

/** Banner marking the panel as a fixed snapshot, so it is never mistaken for the file. */
function revisionBanner(filePath: string, revision: Revision): string {
    const text = vscode.l10n.t(
        'Read-only snapshot of {0} at {1}. It does not follow your edits.',
        path.basename(filePath), revision.label,
    );
    // The page leaves 46px above the document; the banner rises 30px into it to sit where it did before.
    return `<div style="position:sticky;top:0;z-index:10;padding:6px 12px;margin:-30px 0 1em;`
        + `border-bottom:1px solid rgba(127,127,127,0.4);opacity:0.85;font-size:0.85em;">`
        + `${escapeHtml(text)}</div>`;
}

/** Whether `entry` is still the open panel for its file and revision. */
function isOpen(entry: RevisionPanel): boolean {
    return panels.get(panelKey(entry.filePath, entry.revision)) === entry;
}

/** Stop the pending read and the watchers of a panel that is closing. */
function releasePanel(entry: RevisionPanel): void {
    if (entry.refreshTimer) { clearTimeout(entry.refreshTimer); entry.refreshTimer = null; }
    for (const watcher of entry.watchers) watcher.dispose();
    entry.watchers = [];
}

/**
 * Render the content of `entry` with `config`. A render overtaken by a later one, or
 * finishing after the panel closed, leaves the panel alone.
 *
 * @param entry - Panel to render.
 * @param config - Configuration to render with.
 */
async function renderPanel(entry: RevisionPanel, config: Config): Promise<void> {
    const { panel, filePath, revision, content } = entry;
    const mySeq = ++entry.renderSeq;
    // Settings may have changed since the panel was created.
    panel.webview.options = {
        enableScripts: true,
        localResourceRoots: buildLocalResourceRoots(filePath, config),
    };

    let page: string;
    if (content === null) {
        // The revision moved past the file (removed, or unstaged from the index).
        page = errorPage(vscode.l10n.t('{0} does not exist at {1}.', path.basename(filePath), revision.label));
    } else {
        try {
            const nonce = getNonce();
            const options = await buildRenderOptions(panel, config, nonce);
            const title = makeTitle(filePath, revision);
            let html = await renderHtmlAsync(content, title, config, options);
            if (config.allowLocalImages) {
                // Images are taken from the working tree, not from the revision: extracting
                // every referenced blob would mean a git call per image, and a stale-looking
                // picture beats a broken one. Diagrams — the point of this panel — are
                // rendered from the revision's own source either way.
                const webview = panel.webview;
                html = resolveLocalImagePaths(
                    html,
                    path.dirname(filePath),
                    (absPath) => webview.asWebviewUri(vscode.Uri.file(absPath)).toString(),
                );
            }
            // Safe as a plain replace: the template's own <body> precedes any rendered
            // content, and replace() without /g substitutes only that first match.
            page = html.replace(/<body([^>]*)>/, `<body$1>${revisionBanner(filePath, revision)}`);
        } catch (err) {
            page = errorPage((err as Error).message);
        }
    }
    if (entry.renderSeq !== mySeq || !isOpen(entry)) return;
    panel.webview.html = page;
}

/** Read the revision of `entry` again and render it when its content changed. */
async function refreshPanel(entry: RevisionPanel): Promise<void> {
    const mySeq = ++entry.readSeq;
    const content = await readFileAtRevision(entry.filePath, entry.revision);
    if (entry.readSeq !== mySeq || !isOpen(entry) || !lastConfig) return;
    // git also rewrites the index when it only refreshes file timestamps (`git status`
    // does), so an unchanged content is not rendered again.
    if (content === entry.content) return;
    entry.content = content;
    await renderPanel(entry, lastConfig);
}

/**
 * Read the revision of `entry` again once the repository has stayed unchanged for
 * {@link REFRESH_DELAY_MS}; a change during the wait postpones the read.
 */
function scheduleRefresh(entry: RevisionPanel): void {
    if (entry.refreshTimer) clearTimeout(entry.refreshTimer);
    entry.refreshTimer = setTimeout(() => {
        entry.refreshTimer = null;
        void refreshPanel(entry);
    }, REFRESH_DELAY_MS);
}

/**
 * Watch the files git writes when HEAD moves or the index changes, and read the
 * revision of `entry` again after each change.
 *
 * @param entry - Panel to keep current.
 */
async function watchRepository(entry: RevisionPanel): Promise<void> {
    const dirs = await findGitDirectories(entry.filePath);
    if (!dirs || !isOpen(entry)) return;
    const patterns = [
        // HEAD and the index belong to the working tree (a linked worktree has its own).
        new vscode.RelativePattern(vscode.Uri.file(dirs.gitDir), '{HEAD,index}'),
        // A commit moves the branch HEAD names, not HEAD itself; branches are shared by every worktree.
        new vscode.RelativePattern(vscode.Uri.file(dirs.commonDir), '{packed-refs,refs/**}'),
    ];
    for (const pattern of patterns) {
        const watcher = vscode.workspace.createFileSystemWatcher(pattern);
        const onChange = (): void => scheduleRefresh(entry);
        watcher.onDidCreate(onChange);
        watcher.onDidChange(onChange);
        watcher.onDidDelete(onChange);
        entry.watchers.push(watcher);
    }
    // Pick up a commit or `git add` made between the first read and the watchers being registered.
    scheduleRefresh(entry);
}

/**
 * Open (or focus) a read-only preview of `filePath` at `revision`.
 *
 * @param filePath - Absolute path to the Markdown file in the working tree.
 * @param revision - Revision to render.
 * @param getConfig - Reads the current extension configuration.
 */
export async function openRevisionPreview(
    filePath: string, revision: Revision, getConfig: () => Config,
): Promise<void> {
    if (!await findRepositoryRoot(filePath)) {
        // Distinguish "no git on this machine" from "this file is not in a repository":
        // both fail the same way, and blaming the workspace for a missing git is a dead end.
        const message = await isGitAvailable()
            ? vscode.l10n.t('{0} is not inside a Git repository.', path.basename(filePath))
            : vscode.l10n.t('Git was not found. Install Git or make sure it is on your PATH.');
        vscode.window.showErrorMessage(message);
        return;
    }

    // Read before touching the panel. A ref is not fixed over time — HEAD moves on every
    // commit and the index changes on every `git add` — so re-running the command on an
    // already-open panel must show the ref's current content, not what it held when the
    // panel was first opened.
    const content = await readFileAtRevision(filePath, revision);
    if (content === null) {
        vscode.window.showErrorMessage(vscode.l10n.t(
            '{0} does not exist at {1}.', path.basename(filePath), revision.label));
        return;
    }
    // Read the config after the git waits, so a setting changed in the meantime is not overwritten by the older value.
    const config = getConfig();

    // Everything that can yield has happened by now. Looking the panel up and registering
    // it must stay a single synchronous run: introduce an `await` between the two and
    // concurrent invocations of the command would each create a panel, the later one
    // orphaning the earlier.
    const key = panelKey(filePath, revision);
    let entry = panels.get(key);
    if (entry) {
        entry.panel.reveal(entry.panel.viewColumn, true);
        scheduleRefresh(entry);
    } else {
        const panel = vscode.window.createWebviewPanel(
            VIEW_TYPE,
            makeTitle(filePath, revision),
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
            {
                enableScripts: true,
                localResourceRoots: buildLocalResourceRoots(filePath, config),
                // The panel re-renders only when the settings or the revision change, so
                // keeping it alive while hidden costs little and avoids a blank panel on revisit.
                retainContextWhenHidden: true,
            },
        );
        const created: RevisionPanel = {
            panel, filePath, revision, content, refreshTimer: null, readSeq: 0, renderSeq: 0, watchers: [],
        };
        panels.set(key, created);
        entry = created;
        // Only clear the entry if it still points at this panel, so a disposal can never
        // evict a newer panel that has since taken the key.
        panel.onDidDispose(() => {
            releasePanel(created);
            if (panels.get(key) === created) panels.delete(key);
        });
        void watchRepository(created);
    }
    // Drop the result of a refresh read still in flight; the scheduled refresh reads the revision again.
    entry.readSeq++;
    entry.content = content;
    lastConfig = config;
    await renderPanel(entry, config);
}

/**
 * Render every open revision preview again when a setting that affects rendering changed.
 *
 * @param config - New configuration.
 */
export function updateRevisionPreviewConfig(config: Config): void {
    const previous = lastConfig;
    lastConfig = config;
    if (previous && !RENDER_KEYS.some(key => previous[key] !== config[key])) return;
    for (const entry of panels.values()) void renderPanel(entry, config);
}

/** Title and markup of every open revision preview. Observation point for integration
 *  tests: VS Code offers no API to read a webview panel's HTML from outside. */
export function getOpenRevisionPreviews(): { title: string; html: string }[] {
    return [...panels.values()].map(({ panel }) => ({ title: panel.title, html: panel.webview.html }));
}

/** Dispose every open revision preview. Called on extension deactivation. */
export function disposeRevisionPreviews(): void {
    for (const entry of panels.values()) {
        releasePanel(entry);
        entry.panel.dispose();
    }
    panels.clear();
    lastConfig = null;
}
