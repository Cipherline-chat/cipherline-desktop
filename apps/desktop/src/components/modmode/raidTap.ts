/**
 * The live raid view's tap on traffic this device ALREADY receives. Module-level, memory only.
 *
 * Dashboard's channel-message handler calls `tapRaidMessage` with the content it just decrypted (the same object it is
 * about to render), and useRealtime calls `tapRaidJoin` / `tapRaidRosterChanged` on `server:member_joined` /
 * `server:members_changed`. Each is a no-op unless a raid view for THAT server is open on this device (`hasRaidTap`), so
 * nothing is copied, kept or computed for anybody who is not a moderator looking at the view right now.
 *
 * Nothing here is persisted, logged or sent anywhere: subscribers are the open RaidView's session hook, which keeps a
 * bounded in-memory buffer and drops it when the view closes.
 */

export type RaidTapEvent =
    | { kind: 'message'; serverId: string; channelId: string; messageId: string; userId: string; ts: number; content: unknown; mentionsEveryone: boolean }
    | { kind: 'join'; serverId: string; userId: string; ts: number }
    | { kind: 'roster'; serverId: string; ts: number };

type Listener = (e: RaidTapEvent) => void;
const listeners = new Map<string, Set<Listener>>();

export function hasRaidTap(serverId: string | null | undefined): boolean {
    return !!serverId && (listeners.get(serverId)?.size ?? 0) > 0;
}

export function subscribeRaidTap(serverId: string, fn: Listener): () => void {
    let set = listeners.get(serverId);
    if (!set) { set = new Set(); listeners.set(serverId, set); }
    set.add(fn);
    return () => {
        const s = listeners.get(serverId);
        if (!s) return;
        s.delete(fn);
        if (s.size === 0) listeners.delete(serverId);
    };
}

function emit(e: RaidTapEvent): void {
    const set = listeners.get(e.serverId);
    if (!set) return;
    for (const fn of [...set]) {
        try { fn(e); } catch { /* a view bug must never break message delivery */ }
    }
}

/** From Dashboard.handleChannelMessage, after decryption + validation. `evt` is the wire row, `content` the parsed content. */
export function tapRaidMessage(evt: { server_id?: string; channel_id: string; message_id: string; sender_user_id: string; created_at: string; mentions_everyone?: boolean }, content: unknown): void {
    if (!evt.server_id || !hasRaidTap(evt.server_id)) return;
    const ts = Date.parse(evt.created_at);
    emit({
        kind: 'message', serverId: evt.server_id, channelId: evt.channel_id, messageId: evt.message_id, userId: evt.sender_user_id || 'system',
        ts: Number.isFinite(ts) ? ts : Date.now(), content, mentionsEveryone: evt.mentions_everyone === true,
    });
}

export function tapRaidJoin(serverId: unknown, userId: unknown): void {
    if (typeof serverId !== 'string' || typeof userId !== 'string' || !hasRaidTap(serverId)) return;
    emit({ kind: 'join', serverId, userId, ts: Date.now() });
}

export function tapRaidRosterChanged(serverId: unknown): void {
    if (typeof serverId !== 'string' || !hasRaidTap(serverId)) return;
    emit({ kind: 'roster', serverId, ts: Date.now() });
}

/** Tests only. */
export function __resetRaidTap(): void { listeners.clear(); }
