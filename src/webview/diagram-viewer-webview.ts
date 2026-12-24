/**
 * @module diagram-viewer-webview
 * @description Adds the find bar to a page that shows one diagram: the Diagram Viewer and the
 * previews of PlantUML, Mermaid and D2 files (runs in the browser context).
 *
 * Key behaviors:
 * - The page's inline script owns the diagram (diagram-viewer.ts, mermaid-preview.ts). It shares
 *   its position through `window.diagramPanZoom`, sends messages through `window.postToExtension`
 *   and tells about a new SVG with a `diagramchange` event
 * - A new SVG of the same diagram is searched again without moving. In the Diagram Viewer,
 *   another diagram, or none, closes the bar; a preview of a diagram file keeps it open
 */
import { createDiagramFindTarget, revealInView, type DiagramTransform } from './diagram-find.js';
import { installFind } from './page-find.js';
import { updatePageTone } from './page-tone.js';

/** Position of the diagram, as the inline script shares it. */
interface DiagramPanZoom {
    get(): DiagramTransform;
    set(transform: DiagramTransform): void;
}

declare global {
    interface Window {
        /** Missing until the Mermaid library has loaded, in a preview of a Mermaid file. */
        diagramPanZoom?: DiagramPanZoom;
        postToExtension?(message: unknown): void;
    }
    interface DocumentEventMap { diagramchange: CustomEvent<{ same: boolean }> }
}

// The inline script sets the background of a new preview theme on <body>.
updatePageTone();
new MutationObserver(updatePageTone).observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });

const viewport = document.getElementById('viewport');
const container = document.getElementById('svg-container');
const viewerTop = document.getElementById('viewer-top');
const labels = document.currentScript?.getAttribute('data-labels');

if (viewport && container && viewerTop && labels) {
    const reveal = (element: Element): void => {
        const panZoom = window.diagramPanZoom;
        if (!panZoom) return;
        const box = element.getBoundingClientRect();
        const view = viewport.getBoundingClientRect();
        panZoom.set(revealInView(
            panZoom.get(),
            { x: box.left - view.left, y: box.top - view.top, w: box.width, h: box.height },
            { w: view.width, h: view.height },
            viewerTop.getBoundingClientRect().bottom - view.top,
        ));
    };
    const bar = installFind({
        target: createDiagramFindTarget(container, reveal),
        labels,
        host: viewerTop,
        post: message => window.postToExtension?.(message),
        focusPage: () => viewport.focus(),
        // The page explains how to show a diagram, or shows an error: there is nothing to find.
        canOpen: () => container.querySelector('svg') !== null,
    });
    document.addEventListener('diagramchange', event => {
        if (event.detail.same) bar.refresh();
        else bar.close();
    });
}
