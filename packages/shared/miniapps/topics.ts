/**
 * Topics (contract §16.2), the pure parts every host must agree on. A topic event is sealed exactly like a session
 * record (§7.3, seal.ts) under `session_id = "topic:" + topic_id`; what is new is what goes inside: the app's body
 * and the flags the server enforces, so the server cannot change them without the author's signature failing.
 */
import { canonicalJson } from './canonical';

export const TOPIC_SESSION_PREFIX = 'topic:';
export const TOPIC_REDACTED_TYPE = 'cl.redacted';

/** The session id a topic's records are sealed under. */
export const topicSessionId = (topicId: string): string => TOPIC_SESSION_PREFIX + topicId;

export interface TopicFlags {
    as?: string;
    reply?: boolean;
    card?: boolean;
    replaces?: number;
}

/** Only what is set: `reply: false` and an absent `reply` are the same thing, on the wire and inside the seal. */
export function topicFlags(f: { as?: unknown; reply?: unknown; card?: unknown; replaces?: unknown }): TopicFlags {
    const out: TopicFlags = {};
    if (typeof f.as === 'string' && f.as) out.as = f.as;
    if (f.reply === true) out.reply = true;
    if (f.card === true) out.card = true;
    if (typeof f.replaces === 'number' && f.replaces > 0) out.replaces = f.replaces;
    return out;
}

/** What goes into the sealed record as `body`. */
export const topicSealedBody = (body: unknown, flags: TopicFlags): { b: unknown; f: TopicFlags } => ({ b: body, f: topicFlags(flags) });

/**
 * Take an opened record's `{type, body}` apart. Null when it must be dropped: not the topic shape, a type that only a
 * host may produce, or flags that differ from what the server says about the event.
 */
export function openTopicBody(type: string, sealed: unknown, row: Parameters<typeof topicFlags>[0]): { body: unknown; flags: TopicFlags } | null {
    if (type.startsWith('cl.')) return null;
    const o = sealed as { b?: unknown; f?: unknown } | null;
    if (!o || typeof o !== 'object' || Array.isArray(o) || o.b === undefined || !o.f || typeof o.f !== 'object') return null;
    const flags = topicFlags(o.f as Record<string, unknown>);
    if (canonicalJson(flags) !== canonicalJson(topicFlags(row))) return null;
    return { body: o.b, flags };
}
