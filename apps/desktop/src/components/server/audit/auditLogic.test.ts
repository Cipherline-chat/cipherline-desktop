import { describe, it, expect } from 'vitest';
import { Permissions } from '@cipherline/shared';
import { coalesce, burstPhrase, canCoalesce, BURST_GAP_MS } from './auditCoalesce';
import { segmentSentence, entitiesOf, highlight, reasonOf, searchWords } from './auditSentence';
import { diffRows, formatDiffValue, linkedRefs, undoOffer, CHANNEL_RESTORE_DAYS } from './auditDetail';
import type { AuditRow } from './auditModel';

const T0 = new Date(2026, 10, 27, 14, 0, 0).getTime();
const row = (id: string, action: string, over: Partial<AuditRow> = {}, ageSec = 0): AuditRow => ({
    id, action, actor_user_id: 'u-priya', actor_username: 'Priya', actor_label: null, target_user_id: null, target_username: null,
    created_at: new Date(T0 - ageSec * 1000).toISOString(), data_jsonb: {}, ...over,
});

describe('coalesce (SPEC 4.2)', () => {
    it('merges consecutive same-actor same-action entries under 3 minutes apart into one burst, newest first', () => {
        const rows = [row('a', 'message.delete', {}, 0), row('b', 'message.delete', {}, 60), row('c', 'message.delete', {}, 150)];
        const out = coalesce(rows);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ kind: 'burst' });
        expect((out[0] as { entries: AuditRow[] }).entries.map(e => e.id)).toEqual(['a', 'b', 'c']);
    });

    it('the gap is measured between NEIGHBOURS, so a long steady burst stays one row', () => {
        const rows = Array.from({ length: 10 }, (_, i) => row(`r${i}`, 'channel.delete', {}, i * 150));
        expect(coalesce(rows)).toHaveLength(1);
    });

    it('3 minutes exactly splits (strictly less than)', () => {
        const rows = [row('a', 'message.delete', {}, 0), row('b', 'message.delete', {}, BURST_GAP_MS / 1000)];
        expect(coalesce(rows).map(i => i.kind)).toEqual(['row', 'row']);
    });

    it('a different actor or a different action breaks the run', () => {
        const rows = [row('a', 'message.delete'), row('b', 'message.delete', { actor_user_id: 'u-kenji', actor_username: 'Kenji' }, 10), row('c', 'member.kick', {}, 20)];
        expect(coalesce(rows).map(i => i.kind)).toEqual(['row', 'row', 'row']);
    });

    it('a single entry stays a row; an interrupted run makes two bursts', () => {
        expect(coalesce([row('a', 'member.ban')]).map(i => i.kind)).toEqual(['row']);
        const rows = [row('a', 'message.delete', {}, 0), row('b', 'message.delete', {}, 30), row('x', 'member.kick', {}, 60), row('c', 'message.delete', {}, 90), row('d', 'message.delete', {}, 120)];
        expect(coalesce(rows).map(i => i.kind)).toEqual(['burst', 'row', 'burst']);
    });

    it('never coalesces settings changes, safety actions or rows with no known actor', () => {
        expect(canCoalesce(row('a', 'role.update', { data_jsonb: { before: { name: 'a' }, after: { name: 'b' } } }))).toBe(false);
        expect(canCoalesce(row('a', 'safety.update'))).toBe(false);
        expect(canCoalesce(row('a', 'member.ban', { actor_user_id: null, actor_label: null }))).toBe(false);
        expect(canCoalesce(row('a', 'member.ban', { actor_user_id: null, actor_label: 'Raid protection' }))).toBe(true);
    });

    it('a burst split by a page boundary merges once the next page arrives', () => {
        const page1 = [row('a', 'message.delete', {}, 0), row('b', 'message.delete', {}, 20)];
        const page2 = [row('c', 'message.delete', {}, 40), row('d', 'message.delete', {}, 60)];
        expect(coalesce(page1)).toHaveLength(1);
        const merged = coalesce([...page1, ...page2]);
        expect(merged).toHaveLength(1);
        expect((merged[0] as { entries: AuditRow[] }).entries).toHaveLength(4);
    });

    it('words the burst: counts, common target, channel and role', () => {
        const del = Array.from({ length: 42 }, (_, i) => row(`m${i}`, 'message.delete', { target_username: 'zed.zip', target_channel_name: 'memes' }, i));
        expect(burstPhrase(del)).toBe('deleted 42 messages from zed.zip in #memes');
        const mixed = [row('a', 'message.delete', { target_username: 'a' }), row('b', 'message.delete', { target_username: 'b' }, 5)];
        expect(burstPhrase(mixed)).toBe('deleted 2 messages');
        const roles = [row('a', 'member.role_added', { target_role_name: 'Regular' }), row('b', 'member.role_added', { target_role_name: 'Regular' }, 5)];
        expect(burstPhrase(roles)).toBe('gave 2 members the Regular role');
        expect(burstPhrase([row('a', 'weird.thing'), row('b', 'weird.thing', {}, 5)])).toContain('(2 times)');
    });
});

describe('segmentSentence / highlight', () => {
    it('tints the actor and member, bolds channels, roles and quoted names; leaves the rest plain', () => {
        const e = row('a', 'member.ban', { actor_username: 'Elena', target_username: 'Sam', target_user_id: 'u-sam', target_channel_name: 'general', target_role_name: 'Moderator' });
        const segs = segmentSentence('Elena banned Sam in #general and removed the "Late Night" Moderator role', entitiesOf(e));
        expect(segs.filter(s => s.kind !== 'plain').map(s => [s.text, s.kind])).toEqual([
            ['Elena', 'actor'], ['Sam', 'member'], ['#general', 'channel'], ['"Late Night"', 'strong'], ['Moderator', 'role'],
        ]);
        expect(segs.map(s => s.text).join('')).toBe('Elena banned Sam in #general and removed the "Late Night" Moderator role');
        expect(segs.find(s => s.kind === 'member')!.userId).toBe('u-sam');
    });

    it('matches on word boundaries only ("Jun" is not inside "June")', () => {
        const segs = segmentSentence('Jun joined in June', [{ text: 'Jun', kind: 'member' }]);
        expect(segs.filter(s => s.kind === 'member')).toHaveLength(1);
    });

    it('never throws on an empty sentence or no entities', () => {
        expect(segmentSentence('', [])).toEqual([{ text: '', kind: 'plain' }]);
        expect(segmentSentence('hello', [])).toEqual([{ text: 'hello', kind: 'plain' }]);
    });

    it('extracts the reason', () => {
        expect(reasonOf(row('a', 'member.ban', { data_jsonb: { reason: '  spam ' } }))).toBe('spam');
        expect(reasonOf(row('a', 'member.ban', { data_jsonb: { reason: 5 } }))).toBeNull();
        expect(reasonOf(row('a', 'member.ban', { data_jsonb: null }))).toBeNull();
    });

    it('highlights every search word, case-insensitively, without overlap', () => {
        expect(highlight('Wren was banned by wREN', ['wren'])).toEqual([
            { text: 'Wren', hit: true }, { text: ' was banned by ', hit: false }, { text: 'wREN', hit: true },
        ]);
        expect(highlight('invite links', ['invite', 'invi'])).toEqual([{ text: 'invite', hit: true }, { text: ' links', hit: false }]);
        expect(highlight('nothing', [])).toEqual([{ text: 'nothing', hit: false }]);
        expect(highlight('', ['x'])).toEqual([{ text: '', hit: false }]);
    });

    it('searchWords splits and caps at five', () => {
        expect(searchWords('  A  b c d e f ')).toEqual(['a', 'b', 'c', 'd', 'e']);
    });
});

describe('detail: diff, linked, undo', () => {
    it('builds Setting / Before / After rows only for what changed', () => {
        const e = row('a', 'channel.update', { data_jsonb: { before: { slowmode_seconds: 0, topic: 'x', nsfw: false }, after: { slowmode_seconds: 30, topic: 'x', nsfw: true } } });
        expect(diffRows(e)).toEqual([
            { label: 'Slowmode seconds', before: '0', after: '30' },
            { label: 'Nsfw', before: 'Off', after: 'On' },
        ]);
    });
    it('a protection-level change shows the level first; permissions show added and removed', () => {
        const e = row('a', 'safety.update', { data_jsonb: { level_from: 'balanced', level_to: 'strict' } });
        expect(diffRows(e)[0]).toEqual({ label: 'Protection level', before: 'Balanced', after: 'Strict' });
        const p = row('b', 'role.update', { data_jsonb: { permissions: { added: ['KICK_MEMBERS'], removed: ['MANAGE_ROLES'] } } });
        expect(diffRows(p)).toEqual([{ label: 'Permissions', before: 'Removed: MANAGE_ROLES', after: 'Added: KICK_MEMBERS' }]);
    });
    it('formats values for people', () => {
        expect(formatDiffValue(null)).toBe('None');
        expect(formatDiffValue(true)).toBe('On');
        expect(formatDiffValue([])).toBe('None');
        expect(formatDiffValue(['a', 'b'])).toBe('a, b');
        expect(formatDiffValue('x'.repeat(200))).toHaveLength(80);
        expect(diffRows(row('z', 'member.join'))).toEqual([]);
    });
    it('links case and report numbers', () => {
        expect(linkedRefs(row('a', 'member.mute', { data_jsonb: { case_number: 58 } }))).toEqual([{ kind: 'case', label: 'Case #58', q: '58', n: 58 }]);
        expect(linkedRefs(row('a', 'member.mute'))).toEqual([]);
    });

    const ALL = (1n << 40n) - 1n;
    const NOW = new Date(T0 + 1000);
    it('offers undo for unban, end timeout, restore channel (7 days), previous protection level', () => {
        expect(undoOffer(row('a', 'member.ban', { target_user_id: 'u-sam', target_username: 'Sam' }), ALL, false, NOW)).toMatchObject({ kind: 'unban', label: 'Unban Sam', userId: 'u-sam' });
        expect(undoOffer(row('a', 'member.temp_ban', { target_user_id: 'u-sam', target_username: 'Sam' }), ALL, false, NOW)?.kind).toBe('unban');
        expect(undoOffer(row('a', 'member.mute', { target_user_id: 'u-sam', data_jsonb: { until: new Date(T0 + 600_000).toISOString() } }), ALL, false, NOW)?.kind).toBe('untimeout');
        expect(undoOffer(row('a', 'channel.delete', { target_channel_name: 'old-memes' }), ALL, false, NOW)).toMatchObject({ kind: 'restore_channel', label: 'Restore #old-memes' });
        expect(undoOffer(row('a', 'safety.update', { data_jsonb: { level_from: 'balanced', level_to: 'strict' } }), ALL, false, NOW)).toMatchObject({ kind: 'safety_level', label: 'Go back to Balanced', level: 'balanced' });
    });
    it('never offers undo for a kick, purge, message delete, bulk ban or ownership transfer', () => {
        for (const a of ['member.kick', 'message.purge', 'message.delete', 'member.bulk_ban', 'server.transfer_ownership', 'role.delete']) {
            expect(undoOffer(row('a', a, { target_user_id: 'u' }), ALL, true, NOW)).toBeNull();
        }
        expect(undoOffer(row('a', 'member.ban', { target_user_id: 'u', data_jsonb: { bulk: true } }), ALL, true, NOW)).toBeNull();
    });
    it('only when the viewer holds the permission for the inverse action (owner and admin pass)', () => {
        const ban = row('a', 'member.ban', { target_user_id: 'u-sam', target_username: 'Sam' });
        expect(undoOffer(ban, 0n, false, NOW)).toBeNull();
        expect(undoOffer(ban, Permissions.BAN_MEMBERS, false, NOW)?.kind).toBe('unban');
        expect(undoOffer(ban, Permissions.MUTE_MEMBERS, false, NOW)).toBeNull();
        expect(undoOffer(ban, 0n, true, NOW)?.kind).toBe('unban');
        expect(undoOffer(ban, Permissions.ADMINISTRATOR, false, NOW)?.kind).toBe('unban');
    });
    it('an expired timeout and a channel deleted over 7 days ago are no longer undoable', () => {
        expect(undoOffer(row('a', 'member.mute', { target_user_id: 'u', data_jsonb: { until: new Date(T0 - 1000).toISOString() } }), ALL, true, NOW)).toBeNull();
        const old = row('a', 'channel.delete', { target_channel_name: 'x' }, (CHANNEL_RESTORE_DAYS * 86400) + 5);
        expect(undoOffer(old, ALL, true, NOW)).toBeNull();
    });
});
