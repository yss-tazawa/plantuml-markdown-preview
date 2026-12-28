/**
 * @module color/register
 * @description Registers color providers for diagram languages.
 *
 * Sets up DocumentColorProvider instances for standalone PlantUML, Mermaid, and
 * D2 files, plus a Markdown router that delegates to the correct provider based
 * on fenced code block language.
 */
import * as vscode from 'vscode';
import { DiagramColorProvider, type DiagramLanguage } from './plantuml-color-provider.js';
import { DIAGRAM_FENCE_OPEN_RE, closesDiagramFence } from '../utils.js';
import { MARKDOWN_LANGUAGE_IDS } from '../markdown-files.js';

/**
 * Register color providers for all supported diagram languages.
 *
 * @param context - Extension context for disposable management.
 */
export function registerColorProviders(context: vscode.ExtensionContext): void {
    const plantuml = new DiagramColorProvider('plantuml');
    const mermaid = new DiagramColorProvider('mermaid');
    const d2 = new DiagramColorProvider('d2');

    context.subscriptions.push(
        // Standalone files
        vscode.languages.registerColorProvider({ language: 'plantuml' }, plantuml),
        vscode.languages.registerColorProvider({ language: 'mermaid' }, mermaid),
        vscode.languages.registerColorProvider({ language: 'd2' }, d2),
        // Markdown embedded fenced blocks
        vscode.languages.registerColorProvider(
            MARKDOWN_LANGUAGE_IDS.map(language => ({ language })),
            new MarkdownColorRouter(plantuml, mermaid, d2),
        ),
    );
}

/**
 * Detects fenced code blocks in Markdown and delegates color scanning
 * to the matching DiagramColorProvider.
 */
class MarkdownColorRouter implements vscode.DocumentColorProvider {
    constructor(
        private readonly plantuml: DiagramColorProvider,
        private readonly mermaid: DiagramColorProvider,
        private readonly d2: DiagramColorProvider,
    ) {}

    /**
     * Scan all fenced diagram blocks in the document and delegate color
     * detection to the appropriate language provider.
     * @param doc - The Markdown document to scan.
     * @returns Color information entries found inside diagram fences.
     */
    provideDocumentColors(doc: vscode.TextDocument): vscode.ColorInformation[] {
        const results: vscode.ColorInformation[] = [];
        let currentLang: DiagramLanguage | null = null;
        let openText = '';
        let blockStart = 0;

        for (let i = 0; i < doc.lineCount; i++) {
            const text = doc.lineAt(i).text;
            if (!currentLang) {
                const open = text.match(DIAGRAM_FENCE_OPEN_RE);
                const lang = open?.[1].toLowerCase();
                if (lang === 'plantuml' || lang === 'mermaid' || lang === 'd2') {
                    currentLang = lang;
                    openText = text;
                    blockStart = i + 1;
                }
            } else if (closesDiagramFence(text, openText)) {
                results.push(...this.getProvider(currentLang).scanLines(doc, blockStart, i));
                currentLang = null;
            }
        }
        // Handle unclosed fences (e.g. user is still typing the closing fence).
        if (currentLang) {
            results.push(...this.getProvider(currentLang).scanLines(doc, blockStart, doc.lineCount));
        }
        return results;
    }

    /**
     * Provide color presentation options for a picked color.
     * @param color - The color to present.
     * @returns Array of color presentations (always #RRGGBB format).
     */
    provideColorPresentations(color: vscode.Color): vscode.ColorPresentation[] {
        return this.plantuml.provideColorPresentations(color);
    }

    /**
     * Return the DiagramColorProvider for the given language.
     * @param lang - Diagram language identifier.
     * @returns Matching provider instance.
     */
    private getProvider(lang: DiagramLanguage): DiagramColorProvider {
        switch (lang) {
            case 'plantuml': return this.plantuml;
            case 'mermaid':  return this.mermaid;
            case 'd2':       return this.d2;
        }
    }
}
