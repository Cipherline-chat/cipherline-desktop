// @vitest-environment jsdom
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readEn } from '../../test-support/enSource';

vi.hoisted(() => {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
});
vi.mock('axios', () => ({ default: {} }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't', userId: 'u' }) }));
vi.mock('../../utils/secureLocalStore', () => ({ default: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } }));

import { AppealSheetView } from './AppealSheet';
import { ListeningOnlyPill } from './ListeningOnly';
import { RailGhostTiles, WaitingRoomPage } from './WaitingRoom';
import { appealViewOf, toneOf, type AppealView } from '../../utils/modAppeals/appealView';
import type { AppealContext } from '../../utils/modAppeals/appealApi';
import { EMPTY_STATE, memberStateStore, reduceActioned, removedTiles, type MemberState } from '../../utils/modState/memberStateStore';
import { parseWaiting, waitingStore } from '../../utils/modState/waitingStore';
import { BANNED_WORDS } from '../../utils/modState/copy';
import { formatWhen } from '../../utils/modState/formatUntil';

const NOW = Date.UTC(2026, 10, 27, 16, 0);
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const SID = '11111111-1111-4111-8111-111111111111';
const ctx = (o: Partial<AppealContext> = {}): AppealContext => ({
    caseNumber: 7, action: 'ban', appealsEnabled: true, eligible: true, appealable: true, state: 'none', nextAt: null,
    inbox: { channelId: SID, epoch: 1, inboxPubB64: 'x'.repeat(43) + '=' }, inboxProblem: null, appeal: null, ...o,
});
const base = { serverName: 'Game night', now: NOW, text: '', onText: () => undefined, busy: false, failMsg: null, reply: { text: null, lost: false }, onSend: () => undefined, onClose: () => undefined };
const sheet = (view: AppealView, over: Record<string, unknown> = {}) => html(h(AppealSheetView, { ...base, view, ...over } as never));

describe('appealViewOf: the server\'s answer decides what the member sees', () => {
    it('loading and error come first', () => {
        expect(appealViewOf(null, false).kind).toBe('loading');
        expect(appealViewOf(null, true).kind).toBe('error');
        expect(appealViewOf(ctx(), true).kind).toBe('error');
    });
    it('compose when appealable; "after rejected" once the cooldown has passed', () => {
        expect(appealViewOf(ctx(), false)).toEqual({ kind: 'compose', afterRejected: false });
        expect(appealViewOf(ctx({ state: 'rejected' }), false)).toEqual({ kind: 'compose', afterRejected: true });
    });
    it('pending, accepted, rejected-and-cooling-down', () => {
        expect(appealViewOf(ctx({ state: 'pending', appealable: false, appeal: { id: SID, status: 'pending', createdAt: NOW, decidedAt: null, ephPubB64: null, reply: null } }), false)).toEqual({ kind: 'pending', sentAt: NOW });
        expect(appealViewOf(ctx({ state: 'accepted', appealable: false }), false).kind).toBe('accepted');
        expect(appealViewOf(ctx({ state: 'rejected', appealable: false, nextAt: NOW + 86_400_000 }), false)).toEqual({ kind: 'rejected', nextAt: NOW + 86_400_000 });
    });
    it('unavailable: off, ended, and no drop box yet (never a compose box that cannot send)', () => {
        expect(appealViewOf(ctx({ appealsEnabled: false, eligible: false, appealable: false }), false)).toEqual({ kind: 'unavailable', why: 'off' });
        expect(appealViewOf(ctx({ eligible: false, appealable: false }), false)).toEqual({ kind: 'unavailable', why: 'ended' });
        expect(appealViewOf(ctx({ inbox: null, inboxProblem: 'INBOX_NOT_READY' }), false)).toEqual({ kind: 'unavailable', why: 'not_ready' });
    });
    it('tones: info / wait / closed, never red', () => {
        expect(toneOf({ kind: 'compose', afterRejected: false })).toBe('info');
        expect(toneOf({ kind: 'accepted' })).toBe('info');
        expect(toneOf({ kind: 'pending', sentAt: 1 })).toBe('wait');
        expect(toneOf({ kind: 'unavailable', why: 'not_ready' })).toBe('wait');
        expect(toneOf({ kind: 'rejected', nextAt: null })).toBe('closed');
    });
});

describe('AppealSheetView', () => {
    it('compose: the privacy line names who can read it, the counter, a Send that waits for text', () => {
        const out = sheet({ kind: 'compose', afterRejected: false });
        expect(out).toContain('Ask Game night to look again');
        expect(out).toContain('Only Game night’s moderators can read this. Cipherline can’t, and neither can other members.');
        expect(out).toContain('0 of 2000');
        expect(out).toContain('data-testid="appeal-text"');
        expect(out).toMatch(/<button[^>]*disabled[^>]*>[^<]*<[^>]*>?Send appeal|disabled=""[^>]*>Send appeal/);
        expect(out).toContain('data-tone="info"');
    });
    it('compose with text enables Send; over the limit disables it and flags the count (not red)', () => {
        expect(sheet({ kind: 'compose', afterRejected: false }, { text: 'hello' })).not.toMatch(/disabled=""[^>]*class="cap"><span>Send appeal/);
        const over = sheet({ kind: 'compose', afterRejected: false }, { text: 'a'.repeat(2001) });
        expect(over).toContain('2001 of 2000');
        expect(over).toContain('data-over');
        expect(over).toMatch(/disabled=""[^>]*class="cap"><span>Send appeal/);
    });
    it('a failed send is a calm alert, and the text stays', () => {
        const out = sheet({ kind: 'compose', afterRejected: false }, { text: 'keep me', failMsg: 'That was a lot at once. Wait a little and try again.' });
        expect(out).toContain('role="alert"');
        expect(out).toContain('That was a lot at once');
        expect(out).toContain('keep me');
    });
    it('pending: with the moderators, nothing to do, wait tone', () => {
        const out = sheet({ kind: 'pending', sentAt: NOW });
        expect(out).toContain('Your appeal is with the moderators');
        expect(out).toContain('Nothing for you to do');
        expect(out).not.toContain('data-testid="appeal-text"');
        expect(out).toMatch(/class="ms ms-appeal" data-tone=""/);
    });
    it('accepted shows their answer; a reply that cannot be opened here says so; no reply says so', () => {
        expect(sheet({ kind: 'accepted' }, { reply: { text: 'Welcome back.', lost: false } })).toContain('Welcome back.');
        expect(sheet({ kind: 'accepted' }, { reply: { text: null, lost: true } })).toContain('can only be opened on the device you appealed from');
        expect(sheet({ kind: 'accepted' })).toContain('They didn’t add a message.');
    });
    it('rejected: closed tone, the date the next one is possible, never "failed"', () => {
        const out = sheet({ kind: 'rejected', nextAt: NOW + 7 * 86_400_000 }, { reply: { text: 'Not this time.', lost: false } });
        expect(out).toContain('The moderators looked again');
        expect(out).toContain('You can send another appeal on');
        expect(out).toContain('Not this time.');
        expect(out).toContain('data-tone="closed"');
    });
    it('unavailable states are kind sentences', () => {
        expect(sheet({ kind: 'unavailable', why: 'off' })).toContain('hasn’t turned appeals on');
        expect(sheet({ kind: 'unavailable', why: 'ended' })).toContain('nothing left to ask about');
        expect(sheet({ kind: 'unavailable', why: 'not_ready' })).toContain('nothing was sent');
    });
    it('no banned word and no red tone anywhere in any state', () => {
        const views: AppealView[] = [
            { kind: 'loading' }, { kind: 'error' }, { kind: 'compose', afterRejected: true }, { kind: 'pending', sentAt: NOW }, { kind: 'accepted' },
            { kind: 'rejected', nextAt: NOW }, { kind: 'unavailable', why: 'off' }, { kind: 'unavailable', why: 'ended' }, { kind: 'unavailable', why: 'not_ready' },
        ];
        for (const v of views) {
            const out = sheet(v);
            for (const w of BANNED_WORDS) expect(out.toLowerCase()).not.toContain(w);
            expect(out).not.toMatch(/flash|text-red|bg-red/);
        }
    });
});

describe('ListeningOnlyPill', () => {
    it('says "Listening only until", with the time as text and a silent timer', () => {
        const out = html(h(ListeningOnlyPill, { until: Date.now() + 39 * 60_000 }));
        expect(out).toContain('Listening only until');
        expect(out).toContain('role="timer"');
        expect(out).toContain('aria-live="off"');
        expect(out).toContain('data-testid="listening-only-pill"');
        expect(out).not.toMatch(/flash|red/);
    });
});

describe('waiting room + rail ghost tiles', () => {
    beforeEach(() => { waitingStore.reset(); memberStateStore.reset(); });
    it('parseWaiting keeps pending rows with real ids', () => {
        const rows = [{ id: SID, server_id: SID, server_name: 'Cool Club', status: 'pending', created_at: '2026-11-27T10:00:00Z' }, { id: SID, server_id: SID, status: 'approved' }, { id: 'x' }];
        expect(parseWaiting(rows)).toEqual([{ id: SID, serverId: SID, serverName: 'Cool Club', since: Date.parse('2026-11-27T10:00:00Z') }]);
        expect(parseWaiting('nope')).toEqual([]);
    });
    it('parseWaiting keeps a turned-down request too (the API lists it for a day), newest per server, marked seen when they read it', () => {
        const S2 = '22222222-2222-4222-8222-222222222222';
        const R1 = '33333333-3333-4333-8333-333333333333';
        const rows = [
            { id: R1, server_id: S2, server_name: 'Harbor', status: 'denied', created_at: '2026-12-06T10:00:00Z', decided_at: '2026-12-06T11:00:00Z' },
            { id: SID, server_id: S2, server_name: 'Harbor', status: 'denied', created_at: '2026-12-01T10:00:00Z', decided_at: '2026-12-01T11:00:00Z' },
            { id: SID, server_id: SID, status: 'cancelled' },
        ];
        expect(parseWaiting(rows)).toEqual([{ id: R1, serverId: S2, serverName: 'Harbor', since: Date.parse('2026-12-06T10:00:00Z'), status: 'denied', decidedAt: Date.parse('2026-12-06T11:00:00Z') }]);
        expect(parseWaiting(rows, new Set([R1]))[0].seen).toBe(true);
    });
    it('a turned-down request: markDenied keeps it (no more vanishing toast), a greyed tile until "Got it", then no tile', () => {
        waitingStore.set([{ id: SID, serverId: SID, serverName: 'Cool Club', since: null }]);
        waitingStore.markDenied(SID, NOW);
        expect(waitingStore.get()[0]).toMatchObject({ status: 'denied', decidedAt: NOW });
        const tiles = () => html(h(RailGhostTiles, { memberServerIds: new Set<string>(), activeServerId: null, onOpen: () => undefined, onDismissRemoved: () => undefined }));
        expect(tiles()).toContain('data-testid="rail-denied-tile"');
        expect(tiles()).not.toContain('rail-waiting-tile');
        expect(tiles()).toContain('Cool Club didn’t accept your request this time. Only you see this.');
        waitingStore.markSeen(SID);
        expect(tiles()).toBe('');
        expect(waitingStore.get()).toHaveLength(1); // the invite card and the join dialog still know
    });
    it('the turned-down page: what happened, that the account is fine, when they can ask again, Got it', () => {
        const out = html(h(WaitingRoomPage, { entry: { id: SID, serverId: SID, serverName: 'Cool Club', since: NOW - 7_200_000, status: 'denied', decidedAt: NOW - 3_600_000 }, onHome: () => undefined, onWithdraw: () => undefined, onSeen: () => undefined, now: NOW }));
        expect(out).toContain('data-testid="ms-denied-page"');
        expect(out).toContain('Cool Club didn’t accept your request this time');
        expect(out).toContain('they don’t share why');
        expect(out).toContain('Answered');
        // The exact moment the API takes a new ask: 24 h after the decision (audit 2026-12-07), never a vague "after 24 hours".
        expect(out).toContain(`You can ask again with an invite after ${formatWhen(NOW - 3_600_000 + 24 * 3_600_000, NOW)}.`);
        expect(out).toContain('Got it');
        expect(out).not.toContain('Withdraw my request');
        expect(out).not.toContain('data-tone="danger"');
    });
    it('the page: where you stand, what moderators see, withdraw + Home', () => {
        const out = html(h(WaitingRoomPage, { entry: { id: SID, serverId: SID, serverName: 'Cool Club', since: NOW - 3_600_000 }, onHome: () => undefined, onWithdraw: () => undefined, now: NOW }));
        expect(out).toContain('You’re in the waiting room');
        expect(out).toContain('Withdraw my request');
        expect(out).toContain('Go to Home');
        expect(out).toContain('Your username, how old your account is, and whether your email is verified');
        expect(out).toContain('data-tone=""');
    });
    it('a dashed tile per waiting request, a greyed tile per removal, and neither when the server is already in the rail', () => {
        waitingStore.set([{ id: SID, serverId: SID, serverName: 'Cool Club', since: null }]);
        memberStateStore.update((s) => ({ ...s, removed: { r1: { serverId: 'r1', serverName: 'Old Place', action: 'ban', reasonPublic: null, expiresAt: null, caseNumber: null, appealable: false, at: NOW, wasOpen: true } } }));
        const out = html(h(RailGhostTiles, { now: NOW, memberServerIds: new Set<string>(), activeServerId: null, onOpen: () => undefined, onDismissRemoved: () => undefined }));
        expect(out).toContain('data-testid="rail-waiting-tile"');
        expect(out).toContain('dashed');
        expect(out).toContain('data-testid="rail-removed-tile"');
        expect(out).toContain('grayscale(1)');
        expect(html(h(RailGhostTiles, { now: NOW, memberServerIds: new Set([SID, 'r1']), activeServerId: null, onOpen: () => undefined, onDismissRemoved: () => undefined }))).toBe('');
    });
    it('the tiles and the waiting room use the SAME initials as the member tile (serverAbbreviation), not the first two letters (screen 35)', () => {
        waitingStore.set([{ id: SID, serverId: SID, serverName: 'Northwind Community', since: null }]);
        memberStateStore.update((s) => ({ ...s, removed: { r1: { serverId: 'r1', serverName: 'Old Place', action: 'kick', reasonPublic: null, expiresAt: null, caseNumber: null, appealable: false, at: NOW, wasOpen: true } } }));
        const out = html(h(RailGhostTiles, { now: NOW, memberServerIds: new Set<string>(), activeServerId: null, onOpen: () => undefined, onDismissRemoved: () => undefined }));
        expect(out).toMatch(/data-testid="rail-waiting-tile"[^>]*>NC</);
        expect(out).toMatch(/data-testid="rail-removed-tile"[^>]*>OP</);
        expect(out).not.toMatch(/>NO</);
        const page = html(h(WaitingRoomPage, { entry: { id: SID, serverId: SID, serverName: 'Northwind Community', since: null }, onHome: () => undefined, onWithdraw: () => undefined, now: NOW }));
        expect(page).toMatch(/class="ms-page__tile"[^>]*>NC</);
    });
});

describe('the removed server’s greyed tile (owner, 2026-12-28)', () => {
    beforeEach(() => { waitingStore.reset(); memberStateStore.reset(); });
    const DAY = 24 * 3_600_000;
    const kicked = (serverId: string, wasOpen: boolean) => (s: MemberState) =>
        reduceActioned(s, { serverId, action: 'kick', reasonPublic: null, expiresAt: null, caseNumber: null, automatic: false, appealable: false }, { serverName: 'Old Place', now: NOW, wasOpen });
    it('only for a server that was on screen at removal, and only for a day', () => {
        const s = kicked('away', false)(kicked('open', true)(EMPTY_STATE));
        expect(removedTiles(s.removed, new Set(), NOW).map((r) => r.serverId)).toEqual(['open']);
        expect(removedTiles(s.removed, new Set(), NOW + DAY - 1)).toHaveLength(1);
        expect(removedTiles(s.removed, new Set(), NOW + DAY)).toHaveLength(0);
        expect(removedTiles(s.removed, new Set(['open']), NOW)).toHaveLength(0);
    });
    it('a second event for the same removal does not change whether it was on screen', () => {
        expect(kicked('a', false)(kicked('a', true)(EMPTY_STATE)).removed.a.wasOpen).toBe(true);
    });
    it('can be dismissed', () => {
        memberStateStore.update(kicked('open', true));
        const out = html(h(RailGhostTiles, { now: NOW, memberServerIds: new Set<string>(), activeServerId: null, onOpen: () => undefined, onDismissRemoved: () => undefined }));
        expect(out).toContain('data-testid="rail-removed-dismiss"');
        expect(out).toContain('aria-label="Dismiss"');
    });
});

describe('the standard Cipherline pop-up (owner\'s UX round 2026-12-02, mark 27: "needs to follow the cipherline pop up style")', () => {
    it('the appeal sheet is the house frame: header (icon tile + title), body, footer with the count on the left and Send rightmost', () => {
        const out = sheet({ kind: 'compose', afterRejected: false }, { text: 'hi' });
        expect(out).toContain('class="dlg-head"');
        expect(out).toContain('class="dlg-head-icon"');
        expect(out).toMatch(/class="dlg-title" id="ms-appeal-title">Ask Game night to look again</);
        expect(out).toContain('class="dlg-body"');
        const foot = out.slice(out.indexOf('class="dlg-foot"'));
        expect(foot).toMatch(/class="dlg-foot-hint"[^>]*><span id="ms-appeal-count"[^>]*>2 of 2000</);
        expect(foot.indexOf('Not now')).toBeLessThan(foot.indexOf('Send appeal'));
        // The text box is the design system's (ClTextarea, the kit's .inp) under a house field label, the privacy line as its help.
        expect(out).toMatch(/<label class="dlg-label" for="ms-appeal-text">Your appeal<\/label>/);
        expect(out).toMatch(/<textarea[^>]*class="inp ms-appeal__ta"/);
        expect(out).toMatch(/class="dlg-help"><span id="ms-appeal-priv"/);
        // No raw <p> inside the card (cl-kit styles .mcard p and would fight the frame).
        expect(out).not.toMatch(/<p[ >]/);
    });
    it('every non-compose state ends in one primary, never a lone Cancel', () => {
        for (const v of [{ kind: 'pending', sentAt: NOW }, { kind: 'accepted' }, { kind: 'unavailable', why: 'off' }] as AppealView[]) {
            const out = sheet(v);
            expect(out).toContain('class="dlg-foot"');
            expect(out).toContain('Got it');
            expect(out).not.toContain('Not now');
        }
    });
    it('both member pop-ups hand ClModal the house card (dlg-card)', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        // One line each (the onClose arrows contain ">", so match to the end of the line).
        expect(readFileSync(join(__dirname, 'AppealSheet.tsx'), 'utf8')).toMatch(/<ClModal open=\{open\}[^\n]*cardClassName="dlg-card">/);
        expect(readEn(join(__dirname, 'MemberStateViews.tsx'))).toMatch(/<ClModal open=\{open\}[^\n]*label=[^\n]*\{serverName\} rules[^\n]*cardClassName="dlg-card">/);
    });
    it('RulesDialog renders in the house frame, with the rule count in the footer and Close as the primary', async () => {
        const { createRoot } = await import('react-dom/client');
        const { act } = await import('react');
        const { RulesDialog } = await import('./MemberStateViews');
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        await act(async () => { root.render(h(RulesDialog, { open: true, onClose: () => undefined, serverName: 'Game night', rules: [{ title: 'Be kind' }, { title: 'No spam' }] })); });
        const card = document.querySelector('.mcard.dlg-card');
        expect(card).not.toBeNull();
        expect(card!.querySelector('.dlg-title')?.textContent).toBe('Game night rules');
        expect(card!.querySelector('.dlg-foot-hint')?.textContent).toBe('2 rules');
        expect(card!.querySelector('.dlg-foot')?.textContent).toContain('Close');
        expect(card!.querySelectorAll('.ms-rules li')).toHaveLength(2);
        await act(async () => { root.unmount(); });
        host.remove();
    });
});
