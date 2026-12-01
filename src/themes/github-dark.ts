/**
 * @module themes/github-dark
 * @description GitHub Dark theme.
 *
 * Dark background (#0d1117), light text (#e6edf3).
 * Syntax colors follow highlight.js 11.11.1's github-dark.css.
 */
import { buildThemeCss } from './base.js';

/** Color palette for the GitHub Dark theme. */
const palette = {
    bg: '#0d1117',
    text: '#e6edf3',
    border: '#21262d',
    link: '#58a6ff',
    linkVisited: '#bc8cff',
    codeBg: '#161b22',
    preBorder: 'rgba(255, 255, 255, 0.1)',
    tableBorder: '#30363d',
    trEvenBg: '#0d1117',
    blockquoteBorder: '#30363d',
    blockquoteColor: '#8b949e',
    hljsBg: '#0d1117',
    hljsText: '#c9d1d9',
    hljsComment: '#8b949e',
    hljsKeyword: '#ff7b72',
    hljsString: '#a5d6ff',
    hljsNumber: '#79c0ff',
    hljsAttr: '#79c0ff',
    hljsName: '#7ee787',
    hljsTitle: '#d2a8ff',
    hljsBuiltIn: '#ffa657',
    hljsSymbol: '#ffa657',
    hljsMeta: '#79c0ff',
    hljsAdditionBg: '#033a16',
    hljsAdditionColor: '#aff5b4',
    hljsDeletionBg: '#67060c',
    hljsDeletionColor: '#ffdcd7',
    hljsTitleWeight: 'normal',
    hljsSectionWeight: 'bold',
    hljsCommentTokens: ['comment', 'code', 'formula'],
    hljsCommentItalic: false,
    hljsTokens: {
        doctag: '#ff7b72',
        'template-tag': '#ff7b72',
        'template-variable': '#ff7b72',
        type: '#ff7b72',
        'variable.language_': '#ff7b72',
        operator: '#79c0ff',
        variable: '#79c0ff',
        'selector-attr': '#79c0ff',
        'selector-class': '#79c0ff',
        'selector-id': '#79c0ff',
        regexp: '#a5d6ff',
        quote: '#7ee787',
        'selector-tag': '#7ee787',
        'selector-pseudo': '#7ee787',
        subst: '#c9d1d9',
        section: '#1f6feb',
        bullet: '#f2cc60',
        emphasis: '#c9d1d9',
        strong: '#c9d1d9',
        function: 'inherit',
        link: 'inherit',
        tag: 'inherit',
    },
};
/** Background color for this theme. */
export const bg = palette.bg;
/** Complete CSS stylesheet for this theme. */
export const css = buildThemeCss(palette);
