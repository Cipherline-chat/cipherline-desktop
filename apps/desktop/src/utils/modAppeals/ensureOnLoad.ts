/**
 * Getting the appeals drop box ready WITHOUT waiting for a moderator to open the Mod inbox (UX round 2026-12-02, mark 26).
 *
 * Before: the hidden key channel and the published drop-box public key were created only when a moderator opened the Mod inbox or flipped the
 * Appeals switch on THEIR device. A member appealing on a server where appeals were turned on some other way (or by someone whose device was
 * still syncing) got "can't receive appeals privately". Now every moderator's client runs this for the server it has open, so the box exists
 * on the first load after appeals are on, wherever they were turned on.
 *
 * Keys stay client-made: this only calls the existing `ensureDropBoxReady` (the server stores ciphertext and PUBLIC keys). Idempotent and
 * race-safe: the channel is a unique-per-server row (UX_channels_one_mod_inbox, ON CONFLICT DO NOTHING) and the public key is first-writer-wins,
 * so two moderators online at once converge on one box. Locally a per-server single-flight map stops one device from asking twice.
 */
import type { ReadyResult } from './modInboxKeys';

export type EnsureOutcome = 'appeals_off' | 'unknown' | 'ready' | 'not_ready';

export interface EnsureDeps {
    /** true / false when known, null when the settings could not be read (not a moderator, offline). */
    appealsOn(): Promise<boolean | null>;
    ready(): Promise<ReadyResult>;
}

/** One decision: only when appeals are on, run the drop-box setup. Never throws. */
export async function ensureWhenAppealsOn(d: EnsureDeps): Promise<EnsureOutcome> {
    let on: boolean | null;
    try { on = await d.appealsOn(); } catch { on = null; }
    if (on === null) return 'unknown';
    if (!on) return 'appeals_off';
    try { return (await d.ready()).ok ? 'ready' : 'not_ready'; } catch { return 'not_ready'; }
}

/** Per-server single flight + "already done this session". `invalidate` is for a settings change. */
export function createEnsureGate() {
    const inflight = new Map<string, Promise<EnsureOutcome>>();
    const done = new Set<string>();
    return {
        run(serverId: string, d: EnsureDeps): Promise<EnsureOutcome> {
            if (done.has(serverId)) return Promise.resolve('ready');
            const hit = inflight.get(serverId);
            if (hit) return hit;
            const p = ensureWhenAppealsOn(d).then((o) => {
                inflight.delete(serverId);
                if (o === 'ready') done.add(serverId);
                return o;
            });
            inflight.set(serverId, p);
            return p;
        },
        invalidate(serverId: string) { done.delete(serverId); },
    };
}
