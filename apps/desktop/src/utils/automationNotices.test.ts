import { describe, expect, it, vi } from 'vitest';
import { BUILTIN_NOTICE_TEXT, NoticeDeduper, serverCardGate, buildNoticeVars, channelLabel, chooseTemplateId, noticeTitle, resolveNotice } from './automationNotices';
import type { AutomationNoticeDetail } from './modEvents';
import type { LoadTemplateResult } from './serverTemplates';

const SID = '11111111-1111-4111-8111-111111111111';
const detail = (over: Partial<AutomationNoticeDetail> = {}): AutomationNoticeDetail => ({
    server_id: SID, kind: 'welcome', template_id: 'tpl1', variant_template_ids: [], channel_id: null, automation_id: null, actor_user_id: null, role_id: null, ...over,
});
const noWait = async () => undefined;
const vars = { user: 'Wren', server: 'Game night', channel: '#general' };

describe('chooseTemplateId', () => {
    it('is null with nothing configured and the only id with one', () => {
        expect(chooseTemplateId(detail({ template_id: null }), 'u')).toBeNull();
        expect(chooseTemplateId(detail(), 'u')).toBe('tpl1');
    });
    it('gives a member the same wording every time and spreads members across wordings', () => {
        const d = detail({ template_id: 'a', variant_template_ids: ['b', 'c'] });
        expect(chooseTemplateId(d, 'user-1')).toBe(chooseTemplateId(d, 'user-1'));
        const seen = new Set(Array.from({ length: 60 }, (_, i) => chooseTemplateId(d, `user-${i}`)));
        expect(seen).toEqual(new Set(['a', 'b', 'c']));
    });
    it('does not count a repeated id twice', () => {
        expect(chooseTemplateId(detail({ template_id: 'a', variant_template_ids: ['a'] }), 'x')).toBe('a');
    });
});

describe('resolveNotice', () => {
    it('renders the moderator wording with names filled in', async () => {
        const load = vi.fn(async (): Promise<LoadTemplateResult> => ({ kind: 'ok', text: 'Hi {user}, welcome to {server}!' }));
        expect(await resolveNotice(detail(), 'u', vars, load, noWait)).toEqual({ title: 'Welcome', text: 'Hi Wren, welcome to Game night!', source: 'template' });
        expect(load).toHaveBeenCalledWith('tpl1', 'welcome');
    });
    it('retries an unavailable template once, then uses the default for the kind', async () => {
        const load = vi.fn(async (): Promise<LoadTemplateResult> => ({ kind: 'unavailable' }));
        const r = await resolveNotice(detail(), 'u', vars, load, noWait);
        expect(load).toHaveBeenCalledTimes(2);
        expect(r?.source).toBe('default');
        expect(r?.text).toBe('Welcome to Game night, Wren! Say hi in #general.');
    });
    it('succeeds on the retry', async () => {
        const load = vi.fn<() => Promise<LoadTemplateResult>>().mockResolvedValueOnce({ kind: 'unavailable' }).mockResolvedValueOnce({ kind: 'ok', text: 'Late but here, {user}' });
        expect((await resolveNotice(detail(), 'u', vars, load, noWait))?.text).toBe('Late but here, Wren');
    });
    it('never shows a template that failed verification', async () => {
        const load = async (): Promise<LoadTemplateResult> => ({ kind: 'mismatch' });
        const r = await resolveNotice(detail(), 'u', vars, load, noWait);
        expect(r?.source).toBe('default');
    });
    it('uses the default when no template is set, and shows nothing for a custom notice without wording', async () => {
        const load = vi.fn();
        expect((await resolveNotice(detail({ template_id: null, kind: 'level_up' }), 'u', { user: 'Wren', role: 'Regular' }, load, noWait))?.text).toBe('Nice one, Wren. You are now Regular.');
        expect(load).not.toHaveBeenCalled();
        expect(await resolveNotice(detail({ template_id: null, kind: 'custom' }), 'u', vars, load, noWait)).toBeNull();
    });
    it('knows the server\'s own built-in notice and does not read a policy message for it', async () => {
        const load = vi.fn();
        const r = await resolveNotice(detail({ kind: 'custom', template_id: 'activity_counting_on' }), 'u', vars, load, noWait);
        expect(load).not.toHaveBeenCalled();
        expect(r?.text).toContain('Game night');
        expect(BUILTIN_NOTICE_TEXT.activity_counting_on).toContain('{server}');
    });
    it('falls back to the neutral words for names it does not have, never "undefined"', async () => {
        const load = async (): Promise<LoadTemplateResult> => ({ kind: 'ok', text: '{user} in {channel} of {server} as {role} {nope}' });
        const r = await resolveNotice(detail(), 'u', {}, load, noWait);
        expect(r?.text).toBe('a new member in a channel of this server as a role {nope}');
    });
});

describe('NoticeDeduper and titles', () => {
    it('shows the same notice once per window and another one again', () => {
        const d = new NoticeDeduper(1000);
        expect(d.shouldShow(detail(), 0)).toBe(true);
        expect(d.shouldShow(detail(), 500)).toBe(false);
        expect(d.shouldShow(detail({ kind: 'level_up' }), 500)).toBe(true);
        expect(d.shouldShow(detail(), 1500)).toBe(true);
    });
    it('two DIFFERENT notices from one automation both show (another wording, kind or role), even moments apart', () => {
        const d = new NoticeDeduper();
        const base = { automation_id: 'auto-1', actor_user_id: 'u1' };
        expect(d.shouldShow(detail({ ...base, template_id: 'wordsA' }), 0)).toBe(true);
        expect(d.shouldShow(detail({ ...base, template_id: 'wordsB' }), 1000)).toBe(true);
        expect(d.shouldShow(detail({ ...base, template_id: null, variant_template_ids: ['v1', 'v2'] }), 1500)).toBe(true);
        expect(d.shouldShow(detail({ ...base, template_id: 'wordsA', role_id: 'r1' }), 1800)).toBe(true);
    });
    it('the same notice again 10 seconds later is a new one, but a duplicate delivery of one event is collapsed', () => {
        const d = new NoticeDeduper();
        const n = detail({ automation_id: 'auto-1', actor_user_id: 'u1', variant_template_ids: ['b', 'a'] });
        expect(d.shouldShow(n, 0)).toBe(true);
        expect(d.shouldShow({ ...n, variant_template_ids: ['a', 'b'] }, 200)).toBe(false);
        expect(d.shouldShow(n, 10_000)).toBe(true);
    });
    it('has a title for every kind and a neutral one for unknown kinds', () => {
        for (const k of ['welcome', 'level_up', 'role_added', 'call_ping', 'custom']) expect(noticeTitle(k)).toBeTruthy();
        expect(noticeTitle('weird')).toBe('From the server');
    });
    it('the server\'s level reads as the server\'s, never as the app\'s own "Level up"', () => {
        expect(noticeTitle('level_up', 'Cove')).toBe('New level in Cove');
        expect(noticeTitle('level_up')).toBe('New level in this server');
        expect(noticeTitle('level_up', '  ')).toBe('New level in this server');
        expect(noticeTitle('welcome', 'Cove')).toBe('Welcome');
    });
    it('a resolved level_up notice carries the server name in its title', async () => {
        const d = detail({ kind: 'level_up', template_id: null });
        const r = await resolveNotice(d, 'seed', { server: 'Cove', role: 'Regular', user: 'Riley' }, async () => ({ kind: 'missing' } as never), noWait);
        expect(r?.title).toBe('New level in Cove');
        expect(r?.title).not.toMatch(/^Level/);
    });
    it('the card gate is busy only while a card is being prepared, and releases once', () => {
        expect(serverCardGate.busy()).toBe(false);
        const a = serverCardGate.hold(), b = serverCardGate.hold();
        expect(serverCardGate.busy()).toBe(true);
        a(); a();
        expect(serverCardGate.busy()).toBe(true);
        b();
        expect(serverCardGate.busy()).toBe(false);
    });
});

// ── Fill-ins: every placeholder the builder offers ({user} {server} {channel} {role}) is filled for the notice kinds that carry it ──
describe('buildNoticeVars: who and what the notice is about', () => {
    const SAM = '44444444-4444-4444-8444-444444444444';
    const RILEY = '66666666-6666-4666-8666-666666666666';
    const sam = { id: SAM, username: 'Sam' };
    const noLoad = async (): Promise<LoadTemplateResult> => ({ kind: 'missing' } as never);
    const show = async (d: AutomationNoticeDetail, look: Parameters<typeof buildNoticeVars>[1]) => (await resolveNotice(d, SAM, buildNoticeVars(d, look), noLoad, noWait))?.text;

    it('{role}: "Level up" with the standard wording names the role (it used to say "a role")', async () => {
        const d = detail({ kind: 'level_up', template_id: null, role_id: '99999999-9999-4999-8999-999999999999', actor_user_id: SAM });
        expect(await show(d, { me: sam, roleName: 'Regular' })).toBe('Nice one, Sam. You are now Regular.');
    });
    it('{role}: the "you now have a role" notice names it too', async () => {
        expect(await show(detail({ kind: 'role_added', template_id: null }), { me: sam, serverName: 'Game night', roleName: 'Verified' })).toBe('You now have the Verified role in Game night.');
    });
    it('{user}: a call ping names the CALLER, not the person reading it', async () => {
        const d = detail({ kind: 'call_ping', template_id: null, actor_user_id: RILEY, channel_id: 'c1' });
        expect(await show(d, { me: sam, actorName: 'Riley', channel: { name: 'Lounge', kind: 'voice' } })).toBe('Riley started a call in Lounge.');
    });
    it('{user}: when the caller\'s name is not known the reader\'s own name is never used in its place', () => {
        const d = detail({ kind: 'call_ping', actor_user_id: RILEY });
        expect(buildNoticeVars(d, { me: sam }).user).toBeUndefined();
    });
    it('{user}: a welcome or level-up is about the reader (actor is the reader, or absent)', () => {
        expect(buildNoticeVars(detail({ actor_user_id: null }), { me: sam }).user).toBe('Sam');
        expect(buildNoticeVars(detail({ actor_user_id: SAM.toUpperCase() }), { me: sam }).user).toBe('Sam');
    });
    it('{channel}: text channels get a "#", voice rooms and Calls channels do not', () => {
        expect(channelLabel({ name: 'general', kind: 'text' })).toBe('#general');
        expect(channelLabel({ name: 'Lounge', kind: 'voice' })).toBe('Lounge');
        expect(channelLabel({ name: 'Calls', kind: 'huddle' })).toBe('Calls');
        expect(buildNoticeVars(detail(), { me: sam, channel: { name: 'general' } }).channel).toBe('#general');
    });
    it('{server}: filled from the server list', () => {
        expect(buildNoticeVars(detail(), { me: sam, serverName: 'Game night' }).server).toBe('Game night');
    });
    it('the welcome default fills user, server and channel together', async () => {
        expect(await show(detail({ template_id: null }), { me: sam, serverName: 'Game night', channel: { name: 'general', kind: 'text' } })).toBe('Welcome to Game night, Sam! Say hi in #general.');
    });
});

describe('a notice is never blank', () => {
    it('a stored template with no words falls back to the default for its kind, and shows nothing for a custom one', async () => {
        const blank = async (): Promise<LoadTemplateResult> => ({ kind: 'ok', text: '   ' });
        expect((await resolveNotice(detail(), 'u', vars, blank, noWait))?.source).toBe('default');
        expect(await resolveNotice(detail({ kind: 'custom' }), 'u', vars, blank, noWait)).toBeNull();
    });
    it('the check-in recipe\'s wording is built in, so the member sees words', async () => {
        const load = vi.fn();
        const r = await resolveNotice(detail({ kind: 'custom', template_id: 'check_in' }), 'u', { user: 'Sam', server: 'Game night' }, load, noWait);
        expect(load).not.toHaveBeenCalled();
        expect(r?.text.trim().length).toBeGreaterThan(20);
        expect(r?.text).toContain('Sam');
    });
});
