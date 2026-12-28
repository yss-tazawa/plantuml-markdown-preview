/**
 * @module outline-page
 * @description The page of the outline in the Secondary Side Bar. Its tree looks and works like the TOC of the preview.
 *
 * The extension sends the tree as HTML and the number of the row to mark; the page sends back the number
 * of a clicked row or toggle, with the version of the tree it is in. Rows are numbered in the order of the document.
 */
import { escapeHtml, getNonce } from './utils.js';
import { tocTreeStyle } from './toc-style.js';

/** A heading as the page draws it. */
export interface OutlineRow { text: string; closed: boolean; children: OutlineRow[] }

/**
 * HTML of the tree.
 *
 * @param rows - The headings without one above them.
 * @returns Nested lists, as in the TOC of the preview.
 */
export function outlineTreeHtml(rows: OutlineRow[]): string {
    let row = 0;
    const list = (nodes: OutlineRow[]): string => `<ul>${nodes.map(({ text, closed, children }) => {
        const name = escapeHtml(text);
        return `<li${closed ? '' : ' class="open"'}>${children.length ? '<span class="toc-toggle"></span>' : ''}`
            + `<a href="#" title="${name}" data-row="${row++}">${name}</a>${children.length ? list(children) : ''}</li>`;
    }).join('')}</ul>`;
    return list(rows);
}

/** Runs in the page. */
const SCRIPT = `
const api = acquireVsCodeApi();
const note = document.getElementById('note');
const tree = document.getElementById('tree');
const rows = () => [...tree.querySelectorAll('a')];
const onScreen = () => rows().filter(a => !a.parentElement.parentElement.closest('li:not(.open)'));
let version = 0;
let marked;
function mark(row) {
    for (const a of rows()) a.classList.toggle('active', a.dataset.row === String(row));
    const moved = row !== marked;
    marked = row;
    const active = tree.querySelector('a.active');
    // Opening or closing another heading leaves the list where it is.
    if (!active || !moved) return;
    const { top, bottom } = active.getBoundingClientRect();
    if (top < note.offsetHeight) window.scrollBy(0, top - note.offsetHeight - 4);
    else if (bottom > window.innerHeight) window.scrollBy(0, bottom - window.innerHeight + 4);
}
function toggle(item) {
    item.classList.toggle('open');
    api.postMessage({ type: 'toggle', version, row: Number(item.querySelector('a').dataset.row) });
}
window.addEventListener('message', ({ data }) => {
    if (data.type === 'tree') {
        const focused = tree.contains(document.activeElement) ? document.activeElement.dataset.row : undefined;
        version = data.version;
        note.textContent = data.note;
        note.className = data.html ? 'name' : '';
        tree.innerHTML = data.html;
        marked = undefined;
        if (focused !== undefined) tree.querySelector('a[data-row="' + focused + '"]')?.focus();
        mark(data.active);
    } else if (data.type === 'active') mark(data.active);
});
tree.addEventListener('click', event => {
    event.preventDefault();
    if (event.target.matches('.toc-toggle')) toggle(event.target.parentElement);
    else if (event.target.matches('a')) api.postMessage({ type: 'go', version, row: Number(event.target.dataset.row) });
});
tree.addEventListener('keydown', event => {
    const a = event.target;
    if (!a.matches('a') || event.altKey || event.ctrlKey || event.metaKey) return;
    const item = a.parentElement;
    const shown = onScreen();
    const at = shown.indexOf(a);
    const below = item.querySelector('ul');
    const open = item.classList.contains('open');
    let next;
    if (event.key === 'ArrowDown') next = shown[at + 1];
    else if (event.key === 'ArrowUp') next = shown[at - 1];
    else if (event.key === 'Home') next = shown[0];
    else if (event.key === 'End') next = shown[shown.length - 1];
    else if (event.key === 'ArrowRight' && below) { if (open) next = below.querySelector('a'); else toggle(item); }
    else if (event.key === 'ArrowLeft') { if (below && open) toggle(item); else next = item.parentElement.closest('li')?.querySelector('a'); }
    else return;
    event.preventDefault();
    next?.focus();
});
api.postMessage({ type: 'ready' });
`;

/** HTML of the page, without headings yet: it asks for them once it is loaded. */
export function outlinePageHtml(): string {
    const nonce = getNonce();
    return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
/* Leaves room for the name of the file, which stays at the top. */
html{scroll-padding-top:26px}
body{margin:0;padding:0 0 4px;color:var(--vscode-sideBar-foreground,var(--vscode-foreground));font-family:var(--vscode-font-family,sans-serif);font-size:13px;line-height:22px;user-select:none}
#note{padding:4px 12px}
#note.name{position:sticky;top:0;z-index:2;padding:0 12px;background:var(--vscode-sideBar-background);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tree a:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
${tocTreeStyle('#tree')}
</style>
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
<div id="note"></div>
<div id="tree"></div>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}
