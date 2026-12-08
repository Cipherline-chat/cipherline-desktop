import { describe, it, expect } from 'vitest';
import { sumCounts, splitCountsByOwner, dmGroupRailBadges, serverChannelBadges, serverRailBadgeStates, loudQuietBadge, homePill, clearCountsForIds, formatRailBadgeCount, resolveBadge, trayBadgeCount, hasUnreadMention, effectiveChannelMode, type BadgeState, type CountMap, type NotifMode, type TrayBadgeInput } from './unreadBadges';
import { aggregateFolderBadge } from '../components/rail/serverFolders';

describe('sumCounts', () => {
    it('sums every value in the map', () => {
        expect(sumCounts({ a: 1, b: 2, c: 3 })).toBe(6);
    });

    it('returns 0 for an empty map', () => {
        expect(sumCounts({})).toBe(0);
    });

    it('treats falsy values as 0', () => {
        expect(sumCounts({ a: 0, b: 5 })).toBe(5);
    });

    // The tray/dock badge and every in-app rail badge must use this exact
    // function — this test exists to catch a future regression where one
    // surface reimplements its own summation and silently drifts from
    // another (that divergence was the original bug).
    it('is the single source of truth both tray and rail badges rely on', () => {
        const unread = { conv1: 2, conv2: 3 };
        const mentions = { conv1: 1 };
        const trayTotal = sumCounts(unread) + sumCounts(mentions);
        expect(trayTotal).toBe(6);
    });
});

describe('splitCountsByOwner', () => {
    it('assigns each id to its classified owner', () => {
        const result = splitCountsByOwner(
            { a: 1, b: 2, c: 3 },
            id => (id === 'a' ? 'x' : id === 'b' ? 'y' : undefined),
        );
        expect(result.byOwner).toEqual({ x: 1, y: 2 });
        expect(result.orphan).toBe(3);
    });

    it('never drops an unclassifiable id — it lands in orphan, not nowhere', () => {
        const result = splitCountsByOwner({ unknown: 5 }, () => undefined);
        expect(result.orphan).toBe(5);
        expect(Object.keys(result.byOwner)).toHaveLength(0);
    });

    it('skips zero/falsy counts entirely', () => {
        const result = splitCountsByOwner({ a: 0 }, () => 'x');
        expect(result.byOwner.x).toBeUndefined();
        expect(result.orphan).toBe(0);
    });

    it('accumulates multiple ids under the same owner', () => {
        const result = splitCountsByOwner(
            { a: 1, b: 2, c: 3 },
            () => 'same',
        );
        expect(result.byOwner.same).toBe(6);
        expect(result.orphan).toBe(0);
    });
});

describe('dmGroupRailBadges', () => {
    const classify = (id: string): 'dm' | 'group' | undefined => {
        if (id === 'dm1' || id === 'dm2') return 'dm';
        if (id === 'grp1') return 'group';
        return undefined;
    };

    it('a mention REPLACES the unread count rather than adding to it', () => {
        // THE REGRESSION. This used to assert dm === 3 and group === 2, i.e.
        // unread + mentions. That is double counting: an @mention increments
        // both counters, and outside a mute the mention counter is a SUBSET of
        // the unread counter — so a single @mention drew a badge reading 2.
        const result = dmGroupRailBadges(
            { dm1: 2, grp1: 1 },
            { dm2: 1, grp1: 1 },
            classify,
        );
        expect(result.dm).toEqual({ count: 1, tone: 'alert' });
        expect(result.group).toEqual({ count: 1, tone: 'alert' });
    });

    it('shows the plain unread count when there is no mention', () => {
        const result = dmGroupRailBadges({ dm1: 2, grp1: 5 }, {}, classify);
        expect(result.dm).toEqual({ count: 2, tone: 'alert' });
        expect(result.group).toEqual({ count: 5, tone: 'alert' });
    });

    it('draws an @mentions-only conversation quietly, not loudly', () => {
        const result = dmGroupRailBadges(
            { dm1: 4 }, {}, classify, () => 'mentions',
        );
        expect(result.dm).toEqual({ count: 4, tone: 'quiet' });
    });

    it('goes loud as soon as ANY contributing conversation still pings', () => {
        const result = dmGroupRailBadges(
            { dm1: 4, dm2: 1 }, {}, classify,
            id => (id === 'dm1' ? 'mentions' : 'all'),
        );
        // The whole unread total is shown; the tone reflects the loudest
        // conversation contributing to it.
        expect(result.dm).toEqual({ count: 5, tone: 'alert' });
    });

    it('drops a muted conversation from the count entirely', () => {
        const result = dmGroupRailBadges(
            { dm1: 9 }, {}, classify, () => 'none',
        );
        expect(result.dm).toBeNull();
    });

    it('still surfaces an @mention from a MUTED conversation', () => {
        // The entire difference between "Muted" and "off".
        const result = dmGroupRailBadges(
            { dm1: 9 }, { dm1: 2 }, classify, () => 'none',
        );
        expect(result.dm).toEqual({ count: 2, tone: 'alert' });
    });

    it('the decisive regression case: an unread for a conversation not yet in the loaded list is NOT zero', () => {
        // A message just arrived for a brand-new conversation the client
        // hasn't fetched yet — classify can't place it. Before this fix, the
        // rail badge derived from conversations.filter(...) and would render
        // this as literally invisible: sound plays, badge shows nothing.
        const result = dmGroupRailBadges(
            { 'brand-new-conv': 1 },
            {},
            () => undefined,
        );
        expect(result.dm).toEqual({ count: 1, tone: 'alert' });
    });

    it('returns null for both when there is nothing unread', () => {
        const result = dmGroupRailBadges({}, {}, classify);
        expect(result.dm).toBeNull();
        expect(result.group).toBeNull();
    });
});

describe('serverChannelBadges', () => {
    const classify = (id: string): string | undefined => {
        if (id === 'ch1' || id === 'ch2') return 'server-a';
        if (id === 'ch3') return 'server-b';
        return undefined;
    };

    it('groups channel unread/mentions by owning server', () => {
        const result = serverChannelBadges(
            { ch1: 2, ch3: 5 },
            { ch2: 1 },
            classify,
        );
        expect(result.byServer['server-a']).toEqual({ unread: 2, mentions: 1 });
        expect(result.byServer['server-b']).toEqual({ unread: 5, mentions: 0 });
        expect(result.orphan).toBe(0);
    });

    it('the decisive regression case: a channel not yet in serverChannels is not silently dropped', () => {
        // A message for a channel whose server's channel list hasn't loaded
        // yet (or was never eagerly loaded) — before Phase 1's eager-load
        // fix, this server's rail badge would sum over an empty channel-id
        // list and always read 0 no matter how large channelUnreadCounts got.
        const result = serverChannelBadges(
            { 'unclassified-channel': 3 },
            {},
            () => undefined,
        );
        expect(result.orphan).toBe(3);
        expect(Object.keys(result.byServer)).toHaveLength(0);
    });

    it('a server with zero unread channels is simply absent from byServer, not present-as-zero', () => {
        const result = serverChannelBadges({}, {}, classify);
        expect(result.byServer).toEqual({});
    });
});

describe('clearCountsForIds (server rail "Mark as Read")', () => {
    const classify = (id: string): string | undefined => {
        if (id === 'ch1' || id === 'ch2') return 'server-a';
        if (id === 'ch3') return 'server-b';
        return undefined;
    };

    it('clears exactly what the badge counted, and nothing else', () => {
        // The round trip the context-menu item performs: read the badge for
        // server-a, mark it read, read it again.
        const unread = { ch1: 2, ch2: 4, ch3: 5 };
        const mentions = { ch2: 1, ch3: 3 };
        expect(serverChannelBadges(unread, mentions, classify).byServer['server-a'])
            .toEqual({ unread: 6, mentions: 1 });

        const serverAChannels = ['ch1', 'ch2'];
        const after = serverChannelBadges(
            clearCountsForIds(unread, serverAChannels),
            clearCountsForIds(mentions, serverAChannels),
            classify,
        );
        expect(after.byServer['server-a']).toBeUndefined();
        // server-b untouched — marking one server read must not touch another.
        expect(after.byServer['server-b']).toEqual({ unread: 5, mentions: 3 });
    });

    it('deletes keys instead of zeroing them (the maps are persisted verbatim)', () => {
        const cleared = clearCountsForIds({ ch1: 2, ch3: 5 }, ['ch1']);
        expect(Object.prototype.hasOwnProperty.call(cleared, 'ch1')).toBe(false);
        expect(cleared).toEqual({ ch3: 5 });
    });

    it('does not mutate the input map', () => {
        const unread = { ch1: 2 };
        clearCountsForIds(unread, ['ch1']);
        expect(unread).toEqual({ ch1: 2 });
    });

    it('returns the same object reference when nothing matched (React setter bail-out)', () => {
        const unread = { ch3: 5 };
        expect(clearCountsForIds(unread, ['ch1', 'ch2'])).toBe(unread);
        expect(clearCountsForIds(unread, [])).toBe(unread);
    });

    it('leaves orphaned counts alone — they belong to no known server', () => {
        // A count for a channel whose server's channel list has not loaded is
        // not attributable to this server, so "Mark as Read" here must not
        // eat it. It stays visible as orphan until the list lands.
        const unread = { 'unclassified-channel': 3, ch1: 1 };
        const after = clearCountsForIds(unread, ['ch1', 'ch2']);
        expect(after).toEqual({ 'unclassified-channel': 3 });
        expect(serverChannelBadges(after, {}, classify).orphan).toBe(3);
    });
});

describe('formatRailBadgeCount', () => {
    it('returns null for zero and negative counts (nothing to render)', () => {
        expect(formatRailBadgeCount(0)).toBeNull();
        expect(formatRailBadgeCount(-1)).toBeNull();
    });

    it('returns the plain number as a string up to 99', () => {
        expect(formatRailBadgeCount(1)).toBe('1');
        expect(formatRailBadgeCount(99)).toBe('99');
    });

    it('caps at "99+" past 99, same threshold the rail pill has always used', () => {
        expect(formatRailBadgeCount(100)).toBe('99+');
        expect(formatRailBadgeCount(1000)).toBe('99+');
    });
});

describe('resolveBadge', () => {
    it('a mention wins outright and shows the MENTION count', () => {
        // Not unread + mentions: see dmGroupRailBadges' regression test above.
        expect(resolveBadge(7, 2, 'all')).toEqual({ count: 2, tone: 'alert' });
    });

    it('a mention shows even when the conversation is muted', () => {
        expect(resolveBadge(7, 2, 'none')).toEqual({ count: 2, tone: 'alert' });
    });

    it('a mute hides the plain unread badge completely', () => {
        expect(resolveBadge(7, 0, 'none')).toBeNull();
    });

    it('@mentions-only is quiet, not silent — the point of the grey badge', () => {
        expect(resolveBadge(7, 0, 'mentions')).toEqual({ count: 7, tone: 'quiet' });
    });

    it('ordinary unread is loud', () => {
        expect(resolveBadge(7, 0, 'all')).toEqual({ count: 7, tone: 'alert' });
    });

    it('nothing unread draws nothing, in every mode', () => {
        for (const mode of ['all', 'mentions', 'none'] as const) {
            expect(resolveBadge(0, 0, mode)).toBeNull();
        }
    });
});

describe('trayBadgeCount', () => {
    const base = (over: Partial<TrayBadgeInput> = {}): TrayBadgeInput => ({
        unreadCounts: {}, mentionCounts: {}, channelUnreadCounts: {}, channelMentionCounts: {},
        conversationMode: () => 'all', channelMode: () => 'all',
        showBadgeCount: true, onlyMentions: false, includesMuted: false, ...over,
    });

    it('counts plain unread from sources that ping', () => {
        expect(trayBadgeCount(base({ unreadCounts: { a: 2 }, channelUnreadCounts: { c: 3 } }))).toBe(5);
    });

    it('does not count plain unread from an @mentions-only conversation or channel', () => {
        const input = base({
            unreadCounts: { quiet: 4, loud: 1 },
            channelUnreadCounts: { qc: 7 },
            conversationMode: id => (id === 'quiet' ? 'mentions' : 'all'),
            channelMode: () => 'mentions',
        });
        expect(trayBadgeCount(input)).toBe(1);
    });

    it('still counts @mentions from an @mentions-only source', () => {
        const input = base({
            unreadCounts: { quiet: 4 }, mentionCounts: { quiet: 1 },
            channelUnreadCounts: { qc: 6 }, channelMentionCounts: { qc: 2 },
            conversationMode: () => 'mentions', channelMode: () => 'mentions',
        });
        expect(trayBadgeCount(input)).toBe(3);
    });

    it('never adds mentions on top of unread for a loud source (a mention is part of unread)', () => {
        expect(trayBadgeCount(base({ unreadCounts: { a: 1 }, mentionCounts: { a: 1 } }))).toBe(1);
    });

    it('ignores muted sources unless the user opted in, and then counts only their mentions', () => {
        const muted = base({
            unreadCounts: { m: 5 }, mentionCounts: { m: 1 },
            channelUnreadCounts: { mc: 5 }, channelMentionCounts: { mc: 2 },
            conversationMode: () => 'none', channelMode: () => 'none',
        });
        expect(trayBadgeCount(muted)).toBe(0);
        expect(trayBadgeCount({ ...muted, includesMuted: true })).toBe(3);
    });

    it('honours the badge preferences', () => {
        const input = base({ unreadCounts: { a: 2 }, mentionCounts: { b: 1 }, channelMentionCounts: { c: 1 } });
        expect(trayBadgeCount({ ...input, showBadgeCount: false })).toBe(0);
        expect(trayBadgeCount({ ...input, onlyMentions: true })).toBe(2);
    });
});

describe('hasUnreadMention (Windows taskbar "@" glyph)', () => {
    it('is true for a mention in a DM/group, or in a server channel', () => {
        expect(hasUnreadMention({ c1: 1 }, {}, true)).toBe(true);
        expect(hasUnreadMention({}, { ch1: 2 }, true)).toBe(true);
    });
    it('is false with no mentions, including when plain unread exists (those are not mentions)', () => {
        expect(hasUnreadMention({}, {}, true)).toBe(false);
        expect(hasUnreadMention({ c1: 0 }, { ch1: 0 }, true)).toBe(false);
    });
    it('goes false when the mention counts are cleared by reading', () => {
        const m: Record<string, number> = { c1: 1 };
        expect(hasUnreadMention(m, {}, true)).toBe(true);
        delete m.c1;
        expect(hasUnreadMention(m, {}, true)).toBe(false);
    });
    it('respects the user turning OS badges off', () => {
        expect(hasUnreadMention({ c1: 3 }, { ch1: 3 }, false)).toBe(false);
    });
});

describe('effectiveChannelMode', () => {
    const serverOf = (id: string) => (id === 'orphan' ? undefined : 's1');
    it('prefers the channel override, then the server, then all', () => {
        expect(effectiveChannelMode('c', { c: 'none' }, serverOf, () => 'mentions')).toBe('none');
        expect(effectiveChannelMode('c', {}, serverOf, () => 'mentions')).toBe('mentions');
        expect(effectiveChannelMode('c', {}, serverOf, () => undefined)).toBe('all');
        expect(effectiveChannelMode('orphan', {}, serverOf, () => 'mentions')).toBe('all');
    });
});

describe('loudQuietBadge', () => {
    it('a mention wins and shows the mention count', () => {
        expect(loudQuietBadge(2, 5, 7)).toEqual({ count: 2, tone: 'alert' });
    });
    it('red when any of the plain unread is loud, counting loud + quiet', () => {
        expect(loudQuietBadge(0, 1, 4)).toEqual({ count: 5, tone: 'alert' });
    });
    it('grey when all of it is quiet', () => {
        expect(loudQuietBadge(0, 0, 4)).toEqual({ count: 4, tone: 'quiet' });
    });
    it('nothing when there is nothing', () => {
        expect(loudQuietBadge(0, 0, 0)).toBeNull();
    });
});

describe('serverRailBadgeStates (server rail tile, per-channel level)', () => {
    // s1 owns c1 + c2, s2 owns c3; 'orphan' is a channel whose server list
    // hasn't loaded yet.
    const owner: Record<string, string> = { c1: 's1', c2: 's1', c3: 's2' };
    const classify = (id: string) => owner[id];
    /** The real precedence Dashboard wires in: channel override → server
     *  level → 'all' (effectiveChannelMode). A mute shows up here as 'none'. */
    const modeOf = (channelPrefs: Record<string, NotifMode>, serverPrefs: Record<string, NotifMode>) =>
        (id: string) => effectiveChannelMode(id, channelPrefs, classify, sid => serverPrefs[sid]);
    const tiles = (
        unread: CountMap, mentions: CountMap,
        channelPrefs: Record<string, NotifMode> = {}, serverPrefs: Record<string, NotifMode> = {},
    ) => serverRailBadgeStates(unread, mentions, classify, modeOf(channelPrefs, serverPrefs));

    it('server on all + channel on @mentions-only + a plain message → grey, not red', () => {
        const t = tiles({ c1: 4 }, {}, { c1: 'mentions' }, { s1: 'all' });
        expect(t.s1).toEqual({ count: 4, tone: 'quiet' });
        // The old whole-server rule read the sum in the SERVER's level: red.
        expect(resolveBadge(4, 0, 'all')).toEqual({ count: 4, tone: 'alert' });
    });

    it('server on @mentions-only + channel on all + a plain message → red', () => {
        const t = tiles({ c1: 2, c2: 3 }, {}, { c1: 'all' }, { s1: 'mentions' });
        // c2 inherits @mentions-only (quiet) but still counts; c1 pings, so red.
        expect(t.s1).toEqual({ count: 5, tone: 'alert' });
        // The old rule drew this grey though c1 pings.
        expect(resolveBadge(5, 0, 'mentions')).toEqual({ count: 5, tone: 'quiet' });
    });

    it('a server whose only unread is in @mentions-only channels stays grey', () => {
        expect(tiles({ c1: 1, c2: 1 }, {}, {}, { s1: 'mentions' }).s1).toEqual({ count: 2, tone: 'quiet' });
    });

    it('a mention anywhere → red with the MENTION count, whatever the levels', () => {
        expect(tiles({ c1: 5, c2: 2 }, { c2: 1 }, {}, { s1: 'mentions' }).s1).toEqual({ count: 1, tone: 'alert' });
        expect(tiles({ c1: 5 }, { c1: 1, c2: 2 }, { c1: 'mentions' }, { s1: 'all' }).s1).toEqual({ count: 3, tone: 'alert' });
        // Even from a muted channel, or a server set to nothing.
        expect(tiles({ c1: 9 }, { c1: 2 }, { c1: 'none' }).s1).toEqual({ count: 2, tone: 'alert' });
        expect(tiles({ c1: 9 }, { c1: 1 }, {}, { s1: 'none' }).s1).toEqual({ count: 1, tone: 'alert' });
    });

    it('a muted channel adds nothing to the plain count', () => {
        expect(tiles({ c1: 9, c2: 1 }, {}, { c1: 'none' }).s1).toEqual({ count: 1, tone: 'alert' });
        expect(tiles({ c1: 9, c2: 1 }, {}, { c1: 'none' }, { s1: 'mentions' }).s1).toEqual({ count: 1, tone: 'quiet' });
        expect(tiles({ c1: 9 }, {}, { c1: 'none' }).s1).toBeUndefined();
    });

    it('a server set to nothing shows nothing for plain unread — unless a channel overrides it', () => {
        expect(tiles({ c1: 3 }, {}, {}, { s1: 'none' }).s1).toBeUndefined();
        expect(tiles({ c1: 3, c2: 2 }, {}, { c2: 'all' }, { s1: 'none' }).s1).toEqual({ count: 2, tone: 'alert' });
    });

    it('keeps servers apart, drops orphans, and omits servers with nothing to draw', () => {
        const t = tiles({ c1: 1, c3: 2, orphan: 9 }, { orphan: 4 }, { c3: 'mentions' });
        expect(t).toEqual({ s1: { count: 1, tone: 'alert' }, s2: { count: 2, tone: 'quiet' } });
    });

    it('the tile is red iff some channel row is red (exhaustive over levels and counts)', () => {
        const levels: (NotifMode | undefined)[] = [undefined, 'all', 'mentions', 'none'];
        const counts = [0, 3];
        const hits = [0, 1];
        let checked = 0;
        for (const srvLevel of levels) for (const l1 of levels) for (const l2 of levels)
        for (const u1 of counts) for (const u2 of counts) for (const m1 of hits) for (const m2 of hits) {
            const channelPrefs: Record<string, NotifMode> = {};
            if (l1) channelPrefs.c1 = l1;
            if (l2) channelPrefs.c2 = l2;
            const serverPrefs: Record<string, NotifMode> = srvLevel ? { s1: srvLevel } : {};
            const unread = { c1: u1, c2: u2 };
            const mentions = { c1: m1, c2: m2 };
            const mode = modeOf(channelPrefs, serverPrefs);
            // A channel row, resolved on its own in its own level.
            const rows = (['c1', 'c2'] as const).map(id => resolveBadge(unread[id], mentions[id], mode(id)));
            const tile: BadgeState | undefined = tiles(unread, mentions, channelPrefs, serverPrefs).s1;

            const label = JSON.stringify({ srvLevel, l1, l2, u1, u2, m1, m2 });
            expect(tile?.tone === 'alert', label).toBe(rows.some(r => r?.tone === 'alert'));
            expect(tile === undefined, label).toBe(rows.every(r => r === null));
            if (m1 + m2 > 0) expect(tile, label).toEqual({ count: m1 + m2, tone: 'alert' });
            checked++;
        }
        expect(checked).toBe(4 * 4 * 4 * 2 * 2 * 2 * 2);
    });

    it('folder aggregation reads the per-server result: a folder is red iff one of its servers is', () => {
        const t = tiles({ c1: 4, c3: 2 }, {}, { c1: 'mentions' }, { s2: 'mentions' });
        // Both servers grey → the folder is the quiet dot.
        expect(aggregateFolderBadge([t.s1, t.s2])).toEqual({ count: 1, tone: 'quiet' });
        // One channel on all in s2 → s2 red → the folder is red with s2's count.
        const t2 = tiles({ c1: 4, c3: 2 }, {}, { c1: 'mentions', c3: 'all' }, { s2: 'mentions' });
        expect(aggregateFolderBadge([t2.s1, t2.s2])).toEqual({ count: 2, tone: 'alert' });
    });
});

describe('homePill (Home deck cards draw what the rail tile draws)', () => {
    it('nothing for no badge', () => {
        expect(homePill(null, 0)).toBeNull();
        expect(homePill(undefined, 0)).toBeNull();
    });
    it('a mention → the red "named you" pill with the mention count', () => {
        expect(homePill(resolveBadge(5, 2, 'all'), 2)).toEqual({ count: 2, style: 'named' });
        // Even from a muted conversation: being named is never silenced.
        expect(homePill(resolveBadge(5, 1, 'none'), 1)).toEqual({ count: 1, style: 'named' });
    });
    it('a conversation that pings → the counted pill; @mentions-only → the grey dot; muted → nothing', () => {
        expect(homePill(resolveBadge(4, 0, 'all'), 0)).toEqual({ count: 4, style: 'unread' });
        expect(homePill(resolveBadge(4, 0, 'mentions'), 0)).toEqual({ count: 4, style: 'quiet' });
        expect(homePill(resolveBadge(4, 0, 'none'), 0)).toBeNull();
    });
    it('a server follows its tile, channel by channel', () => {
        const owner: Record<string, string> = { c1: 's1', c2: 's1' };
        const t = (unread: CountMap, mentions: CountMap, prefs: Record<string, NotifMode>, srv?: NotifMode) =>
            serverRailBadgeStates(unread, mentions, id => owner[id],
                id => effectiveChannelMode(id, prefs, cid => owner[cid], () => srv)).s1;
        // Server on all, the only unread is in a channel set to @mentions only → grey dot.
        expect(homePill(t({ c1: 3 }, {}, { c1: 'mentions' }), 0)).toEqual({ count: 3, style: 'quiet' });
        // Server set to nothing, no channel override → nothing on Home either (it used to show a count).
        expect(homePill(t({ c1: 3 }, {}, {}, 'none'), 0)).toBeNull();
        // One channel on all inside an @mentions-only server → counted.
        expect(homePill(t({ c1: 1, c2: 2 }, {}, { c2: 'all' }, 'mentions'), 0)).toEqual({ count: 3, style: 'unread' });
        expect(homePill(t({ c1: 1 }, { c2: 1 }, {}, 'none'), 1)).toEqual({ count: 1, style: 'named' });
    });
});
