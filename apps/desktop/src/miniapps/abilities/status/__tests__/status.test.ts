// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AbilityDeps } from '../../types';

const sealed = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('../../../runtime/records', () => ({
    sealHere: vi.fn(async (_s, _k, type, body, id) => { sealed.rows.push({ type, body }); return { author_device_id: 'dev1', client_event_id: id, epoch: 1, nonce: 'n', ct: 'c', sig: 's' }; }),
    openRecord: vi.fn(async () => ({ ok: true, type: 'status.join', body: { room: 'room-0001', code: 'x' } })),
    toAppUserIds: vi.fn(),
}));
vi.mock('../../../cards/roomStore', () => ({ joinAndOpenRoom: vi.fn() }));
vi.mock('../../../api', () => ({ miniappsApi: { room: vi.fn(async () => ({ install_id: 'other' })) } }));

import { grants } from '../../grants';
import { statusAbility } from '../index';
import { _pendingAsk, _resetAsk, answerAsk } from '../ask';
import { parseJoinBlob } from '../join';
import { activityToShow, appStatus, detailToShare, setStatusAllowed } from '../store';
import { lineProblem } from '../text';
import { toWireGameDetail } from '../../../../utils/richPresence';

let pressed = true;
let n = 0;
function frame(installId = `install-${++n}`, name = 'Track Day') {
    const deps = {
        view: { installId, serverId: 'srv1', appId: 'cl.abilitycheck', channelId: 'ch1' }, manifest: { name }, me: { capabilities: ['status'] },
        token: 't', owner: {}, newId: () => `id-${++n}`, pressed: () => pressed, scope: () => ({ channelId: 'ch1', installId }),
    } as unknown as AbilityDeps;
    const h = statusAbility.handlers(deps);
    return { deps, set: async (p: Record<string, unknown>) => h['status.set']!(p), clear: async () => h['status.clear']!({}) };
}
const yes = (f: ReturnType<typeof frame>) => grants.give(f.deps.view.installId, 'status', { app: 'x', server: 'y' });

beforeEach(() => { pressed = true; sealed.rows = []; _resetAsk(); setStatusAllowed(true); });
afterEach(() => { appStatus.reset(); vi.useRealTimers(); });

describe('what a status may say', () => {
    it('plain text only: no links, markup, mentions or hidden characters', () => {
        for (const ok of ['Racing at Spa, P3', 'Lap 4/10 · 2:13.4', 'Node.js night', 'Version 1.2']) expect(lineProblem(ok), ok).toBeNull();
        for (const bad of ['see https://x.example', 'go to www.thing.net', 'discord.gg/abc', 'steam://connect/1.2.3.4', '**bold**', '<b>x</b>', '[a](b)', 'hi @everyone', 'a\u202Eb', '   ', 'x'.repeat(65)]) {
            expect(lineProblem(bad), bad).not.toBeNull();
        }
    });
});

describe('status.set', () => {
    it('needs a yes: without a press it says so, with one it asks, and "no" is kept', async () => {
        const f = frame();
        pressed = false;
        expect(await f.set({ text: 'Racing' })).toEqual({ shown: false, why: 'needs_yes' });
        expect(_pendingAsk()).toBeNull();
        pressed = true;
        const first = f.set({ text: 'Racing' });
        expect(_pendingAsk()?.title).toContain('Track Day');
        answerAsk(false);
        expect(await first).toEqual({ shown: false, why: 'declined' });
        expect(await f.set({ text: 'Racing' })).toEqual({ shown: false, why: 'declined' });
        expect(appStatus.current()).toBeNull();
    });

    it('asks once, then shows; the yes is for this app and server', async () => {
        const f = frame();
        const first = f.set({ text: ' Racing ', party: { size: 2, max: 8 } });
        answerAsk(true);
        expect(await first).toEqual({ shown: true });
        expect(appStatus.current()).toMatchObject({ text: 'Racing', app: 'Track Day', partySize: 2, partyMax: 8 });
        expect(sealed.rows.at(-1)).toMatchObject({ body: { text: 'Racing' } });
        expect(grants.has(f.deps.view.installId, 'status')).toBe(true);
        expect(await f.set({ text: 'Racing again' })).toEqual({ shown: true });
    });

    it('a refresh without a click, while the question is open, waits for the same answer and the newer text stays', async () => {
        const f = frame();
        const first = f.set({ text: 'Lap 1' });
        pressed = false;
        const refresh = f.set({ text: 'Lap 2' });
        answerAsk(true);
        expect(await first).toEqual({ shown: true });
        expect(await refresh).toEqual({ shown: true });
        expect(appStatus.current()).toMatchObject({ text: 'Lap 2' });
    });

    it('clear while the question is open wins over the call that was waiting', async () => {
        const f = frame();
        const first = f.set({ text: 'Lap 1' });
        await f.clear();
        answerAsk(true);
        expect(await first).toEqual({ shown: false, why: 'other_app' });
        expect(appStatus.current()).toBeNull();
    });

    it('is hidden while activity sharing is off or the member appears offline', async () => {
        const f = frame(); yes(f);
        setStatusAllowed(false);
        expect(await f.set({ text: 'Racing' })).toEqual({ shown: false, why: 'hidden' });
        expect(appStatus.current()).toBeNull();
    });

    it('two apps: the one that set last shows, and the other returns when it clears', async () => {
        const a = frame(undefined, 'A'), b = frame(undefined, 'B'); yes(a); yes(b);
        await a.set({ text: 'first' });
        await b.set({ text: 'second' });
        expect(await a.set({ text: 'first, refreshed' })).toEqual({ shown: false, why: 'other_app' });
        expect(appStatus.current()?.app).toBe('B');
        await b.clear();
        expect(appStatus.current()?.text).toBe('first, refreshed');
    });

    it('goes when the app is silent for 60 s, closes, or the yes is taken back', async () => {
        vi.useFakeTimers();
        const f = frame(); yes(f);
        await f.set({ text: 'Racing' });
        vi.advanceTimersByTime(59_000);
        expect(appStatus.current()).not.toBeNull();
        vi.advanceTimersByTime(1_000);
        expect(appStatus.current()).toBeNull();
        await f.set({ text: 'Racing' });
        statusAbility.dispose(f.deps.owner);
        expect(appStatus.current()).toBeNull();
        await f.set({ text: 'Racing' });
        grants.take(f.deps.view.installId, 'status');
        expect(appStatus.current()).toBeNull();
        yes(f);
        await f.set({ text: 'Racing' });
        appStatus.clearServer('srv1');
        expect(appStatus.current()).toBeNull();
    });

    it('allows six changes a minute', async () => {
        const f = frame(); yes(f);
        for (let i = 0; i < 6; i++) await f.set({ text: `lap ${i}` });
        await expect(f.set({ text: 'lap 7' })).rejects.toMatchObject({ code: 'MINIAPP_RATE_LIMITED' });
    });

    it('refuses a join to a room that is not this app\'s', async () => {
        const f = frame(); yes(f);
        await expect(f.set({ text: 'Racing', join: { room: 'room-0001' } })).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
    });

    it('seals a link join only when this computer would open it', async () => {
        const f = frame(); yes(f);
        // a web page is no way to join a game: left out
        await f.set({ text: 'Racing', join: { link: 'https://example.com/join' } });
        expect(sealed.rows.at(-1)).not.toHaveProperty('body.join');
        // a game link is sealed with no registration needed (it was once never registered, and Join never showed)
        const g = frame(); yes(g);
        await g.set({ text: 'Racing', join: { link: 'steam://connect/203.0.113.7:9600' } });
        expect(sealed.rows.at(-1)).toMatchObject({ body: { join: { link: 'steam://connect/203.0.113.7:9600' } } });
        const blob = appStatus.current()!.join!;
        expect(blob).not.toContain('steam');
        expect(parseJoinBlob(blob)).toMatchObject({ channel: 'ch1', install: g.deps.view.installId, epoch: 1 });
        expect(parseJoinBlob('garbage!')).toBeNull();
    });
});

describe('what our server gets', () => {
    it('the app’s id and sealed bytes, never the words', async () => {
        const f = frame(); yes(f);
        await f.set({ text: 'Racing at Spa', detail: 'P3', party: { size: 2, max: 8 }, since_ms: Date.now() });
        const wire = toWireGameDetail(activityToShow({ game: null, detail: null }, appStatus.current()).detail!);
        expect(Object.keys(wire).sort()).toEqual(['app', 'join']);
        expect(JSON.stringify(wire)).not.toMatch(/Racing|P3/);
        expect(sealed.rows.at(-1)).toMatchObject({ body: { text: 'Racing at Spa', detail: 'P3', party: { size: 2, max: 8 } } });
    });
});

describe('on the road game activity takes', () => {
    const app = { installId: 'i', appId: 'cl.abilitycheck', serverId: 's', app: 'Track Day', text: 'Racing', detail: 'P3', since: 5, partySize: null, partyMax: null, join: 'J'.repeat(20) };
    it('an app status stands before a detected game', () => {
        const got = activityToShow({ game: 'Solitaire', detail: null }, app);
        expect(got.game).toBe('Track Day');
        expect(got.detail).toMatchObject({ details: 'Racing', state: 'P3', start: 5, app: 'cl.abilitycheck' });
        expect(activityToShow({ game: 'Solitaire', detail: null }, null).game).toBe('Solitaire');
    });
    it('without "Share game details" only the app is told', () => {
        const d = detailToShare(activityToShow({ game: null, detail: null }, app).detail, false);
        expect(d).toEqual({ details: null, state: null, partySize: null, partyMax: null, start: null, end: null, app: 'cl.abilitycheck' });
    });
});
