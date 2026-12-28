import { contextBridge, ipcRenderer } from 'electron';
const call = (name: string) => (...a: unknown[]) => ipcRenderer.invoke(`store-safety:${name}`, ...a);
contextBridge.exposeInMainWorld('electronAPI', {
    platform: 'linux',
    ...(process.argv.includes('--no-safety') ? {} : { storeSafety: { info: call('info'), opened: call('opened'), loaded: call('loaded'), retry: call('retry'), accept: call('accept'), seenNotice: call('seen-notice'), releaseHold: call('release-hold'), forget: call('forget'), showFolder: call('show-folder') } }),
    secureKvOpen: (r: unknown) => ipcRenderer.invoke('open', r),
    secureKvSeal: (r: unknown) => ipcRenderer.invoke('seal', r),
    getLocalMasterKeyStatus: () => ipcRenderer.invoke('status'),
    getBlobCacheKey: () => ipcRenderer.invoke('blobkey'),
});
