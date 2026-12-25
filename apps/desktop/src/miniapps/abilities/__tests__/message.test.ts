// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AbilityDeps } from '../types';
import { messageAbility } from '../message';
import { _resetHandOversForTests, cleanNote, handOver, PENDING_TTL_MS, type HandOver } from '../message/handover';
import { messageLink, onShowMessage, parseMessageLink } from '../message/link';
import { canHandOver, refusalFor, textOf, attachmentsOf, type ChatRow } from '../message/pick';
import { offeredBy } from '../message/menu';

const CH = '11111111-1111-4111-8111-111111111111', MSG = '22222222-2222-4222-8222-222222222222';
const deps = (over: Record<string, unknown> = {}) => {
    const emit = vi.fn(), toast = vi.fn();
    const d = { view: { installId: 'i1', serverId: 's1' }, manifest: { name: 'Desk', capabilities: ['message.pick'] }, me: {}, owner: {}, emit, ui: { toast }, ...over } as unknown as AbilityDeps;
    return { d, emit, toast, h: messageAbility.handlers(d) };
};
const one = (id: string, files = new Map()): HandOver => ({ id, action: 'task.add', files, message: { text: 'hi', author: null, author_name: 'Robin', at_ms: 1, link: messageLink(CH, MSG), attachments: [] } });
const call = async (h: ReturnType<typeof deps>['h'], m: string, p: unknown = {}) => h[m](p as never);

beforeEach(() => _resetHandOversForTests());

describe('message: the frame\'s side (§40)', () => {
    it('a message chosen before the app listens arrives when it does, once', async () => {
        const { h, emit, d } = deps();
        handOver('i1', one('hand-000001'));
        expect(emit).not.toHaveBeenCalled();
        await call(h, 'message.listen');
        expect(emit).toHaveBeenCalledTimes(1);
        expect(emit.mock.calls[0]).toEqual(['message.picked', expect.objectContaining({ id: 'hand-000001', action: 'task.add' })]);
        expect(emit.mock.calls[0][1]).not.toHaveProperty('files');
        await call(h, 'message.listen');
        expect(emit).toHaveBeenCalledTimes(1);
        messageAbility.dispose(d.owner);
    });

    it('not for another app, and forgotten after five minutes', async () => {
        const { h, emit, d } = deps();
        handOver('other', one('hand-000002'));
        handOver('i1', one('hand-000003'), Date.now() - PENDING_TTL_MS - 1);
        await call(h, 'message.listen');
        expect(emit).not.toHaveBeenCalled();
        messageAbility.dispose(d.owner);
    });

    it('answers once each, with the app\'s own note cleaned; nothing to answer is refused', async () => {
        const { h, toast, d } = deps();
        await call(h, 'message.listen');
        await expect(call(h, 'message.done', { ok: true })).rejects.toMatchObject({ code: 'MINIAPP_NOT_FOUND' });
        handOver('i1', one('hand-000004'));
        await call(h, 'message.done', { ok: true, note: 'Added\u202e\nto  Desk', id: 'hand-000004' });
        expect(toast).toHaveBeenLastCalledWith('Added to Desk');
        await expect(call(h, 'message.done', { ok: true, id: 'hand-000004' })).rejects.toMatchObject({ code: 'MINIAPP_NOT_FOUND' });
        handOver('i1', one('hand-000005'));
        await call(h, 'message.done', { ok: false });
        expect(toast).toHaveBeenLastCalledWith('Desk could not use that message');
        messageAbility.dispose(d.owner);
    });

    it('reads only the files this frame was handed, and none after it closes', async () => {
        const a = deps(), b = deps({ view: { installId: 'i2', serverId: 's1' }, owner: {} });
        await call(a.h, 'message.listen');
        await call(b.h, 'message.listen');
        handOver('i1', one('hand-000006', new Map([['file-handle-1', { size: 4, read: async (at: number, len: number) => new Uint8Array([1, 2, 3, 4]).slice(at, at + len).buffer }]])));
        const r = await call(a.h, 'message.read', { h: 'file-handle-1', at: 2, len: 10 }) as { bytes: ArrayBuffer; eof: boolean };
        expect([...new Uint8Array(r.bytes)]).toEqual([3, 4]);
        expect(r.eof).toBe(true);
        await expect(call(b.h, 'message.read', { h: 'file-handle-1', at: 0, len: 1 })).rejects.toMatchObject({ code: 'MINIAPP_NOT_FOUND' });
        messageAbility.dispose(a.d.owner);
        await expect(call(a.h, 'message.read', { h: 'file-handle-1', at: 0, len: 1 })).rejects.toMatchObject({ code: 'MINIAPP_NOT_FOUND' });
        messageAbility.dispose(b.d.owner);
    });

    it('the settings page is handed nothing', async () => {
        const { h, d } = deps({ surface: 'settings' });
        expect(messageAbility.features(d)).toEqual([]);
        await expect(call(h, 'message.listen')).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
    });

    it('show takes only its own links, and always in the app\'s server', async () => {
        const { h } = deps();
        const seen: unknown[] = [];
        const off = onShowMessage((r) => seen.push(r));
        for (const link of ['https://example.com', 'cipherline-message:x:y', `cipherline-message:${CH}:${MSG}/..`]) {
            await expect(call(h, 'message.show', { link })).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST' });
        }
        await call(h, 'message.show', { link: messageLink(CH, MSG) });
        expect(seen).toEqual([{ serverId: 's1', channelId: CH, messageId: MSG }]);
        expect(parseMessageLink(messageLink(CH, MSG))).toEqual({ channelId: CH, messageId: MSG });
        off();
    });

    it('a note is one short line', () => {
        expect(cleanNote('a'.repeat(200))).toHaveLength(80);
        expect(cleanNote(5)).toBe('');
    });
});

describe('message: what may be handed over', () => {
    const row = (content: ChatRow['content'], over: Partial<ChatRow> = {}): ChatRow => ({ id: MSG, sender_user_id: 'u2', timestamp: 1000, content, ...over });
    const now = { blocked: new Set<string>(), expiresAt: null, now: 5000 };

    it('only words, files and GIFs; never system lines, calls or what this device could not open', () => {
        for (const type of ['text', 'attachment', 'klipy_gif']) expect(canHandOver(row({ type }))).toBe(true);
        for (const type of ['system', 'call_key', 'poll', 'contact_card', 'gift']) expect(canHandOver(row({ type }))).toBe(false);
        expect(canHandOver(row({ type: 'text' }, { id: undefined }))).toBe(false);
    });

    it('deleted, expired, blocked and unreadable are refused', () => {
        const ok = row({ type: 'text', text: 'x' });
        expect(refusalFor(ok, now)).toBeNull();
        expect(refusalFor(undefined, now)).toBe('gone');
        expect(refusalFor(ok, { ...now, expiresAt: 4999 })).toBe('gone');
        expect(refusalFor(ok, { ...now, blocked: new Set(['u2']) })).toBe('blocked');
        expect(refusalFor(row({ type: 'system' }), now)).toBe('unreadable');
    });

    it('plain words, spoilers stay hidden, attachments are name, size and type only', () => {
        expect(textOf(row({ type: 'text', text: '**Bring** ||the secret||' }))).toBe('Bring [spoiler]');
        expect(textOf(row({ type: 'text', text: 'x'.repeat(20000) }))).toHaveLength(16000);
        const a = row({ type: 'attachment', attachment_id: 'att', filename: 'plan.pdf', byte_size: 10, mime: 'application/pdf', key: 'SECRET' } as never);
        expect(attachmentsOf(a)).toEqual([{ name: 'plan.pdf', size: 10, mime: 'application/pdf' }]);
    });

    it('the menu offers only what this member may use in an app of this server', () => {
        const manifest = { name: 'Desk', capabilities: ['message.pick'], message_actions: [{ id: 'a.one', label: 'One' }, { id: 'a.two', label: 'Two', action: 'manage' }] };
        const data = (over: Record<string, unknown> = {}) => ({ me: { actions: [], ...over }, release: { manifest } }) as never;
        const inst = { install_id: 'i1', channel_id: 'c', app_id: 'cl.desk', capabilities: ['message.pick'] };
        expect(offeredBy(inst, 's1', data())?.actions).toEqual([{ id: 'a.one', label: 'One' }]);
        expect(offeredBy(inst, 's1', data({ actions: ['manage'] }))?.actions).toHaveLength(2);
        expect(offeredBy({ ...inst, can_use: false }, 's1', data())).toBeNull();
        expect(offeredBy({ ...inst, blocked: { reason: 'x' } }, 's1', data())).toBeNull();
        expect(offeredBy(inst, 's1', data({ abilities_blocked: ['message'] }))).toBeNull();
        expect(offeredBy(inst, 's1', data({ trust: { kind: 'connected', approved_domains: ['example.com'] } }))?.goesTo).toEqual(['example.com']);
    });
});
