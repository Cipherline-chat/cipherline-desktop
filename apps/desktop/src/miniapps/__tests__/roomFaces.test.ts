// @vitest-environment jsdom
/**
 * The faces on app rows (contract §20.4): when the client asks, what it keeps, and that an API without the route is left alone.
 */
import { API_BASE } from '../../constants';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const get = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), isAxiosError: () => false } }));
vi.mock('../../components/EncryptedAvatar', () => ({ EncryptedAvatar: (p: { userId: string }) => React.createElement('i', { 'data-user': p.userId }) }));

const F = await import('../runtime/roomFaces');
const { AppRowFaces, inRoomsSentence } = await import('../ui/AppRowFaces');
const { dispatchMiniappWs } = await import('../runtime/wsBus');
const { SERVER_ROSTER_EVENT } = await import('../../utils/modEvents');

const person = (id: string, name = id) => ({ user_id: id, name, avatar_url: null });
const answer = (apps: unknown[], more: Record<string, unknown> = {}) => ({ data: { apps, poll_ms: 60_000, cache_ms: 5_000, ...more } });
const app = (install_id: string, names: string[], count = names.length) => ({ install_id, count, people: names.map((n) => person(n)) });

let hidden = false;
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });

let stops: Array<() => void> = [];
const follow = (server = 's1', token = 't') => { const stop = F.followRoomFaces(server, token); stops.push(stop); return stop; };
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5); get.mockReset(); hidden = false; F.resetRoomFaces(); });
afterEach(() => { stops.forEach((s) => s()); stops = []; vi.useRealTimers(); vi.restoreAllMocks(); });

describe('asking', () => {
    it('asks at once, then at the pace the server names, and not while the window is hidden', async () => {
        get.mockResolvedValue(answer([app('i1', ['ana'])]));
        follow();
        await tick(10);
        expect(get).toHaveBeenCalledTimes(1);
        expect(String(get.mock.calls[0][0])).toBe(`${API_BASE}/miniapps/servers/s1/here`); // exact: a second /v1 is a 404 and no faces at all
        expect(F.appFaces('i1')).toMatchObject({ count: 1, people: [{ userId: 'ana' }] });
        await tick(59_000);
        expect(get).toHaveBeenCalledTimes(1);
        await tick(2_000);
        expect(get).toHaveBeenCalledTimes(2);
        hidden = true;
        await tick(600_000);
        expect(get).toHaveBeenCalledTimes(2);
        hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
        await tick(1_000);
        expect(get).toHaveBeenCalledTimes(3);
    });

    it('a push for this server asks again, spread as told; another server\'s does not; a burst is one ask', async () => {
        get.mockResolvedValue(answer([]));
        follow();
        await tick(5_000);
        dispatchMiniappWs('miniapp:faces', { server_id: 'other', install_id: 'i1', spread_ms: 10 });
        await tick(5_000);
        expect(get).toHaveBeenCalledTimes(1);
        for (let i = 0; i < 20; i++) dispatchMiniappWs('miniapp:faces', { server_id: 's1', install_id: 'i1', spread_ms: 4_000 });
        await tick(1_900);
        expect(get).toHaveBeenCalledTimes(1);
        await tick(200); // 0.5 of the spread
        expect(get).toHaveBeenCalledTimes(2);
        await tick(10_000);
        expect(get).toHaveBeenCalledTimes(2);
    });

    it('asks again after a reconnect, a change in the member list, and my own coming into a room', async () => {
        get.mockResolvedValue(answer([]));
        follow();
        await tick(3_000);
        window.dispatchEvent(new Event('cipherline:ws-connected'));
        await tick(3_000);
        expect(get).toHaveBeenCalledTimes(2);
        window.dispatchEvent(new CustomEvent(SERVER_ROSTER_EVENT, { detail: { server_id: 's1' } }));
        await tick(8_000);
        expect(get).toHaveBeenCalledTimes(3);
        window.dispatchEvent(new Event(F.WATCH_CHANGED_EVENT));
        await tick(2_000);
        expect(get).toHaveBeenCalledTimes(4);
        await tick(8_000); // once more when the server's shared answer has run out
        expect(get).toHaveBeenCalledTimes(5);
    });

    it('stops when the server leaves the screen, and when no app here has rooms', async () => {
        get.mockResolvedValue(answer([]));
        const stop = follow();
        await tick(10);
        stop();
        await tick(600_000);
        expect(get).toHaveBeenCalledTimes(1);
        get.mockResolvedValue(answer([], { poll_ms: 0 }));
        follow('s2');
        await tick(600_000);
        expect(get).toHaveBeenCalledTimes(2);
    });

    it('an API without the route: nothing is shown and it is not asked again, on any server', async () => {
        get.mockRejectedValue({ response: { status: 404, data: { message: 'Cannot GET', statusCode: 404 } } });
        follow();
        await tick(600_000);
        document.dispatchEvent(new Event('visibilitychange'));
        follow('s2');
        await tick(600_000);
        expect(get).toHaveBeenCalledTimes(1);
    });

    it('a refusal with a code stops this server only; a failure keeps the faces and tries later', async () => {
        get.mockRejectedValueOnce({ response: { status: 404, data: { code: 'MINIAPPS_NOT_AVAILABLE' } } });
        follow();
        await tick(600_000);
        expect(get).toHaveBeenCalledTimes(1);
        get.mockResolvedValueOnce(answer([app('i2', ['bo'])]));
        follow('s2');
        await tick(10);
        expect(F.appFaces('i2')).not.toBeNull();
        get.mockRejectedValue(new Error('offline'));
        await tick(70_000);
        expect(F.appFaces('i2')).not.toBeNull();
        const n = get.mock.calls.length;
        await tick(61_000);
        expect(get.mock.calls.length).toBe(n + 1);
    });

    it('a renewed token keeps the faces; another account starts empty', async () => {
        get.mockResolvedValue(answer([app('i1', ['ana'])]));
        const a = F.followRoomFaces('s1', 'token-1', 'me');
        await tick(10);
        a();
        const b = F.followRoomFaces('s1', 'token-2', 'me');
        expect(F.appFaces('i1')).not.toBeNull();
        b();
        stops.push(F.followRoomFaces('s1', 'token-3', 'somebody-else'));
        expect(F.appFaces('i1')).toBeNull();
    });

    it('leaves out what it can not trust', () => {
        const p = F.parseFaces({ apps: [null, { install_id: 1 }, app('a', ['x', 'y', 'z', 'w'], 2), { install_id: 'b', count: 0, people: [person('q')] }, { install_id: 'c', count: 3, people: [] }], poll_ms: 1, cache_ms: 'x' });
        expect([...p.apps.keys()]).toEqual(['a']);
        expect(p.apps.get('a')).toMatchObject({ count: 3 });
        expect(p.pollMs).toBe(15_000);
        expect(p.cacheMs).toBe(0);
    });
});

describe('the row', () => {
    let host: HTMLDivElement; let root: Root;
    beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
    afterEach(() => { act(() => root.unmount()); host.remove(); });

    it('one change redraws one row', async () => {
        const renders: Record<string, number> = {};
        const Row = React.memo(({ id }: { id: string }) => {
            const f = F.useAppFaces(id);
            renders[id] = (renders[id] ?? 0) + 1;
            return React.createElement('div', null, f?.count ?? 0);
        });
        const ids = Array.from({ length: 30 }, (_, i) => `i${i}`);
        act(() => root.render(React.createElement(React.Fragment, null, ids.map((id) => React.createElement(Row, { key: id, id })))));
        get.mockResolvedValue(answer([app('i3', ['ana']), app('i7', ['bo'])]));
        follow();
        await act(async () => { await tick(10); });
        expect(renders.i3).toBe(2);
        expect(renders.i4).toBe(1);
        get.mockResolvedValue(answer([app('i3', ['ana', 'cy']), app('i7', ['bo'])]));
        await act(async () => { await tick(70_000); });
        expect([renders.i3, renders.i7, renders.i4]).toEqual([3, 2, 1]);
    });

    it.each([
        [1, ['alicia'], 'alicia is in it', []],
        [2, ['alicia', 'bobby'], 'alicia and bobby are in it', []],
        [3, ['alicia', 'bobby', 'cy'], 'alicia, bobby and cy are in it', ['+2']],
        [4, ['alicia', 'bobby', 'cy'], 'alicia, bobby and 2 others are in it', ['+3', '+2', '+1']],
        [60, ['alicia', 'bobby', 'cy'], 'alicia, bobby and 58 others are in it', ['+59', '+58', '+57']],
    ])('%i in it', (count, names, sentence, more) => {
        const faces = { count, people: names.map((n) => ({ userId: n, name: n, avatarId: null })) };
        expect(inRoomsSentence(faces)).toBe(sentence);
        act(() => root.render(React.createElement(AppRowFaces, { faces, token: 't' })));
        expect(host.querySelectorAll('.mapp-face')).toHaveLength(names.length);
        // one number for each number of faces the row may have room for (1, 2, 3)
        const got = [...host.querySelectorAll('.mapp-faces-more')].map((e) => e.textContent);
        expect(got).toEqual(more);
        expect(host.querySelector('.mapp-faces')!.getAttribute('title')).toBe(sentence);
    });
});

const some = (count: number) => ({ count, people: Array.from({ length: Math.min(3, count) }) });

describe('faces on an app row', () => {
    it('never writes "+1": the last person shows instead', () => {
        for (let count = 1; count <= 3; count++) for (const room of [1, 2, 3]) expect(count - F.facesShown(room, some(count))).not.toBe(1);
        expect(F.facesShown(1, some(2))).toBe(2);
        expect(F.facesShown(2, some(3))).toBe(3);
    });
    it('a narrow list still shows fewer of many', () => {
        expect([1, 2, 3].map((room) => F.facesShown(room, some(9)))).toEqual([1, 2, 3]);
        expect(F.facesShown(1, some(3))).toBe(1);
    });
    it('each face knows the room it needs', () => {
        expect([1, 2].map((n) => F.faceNeeds(n, some(2)))).toEqual([1, 1]);
        expect([1, 2, 3].map((n) => F.faceNeeds(n, some(3)))).toEqual([1, 2, 2]);
        expect([1, 2, 3].map((n) => F.faceNeeds(n, some(9)))).toEqual([1, 2, 3]);
    });
});
