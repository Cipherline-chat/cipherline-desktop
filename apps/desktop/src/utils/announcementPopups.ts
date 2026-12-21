/**
 * Announcement pop-ups: the wire shape, the per-account local state, and the
 * pure "which one, and when" decision. The host (components/announcementPopup/
 * AnnouncementPopupHost.tsx) is the wiring; this file is what the tests pin.
 *
 * The server (GET /v1/announcements/popups) already did ALL targeting and
 * already dropped what this account closed on any device. The client adds:
 *   - a LOCAL closed list, so a close is honoured at once (and offline) even
 *     before POST /seen lands;
 *   - the new-account delay: `delay_seconds` of signed-in, app-open time,
 *     counted per account in `cipherline_popup_app_ms_<uid>` and only while a
 *     delayed pop-up is waiting (nothing ticks for anyone else).
 *
 * Nothing here records what the member clicked or whether they watched.
 */
import secureLocalStore from './secureLocalStore';

export interface PopupVideo { id: string; start: number; short: boolean }
export interface PopupButton { label: string; url: string; style: 'primary' | 'secondary' }

/** GET /v1/announcements/popups → { popups: PopupView[] } (apps/api/src/announcements/popup-content.ts). */
export interface PopupView {
    id: string;
    title: string;
    body: string | null;
    video: PopupVideo | null;
    image_version: string | null;
    image_alt: string | null;
    buttons: PopupButton[];
    color: string;
    icon: string | null;
    delay_seconds: number;
    ends_at: string | null;
}

const YT_ID = /^[A-Za-z0-9_-]{11}$/;

/** Defensive parse of the server's list: anything malformed is dropped, never repaired. */
export function parsePopups(data: unknown): PopupView[] {
    const list = (data as { popups?: unknown } | null)?.popups;
    if (!Array.isArray(list)) return [];
    const out: PopupView[] = [];
    for (const p of list) {
        if (!p || typeof p !== 'object') continue;
        const r = p as Record<string, unknown>;
        if (typeof r.id !== 'string' || typeof r.title !== 'string' || !r.title.trim()) continue;
        const v = r.video as Record<string, unknown> | null | undefined;
        const video = v && typeof v.id === 'string' && YT_ID.test(v.id)
            ? { id: v.id, start: Number.isFinite(v.start) ? Math.max(0, Math.floor(Number(v.start))) : 0, short: v.short === true }
            : null;
        const buttons: PopupButton[] = Array.isArray(r.buttons)
            ? (r.buttons as unknown[]).flatMap((b) => {
                const o = b as Record<string, unknown> | null;
                if (!o || typeof o.label !== 'string' || typeof o.url !== 'string' || !/^https:\/\//i.test(o.url)) return [];
                return [{ label: o.label, url: o.url, style: o.style === 'primary' ? 'primary' as const : 'secondary' as const }];
            }).slice(0, 3)
            : [];
        out.push({
            id: r.id,
            title: r.title,
            body: typeof r.body === 'string' && r.body.trim() ? r.body : null,
            video,
            image_version: typeof r.image_version === 'string' ? r.image_version : null,
            image_alt: typeof r.image_alt === 'string' ? r.image_alt : null,
            buttons,
            color: typeof r.color === 'string' ? r.color : 'info',
            icon: typeof r.icon === 'string' ? r.icon : null,
            delay_seconds: Number.isFinite(r.delay_seconds) ? Math.max(0, Number(r.delay_seconds)) : 0,
            ends_at: typeof r.ends_at === 'string' ? r.ends_at : null,
        });
    }
    return out;
}

/** Remembered closes per account (newest last), capped so the list cannot grow forever. */
export const MAX_REMEMBERED_POPUPS = 100;

export const popupClosedKey = (uid: string) => `cipherline_popup_closed_${uid}`;
export const popupAppTimeKey = (uid: string) => `cipherline_popup_app_ms_${uid}`;

export function readClosedPopups(uid: string): string[] {
    try {
        const raw = secureLocalStore.getItem(popupClosedKey(uid));
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
}

export function rememberClosedPopup(uid: string, id: string): void {
    const next = [...readClosedPopups(uid).filter((x) => x !== id), id].slice(-MAX_REMEMBERED_POPUPS);
    try {
        // Literal key (not the helper) so backupRegistry's source scan sees it.
        secureLocalStore.setItem(`cipherline_popup_closed_${uid}`, JSON.stringify(next));
    } catch { /* worst case it shows once more; the server's seen flag still holds */ }
}

export function readAppTimeMs(uid: string): number {
    try {
        const n = Number(secureLocalStore.getItem(popupAppTimeKey(uid)));
        return Number.isFinite(n) && n > 0 ? n : 0;
    } catch {
        return 0;
    }
}

/** The counter only has to reach the longest delay an admin can set (24 h). */
export const APP_TIME_CAP_MS = 24 * 3600_000;

export function addAppTimeMs(uid: string, ms: number): number {
    const next = Math.min(APP_TIME_CAP_MS, readAppTimeMs(uid) + Math.max(0, ms));
    try {
        secureLocalStore.setItem(`cipherline_popup_app_ms_${uid}`, String(Math.round(next)));
    } catch { /* not fatal: the delay just restarts */ }
    return next;
}

export type PopupDecision =
    | { kind: 'none' }
    | { kind: 'show'; popup: PopupView }
    /** Something is waiting on the new-account delay: keep counting app time. */
    | { kind: 'wait'; remainingMs: number };

/**
 * The next pop-up to show, in the server's order (priority first). A pop-up
 * still inside its new-account delay does not block a lower one that is ready.
 */
export function decidePopup(
    popups: readonly PopupView[],
    closed: ReadonlySet<string> | readonly string[],
    appTimeMs: number,
    now: number = Date.now(),
): PopupDecision {
    const done = closed instanceof Set ? closed : new Set(closed);
    let wait = Infinity;
    for (const p of popups) {
        if (done.has(p.id)) continue;
        if (p.ends_at && Date.parse(p.ends_at) <= now) continue;
        const need = p.delay_seconds * 1000 - appTimeMs;
        if (need <= 0) return { kind: 'show', popup: p };
        wait = Math.min(wait, need);
    }
    return wait === Infinity ? { kind: 'none' } : { kind: 'wait', remainingMs: wait };
}

/** Body text → paragraphs (a blank line starts one); single newlines stay line breaks. Plain text only. */
export function popupParagraphs(body: string | null): string[] {
    if (!body) return [];
    return body.replace(/\r\n?/g, '\n').split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
}

/** The privacy-enhanced player URL, built from the id only. Mounted only after Play. */
export function popupVideoSrc(v: PopupVideo, origin: string): string {
    const q = new URLSearchParams({ autoplay: '1', origin, rel: '0' });
    if (v.start > 0) q.set('start', String(v.start));
    return `https://www.youtube-nocookie.com/embed/${v.id}?${q.toString()}`;
}
