// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchMiniappWs, onFilesChanged, onInstallChanged, onSessionEvents } from '../runtime/wsBus';
import { miniappsStore } from '../store';
import { setMiniappsHostForTests, type MiniappsPlatformHost } from '../host';

const row = { author_user_id: 'u1', author_device_id: 'd1', client_event_id: 'c1', epoch: 3, nonce: 'bm9uY2U=', ct: 'Y3Q=', sig: 'c2ln' };

describe('miniapp WebSocket pushes', () => {
    beforeEach(() => { miniappsStore.reset(); setMiniappsHostForTests(null); });

    it('routes a well-formed event to its session and drops malformed ones', () => {
        const got = vi.fn();
        const off = onSessionEvents('s1', got);
        dispatchMiniappWs('miniapp:event', { install_id: 'i1', session_id: 's1', seq: 4, sealed: row });
        dispatchMiniappWs('miniapp:event', { install_id: 'i1', session_id: 's1', seq: 5, sealed: { ...row, sig: 7 } });
        dispatchMiniappWs('miniapp:event', { install_id: 'i1', session_id: 's1', seq: 1.5, sealed: row });
        off();
        expect(got).toHaveBeenCalledTimes(1);
        expect(got.mock.calls[0][0].row.seq).toBe(4);
    });

    it('M11: miniapp:disabled closes the app at once and revokes its release in the platform host', () => {
        const revoke = vi.fn(async () => undefined);
        setMiniappsHostForTests({ revoke } as unknown as MiniappsPlatformHost);
        miniappsStore.open({ installId: 'i1', channelId: 'c', serverId: 's', appId: 'cl.watchparty', releaseId: 'r9', sessionId: 'i1', layout: 'center' });
        expect(dispatchMiniappWs('miniapp:disabled', { app_id: 'cl.watchparty' })).toBe(true);
        expect(miniappsStore.get().views.i1.stopped).toBe('disabled');
        expect(revoke).toHaveBeenCalledWith('r9');
    });

    it('ignores events that are not for apps', () => {
        expect(dispatchMiniappWs('message:new', {})).toBe(false);
    });

    it('an open app is told when its settings or permissions were changed', () => {
        const got: string[] = [];
        const off = onInstallChanged((id) => got.push(id));
        dispatchMiniappWs('miniapp:install', { install_id: 'i1' });
        dispatchMiniappWs('miniapp:actions', { install_id: 'i2' });
        dispatchMiniappWs('miniapp:install', { install_id: 42 });
        dispatchMiniappWs('miniapp:session', { install_id: 'i3' });
        off();
        expect(got).toEqual(['i1', 'i2']);
    });

    it('miniapp:files reaches the files listeners with the install id and ignores a malformed push', () => {
        const got: string[] = [];
        const off = onFilesChanged((id) => got.push(id));
        dispatchMiniappWs('miniapp:files', { install_id: 'i7' });
        dispatchMiniappWs('miniapp:files', { install_id: 42 });
        off();
        dispatchMiniappWs('miniapp:files', { install_id: 'i8' });
        expect(got).toEqual(['i7']);
    });
});
