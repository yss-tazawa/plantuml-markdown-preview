/**
 * @module find-bar-labels
 * @description The translated texts of the find bar, which a page gets with its HTML.
 */
import * as vscode from 'vscode';
import type { FindBarLabels } from './webview/find-bar.js';

/** The texts as JSON, for an attribute of the page's script tag (to be escaped there). */
export function findBarLabelsJson(): string {
    const labels: FindBarLabels = {
        find: vscode.l10n.t('Find'),
        matchCase: vscode.l10n.t('Match Case'),
        wholeWord: vscode.l10n.t('Match Whole Word'),
        regex: vscode.l10n.t('Use Regular Expression'),
        previous: vscode.l10n.t('Previous Match'),
        next: vscode.l10n.t('Next Match'),
        count: vscode.l10n.t('{0} of {1}', '{0}', '{1}'),
        countOver: vscode.l10n.t('{0} of {1}+', '{0}', '{1}'),
        tooLong: vscode.l10n.t('Pattern too long'),
        tooComplex: vscode.l10n.t('Pattern too complex'),
        invalid: vscode.l10n.t('Invalid pattern'),
    };
    return JSON.stringify(labels);
}
