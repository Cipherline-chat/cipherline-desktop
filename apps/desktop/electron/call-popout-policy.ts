/**
 * The rules of the call pop-out window (docs/plans/call-popout-2026-12-26.md), without Electron, so they are tested
 * without it. The Windows host has the same rules in apps/desktop-host/src/call_popout.rs, checked against the same
 * cases (electron/__fixtures__/call-popout-cases.json).
 *
 * The app's window may open exactly ONE other window: an empty page (`about:blank`) of its own, which the call view is
 * drawn into. Everything else a page or a frame in it asks for stays refused.
 *
 * How a request is told apart from one of an app's frame, an embed or injected markup: neither host says reliably which
 * frame asked, so the app's own page first asks the host for a TICKET over the guarded bridge (frames have no bridge) and
 * opens the window under that name. A ticket is random, works once, and only for a few seconds.
 */

export const POPOUT_URL = 'about:blank';
export const POPOUT_FEATURES = 'popup';
export const TICKET_PREFIX = 'cl-call-';
/** From the click to `window.open` is one bridge round trip; this is generous for a machine under load. */
export const TICKET_MS = 5_000;

export interface OpenRequest { url: string; frameName: string; features: string }
export interface Ticket { name: string; at: number }
export type OpenVerdict = 'allow' | 'no_ticket' | 'wrong_name' | 'expired' | 'wrong_url' | 'wrong_features' | 'already_open';

/** Is this the one window the app may open? Anything that is not exactly it is refused. */
export function popoutOpenVerdict(req: OpenRequest, ticket: Ticket | null, now: number, open: boolean): OpenVerdict {
    if (!ticket) return 'no_ticket';
    if (!ticket.name.startsWith(TICKET_PREFIX) || req.frameName !== ticket.name) return 'wrong_name';
    if (now < ticket.at || now - ticket.at > TICKET_MS) return 'expired';
    if (req.url !== POPOUT_URL) return 'wrong_url';
    if (req.features !== POPOUT_FEATURES) return 'wrong_features';
    if (open) return 'already_open';
    return 'allow';
}

/** What that page may ask the system for: full screen on its monitor. Microphone, camera, screen and the rest are asked for by the app's own page. */
export function popoutMay(permission: string, isMainFrame: boolean | undefined): boolean {
    return permission === 'fullscreen' && isMainFrame !== false;
}

// ── Where the window stands ─────────────────────────────────────────────────────────────────────────────────────

/** One monitor. `work` is its usable area in its own scaled pixels; `x`/`y` only matter for telling monitors apart. */
export interface PopoutDisplay { key: string; work: { width: number; height: number }; app: boolean }
/** Where the window stood on one monitor, measured from that monitor's own usable corner. */
export interface PopoutPlace { x: number; y: number; width: number; height: number; maximized: boolean }
export interface PopoutPlaces { last: string | null; on: Record<string, PopoutPlace>; alwaysOnTop: boolean }

export const POPOUT_MIN = { width: 400, height: 260 } as const;
export const POPOUT_DEFAULT = { width: 960, height: 600 } as const;
const PLACES_MAX = 12;

export const NO_PLACES: PopoutPlaces = { last: null, on: {}, alwaysOnTop: false };

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 100_000;

/** Whatever is in the file: only what can be a window survives. */
export function parsePopoutPlaces(raw: unknown): PopoutPlaces {
    const o = raw as Partial<PopoutPlaces> | null;
    if (!o || typeof o !== 'object' || Array.isArray(o)) return NO_PLACES;
    const on: Record<string, PopoutPlace> = {};
    if (o.on && typeof o.on === 'object') {
        for (const [key, v] of Object.entries(o.on).slice(0, PLACES_MAX)) {
            const p = v as Partial<PopoutPlace> | null;
            if (!key || key.length > 200 || !p || !num(p.x) || !num(p.y) || !num(p.width) || !num(p.height)) continue;
            if (p.width < 1 || p.height < 1) continue;
            on[key] = { x: Math.round(p.x), y: Math.round(p.y), width: Math.round(p.width), height: Math.round(p.height), maximized: p.maximized === true };
        }
    }
    return { last: typeof o.last === 'string' && o.last in on ? o.last : null, on, alwaysOnTop: o.alwaysOnTop === true };
}

/** `on` keeps the newest monitors only, the one just used last. */
export function rememberPopoutPlace(places: PopoutPlaces, key: string, place: PopoutPlace): PopoutPlaces {
    const on = { ...places.on };
    delete on[key];
    on[key] = place;
    for (const old of Object.keys(on).slice(0, Math.max(0, Object.keys(on).length - PLACES_MAX))) delete on[old];
    return { ...places, last: key, on };
}

/** Never larger than the monitor, never with its title bar out of reach. */
export function fitOnDisplay(p: PopoutPlace, work: { width: number; height: number }): PopoutPlace {
    const width = Math.min(work.width, Math.max(POPOUT_MIN.width, p.width));
    const height = Math.min(work.height, Math.max(POPOUT_MIN.height, p.height));
    return {
        width, height, maximized: p.maximized,
        x: Math.round(Math.min(Math.max(p.x, 0), work.width - width)),
        y: Math.round(Math.min(Math.max(p.y, 0), work.height - height)),
    };
}

/**
 * The monitor and rectangle for the next opening: where it stood last if that monitor is there, else the place it had on
 * another connected monitor, else the default size in the middle of the monitor the app is on.
 */
export function choosePopoutPlace(places: PopoutPlaces, displays: readonly PopoutDisplay[]): { key: string; place: PopoutPlace } | null {
    if (!displays.length) return null;
    const known = places.last && displays.find(d => d.key === places.last);
    const other = known ? null : [...displays].filter(d => d.key in places.on).sort((a, b) => Object.keys(places.on).indexOf(b.key) - Object.keys(places.on).indexOf(a.key))[0];
    const d = known || other;
    if (d) return { key: d.key, place: fitOnDisplay(places.on[d.key], d.work) };
    const home = displays.find(x => x.app) ?? displays[0];
    const width = Math.min(POPOUT_DEFAULT.width, Math.round(home.work.width * 0.8));
    const height = Math.min(POPOUT_DEFAULT.height, Math.round(home.work.height * 0.8));
    return {
        key: home.key,
        place: fitOnDisplay({ width, height, maximized: false, x: (home.work.width - width) / 2, y: (home.work.height - height) / 2 }, home.work),
    };
}

/** Monitors by name and size; two of the same are numbered from the left, so each keeps its own place. */
export function displayKeys(displays: readonly { label: string; x: number; y: number; width: number; height: number }[]): string[] {
    const base = displays.map(d => `${d.label.slice(0, 80) || 'display'}|${d.width}x${d.height}`);
    return displays.map((d, i) => {
        const twins = displays.map((o, j) => ({ o, j })).filter(({ j }) => base[j] === base[i]).sort((a, b) => a.o.x - b.o.x || a.o.y - b.o.y);
        const n = twins.findIndex(({ j }) => j === i);
        return n > 0 ? `${base[i]}#${n + 1}` : base[i];
    });
}
