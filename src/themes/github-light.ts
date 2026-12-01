/**
 * @module themes/github-light
 * @description GitHub Light theme (default).
 *
 * White background (#ffffff), dark text (#24292e).
 * Syntax colors follow highlight.js 11.11.1's github.css.
 */
import { buildThemeCss } from './base.js';

/** Color palette for the GitHub Light theme. */
const palette = {
    bg: '#ffffff',
    text: '#24292e',
    border: '#e1e4e8',
    link: '#0366d6',
    linkVisited: '#6f42c1',
    codeBg: '#f6f8fa',
    tableBorder: '#dfe2e5',
    thBg: '#eaecef',
    trEvenBg: '#f6f8fa',
    blockquoteBorder: '#dfe2e5',
    blockquoteColor: '#6a737d',
    hljsBg: '#f6f8fa',
    hljsComment: '#6a737d',
    hljsKeyword: '#d73a49',
    hljsString: '#032f62',
    hljsNumber: '#005cc5',
    hljsAttr: '#005cc5',
    hljsName: '#22863a',
    hljsTitle: '#6f42c1',
    hljsBuiltIn: '#e36209',
    hljsSymbol: '#e36209',
    hljsMeta: '#005cc5',
    hljsAdditionBg: '#f0fff4',
    hljsAdditionColor: '#22863a',
    hljsDeletionBg: '#ffeef0',
    hljsDeletionColor: '#b31d28',
    hljsTitleWeight: 'normal',
    hljsSectionWeight: 'bold',
    hljsCommentTokens: ['comment', 'code', 'formula'],
    hljsCommentItalic: false,
    hljsTokens: {
        doctag: '#d73a49',
        'template-tag': '#d73a49',
        'template-variable': '#d73a49',
        type: '#d73a49',
        'variable.language_': '#d73a49',
        operator: '#005cc5',
        variable: '#005cc5',
        'selector-attr': '#005cc5',
        'selector-class': '#005cc5',
        'selector-id': '#005cc5',
        regexp: '#032f62',
        quote: '#22863a',
        'selector-tag': '#22863a',
        'selector-pseudo': '#22863a',
        subst: '#24292e',
        section: '#005cc5',
        bullet: '#735c0f',
        emphasis: '#24292e',
        strong: '#24292e',
        function: 'inherit',
        link: 'inherit',
        tag: 'inherit',
    },
};
/** Background color for this theme. */
export const bg = palette.bg;
/** Complete CSS stylesheet for this theme. */
export const css = buildThemeCss(palette);
