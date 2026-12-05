/**
 * A moderator's device opening ONE appeal row (docs/plans/mod-ux-build3c-api.md). Pure over an injected key reader so it is unit-tested.
 * `no_key` = this device does not hold that epoch's key (a moderator who joined after it was sent cannot read older appeals, by design).
 * `cannot_open` = the envelope does not verify under the key we hold (tampered, re-filed under another case or user, or sealed to a drop box
 * that is not ours). Both are shown as a calm "this device can't open it", never as an error page, and the moderator can still answer nothing.
 */
import { DropBoxError, openAppeal, openReply } from './dropBox';
import { deriveForEpoch, type KeyIo } from './modInboxKeys';
import type { AppealRow } from './appealApi';

export type OpenedAppeal =
    | { ok: true; text: string; sentAt: string; replyKeyB64: string; answered: string | null }
    | { ok: false; why: 'no_key' | 'cannot_open' };

export async function openAppealRow(io: Pick<KeyIo, 'keyB64'>, channelId: string, serverId: string, row: AppealRow): Promise<OpenedAppeal> {
    const box = await deriveForEpoch(io, channelId, row.epoch);
    if (!box) return { ok: false, why: 'no_key' };
    try {
        const p = await openAppeal(box.inboxSk, row.envelope, { serverId, caseNumber: row.caseNumber, epoch: row.epoch, targetUserId: row.targetUserId });
        let answered: string | null = null;
        if (row.reply) {
            try { answered = await openReply(p.reply_key_b64, serverId, row.caseNumber, row.envelope.eph_pub_b64, row.reply); } catch { answered = null; }
        }
        return { ok: true, text: p.text, sentAt: p.sent_at, replyKeyB64: p.reply_key_b64, answered };
    } catch (e) {
        if (e instanceof DropBoxError) return { ok: false, why: 'cannot_open' };
        throw e;
    }
}
