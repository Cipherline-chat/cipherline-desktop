import { describe, it, expect } from 'vitest';
import { Permissions } from '@cipherline/shared';
import {
    activeTimeoutUntil, canEndTimeout, endTimeoutDone, endTimeoutPrompt, endTimeoutRequest,
    availableActions, canSoftban, customSeconds, durationLabel, initialForm, switchAction, chosenSeconds, blockedReason, primaryLabel, footerHint, consequences,
    buildRequest, undoPath, successMessage, historyFromCases, recentFromHistory, recentText, parseModSettings, reasonChips, durationFormFor, cleanupIdFor,
    expiryChoices, ladderPreview, ladderToast, ordinal, classifyModError, confirmPromptFor, refusalText, parseRecent, isSoftban, DEFAULT_MOD_SETTINGS,
    TIMEOUT_PRESETS, BAN_PRESETS, type ModCase, type ModForm, type ModLadder,
} from './moderateModel';

const F = (over: Partial<ModForm> & { action: ModForm['action'] }): ModForm => ({ ...initialForm(over.action), ...over });
const NOW = Date.parse('2026-11-27T15:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const aCase = (over: Partial<ModCase> = {}): ModCase => ({
    case_number: 1, action: 'warn', status: 'open', reason: null, duration_s: null, expires_at: null, created_at: ago(60), ended_at: null, target_user_id: 'u', target_username: 'Wren',
    target_discriminator: 7, actor_user_id: 'm', actor_username: 'Kenji', actor_kind: 'user', actor_label: null, automatic: false, ladder_step: null, parent_case_number: null, report_id: null, ...over,
});
const LADDER: ModLadder = {
    enabled: true, warnExpiryDays: 30,
    steps: [{ count: 3, within_days: 30, action: 'timeout', duration_s: 3600 }, { count: 5, within_days: 30, action: 'timeout', duration_s: 86400 }, { count: 7, within_days: 90, action: 'ban', duration_s: 7 * 86400 }],
};
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });

describe('availableActions', () => {
    it('shows only what the viewer may do; Warn is always offered to MUTE_MEMBERS holders', () => {
        expect(availableActions(Permissions.KICK_MEMBERS, false)).toEqual(['kick']);
        expect(availableActions(Permissions.BAN_MEMBERS | Permissions.MUTE_MEMBERS, false)).toEqual(['warn', 'timeout', 'ban']);
        expect(availableActions(0n, false)).toEqual([]);
    });
    it('the owner and an administrator get everything', () => {
        expect(availableActions(0n, true)).toEqual(['warn', 'timeout', 'kick', 'ban']);
        expect(availableActions(Permissions.ADMINISTRATOR, false)).toEqual(['warn', 'timeout', 'kick', 'ban']);
    });
    it('"kick and delete their messages" (softban) needs BAN_MEMBERS as well as KICK_MEMBERS', () => {
        expect(canSoftban(Permissions.KICK_MEMBERS, false)).toBe(false);
        expect(canSoftban(Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS, false)).toBe(true);
        expect(canSoftban(0n, true)).toBe(true);
    });
});

describe('durations', () => {
    it('words a length plainly', () => {
        expect(durationLabel(60)).toBe('60 seconds');
        expect(durationLabel(300)).toBe('5 minutes');
        expect(durationLabel(3600)).toBe('1 hour');
        expect(durationLabel(7 * 86400)).toBe('7 days');
        expect(durationLabel(5400)).toBe('90 minutes');
    });
    it('presets cover the SPEC set', () => {
        expect(TIMEOUT_PRESETS.map(p => p.label)).toEqual(['60 seconds', '5 minutes', '10 minutes', '1 hour', '1 day', '1 week', '28 days']);
        expect(BAN_PRESETS.map(p => p.label)).toEqual(['1 hour', '1 day', '3 days', '7 days', '30 days', 'Forever']);
    });
    it('custom lengths are checked against the limits of THAT action, at both edges', () => {
        expect(customSeconds('timeout', '1', 'minutes')).toEqual({ ok: true, seconds: 60 });
        expect(customSeconds('timeout', '28', 'days')).toEqual({ ok: true, seconds: 28 * 86400 });
        expect(customSeconds('timeout', '29', 'days')).toEqual({ ok: false, error: 'At most 28 days.' });
        expect(customSeconds('ban', '365', 'days')).toEqual({ ok: true, seconds: 365 * 86400 });
        expect(customSeconds('ban', '366', 'days')).toMatchObject({ ok: false });
        expect(customSeconds('ban', '0', 'hours')).toEqual({ ok: false, error: 'At least 1 minute.' });
        expect(customSeconds('ban', 'abc', 'hours')).toEqual({ ok: false, error: 'Enter a whole number.' });
        expect(customSeconds('ban', '1.5', 'hours').ok).toBe(false);
    });
});

describe('the server settings (GET mod-settings)', () => {
    it('parses the reply and survives junk', () => {
        const s = parseModSettings({
            pending_migration: false, require_reason: true, confirm_recent_minutes: 15, default_timeout_s: 600, ban_cleanup_default_s: 86400,
            reasons: [{ name: 'Spam', text: 'Posting spam' }, { name: '', text: 'Be kind' }, { name: 'x', text: '  ' }, 5],
            ladder: { enabled: true, warn_expiry_days: 30, steps: [{ count: 3, within_days: 30, action: 'timeout', duration_s: 3600 }, { count: 0, within_days: 1, action: 'ban' }, { count: 2, within_days: 5, action: 'nuke' }] },
        });
        expect(s).toMatchObject({ requireReason: true, confirmRecentMinutes: 15, defaultTimeoutS: 600, banCleanupDefaultS: 86400 });
        expect(s.reasons).toEqual([{ name: 'Spam', text: 'Posting spam' }, { name: 'Be kind', text: 'Be kind' }]);
        expect(s.ladder).toEqual({ enabled: true, warnExpiryDays: 30, steps: [{ count: 3, within_days: 30, action: 'timeout', duration_s: 3600 }] });
        expect(parseModSettings(null)).toEqual(DEFAULT_MOD_SETTINGS);
        expect(parseModSettings({ pending_migration: true }).pendingMigration).toBe(true);
    });
    it("the server's canned reasons replace the built-in ones only when it has some", () => {
        expect(reasonChips(null).map(r => r.label)).toContain('Spam');
        expect(reasonChips(parseModSettings({ reasons: [{ name: 'Ads', text: 'Advertising here' }] }))).toEqual([{ label: 'Ads', text: 'Advertising here' }]);
        expect(reasonChips(parseModSettings({ reasons: [] })).length).toBeGreaterThan(1);
    });
    it('default lengths map to the matching preset, else to Custom with the exact value', () => {
        expect(durationFormFor('timeout', 600)).toMatchObject({ durationId: '10m' });
        expect(durationFormFor('timeout', 7200)).toEqual({ durationId: 'custom', customAmount: '2', customUnit: 'hours' });
        expect(durationFormFor('timeout', 90 * 60)).toEqual({ durationId: 'custom', customAmount: '90', customUnit: 'minutes' });
        expect(durationFormFor('timeout', 40 * 86400)).toBeNull();
        expect(durationFormFor('timeout', null)).toBeNull();
        expect(cleanupIdFor(86400)).toBe('1d');
        expect(cleanupIdFor(0)).toBe('none');
        expect(cleanupIdFor(null)).toBe('none');
    });
    it('a new form takes the server defaults: timeout length, ban clean-up', () => {
        const s = parseModSettings({ default_timeout_s: 600, ban_cleanup_default_s: 3600 });
        expect(initialForm('timeout', s).durationId).toBe('10m');
        expect(initialForm('ban', s)).toMatchObject({ durationId: 'forever', cleanupId: '1h' });
        expect(initialForm('kick', s).cleanupId).toBe('none');
        expect(switchAction({ ...initialForm('warn'), reason: 'Spam' }, 'timeout', s)).toMatchObject({ reason: 'Spam', durationId: '10m' });
    });
});

describe('form behaviour', () => {
    it('defaults: timeout 1 hour, ban forever; switching keeps the reason and resets the rest', () => {
        expect(initialForm('timeout').durationId).toBe('1h');
        expect(initialForm('ban').durationId).toBe('forever');
        const b = switchAction({ ...initialForm('timeout'), reason: 'Spam', durationId: '1d' }, 'ban');
        expect(b).toMatchObject({ action: 'ban', reason: 'Spam', durationId: 'forever', cleanupId: 'none' });
    });
    it('"require a reason" blocks the primary button until one is typed (whitespace does not count)', () => {
        const f = F({ action: 'kick' });
        expect(blockedReason(f, true)).toMatch(/reason/i);
        expect(blockedReason({ ...f, reason: '   ' }, true)).toMatch(/reason/i);
        expect(blockedReason({ ...f, reason: 'Raid' }, true)).toBeNull();
        expect(blockedReason(f, false)).toBeNull();
    });
    it('a bad custom length blocks too, with its own message', () => {
        expect(blockedReason(F({ action: 'timeout', durationId: 'custom', customAmount: '99', customUnit: 'days' }), false)).toBe('At most 28 days.');
    });
    it('the primary button names the outcome', () => {
        expect(primaryLabel(F({ action: 'ban', durationId: '7d' }), 'Wren')).toBe('Ban Wren for 7 days');
        expect(primaryLabel(F({ action: 'ban' }), 'Wren')).toBe('Ban Wren forever');
        expect(primaryLabel(F({ action: 'timeout' }), 'Wren')).toBe('Time out Wren for 1 hour');
        expect(primaryLabel(F({ action: 'kick' }), 'Wren')).toBe('Kick Wren');
        expect(primaryLabel(F({ action: 'kick', cleanupId: '1d' }), 'Wren')).toBe('Kick Wren and delete messages');
        expect(primaryLabel(F({ action: 'warn' }), 'Wren')).toBe('Warn Wren');
    });
    it('the footer hint is honest about what cannot be undone', () => {
        expect(footerHint(F({ action: 'ban', cleanupId: '1h' }))).toBe("Deleted messages can't be brought back.");
        expect(footerHint(F({ action: 'kick', cleanupId: '7d' }))).toBe("Deleted messages can't be brought back.");
        expect(footerHint(F({ action: 'ban' }))).toBe('You can undo this for 10 seconds.');
        expect(footerHint(F({ action: 'kick' }))).toMatch(/rejoin/);
    });
    it('explains the consequences in plain words', () => {
        expect(consequences(F({ action: 'timeout' }), 'Wren').join(' ')).toMatch(/for 1 hour/);
        expect(consequences(F({ action: 'ban' }), 'Wren').join(' ')).toMatch(/stays until a moderator lifts it/);
        expect(consequences(F({ action: 'ban', durationId: '7d' }), 'Wren').join(' ')).toMatch(/lifts by itself/);
        expect(consequences(F({ action: 'kick', cleanupId: '1d' }), 'Wren').join(' ')).toMatch(/last day.*deleted.*not a ban/);
        expect(consequences(F({ action: 'warn' }), 'Wren').join(' ')).toMatch(/does not expire by itself/);
        expect(consequences(F({ action: 'warn' }), 'Wren', parseModSettings({ ladder: { enabled: false, warn_expiry_days: 30, steps: [] } })).join(' ')).toMatch(/stops counting after 30 days/);
    });
    it('chosenSeconds ignores duration for warn and kick', () => {
        expect(chosenSeconds(F({ action: 'kick' }))).toEqual({ seconds: null, error: null });
        expect(isSoftban(F({ action: 'kick', cleanupId: '1h' }))).toBe(true);
        expect(isSoftban(F({ action: 'ban', cleanupId: '1h' }))).toBe(false);
    });
});

describe('warn expiry choices', () => {
    it('with no server default the first choice is "Never" (omit the field); otherwise it is the server default and "Never" is not offered', () => {
        expect(expiryChoices(null).map(c => c.label)).toEqual(['Never', '7 days', '30 days', '90 days']);
        const s = parseModSettings({ ladder: { enabled: false, warn_expiry_days: 30, steps: [] } });
        expect(expiryChoices(s).map(c => c.label)).toEqual(['30 days (server default)', '7 days', '90 days']);
    });
});

describe('buildRequest', () => {
    it('ban: reason, duration and clean-up; forever omits the duration; nothing is ever null', () => {
        expect(buildRequest({ ...F({ action: 'ban', durationId: '7d', cleanupId: '1d' }), reason: '  Spam  ' })).toEqual({
            path: 'ban', body: { reason: 'Spam', duration_seconds: 604800, delete_message_seconds: 86400 },
        });
        expect(buildRequest(F({ action: 'ban' }))).toEqual({ path: 'ban', body: {} });
    });
    it('timeout goes to the mute route with duration_seconds', () => {
        expect(buildRequest({ ...F({ action: 'timeout', durationId: '10m' }), reason: 'Cool off' })).toEqual({ path: 'mute', body: { reason: 'Cool off', duration_seconds: 600 } });
    });
    it('kick carries only the reason; flags are sent ONLY when true', () => {
        expect(buildRequest(F({ action: 'kick' }))).toEqual({ path: 'kick', body: {} });
        expect(buildRequest(F({ action: 'kick' }), { confirmRecent: false, confirmDuplicate: false })).toEqual({ path: 'kick', body: {} });
        expect(buildRequest({ ...F({ action: 'kick' }), reason: 'x' }, { confirmRecent: true })).toEqual({ path: 'kick', body: { reason: 'x', confirm_recent: true } });
    });
    it('confirm_duplicate goes to ban and mute only', () => {
        expect(buildRequest(F({ action: 'ban' }), { confirmDuplicate: true }).body).toEqual({ confirm_duplicate: true });
        expect(buildRequest(F({ action: 'timeout' }), { confirmDuplicate: true, confirmRecent: true }).body).toEqual({ duration_seconds: 3600, confirm_recent: true, confirm_duplicate: true });
        expect(buildRequest(F({ action: 'kick' }), { confirmDuplicate: true }).body).toEqual({});
        expect(buildRequest(F({ action: 'warn' }), { confirmDuplicate: true }).body).toEqual({});
    });
    it('kick + clean-up is a SOFTBAN: delete_message_seconds, no duration, no confirm_duplicate', () => {
        expect(buildRequest({ ...F({ action: 'kick', cleanupId: '7d' }), reason: 'Spam wave' }, { confirmRecent: true, confirmDuplicate: true })).toEqual({
            path: 'softban', body: { reason: 'Spam wave', delete_message_seconds: 604800, confirm_recent: true },
        });
        expect(buildRequest(F({ action: 'kick', cleanupId: '1h' })).body).toEqual({ delete_message_seconds: 3600 });
    });
    it('warn: reason, expires_in_days (only when chosen), confirm_recent, report_id', () => {
        expect(buildRequest(F({ action: 'warn' }))).toEqual({ path: 'warn', body: {} });
        expect(buildRequest({ ...F({ action: 'warn', expiryId: '30' }), reason: 'x' }, { confirmRecent: true }, { reportId: 'r-1' })).toEqual({
            path: 'warn', body: { reason: 'x', expires_in_days: 30, confirm_recent: true, report_id: 'r-1' },
        });
    });
    it('a custom length is used as typed', () => {
        expect(buildRequest(F({ action: 'timeout', durationId: 'custom', customAmount: '2', customUnit: 'hours' })).body).toEqual({ duration_seconds: 7200 });
    });
    it('a reason longer than the app limit is cut, not rejected', () => {
        expect((buildRequest({ ...F({ action: 'kick' }), reason: 'x'.repeat(900) }).body.reason as string).length).toBe(300);
    });
});

describe('undo + messages', () => {
    it('timeouts and bans that deleted nothing can be undone; kick, warn, softban and a ban with clean-up cannot', () => {
        expect(undoPath(F({ action: 'timeout' }))).toBe('unmute');
        expect(undoPath(F({ action: 'ban' }))).toBe('unban');
        expect(undoPath(F({ action: 'ban', cleanupId: '1h' }))).toBeNull();
        expect(undoPath(F({ action: 'kick' }))).toBeNull();
        expect(undoPath(F({ action: 'kick', cleanupId: '1h' }))).toBeNull();
        expect(undoPath(F({ action: 'warn' }))).toBeNull();
    });
    it('the success line names the case when there is one', () => {
        expect(successMessage(F({ action: 'timeout' }), 'Wren', 59)).toBe('Wren is timed out for 1 hour. Case #59.');
        expect(successMessage(F({ action: 'kick' }), 'Wren')).toBe('Wren was kicked.');
        expect(successMessage(F({ action: 'kick', cleanupId: '1d' }), 'Wren', 4)).toBe('Wren was kicked and their messages from the last day were deleted. Case #4.');
    });
    it('a warn toast carries the ladder outcome', () => {
        const l = { step: 1, action: 'timeout', duration_s: 3600, applied: true, case_number: 9 };
        expect(successMessage(F({ action: 'warn' }), 'Wren', 8, l)).toBe('Wren was warned. Case #8. Also timed out for 1 hour.');
        expect(successMessage(F({ action: 'warn' }), 'Wren', 8, null)).toBe('Wren was warned. Case #8.');
        expect(ladderToast({ step: 2, action: 'ban', duration_s: null, applied: true })).toBe('Also banned.');
        expect(ladderToast({ step: 1, action: 'timeout', duration_s: 3600, applied: false, reason_skipped: 'protected' })).toBe('The automatic step was not applied (they hold a protected role).');
        expect(ladderToast({ step: 1, action: 'kick', duration_s: null, applied: false, reason_skipped: 'not_member' })).toMatch(/no longer a member/);
        expect(ladderToast({ step: 1, action: 'timeout', duration_s: 3600, applied: false, reason_skipped: 'automation' })).toBe('An automation handles this warning count, so the built-in step did not run.');
        expect(ladderToast(null)).toBeNull();
    });
});

describe('errors (contract section 4)', () => {
    it('branches on code, not on status or text', () => {
        expect(classifyModError(apiErr(403, { code: 'PROTECTED_ROLE', message: 'Protected.' }))).toEqual({ kind: 'protected', message: 'Protected.' });
        expect(classifyModError(apiErr(400, { code: 'REASON_REQUIRED', message: 'Needs a reason' })).kind).toBe('reason_required');
        expect(classifyModError(apiErr(409, { code: 'ALREADY_BANNED' })).kind).toBe('already_banned');
        expect(classifyModError(apiErr(409, { code: 'ALREADY_TIMED_OUT', muted_until: '2026-11-27T16:00:00Z' }))).toMatchObject({ kind: 'already_timed_out', mutedUntil: '2026-11-27T16:00:00Z' });
        expect(classifyModError(apiErr(503, { code: 'MIGRATION_PENDING' })).kind).toBe('pending');
        expect(classifyModError(apiErr(429)).kind).toBe('rate');
        expect(classifyModError(apiErr(404, { message: 'User not found' }))).toEqual({ kind: 'not_found', message: 'User not found' });
        expect(classifyModError(apiErr(403, { message: 'Missing permission' })).kind).toBe('forbidden');
        expect(classifyModError(apiErr(500, {})).kind).toBe('other');
        expect(classifyModError(new Error('offline')).kind).toBe('other');
    });
    it('RECENT_ACTION carries the case, and the server sends minutes_ago as a STRING', () => {
        const e = classifyModError(apiErr(409, { code: 'RECENT_ACTION', recent: { case_number: 7, action: 'warn', minutes_ago: '2.0' } }));
        expect(e).toMatchObject({ kind: 'recent', recent: { case_number: 7, action: 'warn', minutes_ago: 2 } });
        expect(parseRecent({ case_number: 7, action: 'ban', minutes_ago: 0.4 })).toEqual({ case_number: 7, action: 'ban', minutes_ago: 0.4 });
        expect(parseRecent({ action: 'ban' })).toBeNull();
        expect(parseRecent('x')).toBeNull();
    });
    it('words the recent action', () => {
        expect(recentText({ case_number: 7, action: 'warn', minutes_ago: 2 })).toBe('Case #7 (warn) 2 minutes ago.');
        expect(recentText({ case_number: 8, action: 'timeout', minutes_ago: 0.4 })).toBe('Case #8 (timeout) less than a minute ago.');
        expect(recentText({ case_number: 9, action: 'ban', minutes_ago: 1 })).toBe('Case #9 (ban) 1 minute ago.');
    });
    it('what can be overruled asks a question and names the flag; the rest is a plain refusal', () => {
        const ban = F({ action: 'ban' });
        const recent = classifyModError(apiErr(409, { code: 'RECENT_ACTION', recent: { case_number: 7, action: 'warn', minutes_ago: '2.0' } }));
        expect(confirmPromptFor(recent, ban)).toEqual({ flag: 'recent', text: 'Case #7 (warn) 2 minutes ago. Do it anyway?' });
        expect(confirmPromptFor(classifyModError(apiErr(409, { code: 'ALREADY_BANNED' })), ban)).toEqual({ flag: 'duplicate', text: 'Already banned. Replace the reason and length?' });
        expect(confirmPromptFor(classifyModError(apiErr(409, { code: 'ALREADY_TIMED_OUT', muted_until: '2026-11-27T16:00:00Z' })), F({ action: 'timeout' }))).toMatchObject({ flag: 'duplicate' });
        expect(confirmPromptFor(classifyModError(apiErr(403, { code: 'PROTECTED_ROLE', message: 'x' })), ban)).toBeNull();
    });
    it('a softban of a banned member says to unban instead (no confirm)', () => {
        const err = classifyModError(apiErr(409, { code: 'ALREADY_BANNED' }));
        const softban = F({ action: 'kick', cleanupId: '1h' });
        expect(confirmPromptFor(err, softban)).toBeNull();
        expect(refusalText(err, softban)).toBe('Already banned. Unban them instead of kicking.');
        expect(refusalText(classifyModError(apiErr(503, { code: 'MIGRATION_PENDING' })), F({ action: 'warn' }))).toMatch(/Warnings aren't available/);
    });
    it('an equal-or-higher role refusal says how to fix it (audit 2026-12-07)', () => {
        const err = classifyModError(apiErr(403, { message: 'Cannot moderate a member with an equal or higher role' }));
        expect(refusalText(err, F({ action: 'warn' }))).toMatch(/move your role above theirs in Server settings → Roles/);
        expect(refusalText(classifyModError(apiErr(403, { message: 'Missing permission' })), F({ action: 'warn' }))).toBe('Missing permission');
    });
});

describe('warn ladder preview', () => {
    it('is silent when the ladder is off', () => {
        expect(ladderPreview({ enabled: false, warnExpiryDays: null, steps: [] }, 2, null, NOW).text).toBeNull();
    });
    it('the 3rd warning in 30 days fires the timeout step', () => {
        const p = ladderPreview(LADDER, 2, null, NOW);
        expect(p.fires?.step).toMatchObject({ count: 3, action: 'timeout', duration_s: 3600 });
        expect(p.text).toBe('This would be their 3rd warning in 30 days, so they will also be timed out for 1 hour.');
    });
    it('below the first step it says how many more', () => {
        expect(ladderPreview(LADDER, 0, null, NOW).text).toBe('This would be their 1st open warning. 2 more within 30 days and they will be timed out for 1 hour.');
        expect(ladderPreview(LADDER, 1, null, NOW).text).toBe('This would be their 2nd open warning. One more within 30 days and they will be timed out for 1 hour.');
    });
    it('a 4th warning does not re-fire the "3" step (it points at the next one)', () => {
        const p = ladderPreview(LADDER, 3, null, NOW);
        expect(p.fires).toBeNull();
        expect(p.text).toBe('This would be their 4th open warning. One more within 30 days and they will be timed out for 1 day.');
    });
    it('uses each warning\'s age: warnings outside a step window do not count towards it', () => {
        const warns = [{ status: 'open', created_at: daysAgo(40), expires_at: null }, { status: 'open', created_at: daysAgo(35), expires_at: null }, { status: 'open', created_at: daysAgo(2), expires_at: null }];
        // 3 open warns, but only 1 inside 30 days: the new one is the 2nd in the 30-day window
        expect(ladderPreview(LADDER, 3, warns, NOW).fires).toBeNull();
        const inside = [{ status: 'open', created_at: daysAgo(20), expires_at: null }, { status: 'open', created_at: daysAgo(2), expires_at: null }];
        expect(ladderPreview(LADDER, 2, inside, NOW).fires?.step.count).toBe(3);
    });
    it('revoked and expired warnings do not count', () => {
        const warns = [{ status: 'revoked', created_at: daysAgo(1), expires_at: null }, { status: 'open', created_at: daysAgo(3), expires_at: new Date(NOW - 1000).toISOString() }, { status: 'open', created_at: daysAgo(1), expires_at: null }];
        expect(ladderPreview(LADDER, 1, warns, NOW).fires).toBeNull();
    });
    it('when one warn crosses several steps the most severe wins', () => {
        const stacked: ModLadder = { enabled: true, warnExpiryDays: null, steps: [{ count: 3, within_days: 30, action: 'timeout', duration_s: 3600 }, { count: 3, within_days: 90, action: 'ban', duration_s: null }, { count: 3, within_days: 7, action: 'kick' }] };
        expect(ladderPreview(stacked, 2, null, NOW).fires?.step.action).toBe('ban');
        expect(ladderPreview(stacked, 2, null, NOW).text).toMatch(/so they will also be banned\.$/);
    });
    it('ordinals', () => {
        expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
    });
});

describe('history (the real Case shape)', () => {
    it('reads cases: reason, duration, actor or label, status, ladder links', () => {
        const h = historyFromCases([
            aCase({ case_number: 59, action: 'timeout', duration_s: 3600, reason: 'Links', actor_username: null, actor_label: 'Automatic', actor_kind: 'ladder', automatic: true, ladder_step: 1, parent_case_number: 58 }),
            aCase({ case_number: 58, action: 'warn', status: 'revoked', actor_username: null, actor_label: null }),
            aCase({ case_number: 40, action: 'ban', duration_s: 7 * 86400, status: 'closed' }),
            aCase({ case_number: 39, action: 'brand_new_thing' }),
        ]);
        expect(h.map(i => [i.caseNumber, i.label, i.kind, i.by])).toEqual([
            [59, 'Timed out 1h', 'timeout', 'Automatic'], [58, 'Warned', 'warn', 'Someone'], [40, 'Banned 7d', 'ban', 'Kenji'], [39, 'brand new thing', 'other', 'Kenji'],
        ]);
        expect(h[0]).toMatchObject({ reason: 'Links', ladderStep: 1, parentCaseNumber: 58, automatic: true });
        expect(h[1].status).toBe('revoked');
    });
    it('the pre-warning uses the SERVER\'s window, skips revoked cases and unbans, and stops at the edge', () => {
        const items = historyFromCases([aCase({ case_number: 7, action: 'warn', created_at: ago(4) })]);
        expect(recentFromHistory(items, 10, NOW)).toMatchObject({ case_number: 7, action: 'warn' });
        expect(recentFromHistory(items, 4, NOW)).toBeNull();
        expect(recentFromHistory(items, 0, NOW)).toBeNull();
        expect(recentFromHistory(historyFromCases([aCase({ status: 'revoked', created_at: ago(1) })]), 10, NOW)).toBeNull();
        expect(recentFromHistory(historyFromCases([aCase({ action: 'unban', created_at: ago(1) }), aCase({ action: 'untimeout', created_at: ago(1) })]), 10, NOW)).toBeNull();
    });
});

describe('End timeout model', () => {
    const NOW = Date.parse('2026-11-28T12:00:00Z');
    const iso = (min: number) => new Date(NOW + min * 60_000).toISOString();
    it('the roster\'s muted_until wins while in the future', () => {
        expect(activeTimeoutUntil(iso(30), [], NOW)).toBe(iso(30));
    });
    it('falls back to the newest open, unexpired timeout case', () => {
        const cases = [
            { action: 'timeout', status: 'open', expires_at: iso(10) },
            { action: 'timeout', status: 'open', expires_at: iso(50) },
            { action: 'timeout', status: 'revoked', expires_at: iso(90) },
            { action: 'warn', status: 'open', expires_at: iso(90) },
        ];
        expect(activeTimeoutUntil(null, cases, NOW)).toBe(iso(50));
    });
    it('expired or missing means no timeout in force', () => {
        expect(activeTimeoutUntil(iso(-1), [{ action: 'timeout', status: 'open', expires_at: iso(-5) }], NOW)).toBeNull();
        expect(activeTimeoutUntil(undefined, [], NOW)).toBeNull();
        expect(activeTimeoutUntil('garbage', [{ action: 'timeout', status: 'open', expires_at: null }], NOW)).toBeNull();
    });
    it('only a MUTE_MEMBERS holder (or the owner / an administrator) can end one', () => {
        expect(canEndTimeout(Permissions.MUTE_MEMBERS, false)).toBe(true);
        expect(canEndTimeout(Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS, false)).toBe(false);
        expect(canEndTimeout(0n, true)).toBe(true);
        expect(canEndTimeout(Permissions.ADMINISTRATOR, false)).toBe(true);
    });
    it('sends the mute route with a length of 0 and says what happens', () => {
        expect(endTimeoutRequest()).toEqual({ path: 'mute', body: { duration_seconds: 0 } });
        expect(endTimeoutPrompt('Wren')).toMatch(/They will be told they can chat again/);
        expect(endTimeoutDone('Wren')).toBe("Wren's timeout ended.");
    });
    it('the timeout consequences say a timed-out member can still delete their own messages but not edit (D6)', () => {
        const f = { ...initialForm('timeout', null) };
        const text = consequences(f, 'Wren', null).join(' ');
        expect(text).toMatch(/cannot send messages, edit, react or speak/);
        expect(text).toMatch(/still delete their own messages/);
    });
});
