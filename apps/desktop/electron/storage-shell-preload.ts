/**
 * Preload for the storage shell window (electron/storage-shell.ts).
 *
 * Sandboxed: it may only require 'electron', so it imports nothing of ours.
 * The page gets exactly three functions: report it is ready, receive the view
 * to draw, and ask for one of a fixed set of actions. No path or other value
 * ever travels from the page to main — the folder pickers are main-process
 * dialogs.
 */
import { contextBridge, ipcRenderer } from 'electron';

const ACTIONS = new Set(['retry', 'locate', 'use-default', 'quit', 'cancel', 'retry-move', 'rollback', 'relaunch']);

contextBridge.exposeInMainWorld('storageShell', {
    ready: (): void => ipcRenderer.send('storage-shell:ready'),
    act: (name: string): void => {
        if (typeof name === 'string' && ACTIONS.has(name)) ipcRenderer.send('storage-shell:act', name);
    },
    onView: (cb: (view: unknown) => void): void => {
        ipcRenderer.on('storage-shell:view', (_e, view: unknown) => cb(view));
    },
});
