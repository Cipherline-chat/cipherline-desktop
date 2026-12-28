// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchMiniappWs, onAppOff, onAppUpdatesChanged, onFilesChanged, onInstallChanged, onRoomsPush, onSessionEvents } from '../runtime/wsBus';
import { miniappsStore } from '../store';
import { setMiniappsHostForTests, type MiniappsPlatformHost } from '../host';

const row = { author_user_id: 'u1', author_device_id: 'd1', client_event_id: 'c1', epoch: 3, nonce: 'bm9uY2U=', ct: 'Y3Q=', sig: 'c2ln' };

describe('miniapp WebSocket pushes', () => {
    it('tells the Apps page that automatic updates changed, for a real server id only', () => {
        const seen: string[] = [];
        const off = onAppUpdatesChanged(id => seen.push(id));
        expect(dispatchMiniappWs('miniapp:updates', { server_id: 's1' })).toBe(true);
        dispatchMiniappWs('miniapp:updates', { server_id: 7 });
        off();
        dispatchMiniappWs('miniapp:updates', { server_id: 's2' });
        expect(seen).toEqual(['s1']);
    });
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

    it('the rooms list is read again within the time the server names, once however many pushes come meanwhile', () => {
        vi.useFakeTimers();
        const at = vi.spyOn(Math, 'random').mockReturnValue(0.5);
        const got = vi.fn();
        const off = onRoomsPush(got);
        dispatchMiniappWs('miniapp:rooms', { install_id: 'i1', spread_ms: 20 }); // two people: at once
        expect(got).toHaveBeenCalledTimes(1);
        dispatchMiniappWs('miniapp:rooms', { install_id: 'i1', spread_ms: 60_000 });
        dispatchMiniappWs('miniapp:rooms', { install_id: 'i1', spread_ms: 60_000 });
        vi.advanceTimersByTime(29_000);
        expect(got).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(2_000);
        expect(got).toHaveBeenCalledTimes(2);
        dispatchMiniappWs('miniapp:rooms', { install_id: 'i1' }); // a server from before it said so
        expect(got).toHaveBeenCalledTimes(3);
        off(); at.mockRestore(); vi.useRealTimers();
    });

    it('M11: a revoked build is closed at once and refused by the platform host from then on; other builds stay', () => {
        const revoke = vi.fn(async () => undefined);
        setMiniappsHostForTests({ revoke } as unknown as MiniappsPlatformHost);
        miniappsStore.reset();
        miniappsStore.open({ installId: 'i1', channelId: 'c', serverId: 's', appId: 'cl.watchparty', releaseId: 'r9', sessionId: 'i1', layout: 'center' });
        miniappsStore.open({ installId: 'i2', channelId: 'c2', serverId: 's2', appId: 'cl.watchparty', releaseId: 'r10', sessionId: 'i2', layout: 'center' });
        expect(dispatchMiniappWs('miniapp:disabled', { install_id: 'i1', app_id: 'cl.watchparty', release_id: 'r9' })).toBe(true);
        expect(miniappsStore.get().views.i1.stopped).toBe('withdrawn');
        expect(miniappsStore.get().views.i2.stopped).toBeNull();
        expect(revoke.mock.calls).toEqual([['r9']]);
    });

    it('M11: a switched-off app is closed everywhere and nothing is remembered, so switching it on brings it back', () => {
        const revoke = vi.fn(async () => undefined);
        setMiniappsHostForTests({ revoke } as unknown as MiniappsPlatformHost);
        miniappsStore.reset();
        miniappsStore.open({ installId: 'i1', channelId: 'c', serverId: 's', appId: 'cl.watchparty', releaseId: 'r9', sessionId: 'i1', layout: 'center' });
        const told: unknown[] = [];
        const off = onAppOff(o => told.push(o));
        expect(dispatchMiniappWs('miniapp:disabled', { install_id: 'i1', app_id: 'cl.watchparty' })).toBe(true);
        off();
        expect(miniappsStore.get().views.i1.stopped).toBe('disabled');
        expect(told).toEqual([{ appId: 'cl.watchparty', releaseId: null, inSmallWindow: false }]);
        expect(revoke).not.toHaveBeenCalled();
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
