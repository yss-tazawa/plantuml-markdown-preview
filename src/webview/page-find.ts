/**
 * @module page-find
 * @description Puts the find bar in a page and connects it with the extension (runs in the
 * browser context).
 *
 * Key behaviors:
 * - The find key opens the bar, and closes it while it is open; so does the right-click menu.
 *   Escape closes it too, with the focus in the bar or in the page
 * - Reports the focus of the page: the find keys work while a page has it (page-find-host.ts)
 * - Reports what the bar searches for, which the other side of a diff takes over
 * - Repeats a right-click made while another window has the focus (context-menu-focus.ts)
 */
import { focusBeforeContextMenu } from './context-menu-focus.js';
import type { FindTarget } from './diagram-find.js';
import { createFindBar, FIND_BAR_STYLE, type FindBar, type FindBarLabels } from './find-bar.js';

/** What a page gives to {@link installFind}. */
export interface FindPageOptions {
    /** What the bar searches. */
    target: FindTarget;
    /** Texts of the bar as JSON (`findBarLabelsJson`). */
    labels: string;
    /** Element the bar is added to. */
    host: Element;
    /** Whether the page shows a Markdown document, which has the navigation buttons. */
    isDocument?: boolean;
    /** Post a message to the extension. */
    post(message: { type: string; [key: string]: unknown }): void;
    /** Give the focus back to the page when the bar closes. */
    focusPage(): void;
    /** Whether there is something to search now; always by default. */
    canOpen?(): boolean;
}

/**
 * Add the find bar to the page.
 *
 * @param options - The page's side of it.
 * @returns The bar, for the page to refresh and close.
 */
export function installFind({ target, labels, host, isDocument, post, focusPage, canOpen }: FindPageOptions): FindBar {
    const style = document.createElement('style');
    style.textContent = FIND_BAR_STYLE;
    document.head.append(style);

    const bar = createFindBar(target, JSON.parse(labels) as FindBarLabels, (open, query) => post({ type: 'findState', open, query }));
    host.append(bar.element);

    const closeBar = (): void => {
        bar.close();
        focusPage();
    };
    window.addEventListener('keydown', event => {
        // Escape belongs to the input method while it composes.
        if (event.key !== 'Escape' || event.isComposing || !bar.isOpen()) return;
        event.preventDefault();
        closeBar();
    });
    window.addEventListener('message', event => {
        const message = event.data as { type?: unknown; query?: unknown } | null;
        if (message?.type === 'find') {
            // The same key closes the bar again. A query comes from the other side of a diff, whose bar moves here.
            if (bar.isOpen() && message.query === undefined) closeBar();
            else if (bar.isOpen() || !canOpen || canOpen()) bar.open(message.query);
        } else if (message?.type === 'findNext') bar.step(1);
        else if (message?.type === 'findPrevious') bar.step(-1);
        else if (message?.type === 'findClose') bar.close();
    });

    const reportFocus = (): void => post({ type: 'focusChanged', focused: document.hasFocus(), isDocument });
    window.addEventListener('focus', reportFocus);
    window.addEventListener('blur', reportFocus);
    if (document.hasFocus()) reportFocus();
    // The menu offers to show or to hide the bar of this page. Read before VS Code takes the context.
    window.addEventListener('contextmenu', () => {
        const context = JSON.parse(document.body.dataset.vscodeContext ?? '{}') as Record<string, unknown>;
        context.findBar = bar.isOpen() ? 'open' : !canOpen || canOpen() ? 'closed' : 'none';
        document.body.dataset.vscodeContext = JSON.stringify(context);
        post({ type: 'contextMenu' });
    }, true);
    focusBeforeContextMenu(() => post({ type: 'requestFocus' }));
    return bar;
}
