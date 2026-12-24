/**
 * @module diff-overview
 * @description The strip at the right edge of a diff of two Reading Views, as in a text diff of
 * VS Code: it shows where in the whole document the changes are, and scrolls the page in place of
 * its scrollbar.
 *
 * - Removed text is in the left half, added text in the right half; changed text is in both
 * - A click brings the place to the middle of the view, and dragging goes on from there
 * - Only the right side has it. The left side has no scrollbar and leaves as much room, so that
 *   the texts are equally wide (OVERVIEW_WIDTH in diff-marks.ts)
 */

/** Class of the strip, styled in diff-marks.ts. */
export const OVERVIEW_CLASS = 'pmp-diff-overview';

/** Least height (px) of a change and of the slider. */
const MIN_MARK = 4;
const MIN_SLIDER = 20;

/** A part of the document, as [top, bottom) in on-screen px from its top. */
export type Span = [number, number];

/** The strip of a page. */
export interface DiffOverview {
    /** Show the strip with the places of the changes, in place of the ones it has. */
    show(removed: Span[], added: Span[]): void;
    /** Move the slider to the scroll position. */
    update(): void;
    /** Remove the strip. */
    remove(): void;
}

/** Join the parts that touch each other, in order. */
export function joinSpans(spans: Span[]): Span[] {
    const joined: Span[] = [];
    for (const [top, bottom] of [...spans].sort((a, b) => a[0] - b[0])) {
        const last = joined[joined.length - 1];
        if (last && top <= last[1] + 1) last[1] = Math.max(last[1], bottom);
        else joined.push([top, bottom]);
    }
    return joined;
}

/**
 * Make the strip of the page. It is not in the document until it is shown.
 *
 * @param onPress - Called when the reader presses the strip, before it scrolls the page.
 */
export function createDiffOverview(onPress: () => void): DiffOverview {
    const strip = document.createElement('div');
    strip.className = OVERVIEW_CLASS;
    strip.setAttribute('aria-hidden', 'true');
    const slider = document.createElement('b');

    const documentHeight = (): number => Math.max(document.body.scrollHeight, window.innerHeight);
    const sliderHeight = (): number => Math.max(MIN_SLIDER, window.innerHeight * window.innerHeight / documentHeight());

    const update = (): void => {
        const maxTop = documentHeight() - window.innerHeight;
        slider.hidden = maxTop <= 0;
        slider.style.height = sliderHeight() + 'px';
        slider.style.top = (maxTop > 0 ? window.scrollY / maxTop : 0) * (window.innerHeight - sliderHeight()) + 'px';
    };

    strip.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        // The text keeps its selection and the page its focus.
        event.preventDefault();
        window.focus();
        onPress();
        /** Scroll so that the slider starts at a height of the strip. */
        const slideTo = (top: number): void => {
            const maxTop = documentHeight() - window.innerHeight;
            window.scrollTo({ top: top / Math.max(1, window.innerHeight - sliderHeight()) * maxTop, behavior: 'instant' });
        };
        let grip = event.clientY - slider.offsetTop;
        if (event.target !== slider) {
            window.scrollTo({ top: event.clientY / window.innerHeight * documentHeight() - window.innerHeight / 2, behavior: 'instant' });
            update();
            grip = event.clientY - slider.offsetTop;
        }
        const move = (next: PointerEvent): void => slideTo(next.clientY - grip);
        const end = (): void => {
            strip.classList.remove('dragging');
            strip.removeEventListener('pointermove', move);
            strip.removeEventListener('pointerup', end);
            strip.removeEventListener('pointercancel', end);
        };
        strip.classList.add('dragging');
        strip.setPointerCapture?.(event.pointerId);
        strip.addEventListener('pointermove', move);
        strip.addEventListener('pointerup', end);
        strip.addEventListener('pointercancel', end);
    });

    return {
        show(removed, added) {
            const marks = ([['removed', removed], ['added', added]] as const).flatMap(([kind, spans]) => joinSpans(spans).map(([top, bottom]) => {
                const mark = document.createElement('i');
                mark.className = kind;
                mark.style.top = `min(${100 * top / documentHeight()}%, 100% - ${MIN_MARK}px)`;
                mark.style.height = `max(${100 * (bottom - top) / documentHeight()}%, ${MIN_MARK}px)`;
                return mark;
            }));
            strip.replaceChildren(...marks, slider);
            // A wide diagram goes on below the strip.
            strip.style.backgroundColor = getComputedStyle(document.body).backgroundColor;
            // Beside the body: a change in the body makes the page measure its lines again.
            if (!strip.isConnected) document.documentElement.append(strip);
            update();
        },
        update() { if (strip.isConnected) update(); },
        remove() { strip.remove(); },
    };
}
