/**
 * "The channel new members land in after joining" (UX round 2026-12-02, mark 10). The owner/admins choose it in Server settings
 * (stored as `mod.landing.channel_id`); the member's client learns it from `GET servers/:sid/onboarding` as `landing_channel_id`, which the
 * server returns ONLY while it is a text channel of that server the member can see. Everything here is presentation: if it is unset, gone
 * or hidden the client keeps today's behaviour (last-used channel, else the first text channel).
 */
import axios from 'axios';
import { apiUrl } from './apiPath';

/** How long after a join/Done a resolved landing channel may still move the member (a later manual click always wins afterwards). */
export const LANDING_WINDOW_MS = 20_000;

export interface LandingChannelLike { channel_id: string; kind: string }

/** The landing channel id out of an onboarding response, or null. Shape-checked: never trusts the payload. */
export function landingIdFrom(raw: unknown): string | null {
    const id = (raw as { landing_channel_id?: unknown } | null | undefined)?.landing_channel_id;
    return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : null;
}

/** The channel to open: the landing channel when it is in the member's loaded, visible list as a text channel; otherwise null (keep today's pick). */
export function pickLanding<T extends LandingChannelLike>(landingId: string | null, list: readonly T[] | undefined): T | null {
    if (!landingId || !list) return null;
    return list.find((c) => c.channel_id.toLowerCase() === landingId && c.kind === 'text') ?? null;
}

/** Ask the server for this member's landing channel. Any failure reads as "none" (today's behaviour). */
export async function fetchLandingChannelId(serverId: string, token: string): Promise<string | null> {
    try {
        const r = await axios.get(apiUrl`/servers/${serverId}/onboarding`, { headers: { Authorization: `Bearer ${token}` } });
        return landingIdFrom(r.data);
    } catch { return null; }
}

/** Navigate only if the member has not opened a channel themselves since the join started, and the landing channel is not already open. */
export const landingShouldNavigate = (memberPicked: boolean, landingId: string, activeId: string | null): boolean =>
    !memberPicked && landingId.toLowerCase() !== (activeId ?? "").toLowerCase();
