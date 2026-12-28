/**
 * Keys apps publish by name and members bind (Settings → Keybinds → App keys). The app is told when a bound key goes
 * down and up; it never learns which key, and no key is bound until the member binds it.
 *
 * Delivery is the same watcher as push-to-talk (hook-free, nothing is swallowed, works in a game): slots `app-0`..`app-7`
 * in main. Where this system cannot watch a key in the background (macOS, Wayland), it works while Cipherline has focus.
 */
import secureLocalStore from './secureLocalStore';
import { attachFocusedHoldKey } from './holdKeyListeners';
import { getPttUiState } from './pushToTalk';

export const APP_KEYS_KEY = 'cipherline_app_keys';
export const APP_KEY_SLOTS = 8;

export interface AppKey { id: string; label: string }
export interface SavedAppKeys { name: string; keys: AppKey[]; binds: Record<string, string> }
type Saved = Record<string, SavedAppKeys>;

interface Open { appId: string; onKey: (id: string, down: boolean) => void }

const open = new Set<Open>();
const listeners = new Set<() => void>();
let cache: Saved | null = null;

function load(): Saved {
    if (cache) return cache;
    try {
        const raw = secureLocalStore.getItem(APP_KEYS_KEY);
        const v: unknown = raw ? JSON.parse(raw) : {};
        cache = v && typeof v === 'object' && !Array.isArray(v) ? v as Saved : {};
    } catch { cache = {}; }
    return cache;
}

function save(next: Saved): void {
    cache = next;
    try { secureLocalStore.setItem(APP_KEYS_KEY, JSON.stringify(next)); } catch { /* a UI preference; best-effort */ }
    for (const fn of listeners) fn();
    sync();
}

export const readAppKeys = (): Saved => load();
export function subscribeAppKeys(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }

/** One key, one app key: binding a combo takes it off any other. */
export function setAppKeyBind(appId: string, keyId: string, combo: string | null): void {
    const next: Saved = {};
    for (const [id, app] of Object.entries(load())) {
        const binds = Object.fromEntries(Object.entries(app.binds).filter(([, c]) => c !== combo));
        if (id === appId) { if (combo) binds[keyId] = combo; else delete binds[keyId]; }
        next[id] = { ...app, binds };
    }
    save(next);
}

export function appKeysAvailable(): boolean {
    return typeof window !== 'undefined' && !!window.electronAPI?.setGlobalHoldKey;
}

/** An app's frame publishes its keys; returns what takes them away again (the frame closed). Binds are kept. */
export function openAppKeys(opts: { appId: string; name: string; keys: AppKey[]; onKey: Open['onKey'] }): () => void {
    const was = load()[opts.appId];
    const binds = was?.binds ?? {};
    const entry: Open = { appId: opts.appId, onKey: opts.onKey };
    open.add(entry);
    save({ ...load(), [opts.appId]: { name: opts.name, keys: opts.keys, binds } });
    // A key still held when the app goes is let go of first, while the app can still hear it.
    return () => {
        for (const w of watches.values()) fire(w, false);
        if (open.delete(entry)) sync();
    };
}

// ── the watches ──────────────────────────────────────────────────────────────

interface Watch { slot: number; combo: string; native: boolean; offFocused: (() => void) | null; down: boolean }
const watches = new Map<string, Watch>(); // by combo
let offState: (() => void) | null = null;

/** The newest frame of each app that published this combo's key, told once. */
function fire(watch: Watch, down: boolean): void {
    if (watch.down === down) return;
    // A key being recorded in Settings is not a press.
    if (down && getPttUiState().recording) return;
    watch.down = down;
    const told = new Set<string>();
    for (const o of [...open].reverse()) {
        if (told.has(o.appId)) continue;
        const app = load()[o.appId];
        const key = app?.keys.find(k => app.binds[k.id] === watch.combo);
        if (key) { told.add(o.appId); o.onKey(key.id, down); }
    }
}

function sync(): void {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.setGlobalHoldKey) return;
    const want = new Set<string>();
    for (const o of open) {
        const app = load()[o.appId];
        for (const k of app?.keys ?? []) { const c = app!.binds[k.id]; if (c && want.size < APP_KEY_SLOTS) want.add(c); }
    }
    for (const [combo, w] of watches) {
        if (want.has(combo)) continue;
        fire(w, false);
        w.offFocused?.();
        watches.delete(combo);
        void api.setGlobalHoldKey(`app-${w.slot}`, null).catch(() => undefined);
    }
    if (!offState && want.size) {
        offState = api.onGlobalHoldState?.((slot: string, down: boolean) => {
            for (const w of watches.values()) if (slot === `app-${w.slot}` && w.native) fire(w, down);
        }) ?? null;
    }
    for (const combo of want) {
        if (watches.has(combo)) continue;
        const used = new Set([...watches.values()].map(w => w.slot));
        let slot = 0;
        while (used.has(slot)) slot++;
        const w: Watch = { slot, combo, native: false, offFocused: null, down: false };
        watches.set(combo, w);
        w.offFocused = attachFocusedHoldKey(window, combo, {
            press: () => { if (!w.native) fire(w, true); },
            release: () => { if (!w.native) fire(w, false); },
            systemWide: () => w.native,
        });
        void api.setGlobalHoldKey(`app-${slot}`, combo).then((r) => {
            if (watches.get(combo) === w) w.native = !!r && r.ok && r.watching;
        }).catch(() => undefined);
    }
    if (!want.size) { offState?.(); offState = null; }
}

/** Test hook. */
export function _resetAppKeys(): void { open.clear(); sync(); cache = null; }
