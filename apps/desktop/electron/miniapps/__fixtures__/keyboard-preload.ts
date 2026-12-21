/** The three signals of the real preload (electron/preload.ts `miniapps.on*`), for the keyboard test's page. */
import { contextBridge, ipcRenderer } from 'electron';

const on = (channel: string) => (cb: (x?: unknown) => void) => {
    const h = (_e: unknown, x: unknown) => cb(x);
    ipcRenderer.on(channel, h);
    return () => { ipcRenderer.removeListener(channel, h); };
};
contextBridge.exposeInMainWorld('signals', {
    onPointerDown: on('miniapps:pointer-down'), onPressKey: on('miniapps:press-key'), onFrameKey: on('miniapps:frame-key'),
});
