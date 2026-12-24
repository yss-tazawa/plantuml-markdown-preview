/**
 * @module context-menu-focus
 * @description Opens the right-click menu of a page at the pointer while another VS Code
 * window has the focus (runs in the browser context).
 *
 * VS Code places a native menu by the window that has the focus. On macOS a right-click does
 * not focus the window it is in, so with a second window in front the menu would come out
 * beside the page. The page asks the extension for the focus first (a page cannot bring its
 * window to the front) and then repeats the right-click.
 */

/** How long to wait for the focus, in milliseconds. */
const FOCUS_TIMEOUT_MS = 1000;
/** Wait after the page got the focus, for the window to get it too, in milliseconds. */
const WINDOW_WAIT_MS = 100;

/**
 * Watch the right-clicks of the page.
 *
 * @param requestFocus - Asks the extension to reveal the page with the focus.
 */
export function focusBeforeContextMenu(requestFocus: () => void): void {
    window.addEventListener('contextmenu', event => {
        // The repeated right-click, or one made by a script, goes on as it is.
        if (!event.isTrusted || document.hasFocus()) return;
        const { target, clientX, clientY, screenX, screenY, ctrlKey, shiftKey, altKey, metaKey } = event;
        event.preventDefault();
        event.stopImmediatePropagation();
        requestFocus();
        const deadline = Date.now() + FOCUS_TIMEOUT_MS;
        const repeat = (): void => {
            // The page may have drawn the document again in the meantime.
            const at = target instanceof Node && target.isConnected ? target : document.elementFromPoint(clientX, clientY) ?? document.body;
            at.dispatchEvent(new MouseEvent('contextmenu', {
                bubbles: true, cancelable: true, composed: true, view: window, button: 2,
                clientX, clientY, screenX, screenY, ctrlKey, shiftKey, altKey, metaKey,
            }));
        };
        const wait = (): void => {
            if (document.hasFocus()) setTimeout(repeat, WINDOW_WAIT_MS);
            else if (Date.now() < deadline) setTimeout(wait, 20);
            else repeat();
        };
        wait();
    }, true);
}
