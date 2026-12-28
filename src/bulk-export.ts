/**
 * @module bulk-export
 * @description Export all diagrams (PlantUML, Mermaid, D2) from a Markdown file
 * as individual SVG or PNG image files into a subdirectory.
 *
 * Delegates rendering to the preview webview (same path as single diagram export),
 * then writes each diagram's data to a file.
 *
 * Output directory: {mdBaseName}_{format}/ (sibling to the Markdown file).
 * A directory already there is moved to the trash once the diagrams are written in a temporary one,
 * so an error before that leaves it as it is.
 * File naming: diagram-{index}.{format} (0-based, document order).
 */
import fs from 'fs';
import path from 'path';
import * as vscode from 'vscode';
import { discardFolder, renameWithRetry } from './export-images.js';
import { sanitizeSvgEntities, decodePngDataUrl } from './export-handler.js';
import { fileNameWithoutExtension } from './markdown-files.js';

/** Result of a bulk export operation. */
export interface BulkExportResult {
    outputDir: string;
    exported: number;
    failed: number;
}

/** Settles when the last export asked for ends. */
let lastExport: Promise<unknown> = Promise.resolve();

/**
 * Run an export after those asked for before it: they share the preview, which shows the file of one at a time.
 *
 * @param run - Shows the file and exports its diagrams.
 * @returns The result of `run`.
 */
export function queueExport<T>(run: () => Promise<T>): Promise<T> {
    const result = lastExport.then(run);
    lastExport = result.catch(() => { /* reported where the export was asked for */ });
    return result;
}

/** Data for a single diagram returned from the webview. */
export interface DiagramData {
    /** SVG markup (for svg format) or base64 PNG data URL (for png format). */
    data: string;
    /** 0-based index in document order; file names use 1-based numbering. */
    index: number;
}

/**
 * Export all diagrams from the preview webview as individual image files.
 *
 * Sends a message to the webview to collect all diagram data, then writes
 * each diagram to a file in the output directory.
 *
 * @param panel - The preview WebviewPanel whose webview contains the rendered diagrams.
 * @param mdFilePath - Absolute path to the Markdown file (used for output dir naming).
 * @param format - Output format: 'svg' or 'png'.
 * @returns Export result with counts and output directory path.
 */
export async function exportAllDiagrams(
    panel: vscode.WebviewPanel,
    mdFilePath: string,
    format: 'svg' | 'png',
): Promise<BulkExportResult> {
    // Let user choose output directory
    const mdBaseName = fileNameWithoutExtension(mdFilePath);
    const parentDir = path.dirname(mdFilePath);

    // macOS save dialog navigates into existing directories instead of using
    // the name as default. Find a name that doesn't conflict.
    let defaultName = `${mdBaseName}_diagrams`;
    let counter = 2;
    let candidate = path.join(parentDir, defaultName);
    while (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        defaultName = `${mdBaseName}_diagrams_${counter++}`;
        candidate = path.join(parentDir, defaultName);
    }

    const chosen = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(parentDir, defaultName)),
        title: vscode.l10n.t('Select export directory'),
    });
    if (!chosen) throw new Error('Aborted');
    const outputDir = chosen.fsPath;

    // Request all diagram data from the webview
    const diagrams = await new Promise<DiagramData[]>((resolve, reject) => {
        let settled = false;
        const cleanup = () => { settled = true; clearTimeout(timeout); listener.dispose(); disposeWatcher.dispose(); };

        const timeout = setTimeout(() => {
            if (settled) return;
            cleanup();
            reject(new Error('Webview did not respond'));
        }, 60000);

        const listener = panel.webview.onDidReceiveMessage((msg: { type: string; diagrams?: DiagramData[] }) => {
            // The page waits for its Mermaid diagrams, which it draws only while it is shown.
            if (!settled && msg.type === 'exportAllDiagramsWaiting' && !panel.visible) panel.reveal(undefined, true);
            if (settled || msg.type !== 'exportAllDiagramsResult') return;
            cleanup();
            resolve(msg.diagrams ?? []);
        });

        const disposeWatcher = panel.onDidDispose(() => {
            if (settled) return;
            cleanup();
            reject(new Error('Aborted'));
        });

        void panel.webview.postMessage({ type: 'exportAllDiagrams', format });
    });

    if (diagrams.length === 0) {
        throw new Error(vscode.l10n.t('No diagrams found in this file.'));
    }

    const temporary = path.join(path.dirname(outputDir), `${path.basename(outputDir)}.tmp-${Math.random().toString(36).slice(2, 10)}`);
    await fs.promises.mkdir(temporary, { recursive: true });

    // Write files
    let exported = 0;
    let failed = 0;

    let earlierDiscarded = false;
    try {
        for (const diag of diagrams) {
            const fileName = `diagram-${diag.index + 1}.${format}`;
            const filePath = path.join(temporary, fileName);

            if (!diag.data) {
                failed++;
                continue;
            }

            if (format === 'svg') {
                await fs.promises.writeFile(filePath, sanitizeSvgEntities(diag.data), 'utf8');
                exported++;
            } else {
                // PNG: data is a base64 data URL, without an image when the canvas was too large
                const bytes = decodePngDataUrl(diag.data);
                if (!bytes) {
                    failed++;
                    continue;
                }
                await fs.promises.writeFile(filePath, bytes);
                exported++;
            }
        }

        // Nothing was written: the earlier directory stays, as when there is no diagram.
        if (exported === 0) throw new Error(vscode.l10n.t('The diagram is not rendered, so it cannot be saved or copied.'));

        if (fs.existsSync(outputDir)) {
            await discardFolder(outputDir);
            earlierDiscarded = true;
        }
        await renameWithRetry(temporary, outputDir);
    } catch (err) {
        // With the earlier directory gone, the temporary one holds the only diagrams.
        if (!earlierDiscarded) await fs.promises.rm(temporary, { recursive: true, force: true }).catch(() => {});
        throw err;
    }

    return { outputDir, exported, failed };
}