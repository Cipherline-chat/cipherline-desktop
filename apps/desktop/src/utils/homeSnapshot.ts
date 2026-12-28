/**
 * INSTANT HOME (owner 2026-12-18: "Home should load instantly, fully pre-filled, no spinners or pop-in").
 *
 * A returning launch used to show the loading screen while the Dashboard code was parsed and first rendered, then
 * play the ascent: measured on the real production renderer at 4x CPU (harness/home-boot-bench.mjs) the loading
 * screen was up from 2.9 s to 12.2 s. Nothing can make that render free, so this paints what the user saw last time
 * INSTEAD of the loading screen, the moment the store is open, and swaps in the live app underneath once it is ready.
 *
 *  - capture: while Home is on screen and settled, a sanitised copy of the Dashboard's DOM (pictures folded into small
 *    data: images, since last session's blob: URLs die with the process), plus what it depends on (window size, theme
 *    attributes, language, the first name in the greeting). Synchronous, so it can also run as the window hides/quits.
 *  - paint: main.tsx, after the store is open and before React renders. Only when every condition matches (same
 *    account, same window size, same theme and language, no Screen Lock configured, under the size cap, not stale),
 *    and only once the Dashboard's stylesheets have loaded. Today's date and greeting are written in fresh.
 *  - release: when the live Home is ready (HydrationGate), when the app turns out to be signed out, or after a cap.
 *
 * PRIVACY / SECURITY. The copy holds what Home displayed (names, server names, counts) and is kept like every other
 * cache: per account in secureLocalStore (encrypted at rest), excluded from backups (backupRegistry.ts), never sent
 * anywhere. Nothing is captured or painted while a Screen Lock PIN is configured: a locked app must show the lock and
 * nothing of the account. The copy is our own React output, but it is still parsed into an inert document and
 * scrubbed on the way in (no scripts, frames, forms, event-handler attributes, or any URL but data:image and #
 * fragments), and the overlay is `inert` + aria-hidden: it is a picture, never an interactive surface.
 */
import { saysMerryChristmas } from './christmasDay';
import { seedAvatarsFromCopy } from './avatarSeed';
import { secureLocalStore } from './secureLocalStore';
import { getLocale, intlLocale, t } from '../i18n';
import { markHomeBoot } from './homeBootMarks';

export const HOME_SNAPSHOT_VERSION = 1;
const key = (userId: string) => `cipherline_home_snapshot_${userId}`;
/** The stored copy is skipped past this (a huge Home is better served by the loading screen than a 5 MB write). */
export const HOME_SNAPSHOT_MAX_CHARS = 2_500_000;
/** Older than this, last session's Home is too stale to show as if it were current. */
export const HOME_SNAPSHOT_MAX_AGE_MS = 14 * 24 * 3600_000;
/** Pictures folded into the copy; the rest keep their placeholder. */
const MAX_IMAGES = 96;
/** The live app must replace the copy by then, ready or not (then the ordinary loading screen takes over). */
export const HOME_SNAPSHOT_RELEASE_CAP_MS = 25_000;
/** Give up painting if the Dashboard's stylesheets are not in by then (an unstyled copy is worse than the loader). */
const CSS_WAIT_CAP_MS = 4_000;
const OVERLAY_ID = 'cl-home-snapshot';

/** <html> attributes the copy's look depends on (theme engine, contrast, motion, language, night dive). */
const LOOK_ATTRS = ['data-theme', 'data-scheme', 'data-contrast', 'data-reduced-motion', 'data-depth', 'lang', 'dir'] as const;
/** Computed values that catch a custom theme's colours and the interface size (inline style on <html> carries other,
 *  unrelated runtime variables, so it is not compared as a whole). */
const LOOK_VARS = ['--cl-abyss', '--cl-deep', '--cl-text', '--cl-lume', 'font-size'] as const;

export interface HomeSnapshot {
    v: number;
    at: number;
    w: number;
    h: number;
    dpr: number;
    locale: string;
    look: Record<string, string | null>;
    firstName: string;
    html: string;
}

/** Home's greeting for an hour of the day (HomePanel and the painted copy share it). */
export function homeGreeting(hour: number, day: Date = new Date()): string {
    if (saysMerryChristmas(day)) return t('Merry Christmas');
    return hour < 12 ? t('Good morning') : hour < 18 ? t('Good afternoon') : t('Good evening');
}
/** Home's date line ("Friday, December 18"). */
export function homeDateLine(d = new Date()): string {
    return d.toLocaleDateString(intlLocale(), { weekday: 'long', month: 'long', day: 'numeric' });
}

function currentLook(): Record<string, string | null> {
    const el = document.documentElement;
    const out: Record<string, string | null> = {};
    for (const a of LOOK_ATTRS) out[a] = el.getAttribute(a);
    const cs = getComputedStyle(el);
    for (const v of LOOK_VARS) out[v] = cs.getPropertyValue(v).trim() || null;
    return out;
}
const LOOK_KEYS = [...LOOK_ATTRS, ...LOOK_VARS];

/** A Screen Lock PIN is configured: the account must not be painted before the lock (useScreenLock.ts). */
function screenLockConfigured(): boolean {
    try {
        const raw = secureLocalStore.getItem('cipherline_screenlock_settings');
        if (!raw) return false;
        const s = JSON.parse(raw) as { enabled?: unknown; verifier?: unknown };
        return !!s.enabled || !!s.verifier;
    } catch {
        return true; // unreadable: assume locked, the safe direction
    }
}

// ── Scrubbing (both ways) ────────────────────────────────────────────────────

const DROP_TAGS = 'script,iframe,frame,frameset,object,embed,link,meta,base,noscript,video,audio,source,track,template,form,canvas,dialog,portal';
const URL_ATTRS = new Set(['src', 'href', 'xlink:href', 'srcset', 'action', 'formaction', 'poster', 'background', 'data', 'ping']);

function safeUrl(v: string): boolean {
    const s = v.trim().toLowerCase();
    return s.startsWith('data:image/') || s.startsWith('#');
}

/** Remove anything that can run, fetch or navigate. Applied to the copy at capture AND again when painting it. */
export function scrubTree(root: Element | DocumentFragment): void {
    for (const el of Array.from(root.querySelectorAll(DROP_TAGS))) el.remove();
    const all = root instanceof Element ? [root, ...Array.from(root.querySelectorAll('*'))] : Array.from(root.querySelectorAll('*'));
    for (const el of all) {
        for (const attr of Array.from(el.attributes)) {
            const n = attr.name.toLowerCase();
            if (n.startsWith('on') || n === 'autofocus' || n === 'contenteditable' || n === 'tabindex') { el.removeAttribute(attr.name); continue; }
            if (URL_ATTRS.has(n) && !safeUrl(attr.value)) { el.removeAttribute(attr.name); continue; }
            if (n === 'style' && /url\s*\(/i.test(attr.value)) {
                // Keep the declarations; drop only url(...) that is not an inline picture.
                el.setAttribute('style', attr.value.replace(/url\s*\(\s*(?!['"]?data:image\/)[^)]*\)/gi, 'none'));
            }
        }
        // <style> elements React renders inline: no external fetches out of them either.
        if (el.tagName === 'STYLE' && /url\s*\(\s*['"]?(?!data:)/i.test(el.textContent ?? '')) el.remove();
    }
}

// ── Capture ──────────────────────────────────────────────────────────────────

/** Fold one loaded picture into a small data: image at its drawn size. null = leave it out. */
function inlineImage(img: HTMLImageElement, cache: Map<string, string | null>): string | null {
    const src = img.currentSrc || img.src;
    if (!src) return null;
    if (cache.has(src)) return cache.get(src)!;
    let out: string | null = null;
    try {
        if (img.complete && img.naturalWidth > 0) {
            const r = img.getBoundingClientRect();
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const w = Math.max(1, Math.round((r.width || 48) * dpr));
            const h = Math.max(1, Math.round((r.height || 48) * dpr));
            if (w <= 512 && h <= 512) {
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                const g = c.getContext('2d');
                if (g) {
                    // Same box object-fit: cover would draw (avatars and icons are cover).
                    const s = Math.max(w / img.naturalWidth, h / img.naturalHeight);
                    const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
                    g.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
                    out = c.toDataURL('image/webp', 0.82);
                    if (!out.startsWith('data:image/')) out = null;
                }
            }
        }
    } catch {
        out = null; // a cross-origin (tainted) picture: placeholder instead
    }
    cache.set(src, out);
    return out;
}

/** Why a capture would be skipped right now, or null when it may run. */
export function captureBlocker(): string | null {
    if (typeof document === 'undefined') return 'no-dom';
    if (screenLockConfigured()) return 'screen-lock';
    // A popup or menu open over Home is not what the next launch should open on.
    if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"]')) return 'dialog';
    if (document.getElementById(OVERLAY_ID)) return 'painting';
    // A dialog that just closed can leave its dimmed backdrop or a fade on screen for a moment (role="dialog" is
    // already gone); a copy taken then opens the next launch on a dimmed Home.
    if (fadeOrBackdropOnScreen()) return 'fade';
    return null;
}

/** Covers at least half the window (backdrops and full-window fades; small toasts and pills do not count). */
function coversHalf(el: Element): boolean {
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth || 0, vh = window.innerHeight || 0;
    return vw > 0 && vh > 0 && r.width * r.height >= 0.5 * vw * vh;
}

/** Paints something over what is under it: a background that is not fully transparent, or a backdrop blur. */
function dims(cs: CSSStyleDeclaration): boolean {
    const bf = cs.backdropFilter || (cs as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter || '';
    if (bf && bf !== 'none') return true;
    const bg = (cs.backgroundColor || '').replace(/\s/g, '');
    if (!bg || bg === 'transparent') return false;
    const m = /^rgba\([^)]*,([\d.]+)\)$/.exec(bg);
    return !m || Number(m[1]) > 0;
}

/**
 * True while a finite animation (a fade in or out; looping idle animations are ignored) runs on a big element, or a
 * big fixed layer portaled to <body> outside the app root (a modal backdrop) is still visible.
 */
export function fadeOrBackdropOnScreen(): boolean {
    const anims = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
    for (const a of anims) {
        if (a.playState !== 'running') continue;
        const eff = a.effect as KeyframeEffect | null;
        if (!eff || eff.getComputedTiming().endTime === Infinity) continue;
        const t = eff.target;
        if (t instanceof Element && coversHalf(t)) return true;
    }
    const root = document.getElementById('root');
    for (const top of Array.from(document.body.children)) {
        if (top === root || top.id === OVERLAY_ID || top.tagName === 'SCRIPT') continue;
        // Portals wrap the backdrop in at most a couple of display:contents/plain wrappers (ClModal: .cl-kit > .mod).
        const layers = [top, ...Array.from(top.children), ...Array.from(top.querySelectorAll(':scope > * > *'))];
        for (const el of layers) {
            const cs = getComputedStyle(el);
            if (cs.position !== 'fixed' || cs.visibility === 'hidden' || cs.display === 'none' || (cs.opacity !== '' && Number(cs.opacity) === 0)) continue;
            // A backdrop dims or blurs: a transparent full-window layer (the apps layer, click catchers) does not.
            if (!dims(cs)) continue;
            // Behind the app, not over it: the Night Dive sea (night-dive.css .nds, z-index -1) is an opaque full-window
            // layer portaled to <body> on the default Dark theme. Counting it blocked EVERY capture from 2026-12-18 on,
            // so no launch had a Home copy to paint and every picture on Home popped in (found 2026-12-19).
            const z = Number.parseInt(cs.zIndex, 10);
            if (Number.isFinite(z) && z < 0) continue;
            if (coversHalf(el)) return true;
        }
    }
    return false;
}

/**
 * Copy the Dashboard (`root`, its outermost element) as it is on screen now and store it for the next launch.
 * Synchronous. Returns the stored size in characters, or 0 when skipped.
 */
export function captureHomeSnapshot(userId: string, root: HTMLElement, firstName: string): number {
    if (!userId || !secureLocalStore.isAccountReady(userId) || captureBlocker()) return 0;
    if (!root.querySelector('[data-ob-anchor="home-pane"]')) return 0;
    const clone = root.cloneNode(true) as HTMLElement;
    // Pictures: the live tree and the clone list <img> in the same order.
    const live = Array.from(root.querySelectorAll('img'));
    const copies = Array.from(clone.querySelectorAll('img'));
    const cache = new Map<string, string | null>();
    let folded = 0;
    copies.forEach((img, i) => {
        const data = folded < MAX_IMAGES && live[i] ? inlineImage(live[i], cache) : null;
        img.removeAttribute('srcset');
        img.removeAttribute('alt'); // a picture left out shows its placeholder, never alt text
        if (data) { img.setAttribute('src', data); folded++; } else img.removeAttribute('src');
    });
    scrubTree(clone);
    const html = clone.outerHTML;
    if (html.length > HOME_SNAPSHOT_MAX_CHARS) return 0;
    const snap: HomeSnapshot = {
        v: HOME_SNAPSHOT_VERSION, at: Date.now(), w: window.innerWidth, h: window.innerHeight,
        dpr: window.devicePixelRatio || 1, locale: getLocale(), look: currentLook(), firstName, html,
    };
    try {
        const s = JSON.stringify(snap);
        secureLocalStore.setItem(key(userId), s);
        return s.length;
    } catch {
        return 0;
    }
}

export function forgetHomeSnapshot(userId: string): void {
    if (userId) secureLocalStore.removeItem(key(userId));
}

// ── Paint ────────────────────────────────────────────────────────────────────

/** Why the stored copy cannot be painted now, or null when it can. Pure except for reading the window/doc. */
export function paintBlocker(snap: HomeSnapshot | null, now = Date.now()): string | null {
    if (!snap || snap.v !== HOME_SNAPSHOT_VERSION || typeof snap.html !== 'string') return 'none';
    if (screenLockConfigured()) return 'screen-lock';
    if (now - snap.at > HOME_SNAPSHOT_MAX_AGE_MS || snap.at > now + 60_000) return 'stale';
    if (Math.abs(snap.w - window.innerWidth) > 2 || Math.abs(snap.h - window.innerHeight) > 2) return 'window-size';
    if (Math.abs(snap.dpr - (window.devicePixelRatio || 1)) > 0.01) return 'scale';
    if (snap.locale !== getLocale()) return 'locale';
    const look = currentLook();
    for (const a of LOOK_KEYS) if ((snap.look?.[a] ?? null) !== look[a]) return `look:${a}`;
    return null;
}

export function readHomeSnapshot(userId: string | null): HomeSnapshot | null {
    if (!userId) return null;
    try {
        const raw = secureLocalStore.getItem(key(userId));
        if (!raw || raw.length > HOME_SNAPSHOT_MAX_CHARS + 4096) return null;
        return JSON.parse(raw) as HomeSnapshot;
    } catch {
        return null;
    }
}

let showing = false;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());

export function isHomeSnapshotShowing(): boolean { return showing; }
export function subscribeHomeSnapshot(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

/** The Dashboard's stylesheets are in: every <link rel=stylesheet> has loaded and Home's own CSS applies. */
function cssReady(): boolean {
    for (const l of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))) if (!l.sheet) return false;
    const probe = document.createElement('div');
    probe.className = 'hd-frame';
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    document.body.appendChild(probe);
    const ok = getComputedStyle(probe).getPropertyValue('--cl-home-deck-css').trim() === '1';
    probe.remove();
    return ok;
}

function waitForCss(cap = CSS_WAIT_CAP_MS): Promise<boolean> {
    const t0 = performance.now();
    return new Promise(resolve => {
        const tick = () => {
            if (cssReady()) return resolve(true);
            if (performance.now() - t0 > cap) return resolve(false);
            requestAnimationFrame(tick);
        };
        tick();
    });
}

/** Build the overlay from a stored copy: parsed inert, scrubbed, today's date and greeting written in. */
export function buildSnapshotOverlay(snap: HomeSnapshot, now = new Date()): HTMLElement | null {
    const doc = new DOMParser().parseFromString(`<!DOCTYPE html><body>${snap.html}</body>`, 'text/html');
    const tree = doc.body.firstElementChild;
    if (!tree || doc.body.childElementCount !== 1) return null;
    scrubTree(tree);
    const eyebrow = tree.querySelector('[data-ob-anchor="home-eyebrow"]');
    if (eyebrow) eyebrow.textContent = homeDateLine(now);
    const greet = tree.querySelector('[data-ob-anchor="home-greeting"]');
    if (greet) greet.textContent = `${homeGreeting(now.getHours(), now)}${snap.firstName ? `, ${snap.firstName}` : ''}.`;
    const overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.className = 'app-container';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.setAttribute('inert', '');
    // Above the loading screen (150), below the entry curtain (200) and every blocking screen.
    overlay.style.cssText = 'position:fixed;inset:0;z-index:160;overflow:hidden;cursor:default;';
    overlay.appendChild(document.importNode(tree, true));
    // A still picture: entrance animations would replay from their first frame (a dimmed, fading-in Home) and
    // ambient loops would spend the CPU the boot needs.
    const still = document.createElement('style');
    still.textContent = `#${OVERLAY_ID}, #${OVERLAY_ID} * { animation: none !important; transition: none !important; }`;
    overlay.appendChild(still);
    return overlay;
}

/**
 * main.tsx: paint last session's Home now if it fits this launch. Resolves true when it is on screen.
 * `hasSession` = a saved session exists (the next screen will be the Dashboard).
 */
export async function paintHomeSnapshot(hasSession: boolean): Promise<boolean> {
    if (!hasSession || showing || typeof document === 'undefined') return false;
    try {
        const userId = secureLocalStore.getItem('cipherline_user_id');
        const snap = readHomeSnapshot(userId);
        const blocked = paintBlocker(snap);
        // One line per launch, for Performance logs: why Home was (not) painted instantly.
        if (blocked) { console.info(`[homeSnapshot] not painted: ${blocked}`); return false; }
        if (!(await waitForCss())) { console.info('[homeSnapshot] not painted: stylesheets late'); return false; }
        const late = paintBlocker(snap);
        if (late || showing) { console.info(`[homeSnapshot] not painted: ${late ?? 'already showing'}`); return false; } // resized meanwhile
        const overlay = buildSnapshotOverlay(snap!);
        if (!overlay) return false;
        document.body.appendChild(overlay);
        // The copy's pictures, by attachment id, for the live Home's first build (utils/avatarSeed.ts).
        seedAvatarsFromCopy(overlay);
        showing = true;
        notify();
        releaseTimer = setTimeout(() => releaseHomeSnapshot('cap'), HOME_SNAPSHOT_RELEASE_CAP_MS);
        console.info(`[homeSnapshot] painted (${Math.round((Date.now() - snap!.at) / 60_000)} min old)`);
        return true;
    } catch (e) {
        console.warn('[homeSnapshot] paint skipped', e);
        return false;
    }
}

/** Take the copy down: the live app is ready (or will not be Home). Removed on the next frame, after it painted. */
export function releaseHomeSnapshot(why: 'ready' | 'signed-out' | 'cap' = 'ready'): void {
    if (!showing) return;
    markHomeBoot('copy-released');
    if (why !== 'ready') console.info(`[homeSnapshot] released: ${why}`);
    showing = false;
    if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
    const el = document.getElementById(OVERLAY_ID);
    requestAnimationFrame(() => el?.remove());
    notify();
}
