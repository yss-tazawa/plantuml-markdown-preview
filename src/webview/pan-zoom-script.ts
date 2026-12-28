/**
 * @module pan-zoom-script
 * @description Shared pan & zoom JavaScript for webview panels.
 *
 * Returns inline JavaScript that provides pan, zoom, drag, and diagram
 * export functionality. Used by both diagram-viewer and mermaid-preview
 * webview panels.
 *
 * Assumes the following DOM elements exist:
 * - `#toolbar` — laid over the top of the viewport; the diagram is placed in the area below it
 * - `#viewport` — scrollable container
 * - `#svg-container` — holds the SVG element
 * - `#zoom-label` — displays the current zoom percentage
 * - `#btn-fit`, `#btn-100`, `#btn-zoom-in`, `#btn-zoom-out` — toolbar buttons
 *
 * Assumes `vscodeApi` variable is available (from `acquireVsCodeApi()`).
 *
 * Exposes these functions to the surrounding IIFE scope:
 * `applyTransform`, `getSvgNaturalSize`, `fitToWindow`, `resetZoom`,
 * `zoomAtCenter`, `handleDiagramAction`, the `cssColorRe` regex, and `fitted`,
 * which tells whether the diagram still has the place "Fit" gave it.
 */
import { FLOATING_BAR } from './floating-bar-style.js';

/**
 * Style of the toolbar and the viewport. The toolbar floats over the diagram in the look of the
 * find bar (find-bar.ts); the page places it.
 */
export const DIAGRAM_TOOLBAR_STYLE = `#toolbar {
    display: flex; white-space: nowrap;
    ${FLOATING_BAR}
}
#toolbar button {
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #ccc);
    border: 1px solid var(--vscode-contrastBorder, rgba(255,255,255,0.1)); border-radius: 4px;
    height: 24px; padding: 0 8px;
    font-family: var(--vscode-font-family, sans-serif); font-size: 12px; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
}
#toolbar button:hover {
    background: var(--vscode-button-secondaryHoverBackground, #505050);
}
#zoom-label {
    font-size: 12px; min-width: 44px; text-align: center;
    font-family: var(--vscode-editor-font-family, monospace);
}
#viewport {
    position: absolute; top: 0; left: 0; right: 0; bottom: 0;
    overflow: hidden; cursor: grab;
}
`;

/**
 * Return the shared pan & zoom JavaScript code as a string.
 *
 * @returns Inline JavaScript to embed in a webview `<script>` block.
 */
export function getPanZoomScript(): string {
    return `
    var viewport = document.getElementById('viewport');
    var container = document.getElementById('svg-container');
    var zoomLabel = document.getElementById('zoom-label');
    var MIN_SCALE = 0.1, MAX_SCALE = 20, ZOOM_STEP = 0.15;
    var scale = 1, translateX = 0, translateY = 0;
    var fitted = false;
    var isDragging = false, dragStartX = 0, dragStartY = 0, dragStartTX = 0, dragStartTY = 0;

    // The area below the toolbar, where the diagram is placed.
    function getDiagramArea() {
        // The row of the toolbar, which stays while a find bar takes the place of the toolbar.
        var top = document.getElementById('toolbar').parentElement.offsetHeight;
        return { top: top, w: viewport.clientWidth, h: viewport.clientHeight - top };
    }

    function applyTransform() {
        container.style.transform = 'translate(' + translateX + 'px,' + translateY + 'px) scale(' + scale + ')';
        zoomLabel.textContent = Math.round(scale * 100) + '%';
    }

    function getSvgNaturalSize() {
        var svg = container.querySelector('svg');
        if (!svg) return { w: 100, h: 100 };
        var vb = svg.getAttribute('viewBox');
        if (vb) {
            var parts = vb.split(/[\\s,]+/);
            if (parts.length === 4) return { w: parseFloat(parts[2]), h: parseFloat(parts[3]) };
        }
        var w = parseFloat(svg.getAttribute('width')) || svg.getBoundingClientRect().width;
        var h = parseFloat(svg.getAttribute('height')) || svg.getBoundingClientRect().height;
        return { w: w || 100, h: h || 100 };
    }

    // Size of the diagram at scale 1. A diagram of the preview is drawn with the scale set for
    // the preview, so it can differ from the natural size, which a saved image has.
    function getDrawnSize() {
        var svg = container.querySelector('svg');
        var rect = svg && svg.getBoundingClientRect();
        if (!rect || !(rect.width > 0) || !(rect.height > 0)) return getSvgNaturalSize();
        return { w: rect.width / scale, h: rect.height / scale };
    }

    function fitToWindow() {
        var sz = getDrawnSize();
        var area = getDiagramArea();
        var pad = 20;
        scale = Math.min((area.w - pad * 2) / sz.w, (area.h - pad * 2) / sz.h);
        scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
        translateX = (area.w - sz.w * scale) / 2;
        translateY = area.top + (area.h - sz.h * scale) / 2;
        fitted = true;
        applyTransform();
    }

    function resetZoom() {
        var sz = getDrawnSize();
        var area = getDiagramArea();
        scale = 1;
        translateX = (area.w - sz.w) / 2;
        translateY = area.top + (area.h - sz.h) / 2;
        fitted = false;
        applyTransform();
    }

    function zoomAtCenter(delta) {
        var prevScale = scale;
        scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * (1 + delta)));
        var area = getDiagramArea();
        var cx = area.w / 2, cy = area.top + area.h / 2;
        fitted = false;
        var ratio = scale / prevScale;
        translateX = cx - (cx - translateX) * ratio;
        translateY = cy - (cy - translateY) * ratio;
        applyTransform();
    }

    // Mouse wheel: vertical = zoom (cursor-centered), horizontal = pan
    viewport.addEventListener('wheel', function(e) {
        e.preventDefault();
        fitted = false;
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            // Horizontal scroll → horizontal pan
            translateX -= e.deltaX;
            applyTransform();
            return;
        }
        var prevScale = scale;
        var delta = e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP;
        scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * (1 + delta)));
        var rect = viewport.getBoundingClientRect();
        var cursorX = e.clientX - rect.left;
        var cursorY = e.clientY - rect.top;
        var ratio = scale / prevScale;
        translateX = cursorX - (cursorX - translateX) * ratio;
        translateY = cursorY - (cursorY - translateY) * ratio;
        applyTransform();
    }, { passive: false });

    // Drag to pan
    viewport.addEventListener('mousedown', function(e) {
        if (e.button !== 0) return;
        isDragging = true;
        viewport.classList.add('dragging');
        dragStartX = e.clientX; dragStartY = e.clientY;
        dragStartTX = translateX; dragStartTY = translateY;
        e.preventDefault();
    });
    window.addEventListener('mousemove', function(e) {
        if (!isDragging) return;
        fitted = false;
        translateX = dragStartTX + (e.clientX - dragStartX);
        translateY = dragStartTY + (e.clientY - dragStartY);
        applyTransform();
    });
    window.addEventListener('mouseup', function() {
        if (!isDragging) return;
        isDragging = false;
        viewport.classList.remove('dragging');
    });

    // Toolbar buttons
    document.getElementById('btn-fit').addEventListener('click', fitToWindow);
    document.getElementById('btn-100').addEventListener('click', resetZoom);
    document.getElementById('btn-zoom-in').addEventListener('click', function() { zoomAtCenter(ZOOM_STEP); });
    document.getElementById('btn-zoom-out').addEventListener('click', function() { zoomAtCenter(-ZOOM_STEP); });

    // Keep in sync with CSS_COLOR_RE in src/utils.ts.
    var cssColorRe = /^(#[\\da-fA-F]{3,8}|rgba?\\(\\s*[\\d.%,\\s\\/]+\\)|var\\(--[\\w-]+(?:,\\s*#[\\da-fA-F]{3,8})?\\)|transparent|inherit|currentColor|[\\w-]+)$/;

    // NOTE: This SVG-to-PNG canvas conversion logic is duplicated in
    // scroll-sync-webview.ts (handleSvgAsPng). The two run in separate
    // webview contexts and cannot share code directly.

    // A copy of the diagram without the colors of the find bar (see diagram-find.ts).
    function copyWithoutFindHits(svgEl) {
        var copy = svgEl.cloneNode(true);
        copy.querySelectorAll('rect[data-find-hit]').forEach(function(el) { el.remove(); });
        copy.querySelectorAll('mark[data-find-hit]').forEach(function(el) { el.replaceWith.apply(el, Array.from(el.childNodes)); });
        return copy;
    }

    /**
     * Save or copy a diagram. action='save' sends data to extension host
     * for file save; action='copy' writes directly to clipboard.
     */
    function handleDiagramAction(action, format) {
        var svgEl = container.querySelector('svg');
        if (!svgEl) {
            vscodeApi.postMessage({ type: 'diagramNotRendered' });
            return;
        }
        // As XML, with the namespace of the HTML labels and \`<br>\` closed
        // A comment of PlantUML may hold "--", which XML does not allow in a comment
        var svgData = new XMLSerializer().serializeToString(copyWithoutFindHits(svgEl)).replace(/<!--[\\s\\S]*?-->/g, '');
        if (format === 'svg') {
            vscodeApi.postMessage({ type: 'exportDiagramResult', format: 'svg', data: svgData });
            return;
        }
        // PNG: render SVG to canvas
        var sz = getSvgNaturalSize();
        var dpr = 2;
        var canvas = document.createElement('canvas');
        canvas.width = sz.w * dpr;
        canvas.height = sz.h * dpr;
        var ctx = canvas.getContext('2d');
        if (!ctx) {
            vscodeApi.postMessage({ type: action === 'copy' ? 'copyDiagramResult' : 'exportDiagramResult', success: false, format: 'png' });
            return;
        }
        var context = ctx;
        var img = new Image();
        img.onload = function() {
            context.drawImage(img, 0, 0, canvas.width, canvas.height);
            if (action === 'copy') {
                canvas.toBlob(function(blob) {
                    if (!blob) {
                        vscodeApi.postMessage({ type: 'copyDiagramResult', success: false, format: 'png' });
                        return;
                    }
                    // Promise.resolve().then also turns a synchronous throw (e.g. no ClipboardItem) into a failure.
                    Promise.resolve().then(function() {
                        return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                    }).then(function() {
                        vscodeApi.postMessage({ type: 'copyDiagramResult', success: true, format: 'png' });
                    }, function() {
                        vscodeApi.postMessage({ type: 'copyDiagramResult', success: false, format: 'png' });
                    });
                }, 'image/png');
            } else {
                try {
                    vscodeApi.postMessage({ type: 'exportDiagramResult', format: 'png', data: canvas.toDataURL('image/png') });
                } catch (e) {
                    vscodeApi.postMessage({ type: 'exportDiagramResult', format: 'png', data: '' });
                }
            }
        };
        img.onerror = function() {
            if (action === 'copy') {
                vscodeApi.postMessage({ type: 'copyDiagramResult', success: false, format: 'png' });
            } else {
                vscodeApi.postMessage({ type: 'exportDiagramResult', format: 'png', data: '' });
            }
        };
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgData);
    }
`;
}
