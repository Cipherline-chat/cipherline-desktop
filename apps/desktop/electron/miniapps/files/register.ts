/** The Electron half of §32: the system's dialogs, and the engine wired to this process. One call from `register.ts`. */
import path from 'node:path';
import { app, BrowserWindow, dialog, type ipcMain, type WebContents } from 'electron';
import type { MiniappsHost } from '../host';
import { registerFilesIpc } from './ipc';
import { markFromInternet } from './mark';
import { realTransferDeps } from './transfer';

export function installFilesIpc(ipc: typeof ipcMain, host: MiniappsHost): void {
    const windowOf = (sender: unknown) => BrowserWindow.fromWebContents(sender as WebContents);
    const files = registerFilesIpc(ipc, {
        releaseFor: (wcId, releaseId) => host.releaseFor(wcId, releaseId),
        isRevoked: (releaseId) => host.revokedIds().has(releaseId),
        showOpen: async (sender, o) => {
            const win = windowOf(sender);
            const opts: Electron.OpenDialogOptions = {
                properties: o.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
                ...(o.extensions.length ? { filters: [{ name: o.extensions.join(', '), extensions: o.extensions }] } : {}),
            };
            const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
            return r.canceled ? [] : r.filePaths;
        },
        showSave: async (sender, o) => {
            const win = windowOf(sender);
            const opts: Electron.SaveDialogOptions = {
                defaultPath: o.name,
                ...(o.extension ? { filters: [{ name: o.extension.toUpperCase(), extensions: [o.extension] }, { name: '*', extensions: ['*'] }] } : {}),
            };
            const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
            return r.canceled || !r.filePath ? null : r.filePath;
        },
        showFolder: async (sender) => {
            const win = windowOf(sender);
            const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] };
            const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
            return r.canceled ? null : r.filePaths[0] ?? null;
        },
        saveJournal: path.join(app.getPath('userData'), 'miniapps-half-saved.json'),
        transfer: realTransferDeps(markFromInternet),
    });
    let closing = false;
    app.on('before-quit', () => { if (!closing) { closing = true; void files.closeAll(); } });
}
