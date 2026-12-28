/**
 * The renderer half of the web slot (contract §9.7) for one open app: which page is asked for, the member's yes, the site
 * list and how old it is, the refresh and idle clocks, presenting and sharing. It never sees the page. Drawing is in
 * WebSlot.tsx; the view, its network and its navigation rules are the platform host's (electron/miniapps/web, Next
 * web_slot.rs), which checks every address again.
 */
import { MiniappError } from '../contract';
import type { MiniappsApiError } from '../api';
import { accountKind, showsOthers, siteFor, webUrl, WebLimits, type WebHost, type WebHostEvent, type WebHostOpen, type WebInput, type WebLinks, type WebRect, type WebSite, type WebSiteRule, type WebWhy } from './policy';
import type { Picked } from './startAddress';

export interface WebListAnswer { sites: WebSite[]; may_edit: boolean; on: 'off' | 'desktop' | 'all' }
export type WebReportReason = 'adult' | 'harmful' | 'scam' | 'other';
export interface WebControllerDeps {
    host: WebHost | null;
    list(): Promise<WebListAnswer>;
    add(site: WebSiteRule): Promise<WebSite>;
    remove(host: string): Promise<unknown>;
    report(host: string, reason: WebReportReason): Promise<unknown>;
    hasConsent(host: string): boolean;
    giveConsent(host: string): void;
    emit(ev: 'web.state' | 'web.sites', payload: Record<string, unknown>): void;
    /** Esc inside the page, while the app fills the window. */
    onEscape(): void;
    newId(): string;
    now?: () => number;
    /**
     * The app's own page in App Settings (contract §5.5): it may read and change the site list, but it never shows a
     * website. Every other `web.*` method is refused, and `available` says whether websites are on for this server.
     */
    listOnly?: boolean;
}

interface Asked {
    url: string; within?: string; links: WebLinks; input: WebInput; sound: boolean; zoom: number; layout: 'auto' | 'desktop' | 'mobile'; dark: boolean;
    start?: number; refresh_min?: number; idle_min?: number; present: boolean;
}
/** A picture of a listed page for a card (contract §27). `site` is the listed website; `picture` is null when none could be made. */
export interface CardPage { site: string; picture: Promise<{ bytes: Uint8Array; width: number; height: number } | null> }
/** The address a manager is asked about before the app may have it, with what they see of the page. */
export type StartAsk = Picked & { still: Uint8Array | null };
export type WebState = 'closed' | 'asking' | 'loading' | 'ready' | 'stopped';
export interface WebSnapshot {
    state: WebState; why: WebWhy | null;
    /** The listed site this page belongs to. */
    host: string | null;
    /** Sites the question on screen is about (state `asking`). */
    ask: string[];
    canBack: boolean; canForward: boolean; atStart: boolean;
    show: 'page' | 'app'; bar: 'top' | 'bottom'; px: number;
    mobile: boolean; present: boolean; input: WebInput; dark: boolean;
    notice: 'not_listed' | 'signin' | 'payment' | 'download' | 'new_site' | 'open_now' | null;
    /** Someone typed or clicked toward a sign-in here: the strip says the password line louder. */
    warned: boolean;
    /** The address the member is asked to show to everyone, or null. */
    share: string | null;
    /** `web.pickStart`: the question about a new starting page, or null. */
    start: StartAsk | null;
    /** Closed because nobody could see it (hidden for a minute, or another app's page took the window's one slot): its place stays, and it loads again there. */
    away: boolean;
    version: number;
}

class Refused extends Error { readonly why: string; constructor(why: string) { super(why); this.why = why; } }

const NOTICE_MS = 6000;
/** A little more than the host's own limit (8 s): a card never waits longer for its picture. */
const SNAPSHOT_WAIT_MS = 9000;
let current: WebController | null = null; // one slot per window, like the platform host's
function takeOver(c: WebController): void { if (current && current !== c) current.replaced(); current = c; }

export class WebController {
    private s: WebSnapshot = { state: 'closed', why: null, host: null, ask: [], canBack: false, canForward: false, atStart: true, show: 'app', bar: 'top', px: 0, mobile: false, present: false, input: 'scroll', dark: false, notice: null, warned: false, share: null, start: null, away: false, version: 0 };
    private listeners = new Set<() => void>();
    private asked: Asked | null = null;
    private slot: string | null = null;
    private sites: WebSite[] = [];
    private mayEdit = false;
    private on: WebListAnswer['on'] = 'off';
    private goodAt = -Infinity;
    /** The last failed read got no answer at all (the network), not a refusal. */
    private listOffline = false;
    private reading: Promise<boolean> | null = null;
    private usedAt = -Infinity;
    private usedSinceStart = false;
    private openedAt = 0;
    private loadedAt = 0;
    private width = 1280;
    private rect: WebRect | null = null;
    private noticeTimer: ReturnType<typeof setTimeout> | null = null;
    private tick: ReturnType<typeof setInterval> | null = null;
    private unsub: (() => void) | null = null;
    private shareDone: ((v: { url: string } | null) => void) | null = null;
    private startDone: ((v: { url: string } | null) => void) | null = null;
    /** The last `web.state`, starting at what an app assumes before it heard one. */
    private sent = JSON.stringify({ state: 'closed', can_back: false, can_forward: false, at_start: true, used: false });
    private turn = 0;
    private dead = false;
    private readonly now: () => number;

    private readonly d: WebControllerDeps;
    constructor(d: WebControllerDeps) {
        this.d = d;
        this.now = d.now ?? (() => Date.now());
        this.unsub = d.host?.onEvent((e) => this.hear(e)) ?? null;
        this.tick = setInterval(() => this.clock(), 1000);
    }

    // ── React ──
    subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
    snapshot = (): WebSnapshot => this.s;
    private put(p: Partial<WebSnapshot>): void {
        this.s = { ...this.s, ...(p.state ? { away: false } : {}), ...p, version: this.s.version + 1 };
        for (const l of this.listeners) l();
        this.tell();
    }
    /** `web.state`, only when something in it changed. */
    private tell(url?: string): void {
        const s = this.s;
        const p: Record<string, unknown> = {
            state: s.state, ...(s.state === 'stopped' && s.why ? { why: s.why } : {}), can_back: s.canBack, can_forward: s.canForward, at_start: s.atStart, used: this.inUse(),
            ...(s.host ? { host: s.host } : {}), ...(url ? { url } : {}),
        };
        const k = JSON.stringify(p);
        if (k === this.sent || this.dead) return;
        this.sent = url ? '' : k;
        this.d.emit('web.state', p);
    }
    private inUse(): boolean { return this.now() - this.usedAt < WebLimits.USED_MS; }

    // ── the site list ──
    private rules(): WebSiteRule[] { return this.sites.filter((x) => x.state === 'ok').map(({ host, subdomains }) => ({ host, subdomains })); }

    /** Reads the list again. False when it could not be read (then the old one counts until it is 30 minutes old). */
    refreshList(): Promise<boolean> {
        this.reading ??= this.d.list().then((r) => {
            const before = JSON.stringify(this.sites);
            this.sites = r.sites; this.mayEdit = r.may_edit; this.on = r.on; this.goodAt = this.now();
            if (JSON.stringify(this.sites) !== before) { this.d.emit('web.sites', {}); this.applyList(); }
            else if (r.on === 'off') this.applyList();
            return true;
        }, (e: unknown) => { this.listOffline = (e as { status?: unknown })?.status === null; return false; }).finally(() => { this.reading = null; });
        return this.reading;
    }
    /** A push says the list changed. */
    listChanged(): void { this.goodAt = Math.min(this.goodAt, this.now() - WebLimits.LIST_READ_MS); void this.refreshList(); }

    private applyList(): void {
        if (!this.asked || this.s.state === 'closed') return;
        const rule = this.rule(this.asked.url);
        if (this.on === 'off' || !rule) { if (this.s.state !== 'stopped') this.stop(this.on !== 'off' && !this.known(this.asked.url) ? 'not_listed' : 'switched_off'); return; }
        if (this.s.state === 'stopped' && (this.s.why === 'switched_off' || this.s.why === 'not_listed')) { void this.start(); return; } // allowed again
        if (this.slot) void this.d.host?.set({ slot: this.slot, sites: this.allowed(this.asked) }).catch(() => undefined);
    }
    private rule(url: string): WebSiteRule | null { const u = webUrl(url); return u ? siteFor(u.hostname, this.rules()) : null; }
    private known(url: string): boolean { const u = webUrl(url); return !!u && !!siteFor(u.hostname, this.sites); }
    /** Sites a page may lead to. With `listed` only those this member said yes to: nothing else may load, not even by a click. */
    private allowed(a: Asked): WebSiteRule[] {
        const own = this.rule(a.url);
        if (a.links !== 'listed') return own ? [own] : [];
        return this.rules().filter((r) => r.host === own?.host || this.d.hasConsent(r.host));
    }
    private missing(a: Asked): string[] {
        const own = this.rule(a.url);
        return (a.links === 'listed' ? this.rules() : own ? [own] : []).map((r) => r.host).filter((h) => !this.d.hasConsent(h));
    }

    // ── bridge ──
    async handle(method: string, p: Record<string, unknown>): Promise<unknown> {
        if (this.d.listOnly && !LIST_METHODS.has(method)) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'websites are not shown on the settings page', 'not_here');
        switch (method) {
            case 'web.sites': {
                if (this.now() - this.goodAt > 5_000 && !(await this.refreshList()) && this.goodAt === -Infinity) throw new MiniappError(this.listOffline ? 'MINIAPP_OFFLINE' : 'MINIAPP_INTERNAL', 'the site list could not be read');
                return { sites: this.sites, may_edit: this.mayEdit, available: (this.d.listOnly || !!this.d.host) && this.on !== 'off' };
            }
            case 'web.addSite': {
                try {
                    const { host, subdomains, state, why } = await this.call(() => this.d.add({ host: p.host as string, subdomains: p.subdomains as boolean }));
                    await this.refreshList();
                    return { host, subdomains, state, ...(why ? { why } : {}) };
                } catch (e) { if (e instanceof Refused) return { refused: e.why }; throw e; }
            }
            case 'web.removeSite': await this.call(() => this.d.remove(p.host as string)); await this.refreshList(); return {};
            case 'web.open': await this.open(p); return {};
            case 'web.set': this.set(p); return {};
            case 'web.go': this.go(p.to as 'back'); return {};
            case 'web.close': this.close(); return {};
            case 'web.area': this.put({ show: p.show as 'page', bar: p.bar as 'top', px: p.px as number }); return {};
            case 'web.share': return this.share();
            case 'web.pickStart': return this.pickStart();
            default: throw new MiniappError('MINIAPP_UNSUPPORTED', method);
        }
    }
    private async call<T>(f: () => Promise<T>): Promise<T> {
        try { return await f(); } catch (e) {
            const x = e as Partial<MiniappsApiError>;
            if (x.code === 'MINIAPP_WEB_REFUSED') throw new Refused(x.why ?? 'anything');
            if (x.code === 'MINIAPP_WEB_FULL') throw new Refused('full');
            if (x.code === 'MINIAPP_WEB_HOST') throw new Refused('host');
            if (x.code === 'MINIAPP_WEB_UNCHECKED') throw new Refused('unchecked');
            if (x.status === 403) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'not allowed', 'no_action');
            if (x.status === 429) throw new MiniappError('MINIAPP_RATE_LIMITED', 'too many');
            if (x.status === 404) throw new MiniappError('MINIAPP_NOT_FOUND', x.code ?? 'not found');
            throw new MiniappError(x.status == null ? 'MINIAPP_OFFLINE' : 'MINIAPP_INTERNAL', x.code ?? 'failed');
        }
    }

    private async open(p: Record<string, unknown>): Promise<void> {
        const a: Asked = {
            url: p.url as string, links: p.links as WebLinks, input: p.input as WebInput, sound: p.sound === true, zoom: (p.zoom as number) ?? 1, layout: (p.layout as 'auto') ?? 'auto', dark: p.dark === true, present: p.present === true,
            ...(p.within !== undefined ? { within: p.within as string } : {}), ...(p.start !== undefined ? { start: p.start as number } : {}),
            ...(p.refresh_min !== undefined ? { refresh_min: p.refresh_min as number } : {}), ...(p.idle_min !== undefined ? { idle_min: p.idle_min as number } : {}),
        };
        this.endShare(null);
        this.asked = a;
        this.usedSinceStart = false; this.lapsed = false; this.tries = 0;
        this.put({ input: a.input, dark: a.dark, present: a.present, notice: null });
        if (p.fresh === true) this.dropSlot();
        await this.start();
    }

    /** List, then the member's yes, then the page. */
    private async start(): Promise<void> {
        const a = this.asked; const turn = ++this.turn;
        if (!a) return;
        if (!this.d.host) { this.stop('switched_off'); return; }
        // Somebody opening a page again after "switched off" is not answered from a list that may be minutes old.
        const off = this.s.state === 'stopped' && (this.s.why === 'switched_off' || this.s.why === 'not_listed');
        if (this.now() - this.goodAt > (off ? 15_000 : WebLimits.LIST_READ_MS)) {
            if (!this.slot) this.put({ state: 'loading', why: null, host: null });
            await this.refreshList();
            if (turn !== this.turn || this.dead) return;
            if (this.now() - this.goodAt > WebLimits.LIST_GOOD_MS) { this.stop('offline'); return; }
        }
        const u = webUrl(a.url);
        const rule = this.rule(a.url);
        if (this.on === 'off') { this.stop('switched_off'); return; }
        if (!u || !rule) { this.stop(this.known(a.url) ? 'switched_off' : 'not_listed'); return; }
        const kind = accountKind(u);
        if (kind || showsOthers(u)) { this.stop(kind ?? 'not_listed'); return; }
        if (!this.d.hasConsent(rule.host)) { this.dropSlot(); this.put({ state: 'asking', why: null, host: rule.host, ask: this.missing(a), canBack: false, canForward: false, atStart: true }); return; }
        await this.load(a, rule.host, turn);
    }

    private async load(a: Asked, host: string, turn: number): Promise<void> {
        takeOver(this);
        const again = this.slot !== null;
        this.slot ??= this.d.newId();
        const mobile = a.layout === 'mobile' || (a.layout === 'auto' && this.width < 560);
        this.openedAt = this.loadedAt = this.now();
        this.put({ state: 'loading', why: null, host, ask: [], mobile, ...(again ? {} : { canBack: false, canForward: false, atStart: true }) });
        const o: WebHostOpen = {
            slot: this.slot, url: a.url, sites: this.allowed(a), links: a.links, ...(a.within !== undefined ? { within: a.within } : {}), input: a.input, sound: a.sound, zoom: a.zoom,
            layout: mobile ? 'mobile' : 'desktop', dark: a.dark, ...(a.start !== undefined ? { start: a.start } : {}),
        };
        try { await this.d.host?.open(o); } catch { if (turn === this.turn) this.stop('broken'); return; }
        if (turn === this.turn && this.slot) void this.d.host?.place({ slot: this.slot, rect: this.rect }).catch(() => undefined);
    }

    private set(p: Record<string, unknown>): void {
        if (!this.asked) return;
        const c = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as Partial<Asked>;
        this.asked = { ...this.asked, ...c };
        const { present, ...view } = c;
        if (c.input !== undefined || c.dark !== undefined || present !== undefined) this.put({ input: this.asked.input, dark: this.asked.dark, present: this.asked.present });
        if (this.slot && Object.keys(view).length) void this.d.host?.set({ slot: this.slot, ...view } as { slot: string }).catch(() => undefined);
    }

    go(to: 'back' | 'forward' | 'reload' | 'start'): void {
        if (!this.asked) return;
        if (this.s.state === 'stopped' || !this.slot) { if (to === 'reload' || to === 'start') void this.start(); return; }
        this.loadedAt = this.now();
        void this.d.host?.go({ slot: this.slot, to }).catch(() => undefined);
    }

    // ── the member ──
    answer(yes: boolean): void {
        if (this.s.state !== 'asking') return;
        if (!yes) { this.newlyOpen = false; this.stop('declined'); return; }
        for (const h of this.s.ask) this.d.giveConsent(h);
        void this.start();
    }
    /** "Open again" on a stopped page, "Show it after all" after a no, or the listed sites that were added since. */
    retry(): void {
        if (!this.asked) return;
        const ask = this.missing(this.asked);
        if (ask.length && (this.s.why === 'declined' || this.s.notice === 'new_site')) { this.newlyOpen = this.s.notice === 'new_site'; this.dropSlot(); this.put({ state: 'asking', why: null, ask, notice: null }); return; }
        void this.start();
    }
    report(host: string, reason: WebReportReason): Promise<boolean> { return host ? this.d.report(host, reason).then(() => true, () => false) : Promise.resolve(false); }
    private async share(): Promise<{ url: string } | null> {
        if (!this.slot || this.s.state !== 'ready') return null;
        const url = await this.d.host?.address({ slot: this.slot }).catch(() => null);
        if (!url) return null;
        this.endShare(null);
        return new Promise((ok) => { this.shareDone = ok; this.put({ share: url }); });
    }
    /** The address of the open page for whoever may set the site list (the server says who). The app gets it after a yes. */
    private async pickStart(): Promise<{ url: string } | null> {
        await this.refreshList();
        if (!this.mayEdit) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'not allowed', 'no_action');
        const slot = this.slot;
        if (!slot || this.s.state !== 'ready' || !this.d.host) return null;
        const host = this.d.host;
        const still = await host.still({ slot }).catch(() => null);
        // Read last, so what is asked about is what is on screen; what is answered is exactly what was shown.
        const picked = host.picked ? await host.picked({ slot }).catch(() => null)
            : await host.address({ slot }).then((url) => (url ? { url, link: false, typed: false } : null), () => null);
        if (!picked || this.slot !== slot) return null;
        this.endShare(null);
        return new Promise((ok) => { this.startDone = ok; this.put({ start: { ...picked, still } }); });
    }
    /** `url`: the address to hand over (the one shown, with or without what follows `?`), or null for Cancel. */
    endStart(url: string | null): void {
        const f = this.startDone;
        this.startDone = null;
        if (this.s.start !== null) this.put({ start: null });
        f?.(url ? { url } : null);
    }
    /**
     * The picture for a card about `url` (contract §27): only a listed address, only for a member who already said yes to
     * that site, and from a view of its own. null when the address is not on the list.
     */
    async cardPage(url: string, within: string | undefined, dark: boolean): Promise<CardPage | null> {
        if (this.now() - this.goodAt > WebLimits.LIST_READ_MS) await this.refreshList();
        const u = webUrl(url);
        const rule = this.rule(url);
        if (!u || !rule || this.on === 'off' || accountKind(u) || showsOthers(u)) return null;
        const host = this.d.host;
        const picture = host?.snapshot && this.now() - this.goodAt <= WebLimits.LIST_GOOD_MS && this.d.hasConsent(rule.host)
            ? Promise.race([
                host.snapshot({ url: u.href, sites: [rule], ...(within !== undefined ? { within } : {}), dark }).catch(() => null),
                new Promise<null>((ok) => setTimeout(() => ok(null), SNAPSHOT_WAIT_MS)),
            ]) : Promise.resolve(null);
        return { site: u.hostname.replace(/^www\./, ''), picture };
    }
    endShare(yes: boolean | null): void {
        if (yes === null) this.endStart(null);
        const f = this.shareDone; const url = this.s.share;
        this.shareDone = null;
        if (url !== null) this.put({ share: null });
        f?.(yes && url ? { url } : null);
    }

    // ── the view ──
    place(rect: WebRect | null, width?: number): void {
        if (width) this.width = width;
        this.rect = rect;
        if (this.slot) void this.d.host?.place({ slot: this.slot, rect }).catch(() => undefined);
        else if (rect && this.lapsed && this.asked) { this.lapsed = false; void this.start(); } // hidden for a minute, on screen again
    }
    focusPage(): void { if (this.slot && this.s.state === 'ready' && this.s.input !== 'view') void this.d.host?.focus?.({ slot: this.slot }).catch(() => undefined); }
    still(): Promise<Uint8Array | null> { return this.slot ? this.d.host?.still({ slot: this.slot }).catch(() => null) ?? Promise.resolve(null) : Promise.resolve(null); }

    private hear(e: WebHostEvent): void {
        if (!this.slot || e?.slot !== this.slot || this.dead) return;
        if (e.type === 'used') { this.usedAt = this.now(); this.usedSinceStart = true; this.tell(); return; }
        if (e.type === 'escape') { this.d.onEscape(); return; }
        if (e.type === 'followed') { if (this.asked?.present) this.tell(e.url); return; }
        if (e.type === 'blocked') {
            const fresh = e.why === 'not_listed' && this.asked?.links === 'listed' && this.missing(this.asked).length > 0;
            this.notice(fresh ? 'new_site' : e.why);
            return;
        }
        if (e.type !== 'state') return;
        if (e.state === 'stopped') { this.stop(e.why ?? 'broken', true); return; }
        if (e.state === 'closed') { this.slot = null; this.lapsed = true; if (this.s.state !== 'stopped') this.put({ state: 'closed', away: true, canBack: false, canForward: false, atStart: true }); return; }
        if (e.state === 'ready') this.tries = 0;
        if (e.state === 'ready' && this.newlyOpen) { this.newlyOpen = false; this.notice('open_now'); } // back at the start: say that the link works now
        this.put({ state: e.state, why: null, host: e.host ?? this.s.host, canBack: e.can_back, canForward: e.can_forward, atStart: e.at_start });
    }
    private notice(n: NonNullable<WebSnapshot['notice']>): void {
        if (this.noticeTimer) clearTimeout(this.noticeTimer);
        this.put({ notice: n, ...(n === 'signin' || n === 'payment' ? { warned: true } : {}) });
        this.noticeTimer = setTimeout(() => this.put({ notice: null }), n === 'new_site' || n === 'open_now' ? NOTICE_MS * 3 : NOTICE_MS);
    }

    private stop(why: WebWhy, fromHost = false): void {
        this.turn++;
        this.retryAt = why === 'broken' || why === 'offline' || why === 'refused' ? this.now() + [1, 2, 5][Math.min(this.tries++, 2)] * 60_000 : Infinity;
        if (this.slot && !fromHost) void this.d.host?.close({ slot: this.slot }).catch(() => undefined);
        this.slot = null;
        this.endShare(null);
        const u = this.asked && webUrl(this.asked.url);
        this.put({ state: 'stopped', why, host: (u && siteFor(u.hostname, this.sites)?.host) || this.s.host, ask: [], canBack: false, canForward: false, atStart: true, notice: null, ...(why === 'signin' || why === 'payment' ? { warned: true } : {}) });
    }
    private dropSlot(): void { if (this.slot) { void this.d.host?.close({ slot: this.slot }).catch(() => undefined); this.slot = null; } }
    /** Another app's page took the window's one slot. Out of sight, it comes back when it is looked at again; two on screen at once would take it from each other for ever. */
    replaced(): void { this.turn++; this.slot = null; this.endShare(null); this.lapsed = this.rect === null && !!this.asked; this.put({ state: 'closed', away: this.lapsed, canBack: false, canForward: false, atStart: true }); }
    close(): void { this.turn++; this.dropSlot(); this.asked = null; this.lapsed = false; this.endShare(null); if (this.s.state !== 'closed') this.put({ state: 'closed', why: null, host: null, ask: [], canBack: false, canForward: false, atStart: true, notice: null, warned: false }); }

    /** Once a second: list age, refresh, idle. Both clocks wait until nobody has touched the page for 30 s. */
    private clock(): void {
        const a = this.asked; const n = this.now();
        if (!a || this.s.state === 'closed') return;
        // A page that did not load is tried again by itself after 1, 2, then every 5 minutes: nobody stands at a screen on a wall.
        // The list is read while a page is stopped too, so one that is allowed again comes back by itself.
        if (n - this.goodAt > WebLimits.LIST_READ_MS && (n - this.lastTry) > 60_000) { this.lastTry = n; void this.refreshList(); }
        if (this.s.state === 'stopped') { if (n >= this.retryAt) { this.retryAt = Infinity; void this.start(); } return; }
        if (this.slot && n - this.goodAt > WebLimits.LIST_GOOD_MS) { this.stop('offline'); return; }
        this.tell(); // `used` runs out by itself
        // Nothing reloads by itself under somebody who shows this page to everyone.
        if (this.s.state !== 'ready' || this.inUse() || this.s.share || this.s.start || a.present) return;
        if (a.idle_min && (this.usedSinceStart || !this.s.atStart) && n - Math.max(this.usedAt, this.openedAt) >= a.idle_min * 60_000) {
            this.usedSinceStart = false; this.dropSlot(); this.put({ warned: false }); void this.start(); return;
        }
        if (a.refresh_min && n - this.loadedAt >= a.refresh_min * 60_000) this.go('reload');
    }
    private lastTry = -Infinity;
    private lapsed = false;
    private tries = 0;
    private retryAt = Infinity;
    private newlyOpen = false;

    dispose(): void {
        if (this.dead) return;
        this.turn++;
        this.dropSlot();
        this.shareDone?.(null);
        this.dead = true;
        if (current === this) current = null;
        this.unsub?.();
        if (this.tick) clearInterval(this.tick);
        if (this.noticeTimer) clearTimeout(this.noticeTimer);
        this.listeners.clear();
    }
}
const LIST_METHODS = new Set(['web.sites', 'web.addSite', 'web.removeSite']);
export const WEB_METHODS = ['web.sites', 'web.addSite', 'web.removeSite', 'web.open', 'web.set', 'web.go', 'web.close', 'web.area', 'web.share', 'web.pickStart'] as const;
