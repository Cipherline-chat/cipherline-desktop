/** The calls an open app needs, word for word as electron/preload.ts exposes them. */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
    getLatestChannelEpoch: async () => 1,
    apps: { stripKeyFragments: (value: unknown) => ipcRenderer.invoke('apps:strip-key-fragments', value) },
    miniapps: {
        seal: (a: unknown) => ipcRenderer.invoke('miniapps:seal', a),
        open: (a: unknown) => ipcRenderer.invoke('miniapps:open', a),
    },
});
