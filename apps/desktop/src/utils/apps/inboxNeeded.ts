/**
 * `channel:inbox_needed` (API `inboxKeyAskingMembers`): a bot or webhook wants to post in a channel that has no drop
 * box for its current key. This device publishes the public half when it holds the key, and makes the first key when
 * nobody ever has. No key leaves the device.
 */
import axios from 'axios';
import { apiUrl } from '../apiPath';
import { appsUsable, ensureInbox } from './appsClient';
import { APPS_WS_EVENT, type AppsWsDetail } from './appsEvents';

export interface InboxNeededDeps {
    token: string | null;
    /** The owner's app makes a brand-new channel's key first, so a server's members do not all make one at once. */
    isOwner: (serverId: string) => boolean;
    ageGated: (channelId: string) => boolean;
    bootstrap: (channel: { channel_id: string; server_id: string; kind: string }) => Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The server waits about 8 s for an answer, so every delay here stays well inside that. */
const OTHERS_MIN_MS = 1_500;
const OTHERS_SPREAD_MS = 3_000;

export async function answerInboxNeeded(data: unknown, deps: InboxNeededDeps, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<void> {
    const d = (data ?? {}) as { server_id?: unknown; channel_id?: unknown; kind?: unknown };
    const { server_id, channel_id, kind } = d;
    if (typeof server_id !== 'string' || typeof channel_id !== 'string' || typeof kind !== 'string') return;
    if (!UUID.test(server_id) || !UUID.test(channel_id)) return;
    if (!deps.token || !appsUsable() || deps.ageGated(channel_id)) return;
    if (await ensureInbox(channel_id)) return; // this device held the key: published (or it already was)
    const epochNow = async () => Number((await axios.get(apiUrl`/channels/${channel_id}/epoch`, { headers: { Authorization: `Bearer ${deps.token}` } })).data?.epoch ?? 0);
    if (await epochNow() !== 0) return; // someone else holds the key: their app answers
    if (!deps.isOwner(server_id)) {
        await wait(OTHERS_MIN_MS + Math.random() * OTHERS_SPREAD_MS);
        if (await epochNow() !== 0) return;
    }
    await deps.bootstrap({ channel_id, server_id, kind });
}

/** Listen for the event (useRealtime puts it on the window bus). Returns the unsubscribe. */
export function onInboxNeeded(deps: InboxNeededDeps): () => void {
    const on = (e: Event) => {
        const d = (e as CustomEvent<AppsWsDetail>).detail;
        if (d?.event === 'channel:inbox_needed') void answerInboxNeeded(d.data, deps).catch(() => undefined);
    };
    window.addEventListener(APPS_WS_EVENT, on);
    return () => window.removeEventListener(APPS_WS_EVENT, on);
}
