import { describe, expect, it } from 'vitest';
import { Permissions } from '@cipherline/shared';
import { isLockdownStaff, pausedUntil, replacesComposer, resolveComposerState, type ComposerStateInput } from './composerState';
import type { MemberRestriction } from './memberState';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const base: ComposerStateInput = { now: NOW, removed: false, engineTooOld: false, rulesNeedAccept: false, restriction: null };
const timeout = (until = NOW + 39 * MIN): MemberRestriction => ({ kind: 'timeout', until, reasonPublic: 'Spam', caseNumber: 58, appealable: false });
const hold: MemberRestriction = { kind: 'hold', until: null, reasonPublic: null, caseNumber: null, appealable: false };
const quarantine = (until = NOW + 20 * MIN): MemberRestriction => ({ kind: 'quarantine', until, reasonPublic: null, caseNumber: null, appealable: false });
const lock = { until: NOW + 22 * MIN, note: 'Cooling down' };

describe('resolveComposerState: each state on its own', () => {
    it('nothing wrong: the live composer, no hint', () => {
        expect(resolveComposerState(base)).toEqual({ kind: 'live', hint: null });
    });
    it('removed: the page', () => { expect(resolveComposerState({ ...base, removed: true })).toEqual({ kind: 'page' }); });
    it('app too old: the update bar', () => { expect(resolveComposerState({ ...base, engineTooOld: true })).toEqual({ kind: 'update' }); });
    it('rules not accepted: the gate (first time and changed)', () => {
        expect(resolveComposerState({ ...base, rulesNeedAccept: true })).toEqual({ kind: 'rules', changed: false });
        expect(resolveComposerState({ ...base, rulesNeedAccept: true, rulesChanged: true })).toEqual({ kind: 'rules', changed: true });
    });
    it('hold: a hold bar with NO end', () => {
        expect(resolveComposerState({ ...base, restriction: hold })).toEqual({ kind: 'hold', hold: 'hold', until: null });
    });
    it('quarantine (lockdown overlay): a hold bar with the lockdown end', () => {
        const until = NOW + 20 * MIN;
        expect(resolveComposerState({ ...base, restriction: quarantine(until) })).toEqual({ kind: 'hold', hold: 'quarantine', until });
    });
    it('timeout: the timeout bar with the end, reason and case', () => {
        const until = NOW + 39 * MIN;
        expect(resolveComposerState({ ...base, restriction: timeout(until) })).toEqual({ kind: 'timeout', until, reasonPublic: 'Spam', caseNumber: 58, appealable: false });
    });
    it('channel paused: the paused bar with the moderators\' note', () => {
        expect(resolveComposerState({ ...base, channelLock: lock })).toEqual({ kind: 'paused', until: lock.until, note: 'Cooling down' });
        expect(resolveComposerState({ ...base, channelLock: { until: null, note: null } })).toEqual({ kind: 'paused', until: null, note: null });
        expect(resolveComposerState({ ...base, channelLock: { until: null, note: null, by: 'automation' } })).toEqual({ kind: 'paused', until: null, note: null, by: 'automation' });
    });
    it('channel held by the server lockdown: the lockdown variant of the paused bar, without the fixed server note', () => {
        expect(resolveComposerState({ ...base, channelLock: { until: lock.until, note: 'The server is in lockdown', lockdown: true } }))
            .toEqual({ kind: 'paused', until: lock.until, note: null, lockdown: true });
    });
    it('blocked draft: a live composer with a hint', () => {
        expect(resolveComposerState({ ...base, blockedNote: 'No invite links here.' })).toEqual({ kind: 'live', hint: { kind: 'blocked', text: 'No invite links here.' } });
    });
    it('slowmode running: a live composer with a countdown hint', () => {
        expect(resolveComposerState({ ...base, slowmodeLeftMs: 12_000 })).toEqual({ kind: 'live', hint: { kind: 'slowmode', leftMs: 12_000 } });
        expect(resolveComposerState({ ...base, slowmodeLeftMs: 0 })).toEqual({ kind: 'live', hint: null });
    });
});

describe('resolveComposerState: precedence (highest first)', () => {
    const everything: ComposerStateInput = {
        ...base, removed: true, engineTooOld: true, rulesNeedAccept: true, restriction: hold, channelLock: lock, blockedNote: 'x', slowmodeLeftMs: 5000,
    };
    const order: Array<[string, Partial<ComposerStateInput>]> = [
        ['page', { removed: false }],
        ['update', { engineTooOld: false }],
        ['rules', { rulesNeedAccept: false }],
        ['hold', { restriction: timeout() }],
        ['timeout', { restriction: null }],
        ['paused', { channelLock: null }],
        ['live', {}],
    ];
    it('peels one input at a time and each next state appears in the documented order', () => {
        let cur = { ...everything };
        const seen: string[] = [];
        for (const [expected, remove] of order) {
            expect(resolveComposerState(cur).kind).toBe(expected);
            seen.push(expected);
            cur = { ...cur, ...remove };
        }
        expect(seen).toEqual(['page', 'update', 'rules', 'hold', 'timeout', 'paused', 'live']);
    });
    it('a blocked draft outranks slowmode, as the hint to show', () => {
        expect(resolveComposerState({ ...base, blockedNote: 'x', slowmodeLeftMs: 9000 })).toEqual({ kind: 'live', hint: { kind: 'blocked', text: 'x' } });
    });
    it('a hold outranks a timeout in the same server (the generic copy must win)', () => {
        expect(resolveComposerState({ ...base, restriction: hold, channelLock: lock }).kind).toBe('hold');
    });
    it('the update bar outranks a timeout (the app must be current before anything else can be explained)', () => {
        expect(resolveComposerState({ ...base, engineTooOld: true, restriction: timeout() }).kind).toBe('update');
    });
    it('the rules gate outranks a timeout', () => {
        expect(resolveComposerState({ ...base, rulesNeedAccept: true, restriction: timeout() }).kind).toBe('rules');
    });
});

describe('resolveComposerState: the clock decides when a pause is over', () => {
    it('an expired timeout is skipped, so the composer returns the moment the end passes', () => {
        expect(resolveComposerState({ ...base, restriction: timeout(NOW - 1) }).kind).toBe('live');
        expect(resolveComposerState({ ...base, restriction: timeout(NOW) }).kind).toBe('live');
        expect(resolveComposerState({ ...base, restriction: timeout(NOW + 1) }).kind).toBe('timeout');
    });
    it('an expired quarantine is skipped, a hold has no clock', () => {
        expect(resolveComposerState({ ...base, restriction: quarantine(NOW - 5) }).kind).toBe('live');
        expect(resolveComposerState({ ...base, restriction: hold, now: NOW + 365 * 86_400_000 }).kind).toBe('hold');
    });
    it('an expired channel pause is skipped; an open-ended one is not', () => {
        expect(resolveComposerState({ ...base, channelLock: { until: NOW - 1, note: null } }).kind).toBe('live');
        expect(resolveComposerState({ ...base, channelLock: { until: null, note: null } }).kind).toBe('paused');
    });
    it('after an expired timeout the NEXT state in line shows (a paused channel, a blocked draft)', () => {
        expect(resolveComposerState({ ...base, restriction: timeout(NOW - 1), channelLock: lock }).kind).toBe('paused');
        expect(resolveComposerState({ ...base, restriction: timeout(NOW - 1), blockedNote: 'x' })).toEqual({ kind: 'live', hint: { kind: 'blocked', text: 'x' } });
    });
    it('a timeout restriction with no end cannot show a bar (never invent an end)', () => {
        expect(resolveComposerState({ ...base, restriction: { ...timeout(), until: null } }).kind).toBe('live');
    });
    it('a "pending" restriction does not take the composer (it belongs to the join flow)', () => {
        expect(resolveComposerState({ ...base, restriction: { kind: 'pending', until: null, reasonPublic: null, caseNumber: null, appealable: false } }).kind).toBe('live');
    });
});

describe('helpers', () => {
    it('only bars and gates replace the composer; the page and the live composer do not', () => {
        expect(replacesComposer({ kind: 'live', hint: null })).toBe(false);
        expect(replacesComposer({ kind: 'page' })).toBe(false);
        for (const s of [{ kind: 'update' }, { kind: 'rules', changed: false }, { kind: 'hold', hold: 'hold', until: null }, { kind: 'paused', until: null, note: null }] as const) {
            expect(replacesComposer(s)).toBe(true);
        }
    });
    it('pausedUntil: the end the hover toolbar quotes', () => {
        expect(pausedUntil({ kind: 'timeout', until: 5, reasonPublic: null, caseNumber: null, appealable: false })).toBe(5);
        expect(pausedUntil({ kind: 'hold', hold: 'hold', until: null })).toBeNull();
        expect(pausedUntil({ kind: 'live', hint: null })).toBeNull();
    });
});

describe('lockdown "only staff can chat" (owner 2026-12-01: a reason in the message box, never a refused send)', () => {
    it('replaces the composer with the lockdown bar, with its end time', () => {
        const st = resolveComposerState({ ...base, lockdownStaffOnly: { until: NOW + 600_000 } });
        expect(st).toEqual({ kind: 'lockdown', until: NOW + 600_000 });
        expect(replacesComposer(st)).toBe(true);
        expect(pausedUntil(st)).toBe(NOW + 600_000);
    });
    it('"until the moderators end it" (no end time) holds; an ended one never shows', () => {
        expect(resolveComposerState({ ...base, lockdownStaffOnly: { until: null } })).toEqual({ kind: 'lockdown', until: null });
        expect(resolveComposerState({ ...base, lockdownStaffOnly: { until: NOW - 1 } }).kind).toBe('live');
    });
    it('a personal timeout is more specific and wins; the lockdown wins over a per-channel pause', () => {
        const timeout: MemberRestriction = { kind: 'timeout', until: NOW + 60_000, reasonPublic: null, caseNumber: null, appealable: false } as MemberRestriction;
        expect(resolveComposerState({ ...base, restriction: timeout, lockdownStaffOnly: { until: null } }).kind).toBe('timeout');
        expect(resolveComposerState({ ...base, lockdownStaffOnly: { until: null }, channelLock: { until: null, note: null } }).kind).toBe('lockdown');
    });
    it('staff (the server\'s own test): Administrator or any moderation bit in this channel; plain members and unknown are not', () => {
        expect(isLockdownStaff(Permissions.ADMINISTRATOR)).toBe(true);
        expect(isLockdownStaff(Permissions.MANAGE_MESSAGES | Permissions.SEND_MESSAGES)).toBe(true);
        expect(isLockdownStaff(Permissions.MUTE_MEMBERS)).toBe(true);
        expect(isLockdownStaff(Permissions.SEND_MESSAGES | Permissions.VIEW_CHANNEL)).toBe(false);
        expect(isLockdownStaff(undefined)).toBe(false);
    });
});
