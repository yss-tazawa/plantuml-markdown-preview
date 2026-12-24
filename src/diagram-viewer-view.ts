/**
 * @module diagram-viewer-view
 * @description The Diagram Viewer in the Secondary Side Bar.
 *
 * Key behaviors:
 * - One viewer per window, which shows the diagram opened last
 * - Without a diagram (its preview went away) the page explains how to show one; the side
 *   bar itself is never closed
 * - The side bar comes to the front only when the user opens a diagram
 * - Every message carries the whole state, so a page that was hidden or made again gets it right
 */
import * as vscode from 'vscode';
import type { TrackedFindPage } from './page-find-host.js';

/** View id, also the `webviewId` of its page in the `when` clauses of package.json. */
export const DIAGRAM_VIEWER_VIEW_ID = 'plantumlDiagramViewerView';
/** Context key that shows the view: set when the first diagram of the window is opened. */
const IN_SIDE_BAR_CONTEXT = 'plantumlMarkdownPreview.diagramViewerInSideBar';
/** Context key that shows the items for the diagram: set while the view shows one. */
const HAS_DIAGRAM_CONTEXT = 'plantumlMarkdownPreview.diagramViewerHasDiagram';

/** A diagram of a preview, as the view shows it. */
export interface SideBarDiagram {
    /** Id of the preview the diagram belongs to. */
    owner: number;
    /** 1-based diagram index within that preview. */
    index: number;
    /** File name of the preview, with the revision of a revision preview. */
    name: string;
    svg: string;
    bgColor?: string;
}

/** A diagram with the number of its opening, which tells the page a new diagram from an update. */
export interface ShownDiagram extends SideBarDiagram { id: number }

/** What the view takes from diagram-viewer.ts. */
export interface SideBarViewerHost {
    /** Build the page that shows a diagram, or the explanation for null. */
    buildHtml(webview: vscode.Webview, shown: ShownDiagram | null): string;
    /** Follow the page for its find bar. */
    trackPage(webview: vscode.Webview, requestFocus: () => void): TrackedFindPage;
    /** Handle a message of the page other than its load. */
    onMessage(message: unknown): void;
    /** Called when the view is shown, and when the user hides it. */
    onVisibility(visible: boolean): void;
}

/** Provider and state of the Diagram Viewer in the Secondary Side Bar. */
export class DiagramViewerView implements vscode.WebviewViewProvider {
    private view: vscode.WebviewView | null = null;
    private shown: ShownDiagram | null = null;
    private lastId = 0;

    constructor(private readonly host: SideBarViewerHost) {}

    /** The diagram the view shows, or null. */
    get diagram(): ShownDiagram | null { return this.shown; }

    /** Build the page. VS Code calls it when the view is first shown, and again after it was removed. */
    resolveWebviewView(view: vscode.WebviewView): void {
        this.view = view;
        const page = this.host.trackPage(view.webview, () => { void vscode.commands.executeCommand(`${DIAGRAM_VIEWER_VIEW_ID}.focus`); });
        const listeners = [
            view.webview.onDidReceiveMessage((message: unknown) => {
                if ((message as { type?: unknown } | null)?.type === 'webviewReady') this.postState();
                else this.host.onMessage(message);
            }),
            view.onDidChangeVisibility(() => {
                this.host.onVisibility(view.visible);
                if (view.visible) this.postState();
                else page.hidden();
            }),
            view.onDidDispose(() => {
                listeners.forEach(listener => listener.dispose());
                page.dispose();
                if (this.view === view) this.view = null;
            }),
        ];
        view.webview.html = this.host.buildHtml(view.webview, this.shown);
        this.host.onVisibility(view.visible);
    }

    /**
     * Show a diagram and bring the side bar to the front.
     *
     * @param diagram - The diagram to show. The one already shown keeps its zoom and position.
     */
    async open(diagram: SideBarDiagram): Promise<void> {
        const same = this.shown?.owner === diagram.owner && this.shown.index === diagram.index;
        this.shown = { ...diagram, id: same ? this.shown!.id : ++this.lastId };
        this.postState();
        await vscode.commands.executeCommand('setContext', HAS_DIAGRAM_CONTEXT, true);
        await vscode.commands.executeCommand('setContext', IN_SIDE_BAR_CONTEXT, true);
        await vscode.commands.executeCommand(`${DIAGRAM_VIEWER_VIEW_ID}.focus`);
    }

    /** Take a new SVG of a diagram, if it is the one shown. */
    update(owner: number, index: number, svg: string, bgColor?: string): void {
        if (this.shown?.owner !== owner || this.shown.index !== index) return;
        this.shown = { ...this.shown, svg, bgColor: bgColor ?? this.shown.bgColor };
        this.postState();
    }

    /**
     * Replace the diagram with the explanation when it belongs to a preview.
     *
     * @param owner - Id of the preview.
     * @param diagramCount - Diagrams the preview still has; the ones up to it stay.
     */
    clear(owner: number, diagramCount = 0): void {
        if (this.shown?.owner === owner && this.shown.index > diagramCount) this.clearDiagram();
    }

    /** Replace the diagram with the explanation. */
    clearDiagram(): void {
        if (!this.shown) return;
        this.shown = null;
        void vscode.commands.executeCommand('setContext', HAS_DIAGRAM_CONTEXT, false);
        this.postState();
    }

    /** Post a message to the page, if there is one. */
    post(message: unknown): void {
        void this.view?.webview.postMessage(message);
    }

    /** Remove the context keys (when the extension is deactivated). */
    async release(): Promise<void> {
        await vscode.commands.executeCommand('setContext', HAS_DIAGRAM_CONTEXT, undefined);
        await vscode.commands.executeCommand('setContext', IN_SIDE_BAR_CONTEXT, undefined);
    }

    private postState(): void {
        const { shown } = this;
        this.post(shown
            ? { type: 'updateSvg', id: shown.id, svg: shown.svg, bgColor: shown.bgColor, caption: diagramCaption(shown.name, shown.index) }
            : { type: 'showHelp' });
    }
}

/** The parts of a caption: the file name is shortened when the view is narrow, the rest is not. */
export interface DiagramCaption { before: string; name: string; after: string }

/**
 * Build the caption of a diagram, e.g. `design.md — Diagram 2`.
 *
 * @param name - File name.
 * @param index - 1-based diagram index.
 * @returns The caption split around the file name.
 */
export function diagramCaption(name: string, index: number): DiagramCaption {
    const [before, after = ''] = vscode.l10n.t('{0} — Diagram {1}', '\n', index).split('\n');
    return { before, name, after };
}
