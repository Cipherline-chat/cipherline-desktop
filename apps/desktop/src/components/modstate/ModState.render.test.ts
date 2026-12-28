// @vitest-environment jsdom
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
});
import {
    ComposerStateBar, JoinStateCard, LockdownBanner, RemovedServerPage, RulesGateCard, RulesGateLine, SendRing, SlowmodeHint, TimelineNotices, AppealButton, BlockedHint,
} from './MemberStateViews';
import { ModStateLeft, ModStateNotice } from './ModState';
import { joinView } from '../../utils/modState/joinStates';
import type { TimelineNotice } from '../../utils/modState/memberStateStore';

/**
 * Presentational contract of the member family (SPEC 9.1 Accessibility + Visual language): every container announces itself politely,
 * ticking text is a silent timer, nothing uses the Flash tone, and the words match the spec. Server-rendered markup (no DOM needed).
 */
const NOW = Date.now();
const MIN = 60_000;
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const timeout = { kind: 'timeout' as const, until: NOW + 39 * MIN, reasonPublic: 'Spam', caseNumber: 58, appealable: false };

describe('ComposerStateBar', () => {
    it('timeout: status role, the headline, the end, a silent timer, "You can still read, listen and delete your own messages."', () => {
        const out = html(h(ComposerStateBar, { state: timeout, channelName: 'general', actions: { onRules: () => undefined }, totalMs: 60 * MIN }));
        expect(out).toContain('role="status"');
        expect(out).toContain('You’re in a timeout');
        expect(out).toContain('role="timer"');
        expect(out).toContain('aria-live="off"');
        expect(out).toContain('You can still read, listen and delete your own messages.');
        expect(out).toContain('Rules');
        expect(out).toContain('ms-ring'); // the draining ring is present, and decorative
        expect(out).toMatch(/ms-ring[^>]*aria-hidden="true"/);
    });
    it('timeout: the bar carries the moderators\' reason now that it is the only place the timeout is said (mark 25); no reason, no line', () => {
        const out = html(h(ComposerStateBar, { state: timeout, channelName: 'general', actions: {} }));
        expect(out).toContain('data-testid="ms-bar-reason"');
        expect(out).toContain('Reason from the moderators: Spam');
        expect(html(h(ComposerStateBar, { state: { ...timeout, reasonPublic: null }, channelName: 'general', actions: {} }))).not.toContain('ms-bar-reason');
    });
    it('without a known length there is no ring (never a fake one)', () => {
        expect(html(h(ComposerStateBar, { state: timeout, channelName: 'general', actions: {} }))).not.toContain('ms-ring');
    });
    it('hold: generic copy, no end time, no reason, no timer', () => {
        const out = html(h(ComposerStateBar, { state: { kind: 'hold', hold: 'hold', until: null }, channelName: 'general', actions: { onRules: () => undefined } }));
        expect(out).toContain('You’re on hold for now');
        expect(out).toContain('Posting and speaking open once a moderator has had a look.');
        expect(out).not.toContain('role="timer"');
        expect(out).not.toMatch(/trap|until|reason/i);
    });
    it('lockdown hold: names the lockdown and its end', () => {
        const out = html(h(ComposerStateBar, { state: { kind: 'hold', hold: 'quarantine', until: NOW + 29 * MIN }, channelName: 'general', actions: {} }));
        expect(out).toContain('You’re on hold during the lockdown');
        expect(out).toContain('at the latest');
    });
    it('paused channel: names the channel and quotes the moderators\' note', () => {
        const out = html(h(ComposerStateBar, { state: { kind: 'paused', until: NOW + 22 * MIN, note: 'Cooling down' }, channelName: 'general', actions: {} }));
        expect(out).toContain('#general is paused for now');
        expect(out).toContain('Other channels are open.');
        expect(out).toContain('Cooling down');
    });
    it('update: Info tone with an "Update now" primary, reading and other channels still work', () => {
        const out = html(h(ComposerStateBar, { state: { kind: 'update' }, channelName: 'general', actions: { onUpdate: () => undefined } }));
        expect(out).toContain('Update Cipherline to chat here');
        expect(out).toContain('data-tone="info"');
        expect(out).toContain('Update now');
        expect(out).toContain('every other channel, work as usual');
    });
    it('"Appeal…" is offered only when the server says the case is appealable AND we know which case it is', () => {
        expect(html(h(ComposerStateBar, { state: timeout, channelName: 'general', actions: {} }))).not.toMatch(/Appeal/);
        expect(html(h(AppealButton, { appealable: true, serverId: 's', serverName: 'Game night', caseNumber: 58 }))).toContain('Appeal…');
        expect(html(h(AppealButton, { appealable: true }))).toBe('');
        expect(html(h(AppealButton, { appealable: false, serverId: 's', caseNumber: 58 }))).toBe('');
        expect(html(h(AppealButton, { appealable: true, serverId: 's', caseNumber: 58 }))).not.toContain('coming soon');
    });
    it('a timeout bar carries the Appeal button when its case is appealable', () => {
        const out = html(h(ComposerStateBar, { state: { ...timeout, appealable: true, caseNumber: 58 }, channelName: 'general', actions: {}, serverId: 's', serverName: 'Game night' }));
        expect(out).toContain('Appeal…');
    });
});

describe('hints', () => {
    it('slowmode: polite status, the lead, a silent timer, and "Your message stays here."', () => {
        const out = html(h(SlowmodeHint, { channelName: 'general', leftMs: 12_000 }));
        expect(out).toContain('aria-live="polite"');
        expect(out).toContain('Slowmode is on in #general.');
        expect(out).toContain('role="timer"');
        expect(out).toContain('12 s');
        expect(out).toContain('Your message stays here.');
    });
    it('send ring: the number is text, the ring is decorative', () => {
        const out = html(h(SendRing, { leftMs: 12_000, totalMs: 30_000 }));
        expect(out).toContain('Send available in 12 seconds');
        expect(out).toContain('<b>12</b>');
        expect(out).toMatch(/<svg[^>]*aria-hidden="true"/);
    });
    it('blocked draft: the rule sentence and that the message stays', () => {
        const out = html(h(BlockedHint, { text: 'Invite links aren’t allowed in #general.' }));
        expect(out).toContain('Invite links aren’t allowed in #general.');
        expect(out).toContain('Your message stays here.');
    });
});

describe('RulesGateCard', () => {
    const rules = [{ title: 'Be kind', detail: 'No harassment.' }];
    it('first time: "Before you chat in X", one primary', () => {
        const out = html(h(RulesGateCard, { serverName: 'Game night', rules, changed: false, busy: false, error: null, onAccept: () => undefined }));
        expect(out).toContain('Before you chat in Game night');
        expect(out).toContain('I’ll follow these rules');
        expect(out).toContain('role="region"');
        expect(out).toContain('Be kind');
        // Screen 09: the footer says what agreeing changes.
        expect(out).toContain('You can read without agreeing. Agreeing lets you chat.');
        expect(out).not.toContain('Reading never needs this.');
    });
    it('changed rules say so', () => {
        const out = html(h(RulesGateCard, { serverName: 'Game night', rules, changed: true, busy: false, error: null, onAccept: () => undefined }));
        expect(out).toContain('Game night updated its rules');
        expect(out).toContain('Accept the new rules');
    });
});

describe('RulesGateLine (screen 08: one line in the message box\'s place)', () => {
    it('one line and one button, no rules text', () => {
        const out = html(h(RulesGateLine, { changed: false, onOpen: () => undefined }));
        expect(out).toContain('data-testid="ms-rules-gate-line"');
        expect(out).toContain('Agree to the server’s rules to chat here.');
        expect(out).toContain('Read the rules');
        expect(out).not.toContain('I’ll follow these rules');
        expect((out.match(/<button/g) ?? []).length).toBe(1);
    });
    it('changed rules say so', () => {
        expect(html(h(RulesGateLine, { changed: true, onOpen: () => undefined }))).toContain('The rules changed. Agree to the new ones to keep chatting.');
    });
});

describe('TimelineNotices', () => {
    const base: TimelineNotice = { id: 'a', serverId: 's', serverName: 'Game night', kind: 'timeout_start', at: NOW, until: NOW + 39 * MIN, reasonPublic: 'Spam', caseNumber: 58 };
    it('timeout start: private, quotes the reason under its label, offers the rules, can be dismissed', () => {
        const out = html(h(TimelineNotices, { notices: [base], onDismiss: () => undefined, onRules: () => undefined }));
        expect(out).toContain('Only you can see this');
        expect(out).toContain('Reason from the moderators');
        expect(out).toContain('Spam');
        expect(out).toContain('Read the rules');
        expect(out).toContain('aria-label="Dismiss"');
    });
    it('no reason: the reason block is omitted, never "No reason given"', () => {
        const out = html(h(TimelineNotices, { notices: [{ ...base, reasonPublic: null }], onDismiss: () => undefined }));
        expect(out).not.toContain('Reason from the moderators');
        expect(out).not.toMatch(/no reason/i);
    });
    it('timeout end: Info tone, "You can chat again"', () => {
        const out = html(h(TimelineNotices, { notices: [{ ...base, kind: 'timeout_end', until: null }], onDismiss: () => undefined }));
        expect(out).toContain('You can chat again');
        expect(out).toContain('data-tone="info"');
    });
    it('warning: reason, ladder dots and the heads-up, when it stops counting, "Got it"', () => {
        const w: TimelineNotice = { ...base, kind: 'warn', until: null, warn: { open: 2, nextRemaining: 1, nextAction: 'timeout', withinDays: 30, expiresAt: NOW + 30 * 86_400_000 } };
        const out = html(h(TimelineNotices, { notices: [w], onDismiss: () => undefined }));
        expect(out).toContain('A warning from Game night’s moderators');
        expect(out).toContain('<strong>2nd warning</strong>');
        expect(out).toContain('<strong>One more means</strong>');
        expect(out).toContain('This warning stops counting on');
        expect(out).toContain('Case #58.');
        expect(out).toContain('Got it');
        expect(out).toMatch(/ms-steps[^>]*aria-hidden="true"/);
    });
    it('a hidden ladder: no heads-up, no dots', () => {
        const w: TimelineNotice = { ...base, kind: 'warn', until: null, warn: { open: 1, nextRemaining: null, nextAction: null, withinDays: 0, expiresAt: null } };
        const out = html(h(TimelineNotices, { notices: [w], onDismiss: () => undefined }));
        expect(out).not.toContain('ms-steps');
        expect(out).not.toContain('One more');
    });
    it('hold: generic, no reason', () => {
        const out = html(h(TimelineNotices, { notices: [{ ...base, kind: 'hold', until: null, reasonPublic: null, caseNumber: null }], onDismiss: () => undefined }));
        expect(out).toContain('You’re on hold in Game night');
        expect(out).not.toContain('Reason from the moderators');
    });
    it('my removed messages: one private line, only-you', () => {
        const out = html(h(TimelineNotices, { notices: [{ ...base, kind: 'removed', until: null, reasonPublic: null, caseNumber: null, removed: { count: 3, channelId: 'c', channelName: 'general' } }], onDismiss: () => undefined }));
        expect(out).toContain('3 of your messages in #general were removed by this server’s moderators');
        expect(out).toContain('Only you see this');
    });
    it('nothing to show renders nothing', () => { expect(html(h(TimelineNotices, { notices: [], onDismiss: () => undefined }))).toBe(''); });
});

describe('RemovedServerPage', () => {
    const base = { serverId: 's', serverName: 'Game night', reasonPublic: 'Invite links', expiresAt: null, caseNumber: 60, appealable: false, at: NOW - MIN, wasOpen: true };
    it('kicked: what happened, that they can come back, what rejoining means, one primary to Home', () => {
        const out = html(h(RemovedServerPage, { info: { ...base, action: 'kick' }, onHome: () => undefined, now: NOW }));
        expect(out).toContain('You were removed from Game night');
        expect(out).toContain('You can come back any time someone sends you a new invite.');
        expect(out).toContain('A time-out that is still running carries on');
        expect(out).toContain('Go to Home');
        expect(out).toContain('data-tone="closed"');
        expect(out).toContain('Only you see this');
    });
    it('banned temporarily: the length and the end', () => {
        const out = html(h(RemovedServerPage, { info: { ...base, action: 'ban', expiresAt: NOW + 7 * 86_400_000 }, onHome: () => undefined, now: NOW }));
        expect(out).toContain('You’re banned from Game night for 7 days');
        expect(out).toContain('After that, you can rejoin with an invite.');
    });
    it('banned for good: says it does not end on its own', () => {
        const out = html(h(RemovedServerPage, { info: { ...base, action: 'ban' }, onHome: () => undefined, now: NOW }));
        expect(out).toContain('You’re banned from Game night');
        expect(out).toContain('This ban doesn’t end on its own.');
        expect(out).toContain('Doesn’t end on its own');
    });
    it('a banned member who can appeal gets the Appeal button and the lead that says so; a kick never does', () => {
        const ban = html(h(RemovedServerPage, { info: { ...base, action: 'ban', appealable: true }, onHome: () => undefined, now: NOW }));
        expect(ban).toContain('Appeal…');
        expect(ban).toContain('you can ask the moderators to look again');
        const kick = html(h(RemovedServerPage, { info: { ...base, action: 'kick', appealable: true }, onHome: () => undefined, now: NOW }));
        expect(kick).not.toContain('Appeal…');
        expect(html(h(RemovedServerPage, { info: { ...base, action: 'ban', appealable: false }, onHome: () => undefined, now: NOW }))).not.toContain('Appeal…');
    });
    it('no reason given is stated once, in the facts', () => {
        const out = html(h(RemovedServerPage, { info: { ...base, action: 'kick', reasonPublic: null }, onHome: () => undefined, now: NOW }));
        expect(out).toContain('No reason was given');
    });
});

describe('join states, lockdown banner, primitives', () => {
    it('every refusal renders as a polite status with its code', () => {
        const v = joinView({ code: 'JOIN_CHECK_FAILED' }, 'Game night', NOW)!;
        const out = html(h(JoinStateCard, { view: v }));
        expect(out).toContain('role="status"');
        expect(out).toContain('data-code="JOIN_CHECK_FAILED"');
        expect(out).toContain('can’t say which');
    });
    it('lockdown banner: Wait tone (no red), the end on the right', () => {
        const out = html(h(LockdownBanner, { serverName: 'Game night', until: NOW + 29 * MIN, now: NOW }));
        expect(out).toContain('Game night is in lockdown for a little while.');
        expect(out).toContain('Ends ');
        expect(out).not.toMatch(/flash|red/i);
    });
    it('ModStateLeft is a silent timer', () => {
        const out = html(h(ModStateLeft, { leftMs: 5 * MIN }));
        expect(out).toContain('role="timer"');
        expect(out).toContain('aria-live="off"');
        expect(out).toContain('5 min');
    });
    it('a notice always says it is private', () => {
        expect(html(h(ModStateNotice, { icon: null, title: 'x', children: 'y' }))).toContain('Only you can see this');
    });
});
