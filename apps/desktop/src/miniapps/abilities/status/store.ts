/**
 * §38: the app statuses of the open frames, and the one that is shown. Nothing here talks to the server: the shown one takes the
 * road game activity takes (hooks/useUserStatus, utils/gameActivityReporter), under the same switches.
 *
 * One status at a time: of the apps that hold one, the app that set its status last wins (a refresh does not change the order).
 * An app silent for 60 s loses its status.
 */
import { Miniapps } from '@cipherline/shared';
import type { GameDetail } from '../../../utils/richPresence';

export interface AppStatus {
    installId: string;
    appId: string;
    serverId: string;
    /** Cipherline's name for the app, from the manifest: what "in <app>" says. */
    app: string;
    text: string;
    detail: string | null;
    since: number | null;
    partySize: number | null;
    partyMax: number | null;
    /** The words and the join, sealed (join.ts): the only form in which they leave this device. */
    join: string | null;
}

interface Claim { status: AppStatus; order: number; timer: ReturnType<typeof setTimeout> }

const claims = new Map<object, Claim>();
const listeners = new Set<() => void>();
let order = 0;
let shown: AppStatus | null = null;

function winner(): AppStatus | null {
    let best: Claim | null = null;
    for (const c of claims.values()) if (!best || c.order > best.order) best = c;
    return best?.status ?? null;
}

const same = (a: AppStatus | null, b: AppStatus | null): boolean => JSON.stringify(a) === JSON.stringify(b);

function changed(): void {
    const next = winner();
    if (same(next, shown)) return;
    shown = next;
    for (const l of [...listeners]) l();
}

export const appStatus = {
    current: (): AppStatus | null => shown,
    subscribe(l: () => void): () => void {
        listeners.add(l);
        return () => { listeners.delete(l); };
    },
    /** True when this app's status is the one that shows. */
    set(owner: object, status: AppStatus): boolean {
        const held = claims.get(owner);
        if (held) clearTimeout(held.timer);
        const timer = setTimeout(() => appStatus.clear(owner), Miniapps.StatusLimits.STATUS_SILENT_MS);
        claims.set(owner, { status, order: held?.order ?? ++order, timer });
        changed();
        return winner() === status;
    },
    clear(owner: object): void {
        const held = claims.get(owner);
        if (!held) return;
        clearTimeout(held.timer);
        claims.delete(owner);
        changed();
    },
    /** The member took the yes back. */
    clearInstall(installId: string): void {
        for (const [owner, c] of claims) if (c.status.installId === installId) appStatus.clear(owner);
    },
    /** The member left the server, or was removed. */
    clearServer(serverId: string): void {
        for (const [owner, c] of claims) if (c.status.serverId === serverId) appStatus.clear(owner);
    },
    holds: (installId: string): boolean => [...claims.values()].some((c) => c.status.installId === installId),
    reset(): void { for (const owner of [...claims.keys()]) appStatus.clear(owner); },
};

// ── the member's privacy switches, as useUserStatus has them ──────────────────

let allowed = true;
/** `false` while activity sharing is off or the member appears offline. */
export function setStatusAllowed(v: boolean): void { allowed = v; }
export const statusAllowed = (): boolean => allowed;

// ── what goes on the road ────────────────────────────────────────────────────

export interface Activity { game: string | null; detail: GameDetail | null }

/**
 * The one activity under a member's name: an app's status before the game this computer found (the member said yes to that
 * app in particular). A custom status still shows before both, and music after both (utils/customStatus, StatusLine).
 */
export function activityToShow(detected: Activity, app: AppStatus | null): Activity {
    if (!app) return detected;
    return {
        game: app.app,
        detail: {
            details: app.text,
            state: app.detail,
            partySize: app.partySize,
            partyMax: app.partyMax,
            start: app.since,
            end: null,
            app: app.appId,
            ...(app.join ? { join: app.join } : {}),
        },
    };
}

/** What "Share game details" off leaves of a detail: only that it is an app, so it still reads "In <app>". */
export function detailToShare(detail: GameDetail | null, shareDetails: boolean): GameDetail | null {
    if (shareDetails || !detail) return detail;
    return detail.app ? { details: null, state: null, partySize: null, partyMax: null, start: null, end: null, app: detail.app } : null;
}
