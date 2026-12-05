import { describe, it, expect } from 'vitest';
import {
    bucketForAge, isNewAccount, normalizeText, nearDuplicateKey, copyPasteGroups, isGhostPing, phraseMatcher, matchPhrase,
    isSelectable, filterSelectable, selectWave, defaultAlsoBan, inJoinWave, joinsHistogram, channelRates, posters,
    computeSignals, threatLevel, smoothThreat, raidJoinThreshold, elevatedJoinThreshold, standoutReasons, suspects,
    similarAccounts, pruneWaves, parseWaves, waveCoPosting, raidKeyToAction, rangeSelect, batches, mergeVoiceSince, WATCH_TTL_MS, THREAT,
    type RaidMessage, type RaidJoin, type MemberFacts, type SelectCtx, type RaidSignals, type AgeBucket,
} from './raidSignals';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
let mid = 0;
const msg = (userId: string, text: string, agoMs = 1000, o: Partial<RaidMessage> = {}): RaidMessage =>
    ({ id: `m${++mid}`, channelId: o.channelId ?? 'c1', userId, ts: NOW - agoMs, text, mentions: false, ...o });
const join = (userId: string, agoMs: number): RaidJoin => ({ userId, ts: NOW - agoMs });

describe('account age buckets', () => {
    it('boundaries: <1h, <1d, <30d, older (each upper bound exclusive)', () => {
        expect(bucketForAge(0)).toBe('lt1h');
        expect(bucketForAge(HOUR - 1)).toBe('lt1h');
        expect(bucketForAge(HOUR)).toBe('lt1d');
        expect(bucketForAge(24 * HOUR - 1)).toBe('lt1d');
        expect(bucketForAge(24 * HOUR)).toBe('lt30d');
        expect(bucketForAge(30 * 24 * HOUR - 1)).toBe('lt30d');
        expect(bucketForAge(30 * 24 * HOUR)).toBe('older');
    });
    it('a negative / NaN age (clock skew) is treated as brand new, never as old', () => {
        expect(bucketForAge(-5)).toBe('lt1h');
        expect(bucketForAge(Number.NaN)).toBe('lt1h');
    });
    it('"new" means under a day', () => {
        expect(['lt1h', 'lt1d', 'lt30d', 'older', undefined].map(b => isNewAccount(b as AgeBucket))).toEqual([true, true, false, false, false]);
    });
});

describe('text normalisation', () => {
    it('folds case, whitespace, zero-width and fullwidth characters', () => {
        expect(normalizeText('  FrEe\u200B  \uFF2E\uFF49\uFF54\uFF52\uFF4F\n\tnow ')).toBe('free nitro now');
        expect(normalizeText('a\uFEFFb\u2060c\u00ADd')).toBe('abcd');
    });
    it('near-duplicate key drops punctuation / emoji, folds mention targets and long letter runs', () => {
        expect(nearDuplicateKey('FREE nitro!!! 👉 discord.gift/abc')).toBe(nearDuplicateKey('free   nitro 👉👉 discord gift abc'));
        expect(nearDuplicateKey('heyyyyyy <@u:1111:bob> join')).toBe(nearDuplicateKey('heyyy <@u:2222:alice> join'));
        expect(nearDuplicateKey('hello world')).not.toBe(nearDuplicateKey('hello word'));
    });
});

describe('copy-paste groups', () => {
    it('groups different accounts posting the same text inside 5 minutes; one account repeating is not a group', () => {
        const ms = [msg('a', 'JOIN my server now!!'), msg('b', 'join my  server now'), msg('c', 'join\u200B my server now'), msg('d', 'join my server now', 6 * 60_000), msg('e', 'unique text here'), msg('e', 'unique text here')];
        const g = copyPasteGroups(ms, NOW);
        expect(g).toHaveLength(1);
        expect(g[0].userIds.sort()).toEqual(['a', 'b', 'c']); // d is outside the window
        expect(g[0].messageIds).toHaveLength(3);
    });
    it('short texts ("hi", "gm", "lol") never group', () => {
        expect(copyPasteGroups([msg('a', 'hi'), msg('b', 'hi'), msg('c', 'gm gm'), msg('d', 'gm gm')], NOW)).toEqual([]);
    });
    it('a hidden (non-spam) group stays hidden', () => {
        const ms = [msg('a', 'welcome to the server'), msg('b', 'welcome to the server')];
        const key = copyPasteGroups(ms, NOW)[0].key;
        expect(copyPasteGroups(ms, NOW, { hidden: new Set([key]) })).toEqual([]);
    });
    it('sorted by number of accounts', () => {
        const ms = [msg('a', 'buy cheap coins'), msg('b', 'buy cheap coins'), msg('x', 'free nitro here'), msg('y', 'free nitro here'), msg('z', 'free nitro here')];
        expect(copyPasteGroups(ms, NOW).map(g => g.userIds.length)).toEqual([3, 2]);
    });
});

describe('ghost pings', () => {
    const orig = { userId: 'a', ts: NOW - 4000, mentions: true };
    it('a mention deleted by its author within 5 s', () => {
        expect(isGhostPing(orig, 'a', NOW)).toBe(true);
        expect(isGhostPing(orig, 'a', orig.ts + 5000)).toBe(true);
    });
    it('not after 5 s, not deleted by someone else (a moderator), not without a mention', () => {
        expect(isGhostPing(orig, 'a', orig.ts + 5001)).toBe(false);
        expect(isGhostPing(orig, 'mod', NOW)).toBe(false);
        expect(isGhostPing({ ...orig, mentions: false }, 'a', NOW)).toBe(false);
        expect(isGhostPing(orig, 'a', orig.ts - 1)).toBe(false);
    });
});

describe('ban by phrase', () => {
    it('refuses under 3 characters', () => {
        expect(phraseMatcher('ab').ok).toBe(false);
        expect(phraseMatcher('  a  b ').ok).toBe(false);
        expect(phraseMatcher('abc').ok).toBe(true);
    });
    it('whole word only, case-insensitive, across whitespace and invisible characters', () => {
        const m = phraseMatcher('free nitro');
        if (!m.ok) throw new Error('matcher');
        expect(m.test('get FREE   nitro now')).toBe(true);
        expect(m.test('free\u200Bnitro')).toBe(false); // one glued word is not two words
        expect(m.test('freenitro')).toBe(false);
        expect(m.test('free nitrous')).toBe(false);
        const ape = phraseMatcher('ape');
        if (!ape.ok) throw new Error('matcher');
        expect(ape.test('grape')).toBe(false);
        expect(ape.test('ape!')).toBe(true);
    });
    it('links match as a phrase, and regex characters are literal', () => {
        const m = phraseMatcher('discord.gift/x');
        if (!m.ok) throw new Error('matcher');
        expect(m.test('go to discord.gift/x now')).toBe(true);
        expect(m.test('go to discordXgift/x now')).toBe(false);
    });
    it('matchPhrase respects the 5/15/30 minute window and counts per account', () => {
        const ms = [msg('a', 'scam link here', 60_000), msg('a', 'another scam link', 2 * 60_000), msg('b', 'scam', 20 * 60_000)];
        const r5 = matchPhrase(ms, 'scam', NOW, 5);
        expect(Array.isArray(r5) && r5.map(h => [h.userId, h.messageIds.length])).toEqual([['a', 2]]);
        const r30 = matchPhrase(ms, 'scam', NOW, 30);
        expect(Array.isArray(r30) && r30.length).toBe(2);
        expect(matchPhrase(ms, 'sc', NOW, 5)).toEqual({ error: expect.any(String) });
    });
});

describe('selectable', () => {
    const facts = new Map<string, MemberFacts>([['banned1', { banned: true }]]);
    const ctx: SelectCtx = { selfId: 'me', ownerId: 'owner', moderatorIds: new Set(['mod']), bannedIds: new Set(['banned2']), facts };
    it('never: self, owner, moderators, system, already banned (roster or this session)', () => {
        for (const id of ['me', 'owner', 'mod', 'system', '', 'banned1', 'banned2']) expect(isSelectable(id, ctx)).toBe(false);
        expect(isSelectable('random', ctx)).toBe(true);
    });
    it('filterSelectable keeps order and de-duplicates', () => {
        expect(filterSelectable(['x', 'mod', 'y', 'x', 'owner'], ctx)).toEqual(['x', 'y']);
    });
});

describe('join waves', () => {
    const joins = [join('a', 10_000), join('b', 20_000), join('c', 30_000), join('d', 9 * 60_000)];
    it('selectWave picks joins in the dragged range, either direction', () => {
        expect(selectWave(joins, NOW - 35_000, NOW - 5_000).sort()).toEqual(['a', 'b', 'c']);
        expect(selectWave(joins, NOW - 5_000, NOW - 35_000).sort()).toEqual(['a', 'b', 'c']);
    });
    it('"also ban" defaults on at >= half new accounts', () => {
        const age = (m: Record<string, AgeBucket>) => (id: string) => m[id];
        expect(defaultAlsoBan(['a', 'b'], age({ a: 'lt1h', b: 'older' }))).toBe(true);
        expect(defaultAlsoBan(['a', 'b', 'c'], age({ a: 'lt1h', b: 'older', c: 'lt30d' }))).toBe(false);
        expect(defaultAlsoBan([], age({}))).toBe(false);
    });
    it('inJoinWave needs 5 accounts within a minute of the join', () => {
        const wave = ['a', 'b', 'c', 'd', 'e'].map((u, i) => join(u, 1000 + i * 5000));
        expect(inJoinWave('c', wave)).toEqual({ inWave: true, size: 5 });
        expect(inJoinWave('c', wave.slice(0, 4)).inWave).toBe(false);
    });
});

describe('joins chart / channel rates / posters', () => {
    it('20 x 30 s bins over 10 minutes, split by age', () => {
        const ages: Record<string, AgeBucket> = { a: 'lt1h', b: 'older', c: 'lt1d' };
        const bins = joinsHistogram([join('a', 5_000), join('b', 6_000), join('c', 9.8 * 60_000), join('x', 11 * 60_000)], NOW, id => ages[id]);
        expect(bins).toHaveLength(20);
        expect(bins[19].counts).toEqual({ lt1h: 1, lt1d: 0, lt30d: 0, older: 1 });
        expect(bins[0].counts.lt1d).toBe(1);
        expect(bins.reduce((a, b) => a + b.total, 0)).toBe(3); // the 11-minute join is outside the chart
    });
    it('messages per minute per channel over the last minute', () => {
        const r = channelRates([msg('a', 'x', 1000, { channelId: 'c1' }), msg('b', 'y', 2000, { channelId: 'c1' }), msg('a', 'z', 70_000, { channelId: 'c2' })], NOW);
        expect([...r]).toEqual([['c1', 2]]);
    });
    it('posters: count and main channel', () => {
        const p = posters([msg('a', '1', 1000, { channelId: 'c2' }), msg('a', '2', 1000, { channelId: 'c2' }), msg('a', '3', 1000, { channelId: 'c1' }), msg('b', '4')], NOW);
        expect(p[0]).toMatchObject({ userId: 'a', count: 3, mainChannelId: 'c2' });
        expect(p[1]).toMatchObject({ userId: 'b', count: 1 });
    });
});

describe('threat level', () => {
    const base: RaidSignals = { msgsPerSec: 0, joinsPerMin: 0, joins10m: 0, joinAgeShare: { lt1h: 0, lt1d: 0, lt30d: 0, older: 0 }, newShare: 0, copyPasteAccounts: 0, ghostPings10m: 0, memberCount: 100 };
    it('join thresholds scale with sqrt(members) above their floors', () => {
        expect(raidJoinThreshold(100)).toBe(15);
        expect(raidJoinThreshold(10_000)).toBe(60);
        expect(elevatedJoinThreshold(100)).toBe(5);
        expect(elevatedJoinThreshold(10_000)).toBe(25);
    });
    it('a quiet server is CALM with no reasons', () => {
        expect(threatLevel(base)).toEqual({ level: 'CALM', score: 0, reasons: [] });
    });
    it('a busy-but-normal evening (4 msg/s, 3 joins/min of old accounts) stays CALM', () => {
        expect(threatLevel({ ...base, msgsPerSec: 4, joinsPerMin: 3, joins10m: 8, newShare: 0.1 }).level).toBe('CALM');
    });
    it('raid-line joins alone = RAID; busy-line joins alone = ELEVATED', () => {
        expect(threatLevel({ ...base, joinsPerMin: 15 }).level).toBe('RAID');
        expect(threatLevel({ ...base, joinsPerMin: 14 }).level).toBe('ELEVATED');
        expect(threatLevel({ ...base, joinsPerMin: 4 }).level).toBe('CALM');
    });
    it('6 accounts posting the same text = RAID; 3 = ELEVATED', () => {
        expect(threatLevel({ ...base, copyPasteAccounts: 6 }).level).toBe('RAID');
        expect(threatLevel({ ...base, copyPasteAccounts: 3 }).level).toBe('ELEVATED');
        expect(threatLevel({ ...base, copyPasteAccounts: 2 }).level).toBe('CALM');
    });
    it('signals add up: busy joins + mostly new accounts + ghost pings = RAID', () => {
        const t = threatLevel({ ...base, joinsPerMin: 6, joins10m: 10, newShare: 0.8, ghostPings10m: 2 });
        expect(t.score).toBe(2 + 2 + 1);
        expect(t.level).toBe('RAID');
        expect(t.reasons.map(r => r.key)).toEqual(['joins', 'new', 'ghost']);
    });
    it('new-account share needs enough joins to mean anything', () => {
        expect(threatLevel({ ...base, joins10m: 2, newShare: 1 }).reasons).toEqual([]);
        expect(threatLevel({ ...base, joins10m: 3, newShare: 0.5 }).score).toBe(1);
        expect(threatLevel({ ...base, joins10m: 5, newShare: 0.7 }).score).toBe(2);
    });
    it('message rate tiers', () => {
        expect(threatLevel({ ...base, msgsPerSec: 5 }).score).toBe(1);
        expect(threatLevel({ ...base, msgsPerSec: 12 }).score).toBe(2);
    });
    it('every reason says the number that drove it', () => {
        const t = threatLevel({ ...base, joinsPerMin: 20, msgsPerSec: 13.25 });
        expect(t.reasons[0].label).toMatch(/20 joins/);
        expect(t.reasons[1].label).toMatch(/13\.3 messages a second/);
    });
    it('smoothing: up at once, down only after 60 s at the lower level', () => {
        let s = smoothThreat({ shown: 'CALM', lowerSince: null }, 'RAID', NOW);
        expect(s.shown).toBe('RAID');
        s = smoothThreat(s, 'CALM', NOW + 1000);
        expect(s.shown).toBe('RAID');
        s = smoothThreat(s, 'ELEVATED', NOW + 30_000);
        expect(s.shown).toBe('RAID');
        s = smoothThreat(s, 'CALM', NOW + 1000 + THREAT.downgradeHoldMs);
        expect(s.shown).toBe('CALM');
        // a spike during the hold resets it
        let t = smoothThreat({ shown: 'ELEVATED', lowerSince: null }, 'CALM', NOW);
        t = smoothThreat(t, 'ELEVATED', NOW + 10_000);
        expect(t).toEqual({ shown: 'ELEVATED', lowerSince: null });
    });
    it('computeSignals from raw session data', () => {
        const ages: Record<string, AgeBucket> = { a: 'lt1h', b: 'lt1d', c: 'older', d: 'lt1h' };
        const joins = [join('a', 10_000), join('b', 20_000), join('c', 3 * 60_000), join('d', 11 * 60_000)];
        const ms = [msg('a', 'free nitro for all', 1000), msg('b', 'free nitro for all', 2000), msg('c', 'hello', 40_000),
            { ...msg('a', '<@u:1:x>', 9000, { mentions: true }), ghostPing: true, deletedAt: NOW - 8000 }];
        const s = computeSignals({ messages: ms, joins, now: NOW, ageOf: id => ages[id], memberCount: 100 });
        expect(s.joinsPerMin).toBe(2);
        expect(s.joins10m).toBe(3);
        expect(s.newShare).toBeCloseTo(2 / 3);
        expect(s.joinAgeShare.older).toBeCloseTo(1 / 3);
        expect(s.copyPasteAccounts).toBe(2);
        expect(s.ghostPings10m).toBe(1);
        expect(s.msgsPerSec).toBeCloseTo(3 / 30);
    });
});

describe('standouts, suspects, similar', () => {
    const facts = new Map<string, MemberFacts>([
        ['new1', { age: 'lt1h', joinedAt: NOW - 60_000 }],
        ['new2', { age: 'lt1h', joinedAt: NOW - 50_000 }],
        ['old', { age: 'older', joinedAt: NOW - 400 * 24 * HOUR }],
        ['kicked', { age: 'lt30d', joinedAt: NOW - 5 * 60_000, kicks24h: 2 }],
        ['mod', { age: 'lt1h', joinedAt: NOW - 60_000 }],
        ['quiet', { age: 'lt1h', joinedAt: NOW - 60_000 }],
    ]);
    const messages = [msg('new1', 'buy followers cheap', 1000), msg('new2', 'buy followers cheap', 2000), msg('mod', 'hello all', 3000), msg('old', 'buy followers cheap', 2500),
        { ...msg('old', '<@u:9:y>', 6000, { mentions: true }), ghostPing: true }];
    const ctx = () => {
        const groups = copyPasteGroups(messages, NOW);
        return { now: NOW, messages, joins: [] as RaidJoin[], facts, groups, selfId: 'me', ownerId: 'owner', moderatorIds: new Set(['mod']), bannedIds: new Set<string>() };
    };
    it('standout reasons are concrete and strongest first', () => {
        const r = standoutReasons('new1', ctx());
        expect(r.map(x => x.key)).toEqual(['age', 'copy']);
        expect(r[1].label).toMatch(/same text as 2 other accounts/);
        expect(standoutReasons('kicked', ctx()).map(x => x.key)).toEqual(['kicked', 'age']);
        expect(standoutReasons('nobody', ctx())).toEqual([]);
    });
    it('suspects: copy-paste 3+, ghost pings, kicked-and-back, fresh new posters; never moderators, never silent new accounts', () => {
        expect(suspects(ctx()).sort()).toEqual(['kicked', 'new1', 'new2', 'old']);
    });
    it('similar accounts: same wave, same new-account bucket, same text; moderators excluded', () => {
        const s = similarAccounts('new1', ctx());
        const ids = s.map(x => x.userId);
        expect(ids).toContain('new2');
        expect(ids).toContain('quiet');
        expect(ids).toContain('old'); // same text
        expect(ids).not.toContain('mod');
        expect(s.find(x => x.userId === 'new2')!.why.sort()).toEqual(['created', 'text', 'wave']);
    });
});

describe('watched waves', () => {
    it('expire after 30 days and parse defensively', () => {
        const w = [{ id: '1', createdAt: NOW - WATCH_TTL_MS, userIds: ['a'], label: '' }, { id: '2', createdAt: NOW - 1000, userIds: ['b'], label: 'x' }];
        expect(pruneWaves(w, NOW).map(x => x.id)).toEqual(['2']);
        expect(parseWaves(JSON.stringify(w), NOW).map(x => x.id)).toEqual(['2']);
        expect(parseWaves('not json', NOW)).toEqual([]);
        expect(parseWaves(JSON.stringify([{ id: 1 }, null, { id: 'z', createdAt: NOW, userIds: [1, 'q'] }]), NOW)).toEqual([{ id: 'z', createdAt: NOW, userIds: ['q'], label: '' }]);
    });
    it('warns when min(3, size) accounts of a wave post within 2 minutes', () => {
        const waves = [{ id: 'w', createdAt: NOW, userIds: ['a', 'b', 'c', 'd'], label: '' }, { id: 'p', createdAt: NOW, userIds: ['x', 'y'], label: '' }];
        expect(waveCoPosting(waves, [msg('a', '1'), msg('b', '2')], NOW)).toEqual([]);
        expect(waveCoPosting(waves, [msg('a', '1'), msg('b', '2'), msg('c', '3')], NOW).map(x => x.wave.id)).toEqual(['w']);
        expect(waveCoPosting(waves, [msg('x', '1'), msg('y', '2')], NOW).map(x => x.posting)).toEqual([['x', 'y']]);
        expect(waveCoPosting(waves, [msg('a', '1', 3 * 60_000), msg('b', '2'), msg('c', '3')], NOW)).toEqual([]);
    });
});

describe('keyboard + selection helpers', () => {
    it('maps the documented keys; modifiers disable them (Esc is the escape stack, not this map)', () => {
        expect(['b', 'K', 'Delete', 's', 'l', 'F', '/', 'x'].map(key => raidKeyToAction({ key }))).toEqual(['ban', 'kick', 'delete', 'suspects', 'lockdown', 'freeze', 'search', null]);
        expect(raidKeyToAction({ key: 'b', ctrlKey: true })).toBeNull();
        expect(raidKeyToAction({ key: 'k', metaKey: true })).toBeNull();
    });
    it('rangeSelect is inclusive either direction', () => {
        expect(rangeSelect(['a', 'b', 'c', 'd'], 'b', 'd')).toEqual(['b', 'c', 'd']);
        expect(rangeSelect(['a', 'b', 'c', 'd'], 'd', 'b')).toEqual(['b', 'c', 'd']);
        expect(rangeSelect(['a', 'b'], null, 'b')).toEqual(['b']);
        expect(rangeSelect(['a'], 'a', 'zz')).toEqual([]);
    });
    it('batches of 200', () => {
        expect(batches(Array.from({ length: 450 }, (_, i) => i), 200).map(b => b.length)).toEqual([200, 200, 50]);
    });
});

describe('voice durations', () => {
    it('keeps first-seen per room+person, marks people already there at open, drops leavers, returns prev when unchanged', () => {
        const a = mergeVoiceSince(new Map(), [{ key: 'v1', participants: ['x'] }], NOW, NOW - 1000);
        expect(a.get('v1:x')).toEqual({ ts: NOW, atOpen: true });
        const b = mergeVoiceSince(a, [{ key: 'v1', participants: ['x', 'y'] }], NOW + 60_000, NOW - 1000);
        expect(b.get('v1:x')).toEqual({ ts: NOW, atOpen: true });
        expect(b.get('v1:y')).toEqual({ ts: NOW + 60_000, atOpen: false });
        expect(mergeVoiceSince(b, [{ key: 'v1', participants: ['x', 'y'] }], NOW + 61_000, NOW - 1000)).toBe(b);
        const c = mergeVoiceSince(b, [{ key: 'v1', participants: ['y'] }], NOW + 62_000, NOW - 1000);
        expect([...c.keys()]).toEqual(['v1:y']);
    });
});
