/**
 * The appellant's flow, as plain functions over injected IO (unit-tested without a network, a clock or secureLocalStore):
 *   sendAppeal   seal the text to the drop box the SERVER handed us for this case, submit, and keep the reply key on THIS device only
 *   readReply    open the moderators' answer with that key
 * The reply key never leaves the device and is never sent to the server: the moderator learns it from INSIDE the sealed appeal.
 */
import { DropBoxError, openReply, sealAppeal, type SealedReply } from './dropBox';
import type { AppealContext, ApiFail } from './appealApi';

export const REPLY_KEY_PREFIX = 'cl_appeal_rk_v1_';
export const replyKeyName = (userId: string, serverId: string, caseNumber: number): string => `${REPLY_KEY_PREFIX}${userId}_${serverId}_${caseNumber}`;

export interface KeyStore { get(name: string): string | null; set(name: string, value: string): void; remove(name: string): void }

export type SendReason = 'empty' | 'too_long' | 'not_ready' | 'pending' | 'cooldown' | 'closed' | 'off' | 'stale' | 'limited' | 'failed';
export type SendResult = { ok: true } | { ok: false; reason: SendReason; nextAt?: number | null };

const REASON: Record<string, SendReason> = {
    APPEALS_OFF: 'off', NOT_APPEALABLE: 'closed', INBOX_NOT_READY: 'not_ready', INBOX_STALE: 'not_ready', EPOCH_STALE: 'stale',
    APPEAL_PENDING: 'pending', APPEAL_COOLDOWN: 'cooldown', RATE_LIMITED: 'limited',
};

export async function sendAppeal(d: {
    ctx: AppealContext; serverId: string; userId: string; text: string;
    submit: (epoch: number, env: Awaited<ReturnType<typeof sealAppeal>>['envelope']) => Promise<{ ok: true } | ApiFail>;
    keys: KeyStore;
}): Promise<SendResult> {
    const { ctx } = d;
    if (!ctx.inbox) return { ok: false, reason: 'not_ready' };
    let sealed: Awaited<ReturnType<typeof sealAppeal>>;
    try {
        sealed = await sealAppeal(ctx.inbox.inboxPubB64, { serverId: d.serverId, caseNumber: ctx.caseNumber, epoch: ctx.inbox.epoch, targetUserId: d.userId }, d.text);
    } catch (e) {
        if (e instanceof DropBoxError) return { ok: false, reason: e.code === 'TOO_LONG' ? 'too_long' : e.code === 'BAD_PAYLOAD' ? 'empty' : 'not_ready' };
        return { ok: false, reason: 'failed' };
    }
    const name = replyKeyName(d.userId, d.serverId, ctx.caseNumber);
    // Keep the reply key BEFORE the request: if the send succeeds and the app dies before we write, the answer would be unreadable forever.
    const prev = d.keys.get(name);
    d.keys.set(name, sealed.replyKeyB64);
    const r = await d.submit(ctx.inbox.epoch, sealed.envelope);
    if (r.ok) return { ok: true };
    // A refused send must not cost the key of an EARLIER appeal's reply (a cooldown refusal leaves that answer readable).
    if (prev) d.keys.set(name, prev); else d.keys.remove(name);
    return { ok: false, reason: REASON[r.code] ?? 'failed', nextAt: r.nextAt };
}

/** The moderators' answer in the clear, or null when it cannot be read here (no reply sent, key not on this device, or it does not verify). */
export async function readReply(d: { ctx: AppealContext; serverId: string; userId: string; keys: KeyStore }): Promise<string | null> {
    const reply: SealedReply | null = d.ctx.appeal?.reply ?? null;
    const ephPubB64 = d.ctx.appeal?.ephPubB64 ?? null;
    if (!reply || !ephPubB64) return null;
    const key = d.keys.get(replyKeyName(d.userId, d.serverId, d.ctx.caseNumber));
    if (!key) return null;
    try { return await openReply(key, d.serverId, d.ctx.caseNumber, ephPubB64, reply); } catch { return null; }
}
