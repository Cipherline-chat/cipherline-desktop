/**
 * Rules & filters -> Filters -> "Automod" card, and the Mod inbox's automod bar (moderation 5.3). PURE: the choices, their labels and the
 * status sentence. The card itself (AutomodCard.tsx) only fetches, saves and lays out.
 *
 * What the owner chooses here:
 *  - what happens when a Block rule is broken by a message an unmodified app would have refused to send ("sent from a modified app");
 *  - how long that timeout lasts;
 *  - whether automod may ever kick or ban (owner only; the API refuses anyone else with OWNER_ONLY).
 * Without kick / ban switched on, a "kick" or "ban" choice stops at a timeout (automodVerdict.ts does the same), and the select says so.
 */
import type { AutomodBypassAction } from '../../../utils/rules/automodVerdict';

export const AUTOMOD_TIMEOUT_MIN_S = 60;
export const AUTOMOD_TIMEOUT_MAX_S = 28 * 86_400;
const BYPASS_IDS: readonly AutomodBypassAction[] = ['delete', 'delete_timeout', 'delete_kick', 'delete_ban'];

export interface AutomodSettingsView { allow_kick_ban: boolean; bypass_action: AutomodBypassAction; bypass_timeout_s: number }

/** The settings as the API sent them, with anything unknown replaced by the API's own defaults. */
export function automodSettingsOf(raw: unknown): AutomodSettingsView {
    const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const action = BYPASS_IDS.includes(s.bypass_action as AutomodBypassAction) ? s.bypass_action as AutomodBypassAction : 'delete_timeout';
    const t = typeof s.bypass_timeout_s === 'number' && Number.isInteger(s.bypass_timeout_s)
        && s.bypass_timeout_s >= AUTOMOD_TIMEOUT_MIN_S && s.bypass_timeout_s <= AUTOMOD_TIMEOUT_MAX_S ? s.bypass_timeout_s : 3600;
    return { allow_kick_ban: s.allow_kick_ban === true, bypass_action: action, bypass_timeout_s: t };
}

/** "Sent from a modified app" choices. Kick / ban say what they really do while the owner has not allowed them. */
export function bypassOptions(allowKickBan: boolean): Array<{ value: AutomodBypassAction; label: string }> {
    const capped = allowKickBan ? '' : ' (times out until kick and ban are on)';
    return [
        { value: 'delete', label: 'Delete the message' },
        { value: 'delete_timeout', label: 'Delete it and time them out' },
        { value: 'delete_kick', label: `Delete it and kick them${capped}` },
        { value: 'delete_ban', label: `Delete it and ban them${capped}` },
    ];
}

export function durationLabel(s: number): string {
    if (s % 604_800 === 0) { const w = s / 604_800; return `${w} week${w === 1 ? '' : 's'}`; }
    if (s % 86_400 === 0) { const d = s / 86_400; return `${d} day${d === 1 ? '' : 's'}`; }
    if (s % 3600 === 0) { const h = s / 3600; return `${h} hour${h === 1 ? '' : 's'}`; }
    if (s % 60 === 0) { const m = s / 60; return `${m} minute${m === 1 ? '' : 's'}`; }
    return `${s} seconds`;
}

/** Timeout lengths, plus the stored one when an API or blueprint set something else. */
export function timeoutOptions(current: number): Array<{ value: string; label: string }> {
    const base = [600, 3600, 6 * 3600, 86_400, 604_800].map(s => ({ value: String(s), label: durationLabel(s) }));
    return base.some(o => o.value === String(current)) ? base : [...base, { value: String(current), label: durationLabel(current) }]
        .sort((a, b) => Number(a.value) - Number(b.value));
}

export interface AutomodStatusView {
    available: boolean;
    enabled_here: boolean;
    my_devices: number;
    verifier_devices: number;
    waiting: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One sentence: who is running automod, and what waits for it. */
export function statusLine(s: AutomodStatusView): string {
    const waiting = s.waiting > 0 ? ` ${plural(s.waiting, 'flagged message is', 'flagged messages are')} waiting for it.` : '';
    if (s.verifier_devices <= 0) {
        return `No moderator’s device is running automod right now, so flagged messages wait in the Mod inbox.${waiting}`;
    }
    const here = s.enabled_here ? ' This device is one of them.' : '';
    return `${plural(s.verifier_devices, 'moderator device is', 'moderator devices are')} running automod.${here}${waiting}`;
}

/** The `PUT servers/:sid/safety` body for one automod setting. */
export function automodPut(patch: Partial<AutomodSettingsView>): { mod: { automod: Partial<AutomodSettingsView> } } {
    return { mod: { automod: patch } };
}

/** A failed save, in words. */
export function saveError(e: unknown): string {
    const r = (e as { response?: { status?: number; data?: { code?: string; message?: unknown } } })?.response;
    if (r?.data?.code === 'OWNER_ONLY') return 'Only the server owner can change that.';
    if (r?.status === 403) return 'You don’t have permission to change this.';
    if (r?.data?.code === 'MIGRATION_PENDING' || r?.status === 503) return 'This server can’t save automod settings yet. Try again later.';
    if (!r) return 'Couldn’t reach the server. Check your connection.';
    return 'Couldn’t save that. Try again.';
}
