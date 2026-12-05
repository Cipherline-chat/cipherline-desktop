import { describe, expect, it } from 'vitest';
import { Permissions } from '@cipherline/shared';
import type { RosterMember, RosterRole } from '../../../utils/serverRosterCache';
import type { UserStatus } from '../../../utils/userStatusModel';
import {
    EMPTY_FILTERS, NO_ROLE, activeFilterCount, countMembers, displayName, filterMembers, fold, formatCount, handleOf, hasAnyFilter,
    joinedAgo, joinedWithin, matchesQuery, orderedRoles, outranks, pruneSelection, selectAllListed, selectRange, selectionState,
    sortMembers, splitByRank, timeLeft, timedOutUntil, toggleAllListed, toggleSelected, topRolePosition, viewerCaps,
    type ListContext, type MemberFilters,
} from './memberListModel';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const mem = (user_id: string, o: Partial<RosterMember> = {}): RosterMember => ({
    user_id, username: user_id, discriminator: null, nickname: null, avatar_url: null, status: 'offline',
    joined_at: iso(DAY), muted_until: null, role_ids: [], ...o,
});
const role = (role_id: string, position: number, is_everyone = false): RosterRole =>
    ({ role_id, name: role_id, color: -1, position, hoisted: false, is_everyone });

const ROLES = [role('everyone', 0, true), role('admin', 9), role('mod', 5), role('vip', 2)];
const rolePos = new Map(ROLES.map(r => [r.role_id, r.position]));

const presence: Record<string, UserStatus> = {};
const ctx = (o: Partial<ListContext> = {}): ListContext => ({
    now: NOW, statusOf: m => presence[m.user_id] ?? 'offline', rolePos, proSet: null, ownerId: 'owner', ...o,
});
const f = (o: Partial<MemberFilters> = {}): MemberFilters => ({ ...EMPTY_FILTERS, ...o });
const ids = (rows: readonly RosterMember[]) => rows.map(m => m.user_id);

describe('names and search', () => {
    it('display name: a real nickname wins, a blank one falls back to the username', () => {
        expect(displayName(mem('a', { username: 'alice', nickname: 'Ali' }))).toBe('Ali');
        expect(displayName(mem('a', { username: 'alice', nickname: '   ' }))).toBe('alice');
        expect(displayName(mem('a', { username: '', nickname: null }))).toBe('Unknown member');
    });
    it('handle pads the discriminator to four digits and leaves a missing one off', () => {
        expect(handleOf({ username: 'bo', discriminator: 42 })).toBe('bo#0042');
        expect(handleOf({ username: 'bo', discriminator: 12345 })).toBe('bo#12345');
        expect(handleOf({ username: 'bo', discriminator: null })).toBe('bo');
    });
    it('fold lower-cases and strips accents', () => {
        expect(fold('JOSÉ Ñandú')).toBe('jose nandu');
    });
    it('matches nickname, username or handle as a substring, ignoring case and accents', () => {
        const m = mem('7f3a9c00-0000-4000-8000-000000000001', { username: 'José', discriminator: 7, nickname: 'Captain Ünder' });
        for (const q of ['jos', 'JOSE', 'josé#0007', '#0007', 'under', 'tain u', '  jos  ']) expect(matchesQuery(m, q), q).toBe(true);
        expect(matchesQuery(m, 'zzz')).toBe(false);
    });
    it('matches a user id by prefix only (a pasted id finds its member, a fragment from the middle does not)', () => {
        const m = mem('7f3a9c00-0000-4000-8000-000000000001', { username: 'x' });
        expect(matchesQuery(m, '7F3A9C')).toBe(true);
        expect(matchesQuery(m, '7f3a9c00-0000-4000-8000-000000000001')).toBe(true);
        expect(matchesQuery(m, '4000-8000')).toBe(false);
    });
    it('a blank query matches everyone', () => {
        expect(matchesQuery(mem('a'), '')).toBe(true);
        expect(matchesQuery(mem('a'), '   ')).toBe(true);
    });
});

describe('time helpers', () => {
    it('timedOutUntil: only a future, parseable muted_until counts', () => {
        expect(timedOutUntil({ muted_until: null }, NOW)).toBeNull();
        expect(timedOutUntil({ muted_until: iso(1) }, NOW)).toBeNull();
        expect(timedOutUntil({ muted_until: new Date(NOW).toISOString() }, NOW)).toBeNull();
        expect(timedOutUntil({ muted_until: 'garbage' }, NOW)).toBeNull();
        expect(timedOutUntil({ muted_until: iso(-HOUR) }, NOW)).toBe(NOW + HOUR);
    });
    it('joined windows: strictly inside the window, and "over a year" from exactly 365 days', () => {
        expect(joinedWithin('', 0, NOW)).toBe(true);
        expect(joinedWithin('24h', NOW - DAY + 1, NOW)).toBe(true);
        expect(joinedWithin('24h', NOW - DAY, NOW)).toBe(false);
        expect(joinedWithin('7d', NOW - 7 * DAY + 1, NOW)).toBe(true);
        expect(joinedWithin('7d', NOW - 7 * DAY, NOW)).toBe(false);
        expect(joinedWithin('30d', NOW - 29 * DAY, NOW)).toBe(true);
        expect(joinedWithin('90d', NOW - 91 * DAY, NOW)).toBe(false);
        expect(joinedWithin('over_1y', NOW - 365 * DAY, NOW)).toBe(true);
        expect(joinedWithin('over_1y', NOW - 365 * DAY + 1, NOW)).toBe(false);
        // An unknown join date (unparseable → 0) is never "over a year ago".
        expect(joinedWithin('over_1y', 0, NOW)).toBe(false);
    });
    it('joinedAgo and timeLeft read naturally at each step', () => {
        expect(joinedAgo(0, NOW)).toBe('—');
        expect(joinedAgo(NOW - 30_000, NOW)).toBe('just now');
        expect(joinedAgo(NOW - 5 * MIN, NOW)).toBe('5 min ago');
        expect(joinedAgo(NOW - 3 * HOUR, NOW)).toBe('3 h ago');
        expect(joinedAgo(NOW - DAY, NOW)).toBe('1 day ago');
        expect(joinedAgo(NOW - 12 * DAY, NOW)).toBe('12 days ago');
        expect(joinedAgo(NOW - 120 * DAY, NOW)).toBe('3 mo ago');
        expect(joinedAgo(NOW - 800 * DAY, NOW)).toBe('2 yr ago');
        expect(joinedAgo(NOW + HOUR, NOW)).toBe('just now');
        expect(timeLeft(NOW + 10_000, NOW)).toBe('1 min left');
        expect(timeLeft(NOW + 38 * MIN, NOW)).toBe('38 min left');
        expect(timeLeft(NOW + 5 * HOUR, NOW)).toBe('5 h left');
        expect(timeLeft(NOW + DAY + 1, NOW)).toBe('2 days left');
        expect(timeLeft(NOW + DAY, NOW)).toBe('1 day left');
        expect(formatCount(2431)).toBe('2,431');
    });
});

describe('filterMembers', () => {
    const rows = [
        mem('a', { username: 'alice', role_ids: ['mod'], joined_at: iso(HOUR) }),
        mem('b', { username: 'bob', role_ids: ['vip', 'admin'], joined_at: iso(10 * DAY), member_since: '2019-03-01' }),
        mem('c', { username: 'carol', role_ids: [], joined_at: iso(400 * DAY), muted_until: iso(-HOUR) }),
        mem('d', { username: 'dave', role_ids: [], joined_at: iso(2 * DAY), muted_until: iso(HOUR) }),
    ];
    Object.assign(presence, { a: 'online', b: 'dnd', c: 'away' });

    it('no filters: everyone, in the order given', () => {
        expect(ids(filterMembers(rows, EMPTY_FILTERS, ctx()))).toEqual(['a', 'b', 'c', 'd']);
    });
    it('roles are any-of, and "No roles" picks members with none', () => {
        expect(ids(filterMembers(rows, f({ roleIds: ['mod', 'vip'] }), ctx()))).toEqual(['a', 'b']);
        expect(ids(filterMembers(rows, f({ roleIds: [NO_ROLE] }), ctx()))).toEqual(['c', 'd']);
        expect(ids(filterMembers(rows, f({ roleIds: [NO_ROLE, 'admin'] }), ctx()))).toEqual(['b', 'c', 'd']);
        expect(ids(filterMembers(rows, f({ roleIds: ['ghost'] }), ctx()))).toEqual([]);
    });
    it('status is any-of over live presence; anything unknown counts as offline', () => {
        expect(ids(filterMembers(rows, f({ statuses: ['online', 'dnd'] }), ctx()))).toEqual(['a', 'b']);
        expect(ids(filterMembers(rows, f({ statuses: ['offline'] }), ctx()))).toEqual(['d']);
        const odd = ctx({ statusOf: () => 'invisible' as UserStatus });
        expect(ids(filterMembers(rows, f({ statuses: ['offline'] }), odd))).toEqual(['a', 'b', 'c', 'd']);
    });
    it('joined, timed out, from Discord and Pro each narrow, and they combine with AND', () => {
        expect(ids(filterMembers(rows, f({ joined: '7d' }), ctx()))).toEqual(['a', 'd']);
        expect(ids(filterMembers(rows, f({ joined: 'over_1y' }), ctx()))).toEqual(['c']);
        expect(ids(filterMembers(rows, f({ timedOut: true }), ctx()))).toEqual(['c']);
        expect(ids(filterMembers(rows, f({ imported: true }), ctx()))).toEqual(['b']);
        expect(ids(filterMembers(rows, f({ proOnly: true }), ctx({ proSet: new Set(['a', 'd']) })))).toEqual(['a', 'd']);
        expect(ids(filterMembers(rows, f({ proOnly: true }), ctx({ proSet: null })))).toEqual([]);
        expect(ids(filterMembers(rows, f({ roleIds: [NO_ROLE], joined: '7d' }), ctx()))).toEqual(['d']);
        expect(ids(filterMembers(rows, f({ query: 'a', statuses: ['online', 'away'] }), ctx()))).toEqual(['a', 'c']);
    });
    it('counts what is narrowing the list (search is not a filter)', () => {
        expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
        expect(activeFilterCount(f({ roleIds: ['a', 'b'], statuses: ['online'], joined: '7d', timedOut: true, imported: true, proOnly: true }))).toBe(6);
        expect(hasAnyFilter(f({ query: '  ' }))).toBe(false);
        expect(hasAnyFilter(f({ query: 'x' }))).toBe(true);
        expect(hasAnyFilter(f({ imported: true }))).toBe(true);
    });
    it('countMembers feeds the menus', () => {
        const c = countMembers(rows, ctx());
        expect(Object.fromEntries(c.byRole)).toEqual({ mod: 1, vip: 1, admin: 1 });
        expect(c.noRole).toBe(2);
        expect(c.byStatus).toEqual({ online: 1, away: 1, dnd: 1, offline: 1 });
        expect(c.timedOut).toBe(1);
        expect(c.imported).toBe(1);
    });
    it('orderedRoles: highest first, never @everyone', () => {
        expect(orderedRoles(ROLES).map(r => r.role_id)).toEqual(['admin', 'mod', 'vip']);
    });
});

describe('sortMembers', () => {
    const rows = [
        mem('u3', { username: 'user10', joined_at: iso(3 * DAY), role_ids: ['vip'] }),
        mem('u1', { username: 'user2', joined_at: iso(1 * DAY), role_ids: [] }),
        mem('owner', { username: 'zed', joined_at: iso(30 * DAY), role_ids: [] }),
        mem('u2', { username: 'Émile', joined_at: iso(2 * DAY), role_ids: ['admin', 'vip'] }),
        mem('u4', { username: 'amy', joined_at: iso(2 * DAY), role_ids: ['mod'] }),
    ];
    Object.assign(presence, { u3: 'away', u1: 'dnd', owner: 'online', u2: 'offline', u4: 'online' });

    it('newest first by default, ties broken by name', () => {
        expect(ids(sortMembers(rows, 'joined_desc', ctx()))).toEqual(['u1', 'u4', 'u2', 'u3', 'owner']);
    });
    it('oldest first', () => {
        expect(ids(sortMembers(rows, 'joined_asc', ctx()))).toEqual(['owner', 'u3', 'u4', 'u2', 'u1']);
    });
    it('names: accents ignored, numbers in order ("user2" before "user10")', () => {
        expect(ids(sortMembers(rows, 'name_asc', ctx()))).toEqual(['u4', 'u2', 'u1', 'u3', 'owner']);
        expect(ids(sortMembers(rows, 'name_desc', ctx()))).toEqual(['owner', 'u3', 'u1', 'u2', 'u4']);
    });
    it('highest role: the owner first, members with no role last', () => {
        expect(ids(sortMembers(rows, 'role_desc', ctx()))).toEqual(['owner', 'u2', 'u4', 'u3', 'u1']);
    });
    it('online first: online, do not disturb, away, offline', () => {
        expect(ids(sortMembers(rows, 'status', ctx()))).toEqual(['u4', 'owner', 'u1', 'u3', 'u2']);
    });
    it('equal names fall back to user id, so the order is total; the input is never mutated', () => {
        const twins = [mem('b', { username: 'same' }), mem('a', { username: 'same' })];
        const before = ids(twins);
        expect(ids(sortMembers(twins, 'name_asc', ctx()))).toEqual(['a', 'b']);
        expect(ids(sortMembers(twins, 'name_desc', ctx()))).toEqual(['b', 'a']);
        expect(ids(twins)).toEqual(before);
    });
});

describe('selection', () => {
    const order = ['a', 'b', 'c', 'd', 'e'];
    it('toggle returns a new set', () => {
        const s0 = new Set(['a']);
        const s1 = toggleSelected(s0, 'b');
        expect([...s1]).toEqual(['a', 'b']);
        expect([...toggleSelected(s1, 'a')]).toEqual(['b']);
        expect([...s0]).toEqual(['a']);
    });
    it('shift range works in either direction and can clear a run', () => {
        expect([...selectRange(new Set(), order, 'b', 'd', true)].sort()).toEqual(['b', 'c', 'd']);
        expect([...selectRange(new Set(), order, 'd', 'b', true)].sort()).toEqual(['b', 'c', 'd']);
        expect([...selectRange(new Set(order), order, 'b', 'd', false)].sort()).toEqual(['a', 'e']);
    });
    it('a range whose anchor was filtered away touches only the clicked row; an unlisted target changes nothing', () => {
        expect([...selectRange(new Set(['z']), order, 'gone', 'c', true)].sort()).toEqual(['c', 'z']);
        expect([...selectRange(new Set(['z']), order, null, 'c', true)].sort()).toEqual(['c', 'z']);
        expect([...selectRange(new Set(['z']), order, 'a', 'gone', true)]).toEqual(['z']);
    });
    it('header state is measured against the listed rows only', () => {
        expect(selectionState(new Set(), order)).toBe('none');
        expect(selectionState(new Set(['x']), order)).toBe('none');
        expect(selectionState(new Set(['a', 'x']), order)).toBe('some');
        expect(selectionState(new Set(order), order)).toBe('all');
        expect(selectionState(new Set(['a']), [])).toBe('none');
    });
    it('header toggle: all selectable listed rows on, then off; picks outside the list are kept', () => {
        const selectable = (id: string) => id !== 'c';
        const on = toggleAllListed(new Set(['z']), order, selectable);
        expect([...on].sort()).toEqual(['a', 'b', 'd', 'e', 'z']);
        const off = toggleAllListed(on, order, selectable);
        expect([...off]).toEqual(['z']);
        // Nothing selectable listed: no change.
        expect([...toggleAllListed(new Set(['z']), ['c'], selectable)]).toEqual(['z']);
    });
    it('"Select all N" adds every selectable listed row and keeps the rest', () => {
        expect([...selectAllListed(new Set(['z', 'a']), order, id => id !== 'e')].sort()).toEqual(['a', 'b', 'c', 'd', 'z']);
    });
    it('prune drops members who left; the same Set comes back when nothing changed', () => {
        const s = new Set(['a', 'b']);
        expect(pruneSelection(s, new Set(['a', 'b', 'c']))).toBe(s);
        expect([...pruneSelection(s, new Set(['b']))]).toEqual(['b']);
    });
});

describe('what the viewer may do (UX mirror of the server checks)', () => {
    it('owner and ADMINISTRATOR get everything', () => {
        for (const c of [viewerCaps(0n, true), viewerCaps(Permissions.ADMINISTRATOR, false)]) {
            expect(c).toMatchObject({ assignRoles: true, nickname: true, warn: true, timeout: true, kick: true, ban: true, bulk: true });
        }
    });
    it('each permission unlocks its own actions only', () => {
        expect(viewerCaps(Permissions.MUTE_MEMBERS, false)).toMatchObject({ warn: true, timeout: true, kick: false, ban: false, assignRoles: false, bulk: true });
        expect(viewerCaps(Permissions.KICK_MEMBERS, false)).toMatchObject({ kick: true, ban: false, warn: false, bulk: true });
        expect(viewerCaps(Permissions.BAN_MEMBERS, false)).toMatchObject({ ban: true, kick: false, bulk: true });
        expect(viewerCaps(Permissions.MANAGE_ROLES, false)).toMatchObject({ assignRoles: true, bulk: true });
        expect(viewerCaps(Permissions.MANAGE_NICKNAMES, false)).toMatchObject({ nickname: true, bulk: false });
        expect(viewerCaps(0n, false)).toMatchObject({ assignRoles: false, nickname: false, warn: false, timeout: false, kick: false, ban: false, bulk: false });
    });
    it('topRolePosition: highest known role, -1 with none, the owner above everyone', () => {
        expect(topRolePosition({ user_id: 'x', role_ids: ['vip', 'mod', 'ghost'] }, rolePos)).toBe(5);
        expect(topRolePosition({ user_id: 'x', role_ids: [] }, rolePos)).toBe(-1);
        expect(topRolePosition({ user_id: 'owner', role_ids: [] }, rolePos, 'owner')).toBe(Number.POSITIVE_INFINITY);
    });
    it('outranks: strictly above, never yourself, never the owner', () => {
        expect(outranks('me', 5, { user_id: 'x' }, 2, 'owner')).toBe(true);
        expect(outranks('me', 5, { user_id: 'x' }, 5, 'owner')).toBe(false);
        expect(outranks('me', 2, { user_id: 'x' }, 5, 'owner')).toBe(false);
        expect(outranks('me', 5, { user_id: 'x' }, -1, 'owner')).toBe(true);
        expect(outranks('me', -1, { user_id: 'x' }, -1, 'owner')).toBe(false);
        expect(outranks('me', 99, { user_id: 'me' }, -1, 'owner')).toBe(false);
        expect(outranks('me', Number.POSITIVE_INFINITY, { user_id: 'owner' }, Number.POSITIVE_INFINITY, 'owner')).toBe(false);
        expect(outranks('owner', Number.POSITIVE_INFINITY, { user_id: 'x' }, 9, 'owner')).toBe(true);
        expect(outranks(null, 99, { user_id: 'x' }, -1, 'owner')).toBe(false);
    });
    it('splitByRank keeps selection order', () => {
        expect(splitByRank(['a', 'b', 'c', 'd'], id => id !== 'b' && id !== 'd')).toEqual({ allowed: ['a', 'c'], skipped: ['b', 'd'] });
    });
});
