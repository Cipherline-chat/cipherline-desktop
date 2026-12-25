/**
 * Live cards (contract §42): a chat card may show a value that keeps changing. Where the value comes from is whoever
 * registers a source: the helper ability (§37) registers one that answers with its `helper.state` value. Here is only the
 * rule: read while a card is on screen, at most every 5 seconds per value, shared by every card that shows it, and keep
 * the last value (with its age) when nothing comes.
 */
import { Miniapps } from '@cipherline/shared';

export interface LiveValueRef { installId: string; helper?: string; name: string }
export interface LiveValue { value: unknown; at_ms: number }
export interface LiveValueSource {
    /** The newest value this member may read, or null when there is none (no access, helper gone, never set). */
    read(ref: LiveValueRef): Promise<LiveValue | null>;
}

let source: LiveValueSource | null = null;
export function registerLiveValueSource(s: LiveValueSource | null): void {
    source = s;
    // What one source read (one account) is never shown from another.
    for (const e of entries.values()) { e.shown = null; e.asked = -Infinity; }
}
export const hasLiveValueSource = (): boolean => source !== null;

export const LIVE_EVERY_MS = Miniapps.SmallLimits.LIVE_CARD_EVERY_MS;
const KEPT_MAX = 100;

interface Entry { shown: LiveValue | null; asked: number; busy: boolean; listeners: Set<() => void> }
const entries = new Map<string, Entry>();
export function _resetLiveValuesForTests(): void { entries.clear(); source = null; }

const keyOf = (r: LiveValueRef) => `${r.installId}/${r.helper ?? ''}/${r.name}`;

function entry(ref: LiveValueRef): Entry {
    const key = keyOf(ref);
    let e = entries.get(key);
    if (!e) {
        if (entries.size >= KEPT_MAX) for (const [k, v] of entries) if (!v.listeners.size) { entries.delete(k); break; }
        entries.set(key, e = { shown: null, asked: -Infinity, busy: false, listeners: new Set() });
    }
    return e;
}

export const liveValue = (ref: LiveValueRef): LiveValue | null => entries.get(keyOf(ref))?.shown ?? null;

/** Reads, unless it was read less than 5 seconds ago or is being read. */
export async function refreshLiveValue(ref: LiveValueRef, now = Date.now()): Promise<void> {
    const e = entry(ref);
    if (!source || e.busy || now - e.asked < LIVE_EVERY_MS) return;
    e.busy = true;
    e.asked = now;
    try {
        const v = await source.read(ref);
        if (v && (!e.shown || v.at_ms >= e.shown.at_ms)) e.shown = v;
    } catch { /* the last value stays, and gets older */ }
    e.busy = false;
    for (const l of [...e.listeners]) l();
}

export function subscribeLiveValue(ref: LiveValueRef, l: () => void): () => void {
    const e = entry(ref);
    e.listeners.add(l);
    return () => { e.listeners.delete(l); };
}

export const liveText = Miniapps.liveText;
