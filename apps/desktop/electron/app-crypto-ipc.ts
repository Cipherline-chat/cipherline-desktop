/**
 * IPC for the bot protocol (task T9): `apps:*` channels -> AppCryptoService. Every channel goes through the
 * global sender guard (`installIpcSenderGuard` in main.ts wraps ipcMain before this registers). Errors keep
 * the `[BOTP:<code>]` prefix so the renderer can branch on the code.
 *
 * Everything but `apps:set-enabled` / `apps:is-enabled` refuses while apps are off (the default), so with
 * BOTS_ENABLED=false nothing here does any work.
 */
import type { IpcMain } from 'electron';
import { getChannelKey } from './channel-keys';
import { secureStore } from './storage';
import { AppCryptoService } from './app-crypto-service';

export const appCrypto = new AppCryptoService({
    store: {
        get: (k) => secureStore.get(k),
        set: (k, v) => secureStore.set(k, v),
        keysWithPrefix: (p) => secureStore.keysWithPrefix(p),
    },
    getChannelKey: (channelId, epoch) => getChannelKey(channelId, epoch),
});

export const APP_CRYPTO_CHANNELS = [
    'apps:set-enabled', 'apps:is-enabled', 'apps:pin-root', 'apps:accept-root-change', 'apps:certified-device-keys',
    'apps:note-app-devices', 'apps:seal-invocation', 'apps:bind-interaction', 'apps:discard-pending',
    'apps:open-self-fanout', 'apps:open-reply', 'apps:make-inbox-key', 'apps:verify-inbox-key', 'apps:open-post',
    'apps:root-fingerprint', 'apps:create-sealed-webhook-key', 'apps:strip-key-fragments', 'apps:seal-voice-key',
] as const;

export function registerAppCryptoIpc(ipcMain: IpcMain, svc: AppCryptoService = appCrypto): void {
    /* eslint-disable @typescript-eslint/no-explicit-any -- renderer payloads; AppCryptoService validates every field */
    ipcMain.handle('apps:set-enabled', (_e, on: unknown) => { svc.setEnabled(on === true); return svc.isEnabled(); });
    ipcMain.handle('apps:is-enabled', () => svc.isEnabled());
    ipcMain.handle('apps:pin-root', (_e, appId: string, rootPub: string) => svc.pinRoot(appId, rootPub));
    ipcMain.handle('apps:accept-root-change', (_e, appId: string, rootPub: string) => svc.acceptRootChange(appId, rootPub));
    ipcMain.handle('apps:certified-device-keys', (_e, appId: string, devices: any) => svc.certifiedKeys(appId, devices));
    ipcMain.handle('apps:note-app-devices', (_e, ids: unknown) => { if (svc.isEnabled() && Array.isArray(ids)) svc.noteAppDevices(ids); });
    ipcMain.handle('apps:seal-invocation', (_e, req: any) => svc.sealInvocation(req));
    ipcMain.handle('apps:bind-interaction', (_e, pendingId: string, interactionId: string) => svc.bindInteraction(pendingId, interactionId));
    ipcMain.handle('apps:discard-pending', (_e, pendingId: string) => svc.discardPending(pendingId));
    ipcMain.handle('apps:open-self-fanout', (_e, req: any) => svc.openSelfFanout(req));
    ipcMain.handle('apps:open-reply', (_e, req: any) => svc.openReply(req));
    ipcMain.handle('apps:make-inbox-key', (_e, channelId: string, scope: any, epoch: number) => svc.makeInboxKey(channelId, scope, epoch));
    ipcMain.handle('apps:verify-inbox-key', (_e, published: any) => svc.verifyInboxKey(published));
    ipcMain.handle('apps:open-post', (_e, req: any) => svc.openPost(req));
    ipcMain.handle('apps:root-fingerprint', (_e, rootPub: string) => svc.rootFingerprint(rootPub));
    ipcMain.handle('apps:create-sealed-webhook-key', () => svc.createSealedWebhookKey());
    ipcMain.handle('apps:strip-key-fragments', (_e, value: unknown) => svc.stripKeyFragments(value));
    ipcMain.handle('apps:seal-voice-key', (_e, req: any) => svc.sealVoiceKey(req));
    /* eslint-enable @typescript-eslint/no-explicit-any */
}
