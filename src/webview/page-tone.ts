/**
 * @module page-tone
 * @description Tells whether a page is light or dark, which a preview theme decides apart from the
 * color theme of VS Code. The page has it in an attribute of `<html>`, for the colors of what floats
 * over it (floating-bar-style.ts): the extension writes it into the HTML, and the page
 * script updates it when the background changes.
 */

/** Attribute of `<html>`: `light` or `dark`. */
export const PAGE_TONE_ATTR = 'data-pmp-page-tone';

/**
 * Whether a color is light or dark, from its perceived luminance.
 *
 * @param color - `#rgb`, `#rrggbb`, `rgb()` or `rgba()`.
 * @returns Null for any other color, and for a transparent one.
 */
export function toneOf(color: string): 'light' | 'dark' | null {
    const value = color.trim();
    const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value)?.[1];
    const channels = hex
        ? (hex.length === 3 ? [...hex].map(c => c + c) : hex.match(/../g)!).map(c => parseInt(c, 16))
        : /^rgba?\(/.test(value) ? (value.match(/[\d.]+/g) ?? []).map(Number) : [];
    if (channels.length < 3 || channels[3] === 0) return null;
    // Rec. 601 relative luminance; < 128 reads as a dark background.
    return 0.299 * channels[0] + 0.587 * channels[1] + 0.114 * channels[2] < 128 ? 'dark' : 'light';
}

/** The attribute for the `<html>` tag of a page with this background, with a space before it; empty when its tone is not known. */
export function pageToneAttribute(background: string): string {
    const tone = toneOf(background);
    return tone ? ` ${PAGE_TONE_ATTR}="${tone}"` : '';
}

/** Update the attribute from the background the page has now. */
export function updatePageTone(): void {
    const tone = toneOf(getComputedStyle(document.body).backgroundColor);
    if (tone) document.documentElement.setAttribute(PAGE_TONE_ATTR, tone);
    else document.documentElement.removeAttribute(PAGE_TONE_ATTR);
}
