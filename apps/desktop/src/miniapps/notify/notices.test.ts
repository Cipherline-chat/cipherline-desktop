// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { NoticeRow } from '../api';
import type { MiniappsPlatformHost } from '../host';
import type { OpenResult } from '../sync/eventReader';
import { createNoticeInbox, noticeLine, type NoticeShown } from './notices';

const row = (id: string, install = 'i1', extra: Partial<NoticeRow> = {}): NoticeRow => ({
    notice_id: id, install_id: install, server_id: 's1', channel_id: `c-${install}`, app_id: 'cl.forum', app_name: 'Forum', direct: true,
    author_user_id: 'u1', author_app_user_id: 'a'.repeat(26), author_name: 'Sam', author_device_id: 'd1', client_id: `x-${id}`, epoch: 1,
    nonce: 'n', ct: 'c', sig: 's', created_at: '2026-12-14T00:00:00.000Z', ...extra,
});
const ok = (body: unknown, type = 'notice'): OpenResult => ({ ok: true, signer: 'a'.repeat(26), device: 'd1', type, body, client_event_id: 'x' });

function make(rows: () => NoticeRow[], open: (id: string) => OpenResult = () => ok({ text: 'your turn' }), watching: boolean | ((id: string, at?: string) => boolean) = false) {
    const shown: NoticeShown[] = [];
    const seen: string[] = [];
    const inbox = createNoticeInbox({
        token: () => 't',
        host: () => ({}) as MiniappsPlatformHost,
        show: n => shown.push(n),
        judge: (id, n) => ((typeof watching === 'function' ? watching(id, n.at) : watching) ? 'seen' : 'tell'),
        api: {
            notices: async () => ({ notices: rows().filter(r => !seen.includes(r.notice_id)) }),
            noticesSeen: async (_t: string, ids: string[]) => { seen.push(...ids); return { seen: ids.length }; },
        },
        open: (async (_s: unknown, rec: { sealed: unknown }) => open((rec.sealed as NoticeRow).notice_id)) as never,
    });
    return { inbox, shown, seen };
}

it('the name goes in front once, and a text that continues the sentence reads as one', () => {
    expect(noticeLine({ senderName: 'alicia', text: 'is waiting for you in Chess' })).toBe('alicia is waiting for you in Chess');
    expect(noticeLine({ senderName: 'alicia', text: 'Your turn in Chess' })).toBe('alicia: Your turn in Chess');
    expect(noticeLine({ senderName: '', text: 'Film night starts in 10 minutes' })).toBe('Film night starts in 10 minutes');
});

describe('app notifications on the device', () => {
    it('opens, shows and marks seen; the click hands the app its payload once', async () => {
        const t = make(() => [row('1')], () => ok({ text: 'your turn', open: { game: 7 } }));
        await t.inbox.refresh();
        expect(t.shown).toEqual([{ installId: 'i1', serverId: 's1', channelId: 'c-i1', appName: 'Forum', appId: 'cl.forum', senderUserId: 'u1', senderName: 'Sam', text: 'your turn', direct: true }]);
        expect(t.seen).toEqual(['1']);
        expect(t.inbox.takeClick('c-i1')).toEqual({ installId: 'i1', serverId: 's1', payload: '{"game":7}' });
        expect(t.inbox.takeClick('c-i1')).toBeNull();
        await t.inbox.refresh();
        expect(t.shown).toHaveLength(1);
    });

    it('after a restart shows the newest of each app, three apps at most; the rest are just marked seen', async () => {
        // Newest first, as the server answers.
        const rows = [row('9', 'i1'), row('8', 'i1'), row('7', 'i2'), row('6', 'i3'), row('5', 'i4')];
        const t = make(() => rows, id => ok({ text: `n${id}` }));
        await t.inbox.refresh(true);
        expect(t.shown.map(n => n.text)).toEqual(['n6', 'n7', 'n9']);
        expect(t.seen.sort()).toEqual(['5', '6', '7', '8', '9']);
    });

    it('somebody with the app open in another room is told, and in that same room is not', async () => {
        const nudge = () => ok({ text: 'Carmen is waiting for you', at: 'room-5' });
        const inRoom = (room: string) => (_id: string, at?: string) => at === room;
        const elsewhere = make(() => [row('1')], nudge, inRoom('i1'));
        await elsewhere.inbox.refresh();
        expect(elsewhere.shown.map(n => n.text)).toEqual(['Carmen is waiting for you']);
        const there = make(() => [row('1')], nudge, inRoom('room-5'));
        await there.inbox.refresh();
        expect(there.shown).toEqual([]);
        expect(there.seen).toEqual(['1']);
        // Something about the app as a whole may be on another page of it: told too.
        const plain = make(() => [row('1')], () => ok({ text: 'New post' }), inRoom('i1'));
        await plain.inbox.refresh();
        expect(plain.shown.map(n => n.text)).toEqual(['New post']);
    });

    it('a burst while running shows five at most', async () => {
        const rows = Array.from({ length: 12 }, (_, i) => row(String(i)));
        const t = make(() => rows);
        await t.inbox.refresh();
        expect(t.shown).toHaveLength(5);
        expect(t.seen).toHaveLength(12);
    });

    it('says nothing when the room it is from is on screen', async () => {
        const t = make(() => [row('1')], () => ok({ text: 'your turn', at: 'room-1' }), true);
        await t.inbox.refresh();
        expect(t.shown).toEqual([]);
        expect(t.seen).toEqual(['1']);
    });

    it('waits for a missing channel key instead of dropping the notification', async () => {
        let have = false;
        const t = make(() => [row('1')], () => (have ? ok({ text: 'hi' }) : { ok: false, reason: 'no_key' }));
        await t.inbox.refresh();
        expect(t.shown).toEqual([]);
        expect(t.seen).toEqual([]);
        have = true;
        await t.inbox.refresh();
        expect(t.shown.map(n => n.text)).toEqual(['hi']);
    });

    it('drops what does not verify or is not a notification', async () => {
        const t = make(() => [row('1'), row('2', 'i2'), row('3', 'i3'), row('4', 'i4')], id =>
            id === '1' ? { ok: false, reason: 'bad_signature' } : id === '2' ? ok({ text: 'x' }, 'card') : id === '3' ? ok({ text: 5 }) : ok({ text: '   ' }));
        await t.inbox.refresh();
        expect(t.shown).toEqual([]);
        expect(t.seen).toHaveLength(4);
    });

    it('applies the limits again: a changed client cannot send long, multi-line or reordered text', async () => {
        const hostile = `a\nb${String.fromCharCode(0x202e)}c${'z'.repeat(400)}`;
        const t = make(() => [row('1', 'i1', { author_name: `Sam${String.fromCharCode(0x202e)}` })], () => ok({ text: hostile, open: { big: 'y'.repeat(2000) } }));
        await t.inbox.refresh();
        expect(t.shown[0].text).toHaveLength(120);
        expect(t.shown[0].text.startsWith('a b c')).toBe(true);
        expect(t.shown[0].senderName).toBe('Sam');
        expect(t.inbox.takeClick('c-i1')?.payload).toBeNull();
    });

    it('survives the server being away', async () => {
        const show = vi.fn();
        const inbox = createNoticeInbox({
            token: () => 't', host: () => ({}) as MiniappsPlatformHost, show, judge: () => 'tell',
            api: { notices: async () => { throw new Error('offline'); }, noticesSeen: async () => ({ seen: 0 }) },
        });
        await expect(inbox.refresh(true)).resolves.toBeUndefined();
        expect(show).not.toHaveBeenCalled();
    });
});
