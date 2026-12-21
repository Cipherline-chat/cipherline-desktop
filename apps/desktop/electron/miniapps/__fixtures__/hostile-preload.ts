// Harness renderer preload: exposes a fake privileged API (to prove the frame cannot see it) and relays frame-stopped.
import { contextBridge, ipcRenderer } from 'electron';
const stopped: unknown[] = [];
ipcRenderer.on('miniapps:frame-stopped', (_e, x) => { stopped.push(x); });
contextBridge.exposeInMainWorld('electronAPI', { secret: 'renderer-only', stopped: () => stopped.slice() });
