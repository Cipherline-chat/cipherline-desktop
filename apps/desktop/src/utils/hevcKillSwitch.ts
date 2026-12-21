/**
 * The admin's H.265 ENCODE kill switch (admin → Client controls → "H.265 video encoding").
 *
 * GET /v1/client-status carries `hevc_paused` (environment-wide, nothing about the caller). While it is true this
 * client treats H.265 encode as failed (`setHevcRemotePaused` → `hasHevcFailed()`), so every path that would
 * encode H.265 (camera, share start, the 1 s negotiation loop's republish of a LIVE share or camera) lands on
 * H.264/VP8 instead. Decode is untouched: a stream already in H.265 from someone else keeps playing.
 *
 * Fail-open on the READ: an offline client or an API without the field keeps whatever it last knew (initially "not
 * paused"). Pausing is an optimisation switch, never a reason to end a call, so a failed poll must not flip anything.
 * Never read from anything but our own API; no media or identity is involved.
 */
import { fetchClientStatus } from './clientStatusFetch';
import { setHevcRemotePaused } from './hevcNegotiation';
import type { ClientStatus } from './clientControl';

/** While in a call: how often the switch is re-read. A flip reaches every live share within about this long. */
export const HEVC_KILL_POLL_MS = 60_000;

/** Reads the switch once. Resolves the value now in force (unchanged when the read failed). */
export async function refreshHevcKillSwitch(
    fetchStatus: (timeoutMs?: number) => Promise<ClientStatus | null> = fetchClientStatus,
    timeoutMs = 4_000,
): Promise<boolean | null> {
    const st = await fetchStatus(timeoutMs);
    if (!st) return null;
    setHevcRemotePaused(st.hevcPaused === true);
    return st.hevcPaused === true;
}

/** Reads now and then every `intervalMs` until the returned stop function runs. */
export function startHevcKillSwitchPoll(
    fetchStatus: (timeoutMs?: number) => Promise<ClientStatus | null> = fetchClientStatus,
    intervalMs = HEVC_KILL_POLL_MS,
): () => void {
    let stopped = false;
    const tick = () => { if (!stopped) void refreshHevcKillSwitch(fetchStatus).catch(() => undefined); };
    tick();
    const iv = setInterval(tick, intervalMs);
    return () => { stopped = true; clearInterval(iv); };
}
