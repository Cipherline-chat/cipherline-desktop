import { cutAround } from './placement';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Miniapps } from '@cipherline/shared';
import { WebController, WEB_METHODS, type WebListAnswer } from './webController';
import { covered, ours, pageRect } from './placement';
import type { WebHostEvent, WebHostOpen, WebSite } from './policy';

const site = (host: string, o: Partial<WebSite> = {}): WebSite => ({ host, subdomains: false, state: 'ok', ...o });
const MIN = 60_000;

type Bare = WebHostEvent extends infer E ? (E extends unknown ? Omit<E, 'slot'> : never) : never;
function setup(o: { sites?: WebSite[]; yes?: string[]; on?: WebListAnswer['on']; noHost?: boolean; listOnly?: boolean } = {}) {
    let hear: (e: WebHostEvent) => void = () => undefined;
    const w = {
        sites: o.sites ?? [site('club.org'), site('harbor.net', { subdomains: true })], on: o.on ?? 'all' as WebListAnswer['on'], listFails: false,
        yes: new Set(o.yes ?? []), opens: [] as WebHostOpen[], sets: [] as Array<Record<string, unknown>>, gos: [] as string[], closes: [] as string[], places: [] as unknown[], events: [] as Array<[string, Record<string, unknown>]>, escapes: 0, address: 'https://club.org/a' as string | null, reads: 0,
    };
    const c = new WebController({
        ...(o.listOnly ? { listOnly: true } : {}),
        host: o.noHost ? null : {
            open: async (a) => { w.opens.push(a); }, set: async (a) => { w.sets.push(a); }, place: async (a) => { w.places.push(a.rect); }, go: async (a) => { w.gos.push(a.to); }, close: async (a) => { w.closes.push(a.slot); },
            still: async () => null, address: async () => w.address, onEvent: (cb) => { hear = cb; return () => { hear = () => undefined; }; },
        },
        list: async () => { w.reads++; if (w.listFails) throw new Error('offline'); return { sites: w.sites, may_edit: true, on: w.on }; },
        add: async (s) => { if (s.host === 'bad.org') throw Object.assign(new Error('x'), { status: 422, code: 'MINIAPP_WEB_REFUSED', why: 'adult' }); if (s.host === 'slow.org') throw Object.assign(new Error('x'), { status: 503, code: 'MINIAPP_WEB_UNCHECKED' }); if (s.host === 'no.org') throw Object.assign(new Error('x'), { status: 403, code: 'FORBIDDEN' }); const r = site(s.host, s); w.sites = [...w.sites, r]; return { ...r, extra: 1 } as WebSite; },
        remove: async (h) => { w.sites = w.sites.filter((x) => x.host !== h); }, report: async () => undefined,
        hasConsent: (h) => w.yes.has(h), giveConsent: (h) => { w.yes.add(h); }, emit: (ev, p) => { w.events.push([ev, p]); }, onEscape: () => { w.escapes++; }, newId: (() => { let n = 0; return () => `slot-${++n}`; })(),
    });
    const slot = () => w.opens.at(-1)?.slot ?? '';
    const state = (s: 'loading' | 'ready' | 'stopped' | 'closed', x: Record<string, unknown> = {}) => hear({ slot: slot(), type: 'state', state: s, can_back: false, can_forward: false, at_start: true, ...x } as WebHostEvent);
    const open = (x: Record<string, unknown> = {}) => c.handle('web.open', { url: 'https://club.org/a', links: 'site', input: 'scroll', ...x });
    const told = () => w.events.filter(([e]) => e === 'web.state').at(-1)?.[1];
    return { c, w, slot, state, open, told, hear: (e: Bare) => hear({ slot: slot(), ...e } as WebHostEvent) };
}

beforeEach(() => { vi.useFakeTimers({ now: 1_800_000_000_000 }); });
afterEach(() => { vi.useRealTimers(); });

describe('the site list on the app\'s own page in App Settings (contract §5.5)', () => {
    it('lists, adds and removes sites, and never shows one', async () => {
        const { c, w } = setup({ noHost: true, listOnly: true });
        expect(await c.handle('web.sites', {})).toMatchObject({ available: true, may_edit: true, sites: [{ host: 'club.org' }, { host: 'harbor.net' }] });
        await c.handle('web.removeSite', { host: 'club.org' });
        expect(w.sites.map((x) => x.host)).toEqual(['harbor.net']);
        for (const m of ['web.open', 'web.set', 'web.go', 'web.close', 'web.area', 'web.share']) {
            await expect(c.handle(m, { url: 'https://harbor.net/', to: 'back' }), m).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        }
        expect(w.opens).toEqual([]);
        c.dispose();
    });
    it('says websites are off when the server has them off', async () => {
        const { c } = setup({ noHost: true, listOnly: true, on: 'off' });
        expect(await c.handle('web.sites', {})).toMatchObject({ available: false });
        c.dispose();
    });
    it('without a web view and outside the settings page, nothing is available (as before)', async () => {
        const { c } = setup({ noHost: true });
        expect(await c.handle('web.sites', {})).toMatchObject({ available: false });
        c.dispose();
    });
});

describe('the web slot in our own window', () => {
    it('answers every web.* method of the contract', () => {
        expect([...WEB_METHODS].sort()).toEqual(Object.keys(Miniapps.BRIDGE_METHODS).filter((m) => m.startsWith('web.')).sort());
    });
    it('loads nothing before the member said yes, asks once, and remembers only the yes', async () => {
        const { c, w, open, told } = setup();
        await open();
        expect(c.snapshot()).toMatchObject({ state: 'asking', host: 'club.org', ask: ['club.org'] }); expect(w.opens).toEqual([]); expect(told()).toMatchObject({ state: 'asking' });
        c.answer(false);
        expect(c.snapshot()).toMatchObject({ state: 'stopped', why: 'declined' }); expect(w.opens).toEqual([]); expect([...w.yes]).toEqual([]);
        c.retry(); expect(c.snapshot().state).toBe('asking');
        c.answer(true); await vi.advanceTimersByTimeAsync(0);
        expect(w.opens).toHaveLength(1); expect(w.opens[0]).toMatchObject({ url: 'https://club.org/a', sites: [{ host: 'club.org', subdomains: false }], sound: false, input: 'scroll' });
        await open({ url: 'https://club.org/b' }); expect(w.opens).toHaveLength(2); expect(w.opens[1].slot).toBe(w.opens[0].slot);
        c.dispose();
    });
    it('what it tells the app fits the contract, in every state', async () => {
        const { c, w, open, state } = setup({ yes: ['club.org'] });
        await open(); state('loading'); state('ready', { can_back: true, at_start: false, host: 'club.org' }); state('stopped', { why: 'refused' }); await c.handle('web.close', {});
        for (const [ev, p] of w.events) expect(Miniapps.validateEvent(ev, p), JSON.stringify(p)).toEqual([]);
        expect(w.events.filter(([e]) => e === 'web.state').map(([, p]) => p.state).filter((x, i, all) => x !== all[i - 1])).toEqual(['loading', 'ready', 'stopped', 'closed']);
        c.dispose();
    });
    it.each([
        ['a site that is not listed', 'https://evil.example.org/', 'not_listed'], ['a listed site that was switched off', 'https://off.org/', 'switched_off'], ['a sign-in page', 'https://club.org/login', 'signin'], ['a payment page', 'https://club.org/checkout', 'payment'],
    ])('%s is never asked for', async (_n, url, why) => {
        const { c, w, open } = setup({ sites: [site('club.org'), site('off.org', { state: 'off', why: 'adult' })], yes: ['club.org', 'off.org', 'evil.example.org'] });
        await open({ url }); expect(c.snapshot()).toMatchObject({ state: 'stopped', why }); expect(w.opens).toEqual([]); c.dispose();
    });
    it('is off when the server says so, or this build cannot show a website', async () => {
        for (const o of [{ on: 'off' as const }, { noHost: true }]) { const { c, open } = setup({ ...o, yes: ['club.org'] }); await open(); expect(c.snapshot().state).toBe('stopped'); expect(await c.handle('web.sites', {})).toMatchObject({ available: false }); c.dispose(); }
    });
    it('closes the page the moment its site is taken off the list', async () => {
        const { c, w, open, state } = setup({ yes: ['club.org'] });
        await open(); state('ready');
        w.sites = [site('harbor.net')]; c.listChanged(); await vi.advanceTimersByTimeAsync(0);
        expect(c.snapshot()).toMatchObject({ state: 'stopped', why: 'not_listed' }); expect(w.closes).toHaveLength(1); expect(w.events.some(([e]) => e === 'web.sites')).toBe(true);
        c.dispose();
    });
    it('a list nobody could read for 30 minutes closes the page', async () => {
        const { c, w, open, state } = setup({ yes: ['club.org'] });
        await open(); state('ready'); w.listFails = true;
        await vi.advanceTimersByTimeAsync(29 * MIN); expect(c.snapshot().state).toBe('ready'); expect(w.reads).toBeGreaterThan(5);
        await vi.advanceTimersByTimeAsync(2 * MIN); expect(c.snapshot()).toMatchObject({ state: 'stopped', why: 'offline' });
        w.listFails = false; await vi.advanceTimersByTimeAsync(3 * MIN); expect(w.opens).toHaveLength(2); // and comes back by itself
        c.dispose();
    });
    it('a site that was switched off and is allowed again comes back: at once when somebody looks again, by itself otherwise', async () => {
        const { c, w, open, state } = setup({ yes: ['club.org'] });
        const set = (s: 'ok' | 'off') => { w.sites = [site('club.org', { state: s })]; };
        await open(); state('ready');
        set('off'); c.listChanged(); await vi.advanceTimersByTimeAsync(10); expect(c.snapshot()).toMatchObject({ state: 'stopped', why: 'switched_off' });
        set('ok'); await vi.advanceTimersByTimeAsync(5_000); c.retry(); await vi.advanceTimersByTimeAsync(10); expect(c.snapshot().state).toBe('stopped'); // asked a moment ago
        await vi.advanceTimersByTimeAsync(11_000); c.retry(); await vi.advanceTimersByTimeAsync(10); expect(w.opens).toHaveLength(2);
        state('ready'); set('off'); c.listChanged(); await vi.advanceTimersByTimeAsync(10); expect(c.snapshot().state).toBe('stopped');
        set('ok'); await vi.advanceTimersByTimeAsync(11 * 60_000); expect(w.opens).toHaveLength(3);
        c.dispose();
    });
    it('"any listed site" never reaches one the member was not asked about', async () => {
        const { c, w, open, state, hear } = setup({ yes: ['club.org'] });
        await open({ links: 'listed' }); state('ready');
        expect(w.opens[0].sites.map((s) => s.host)).toEqual(['club.org']);
        hear({ type: 'blocked', why: 'not_listed' }); expect(c.snapshot().notice).toBe('new_site');
        c.retry(); expect(c.snapshot()).toMatchObject({ state: 'asking', ask: ['harbor.net'] });
        c.answer(true); await vi.advanceTimersByTimeAsync(0); expect(w.opens.at(-1)!.sites.map((s) => s.host)).toEqual(['club.org', 'harbor.net']);
        state('loading'); expect(c.snapshot().notice).toBeNull(); state('ready'); expect(c.snapshot().notice).toBe('open_now');
        await vi.advanceTimersByTimeAsync(60_000); expect(c.snapshot().notice).toBeNull();
        c.dispose();
    });
    it('asked the first time, "any listed site" names them all', async () => {
        const { c, open } = setup(); await open({ links: 'listed' }); expect(c.snapshot().ask).toEqual(['club.org', 'harbor.net']); c.dispose();
    });
    it('refreshes after the minutes asked for, but not under somebody\'s hands', async () => {
        const { c, w, open, state, hear, told } = setup({ yes: ['club.org'] });
        await open({ refresh_min: 2 }); state('ready');
        await vi.advanceTimersByTimeAsync(110_000); hear({ type: 'used' }); expect(told()).toMatchObject({ used: true });
        await vi.advanceTimersByTimeAsync(20_000); expect(w.gos).toEqual([]);
        await vi.advanceTimersByTimeAsync(12_000); expect(told()).toMatchObject({ used: false }); expect(w.gos).toEqual(['reload']);
        c.dispose();
    });
    it('goes back to a clean start after being left alone, and only if it was used', async () => {
        const { c, w, open, state, hear } = setup({ yes: ['club.org'] });
        await open({ idle_min: 3 }); state('ready');
        await vi.advanceTimersByTimeAsync(10 * MIN); expect(w.opens).toHaveLength(1);
        hear({ type: 'used' }); state('ready', { at_start: false });
        await vi.advanceTimersByTimeAsync(2.9 * MIN); expect(w.opens).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(0.2 * MIN); expect(w.opens).toHaveLength(2); expect(w.opens[1].slot).not.toBe(w.opens[0].slot); // a new slot: a wiped profile
        c.dispose();
    });
    it('tries a page that did not load again after 1, 2 and 5 minutes; not one that was refused for a reason', async () => {
        const { c, w, open, state } = setup({ yes: ['club.org'] });
        await open(); state('stopped', { why: 'broken' });
        await vi.advanceTimersByTimeAsync(MIN + 1000); expect(w.opens).toHaveLength(2); state('stopped', { why: 'broken' });
        await vi.advanceTimersByTimeAsync(MIN + 1000); expect(w.opens).toHaveLength(2); await vi.advanceTimersByTimeAsync(MIN); expect(w.opens).toHaveLength(3);
        state('stopped', { why: 'adult' }); await vi.advanceTimersByTimeAsync(30 * MIN); expect(w.opens).toHaveLength(3);
        c.dispose();
    });
    it('tells the app where a presenter went only while presenting', async () => {
        const { c, w, open, state, hear } = setup({ yes: ['club.org'] });
        await open(); state('ready'); hear({ type: 'followed', url: 'https://club.org/b' }); expect(w.events.some(([, p]) => 'url' in p)).toBe(false);
        await c.handle('web.set', { present: true }); hear({ type: 'followed', url: 'https://club.org/b' }); expect(w.events.filter(([, p]) => 'url' in p)).toHaveLength(1); expect(w.events.at(-1)![1]).toMatchObject({ url: 'https://club.org/b' });
        expect(w.sets.every((x) => !('present' in x))).toBe(true); c.dispose();
    });
    it('shares an address only after the member saw it and said yes', async () => {
        const { c, open, state } = setup({ yes: ['club.org'] });
        await open(); expect(await c.handle('web.share', {})).toBeNull(); state('ready');
        const no = c.handle('web.share', {}); await vi.advanceTimersByTimeAsync(0); expect(c.snapshot().share).toBe('https://club.org/a'); c.endShare(false); expect(await no).toBeNull();
        const yes = c.handle('web.share', {}); await vi.advanceTimersByTimeAsync(0); c.endShare(true); expect(await yes).toEqual({ url: 'https://club.org/a' }); expect(c.snapshot().share).toBeNull();
        const gone = c.handle('web.share', {}); await vi.advanceTimersByTimeAsync(0); await c.handle('web.close', {}); expect(await gone).toBeNull();
        c.dispose();
    });
    it('adding a website: the row, or why not, in the contract\'s shape', async () => {
        const { c } = setup();
        const add = (host: string) => c.handle('web.addSite', { host, subdomains: false });
        for (const [h, want] of [['new.org', { host: 'new.org', subdomains: false, state: 'ok' }], ['bad.org', { refused: 'adult' }], ['slow.org', { refused: 'unchecked' }]] as const) { const r = await add(h); expect(r).toEqual(want); expect(Miniapps.validateResult('web.addSite', r)).toEqual([]); }
        await expect(add('no.org')).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        expect(Miniapps.validateResult('web.sites', await c.handle('web.sites', {}))).toEqual([]);
        c.dispose();
    });
    it('one page per window: a second app takes the place of the first', async () => {
        const a = setup({ yes: ['club.org'] }); const b = setup({ yes: ['club.org'] });
        await a.open(); a.state('ready'); await b.open(); expect(a.c.snapshot().state).toBe('closed'); expect(b.c.snapshot().state).toBe('loading'); a.c.dispose(); b.c.dispose();
    });
    it('comes back when it is on screen again after being closed for being hidden', async () => {
        const { c, w, open, state } = setup({ yes: ['club.org'] });
        await open(); state('ready'); c.place(null); state('closed'); expect(c.snapshot().state).toBe('closed');
        expect(c.snapshot().away).toBe(true); // its place stays on screen: nothing else says that it is seen again (Kiosk stayed empty after a minute in App Settings)
        c.place({ x: 0, y: 0, width: 10, height: 10 }); await vi.advanceTimersByTimeAsync(0); expect(w.opens).toHaveLength(2);
        expect(c.snapshot()).toMatchObject({ state: 'loading', away: false }); c.dispose();
    });
    it('comes back after another app took the slot while it was out of sight, and leaves it alone while both are on screen', async () => {
        const rect = { x: 0, y: 0, width: 10, height: 10 };
        const a = setup({ yes: ['club.org'] }); const b = setup({ yes: ['club.org'] });
        await a.open(); a.state('ready'); a.c.place(null); await b.open(); expect(a.c.snapshot()).toMatchObject({ state: 'closed', away: true });
        b.c.place(null); a.c.place(rect); await vi.advanceTimersByTimeAsync(0); expect(a.w.opens).toHaveLength(2); expect(b.c.snapshot()).toMatchObject({ state: 'closed', away: true });
        a.c.place(rect); b.c.place(rect); await vi.advanceTimersByTimeAsync(0); // both on screen now: b took it, and a does not take it back
        expect(a.c.snapshot()).toMatchObject({ state: 'closed', away: false }); a.c.place(rect); await vi.advanceTimersByTimeAsync(0); expect(a.w.opens).toHaveLength(2);
        a.c.dispose(); b.c.dispose();
    });
    it('ignores events of an older page, and closes when the app does', async () => {
        const { c, w, open, state } = setup({ yes: ['club.org'] });
        await open(); state('ready'); await open({ fresh: true }); const now = c.snapshot().state;
        c.dispose(); expect(w.closes).toHaveLength(2); state('stopped', { why: 'adult' }); expect(c.snapshot().state).toBe(now);
    });
});

describe('where the page goes', () => {
    it('fills its area, or is a phone-sized column in the middle', () => {
        expect(pageRect({ left: 10.4, top: 20, width: 900, height: 500 }, false, 10)).toEqual({ x: 10, y: 20, width: 900, height: 500, radius: 10 });
        expect(pageRect({ left: 0, top: 0, width: 1000, height: 1000 }, true, 0)).toEqual({ x: 285, y: 34, width: 430, height: 932, radius: 0 });
        expect(pageRect({ left: 0, top: 0, width: 400, height: 1000 }, true, 0)).toEqual({ x: 0, y: 0, width: 400, height: 1000, radius: 0 });
        expect(pageRect({ left: 0, top: 0, width: 400, height: 1 }, false, 0)).toBeNull();
    });
    it('sees a dialog, a menu in a corner and an edge, and nothing else', () => {
        const mine = {} as Element, other = {} as Element; const own = (e: Element) => e === mine; const r = { x: 100, y: 100, width: 800, height: 500 };
        const at = (b: { x: number; y: number; w: number; h: number } | null) => (x: number, y: number) => (b && x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h ? other : mine);
        expect(covered(r, 90, at(null), own)).toBe(false); expect(covered(r, 90, () => null, own)).toBe(false);
        expect(covered(r, 90, at({ x: 300, y: 200, w: 400, h: 300 }), own)).toBe(true);
        expect(covered(r, 90, at({ x: 860, y: 560, w: 200, h: 200 }), own)).toBe(true); // over the bottom right corner
        expect(covered(r, 28, at({ x: 400, y: 300, w: 40, h: 40 }), own)).toBe(true);
        expect(covered(r, 28, at({ x: 901, y: 100, w: 300, h: 500 }), own)).toBe(false); // beside it
    });
    it('is not covered by the box around it, which is what the round corners show (the page stayed hidden in the real app)', () => {
        const html = {} as Element, area = {} as Element, dialog = {} as Element;
        const box = { contains: (e: Element) => e === box || e === area || e === page } as unknown as Element;
        const page = { closest: () => box, ownerDocument: { documentElement: html } } as unknown as Element;
        const r = { x: 100, y: 100, width: 800, height: 500 };
        const corners = (x: number, y: number) => ((x < 110 || x > 890) && (y < 110 || y > 590) ? area : page);
        expect(covered(r, 90, corners, ours(page))).toBe(false); expect(covered(r, 28, corners, ours(page))).toBe(false);
        expect(covered(r, 90, (x, y) => (x > 500 ? dialog : corners(x, y)), ours(page))).toBe(true);
        expect(ours(page)(html)).toBe(true); expect(ours({ closest: () => null, contains: (e: Element) => e === area, ownerDocument: { documentElement: html } } as unknown as Element)(area)).toBe(true);
    });
});

describe('a new starting page and a card\'s picture (contract §27)', () => {
    const ready = async () => {
        const x = setup({ yes: ['club.org'] });
        await x.open({ input: 'full' }); x.state('ready');
        return x;
    };
    it('hands over only what was shown, and only after a yes', async () => {
        const { c, w } = await ready();
        const no = c.handle('web.pickStart', {}); await vi.advanceTimersByTimeAsync(0);
        expect(c.snapshot().start).toMatchObject({ url: 'https://club.org/a', link: false }); // this host cannot tell how it got there
        c.endStart(null); expect(await no).toBeNull();
        const yes = c.handle('web.pickStart', {}); await vi.advanceTimersByTimeAsync(0);
        w.address = 'https://club.org/changed'; c.endStart('https://club.org/a');
        expect(await yes).toEqual({ url: 'https://club.org/a' });
        expect(c.snapshot().start).toBeNull();
        c.dispose();
    });
    it('asks nothing without a loaded page, and closes the question with the page', async () => {
        const { c, w, open, state } = setup({ yes: ['club.org'] });
        await open(); expect(await c.handle('web.pickStart', {})).toBeNull();
        state('ready'); const p = c.handle('web.pickStart', {}); await vi.advanceTimersByTimeAsync(0);
        await c.handle('web.close', {}); expect(await p).toBeNull();
        w.address = null; c.dispose();
    });
    it('says where a card\'s page is, and takes no picture without a host that can', async () => {
        const { c } = setup({ yes: ['club.org'] });
        const card = await c.cardPage('https://www.harbor.net/x', undefined, false);
        expect(card?.site).toBe('harbor.net'); expect(await card?.picture).toBeNull();
        expect(await c.cardPage('https://elsewhere.org/', undefined, false)).toBeNull();
        c.dispose();
    });
});

describe('the small window over a page', () => {
    const page = { x: 316, y: 145, width: 952, height: 564, radius: 10 };
    const meets = (r: { x: number; y: number; width: number; height: number }, w: { left: number; top: number; right: number; bottom: number }) =>
        r.x < w.right && w.left < r.x + r.width && r.y < w.bottom && w.top < r.y + r.height;

    it('cuts the page beside it, keeping the most of the page', () => {
        const video = { left: 910, top: 431, right: 1268, bottom: 708 };
        const got = cutAround(page, video);
        expect(meets(got, video)).toBe(false);
        expect(got).toEqual({ ...page, width: 910 - 8 - 316 });
    });
    it('leaves the page alone when they do not meet, or when nothing usable would be left', () => {
        expect(cutAround(page, { left: 0, top: 0, right: 300, bottom: 300 })).toBe(page);
        const small = { ...page, width: 400, height: 240 };
        expect(cutAround(small, { left: 360, top: 180, right: 660, bottom: 420 })).toBe(small);
    });
});
