/**
 * @module toc-style
 * @description The look of a tree of headings: the TOC of the preview and the outline in the side bar.
 */

/**
 * CSS of a tree of headings: nested lists whose items have a `.toc-toggle` when there are headings below them.
 *
 * @param root - Selector of the element around the outer list.
 * @returns CSS rules, one per line.
 */
export function tocTreeStyle(root: string): string {
    // Each level is 12px further in, up to the fifth.
    const indents = [22, 34, 46, 58, 70].flatMap((left, depth) => {
        const level = `${root} ${'li ul '.repeat(depth)}`;
        return depth ? [`${level}.toc-toggle{left:${left - 14}px}`, `${level}a{padding-left:${left}px}`] : [`${level}a{padding-left:${left}px}`];
    });
    return `${root} ul{list-style:none;margin:0;padding:0}
${root} li{position:relative;margin:0}
${root} li>ul{display:none}
${root} li.open>ul{display:block}
${root} .toc-toggle{position:absolute;top:0;left:8px;width:16px;height:22px;display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:0.8;z-index:1}
${root} .toc-toggle:hover{opacity:1}
${root} .toc-toggle::before{content:'';width:5px;height:5px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:translateX(-1px) rotate(-45deg)}
${root} li.open>.toc-toggle::before{transform:translateY(-1px) rotate(45deg)}
${root} a{position:relative;display:block;min-height:22px;margin:0 4px;padding:0 8px;border-radius:4px;color:inherit;text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${root} a:hover{background:var(--vscode-list-hoverBackground,rgba(128,128,128,0.15));color:var(--vscode-list-hoverForeground,inherit)}
${root} a:focus:not(:focus-visible){outline:none}
${root} a.active::before{content:'';position:absolute;left:0;top:50%;transform:translateY(-50%);width:3px;height:15px;border-radius:2px;background:color-mix(in srgb,currentColor 35%,transparent)}
${indents.join('\n')}`;
}
