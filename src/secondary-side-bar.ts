/**
 * @module secondary-side-bar
 * @description What the views in the Secondary Side Bar share: the outline and the Diagram Viewer.
 */
import * as vscode from 'vscode';

/** Whether this VS Code lets an extension add a view to the Secondary Side Bar. */
export function supportsSecondarySideBar(): boolean {
    const [major, minor] = vscode.version.split('.').map(Number);
    return major > 1 || (major === 1 && minor >= 106);
}

/**
 * Close the side bar at the start when it showed a view at the end.
 *
 * VS Code opens the side bar again after a restart when it was open, but a view of this extension is
 * not there until the user opens it: another view (a terminal, the chat) would come up in its place.
 *
 * @param state - Workspace state, which remembers whether the side bar shows the view.
 * @param key - Key of the view in it.
 */
export function closeAfterRestart(state: vscode.Memento, key: string): void {
    if (!state.get<boolean>(key)) return;
    void state.update(key, undefined);
    void vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
}
