import { describe, expect, it } from 'vitest';
import {
    buildScopedLockdownBody, changeLines, durationIdFor, initialScope, liftSummary, lockedByText, preBanSummary, scopeNoun, scopeOptions,
    selectable, sourceLine, suggestText, warningLines, type BanSyncAccount, type LockdownPreview,
} from './lockdownPlan';

/** The lockdown dialog's words and the ban sync list's rules, pinned (UX only: the server decides every part). */
const base = (o: Partial<LockdownPreview> = {}): LockdownPreview => ({
    preset: { scope: 'both', exempt_role_ids: null, duration_minutes: null, auto_on_raid: false },
    can: { joins: true, chat: true, remember: true, auto: true },
    parts: { joins: { requested: true, allowed: true }, chat: { requested: true, allowed: true, available: true } },
    exempt: {
        role_ids: ['mod'], default_role_ids: ['mod'],
        roles: [
            { role_id: 'mod', name: 'Moderator', position: 10, moderation: true, administrator: false },
            { role_id: 'adm', name: 'Admin', position: 20, moderation: true, administrator: true },
            { role_id: 'vip', name: 'VIP', position: 5, moderation: false, administrator: false },
        ],
    },
    admins: [{ role_id: 'adm', name: 'Admin' }],
    chat: { channels_total: 5, locked: [{ channel_id: 'c1', name: 'general' }, { channel_id: 'c2', name: 'memes' }], skipped: [], locked_out: [], member_allows: [], exempt_allows: 2, stripped_role_allows: 0 },
    lockdown_active: false,
    ...o,
});

describe('scope options: only what the actor may run', () => {
    it('both rights: all three, "Chat and joins" first', () => {
        expect(scopeOptions({ joins: true, chat: true }).map(o => o.label)).toEqual(['Chat and joins', 'Chat only', 'Joins only']);
    });
    it('only MANAGE_MESSAGES: chat only; only KICK/BAN: joins only', () => {
        expect(scopeOptions({ joins: false, chat: true }).map(o => o.value)).toEqual(['chat']);
        expect(scopeOptions({ joins: true, chat: false }).map(o => o.value)).toEqual(['joins']);
    });
    it('the preset scope is used when allowed, else the widest allowed one', () => {
        expect(initialScope('chat', { joins: true, chat: true })).toBe('chat');
        expect(initialScope('both', { joins: true, chat: false })).toBe('joins');
        expect(initialScope(undefined, { joins: true, chat: true })).toBe('both');
    });
});

describe('request body', () => {
    it('chat only: no join options; default exempt roles are not sent (the server applies its default)', () => {
        expect(buildScopedLockdownBody({ scope: 'chat', exemptRoleIds: null, durationId: 'none', joinMode: 'queue', quarantine: true, slowmodeSeconds: 30, remember: false }))
            .toEqual({ scope: 'chat', duration_minutes: null });
    });
    it('both with custom exempt roles, a timer and "remember"', () => {
        expect(buildScopedLockdownBody({ scope: 'both', exemptRoleIds: ['vip'], durationId: '60', joinMode: 'pause', quarantine: false, slowmodeSeconds: 0, remember: true }))
            .toEqual({ scope: 'both', duration_minutes: 60, exempt_role_ids: ['vip'], join_mode: 'pause', quarantine_recent: false, slowmode_seconds: 0, remember: true });
    });
    it('no timer by default; preset minutes map back to a choice', () => {
        expect(durationIdFor(null)).toBe('none');
        expect(durationIdFor(360)).toBe('360');
        expect(durationIdFor(17)).toBe('none');
    });
});

describe('"What will change"', () => {
    it('chat and joins', () => {
        expect(changeLines(base(), 'both').map(l => l.text)).toEqual([
            '2 text channels lock: members can read but can’t send, react, attach files or mention everyone.',
            'Moderator can still talk.',
            'Invites pause, and new joins wait for a moderator (or are paused).',
        ]);
    });
    it('no exempt role says who still can', () => {
        const p = base({ exempt: { ...base().exempt, role_ids: [] } });
        expect(changeLines(p, 'chat').map(l => l.id)).toEqual(['chat', 'exempt']);
        expect(changeLines(p, 'chat')[1].text).toBe('No role is exempt: only administrators and the owner can still talk.');
    });
    it('nothing to lock is a warning, not a silent no-op', () => {
        const p = base({ chat: { ...base().chat!, locked: [] } });
        expect(changeLines(p, 'chat')[0]).toMatchObject({ id: 'chat-none', tone: 'warn' });
    });
});

describe('warnings', () => {
    it('administrators and the owner can still post', () => {
        expect(warningLines(base(), 'both').find(l => l.id === 'admins')?.text).toBe('The owner and Admin (administrators) can still post anywhere.');
    });
    it('an exempt role locked out (escalation guard) names the role and the channels', () => {
        const p = base({ chat: { ...base().chat!, locked_out: [
            { channel_id: 'c3', channel_name: 'news', role_id: 'mod', role_name: 'Moderator', what: ['send messages'] },
            { channel_id: 'c4', channel_name: 'rules', role_id: 'mod', role_name: 'Moderator', what: ['react'] },
        ] } });
        const w = warningLines(p, 'both').find(l => l.id === 'lockedout-Moderator')!;
        expect(w.tone).toBe('warn');
        expect(w.text).toContain('Moderator has no allow of its own in #news, #rules and would be locked out there too');
    });
    it('a part the actor lacks permission for is skipped and said so', () => {
        const ids = warningLines(base({ can: { joins: false, chat: true, remember: false, auto: false } }), 'both').map(l => l.id);
        expect(ids).toContain('no-joins');
        expect(warningLines(base({ can: { joins: true, chat: false, remember: true, auto: false }, chat: null }), 'both').map(l => l.id)).toEqual(['no-chat']);
    });
    it('channels that cannot be changed, channels already paused, member allows, chat not switched on yet', () => {
        const p = base({ chat: { ...base().chat!, skipped: [
            { channel_id: 'a', name: 'staff', reason: 'no_permission' }, { channel_id: 'b', name: 'b', reason: 'no_permission' },
            { channel_id: 'c', name: 'c', reason: 'no_permission' }, { channel_id: 'd', name: 'd', reason: 'no_permission' },
            { channel_id: 'e', name: 'events', reason: 'channel_locked' },
        ], member_allows: [{ channel_id: 'g', name: 'general' }] } });
        const by = Object.fromEntries(warningLines(p, 'chat').map(l => [l.id, l.text]));
        expect(by['no-perm-channels']).toBe('You can’t change #staff, #b, #c and 1 more, so they stay open.');
        expect(by['paused-channels']).toBe('#events is already paused by a moderator and is left as it is.');
        expect(by['member-allows']).toContain('#general');
        expect(warningLines(base({ parts: { ...base().parts, chat: { requested: true, allowed: true, available: false } }, chat: null }), 'both').map(l => l.id)).toEqual(['chat-unavailable']);
    });
    it('a channel the moderator cannot see is counted, never named', () => {
        const p = base({ chat: { ...base().chat!, hidden_skipped: 2 } });
        expect(warningLines(p, 'chat').find(l => l.id === 'hidden-channels')?.text).toBe('2 channels you can’t see stay as they are.');
        expect(liftSummary({ active: true, partial: true, remaining: { joins: false, chat_channels: [{ channel_id: 'x', name: null }] } }).text)
            .toBe('You lifted your part. Chat stays locked in 1 channel you can’t see (you don’t have permission there); another moderator can lift the rest.');
    });
    it('joins only shows no chat warnings', () => {
        expect(warningLines(base(), 'joins')).toEqual([]);
    });
});

describe('lift and banner words', () => {
    it('full lift', () => {
        expect(liftSummary({ active: false, partial: false })).toEqual({ done: true, text: 'Lockdown lifted. Everything is back the way it was.' });
    });
    it('partial lift says what remains', () => {
        const s = liftSummary({ active: true, partial: true, remaining: { joins: true, chat_channels: [{ channel_id: 'x', name: 'staff-news' }] } });
        expect(s.done).toBe(false);
        expect(s.text).toBe('You lifted your part. Chat stays locked in #staff-news and joins stay locked (you don’t have permission there); another moderator can lift the rest.');
    });
    it('"Locked by <mod> at <time>" and the automatic case', () => {
        expect(lockedByText('kay', '2026-11-28T16:40:00Z', false, () => '4:40 PM')).toBe('Locked by kay at 4:40 PM');
        expect(lockedByText(null, null, true, () => '')).toBe('Locked by raid protection');
        expect(scopeNoun({ joins: true, chat: true })).toBe('Chat and joins locked');
        expect(scopeNoun({ joins: false, chat: true })).toBe('Chat locked');
    });
});

describe('ban sync list rules', () => {
    const acc = (o: Partial<BanSyncAccount> = {}): BanSyncAccount => ({
        user_id: 'u1', username: 'spam', discriminator: '0001', account_age: 'under_1_day', member_here: false, moderator_here: false,
        sources: [{ server_id: 's', server_name: 'Alpha', banned_at: '2026-11-28T10:00:00Z', banned_by: 'kay', reason: null }], latest_ban_at: '2026-11-28T10:00:00Z', ...o,
    });
    it('a moderator here is never selectable', () => {
        expect(selectable(acc())).toBe(true);
        expect(selectable(acc({ moderator_here: true }))).toBe(false);
    });
    it('source line names the server, who and when', () => {
        expect(sourceLine(acc().sources[0], () => 'today at 10:00 AM')).toBe('Banned in Alpha by kay today at 10:00 AM');
        expect(sourceLine({ ...acc().sources[0], banned_by: null }, () => 'x')).toBe('Banned in Alpha x');
    });
    it('pre-ban summary and the suggestion', () => {
        expect(preBanSummary([{ user_id: 'a', status: 'banned' }, { user_id: 'b', status: 'moderator' }, { user_id: 'c', status: 'already_banned' }]))
            .toBe('1 account pre-banned, 1 already banned, 1 skipped (moderator here). Undo any of them from the mod log or the ban list.');
        expect(suggestText({ server_id: 's', server_name: 'Alpha', count: 4 })).toBe('Alpha banned 4 accounts today that aren’t banned here.');
    });
});
