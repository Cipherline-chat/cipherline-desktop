// @vitest-environment jsdom
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
        matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
});
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push: () => undefined }) }));
import { LockdownPlanView, type PlanChoices } from './LockdownSheet';
import { LockdownStripView } from './LockdownStrip';
import { RaidAlertCard } from './LockdownDialogHost';
import { BanSyncListView } from '../safety/BanSyncPage';
import { LOCKDOWN_OPEN_EVENT, MOD_MODE_OPEN_EVENT, openLockdownDialog, openModMode } from './lockdownBus';
import { parseLockdownDetail } from './lockdownModStore';
import type { BanSyncView, LockdownPreview } from '../../../utils/lockdownPlan';

/** The lockdown dialog body, the chat strip, the raid card and the ban sync list, from server answers (markup only). */
const preview = (o: Partial<LockdownPreview> = {}): LockdownPreview => ({
    preset: { scope: 'both', exempt_role_ids: null, duration_minutes: null },
    can: { joins: true, chat: true, remember: true, auto: true },
    parts: { joins: { requested: true, allowed: true }, chat: { requested: true, allowed: true, available: true } },
    exempt: { role_ids: ['mod'], default_role_ids: ['mod'], roles: [
        { role_id: 'mod', name: 'Moderator', position: 10, moderation: true, administrator: false },
        { role_id: 'adm', name: 'Admin', position: 20, moderation: true, administrator: true },
        { role_id: 'vip', name: 'VIP', position: 5, moderation: false, administrator: false },
    ] },
    admins: [{ role_id: 'adm', name: 'Admin' }],
    chat: { channels_total: 3, locked: [{ channel_id: 'c1', name: 'general' }], skipped: [{ channel_id: 'c9', name: 'staff', reason: 'no_permission' }],
        locked_out: [{ channel_id: 'c2', channel_name: 'news', role_id: 'mod', role_name: 'Moderator', what: ['send messages'] }], member_allows: [], exempt_allows: 1, stripped_role_allows: 0 },
    lockdown_active: false,
    ...o,
});
const choices = (o: Partial<PlanChoices> = {}): PlanChoices => ({ scope: 'both', exemptRoleIds: ['mod'], durationId: 'none', joinMode: 'queue', quarantine: true, slowmode: true, remember: false, autoOnRaid: false, ...o });
const render = (p = preview(), c = choices()) => renderToStaticMarkup(h(LockdownPlanView, { preview: p, choices: c, onChange: () => undefined, onToggleAuto: () => undefined }));

describe('LockdownPlanView (the dialog body)', () => {
    it('offers the three scopes, exempt role chips (administrators always on, moderation roles marked), duration, the preview and the warnings', () => {
        const out = render();
        for (const t of ['Chat and joins', 'Chat only', 'Joins only', 'Who can still talk', 'No timer', 'What will change']) expect(out).toContain(t);
        expect(out).toMatch(/aria-pressed="true"[^>]*><svg[^>]*>.*?<span>Moderator<\/span>/s);
        expect(out).toMatch(/aria-pressed="true" aria-disabled="true"[^>]*title="Administrators can always post"/);
        expect(out).toContain('data-warning="admins"');
        expect(out).toContain('data-warning="lockedout-Moderator"');
        expect(out).toContain('data-warning="no-perm-channels"');
        expect(out).toContain('You can’t change #staff, so it stays open.');
        expect(out).toContain('Lock down automatically when a raid is detected');
    });

    it('a moderator who can only lock chat sees no scope picker, no join options, and the auto switch only for managers', () => {
        const out = render(preview({ can: { joins: false, chat: true, remember: false, auto: false } }), choices({ scope: 'chat' }));
        expect(out).toContain('data-testid="ld-scope-only"');
        expect(out).toContain('Chat only: it is the only part you have permission for.');
        expect(out).not.toContain('New joins wait for approval');
        expect(out).not.toContain('Lock down automatically');
    });

    it('joins only hides the exempt picker and the chat warnings', () => {
        const out = render(preview(), choices({ scope: 'joins' }));
        expect(out).not.toContain('data-testid="ld-exempt"');
        expect(out).not.toContain('data-warning=');
        expect(out).toContain('Invites pause');
    });

    it('custom exempt roles offer the way back to the defaults', () => {
        expect(render(preview(), choices({ exemptRoleIds: ['vip'] }))).toContain('Back to the moderation roles');
        expect(render()).not.toContain('Back to the moderation roles');
    });
});

describe('LockdownStripView (the red lockdown bar, owner 2026-12-01)', () => {
    const now = Date.parse('2026-11-28T17:00:00Z');
    it('moderators: what is locked, "Locked by <mod> at <time>", and End lockdown + Moderation always in sight', () => {
        const out = renderToStaticMarkup(h(LockdownStripView, { serverId: 's', serverName: 'Den', until: null, now,
            detail: { scope: { joins: true, chat: true }, started_by_name: 'kay', started_at: '2026-11-28T16:40:00Z', auto: false, chat_channels: 4, can_lift: true } }));
        expect(out).toContain('data-testid="lockdown-mod-banner"');
        expect(out).toContain('Chat and joins locked · 4 channels');
        expect(out).toMatch(/Locked by kay at [^<]+ · Ends when the moderators say/);
        expect(out).toContain('End lockdown');
        // One Moderation screen now (owner's UX round 2026-12-02, marks 30 / 38 / 39): the button opens it on its Live tab.
        expect(out).toContain('Moderation');
        expect(out).not.toContain('Lockdown mode');
    });
    it('moderators keep their bar even when their own message box says it (saidBelow is a member rule)', () => {
        const out = renderToStaticMarkup(h(LockdownStripView, { serverId: 's', serverName: 'Den', until: null, now, saidBelow: true,
            detail: { scope: { joins: true, chat: false }, staff_only: true, can_lift: true } }));
        expect(out).toContain('data-testid="lockdown-mod-banner"');
    });
    it('members: said ONCE (mark 29). When the message-box bar already says it (only staff can chat / paused), nothing up top', () => {
        const out = renderToStaticMarkup(h(LockdownStripView, { serverId: 's', serverName: 'Den', until: Date.parse('2026-11-28T17:40:00Z'), now, saidBelow: true,
            detail: { scope: { joins: true, chat: false }, staff_only: true } }));
        expect(out).toBe('');
    });
    it('moderators see the extras too: only staff can chat, the slow mode', () => {
        const out = renderToStaticMarkup(h(LockdownStripView, { serverId: 's', serverName: 'Den', until: null, now,
            detail: { scope: { joins: true, chat: false }, staff_only: true, slowmode_seconds: 30, can_lift: true } }));
        expect(out).toContain('Joins locked · Only staff can chat · 30 s slow mode');
    });
    it('members under a chat lock: the reason in plain words, never the moderator, no controls', () => {
        const out = renderToStaticMarkup(h(LockdownStripView, { serverId: 's', serverName: 'Den', until: null, now, detail: { scope: { joins: false, chat: true } } }));
        expect(out).toContain('Den is locked down');
        expect(out).toContain('Chat is paused until the moderators lift it. You can still read everything.');
        expect(out).not.toContain('Locked by');
        expect(out).not.toContain('End lockdown');
        expect(out).toContain('class="ld-bar"'); // the server reads red for everyone now (replaces SPEC's "Wait tone, never red")
    });
    it('members under "only staff can chat": says exactly that, and when it ends', () => {
        const out = renderToStaticMarkup(h(LockdownStripView, { serverId: 's', serverName: 'Den', until: Date.parse('2026-11-28T17:40:00Z'), now,
            detail: { scope: { joins: true, chat: false }, staff_only: true } }));
        expect(out).toContain('Only staff can chat right now.');
        expect(out).toContain('New members can’t join for now.');
        expect(out).toMatch(/Ends [^<]+/);
    });
    it('members of a joins-only lockdown with nothing else known: no new members, reading is fine', () => {
        const out = renderToStaticMarkup(h(LockdownStripView, { serverId: 's', serverName: 'Den', until: null, now, detail: null }));
        expect(out).toContain('New members can’t join for now. You can still read everything.');
    });
});

describe('RaidAlertCard', () => {
    it('offers Open Moderation and Lock down; once locked automatically, only Open Moderation', () => {
        const out = renderToStaticMarkup(h(RaidAlertCard, { serverName: 'Den', joins: 42, locked: false, onModMode: () => undefined, onLockdown: () => undefined, onDismiss: () => undefined }));
        expect(out).toContain('Raid detected in Den');
        expect(out).toContain('42 joins in the last minute');
        expect(out).toContain('Open Moderation');
        expect(out).toContain('Lock down');
        const auto = renderToStaticMarkup(h(RaidAlertCard, { serverName: 'Den', locked: true, onModMode: () => undefined, onDismiss: () => undefined }));
        expect(auto).toContain('locked down automatically with your saved settings');
        expect(auto).not.toContain('>Lock down<');
    });
});

describe('BanSyncListView', () => {
    const view = (o: Partial<BanSyncView> = {}): BanSyncView => ({
        enabled: true, share_reasons: false, can_toggle: true, window: '24h', sources_checked: 2, already_banned_here: 0, suggest: null,
        accounts: [
            { user_id: 'u1', username: 'spam', discriminator: '0001', account_age: 'under_1_day', member_here: true, moderator_here: false, latest_ban_at: '2026-11-28T10:00:00Z',
                sources: [{ server_id: 'a', server_name: 'Alpha', banned_at: '2026-11-28T10:00:00Z', banned_by: 'kay', reason: 'bot' }] },
            { user_id: 'u2', username: 'mod', discriminator: null, account_age: 'over_1_year', member_here: true, moderator_here: true, latest_ban_at: '2026-11-28T09:00:00Z',
                sources: [{ server_id: 'b', server_name: 'Bravo', banned_at: '2026-11-28T09:00:00Z', banned_by: null, reason: null }] },
        ],
        ...o,
    });
    it('shows the source server, who banned, when, the shared reason, the age bucket and "member here"; a moderator here is not selectable', () => {
        const out = renderToStaticMarkup(h(BanSyncListView, { view: view(), selected: new Set(['u1']), onToggle: () => undefined, now: Date.parse('2026-11-28T12:00:00Z') }));
        expect(out).toContain('spam#0001');
        expect(out).toContain('Account under a day old');
        expect(out).toContain('Member here');
        expect(out).toMatch(/Banned in Alpha by kay today at [^<]+: <q>bot<\/q>/);
        expect(out).toContain('Moderator here: skipped');
        expect((out.match(/class="clc/g) ?? []).length).toBe(1); // one checkbox: the moderator row has none
    });
    it('empty states say why', () => {
        expect(renderToStaticMarkup(h(BanSyncListView, { view: view({ accounts: [], sources_checked: 0 }), selected: new Set<string>(), onToggle: () => undefined, now: Date.now() })))
            .toContain('None of your other servers share bans with this one yet');
        expect(renderToStaticMarkup(h(BanSyncListView, { view: view({ accounts: [], already_banned_here: 2 }), selected: new Set<string>(), onToggle: () => undefined, now: Date.now() })))
            .toContain('No new bans in the last 24 hours across 2 of your other servers. 2 already banned here.');
    });
});

describe('stable entry points', () => {
    it('openLockdownDialog(serverId) dispatches the host event', () => {
        const seen: string[] = [];
        const h1 = (e: Event) => seen.push((e as CustomEvent<{ serverId: string }>).detail.serverId);
        window.addEventListener(LOCKDOWN_OPEN_EVENT, h1);
        openLockdownDialog('srv-1');
        openLockdownDialog('');
        window.removeEventListener(LOCKDOWN_OPEN_EVENT, h1);
        expect(seen).toEqual(['srv-1']);
    });
    it('openModMode reports whether a Mod mode host claimed it (so the caller can fall back)', () => {
        expect(openModMode('srv-1')).toBe(false);
        const claim = (e: Event) => { (e as CustomEvent<{ handled?: boolean }>).detail.handled = true; };
        window.addEventListener(MOD_MODE_OPEN_EVENT, claim);
        expect(openModMode('srv-1')).toBe(true);
        window.removeEventListener(MOD_MODE_OPEN_EVENT, claim);
    });
    it('parseLockdownDetail keeps ids / booleans and drops an inactive or malformed answer', () => {
        expect(parseLockdownDetail({ active: false })).toBeNull();
        expect(parseLockdownDetail({ active: true, scope: { joins: true, chat: false }, started_by_name: 'kay', can_lift: true, chat_channels: 3.7 }))
            .toEqual({ scope: { joins: true, chat: false }, started_by_name: 'kay', can_lift: true, chat_channels: 3 });
    });
});
