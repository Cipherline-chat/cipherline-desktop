/**
 * The STABLE entry points other surfaces use to reach the lockdown UI, without importing the dialog or knowing who hosts it:
 *
 *   openLockdownDialog(serverId)        open "Lock down <server>" (the upgraded dialog with preview). Hosted once by
 *                                       LockdownDialogHost (mounted in Dashboard); used by the live raid window (Mod mode), the
 *                                       raid alert card, and anything else that wants a "Lock down" button.
 *   openLiftLockdownDialog(serverId)    open the lift confirm for that server.
 *   openModMode(serverId)               ask whoever hosts Mod mode to open it. If nobody handles it (no Mod mode in this build),
 *                                       the host's fallback runs (the Mod inbox).
 *
 * Plain window CustomEvents: no React context needed, safe to call from anywhere, and a no-op when no host is mounted.
 */
export const LOCKDOWN_OPEN_EVENT = 'cipherline:open-lockdown';
export const LOCKDOWN_LIFT_EVENT = 'cipherline:open-lift-lockdown';
export const MOD_MODE_OPEN_EVENT = 'cipherline:open-mod-mode';

export interface LockdownOpenDetail { serverId: string }
export interface ModModeOpenDetail { serverId: string; source?: string; handled?: boolean }

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;

export function openLockdownDialog(serverId: string): void {
    if (!isId(serverId)) return;
    window.dispatchEvent(new CustomEvent<LockdownOpenDetail>(LOCKDOWN_OPEN_EVENT, { detail: { serverId } }));
}

export function openLiftLockdownDialog(serverId: string): void {
    if (!isId(serverId)) return;
    window.dispatchEvent(new CustomEvent<LockdownOpenDetail>(LOCKDOWN_LIFT_EVENT, { detail: { serverId } }));
}

/**
 * Returns true when a Mod mode host claimed the request (it sets `detail.handled = true` synchronously in its listener).
 * The raid alert falls back to the Mod inbox when this returns false.
 */
export function openModMode(serverId: string, source = 'raid_alert'): boolean {
    if (!isId(serverId)) return false;
    const detail: ModModeOpenDetail = { serverId, source, handled: false };
    window.dispatchEvent(new CustomEvent<ModModeOpenDetail>(MOD_MODE_OPEN_EVENT, { detail }));
    return detail.handled === true;
}

// The moderator who starts a lockdown is also one of the moderators the API pokes about it ("Lockdown started"), so they used to get
// their own success toast AND a warning toast about what they had just done (server settings audit 2026-12-19). Marked just before the
// request (the poke can arrive before the reply) and cleared if it fails.
const ownStarts = new Map<string, number>();
export function noteOwnLockdownStart(serverId: string, on = true): void {
    if (on) ownStarts.set(serverId, Date.now()); else ownStarts.delete(serverId);
}
export function startedHereRecently(serverId: string, now = Date.now(), windowMs = 20_000): boolean {
    const at = ownStarts.get(serverId);
    return at !== undefined && now - at < windowMs;
}
