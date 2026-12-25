/**
 * A member's own reminders from an app (contract §17.1, `notify.mine`): "Movie night starts at 19:00", asked for by the member in the
 * app. They live on this device only (secureLocalStore, encrypted at rest): no server is asked to remember them and nobody, the app's
 * other members included, is told who wants to be reminded of what. The clock runs while Cipherline does, whether or not the app is open.
 */
import { Miniapps } from '@cipherline/shared';
import secureLocalStore from '../../utils/secureLocalStore';
import { MiniappError } from '../contract';
import { wireBytes } from '../bridge/limits';

/** `at`: when to show it; not shown any more after `until`. Device clock, ms. */
export interface OwnReminder { tag: string; at: number; until: number; text: string; open?: unknown }
/** The app it belongs to, as it was when the app asked. */
export interface ReminderApp { serverId: string; channelId: string; appName: string }
interface Kept extends ReminderApp { list: OwnReminder[] }

const MAX_INSTALLS = 64;
const key = (uid: string) => `cipherline_miniapps_reminders_${uid}`;

function readAll(uid: string): Record<string, Kept> {
    try {
        const v = JSON.parse(secureLocalStore.getItem(key(uid)) ?? '{}');
        return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, Kept> : {};
    } catch { return {}; }
}
const writeAll = (uid: string, all: Record<string, Kept>) => {
    if (Object.keys(all).length) secureLocalStore.setItem(key(uid), JSON.stringify(all)); else secureLocalStore.removeItem(key(uid));
};

/** The running clock: shows what is due right now, and looks again when a list changed. */
let clock: { look: () => void; again: () => void } | null = null;

/** Replaces what this app asked for before. */
export function setReminders(uid: string, installId: string, app: ReminderApp, list: OwnReminder[], now = Date.now()): void {
    if (wireBytes(list) > Miniapps.MiniappLimits.NOTIFY_MINE_BYTES) throw new MiniappError('MINIAPP_TOO_LARGE', 'reminders are limited to 16 KB');
    // An app that is still running sends its next list, without this one, in the very minute it is due: show it before it is replaced.
    clock?.look();
    const all = readAll(uid);
    delete all[installId];
    const keep = list.filter(r => r.until > now).slice(0, Miniapps.MiniappLimits.NOTIFY_MINE_MAX);
    if (keep.length) all[installId] = { ...app, list: keep };
    const ids = Object.keys(all);
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_INSTALLS))) delete all[id];
    writeAll(uid, all);
    clock?.again();
}

export interface DueReminder extends ReminderApp { installId: string; reminder: OwnReminder }

/** Takes out what is over, and what is due and may be shown. `ready`: the app can be opened (its server's channels are known); until then it waits. */
export function takeDue(uid: string, now: number, ready: (installId: string) => boolean): DueReminder[] {
    const all = readAll(uid);
    const due: DueReminder[] = [];
    let touched = false;
    for (const [installId, k] of Object.entries(all)) {
        const list = Array.isArray(k.list) ? k.list : [];
        const isDue = list.some(r => r.at <= now && r.until > now) && ready(installId);
        const rest = list.filter(r => {
            if (r.until <= now) return false;
            if (r.at > now || !isDue) return true;
            due.push({ installId, serverId: k.serverId, channelId: k.channelId, appName: k.appName, reminder: r });
            return false;
        });
        if (rest.length === list.length) continue;
        touched = true;
        if (rest.length) all[installId] = { ...k, list: rest }; else delete all[installId];
    }
    if (touched) writeAll(uid, all);
    return due.sort((a, b) => a.reminder.at - b.reminder.at);
}

/** When something is due next; null = nothing is waiting. */
export function nextDue(uid: string): number | null {
    let next: number | null = null;
    for (const k of Object.values(readAll(uid))) for (const r of Array.isArray(k.list) ? k.list : []) if (next === null || r.at < next) next = r.at;
    return next;
}

// An organiser's own reminder and the member's come at the same minute: one of the two is enough.
const SAME_MS = 5 * 60_000;
const shown = new Map<string, { at: number; own: boolean }>();
/** False when the other kind of the same reminder was shown a moment ago. */
export function firstOfTag(installId: string, tag: string | undefined, own: boolean, now = Date.now()): boolean {
    if (!tag) return true;
    const k = `${installId}|${tag}`;
    const was = shown.get(k);
    if (was && was.own !== own && now - was.at < SAME_MS) return false;
    if (shown.size > 500) shown.clear();
    shown.set(k, { at: now, own });
    return true;
}

export interface ReminderClockDeps {
    uid: string;
    show: (d: DueReminder) => void;
    /** The app is on screen in a focused window: it says so itself. */
    watching: (installId: string, tag: string) => boolean;
    /** Can the app be opened from here now? */
    ready: (installId: string) => boolean;
    /** The member switched this app's notifications off. */
    off: (installId: string) => Promise<boolean>;
}
/** Looks at least this often: a computer that slept wakes with its timers late. */
const LOOK_MS = 5_000;

export function startReminderClock(d: ReminderClockDeps): () => void {
    let next = nextDue(d.uid);
    const look = () => {
        const now = Date.now();
        if (next === null || next > now) return;
        const due = takeDue(d.uid, now, d.ready);
        next = nextDue(d.uid);
        for (const r of due) {
            // The tag counts as said either way: an app on screen says it itself, and the organiser's notice of the same thing stays away.
            if (!firstOfTag(r.installId, r.reminder.tag, true, now) || d.watching(r.installId, r.reminder.tag)) continue;
            void d.off(r.installId).catch(() => false).then(off => { if (!off) d.show(r); });
        }
    };
    const mine = { look, again: () => { next = nextDue(d.uid); look(); } };
    clock = mine;
    const timer = setInterval(look, LOOK_MS);
    look();
    return () => { clearInterval(timer); if (clock === mine) clock = null; };
}
