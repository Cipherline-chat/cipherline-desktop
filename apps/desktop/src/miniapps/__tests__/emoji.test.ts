// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivationTracker } from '../bridge/limits';
import { createBridgeRouter } from '../bridge/router';
import { answerFor } from '../emoji/EmojiChooser';
import { _resetEmojiListAgeForTests, createEmojiHandlers } from '../emoji/handlers';
import { _resetEmojiStillsForTests, setEmojiStillLoaderForTests } from '../emoji/pictures';
import { _resetEmojiPickerForTests, anchorBox, closeEmojiPickerOf, currentEmojiPicker, openEmojiPicker } from '../emoji/pickerState';
import { emojiListCache } from '../../utils/emojiListCache';
import type { ServerEmoji } from '../../hooks/useServerEmojis';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const emoji = (id: string, name: string, server = 's1'): ServerEmoji => ({ emoji_id: id, server_id: server, name, attachment_id: `att-${id}`, key_b64: 'KEY', nonce_b64: 'NONCE', animated: false, created_by: null, created_at: '' });

beforeEach(() => { _resetEmojiStillsForTests(); _resetEmojiListAgeForTests(); emojiListCache.clear(); });
afterEach(() => { _resetEmojiPickerForTests(); document.body.innerHTML = ''; vi.useRealTimers(); });

function frameAt(left: number, top: number, width: number, height: number): HTMLIFrameElement {
    const f = document.createElement('iframe');
    f.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });
    document.body.append(f);
    return f;
}

describe('where the picker is put', () => {
    const frame = { left: 100, top: 50, width: 300, height: 400 };
    it('the asked rectangle, moved into window coordinates', () => {
        expect(anchorBox(frame, { x: 10, y: 20, w: 30, h: 40 })).toEqual({ left: 110, top: 70, width: 30, height: 40 });
    });
    it('is clamped into the frame whatever the app says', () => {
        expect(anchorBox(frame, { x: -5000, y: -5000, w: 9999, h: 9999 })).toEqual({ left: 100, top: 50, width: 300, height: 400 });
        expect(anchorBox(frame, { x: 5000, y: 5000, w: 10, h: 10 })).toEqual({ left: 400, top: 450, width: 0, height: 0 });
        expect(anchorBox(frame, { x: NaN, y: Infinity, w: NaN, h: -3 })).toEqual({ left: 100, top: 50, width: 0, height: 0 });
    });
    it('no rectangle: the middle of the frame', () => { expect(anchorBox(frame)).toEqual({ left: 250, top: 250, width: 0, height: 0 }); });
});

describe('the one open picker', () => {
    const open = (owner: object, frame = frameAt(10, 10, 200, 200), giveBack = vi.fn()) => ({ answer: openEmojiPicker({ owner, serverId: 's1', frame, at: { x: 1, y: 2, w: 3, h: 4 }, giveBack }), giveBack, frame });

    it('answers what was chosen, gives the keyboard back first and leaves nothing behind', async () => {
        const order: string[] = [];
        const p = open({}, undefined, vi.fn(() => order.push('focus')));
        expect(document.querySelector('[data-mapp-emoji-anchor]')).not.toBeNull();
        void p.answer.then(() => order.push('answer'));
        currentEmojiPicker()!.finish('🎉');
        await expect(p.answer).resolves.toBe('🎉');
        expect(order).toEqual(['focus', 'answer']);
        expect(document.querySelector('[data-mapp-emoji-anchor]')).toBeNull();
        expect(currentEmojiPicker()).toBeNull();
    });
    it('is refused while another is open, and for an app that is not on screen', async () => {
        const first = open({});
        await expect(open({}).answer).rejects.toMatchObject({ code: 'MINIAPP_RATE_LIMITED' });
        currentEmojiPicker()!.finish(null);
        await expect(first.answer).resolves.toBeNull();
        await expect(open({}, frameAt(0, 0, 1, 1)).answer).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
    });
    it('closes with its own app only, without moving the keyboard', async () => {
        const owner = {};
        const p = open(owner);
        closeEmojiPickerOf({});
        expect(currentEmojiPicker()).not.toBeNull();
        closeEmojiPickerOf(owner);
        await expect(p.answer).resolves.toBeNull();
        expect(p.giveBack).not.toHaveBeenCalled();
        expect(document.querySelector('[data-mapp-emoji-anchor]')).toBeNull();
    });
});

describe('what the app is told', () => {
    it('a character, or a server emoji as chat writes it; the empty-tab placeholder is nothing', () => {
        expect(answerFor({ native: '👍🏽', id: '+1' })).toBe('👍🏽');
        expect(answerFor({ id: ID, name: 'Party Blob' })).toBe(`<:party_blob:${ID}>`);
        expect(answerFor({ id: 'cl-empty-server', name: 'x' })).toBeNull();
        expect(answerFor({})).toBeNull();
    });
});

describe('the bridge', () => {
    const call = (handlers: ReturnType<typeof createEmojiHandlers>, clicked: boolean) => {
        const activation = new ActivationTracker();
        if (clicked) activation.note(1_000);
        const r = createBridgeRouter({ capabilities: [], handlers, stripKeyFragments: async v => v, now: () => 1_500, activation });
        return (m: string, p: object, id = 1) => r.handle({ v: 1, id, m, p }) as Promise<{ ok: boolean; r?: any; e?: { code: string } }>;
    };
    const deps = (over: object = {}) => ({ serverId: 's1', token: 't', now: () => Date.now(), refresh: vi.fn(async () => undefined), ...over });

    it('the picker needs a click, which the call uses up', async () => {
        const pick = vi.fn(async () => '🎉');
        const h = createEmojiHandlers(deps({ pick }));
        expect(await call(h, false)('ui.pickEmoji', {})).toMatchObject({ ok: false, e: { code: 'MINIAPP_NOT_ALLOWED' } });
        expect(pick).not.toHaveBeenCalled();
        const c = call(h, true);
        expect(await c('ui.pickEmoji', { at: { x: 1, y: 2, w: 3, h: 4 } })).toMatchObject({ ok: true, r: { emoji: '🎉' } });
        expect(pick).toHaveBeenCalledWith({ x: 1, y: 2, w: 3, h: 4 });
        expect(await c('ui.pickEmoji', {}, 2)).toMatchObject({ ok: false, e: { code: 'MINIAPP_NOT_ALLOWED' } });
        expect(createEmojiHandlers(deps())['ui.pickEmoji']).toBeUndefined();
    });

    it('answers stills only for this server\'s emojis, and never a key or an address', async () => {
        emojiListCache.set('s1', [emoji(ID, 'party_blob')]);
        emojiListCache.set('s2', [emoji(OTHER, 'elsewhere', 's2')]);
        const loaded: string[] = [];
        setEmojiStillLoaderForTests(async e => { loaded.push(e.emoji_id); return { mime: 'image/webp', bytes: new Uint8Array([1, 2]).buffer }; });
        const c = call(createEmojiHandlers(deps()), false);
        const got = await c('emoji.get', { ids: [ID, OTHER, ID] });
        expect(got.r).toEqual([{ id: ID, name: 'party_blob', mime: 'image/webp', bytes: expect.any(ArrayBuffer) }]);
        expect(JSON.stringify(got.r)).not.toMatch(/KEY|NONCE|att-/);
        await c('emoji.get', { ids: [ID] }, 2);
        expect(loaded).toEqual([ID]); // kept in memory
    });

    it('asks for a fresh list once for an unknown id, then not for a minute', async () => {
        let t = 1_000_000;
        const refresh = vi.fn(async () => { emojiListCache.set('s1', [emoji(ID, 'party_blob')]); });
        setEmojiStillLoaderForTests(async () => ({ mime: 'image/png', bytes: new ArrayBuffer(4) }));
        const c = call(createEmojiHandlers(deps({ refresh, now: () => t })), false);
        expect((await c('emoji.get', { ids: [OTHER] })).r).toEqual([]);
        await c('emoji.get', { ids: [OTHER] }, 2);
        expect(refresh).toHaveBeenCalledTimes(1);
        t += 61_000;
        await c('emoji.get', { ids: [OTHER] }, 3);
        expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('says offline when there is no list at all, leaves out what will not load, and is rate-limited', async () => {
        const off = call(createEmojiHandlers(deps({ refresh: vi.fn(async () => { throw new Error('down'); }) })), false);
        expect(await off('emoji.get', { ids: [ID] })).toMatchObject({ ok: false, e: { code: 'MINIAPP_OFFLINE' } });
        emojiListCache.set('s1', [emoji(ID, 'party_blob')]);
        setEmojiStillLoaderForTests(async () => { throw new Error('bad picture'); });
        const c = call(createEmojiHandlers(deps({ now: () => 5 })), false);
        expect((await c('emoji.get', { ids: [ID] })).r).toEqual([]);
        for (let i = 2; i <= 20; i++) await c('emoji.get', { ids: [ID] }, i);
        expect(await c('emoji.get', { ids: [ID] }, 21)).toMatchObject({ ok: false, e: { code: 'MINIAPP_RATE_LIMITED' } });
        for (const p of [{ ids: [] }, { ids: ['x'] }, { ids: Array(51).fill(ID) }]) expect(await c('emoji.get', p, 99)).toMatchObject({ ok: false, e: { code: 'MINIAPP_BAD_REQUEST' } });
    });
});
