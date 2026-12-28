/* Test only: the same `callPopout` bridge as electron/preload.ts, alone. */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
    callPopout: {
        ticket: () => ipcRenderer.invoke('call-popout:ticket'),
        state: () => ipcRenderer.invoke('call-popout:state'),
        control: (what: string, on?: boolean) => ipcRenderer.send('call-popout:control', what, on),
        onState: (cb: (s: unknown) => void) => {
            const l = (_e: unknown, s: unknown) => cb(s);
            ipcRenderer.on('call-popout:state', l);
            return () => ipcRenderer.removeListener('call-popout:state', l);
        },
    },
});
