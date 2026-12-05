import { describe, it, expect } from 'vitest';
import { describeAuditEntry, AUDIT_FILTER_OPTIONS, type AuditEntryLike } from './auditLog';

const e = (over: Partial<AuditEntryLike>): AuditEntryLike => ({
    id: 'e1', action: 'safety.update', actor_username: 'Alice', target_username: 'Bob', created_at: '2026-11-28T10:00:00.000Z', ...over,
});

describe('moderation phase 2 (protection) audit sentences', () => {
    it('a level change names both levels and which knobs moved', () => {
        const d = describeAuditEntry(e({ data_jsonb: { level_from: 'balanced', level_to: 'strict', changed: ['join.min_account_age_hours', 'invites'] } }));
        expect(d.sentence).toMatch(/Alice changed the protection level from Balanced to Strict/i);
        expect(d.details[0]).toBe('Changed: Minimum account age, Who can create invites');
    });
    it('trusted admins, the wizard and a plain edit each read sensibly', () => {
        expect(describeAuditEntry(e({ data_jsonb: { trusted_admins: 2, before: 0 } })).sentence).toBe('Alice set 2 trusted admins');
        expect(describeAuditEntry(e({ data_jsonb: { level_from: 'relaxed', level_to: 'relaxed', via: 'setup_wizard' } })).sentence).toBe('Alice ran the safety setup');
        expect(describeAuditEntry(e({ data_jsonb: { level_from: 'balanced', level_to: 'balanced', changed: ['raid.mode'] } })).sentence).toBe('Alice changed the safety settings');
    });
    it('lockdown start/end: an automatic one is authored by Raid protection, a manual one by the person', () => {
        const auto = describeAuditEntry(e({ action: 'lockdown.start', actor_username: null, actor_label: 'Raid protection', data_jsonb: { automatic: true, quarantined: 4 } }));
        expect(auto.sentence).toBe('Raid protection started a lockdown');
        expect(auto.details).toContain('4 new members made read-only');
        expect(describeAuditEntry(e({ action: 'lockdown.start', data_jsonb: {} })).sentence).toBe('Alice started a lockdown');
        expect(describeAuditEntry(e({ action: 'lockdown.end', data_jsonb: { automatic: true } })).sentence).toBe('The lockdown ended on its own');
        expect(describeAuditEntry(e({ action: 'lockdown.end', data_jsonb: {} })).sentence).toBe('Alice ended the lockdown');
    });
    it('raid.detected says how many joins and whether it locked down', () => {
        const d = describeAuditEntry(e({ action: 'raid.detected', actor_username: null, data_jsonb: { joins_last_minute: 31, action: 'lockdown' } }));
        expect(d.sentence).toBe('Raid protection noticed a flood of joins and locked the server down');
        expect(d.details).toEqual(['31 joins in a minute']);
    });
    it('anti-nuke trip: who, what, the numbers, and what was removed', () => {
        const d = describeAuditEntry(e({ action: 'antinuke.trip', actor_username: null, data_jsonb: { action: 'channel_delete', budget: 3, observed: 4, blocked: true, stripped_roles: 2 } }));
        expect(d.sentence).toBe('Rogue-moderator protection stopped Bob');
        expect(d.tone).toBe('danger');
        expect(d.details.join(' ')).toMatch(/over the limit for deleting channels \(4 in ten minutes, limit 3\)/);
        expect(d.details).toContain('2 powerful roles removed');
        expect(describeAuditEntry(e({ action: 'antinuke.trip', data_jsonb: { blocked: false } })).sentence).toBe('Rogue-moderator protection reported Bob');
        expect(describeAuditEntry(e({ action: 'antinuke.restore', data_jsonb: { roles_returned: 1 } })).sentence).toBe('Alice unfroze Bob');
    });
    it('snapshots, channel restore and the join queue', () => {
        expect(describeAuditEntry(e({ action: 'snapshot.create' })).sentence).toBe('Alice saved a server snapshot');
        const r = describeAuditEntry(e({ action: 'snapshot.restore', data_jsonb: { channels_restored: 2, roles_restored: 1, values_reset: 3 } }));
        expect(r.sentence).toBe('Alice restored a server snapshot');
        expect(r.details).toEqual(['2 channels brought back', '1 roles brought back', '3 things reset']);
        expect(describeAuditEntry(e({ action: 'channel.restore', target_channel_name: 'general' })).sentence).toBe('Alice restored the deleted channel #general');
        expect(describeAuditEntry(e({ action: 'join.approve', data_jsonb: { bulk: true } })).sentence).toBe('Alice let Bob in (approve all)');
        expect(describeAuditEntry(e({ action: 'join.deny', data_jsonb: {} })).sentence).toBe("Alice declined Bob's request to join");
        expect(describeAuditEntry(e({ action: 'member.release' })).sentence).toBe('Alice released Bob from the lockdown');
    });
    it('every safety knob is named in the Safety tab\'s words, never as a raw settings path', () => {
        const d = describeAuditEntry(e({ data_jsonb: { level_from: 'balanced', level_to: 'strict', changed: ['raid.joins_per_minute', 'antinuke.budgets.channel_delete', 'dm.pause_in_lockdown', 'future.thing_x'] } }));
        expect(d.details[0]).toBe('Changed: Joins per minute that count as a raid, Limit for deleting channels, Pause friend requests in a lockdown, Thing x');
        expect(d.details.join(' ')).not.toMatch(/\w\.\w/);
    });
    it('a lockdown end time is shown in local time, not a UTC string', () => {
        const d = describeAuditEntry(e({ action: 'lockdown.start', data_jsonb: { until: '2026-11-28T10:00:00.000Z' } }));
        expect(d.details[0]).toMatch(/^Until /);
        expect(d.details[0]).not.toMatch(/GMT/);
    });
    it('never throws on a thin or odd payload, and the new actions are filterable', () => {
        for (const a of ['safety.update', 'lockdown.start', 'raid.detected', 'antinuke.trip', 'snapshot.restore']) {
            expect(() => describeAuditEntry(e({ action: a, data_jsonb: null }))).not.toThrow();
            expect(() => describeAuditEntry(e({ action: a, data_jsonb: 'garbage' as never }))).not.toThrow();
        }
        const values = AUDIT_FILTER_OPTIONS.flatMap((g: { value?: string; options?: Array<{ value: string }> }) => (g.options ? g.options.map(o => o.value) : [g.value]));
        for (const a of ['safety.update', 'lockdown.start', 'lockdown.end', 'raid.detected', 'antinuke.trip', 'snapshot.restore', 'join.approve']) expect(values).toContain(a);
    });
});
