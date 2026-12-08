/**
 * Moderator copy of removed messages (moderation decision 21 option 2, owner decision D4 2026-11-28).
 *
 * WHAT IT IS. An owner can switch on, per server and OFF by default, "Keep a copy of messages moderators remove". Then, when a MODERATOR
 * deletes somebody else's message in a covered channel, the moderator's OWN device (which holds the decrypted text at that moment) writes
 * `{author, channel, content, time, moderator}` into the server's private mod-log channel as an ordinary END-TO-END ENCRYPTED message.
 * The row expires after the owner's retention (7 / 30 / 90 days, default 30). Everything here is disclosed: members of a covered channel
 * see a chip ("Moderators keep a copy of messages they remove") and the Rules panel says so.
 *
 * WHAT IT IS NOT (option 3 is explicitly NOT built).
 *   - No buffer of decrypted messages anywhere: nothing is kept until the moment a moderator removes one, so there is no new plaintext-at-rest surface.
 *   - A member's OWN delete or edit is never captured. `shouldCopyRemoval` refuses your own message even when you also hold MANAGE_MESSAGES.
 *   - Direct messages are never covered: a DM is not a channel, so there is nothing to name and no coverage rule that could include one.
 *
 * INVARIANT M1 (plan 5.1): no action transmits plaintext. The copy is encrypted by `encryptChannelMessage` BEFORE it leaves this module, with
 * the mod-log channel's own sender key; the request body this builds has exactly the ciphertext fields plus the plaintext FLAG `mod_log_copy`
 * (which the server checks against the owner's setting, the channel and MANAGE_MESSAGES, never against the text). `modLogCopy.test.ts` proves the
 * server-bound body carries no plaintext.
 *
 * The decision logic is PURE and the I/O is injected, so the tests exercise the real rules with fakes for the network and the cipher only.
 */
import { voicePreviewText } from './voiceNote/surfaces';
import axios from 'axios';
import { apiUrl } from './apiPath';
import { msg } from '../i18n';

export interface ModCopyStatus {
    covered: boolean;
    retention_days: 7 | 30 | 90 | null;
    /** The mod-log channel a moderator's device writes to. Present only for a caller who holds MANAGE_MESSAGES in the channel. */
    copy_to_channel_id: string | null;
}

export const NOT_COVERED: ModCopyStatus = Object.freeze({ covered: false, retention_days: null, copy_to_channel_id: null });

/** The words members see. One place, so the chip, the Rules panel and the tests cannot drift. */
export const MOD_COPY_CHIP_TEXT = 'Moderators keep a copy of messages they remove';
export const MOD_COPY_CHIP_SHORT = msg('Mods keep removed messages');

export function modCopyDetail(retentionDays: number | null): string {
    const days = retentionDays && retentionDays > 0 ? `${retentionDays} days` : 'a limited time';
    return `When a moderator removes someone’s message here, they keep an encrypted copy in the private mod log for ${days}, then it is deleted. `
        + 'Only moderators can read it, and Cipherline’s servers can’t. Messages you delete yourself and edits you make are never copied.';
}

export function parseModCopyStatus(raw: unknown): ModCopyStatus {
    if (!raw || typeof raw !== 'object') return NOT_COVERED;
    const o = raw as Record<string, unknown>;
    if (o.covered !== true) return NOT_COVERED;
    const d = o.retention_days;
    return {
        covered: true,
        retention_days: d === 7 || d === 30 || d === 90 ? d : 30,
        copy_to_channel_id: typeof o.copy_to_channel_id === 'string' && o.copy_to_channel_id ? o.copy_to_channel_id : null,
    };
}

// ------------------------------------------------------------------ status (cached)

const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; status: ModCopyStatus }>();
export function resetModCopyStatusCache(): void { cache.clear(); }
/** Drop one channel (or all) after the owner changes the setting on this device, so the chip updates at once. */
export function invalidateModCopyStatus(channelId?: string): void { if (channelId) cache.delete(channelId); else cache.clear(); }

export type StatusGet = (url: string, token: string) => Promise<unknown>;
const axiosGet: StatusGet = async (url, token) => (await axios.get(url, { headers: { Authorization: `Bearer ${token}` } })).data;

/** Never throws: when the answer cannot be had (offline, old API, 403) the channel is treated as NOT covered, so nothing is copied and no chip claims it. */
export async function fetchModCopyStatus(channelId: string, token: string, get: StatusGet = axiosGet, now: () => number = Date.now): Promise<ModCopyStatus> {
    const hit = cache.get(channelId);
    if (hit && now() - hit.at < TTL_MS) return hit.status;
    try {
        const status = parseModCopyStatus(await get(apiUrl`/channels/${channelId}/mod-copy`, token));
        if (cache.size >= 500) cache.clear();
        cache.set(channelId, { at: now(), status });
        return status;
    } catch {
        return NOT_COVERED;
    }
}

// ------------------------------------------------------------------ the decision

export interface RemovalFacts {
    status: ModCopyStatus;
    /** A server channel. A DM or group conversation is never one, so it can never be copied. */
    isServerChannel: boolean;
    canManageMessages: boolean;
    /** The message being removed was written by this very account (or one of its devices). A member's own delete is NEVER copied. */
    isOwnMessage: boolean;
    /** The removed row is a real message (not a client-only join/leave line). */
    isRealMessage: boolean;
}

export function shouldCopyRemoval(f: RemovalFacts): boolean {
    if (!f.isServerChannel) return false;
    if (!f.status.covered || !f.status.copy_to_channel_id) return false;
    if (!f.canManageMessages) return false;
    if (f.isOwnMessage) return false;
    return f.isRealMessage;
}

// ------------------------------------------------------------------ the copy's words

export const MAX_COPY_CONTENT_CHARS = 20_000;

/** The message as text a moderator can read later. null = nothing worth keeping (a reaction marker, a system line). */
export function describeRemovedContent(content: unknown): string | null {
    if (!content || typeof content !== 'object') return null;
    const c = content as Record<string, unknown>;
    const text = typeof c.text === 'string' ? c.text : '';
    switch (c.type) {
        case 'text': return text.trim() ? text : null;
        case 'attachment': {
            const voice = voicePreviewText(c);
            if (voice) return `[${voice}]`;
            const name = typeof c.filename === 'string' ? c.filename : 'a file';
            const caption = typeof c.caption === 'string' && c.caption ? `\n${c.caption}` : '';
            return `[File: ${name}]${caption}`;
        }
        case 'edit': case 'delete': case 'reaction': case 'system': return null;
        default: return text.trim() ? text : `[A ${typeof c.type === 'string' ? c.type : 'special'} message]`;
    }
}

const stamp = (ms: number | null): string => (ms && Number.isFinite(ms) ? `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'unknown time');

export interface CopyFacts {
    authorName: string;
    channelName: string;
    moderatorName: string;
    content: string;
    sentAtMs: number | null;
    removedAtMs: number;
}

/** The plain-text body of the mod-log entry. No mentions are attached, so nobody is pinged by a log line. */
export function composeCopyText(f: CopyFacts): string {
    const body = f.content.length > MAX_COPY_CONTENT_CHARS ? `${f.content.slice(0, MAX_COPY_CONTENT_CHARS)}\n[shortened]` : f.content;
    return [
        'Removed message',
        `Author: ${f.authorName}`,
        `Channel: #${f.channelName}`,
        `Sent: ${stamp(f.sentAtMs)}`,
        `Removed by: ${f.moderatorName} at ${stamp(f.removedAtMs)}`,
        '',
        body,
    ].join('\n');
}

// ------------------------------------------------------------------ the write (ciphertext only)

export interface CopyDeps {
    /** Encrypt for the mod-log channel with the channel's own key. The ONLY function that ever receives the plaintext. */
    encrypt(contentJson: string, channelId: string): Promise<{ epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string }>;
    /** POST the body to the mod-log channel. */
    post(channelId: string, body: Record<string, unknown>): Promise<void>;
    deviceId: string;
    newId(): string;
    /**
     * Make sure THIS device holds the mod-log channel's key before anything is encrypted: mint it when nobody ever has (a mod log that has
     * never been posted to has no key at all), otherwise request it through the ordinary channel-key path. Rejects when the key cannot be had.
     * Optional so a caller with no key machinery (a test) still works; the real deps always provide it.
     */
    ensureKey?(channelId: string): Promise<void>;
}

/** The exact keys the server-bound body may carry. A test pins this list, so a field that could hold text cannot be added unnoticed. */
export const COPY_BODY_KEYS = ['sender_device_id', 'epoch', 'nonce_b64', 'ciphertext_b64', 'signature_b64', 'mod_log_copy'] as const;

export async function writeModLogCopy(args: { modLogChannelId: string; text: string }, d: CopyDeps): Promise<void> {
    const content = JSON.stringify({ client_msg_id: d.newId(), type: 'text', text: args.text });
    const enc = await d.encrypt(content, args.modLogChannelId);
    await d.post(args.modLogChannelId, {
        sender_device_id: d.deviceId, epoch: enc.epoch, nonce_b64: enc.nonce_b64, ciphertext_b64: enc.ciphertext_b64, signature_b64: enc.signature_b64,
        mod_log_copy: true,
    });
}

export function realCopyDeps(s: {
    token: string; deviceId: string; userId: string | null;
    /** Mint-or-request the channel key through the app's ordinary channel-key path (Dashboard). Called only when this device holds no key for the channel. */
    ensureChannelKey?: (channelId: string) => Promise<void>;
}): CopyDeps {
    return {
        deviceId: s.deviceId,
        newId: () => crypto.randomUUID(),
        ensureKey: async (channelId) => {
            const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
            if (!api?.getLatestChannelEpoch) throw new Error('Needs the desktop app.');
            if ((await api.getLatestChannelEpoch(channelId)) != null) return; // already held: no round trip
            if (!s.ensureChannelKey) throw new Error('No key for the mod log.');
            await s.ensureChannelKey(channelId);
            if ((await api.getLatestChannelEpoch(channelId)) == null) throw new Error('No key for the mod log.');
        },
        encrypt: async (json, channelId) => {
            const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
            if (!api?.encryptChannelMessage) throw new Error('Needs the desktop app.');
            return api.encryptChannelMessage(json, channelId, { user_id: s.userId ?? undefined, device_id: s.deviceId });
        },
        post: async (channelId, body) => {
            await axios.post(apiUrl`/channels/${channelId}/messages`, body, { headers: { Authorization: `Bearer ${s.token}`, 'x-device-id': s.deviceId } });
        },
    };
}

/** Why a copy did not reach the log. Never carries message text. */
export type CopyFailureReason =
    /** This device has no key for the mod log and could not get one (minting not allowed, or the holders have not answered yet). */
    | 'no_key'
    /** The server refused the write (403: the owner switched it off, or the account may not write there). */
    | 'rejected'
    /** The write did not get through (offline, rate limited, server error). */
    | 'unreachable'
    | 'unknown';

export type CopyResult = { outcome: 'saved' | 'skipped' } | { outcome: 'failed'; reason: CopyFailureReason };

function classifyWriteFailure(e: unknown): CopyFailureReason {
    const status = (e as { response?: { status?: unknown } } | null)?.response?.status;
    if (status === 403) return 'rejected';
    if (typeof status === 'number') return 'unreachable';
    const code = (e as { code?: unknown } | null)?.code;
    return typeof code === 'string' && /^E[A-Z_]+$|ERR_NETWORK/.test(code) ? 'unreachable' : 'unknown';
}

/** The words the moderator sees when the copy fails: one sentence, the reason in plain language, never the message. */
export function describeCopyFailure(reason: CopyFailureReason): string {
    const why: Record<CopyFailureReason, string> = {
        no_key: 'this device doesn’t have the mod log’s encryption key yet. Ask another moderator to open the server so it can be sent to you, then remove it again if you still need a copy.',
        rejected: 'the server refused the write. Copies may have been switched off, or your account can’t write to the mod log.',
        unreachable: 'the connection to the server failed.',
        unknown: 'something went wrong while saving it.',
    };
    return `The removed message couldn’t be copied to the mod log: ${why[reason]}`;
}

/**
 * The whole step, in the order that matters, for a delete that has ALREADY succeeded: decide, compose, make sure this device has the mod log's
 * key (mint it when the log has never been posted to), encrypt, post. Resolves to what happened so the caller can say so: 'saved', 'skipped'
 * (the rules said no: nothing was written) or 'failed' with a reason (the delete stands; the copy did not reach the log). Nothing is ever
 * written unencrypted: with no key the step stops before `encrypt`.
 */
export async function copyRemovedMessageDetailed(args: {
    facts: RemovalFacts;
    content: unknown;
    authorName: string;
    channelName: string;
    moderatorName: string;
    sentAtMs: number | null;
    now?: () => number;
}, deps: CopyDeps): Promise<CopyResult> {
    if (!shouldCopyRemoval(args.facts)) return { outcome: 'skipped' };
    const content = describeRemovedContent(args.content);
    if (content === null) return { outcome: 'skipped' };
    const text = composeCopyText({
        authorName: args.authorName, channelName: args.channelName, moderatorName: args.moderatorName, content, sentAtMs: args.sentAtMs,
        removedAtMs: (args.now ?? Date.now)(),
    });
    const modLogChannelId = args.facts.status.copy_to_channel_id!;
    if (deps.ensureKey) {
        try { await deps.ensureKey(modLogChannelId); } catch { return { outcome: 'failed', reason: 'no_key' }; }
    }
    try {
        await writeModLogCopy({ modLogChannelId, text }, deps);
        return { outcome: 'saved' };
    } catch (e) {
        return { outcome: 'failed', reason: classifyWriteFailure(e) };
    }
}

/** `copyRemovedMessageDetailed` reduced to the outcome (kept for callers that do not show a reason). */
export async function copyRemovedMessage(args: Parameters<typeof copyRemovedMessageDetailed>[0], deps: CopyDeps): Promise<'saved' | 'skipped' | 'failed'> {
    return (await copyRemovedMessageDetailed(args, deps)).outcome;
}
