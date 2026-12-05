import { describe, it, expect } from 'vitest';
import { describeAuditEntry, AUDIT_FILTER_OPTIONS, type AuditEntryLike } from './auditLog';

const e = (over: Partial<AuditEntryLike>): AuditEntryLike => ({
    id: 'e1', action: 'member.kick', actor_username: 'Alice', target_username: 'Bob', created_at: '2026-11-27T10:00:00.000Z', ...over,
});

describe('moderation phase 1 audit sentences', () => {
    it('kick and ban show the reason, or say there is none', () => {
        const kick = describeAuditEntry(e({ action: 'member.kick', data_jsonb: { reason: 'spamming links' } }));
        expect(kick.sentence).toBe('Alice kicked Bob');
        expect(kick.details).toEqual(['Reason: spamming links']);
        const bare = describeAuditEntry(e({ action: 'member.kick', data_jsonb: { reason: null } }));
        expect(bare.details).toEqual(['No reason given']);
        const ban = describeAuditEntry(e({ action: 'member.ban', data_jsonb: { reason: 'raid' } }));
        expect(ban.sentence).toBe('Alice banned Bob');
        expect(ban.details).toEqual(['Reason: raid']);
        expect(ban.tone).toBe('danger');
    });

    it('a ban with clean-up says how far back messages were deleted', () => {
        const d = describeAuditEntry(e({ action: 'member.ban', data_jsonb: { reason: 'spam', delete_message_seconds: 86400 } }));
        expect(d.details).toEqual(['Reason: spam', 'Deleted their messages from the last 1 day']);
    });

    it('a temporary ban is its own event with the length first, and a bulk member ban is labelled', () => {
        const d = describeAuditEntry(e({ action: 'member.temp_ban', data_jsonb: { reason: 'cool off', duration_seconds: 7 * 86400, expires_at: '2026-12-04T10:00:00Z' } }));
        expect(d.sentence).toBe('Alice banned Bob for a limited time');
        expect(d.details).toEqual(['For 7 days', 'Reason: cool off']);
        const bulk = describeAuditEntry(e({ action: 'member.ban', data_jsonb: { reason: 'raid', bulk: true } }));
        expect(bulk.sentence).toBe('Alice banned Bob (bulk ban)');
    });

    it('the bulk-ban summary counts who was banned', () => {
        const d = describeAuditEntry(e({ action: 'member.bulk_ban', target_username: null, data_jsonb: { requested: 12, banned: 10, reason: 'raid', delete_message_seconds: 3600 } }));
        expect(d.sentence).toBe('Alice banned 10 members at once');
        expect(d.details).toEqual(['10 of 12 banned', 'Reason: raid', 'Deleted their messages from the last 1 hour']);
        expect(describeAuditEntry(e({ action: 'member.bulk_ban', data_jsonb: { requested: 1, banned: 1 } })).sentence).toBe('Alice banned 1 member at once');
    });

    it('an automatic unban reads as the ban ending, authored by nobody', () => {
        const d = describeAuditEntry(e({ action: 'member.unban', actor_username: null, actor_label: 'System', data_jsonb: { automatic: true } }));
        expect(d.sentence).toBe('Bob was unbanned automatically (their ban ended)');
        expect(d.tone).toBe('ok');
        expect(describeAuditEntry(e({ action: 'member.unban' })).sentence).toBe('Alice unbanned Bob');
    });

    it('a deleted moderator\'s entries still read as a person: "Former moderator #2"', () => {
        const d = describeAuditEntry(e({ action: 'member.ban', actor_username: null, actor_label: 'Former moderator #2', data_jsonb: { reason: 'x' } }));
        expect(d.sentence).toBe('Former moderator #2 banned Bob');
        expect(describeAuditEntry(e({ action: 'not.a.real.action', actor_username: null, actor_label: 'Former moderator #2' })).sentence)
            .toContain('Former moderator #2');
        // neither a name nor a label: still a sentence
        expect(describeAuditEntry(e({ action: 'member.ban', actor_username: null })).sentence).toBe('Someone banned Bob');
    });

    it('purge, moderator delete, report handled and invite revoke', () => {
        expect(describeAuditEntry(e({ action: 'message.purge', target_username: null, target_channel_name: 'general', data_jsonb: { requested: 50, deleted: 42 } })))
            .toMatchObject({ sentence: 'Alice purged 42 messages in #general', details: ['Asked for 50'] });
        expect(describeAuditEntry(e({ action: 'message.purge', target_channel_name: 'general', data_jsonb: { requested: 5, deleted: 5, from_user_id: 'u' } })).sentence)
            .toBe('Alice purged 5 messages in #general from Bob');
        // The raid view's server-wide "Delete messages": no channel, a time window, one or many members.
        expect(describeAuditEntry(e({ action: 'message.purge', target_channel_name: null, data_jsonb: { scope: 'server', window_seconds: 86400, deleted: 12, user_count: 1 } })))
            .toMatchObject({ sentence: 'Alice deleted 12 messages from Bob across the server', details: ['From the last 1 day'] });
        expect(describeAuditEntry(e({ action: 'message.purge', target_username: null, target_channel_name: null, data_jsonb: { scope: 'server', window_seconds: 3600, deleted: 0, user_count: 30 } })))
            .toMatchObject({ sentence: 'Alice deleted 0 messages from 30 members across the server', details: ['From the last 1 hour'] });
        expect(describeAuditEntry(e({ action: 'message.delete', target_channel_name: 'general', data_jsonb: { message_id: 'm' } })).sentence)
            .toBe("Alice deleted Bob's message in #general");
        expect(describeAuditEntry(e({ action: 'report.resolve', data_jsonb: { status: 'dismissed', category: 'spam' } })))
            .toMatchObject({ sentence: 'Alice dismissed a report about Bob', details: ['Category: Spam'] });
        expect(describeAuditEntry(e({ action: 'invite.revoke', data_jsonb: { codes: ['a', 'b'], cause: 'ban' } })))
            .toMatchObject({ sentence: "Bob's invite links were revoked after they were banned", details: ['2 invite links revoked'] });
    });

    it('never throws on a thin or malformed payload', () => {
        for (const action of ['member.temp_ban', 'member.bulk_ban', 'message.purge', 'message.delete', 'report.resolve', 'invite.revoke']) {
            for (const data of [undefined, null, 'x', 5, [], { duration_seconds: 'abc', codes: 7, deleted: 'many' }]) {
                expect(() => describeAuditEntry(e({ action, data_jsonb: data as unknown }))).not.toThrow();
            }
        }
    });

    it('the filter offers every new action and no duplicates', () => {
        const values = AUDIT_FILTER_OPTIONS.map(o => o.value);
        for (const a of ['member.temp_ban', 'member.bulk_ban', 'message.delete', 'message.purge', 'report.resolve', 'invite.revoke']) expect(values).toContain(a);
        expect(new Set(values).size).toBe(values.length);
    });
});
