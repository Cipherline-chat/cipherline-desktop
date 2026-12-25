/**
 * `miniapps:web-*` IPC (contract §9.7). Registered after `installIpcSenderGuard()`, so only Cipherline's own page can call it.
 * One slot per window. Every argument is checked here again; the site list comes from our server by way of the renderer.
 */
import type { BaseWindow, WebContents } from 'electron';
import { MiniappHostError } from '../errors';
import { isWithin, webHostError, WebLimits, webUrl, type WebSiteRule } from './policy';
import { WebSlot, type WebOpen, type WebRect, type WebSlotDeps } from './slot';
import { takeSnapshot, type SnapshotAsk } from './snapshot';

type Obj = Record<string, unknown>;
const bad = (w: string): never => { throw new MiniappHostError('MINIAPP_BAD_INPUT', w); };
const rec = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : bad('expected an object'));
const one = <T extends string>(v: unknown, of: readonly T[], w: string): T => (of.includes(v as T) ? v as T : bad(w));
const flag = (v: unknown, w: string): boolean => (typeof v === 'boolean' ? v : bad(w));
const num = (v: unknown, lo: number, hi: number, w: string): number => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : bad(w));
const id = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v) ? v : bad('slot'));
const INPUTS = ['full', 'scroll', 'view'] as const;

export function sitesArg(v: unknown): WebSiteRule[] {
    if (!Array.isArray(v) || v.length > WebLimits.SITES) return bad('sites');
    return v.map((x) => { const o = rec(x); if (webHostError(o.host)) bad('sites'); return { host: o.host as string, subdomains: flag(o.subdomains, 'sites') }; });
}
export function openArg(v: unknown): WebOpen {
    const a = rec(v);
    if (typeof a.url !== 'string' || !webUrl(a.url)) bad('url');
    if (a.within !== undefined && !isWithin(a.within)) bad('within');
    return {
        slot: id(a.slot), url: a.url as string, sites: sitesArg(a.sites), links: one(a.links, ['page', 'site', 'listed'] as const, 'links'), ...(a.within !== undefined ? { within: a.within as string } : {}), input: one(a.input, INPUTS, 'input'),
        sound: flag(a.sound, 'sound'), zoom: num(a.zoom, WebLimits.ZOOM_MIN, WebLimits.ZOOM_MAX, 'zoom'), layout: one(a.layout, ['desktop', 'mobile'] as const, 'layout'), dark: flag(a.dark, 'dark'),
        ...(a.start !== undefined ? { start: num(a.start, 0, 100, 'start') } : {}),
    };
}
export function rectArg(v: unknown): WebRect | null {
    if (v === null) return null;
    const r = rec(v);
    return { x: num(r.x, -20_000, 20_000, 'rect'), y: num(r.y, -20_000, 20_000, 'rect'), width: num(r.width, 0, 20_000, 'rect'), height: num(r.height, 0, 20_000, 'rect'), ...(r.radius !== undefined ? { radius: num(r.radius, 0, 64, 'rect') } : {}) };
}

export function snapshotArg(v: unknown): SnapshotAsk {
    const a = rec(v);
    if (typeof a.url !== 'string' || !webUrl(a.url)) bad('url');
    if (a.within !== undefined && !isWithin(a.within)) bad('within');
    return { url: a.url as string, sites: sitesArg(a.sites), ...(a.within !== undefined ? { within: a.within as string } : {}), dark: flag(a.dark, 'dark') };
}

export interface WebIpcDeps extends WebSlotDeps {
    contents: (id: number) => WebContents | undefined;
    windowOf: (wc: WebContents) => BaseWindow | null;
}
export interface IpcLike { handle(channel: string, listener: (event: { sender: { id: number } }, ...args: unknown[]) => unknown): void }

export class WebSlots {
    private slots = new Map<number, WebSlot>();
    private watched = new Set<number>();
    private picturing = new Set<number>();
    constructor(private readonly d: WebIpcDeps) {}

    private find(owner: number, slot: unknown): WebSlot | null { const s = this.slots.get(owner); return s && s.id === id(slot) ? s : null; }

    async open(owner: number, arg: unknown): Promise<boolean> {
        const o = openArg(arg);
        const fresh = rec(arg).fresh === true;
        const wc = this.d.contents(owner);
        const win = wc && this.d.windowOf(wc);
        if (!wc || !win) return bad('window');
        const have = this.slots.get(owner);
        if (have && have.id === o.slot && have.contents && !fresh) { await have.navigate(o); return true; }
        this.slots.delete(owner); // first, so the old one's `closed` is not heard as the new one's
        have?.close();
        if (!this.watched.has(owner)) {
            this.watched.add(owner);
            const drop = () => { this.slots.get(owner)?.close(); this.slots.delete(owner); };
            wc.on('did-start-navigation', (e) => { if (e.isMainFrame && !e.isSameDocument) drop(); });
            wc.on('render-process-gone', drop);
            // Esc leaves full screen also while the app's own frame has the keyboard: our page never hears that key, the window does.
            wc.on('before-input-event', (_e, k) => { const s = this.slots.get(owner); if (s && k.type === 'keyDown' && k.key === 'Escape') { try { wc.send('miniapps:web-event', { slot: s.id, type: 'escape' }); } catch { /* window gone */ } } });
            wc.once('destroyed', () => { drop(); this.watched.delete(owner); });
        }
        const slot: WebSlot = new WebSlot(wc, win, o, this.d, (e) => { if (this.slots.get(owner) === slot) { try { wc.send('miniapps:web-event', e); } catch { /* window gone */ } } });
        this.slots.set(owner, slot);
        await slot.open();
        return true;
    }
    async set(owner: number, arg: unknown): Promise<boolean> {
        const a = rec(arg);
        await this.find(owner, a.slot)?.set({
            ...(a.input !== undefined ? { input: one(a.input, INPUTS, 'input') } : {}), ...(a.sound !== undefined ? { sound: flag(a.sound, 'sound') } : {}),
            ...(a.zoom !== undefined ? { zoom: num(a.zoom, WebLimits.ZOOM_MIN, WebLimits.ZOOM_MAX, 'zoom') } : {}), ...(a.dark !== undefined ? { dark: flag(a.dark, 'dark') } : {}), ...(a.sites !== undefined ? { sites: sitesArg(a.sites) } : {}),
        });
        return true;
    }
    place(owner: number, arg: unknown): boolean { const a = rec(arg); this.find(owner, a.slot)?.place(rectArg(a.rect)); return true; }
    go(owner: number, arg: unknown): boolean { const a = rec(arg); this.find(owner, a.slot)?.go(one(a.to, ['back', 'forward', 'reload', 'start'] as const, 'to')); return true; }
    close(owner: number, arg: unknown): boolean { const s = this.find(owner, rec(arg).slot); if (s) { s.close(); this.slots.delete(owner); } return true; }
    async still(owner: number, arg: unknown): Promise<Uint8Array | null> { return (await this.find(owner, rec(arg).slot)?.still()) ?? null; }
    address(owner: number, arg: unknown): string | null { return this.find(owner, rec(arg).slot)?.address() ?? null; }
    picked(owner: number, arg: unknown) { return this.find(owner, rec(arg).slot)?.picked() ?? null; }
    /** A picture of a listed page for a card, from a view of its own: never the one somebody is using. One at a time per window. */
    async snapshot(owner: number, arg: unknown) {
        const o = snapshotArg(arg);
        const wc = this.d.contents(owner);
        const win = wc && this.d.windowOf(wc);
        if (!wc || !win || this.picturing.has(owner)) return null;
        this.picturing.add(owner);
        try { return await takeSnapshot(wc, win, o, this.d); } finally { this.picturing.delete(owner); }
    }
    focus(owner: number, arg: unknown): boolean { this.find(owner, rec(arg).slot)?.focus(); return true; }
    current(owner: number): WebSlot | undefined { return this.slots.get(owner); }
}

export function registerWebSlotIpc(ipc: IpcLike, d: WebIpcDeps): WebSlots {
    const s = new WebSlots(d);
    const on = (name: string, fn: (owner: number, arg: unknown) => unknown) => ipc.handle(`miniapps:web-${name}`, async (e, arg) => {
        try { return { ok: true, value: await fn(e.sender.id, arg) }; }
        catch (err) { return err instanceof MiniappHostError ? { ok: false, code: err.code, message: err.message } : { ok: false, code: 'MINIAPP_BAD_INPUT', message: 'request failed' }; }
    });
    on('open', (o, a) => s.open(o, a)); on('set', (o, a) => s.set(o, a)); on('place', (o, a) => s.place(o, a)); on('go', (o, a) => s.go(o, a));
    on('close', (o, a) => s.close(o, a)); on('still', (o, a) => s.still(o, a)); on('address', (o, a) => s.address(o, a));
    on('picked', (o, a) => s.picked(o, a)); on('snapshot', (o, a) => s.snapshot(o, a)); on('focus', (o, a) => s.focus(o, a));
    return s;
}
