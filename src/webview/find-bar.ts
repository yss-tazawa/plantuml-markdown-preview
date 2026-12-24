/**
 * @module find-bar
 * @description The find bar of the preview pages, drawn as the find widget of the VS Code
 * editor without its replace part (runs in the browser context).
 *
 * Key behaviors:
 * - Typing goes to the first match after a short wait; Enter and the arrows go on from there
 * - The page opens and closes it with the find key and the right-click menu (page-find.ts); it has no button for that
 * - Nothing is searched while an input method composes, and a canceled composition keeps the
 *   current match, as the conditions did not change
 * - What is searched is a {@link FindTarget}, so the bar works on a diagram as on a document
 */
import { FLOATING_BAR, floatingIconButtons } from './floating-bar-style.js';
import { EMPTY_FIND_QUERY, isFindQuery, MAX_MATCHES, patternProblem, sameFindQuery, type FindQuery } from './find-query.js';
import type { FindTarget } from './diagram-find.js';

/** Texts of the bar, translated by the extension. `{0}` and `{1}` stand for the numbers of a count. */
export interface FindBarLabels {
    find: string;
    matchCase: string;
    wholeWord: string;
    regex: string;
    previous: string;
    next: string;
    count: string;
    countOver: string;
    tooLong: string;
    tooComplex: string;
    invalid: string;
}

/** Wait between typing and searching, in milliseconds. */
const TYPING_WAIT_MS = 100;

/** Style of the bar and of the colored matches. The page positions the bar. */
export const FIND_BAR_STYLE = `
.find-bar { display: none; position: relative; container-type: inline-size; font-family: var(--vscode-font-family, sans-serif); font-size: 12px;
    ${FLOATING_BAR} }
.find-bar.open { display: flex; }
.find-bar-field { flex: 1; min-width: 0; height: 24px; box-sizing: border-box; display: flex; align-items: center; padding-right: 2px;
    background: var(--vscode-input-background, #3c3c3c); color: var(--vscode-input-foreground, #ccc);
    border: 1px solid var(--vscode-input-border, transparent); border-radius: 4px; }
.find-bar-field:focus-within { border-color: var(--vscode-focusBorder, #007fd4); }
.find-bar.problem .find-bar-field { border-color: var(--vscode-inputValidation-errorBorder, #be1100); }
.find-bar input { flex: 1; min-width: 0; height: 100%; margin: 0; padding: 0 6px; border: 0; outline: 0; background: transparent; color: inherit; font-family: inherit; font-size: 13px; }
.find-bar input::placeholder { color: var(--vscode-input-placeholderForeground, #a6a6a6); }
${floatingIconButtons('.find-bar button', '[aria-pressed="true"]')}
.find-bar-field button { width: 20px; height: 20px; }
.find-bar-field button:not([aria-pressed="true"]):hover { background: color-mix(in srgb, currentColor 10%, transparent); }
.find-bar svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.1; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
.find-bar-word { line-height: 11px; border-bottom: 1px solid currentColor; }
.find-bar-count { flex: none; min-width: 62px; padding: 0 2px 0 4px; white-space: nowrap; }
.find-bar.none .find-bar-count { color: var(--vscode-errorForeground, #f48771); }
.find-bar-problem { display: none; position: absolute; left: 6px; top: 30px; z-index: 1; padding: 3px 6px;
    background: var(--vscode-inputValidation-errorBackground, #5a1d1d); color: var(--vscode-inputValidation-errorForeground, inherit); border: 1px solid var(--vscode-inputValidation-errorBorder, #be1100); }
.find-bar.problem .find-bar-problem { display: block; }
/* The field keeps its room in a narrow page, as in the VS Code editor. */
@container (max-width: 280px) { .find-bar-count { display: none; } }
@container (max-width: 230px) { .find-bar-field button { display: none; } }
/* Enter and Shift+Enter do what these two do. */
@container (max-width: 125px) { .find-bar > button { display: none; } }
mark.find-hit { background: rgba(255,220,0,0.45); color: inherit; }
mark.find-hit-current { background: rgba(255,150,0,0.65); }
rect.find-hit { fill: rgba(255,220,0,0.45); }
rect.find-hit-current { fill: rgba(255,150,0,0.65); }
`;

/** Drawings of the arrow buttons, on a 16 x 16 grid. */
const ICONS = {
    previous: 'M8 13V3.5M3.8 7.7 8 3.5l4.2 4.2',
    next: 'M8 3v9.5M3.8 8.3 8 12.5l4.2-4.2',
};

/** The find bar of a page. */
export interface FindBar {
    /** The bar, for the page to place. */
    element: HTMLElement;
    /**
     * Show the bar, or go back to its field when it is shown, and search for the text in it.
     *
     * @param query - Conditions to take over (from the other side of a diff).
     */
    open(query?: unknown): void;
    /** Hide the bar and end the search. */
    close(): void;
    /** Go to the next (1) or the previous (-1) match while the bar is shown. */
    step(delta: 1 | -1): void;
    /** Search again after what is searched was replaced. */
    refresh(): void;
    isOpen(): boolean;
}

/**
 * Make a find bar.
 *
 * @param target - What the bar searches.
 * @param labels - Texts of the bar.
 * @param onState - Called when the bar opens or closes, and when its conditions change.
 */
export function createFindBar(
    target: FindTarget, labels: FindBarLabels, onState: (open: boolean, query: FindQuery) => void = () => {},
): FindBar {
    const bar = document.createElement('div');
    bar.className = 'find-bar';
    bar.setAttribute('role', 'search');
    // Cut, copy and paste for the field, instead of the menu of the page.
    bar.setAttribute('data-vscode-context', JSON.stringify({ webviewSection: 'findBar', preventDefaultContextMenuItems: false }));

    const button = (label: string, content: string | Element, onClick: () => void): HTMLButtonElement => {
        const element = document.createElement('button');
        element.type = 'button';
        element.title = label;
        element.setAttribute('aria-label', label);
        element.append(content);
        element.addEventListener('click', onClick);
        return element;
    };
    const icon = (path: string): Element => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 16 16');
        const drawing = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        drawing.setAttribute('d', path);
        svg.append(drawing);
        return svg;
    };

    let query: FindQuery = { ...EMPTY_FIND_QUERY };
    // The conditions last handed to the target; null while there is no search.
    let applied: FindQuery | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let composing = false;

    const isOpen = (): boolean => bar.classList.contains('open');

    const show = (): void => {
        const problem = patternProblem(query);
        problemText.textContent = problem === null ? '' : problem === 'too-long' ? labels.tooLong : problem === 'too-complex' ? labels.tooComplex : labels.invalid;
        bar.classList.toggle('problem', problem !== null);
        const { current, total } = target.info();
        const over = total > MAX_MATCHES;
        count.textContent = query.text === '' || problem !== null ? ''
            : (over ? labels.countOver : labels.count).replace('{0}', String(current)).replace('{1}', String(over ? MAX_MATCHES : total));
        bar.classList.toggle('none', query.text !== '' && problem === null && total === 0);
    };

    /** Search now if the conditions changed. Returns whether it went to the first match. */
    const apply = (): boolean => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        if (applied !== null && sameFindQuery(applied, query)) return false;
        applied = { ...query };
        target.setQuery(applied);
        target.revealCurrent();
        show();
        return true;
    };

    const step = (delta: 1 | -1): void => {
        if (!isOpen() || composing) return;
        // Right after typing, the first match comes first.
        if (!apply()) target.step(delta);
        show();
    };

    const field = document.createElement('div');
    field.className = 'find-bar-field';
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = labels.find;
    input.setAttribute('aria-label', labels.find);
    input.spellcheck = false;

    const readInput = (): void => {
        query = { ...query, text: input.value };
        onState(isOpen(), query);
        if (timer !== null) clearTimeout(timer);
        timer = composing ? null : setTimeout(apply, TYPING_WAIT_MS);
    };
    input.addEventListener('input', readInput);
    input.addEventListener('compositionstart', () => {
        composing = true;
        if (timer !== null) clearTimeout(timer);
        timer = null;
    });
    input.addEventListener('compositionend', () => {
        composing = false;
        readInput();
    });

    const toggles: [HTMLButtonElement, 'caseSensitive' | 'wholeWord' | 'regex'][] = [];
    const toggle = (label: string, content: string | Element, key: 'caseSensitive' | 'wholeWord' | 'regex'): HTMLButtonElement => {
        const element = button(label, content, () => {
            query = { ...query, [key]: !query[key] };
            showToggles();
            onState(isOpen(), query);
            apply();
            input.focus();
        });
        toggles.push([element, key]);
        return element;
    };
    const showToggles = (): void => toggles.forEach(([element, key]) => element.setAttribute('aria-pressed', String(query[key])));
    const word = document.createElement('span');
    word.className = 'find-bar-word';
    word.textContent = 'ab';
    field.append(input, toggle(labels.matchCase, 'Aa', 'caseSensitive'), toggle(labels.wholeWord, word, 'wholeWord'), toggle(labels.regex, '.*', 'regex'));
    showToggles();

    const count = document.createElement('span');
    count.className = 'find-bar-count';
    count.setAttribute('aria-live', 'polite');
    const problemText = document.createElement('div');
    problemText.className = 'find-bar-problem';

    const close = (): void => {
        if (!isOpen()) return;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        applied = null;
        composing = false;
        target.clear();
        bar.classList.remove('open');
        onState(false, query);
    };

    bar.append(field, count,
        button(labels.previous, icon(ICONS.previous), () => step(-1)),
        button(labels.next, icon(ICONS.next), () => step(1)),
        problemText);
    bar.addEventListener('keydown', event => {
        // Enter belongs to the input method while it composes.
        if (event.isComposing || event.key !== 'Enter' || event.target !== input) return;
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
    });

    return {
        element: bar,
        open(taken) {
            bar.classList.add('open');
            if (isFindQuery(taken)) {
                query = { text: taken.text, caseSensitive: taken.caseSensitive, wholeWord: taken.wholeWord, regex: taken.regex };
                input.value = query.text;
                showToggles();
            }
            onState(true, query);
            input.focus();
            input.select();
            if (query.text !== '') apply();
            show();
        },
        close,
        step,
        refresh() {
            if (applied === null) return;
            target.refresh();
            show();
        },
        isOpen,
    };
}
