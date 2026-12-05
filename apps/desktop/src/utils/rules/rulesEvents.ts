/** Gateway -> window events for server rules (moderation Phase 3b-1). Zero imports: useRealtime pulls this in at boot. */
export const RULESET_EVENT = 'cipherline:server-ruleset';

export interface RulesetEventDetail { server_id: string; version: number; hash: string; engine_level: number }

/** `server:ruleset` is a poll trigger (ids and numbers only). Malformed payloads are dropped, never guessed at. */
export function parseRulesetEvent(data: unknown): RulesetEventDetail | null {
    const d = data as Record<string, unknown> | null | undefined;
    if (!d || typeof d.server_id !== 'string' || typeof d.version !== 'number' || !Number.isSafeInteger(d.version) || d.version < 1) return null;
    return { server_id: d.server_id, version: d.version, hash: typeof d.hash === 'string' ? d.hash : '', engine_level: typeof d.engine_level === 'number' ? d.engine_level : 0 };
}

/** `server:automod_pending {server_id}`: a new flag waits for a moderator's automod device. A poll trigger (an id only). */
export const AUTOMOD_PENDING_EVENT = 'cipherline:automod-pending';

export function parseAutomodPending(data: unknown): { server_id: string } | null {
    const d = data as Record<string, unknown> | null | undefined;
    return d && typeof d.server_id === 'string' && /^[0-9a-f-]{36}$/i.test(d.server_id) ? { server_id: d.server_id } : null;
}
