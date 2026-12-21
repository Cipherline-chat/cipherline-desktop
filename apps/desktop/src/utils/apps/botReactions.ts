/**
 * Bot reactions (bot platform, contract 9.5.b).
 *
 *  - A BOT's reaction is a `kind = 'app'` marker row whose sealed body is `{cl_reaction: {message_id, emoji, action}}`
 *    (opened and verified in main like any bot post). It is never drawn as a row; it folds into this store, which the
 *    chat lays over a message's member reactions, so a bot's reaction shows like anyone's (tooltip: bot name + BOT).
 *  - A MEMBER's reaction on a bot's own post is a normal reaction marker; on success the member's app also seals
 *    `{type:'reaction', data:{message_id, emoji, action}}` to that bot's devices (appsClient.handOffReaction).
 *
 * Nothing here is persisted: history re-opens the markers. Per (message, emoji, bot) the LATEST marker wins, by the
 * row's server time, so add → remove → add in any arrival order ends right.
 */

export type ReactionAction = 'add' | 'remove';
export interface BotReactionMarker { message_id: string; emoji: string; action: ReactionAction }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CUSTOM = /^<:([A-Za-z0-9_]{2,32}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>$/i;
const PICTO = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

/**
 * The reaction key a bot may use: a Unicode emoji (no spaces or `<>:`), or a server emoji `<:name:uuid>`. Personal
 * emojis (`p_…` ids) belong to a member and are refused, as is anything else.
 */
export function validBotEmoji(e: unknown): e is string {
    if (typeof e !== 'string' || !e || e.length > 64) return false;
    if (CUSTOM.test(e)) return true;
    return e.length <= 32 && !/[\s<>:]/.test(e) && PICTO.test(e);
}

/** The opened body of a bot post, when it is a reaction marker (else null: an ordinary post, or malformed). */
export function parseReactionBody(body: unknown): BotReactionMarker | null {
    if (!body || typeof body !== 'object') return null;
    const r = (body as { cl_reaction?: unknown }).cl_reaction;
    if (!r || typeof r !== 'object') return null;
    const { message_id, emoji, action } = r as Record<string, unknown>;
    if (typeof message_id !== 'string' || !UUID.test(message_id)) return null;
    if (action !== 'add' && action !== 'remove') return null;
    if (!validBotEmoji(emoji)) return null;
    return { message_id: message_id.toLowerCase(), emoji, action };
}

/** True when an opened bot body carries a reaction marker at all (even a malformed one): such a row is never drawn. */
export function isReactionBody(body: unknown): boolean {
    return !!body && typeof body === 'object' && 'cl_reaction' in (body as object);
}

// ── store ────────────────────────────────────────────────────────────────────

interface Entry { at: number; rowId: string; action: ReactionAction }
/** channel → message → `${emoji}\u0000${botUserId}` → latest marker */
const markers = new Map<string, Map<string, Map<string, Entry>>>();
/** channel|message → derived { emoji: botUserIds[] } (stable identity until that message changes) */
const derived = new Map<string, Readonly<Record<string, readonly string[]>>>();
const botNames = new Map<string, string>();
const EMPTY: Readonly<Record<string, readonly string[]>> = Object.freeze({});
let version = 0;
const listeners = new Set<() => void>();

export function subscribeBotReactions(l: () => void): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}
export const botReactionsVersion = (): number => version;

/**
 * Fold one opened marker. `at` = the marker row's server time (ms); `rowId` breaks ties. Returns true when the
 * visible state changed.
 */
export function applyBotReaction(channelId: string, botUserId: string, botName: string, m: BotReactionMarker, at: number, rowId: string): boolean {
    if (!UUID.test(botUserId)) return false;
    const bot = botUserId.toLowerCase();
    if (botName) botNames.set(bot, botName);
    let ch = markers.get(channelId);
    if (!ch) { ch = new Map(); markers.set(channelId, ch); }
    let msg = ch.get(m.message_id);
    if (!msg) { msg = new Map(); ch.set(m.message_id, msg); }
    const key = `${m.emoji}\u0000${bot}`;
    const prev = msg.get(key);
    const t = Number.isFinite(at) ? at : 0;
    if (prev && (prev.at > t || (prev.at === t && prev.rowId >= rowId))) return false;
    msg.set(key, { at: t, rowId, action: m.action });
    if (prev?.action === m.action) return false;
    derived.delete(`${channelId}|${m.message_id}`);
    version++;
    for (const l of [...listeners]) l();
    return true;
}

/** `{ emoji: [botUserId…] }` of the bots that currently react to this message (same object until it changes). */
export function botReactionsFor(channelId: string, messageId: string): Readonly<Record<string, readonly string[]>> {
    const id = messageId.toLowerCase();
    const k = `${channelId}|${id}`;
    const hit = derived.get(k);
    if (hit) return hit;
    const msg = markers.get(channelId)?.get(id);
    if (!msg) return EMPTY;
    const out: Record<string, string[]> = {};
    for (const [key, e] of msg) {
        if (e.action !== 'add') continue;
        const [emoji, bot] = key.split('\u0000') as [string, string];
        (out[emoji] ??= []).push(bot);
    }
    const frozen = Object.keys(out).length ? Object.freeze(out) : EMPTY;
    derived.set(k, frozen);
    return frozen;
}

/** The display name of a bot seen reacting (its app's name), for the "who reacted" list. */
export const botReactorName = (userId: string): string | null => botNames.get(userId.toLowerCase()) ?? null;

/**
 * Lay bot reactors over a message's member reactions (`{emoji: ids[]}`). Returns `base` itself when there is
 * nothing to add, so memoised rows keep their identity.
 */
export function mergeBotReactions<T extends Record<string, unknown> | undefined | null>(base: T, bots: Readonly<Record<string, readonly string[]>>): T | Record<string, unknown> {
    const emojis = Object.keys(bots);
    if (!emojis.length) return base;
    const out: Record<string, unknown> = { ...(base ?? {}) };
    for (const e of emojis) {
        const have = Array.isArray(out[e]) ? (out[e] as string[]) : [];
        const add = bots[e]!.filter((b) => !have.includes(b));
        if (add.length) out[e] = [...have, ...add];
    }
    return out;
}

/** The plaintext a member's app seals to the bot for a reaction on its post (the handed-message pattern). */
export function handOffPlain(m: BotReactionMarker): { type: 'reaction'; data: BotReactionMarker } {
    return { type: 'reaction', data: { message_id: m.message_id, emoji: m.emoji, action: m.action } };
}

/** For tests only. */
export function __resetBotReactionsForTests(): void {
    markers.clear();
    derived.clear();
    botNames.clear();
    version++;
}
