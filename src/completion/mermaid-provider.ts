/**
 * @module completion/mermaid-provider
 * @description Completion provider for Mermaid diagrams.
 *
 * Provides context-aware keyword suggestions including diagram type
 * declarations, diagram-specific keywords (flowchart, sequence, class, etc.),
 * and direction values.
 */
import * as vscode from 'vscode';
import type { KeywordContext } from './types.js';
import { diagramFenceAt } from '../utils.js';
import { toCompletionItem } from './types.js';
import { mermaidKeywords } from './mermaid-keywords.js';

/** Completion provider for Mermaid diagrams. */
export class MermaidCompletionProvider implements vscode.CompletionItemProvider {
    private readonly keywords = mermaidKeywords;

    /**
     * Provide completion items based on the cursor context.
     *
     * @param doc - The active text document.
     * @param pos - The cursor position.
     * @returns Completion items, or `undefined` if no completions apply.
     */
    provideCompletionItems(
        doc: vscode.TextDocument,
        pos: vscode.Position,
    ): vscode.CompletionItem[] | undefined {
        const line = doc.lineAt(pos.line).text;
        const before = line.substring(0, pos.character);
        const blockStart = this.findBlockStart(doc, pos.line);

        // First content line -- diagram type declaration
        if (!/^\s*%/.test(before) && this.isFirstContentLine(doc, pos.line, blockStart)) {
            return this.getItems('diagram-type');
        }

        // After 'direction '
        const dirMatch = before.match(/^\s*direction\s+(\w*)$/i);
        if (dirMatch) {
            return this.getItems('after-parent', undefined, 'direction');
        }

        // Line start -- keywords for the current diagram type
        if (before.match(/^\s*\S*$/)) {
            const diagramType = this.detectDiagramType(doc, blockStart);
            // '%' is outside word boundaries, so set an explicit range
            const prefixMatch = before.match(/^\s*(%\S*)$/);
            const range = prefixMatch
                ? new vscode.Range(pos.line, pos.character - prefixMatch[1].length, pos.line, pos.character)
                : undefined;
            return this.getItems('line-start', range, undefined, diagramType);
        }

        return undefined;
    }

    /**
     * Find the first content line of the block (line after the fence, or line 0).
     *
     * @param doc - The active text document.
     * @param line - The current cursor line.
     * @returns Line number of the first content line in the block.
     */
    private findBlockStart(doc: vscode.TextDocument, line: number): number {
        const fence = diagramFenceAt(i => doc.lineAt(i).text, line);
        return fence?.language === 'mermaid' ? fence.line + 1 : 0;
    }

    /**
     * Detect the Mermaid diagram type from the line that declares it.
     *
     * @param doc - The active text document.
     * @param blockStart - Line number of the first content line in the block.
     * @returns Diagram type identifier, or `undefined` if not detected.
     */
    private detectDiagramType(doc: vscode.TextDocument, blockStart: number): string | undefined {
        const line = this.findDeclaration(doc, blockStart, doc.lineCount);
        if (line === null) return undefined;
        const match = doc.lineAt(line).text.trim().match(
            /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|mindmap|timeline|gitGraph)/,
        );
        // Normalize v1 to v2 so keyword lookup works for both
        const type = match?.[1];
        return type === 'stateDiagram' ? 'stateDiagram-v2' : type;
    }

    /**
     * Find the line that declares the diagram type: the first one that is not empty, a comment
     * (`%% …`) or part of a directive (`%%{init: …}%%`, which may take several lines).
     *
     * @param doc - The active text document.
     * @param from - Line number of the first content line in the block.
     * @param to - Line the search ends before.
     * @returns Line number, or null when there is none.
     */
    private findDeclaration(doc: vscode.TextDocument, from: number, to: number): number | null {
        let inDirective = false;
        for (let i = from; i < to; i++) {
            const text = doc.lineAt(i).text.trim();
            if (inDirective || text.startsWith('%%{')) inDirective = !text.includes('}%%');
            else if (text && !text.startsWith('%%')) return i;
        }
        return null;
    }

    /**
     * Check whether the diagram type is still to be declared at the given line.
     *
     * @param doc - The active text document.
     * @param line - The current cursor line.
     * @param blockStart - Line number of the first content line in the block.
     * @returns `true` if no line between blockStart and line declares it.
     */
    private isFirstContentLine(doc: vscode.TextDocument, line: number, blockStart: number): boolean {
        return this.findDeclaration(doc, blockStart, line) === null;
    }

    /**
     * Filter keywords by context, parent, and diagram type, returning completion items.
     *
     * @param context - Keyword context to filter by.
     * @param range - Optional replacement range for the completion.
     * @param parent - Optional parent keyword for after-parent context.
     * @param diagramType - Optional Mermaid diagram type to filter keywords.
     * @returns Filtered completion items.
     */
    private getItems(
        context: KeywordContext,
        range?: vscode.Range,
        parent?: string,
        diagramType?: string,
    ): vscode.CompletionItem[] {
        return this.keywords
            .filter(e => {
                if (e.context !== context) return false;
                if (parent && e.parent !== parent) return false;
                if (context === 'line-start' && e.diagramType && e.diagramType !== diagramType) {
                    if (!(diagramType === 'graph' && e.diagramType === 'flowchart')) return false;
                }
                return true;
            })
            .map(e => toCompletionItem(e, range));
    }
}
