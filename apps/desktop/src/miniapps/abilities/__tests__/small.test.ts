import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Miniapps } from '@cipherline/shared';
import { smallAbility } from '../small';
import { copyableText } from '../small/copy';
import { readPads, watchGamepads } from '../small/gamepad';
import { _resetLiveValuesForTests, liveText, liveValue, refreshLiveValue, registerLiveValueSource, subscribeLiveValue } from '../small/liveValue';
import { ageText } from '../small/LiveCardLine';
import { buildCardContent, parseMiniappCard } from '../../cards/cardModel';
import type { AbilityDeps } from '../types';

vi.mock('../../../utils/clipboard', () => ({ copyText: vi.fn(async () => true) }));

afterEach(() => { vi.useRealTimers(); _resetLiveValuesForTests(); });

describe('ui.copy (§42)', () => {
    it('copies plain text and the host says so; over 64 KB is refused', async () => {
        const toast = vi.fn();
        const h = smallAbility.handlers({ ui: { toast }, owner: {} } as unknown as AbilityDeps);
        expect(await h['ui.copy']({ text: 'a\r\nb\u0007\u202ec' })).toEqual({ copied: true });
        expect(toast).toHaveBeenCalledWith('Copied');
        expect(copyableText('a\r\nb\u0007\u202ec\t')).toBe('a\nbc\t');
        expect(() => copyableText('é'.repeat(40_000))).toThrow(/64 KB/);
    });
});

const pad = (value: number, axis = 0) => ({ index: 3, mapping: 'standard', connected: true, id: 'Xbox 360 (Vendor: 045e)', buttons: [{ value, pressed: value > 0 }], axes: [axis] });

describe('game controllers (§42)', () => {
    it('passes numbers of the standard layout only, never a name or id', () => {
        expect(readPads([null, pad(0.5, 0.04), { ...pad(1), mapping: '' }])).toEqual([{ i: 0, buttons: [50], axes: [0] }]);
        expect(JSON.stringify(readPads([pad(1, 1)]))).not.toMatch(/Xbox|045e/);
    });

    it('sends changes only while the app has the keyboard, and one "let go" when it loses it', () => {
        vi.useFakeTimers();
        const send = vi.fn();
        let keyboard = false;
        let value = 1;
        const stop = watchGamepads({ read: () => [pad(value)], hasKeyboard: () => keyboard, send });
        vi.advanceTimersByTime(100);
        expect(send).not.toHaveBeenCalled();
        keyboard = true; vi.advanceTimersByTime(100);
        expect(send).toHaveBeenCalledTimes(1);
        keyboard = false; vi.advanceTimersByTime(100);
        value = 0.3; vi.advanceTimersByTime(100);
        expect(send.mock.calls[1]).toEqual([[]]);
        expect(send).toHaveBeenCalledTimes(2);
        keyboard = true; vi.advanceTimersByTime(40);
        stop(); value = 1; vi.advanceTimersByTime(100);
        expect(send).toHaveBeenCalledTimes(3);
        expect(Miniapps.validateEvent('gamepad.state', { pads: send.mock.calls[2][0] })).toEqual([]);
    });

    it('not on the settings page, and not where the host cannot tell who has the keyboard', async () => {
        vi.stubGlobal('navigator', { getGamepads: () => [] });
        const d = (over: object) => ({ manifest: { capabilities: [] }, owner: {}, emit: vi.fn(), ...over }) as unknown as AbilityDeps;
        expect(smallAbility.features(d({ hasKeyboard: () => true }))).toContain('gamepad');
        expect(smallAbility.features(d({ hasKeyboard: () => true, surface: 'settings' }))).not.toContain('gamepad');
        expect(await smallAbility.handlers(d({}))['gamepad.watch']({ on: true })).toEqual({ on: false });
        vi.unstubAllGlobals();
    });
});

describe('live cards (§42)', () => {
    const ref = { installId: 'i1', name: 'assetto-corsa.session' };
    beforeEach(() => _resetLiveValuesForTests());

    it('reads at most every 5 s however many cards show it, and keeps the last value when nothing comes', async () => {
        const read = vi.fn(async () => ({ value: 'Practice', at_ms: 1000 }) as { value: unknown; at_ms: number } | null);
        registerLiveValueSource({ read });
        const off = subscribeLiveValue(ref, () => {});
        await refreshLiveValue(ref, 10_000);
        await refreshLiveValue(ref, 14_999);
        expect(read).toHaveBeenCalledTimes(1);
        read.mockResolvedValueOnce(null);
        await refreshLiveValue(ref, 15_000);
        read.mockRejectedValueOnce(new Error('offline'));
        await refreshLiveValue(ref, 20_000);
        expect(read).toHaveBeenCalledTimes(3);
        expect(liveValue(ref)).toEqual({ value: 'Practice', at_ms: 1000 });
        off();
    });

    it('shows one plain line, and its age once that matters', () => {
        expect(liveText({ text: 'P3\nSpa' })).toBe('P3 Spa');
        expect(liveText(7)).toBe('7');
        expect(liveText({ a: 1 })).toBe('');
        expect(liveText('x'.repeat(200))).toHaveLength(120);
        expect([ageText(3000), ageText(40_000), ageText(600_000)]).toEqual(['', '40 s ago', '10 min ago']);
    });

    it('is announced only when a helper source exists, and travels on the card', () => {
        const d = { manifest: { capabilities: ['helper', 'chat.post_card'] } } as unknown as AbilityDeps;
        expect(smallAbility.features(d)).not.toContain('card.live');
        registerLiveValueSource({ read: async () => null });
        expect(smallAbility.features(d)).toContain('card.live');
        const { client_msg_id: _id, ...card } = buildCardContent({ clientMsgId: 'c', installId: 'i1', appId: 'cl.example', title: 't', body: '', button: { label: 'Open', payload: '{}' }, live: { name: 'a.b' } });
        expect(parseMiniappCard(card)?.live).toEqual({ name: 'a.b' });
        for (const live of [{ name: 'Bad Name' }, { name: 'a', helper: 'x y' }, 'a', null]) expect(parseMiniappCard({ ...card, live })?.live).toBeUndefined();
    });
});

describe('app keys', () => {
    it('are not offered, and publishing answers off, where the device cannot watch a key', async () => {
        const deps = { manifest: { capabilities: [] }, owner: {}, emit: vi.fn() } as unknown as AbilityDeps;
        expect(smallAbility.features(deps)).not.toContain('keys');
        expect(await smallAbility.handlers(deps)['keys.set']({ keys: [{ id: 'a', label: 'A' }] })).toEqual({ on: false });
    });
});
