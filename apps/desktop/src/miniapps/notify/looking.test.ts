// @vitest-environment jsdom
/** Contract §25.4: a notice about what this member is looking at raises nothing, whatever the sender's client says. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoticeRow } from '../api';
import type { MiniappsPlatformHost } from '../host';
import { appInFront, forgetLooking, setLooking, verdict, type NoticeAbout, type ScreenState } from './looking';
import { createNoticeInbox, type NoticeShown } from './notices';

const APP = 'install-1', ROOM = 'room-5';
const screen = (over: Partial<ScreenState> & { sessionId?: string; hidden?: boolean } = {}): ScreenState => ({
    stage: { installId: APP, serverId: 's1' },
    views: { [APP]: { sessionId: over.sessionId ?? ROOM, hiddenSince: over.hidden ? 1 : null, stopped: null } },
    ...over,
});
const judge = (s: ScreenState, n: NoticeAbout, focused = true) => verdict(APP, appInFront(s, APP, focused), n);
afterEach(() => forgetLooking(APP));

describe('looking at it', () => {
    const atMyTable = { open: { r: ROOM } };
    it('is decided by what the notice opens, with no word from the sender of where they were, or a wrong one', () => {
        expect(judge(screen(), atMyTable)).toBe('seen');
        expect(judge(screen(), { ...atMyTable, at: 'room-before' })).toBe('seen');
        expect(judge(screen(), { open: { session: ROOM } })).toBe('seen');
        expect(judge(screen(), { open: { g: ROOM } })).toBe('seen');
        expect(judge(screen(), { at: ROOM })).toBe('seen');
    });
    it('another room, or the lobby, is told as usual', () => {
        expect(judge(screen({ sessionId: 'room-9' }), atMyTable)).toBe('tell');
        expect(judge(screen({ sessionId: APP }), atMyTable)).toBe('tell');
    });
    it('keyboard focus inside the app\'s own frame still counts: the document has focus', () => {
        const frame = document.body.appendChild(document.createElement('iframe'));
        frame.focus();
        expect(document.activeElement).toBe(frame);
        expect(judge(screen(), atMyTable, true)).toBe('seen');
        frame.remove();
    });
    it('a floating app, a blurred window, a hidden or closed app and another server are all told', () => {
        expect(judge(screen({ floating: true }), atMyTable)).toBe('tell');
        expect(judge(screen(), atMyTable, false)).toBe('tell');
        expect(judge(screen({ hidden: true }), atMyTable)).toBe('tell');
        expect(judge(screen({ stage: null }), atMyTable)).toBe('tell');
        expect(judge(screen({ front: null }), atMyTable)).toBe('tell');
        expect(judge(screen({ front: 's2' }), atMyTable)).toBe('tell');
    });
    it('in the shared log, the list is not the reply in it', () => {
        const reply = { about: 'post:7', open: { post: '7' } };
        const forum = screen({ sessionId: APP });
        setLooking(APP, APP, []);
        expect(judge(forum, reply)).toBe('tell');
        setLooking(APP, APP, ['post:7']);
        expect(judge(forum, reply)).toBe('seen');
        setLooking(APP, APP, ['post:8']);
        expect(judge(forum, reply)).toBe('tell');
    });
    it('when it cannot be told, it is quiet rather than gone', () => {
        const forum = screen({ sessionId: APP });
        expect(judge(forum, { about: 'post:7' })).toBe('quiet');
        setLooking(APP, APP, ['post:7']);
        expect(judge(forum, {})).toBe('quiet');
        // What was said in another session is not what is on screen now.
        setLooking(APP, 'room-old', ['post:7']);
        expect(judge(forum, { about: 'post:7' })).toBe('quiet');
    });
});

describe('the inbox', () => {
    const row = (id: string): NoticeRow => ({
        notice_id: id, install_id: APP, server_id: 's1', channel_id: 'c1', app_id: 'cl.wordnight', app_name: 'Word Night', direct: true,
        author_user_id: 'u1', author_app_user_id: 'a'.repeat(26), author_name: 'Sam', author_device_id: 'd1', client_id: `x-${id}`, epoch: 1,
        nonce: 'n', ct: 'c', sig: 's', created_at: '2026-12-24T00:00:00.000Z',
    });
    function make(body: unknown, deps: { s?: ScreenState; elsewhere?: () => boolean; holdMs?: number } = {}) {
        const shown: NoticeShown[] = [], read: string[] = [], seen: string[] = [];
        const rows = [row('1')];
        const inbox = createNoticeInbox({
            token: () => 't', host: () => ({}) as MiniappsPlatformHost, show: n => shown.push(n),
            judge: (id, n) => verdict(id, appInFront(deps.s ?? screen({ stage: null }), id, true), n),
            lookedAt: c => read.push(c), readElsewhere: deps.elsewhere, holdMs: deps.holdMs,
            api: { notices: async () => ({ notices: rows.filter(r => !seen.includes(r.notice_id)) }), noticesSeen: async (_t, ids) => { seen.push(...ids); return { seen: ids.length }; } },
            open: (async () => ({ ok: true, type: 'notice', body, signer: 'a', device: 'd', client_event_id: 'x' })) as never,
        });
        return { inbox, shown, read, seen, rows };
    }
    const sat = { text: 'is at your table', open: { r: ROOM }, tag: 't:1' };

    it('"is at your table" while I am at it: no notification, the read cursor moves, and it is done with', async () => {
        const t = make(sat, { s: screen() });
        await t.inbox.refresh();
        expect(t.shown).toEqual([]);
        expect(t.read).toEqual(['c1']);
        expect(t.seen).toEqual(['1']);
    });
    it('away from it: told, with sound', async () => {
        const t = make(sat);
        await t.inbox.refresh();
        expect(t.shown.map(n => [n.text, n.quiet])).toEqual([['is at your table', undefined]]);
        expect(t.read).toEqual([]);
    });
    it('cannot be told: shown quietly', async () => {
        const t = make({ text: 'something' }, { s: screen({ sessionId: APP }) });
        await t.inbox.refresh();
        expect(t.shown.map(n => n.quiet)).toEqual([true]);
    });
    it('another device of mine that has it open keeps this one quiet, also when its word comes a moment later', async () => {
        vi.useFakeTimers();
        let word = false;
        const t = make(sat, { elsewhere: () => word, holdMs: 1500 });
        const done = t.inbox.refresh();
        await vi.advanceTimersByTimeAsync(500);
        expect(t.shown).toEqual([]);
        word = true;
        await vi.advanceTimersByTimeAsync(1100);
        await done;
        expect(t.shown.map(n => n.quiet)).toEqual([true]);
        vi.useRealTimers();
    });
    it('ten in a minute are one that counts; only the first is loud', async () => {
        const t = make(sat);
        for (let i = 1; i <= 10; i++) {
            t.rows.splice(0, t.rows.length, row(String(i)));
            await t.inbox.refresh();
        }
        expect(t.shown.map(n => n.count ?? 1)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        expect(t.shown.filter(n => !n.count)).toHaveLength(1);
    });
});
