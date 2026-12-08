import { describe, it, expect } from 'vitest';
import { Permissions, validateAutomation } from '@cipherline/shared';
import {
    AT_MAX, BOARD_NOT_COUNTED, EXCLUDED_MAX, activityLiveWords, bigNumber, boardBy, boardWithoutMe, chaseWords, createLevelBody, excludedWords, isLevelAutomation, levelDoc, levelModeBody, levelName, levelProblem, levelSentence, levelStateWords,
    levelsFromRows, mapLeaderboardError, mapLevelError, metricAmount, milestoneEffect, milestoneRows, nextLevelWords, normaliseLeaderboard, normaliseLevels, normaliseMe, parseAt, progressOf, pruneExcluded,
    ordinal, ownEmptyRow, rankBoard, sortTiers, switchOnPatch, stopCountingMessage, toggleExcluded, totalWords, tzProblem, updateLevelBody, voiceHours, type LevelRow,
} from './activityModel';
import { type AutomationRowView, type RoleLite } from './automationsModel';

const joinDoc = (role_id: string) => ({ ...levelDoc({ metric: 'messages', at: 1, role_id }), category: 'roles' as const, trigger: { kind: 'member_joined' as const } });
const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';
const ADMIN = '33333333-3333-4333-8333-333333333333';
const EVERY = '44444444-4444-4444-8444-444444444444';
const role = (id: string, name: string, perms: bigint, extra: Partial<RoleLite> = {}): RoleLite => ({ role_id: id, name, position: 1, permissions: perms.toString(), is_everyone: false, ...extra });
const ROLES = [role(R1, 'Regular', 0n), role(R2, 'Veteran', 0n), role(ADMIN, 'Boss', Permissions.ADMINISTRATOR), role(EVERY, '@everyone', 0n, { is_everyone: true })];
const row = (id: string, metric: 'messages' | 'voice_hours' | 'active_days', at: number, role_id: string, over: Partial<AutomationRowView> = {}): AutomationRowView => ({
    id, name: levelName(metric, at), category: 'activity', trigger_kind: 'activity_threshold', enabled: true, mode: 'test', paused_reason: null, paused_at: null, version: 3, runs_on: 'server',
    updated_at: '2026-01-01T00:00:00Z', automation: levelDoc({ metric, at, role_id }, 'test'), ...over,
});

describe('metric words', () => {
    it('singular and plural, with thousands separators', () => {
        expect(metricAmount('messages', 1)).toBe('1 message');
        expect(metricAmount('messages', 1000)).toBe('1,000 messages');
        expect(metricAmount('voice_hours', 1)).toBe('1 voice hour');
        expect(metricAmount('active_days', 7)).toBe('7 active days');
    });
    it('voice under an hour reads in minutes, an hour and over in hours with one decimal only when needed', () => {
        expect(totalWords('voice_hours', 0)).toBe('0 voice minutes');
        expect(totalWords('voice_hours', 1 / 60)).toBe('1 voice minute');
        expect(totalWords('voice_hours', 25 / 60)).toBe('25 voice minutes');
        expect(totalWords('voice_hours', 0.1)).toBe('6 voice minutes');
        expect(totalWords('voice_hours', 59.7 / 60)).toBe('1 voice hour'); // rounds up to the hour, never "60 voice minutes"
        expect(totalWords('voice_hours', 1)).toBe('1 voice hour');
        expect(totalWords('voice_hours', 1.5)).toBe('1.5 voice hours');
        expect(totalWords('voice_hours', 1.26)).toBe('1.3 voice hours');
        expect(totalWords('voice_hours', 2)).toBe('2 voice hours');
        expect(voiceHours(5400)).toBe(1.5);
    });
});

describe('parseAt (boundaries)', () => {
    it('accepts 1 and the maximum, with or without commas', () => {
        expect(parseAt('1')).toBe(1);
        expect(parseAt('1,000')).toBe(1000);
        expect(parseAt(' 200 ')).toBe(200);
        expect(parseAt(String(AT_MAX))).toBe(AT_MAX);
    });
    it('refuses zero, over the maximum, decimals, negatives, text and empty', () => {
        for (const bad of ['0', String(AT_MAX + 1), '1.5', '-3', 'ten', '', '  ', '1e3']) expect(parseAt(bad), bad).toBeNull();
    });
});

describe('normalisers never throw on junk', () => {
    it('me', () => {
        expect(normaliseMe(null)).toEqual({ counted_messages: 0, voice_seconds: 0, active_days: 0, opted_out: false, counting: false, pending_migration: false });
        expect(normaliseMe({ counted_messages: '12', voice_seconds: -4, active_days: 3, opted_out: true, counting: true }).counted_messages).toBe(12);
        expect(normaliseMe({ voice_seconds: -4 }).voice_seconds).toBe(0);
    });
    it('levels drop malformed rows and sort', () => {
        const v = normaliseLevels({ counting: true, levels: [{ metric: 'messages', at: 200, role_id: R2 }, { metric: 'messages', at: 50, role_id: R1 }, { metric: 'nope', at: 1, role_id: R1 }, { metric: 'messages', at: 0, role_id: R1 }, null, { metric: 'active_days', at: 3 }] });
        expect(v.counting).toBe(true);
        expect(v.levels.map(l => l.at)).toEqual([50, 200]);
        expect(normaliseLevels(undefined)).toEqual({ counting: false, levels: [] });
    });
    it('leaderboard', () => {
        expect(normaliseLeaderboard({ entries: [{ user_id: 'u1', counted_messages: 5, voice_seconds: 0, active_days: 1 }, { counted_messages: 4 }] })).toHaveLength(1);
        expect(normaliseLeaderboard(null)).toEqual([]);
    });
});

describe('time zone', () => {
    const known = ['UTC', 'America/Chicago'];
    it('every outcome', () => {
        expect(tzProblem('America/Chicago', known)).toBeNull();
        expect(tzProblem('', known)).toMatch(/Pick/);
        expect(tzProblem('x'.repeat(65), known)).toMatch(/too long/);
        expect(tzProblem('Mars/Olympus', known)).toMatch(/not a time zone/);
    });
});

describe('excluded channels', () => {
    it('toggles, dedupes and caps', () => {
        expect(toggleExcluded(['a'], 'b')).toEqual(['a', 'b']);
        expect(toggleExcluded(['a', 'b'], 'a')).toEqual(['b']);
        const full = Array.from({ length: EXCLUDED_MAX }, (_, i) => `c${i}`);
        expect(toggleExcluded(full, 'new')).toHaveLength(EXCLUDED_MAX);
        expect(toggleExcluded(full, 'c0')).toHaveLength(EXCLUDED_MAX - 1);
    });
    it('prunes deleted channels and words the list', () => {
        expect(pruneExcluded(['A', 'b'], ['a'])).toEqual(['A']);
        const nm = (id: string) => ({ a: 'general', b: 'memes', c: 'x' }[id] ?? '?');
        expect(excludedWords([], nm)).toBe('Every channel counts.');
        expect(excludedWords(['a', 'b'], nm)).toBe('Not counted in #general or #memes.');
        expect(excludedWords(['a', 'b', 'c'], nm)).toBe('Not counted in 3 channels.');
    });
});

describe('levels as automations', () => {
    it('the document passes the shared validator and starts as Test only', () => {
        const d = levelDoc({ metric: 'messages', at: 200, role_id: R1 });
        expect(d.mode).toBe('test');
        expect(d.name).toBe('Level: 200 messages');
        expect(validateAutomation(d).ok).toBe(true);
        expect(createLevelBody({ metric: 'voice_hours', at: 5, role_id: R1 }).automation.mode).toBe('test');
    });
    it('only the single add_role activity shape is a level', () => {
        expect(isLevelAutomation(levelDoc({ metric: 'messages', at: 1, role_id: R1 }))).toBe(true);
        expect(isLevelAutomation(joinDoc(R1))).toBe(false);
        expect(isLevelAutomation({ ...levelDoc({ metric: 'messages', at: 1, role_id: R1 }), conditions: [{ type: 'has_role', role_id: R2 }] })).toBe(false);
        expect(isLevelAutomation(null)).toBe(false);
    });
    it('lists levels from rows, with status words, ignoring other automations', () => {
        const rows = [
            row('a', 'messages', 200, R2, { mode: 'on' }), row('b', 'messages', 50, R1), row('c', 'active_days', 7, R1, { paused_reason: 'AUTHORITY' }), row('d', 'voice_hours', 2, R1, { enabled: false }),
            { ...row('e', 'messages', 9, R1), automation: joinDoc(R1), trigger_kind: 'member_joined' },
        ];
        const l = levelsFromRows(rows);
        expect(l.map(x => x.id)).toEqual(['b', 'a', 'd', 'c']);
        expect(l.map(x => x.status)).toEqual(['test', 'live', 'off', 'paused']);
        expect(levelStateWords(l[1])).toMatch(/within a few minutes/);
        expect(levelStateWords(l[0])).toMatch(/Test only/);
        expect(levelStateWords(l[3])).toMatch(/Paused/);
        expect(levelStateWords(l[2])).toBe('Off.');
        expect(levelSentence(l[0], id => (id === R1 ? 'Regular' : '?'))).toBe('At 50 messages give Regular');
    });
    it('edit and mode bodies carry the version we saw', () => {
        const l = levelsFromRows([row('a', 'messages', 200, R2, { mode: 'on', version: 7 })])[0];
        const u = updateLevelBody(l, { metric: 'messages', at: 300, role_id: R1 });
        expect(u.expected_version).toBe(7);
        expect(u.automation.mode).toBe('on');
        expect(u.automation.name).toBe('Level: 300 messages');
        expect(levelModeBody(l, 'test').automation.mode).toBe('test');
        expect(levelModeBody({ ...l, version: 9 }, 'on').expected_version).toBe(9);
        expect(updateLevelBody({ ...l, enabled: false }, { metric: 'messages', at: 1, role_id: R1 }).automation.enabled).toBe(false);
    });
});

describe('levelProblem (every refusal)', () => {
    const existing: LevelRow[] = levelsFromRows([row('a', 'messages', 200, R2)]);
    const ctx = { roles: ROLES, existing };
    it('accepts a good level', () => { expect(levelProblem({ metric: 'messages', at: 500, role_id: R1 }, ctx)).toBeNull(); });
    it('number bounds', () => {
        expect(levelProblem({ metric: 'messages', at: 0, role_id: R1 }, ctx)).toMatch(/whole number/);
        expect(levelProblem({ metric: 'messages', at: AT_MAX + 1, role_id: R1 }, ctx)).toMatch(/whole number/);
        expect(levelProblem({ metric: 'messages', at: 1.5, role_id: R1 }, ctx)).toMatch(/whole number/);
        expect(levelProblem({ metric: 'messages', at: AT_MAX, role_id: R1 }, ctx)).toBeNull();
        expect(levelProblem({ metric: 'messages', at: 1, role_id: R1 }, ctx)).toBeNull();
    });
    it('role refusals', () => {
        expect(levelProblem({ metric: 'messages', at: 5, role_id: '' }, ctx)).toMatch(/Pick the role/);
        expect(levelProblem({ metric: 'messages', at: 5, role_id: '99999999-9999-4999-8999-999999999999' }, ctx)).toMatch(/no longer exists/);
        expect(levelProblem({ metric: 'messages', at: 5, role_id: ADMIN }, ctx)).toMatch(/powerful/);
        expect(levelProblem({ metric: 'messages', at: 5, role_id: EVERY }, ctx)).toMatch(/@everyone/);
    });
    it('duplicates: same metric and number only, and editing keeps its own', () => {
        expect(levelProblem({ metric: 'messages', at: 200, role_id: R1 }, ctx)).toMatch(/already a level at 200 messages/);
        expect(levelProblem({ metric: 'active_days', at: 200, role_id: R1 }, ctx)).toBeNull();
        expect(levelProblem({ metric: 'messages', at: 200, role_id: R1 }, { ...ctx, ignoreId: 'a' })).toBeNull();
    });
    it('the automation cap blocks a new level but not an edit', () => {
        expect(levelProblem({ metric: 'messages', at: 5, role_id: R1 }, { ...ctx, atCap: true })).toMatch(/most automations/);
        expect(levelProblem({ metric: 'messages', at: 5, role_id: R1 }, { ...ctx, atCap: true, ignoreId: 'a' })).toBeNull();
    });
    it('a role whose permissions cannot be read counts as dangerous', () => {
        expect(levelProblem({ metric: 'messages', at: 5, role_id: R1 }, { ...ctx, roles: [{ ...ROLES[0], permissions: 'junk' }] })).toMatch(/powerful/);
    });
});

describe('progress', () => {
    const tiers = sortTiers([{ metric: 'messages' as const, at: 200, role_id: R2 }, { metric: 'messages' as const, at: 50, role_id: R1 }, { metric: 'voice_hours' as const, at: 2, role_id: R1 }]);
    it('next level and remaining, with the server rule value >= at', () => {
        const p = progressOf({ counted_messages: 50, voice_seconds: 0, active_days: 0 }, tiers);
        const m = p.find(x => x.metric === 'messages')!;
        expect(m.reached.map(t => t.at)).toEqual([50]);
        expect(m.next).toMatchObject({ at: 200, remaining: 150 });
        expect(m.pct).toBe(0);
        expect(nextLevelWords(m, () => 'Veteran')).toBe('Next level at 200 messages: 150 to go, gives Veteran.');
    });
    it('49 is not yet 50; the top of the ladder says so', () => {
        expect(progressOf({ counted_messages: 49, voice_seconds: 0, active_days: 0 }, tiers)[0].reached).toHaveLength(0);
        const top = progressOf({ counted_messages: 999, voice_seconds: 0, active_days: 0 }, tiers)[0];
        expect(top.next).toBeNull();
        expect(top.pct).toBe(100);
        expect(nextLevelWords(top, () => 'x')).toMatch(/last level for messages/);
    });
    it('percent runs from the last level reached', () => {
        expect(progressOf({ counted_messages: 125, voice_seconds: 0, active_days: 0 }, tiers)[0].pct).toBe(50);
    });
    it('voice is in hours', () => {
        const v = progressOf({ counted_messages: 0, voice_seconds: 3600, active_days: 0 }, tiers).find(x => x.metric === 'voice_hours')!;
        expect(v.value).toBe(1);
        expect(nextLevelWords(v, () => 'Regular')).toBe('Next level at 2 voice hours: 1 to go, gives Regular.');
    });
    it('metrics with no levels are left out; no levels at all is empty', () => {
        expect(progressOf({ counted_messages: 1, voice_seconds: 0, active_days: 0 }, []).length).toBe(0);
        expect(progressOf({ counted_messages: 1, voice_seconds: 0, active_days: 0 }, tiers).map(x => x.metric)).toEqual(['messages', 'voice_hours']);
    });
});

describe('live words', () => {
    it('off, on with no levels, on with some', () => {
        expect(activityLiveWords({ enabled: false, leaderboard: false, tz: 'UTC' }, [])).toMatch(/Off/);
        expect(activityLiveWords({ enabled: true, leaderboard: false, tz: 'UTC' }, [])).toMatch(/no levels yet.*leaderboard off/);
        const l = levelsFromRows([row('a', 'messages', 1, R1, { mode: 'on' }), row('b', 'messages', 2, R1)]);
        expect(activityLiveWords({ enabled: true, leaderboard: true, tz: 'America/Chicago' }, l)).toBe('Counting is on (days change at midnight in America/Chicago), 1 level on, 1 in test, leaderboard on.');
    });
});

describe('leaderboard rows', () => {
    const e = [
        { user_id: 'U1', counted_messages: 10, voice_seconds: 0, active_days: 2 },
        { user_id: 'u2', counted_messages: 10, voice_seconds: 0, active_days: 1 },
        { user_id: 'u3', counted_messages: 5, voice_seconds: 7200, active_days: 1 },
    ];
    it('ties on the ranked measure share a rank, names fall back, my row is marked case-insensitively', () => {
        const r = rankBoard(e, 'messages', id => (id === 'u2' ? 'Sam' : null), 'u1');
        expect(r.map(x => x.rank)).toEqual([1, 1, 3]);
        expect(r[0]).toMatchObject({ name: 'Member', mine: true, big: '10', unit: 'messages', pct: 100 });
        expect(r[1].name).toBe('Sam');
        expect(r[2]).toMatchObject({ pct: 50, detail: '5 messages, 2 voice hours, 1 active day' });
        expect(rankBoard([], 'messages', () => null, null)).toEqual([]);
    });
    it('ranks by the measure asked for, even when an older server sent the messages order', () => {
        const r = rankBoard(e, 'voice_hours', () => null, null);
        expect(r.map(x => x.user_id)).toEqual(['u3', 'U1', 'u2']);
        expect(r.map(x => x.rank)).toEqual([1, 2, 2]);
        expect(r[0]).toMatchObject({ big: '2', unit: 'hours', pct: 100 });
        expect(r[1]).toMatchObject({ big: '0', unit: 'min', pct: 0 });
        expect(rankBoard(e, 'active_days', () => null, null).map(x => x.user_id)).toEqual(['U1', 'u2', 'u3']);
    });
    it('a member with anything at all gets at least a sliver of bar', () => {
        const r = rankBoard([{ user_id: 'a', counted_messages: 1000, voice_seconds: 0, active_days: 1 }, { user_id: 'b', counted_messages: 1, voice_seconds: 0, active_days: 1 }], 'messages', () => null, null);
        expect(r[1].pct).toBe(3);
    });
    it('the API spells the measures messages, voice and days', () => {
        expect([boardBy('messages'), boardBy('voice_hours'), boardBy('active_days')]).toEqual(['messages', 'voice', 'days']);
    });
});

describe('big numbers', () => {
    it('reads the unit beside the number, singular when it is one; voice under an hour in minutes', () => {
        expect(bigNumber('messages', 4210)).toEqual({ big: '4,210', unit: 'messages' });
        expect(bigNumber('messages', 1)).toEqual({ big: '1', unit: 'message' });
        expect(bigNumber('voice_hours', 0.4)).toEqual({ big: '24', unit: 'min' });
        expect(bigNumber('voice_hours', 1)).toEqual({ big: '1', unit: 'hour' });
        expect(bigNumber('voice_hours', 61.54)).toEqual({ big: '61.5', unit: 'hours' });
        expect(bigNumber('active_days', 1)).toEqual({ big: '1', unit: 'day' });
    });
});

describe('how far to the next person up', () => {
    const board = (mine: string) => rankBoard([
        { user_id: 'a', counted_messages: 300, voice_seconds: 3600 * 3, active_days: 9 },
        { user_id: 'b', counted_messages: 120, voice_seconds: 1800, active_days: 9 },
        { user_id: 'c', counted_messages: 100, voice_seconds: 1500, active_days: 2 },
    ], 'messages', id => ({ a: 'Ada', b: 'Bo', c: 'Cy' } as Record<string, string>)[id], mine);
    it('says what it takes to pass the person just above (one more than the gap)', () => {
        expect(chaseWords(board('c'), 'messages')).toBe('21 messages to pass Bo.');
        expect(chaseWords(board('b'), 'messages')).toBe('181 messages to pass Ada.');
    });
    it('first place leads; nobody on the board says nothing', () => {
        expect(chaseWords(board('a'), 'messages')).toBe('You lead the board.');
        expect(chaseWords(board('zz'), 'messages')).toBeNull();
    });
    it('a tie says who you are level with', () => {
        const r = rankBoard([{ user_id: 'a', counted_messages: 5, voice_seconds: 0, active_days: 9 }, { user_id: 'b', counted_messages: 1, voice_seconds: 0, active_days: 9 }], 'active_days', id => id.toUpperCase(), 'b');
        expect(chaseWords(r, 'active_days')).toBe('Level with A for 1st.');
    });
    it('voice reads in minutes under an hour of gap', () => {
        const r = rankBoard([{ user_id: 'a', counted_messages: 0, voice_seconds: 3000, active_days: 1 }, { user_id: 'b', counted_messages: 0, voice_seconds: 1200, active_days: 1 }], 'voice_hours', id => id, 'b');
        expect(chaseWords(r, 'voice_hours')).toBe('30 voice minutes to pass a.');
    });
    it('ordinals', () => {
        expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st']);
    });
});

describe('switching counting on picks the owner\'s zone', () => {
    it('an unset zone gets this device\'s zone; a chosen one is left alone', () => {
        expect(switchOnPatch({ tz: 'UTC' }, 'America/Chicago')).toEqual({ enabled: true, tz: 'America/Chicago' });
        expect(switchOnPatch({ tz: 'Europe/Berlin', tz_chosen: true }, 'America/Chicago')).toEqual({ enabled: true });
        expect(switchOnPatch({ tz: 'UTC' }, '')).toEqual({ enabled: true });
    });
});

describe('my own row when I am not counted yet', () => {
    const rows = rankBoard([{ user_id: 'u2', counted_messages: 4, voice_seconds: 0, active_days: 1 }], 'messages', () => 'Sam', 'u1');
    it('a member with no row gets their own row with zeros, ranked nowhere, in the board\'s measure', () => {
        expect(ownEmptyRow(rows, 'messages', 'u1', 'Ada', false)).toMatchObject({ rank: 0, user_id: 'u1', name: 'Ada', big: '0', unit: 'messages', pct: 0, mine: true });
        expect(ownEmptyRow(rows, 'voice_hours', 'u1', 'Ada', false)).toMatchObject({ big: '0', unit: 'min' });
    });
    it('nothing is added when they are already on the board, opted out, or unknown', () => {
        expect(ownEmptyRow(rankBoard([{ user_id: 'u1', counted_messages: 1, voice_seconds: 0, active_days: 1 }], 'messages', () => 'Ada', 'u1'), 'messages', 'u1', 'Ada', false)).toBeNull();
        expect(ownEmptyRow(rows, 'messages', 'u1', 'Ada', true)).toBeNull();
        expect(ownEmptyRow(rows, 'messages', null, 'Ada', false)).toBeNull();
    });
});

describe('leaderboard without me (screen 23: opting out keeps the board, minus you)', () => {
    const e = [
        { user_id: 'U1', counted_messages: 10, voice_seconds: 0, active_days: 2 },
        { user_id: 'u2', counted_messages: 8, voice_seconds: 0, active_days: 1 },
    ];
    it('counted: the board as the server sent it', () => {
        expect(boardWithoutMe(e, 'u1', false)).toEqual(e);
    });
    it('opted out: my row (any case) is dropped, everyone else stays and is re-ranked', () => {
        const rest = boardWithoutMe(e, 'u1', true);
        expect(rest.map(x => x.user_id)).toEqual(['u2']);
        expect(rankBoard(rest, 'messages', () => null, 'u1')).toEqual([expect.objectContaining({ rank: 1, user_id: 'u2', mine: false })]);
    });
    it('opted out but the server already left me off: unchanged; no user id: unchanged', () => {
        expect(boardWithoutMe([e[1]], 'u1', true)).toEqual([e[1]]);
        expect(boardWithoutMe(e, null, true)).toEqual(e);
    });
    it('the quiet line is one plain sentence', () => expect(BOARD_NOT_COUNTED).toBe('You are not counted, so you are not on the leaderboard.'));
});

describe('milestones (screen 22: what happens at each one, from the server\'s member read)', () => {
    const tiers = [
        { metric: 'active_days' as const, at: 7, role_id: R2 },
        { metric: 'messages' as const, at: 200, role_id: R2 },
        { metric: 'messages' as const, at: 50, role_id: R1 },
    ];
    const me = { counted_messages: 120, voice_seconds: 0, active_days: 7, opted_out: false };
    it('sorted like the levels, with the amount in words and the role they give', () => {
        const rows = milestoneRows(tiers, me);
        expect(rows.map(r => [r.metric, r.at, r.role_id])).toEqual([['messages', 50, R1], ['messages', 200, R2], ['active_days', 7, R2]]);
        expect(rows[0].amount).toBe(metricAmount('messages', 50));
        expect(new Set(rows.map(r => r.key)).size).toBe(3);
    });
    it('reached is the server\'s rule (value >= at), boundary included', () => {
        expect(milestoneRows(tiers, me).map(r => r.reached)).toEqual([true, false, true]);
        expect(milestoneRows(tiers, { ...me, counted_messages: 49 })[0].reached).toBe(false);
        expect(milestoneRows(tiers, { ...me, counted_messages: 50 })[0].reached).toBe(true);
    });
    it('not counted (opted out) or not loaded: nothing to measure against, so no reached state', () => {
        expect(milestoneRows(tiers, { ...me, opted_out: true }).every(r => r.reached === null)).toBe(true);
        expect(milestoneRows(tiers, null).every(r => r.reached === null)).toBe(true);
    });
    it('no levels: no milestones', () => expect(milestoneRows([], me)).toEqual([]));
    it('the only effect said is the role', () => expect(milestoneEffect('Regular')).toBe('You get the Regular role.'));
});

describe('errors', () => {
    const http = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });
    it('leaderboard 404 is a state, 429 and others are words', () => {
        expect(mapLeaderboardError(http(404)).kind).toBe('disabled');
        expect(mapLeaderboardError(http(429)).kind).toBe('rate');
        expect(mapLeaderboardError(http(500)).message).toBe('The leaderboard did not load.');
        expect(mapLeaderboardError(new Error('net')).kind).toBe('other');
    });
    it('level save errors use the shared map', () => {
        expect(mapLevelError(http(409, { code: 'STALE_VERSION' })).kind).toBe('stale');
        expect(mapLevelError(http(400, { code: 'ROLE_DANGEROUS' })).kind).toBe('invalid');
        expect(mapLevelError(http(400, { code: 'AUTOMATION_CAP' })).kind).toBe('cap');
        expect(mapLevelError(http(403)).kind).toBe('forbidden');
        expect(mapLevelError(http(404)).kind).toBe('not_found');
        expect(mapLevelError(http(503, { code: 'MIGRATION_PENDING' })).kind).toBe('pending');
        expect(mapLevelError(new Error('x')).message).toMatch(/did not save/);
    });
});

describe('the "Stop counting activity?" sentence', () => {
    it('says how many members lose their totals, and that it cannot be undone', () => {
        expect(stopCountingMessage(413)).toContain('the totals of 413 members');
        expect(stopCountingMessage(1)).toContain('the totals of 1 member:');
        expect(stopCountingMessage(413)).toContain('It cannot be undone.');
        expect(stopCountingMessage(413)).toContain('leaderboard switches off too, and comes back');
    });
    it('still plain while the count is unknown, or when nobody has totals yet', () => {
        expect(stopCountingMessage(null)).toContain("every member's totals");
        expect(stopCountingMessage(0)).toContain('no member has any yet');
    });
});
