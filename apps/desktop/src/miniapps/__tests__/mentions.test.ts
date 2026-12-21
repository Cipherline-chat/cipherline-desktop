import { describe, expect, it, vi } from 'vitest';
import { Miniapps } from '@cipherline/shared';
import { createMentionHandlers, registerMentionsLinks, type MentionsDeps } from '../mentions/host';
import type { AppUserId } from '../contract';

const SERVER = '11111111-1111-4111-8111-111111111111';
const OPEN = '3f2b8c1e-5a4d-4e7b-9c10-0123456789ab';
const HIDDEN = '9a9a9a9a-5a4d-4e7b-9c10-0123456789ab';
const APP_ANN = 'aaaaaaaaaaaaaaaaaaaaaaaaaa' as AppUserId;
const APP_BOB = 'bbbbbbbbbbbbbbbbbbbbbbbbbb' as AppUserId;
const APP_STRANGER = 'cccccccccccccccccccccccccc' as AppUserId;
const ch = (id: string, name: string, over: Record<string, unknown> = {}) => ({
    channel_id: id, server_id: SERVER, kind: 'text' as const, name, topic: null, position: 1, parent_category_id: null, ...over,
});

function setup(over: Partial<MentionsDeps> = {}) {
    const openChannel = vi.fn(() => true);
    const openProfile = vi.fn();
    registerMentionsLinks({
        // HIDDEN has no VIEW_CHANNEL for this member (my_permissions 0): the host must treat it as absent.
        channels: () => [ch(OPEN, 'game-night'), ch(HIDDEN, 'staff-secret', { my_permissions: '0' })],
        openChannel, openProfile,
    });
    const names: Record<string, string> = { ann: 'Ann', bob: 'Bob' };
    const pickFromHost = vi.fn(async (): Promise<null> => null);
    const h = createMentionHandlers({
        serverId: SERVER,
        toUserIds: async (ids) => new Map(ids.filter((i) => i !== APP_STRANGER).map((i) => [i, i === APP_ANN ? 'ann' : 'bob'])),
        toAppUserIds: async (uids) => new Map(uids.map((u) => [u, u === 'ann' ? APP_ANN : APP_BOB])),
        memberName: (u) => names[u] ?? null,
        rosterIds: () => ['ann', 'bob'],
        pickFromHost,
        ...over,
    });
    return { h, openChannel, openProfile, pickFromHost };
}

describe('mentions host', () => {
    it('resolves what the viewer can see and answers one neutral label for everything else', async () => {
        const { h } = setup();
        const open = Miniapps.channelToken(OPEN);
        const hidden = Miniapps.channelToken(HIDDEN);
        const gone = Miniapps.channelToken('00000000-0000-4000-8000-000000000000');
        const ann = Miniapps.memberToken(APP_ANN);
        const stranger = Miniapps.memberToken(APP_STRANGER);
        const res = await h['mentions.resolve']({ tokens: [open, hidden, gone, ann, stranger, open] }) as Array<{ ref: string; label: string; available: boolean }>;
        const by = Object.fromEntries(res.map((r) => [r.ref, r]));
        expect(res).toHaveLength(5); // the repeated token is answered once
        expect(by[open]).toMatchObject({ label: 'game-night', available: true });
        expect(by[ann]).toMatchObject({ label: 'Ann', available: true });
        // private, deleted and "not in this server" read the same: nothing to probe
        expect(by[hidden]).toEqual({ ...by[gone], ref: hidden });
        expect(by[hidden].available).toBe(false);
        expect(JSON.stringify(res)).not.toContain('staff-secret');
        expect(by[stranger].available).toBe(false);
    });

    it('the app gets back only the one pick', async () => {
        const pick = { ref: Miniapps.channelToken(OPEN), kind: 'channel', label: 'game-night' };
        const { h } = setup({ pickFromHost: vi.fn(async () => pick as never) });
        expect(await h['mentions.pick']({ kinds: ['channel', 'member'] })).toEqual(pick);
    });

    it('lists channels the member may view and people of the app channel, never more', async () => {
        const seen: unknown[] = [];
        const { h } = setup({ pickFromHost: async (c) => { seen.push(c); return null; } });
        await h['mentions.pick']({ kinds: ['channel', 'member'] });
        const c = seen[0] as { channels: Array<{ label: string }>; members: Array<{ label: string }> };
        expect(c.channels.map((x) => x.label)).toEqual(['game-night']);
        expect(c.members.map((x) => x.label)).toEqual(['Ann', 'Bob']);
        await h['mentions.pick']({ kinds: ['member'] });
        expect((seen[1] as { channels: unknown[] }).channels).toEqual([]);
    });

    it('open: a channel opens like a click in the list; a hidden one and a stranger do not', async () => {
        const { h, openChannel, openProfile } = setup();
        await h['mentions.open']({ token: Miniapps.channelToken(OPEN) });
        expect(openChannel).toHaveBeenCalledWith(SERVER, OPEN);
        await expect(h['mentions.open']({ token: Miniapps.channelToken(HIDDEN) })).rejects.toMatchObject({ code: 'MINIAPP_NOT_FOUND' });
        expect(openChannel).toHaveBeenCalledTimes(1);
        await h['mentions.open']({ token: Miniapps.memberToken(APP_BOB) });
        expect(openProfile).toHaveBeenCalledWith('bob');
        await expect(h['mentions.open']({ token: Miniapps.memberToken(APP_STRANGER) })).rejects.toMatchObject({ code: 'MINIAPP_NOT_FOUND' });
        expect(openProfile).toHaveBeenCalledTimes(1);
    });
});
