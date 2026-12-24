/**
 * @module diagram-insert
 * @description Inserts a diagram block into a Markdown source: an empty one, or a sample whose names are edited with Tab.
 *
 * Key behaviors:
 * - A block goes after the paragraph, list, table or other block the cursor is in, with a blank line on each side
 * - The empty block takes the selected lines, if there are any
 */
import * as vscode from 'vscode';
import { DIAGRAM_TEMPLATES, readDiagramTemplate, TEMPLATE_LANGUAGES, type TemplateLanguage } from './diagram-templates.js';

/** Where a block goes: after `line`, with `before` in front of it and `after` behind it. */
export interface InsertPlace { line: number; before: string; after: string }

/**
 * Find the place for a block.
 *
 * @param lines - Lines of the document.
 * @param cursor - Line of the cursor, 0-based.
 * @param blocks - First line and line after the last one of each top-level block of the document.
 */
export function findInsertPlace(lines: readonly string[], cursor: number, blocks: readonly (readonly [number, number])[]): InsertPlace {
    const isBlank = (line: number): boolean => line < 0 || line >= lines.length || lines[line].trim() === '';
    let line = cursor;
    const block = blocks.find(([start, end]) => start <= cursor && cursor < end);
    if (block) {
        // The range of a list can include the blank lines after it.
        line = block[1] - 1;
        while (line > block[0] && isBlank(line)) line--;
        if (line < cursor) line = cursor;
    }
    const before = !isBlank(line) ? '\n\n' : isBlank(line - 1) ? '' : '\n';
    return { line, before, after: isBlank(line + 1) ? '' : '\n' };
}

/**
 * Insert a block at the cursor of an editor.
 *
 * @param editor - Editor of the Markdown source.
 * @param snippet - Text of the block as a VS Code snippet.
 * @param blocks - The top-level blocks of the document (see {@link findInsertPlace}).
 */
async function insertBlock(editor: vscode.TextEditor, snippet: string, blocks: readonly (readonly [number, number])[]): Promise<void> {
    const { document } = editor;
    const lines = document.getText().split(/\r\n|\r|\n/);
    const { line, before, after } = findInsertPlace(lines, editor.selection.active.line, blocks);
    const end = document.lineAt(line).range.end;
    // The blank lines come first: a snippet takes the indentation of the line it is inserted in.
    if (before || after) {
        if (!await editor.edit(edit => edit.insert(end, before + after), { undoStopBefore: true, undoStopAfter: false })) return;
    }
    // With nothing before it, the line is blank: go in front of its spaces.
    const place = new vscode.Position(line + before.length, 0);
    await editor.insertSnippet(new vscode.SnippetString(snippet), place, { undoStopBefore: !(before || after), undoStopAfter: true });
}

/** Put the selected lines between the fences of a new block. In a list, the fences are indented as the first line so that the block stays in it. */
async function fenceSelection(editor: vscode.TextEditor, language: TemplateLanguage, blocks: readonly (readonly [number, number])[]): Promise<void> {
    const { start, end } = editor.selection;
    // A selection that ends at the start of a line does not take that line.
    const last = end.character === 0 && end.line > start.line ? end.line - 1 : end.line;
    const block = blocks.find(([first, next]) => first <= start.line && start.line < next);
    const inList = block !== undefined && /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]/.test(editor.document.lineAt(block[0]).text);
    const indent = inList ? /^[ \t]*/.exec(editor.document.lineAt(start.line).text)![0] : '';
    await editor.edit(edit => {
        edit.insert(new vscode.Position(start.line, 0), `${indent}\`\`\`${language}\n`);
        edit.insert(editor.document.lineAt(last).range.end, `\n${indent}\`\`\``);
    });
}

/**
 * Register the commands of the Insert PlantUML, Insert Mermaid and Insert D2 submenus.
 *
 * @param extensionPath - Folder of the extension.
 * @param readBlocks - Reads the top-level blocks of a Markdown source (see {@link findInsertPlace}).
 */
export function registerDiagramInsertCommands(
    extensionPath: string, readBlocks: (source: string) => readonly (readonly [number, number])[],
): vscode.Disposable[] {
    const register = (id: string, run: (editor: vscode.TextEditor) => Promise<void>): vscode.Disposable =>
        vscode.commands.registerCommand(`plantuml-markdown-preview.insertDiagram.${id}`, async () => {
            const editor = vscode.window.activeTextEditor;
            if (editor) await run(editor);
        });
    return TEMPLATE_LANGUAGES.flatMap(language => [
        register(`${language}.empty`, editor => editor.selection.isEmpty
            ? insertBlock(editor, `\`\`\`${language}\n$0\n\`\`\``, readBlocks(editor.document.getText()))
            : fenceSelection(editor, language, readBlocks(editor.document.getText()))),
        ...Object.keys(DIAGRAM_TEMPLATES[language]).map(kind => register(`${language}.${kind}`, editor =>
            insertBlock(editor, readDiagramTemplate(extensionPath, language, kind), readBlocks(editor.document.getText())))),
    ]);
}
