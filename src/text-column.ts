/**
 * @module text-column
 * @description Text column of the Markdown preview, Reading View and revision preview: the widths a fixed
 * column steps through, the pure arithmetic choosing one, when the width badge shows,
 * the width the status bar shows and the output of the Current Layout HTML export.
 * Free of the `vscode` module so the webview script bundles it too.
 *
 * Key behaviors:
 * - A fixed column is the widest HTML export width that fits the preview at the zoom;
 *   none fitting, or the preview reaching TEXT_COLUMN_WIDE_FROM, is full width
 * - The badge shows when the column changes while the page runs, never on the first
 *   measurement, for a change of the preview's width during FIRST_QUIET_MS after the
 *   page's first one, or between the two kinds of full width; switching to the fixed
 *   setting shows it once, and switching to the full setting shows none
 */
import type { PreviewTextWidth } from './config.js';

/** Widths (px) a fixed column steps through: the HTML export widths (`htmlMaxWidth`). */
export const TEXT_COLUMN_STEPS: readonly number[] = [640, 768, 960, 1024, 1200, 1440];

/**
 * Preview width (px at 100%) from which a fixed column is full width again. A step's side
 * margin is widest, `(next step − step) ÷ 2`, right before the next step; the widest step
 * turns full width once its margin reaches the widest of those (1440 + 2 × 120 = 1680).
 */
export const TEXT_COLUMN_WIDE_FROM = TEXT_COLUMN_STEPS[TEXT_COLUMN_STEPS.length - 1]
    + Math.max(...TEXT_COLUMN_STEPS.slice(0, -1).map((step, i) => TEXT_COLUMN_STEPS[i + 1] - step));

/** A column: a step (px), `full` (no step fits) or `wide` (TEXT_COLUMN_WIDE_FROM and wider). */
export type TextColumn = number | 'full' | 'wide';

/** Attribute on `<html>` holding the step while the column is fixed. */
export const TEXT_COLUMN_ATTR = 'data-pmp-text-column';
/** Variable on `<html>` holding the column's on-screen width (step × zoom). */
export const TEXT_COLUMN_VAR = '--pmp-text-column-max';
/** Variable on `<html>` holding the preview zoom as a factor. */
export const PREVIEW_ZOOM_VAR = '--pmp-zoom';
/** Id of the `<head>` script running {@link textColumnInitScript}; its `data-mode` and
 *  `data-full-label` hand the setting and the badge's full width text to the webview script. */
export const TEXT_COLUMN_SCRIPT_ID = 'pmp-text-column';

/** Times (ms) the width badge takes to show, stays, and takes to hide. */
export const BADGE_FADE_IN_MS = 150;
export const BADGE_HOLD_MS = 800;
export const BADGE_FADE_OUT_MS = 300;
/** Time (ms) after the page's first measurement during which changes of the preview's width
 *  show no badge (the window and the panel settle their sizes right after VS Code starts). */
export const FIRST_QUIET_MS = 3000;

/**
 * Choose the column for a preview width. Self-contained (no outside names), so the page
 * can run its source before the body is drawn ({@link textColumnInitScript}).
 *
 * @param width - Preview width (px), the vertical scrollbar included.
 * @param zoom - Preview zoom (%), a whole number.
 * @param steps - Widths (px) in ascending order.
 * @param wideFrom - Preview width (px at 100%) from which the column is full width again.
 * @returns The widest step whose on-screen width fits, `full` when none does, or `wide`.
 */
export function pickTextColumn(width: number, zoom: number, steps: readonly number[], wideFrom: number): TextColumn {
    if (wideFrom * zoom <= width * 100) return 'wide';
    let picked: TextColumn = 'full';
    for (let i = 0; i < steps.length; i++) {
        if (steps[i] * zoom <= width * 100) picked = steps[i];
    }
    return picked;
}

/**
 * Choose the column for a setting, a preview width and a zoom.
 *
 * @param mode - The `previewTextWidth` setting.
 * @param width - Preview width (px), the vertical scrollbar included.
 * @param zoom - Preview zoom (%).
 * @returns The column; always `full` for the full setting.
 */
export function chooseTextColumn(mode: PreviewTextWidth, width: number, zoom: number): TextColumn {
    return mode === 'full' ? 'full' : pickTextColumn(width, zoom, TEXT_COLUMN_STEPS, TEXT_COLUMN_WIDE_FROM);
}

/**
 * Script the page runs in `<head>`, before the body is drawn: with the fixed setting, it
 * sets the column on `<html>` for the window's width, so the first paint is already in
 * the column. Nothing is set when no step fits or the width cannot be measured (0).
 *
 * @param zoom - Preview zoom (%) the page is built with.
 * @returns JavaScript source.
 */
export function textColumnInitScript(zoom: number): string {
    return `(function(){var w=window.innerWidth;if(!(w>0))return;` +
        `var c=(${pickTextColumn.toString()})(w,${zoom},${JSON.stringify(TEXT_COLUMN_STEPS)},${TEXT_COLUMN_WIDE_FROM});` +
        `if(typeof c!=='number')return;var r=document.documentElement;` +
        `r.setAttribute('${TEXT_COLUMN_ATTR}',String(c));r.style.setProperty('${TEXT_COLUMN_VAR}',c*${zoom}/100+'px');})();`;
}

/**
 * Width of the text (CSS px before the zoom, counted like a step: the side margins
 * included) that the status bar shows.
 *
 * @param column - The column.
 * @param clientWidth - Width (px) of `<html>` without the vertical scrollbar.
 * @param zoom - Preview zoom (%).
 * @returns The step, or for full width the width without the scrollbar divided by the zoom.
 */
export function textWidthValue(column: TextColumn, clientWidth: number, zoom: number): number {
    return typeof column === 'number' ? column : Math.round(clientWidth * 100 / zoom);
}

/**
 * Output of the Current Layout HTML export for the column a panel last reported.
 *
 * @param column - A step, `full`, or undefined when no panel reported one.
 * @returns The export of that step (centered) or of Full, or undefined for the export
 *   that follows `htmlMaxWidth` and `htmlAlignment`.
 */
export function currentLayoutExportOptions(column: number | 'full' | undefined): { fitToWidth: number | true; fitToWidthAlign?: 'left' } | undefined {
    if (column === undefined) return undefined;
    return column === 'full' ? { fitToWidth: true, fitToWidthAlign: 'left' } : { fitToWidth: column };
}

/** The width badge shown now; `visible` is false while it fades out. */
export interface TextColumnBadge {
    column: TextColumn;
    visible: boolean;
}

/** Why the column is measured: the preview's width, the zoom, or the setting changed,
 *  or a page that has just loaded took a setting changed since its HTML was built. */
export type TextColumnCause = 'resize' | 'zoom' | 'setting' | 'loaded';

/** What a {@link TextColumnWatch} does with its results. */
export interface TextColumnWatchOutput {
    /** The column changed. */
    apply(column: TextColumn, cause: TextColumnCause): void;
    /** The badge to show now, or null to remove it. */
    badge(badge: TextColumnBadge | null): void;
}

/** Follows one page's column and decides when the badge shows. */
export interface TextColumnWatch {
    /**
     * Measure the column.
     *
     * @param mode - The `previewTextWidth` setting.
     * @param width - Preview width (px); 0 while the panel is hidden.
     * @param zoom - Preview zoom (%).
     * @param cause - Why it is measured.
     */
    measure(mode: PreviewTextWidth, width: number, zoom: number, cause: TextColumnCause): void;
    /** The column applied now. */
    current(): TextColumn;
}

/** No measurement yet (apart from full width, so full width to 640 px still shows the badge). */
const UNMEASURED = Symbol('unmeasured');

/**
 * Follow one page's column. The badge shows when the column changes while the page runs
 * (also to full width), but not on the first measurement, not on the first after the
 * panel was hidden (width 0), not for a change of the preview's width during
 * FIRST_QUIET_MS after the page's first measurement, and not between the two kinds of
 * full width. A change of the setting removes a badge on show; switching to the fixed
 * setting then shows the column once, and switching to the full setting shows none.
 * The setting sent to a page that has just loaded (`loaded`) shows none either.
 * Changes in a row keep one badge, with its text changed and its time restarted.
 *
 * @param out - What to do with the results.
 * @param initial - The column the page starts with.
 * @param now - Clock (ms).
 * @returns The watch.
 */
export function createTextColumnWatch(out: TextColumnWatchOutput, initial: TextColumn, now: () => number = () => Date.now()): TextColumnWatch {
    let last: TextColumn | typeof UNMEASURED = UNMEASURED;
    let applied = initial;
    let firstMeasuredAt: number | null = null;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    let removeTimer: ReturnType<typeof setTimeout> | null = null;

    function clearBadge(): void {
        if (holdTimer !== null) clearTimeout(holdTimer);
        if (removeTimer !== null) clearTimeout(removeTimer);
        holdTimer = null;
        removeTimer = null;
        out.badge(null);
    }

    function announce(column: TextColumn): void {
        if (holdTimer !== null) clearTimeout(holdTimer);
        if (removeTimer !== null) clearTimeout(removeTimer);
        out.badge({ column, visible: true });
        holdTimer = setTimeout(() => {
            holdTimer = null;
            out.badge({ column, visible: false });
            removeTimer = setTimeout(() => {
                removeTimer = null;
                out.badge(null);
            }, BADGE_FADE_OUT_MS);
        }, BADGE_FADE_IN_MS + BADGE_HOLD_MS);
    }

    return {
        measure(mode, width, zoom, cause) {
            // A hidden panel measures 0: the next measurement counts as the first.
            if (!(width > 0)) {
                last = UNMEASURED;
                clearBadge();
                return;
            }
            if (firstMeasuredAt === null) firstMeasuredAt = now();
            const column = chooseTextColumn(mode, width, zoom);
            if (column !== applied) {
                applied = column;
                out.apply(column, cause);
            }
            if (cause === 'setting' || cause === 'loaded') {
                last = column;
                clearBadge();
                // Switching to the fixed setting shows the column once, but not on a page that has just loaded.
                if (cause === 'setting' && mode === 'fixed') announce(column);
                return;
            }
            const prev = last;
            last = column;
            if (prev === UNMEASURED || prev === column) return;
            if (cause === 'resize' && now() < firstMeasuredAt + FIRST_QUIET_MS) return;
            // Both are shown as full width.
            if (typeof prev !== 'number' && typeof column !== 'number') return;
            announce(column);
        },
        current() {
            return applied;
        },
    };
}
