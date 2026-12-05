/**
 * Gateway-only safety alerts, kept for THIS session (the API does not persist honeypot trips, join-check holds, raid
 * detections, anti-nuke freezes or "Tell mods" notices: it only pokes). A module-level store so an alert that arrives
 * while the inbox is closed is still there when a moderator opens it. Capture listeners are ref-counted: they run while
 * anything (the header badge hook or the inbox) is mounted for moderators. Ids and codes only, never message text.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { SAFETY_ALERT_EVENT, type SafetyAlertDetail } from '../../utils/safety';
import { MOD_INBOX_EVENT, type ModInboxDetail } from '../../utils/modEvents';
import { sessionAlertFrom, type SessionAlert } from './modInboxModel';

const CAP_PER_SERVER = 50;
const EMPTY: readonly SessionAlert[] = Object.freeze([]);
const store = new Map<string, readonly SessionAlert[]>();
const listeners = new Set<() => void>();
let captureRefs = 0;
let detach: (() => void) | null = null;

const emit = () => { for (const l of listeners) l(); };

export function recordSessionAlert(a: SessionAlert): void {
    const cur = store.get(a.serverId) ?? EMPTY;
    if (cur.some(x => x.id === a.id)) return;
    store.set(a.serverId, [a, ...cur].slice(0, CAP_PER_SERVER));
    emit();
}

export function dismissSessionAlert(serverId: string, id: string): void {
    const cur = store.get(serverId);
    if (!cur?.some(x => x.id === id)) return;
    store.set(serverId, cur.filter(x => x.id !== id));
    emit();
}

/**
 * Reconcile with what the server holds (`GET safety-alerts`, the open rows): add the ones this device has not seen (an alert that
 * arrived while the app was closed), and drop stored ones the server no longer lists as open (another moderator marked them done).
 * Alerts that only exist here (no row id: the API could not store them) are left alone.
 */
export function syncPersistedAlerts(serverId: string, fresh: readonly SessionAlert[]): void {
    const cur = store.get(serverId) ?? EMPTY;
    const freshIds = new Set(fresh.map(a => a.id));
    // A live poke carries only an id and a code; the stored row also knows which automation / report it was about, so it fills those in.
    const freshById = new Map(fresh.map(a => [a.id, a]));
    const enrich = (a: SessionAlert): SessionAlert => {
        const f = freshById.get(a.id);
        return f && ((f.automationId ?? null) !== (a.automationId ?? null) || (f.reportId ?? null) !== (a.reportId ?? null)) ? { ...a, automationId: f.automationId ?? null, reportId: f.reportId ?? null } : a;
    };
    const kept = cur.filter(a => !a.rowId || freshIds.has(a.id)).map(enrich);
    const have = new Set(kept.map(a => a.id));
    const merged = [...kept, ...fresh.filter(a => !have.has(a.id))].sort((a, b) => b.at - a.at).slice(0, CAP_PER_SERVER);
    if (merged.length === cur.length && merged.every((a, i) => a === cur[i])) return;
    store.set(serverId, merged);
    emit();
}

export function getSessionAlerts(serverId: string): readonly SessionAlert[] { return store.get(serverId) ?? EMPTY; }
export function __resetSessionAlerts(): void { store.clear(); emit(); }

function install(): () => void {
    const onSafety = (ev: Event) => {
        const d = (ev as CustomEvent<SafetyAlertDetail>).detail;
        const a = d && sessionAlertFrom(d);
        if (a) recordSessionAlert(a);
    };
    const onInbox = (ev: Event) => {
        const d = (ev as CustomEvent<ModInboxDetail>).detail;
        const a = d && sessionAlertFrom(d);
        if (a) recordSessionAlert(a);
    };
    window.addEventListener(SAFETY_ALERT_EVENT, onSafety);
    window.addEventListener(MOD_INBOX_EVENT, onInbox);
    return () => { window.removeEventListener(SAFETY_ALERT_EVENT, onSafety); window.removeEventListener(MOD_INBOX_EVENT, onInbox); };
}

/** Start capturing while `active`. Use `useSessionAlerts` to read. */
export function useCaptureSessionAlerts(active: boolean): void {
    useEffect(() => {
        if (!active) return;
        if (captureRefs++ === 0) detach = install();
        return () => { if (--captureRefs === 0) { detach?.(); detach = null; } };
    }, [active]);
}

export function useSessionAlerts(serverId: string): readonly SessionAlert[] {
    return useSyncExternalStore(
        (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
        () => getSessionAlerts(serverId),
        () => EMPTY,
    );
}
