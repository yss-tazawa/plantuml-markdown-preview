/**
 * @module floating-bar-style
 * @description Look of what floats over a page: the find bar, the toolbar of the diagram pages,
 * the navigation buttons and the table of contents of the preview, and the caption in the side bar. All of them have the
 * colors of the find bar of the VS Code editor, or those of the default theme of VS Code for the other
 * tone on a page that is light in a dark VS Code or the reverse, and the same distances: 4px from the edges of the
 * page, 8px (sides) and 6px (top and bottom) from the edges of the box to the buttons, and 4px
 * between the buttons.
 */
import { PAGE_TONE_ATTR } from './page-tone.js';

/** The colors used here and in the find bar, in the default light and dark themes of VS Code. */
const TONE_COLORS = {
    light: {
        'editorWidget-background': '#f8f8f8', 'editorWidget-foreground': '#3b3b3b', 'widget-border': '#e5e5e5', 'widget-shadow': 'rgba(0,0,0,0.16)',
        'toolbar-hoverBackground': 'rgba(184,184,184,0.31)',
        'input-background': '#ffffff', 'input-foreground': '#3b3b3b', 'input-border': '#cecece', 'input-placeholderForeground': '#767676', 'focusBorder': '#005fb8',
        'errorForeground': '#c72e0f', 'inputValidation-errorBackground': '#f2dede', 'inputValidation-errorForeground': '#3b3b3b', 'inputValidation-errorBorder': '#be1100',
        'button-secondaryBackground': '#e5e5e5', 'button-secondaryForeground': '#3b3b3b', 'button-secondaryHoverBackground': '#cccccc', 'contrastBorder': 'transparent',
        'list-hoverBackground': '#e8e8e8', 'list-hoverForeground': '#3b3b3b',
    },
    dark: {
        'editorWidget-background': '#202020', 'editorWidget-foreground': '#cccccc', 'widget-border': '#454545', 'widget-shadow': 'rgba(0,0,0,0.36)',
        'toolbar-hoverBackground': 'rgba(90,93,94,0.31)',
        'input-background': '#313131', 'input-foreground': '#cccccc', 'input-border': '#3c3c3c', 'input-placeholderForeground': '#989898', 'focusBorder': '#0078d4',
        'errorForeground': '#f85149', 'inputValidation-errorBackground': '#5a1d1d', 'inputValidation-errorForeground': '#cccccc', 'inputValidation-errorBorder': '#be1100',
        'button-secondaryBackground': '#313131', 'button-secondaryForeground': '#cccccc', 'button-secondaryHoverBackground': '#3c3c3c', 'contrastBorder': 'transparent',
        'list-hoverBackground': '#2a2d2e', 'list-hoverForeground': '#cccccc',
    },
};

/**
 * Rules that give what floats over a page the tone of the page where VS Code has the other one.
 * A high contrast theme keeps its colors.
 *
 * @param selector - Selector of the boxes, or of elements around them.
 */
export function floatingToneRules(selector: string): string {
    const rule = (page: 'light' | 'dark', vscode: 'light' | 'dark'): string =>
        `html[${PAGE_TONE_ATTR}="${page}"] body.vscode-${vscode} :is(${selector}) { ${Object.entries(TONE_COLORS[page]).map(([name, color]) => `--vscode-${name}: ${color};`).join(' ')} }`;
    return `${rule('light', 'dark')}\n${rule('dark', 'light')}`;
}

/** Declarations for the box. */
export const FLOATING_BOX = `background: var(--vscode-editorWidget-background, #252526); color: var(--vscode-editorWidget-foreground, #ccc);
    border: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, transparent)); border-radius: 8px;
    box-shadow: 0 1px 3px 0 var(--vscode-widget-shadow, rgba(0,0,0,0.36)); user-select: none;`;

/** Declarations for a box with a row of buttons, which are 24px high. */
export const FLOATING_BAR = `${FLOATING_BOX}
    box-sizing: border-box; height: 36px; align-items: center; gap: 4px; padding: 0 7px;`;

/**
 * Rules for buttons that show an icon.
 *
 * @param selector - Selector of the buttons.
 * @param on - What the selector is followed by for a button that is on.
 */
export function floatingIconButtons(selector: string, on: string): string {
    return `${selector} { flex: none; box-sizing: border-box; width: 24px; height: 24px; margin: 0; padding: 0; display: flex; align-items: center; justify-content: center;
    background: transparent; color: inherit; border: 1px solid transparent; border-radius: 5px; cursor: pointer; font-family: inherit; font-size: 12px; }
${selector}:hover { background: var(--vscode-toolbar-hoverBackground, rgba(90,93,94,0.31)); }
${selector}${on} { background: color-mix(in srgb, currentColor 18%, transparent); border-color: var(--vscode-contrastActiveBorder, transparent); }
${selector}${on}:hover { background: color-mix(in srgb, currentColor 28%, transparent); }`;
}
