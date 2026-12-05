import { describe, it, expect } from 'vitest';
import { Permissions } from '@cipherline/shared';
import {
    EMPTY_FILTERS, PAGE_SIZE, actionLabel, actionTone, canClose, canPardon, causeLine, closableNumbers, closeSummary, filtersToParams, hasFilters, mapCaseError, memberName,
    mergeFirstPage, reasonLine, shownStatus, type ModCase,
} from './casesModel';

const NOW = Date.parse('2026-11-27T15:00:00Z');
const aCase = (over: Partial<ModCase> = {}): ModCase => ({
    case_number: 1, action: 'warn', status: 'open', reason: 'Spam', duration_s: null, expires_at: null, created_at: '2026-11-27T14:00:00Z', ended_at: null, target_user_id: 'u',
    target_username: 'Wren', target_discriminator: 7, actor_user_id: 'm', actor_username: 'Kenji', actor_kind: 'user', actor_label: null, automatic: false, ladder_step: null, parent_case_number: null,
    report_id: null, ...over,
});
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });

describe('filters -> params', () => {
    it('empty filters send only the page size; nothing is sent as empty', () => {
        expect(filtersToParams(EMPTY_FILTERS)).toEqual({ limit: PAGE_SIZE });
        expect(hasFilters(EMPTY_FILTERS)).toBe(false);
    });
    it('every filter maps to its query key; automatic is the string true / false', () => {
        const f = { q: '  #12 ', action: 'ban', status: 'open', automatic: 'auto' as const };
        expect(filtersToParams(f)).toEqual({ limit: 50, q: '#12', action: 'ban', status: 'open', automatic: 'true' });
        expect(filtersToParams({ ...EMPTY_FILTERS, automatic: 'manual' }).automatic).toBe('false');
        expect(hasFilters(f)).toBe(true);
        expect(hasFilters({ ...EMPTY_FILTERS, q: '   ' })).toBe(false);
    });
    it('keyset paging sends before_number; a text search is capped at 100', () => {
        expect(filtersToParams(EMPTY_FILTERS, { before: 41 }).before_number).toBe(41);
        expect(filtersToParams(EMPTY_FILTERS, { before: null })).not.toHaveProperty('before_number');
        expect((filtersToParams({ ...EMPTY_FILTERS, q: 'x'.repeat(300) }).q as string).length).toBe(100);
    });
});

describe('presentation', () => {
    it('status: active / closed / revoked, and an open case past its expiry reads as expired', () => {
        expect(shownStatus(aCase(), NOW)).toBe('active');
        expect(shownStatus(aCase({ status: 'closed' }), NOW)).toBe('closed');
        expect(shownStatus(aCase({ status: 'revoked' }), NOW)).toBe('revoked');
        expect(shownStatus(aCase({ expires_at: '2026-11-27T14:59:00Z' }), NOW)).toBe('expired');
        expect(shownStatus(aCase({ expires_at: '2026-11-27T15:01:00Z' }), NOW)).toBe('active');
        expect(shownStatus(aCase({ status: 'revoked', expires_at: '2026-01-01T00:00:00Z' }), NOW)).toBe('revoked');
    });
    it('action tags: Flash for a ban, Glow for a timeout', () => {
        expect(actionTone('ban')).toBe('flash');
        expect(actionTone('softban')).toBe('flash');
        expect(actionTone('timeout')).toBe('glow');
        expect(actionTone('untimeout')).toBe('neutral');
        expect(actionTone('whatever')).toBe('neutral');
    });
    it('labels carry the length; an unknown action reads as itself', () => {
        expect(actionLabel({ action: 'timeout', duration_s: 3600 })).toBe('Timeout · 1 hour');
        expect(actionLabel({ action: 'ban', duration_s: null })).toBe('Ban');
        expect(actionLabel({ action: 'warn', duration_s: null })).toBe('Warn');
        expect(actionLabel({ action: 'mod_new_thing', duration_s: null })).toBe('mod new thing');
    });
    it('a missing member or reason reads plainly', () => {
        expect(memberName({ target_username: null })).toBe('Unknown member');
        expect(reasonLine({ reason: null })).toBe('No reason given');
        expect(reasonLine({ reason: '   ' })).toBe('No reason given');
        expect(reasonLine({ reason: 'Spam' })).toBe('Spam');
    });
    it('explains where an automatic case came from', () => {
        expect(causeLine(aCase({ actor_kind: 'ladder', automatic: true, ladder_step: 2, parent_case_number: 41, reason: 'Automatic: 3 warnings' }))).toBe('Automatic, at 3 warnings after case #41');
        expect(causeLine(aCase({ actor_kind: 'ladder', automatic: true, ladder_step: 2, parent_case_number: 41, reason: 'Automatic: warn ladder step 2' }))).toBe('Automatic after case #41');
        expect(causeLine(aCase({ actor_kind: 'honeypot', automatic: true }))).toBe('Automatic, from the trap channel');
        expect(causeLine(aCase())).toBeNull();
    });
});

describe('who may pardon and close', () => {
    it('Pardon: an OPEN warn and MUTE_MEMBERS; hidden for everything else', () => {
        expect(canPardon(aCase(), Permissions.MUTE_MEMBERS, false)).toBe(true);
        expect(canPardon(aCase(), 0n, true)).toBe(true);
        expect(canPardon(aCase(), Permissions.KICK_MEMBERS, false)).toBe(false);
        expect(canPardon(aCase({ status: 'revoked' }), 0n, true)).toBe(false);
        expect(canPardon(aCase({ action: 'ban' }), 0n, true)).toBe(false);
    });
    it('Close: an OPEN non-warn case; never a warn (the server says USE_REVOKE)', () => {
        expect(canClose(aCase({ action: 'ban' }))).toBe(true);
        expect(canClose(aCase({ action: 'timeout', status: 'closed' }))).toBe(false);
        expect(canClose(aCase({ action: 'warn' }))).toBe(false);
    });
    it('the mass close acts only on selected, closable rows', () => {
        const rows = [aCase({ case_number: 3, action: 'ban' }), aCase({ case_number: 2, action: 'warn' }), aCase({ case_number: 1, action: 'kick', status: 'closed' }), aCase({ case_number: 0, action: 'timeout' })];
        expect(closableNumbers(rows, new Set([3, 2, 1, 0]))).toEqual([3, 0]);
        expect(closableNumbers(rows, new Set())).toEqual([]);
    });
});

describe('errors and results', () => {
    it('maps the codes to plain messages', () => {
        expect(mapCaseError(apiErr(400, { code: 'CASE_NOT_REVOKABLE' })).kind).toBe('not_revokable');
        expect(mapCaseError(apiErr(400, { code: 'USE_REVOKE' })).message).toMatch(/Pardon/);
        expect(mapCaseError(apiErr(409, { code: 'CASE_NOT_OPEN' })).kind).toBe('not_open');
        expect(mapCaseError(apiErr(503, { code: 'MIGRATION_PENDING' })).kind).toBe('pending');
        expect(mapCaseError(apiErr(404)).kind).toBe('not_found');
        expect(mapCaseError(apiErr(403, { message: 'No.' }))).toEqual({ kind: 'forbidden', message: 'No.' });
        expect(mapCaseError(apiErr(429)).kind).toBe('rate');
        expect(mapCaseError(apiErr(500, {}), 'fallback').message).toBe('fallback');
    });
    it('summarises a mass close: what closed and what was skipped', () => {
        const all = closeSummary([{ case_number: 1, status: 'closed' }, { case_number: 2, status: 'closed' }], 2);
        expect(all).toEqual({ closed: 2, message: 'Closed 2 of 2 cases.', clean: true });
        const mixed = closeSummary([{ case_number: 1, status: 'closed' }, { case_number: 2, status: 'use_revoke' }, { case_number: 3, status: 'already_closed' }, { case_number: 4, status: 'not_found' }], 4);
        expect(mixed.closed).toBe(1);
        expect(mixed.clean).toBe(false);
        expect(mixed.message).toBe('Closed 1 of 4 cases. Skipped: 1 warning to pardon instead, 1 already closed, 1 not found.');
        expect(closeSummary([], 1).message).toBe('Closed 0 of 1 case.');
    });
});

describe('live refresh', () => {
    it('a fresh first page replaces the same numbers, adds new ones on top and keeps older loaded pages', () => {
        const existing = [aCase({ case_number: 9 }), aCase({ case_number: 8 }), aCase({ case_number: 3 }), aCase({ case_number: 2 })];
        const first = [aCase({ case_number: 10 }), aCase({ case_number: 9, status: 'closed' }), aCase({ case_number: 8 })];
        const merged = mergeFirstPage(existing, first);
        expect(merged.map(c => c.case_number)).toEqual([10, 9, 8, 3, 2]);
        expect(merged[1].status).toBe('closed');
    });
    it('an empty first page empties the list', () => {
        expect(mergeFirstPage([aCase()], [])).toEqual([]);
    });
});
