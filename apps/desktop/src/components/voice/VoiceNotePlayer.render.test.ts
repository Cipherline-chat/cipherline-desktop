// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mem = vi.hoisted(() => {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    return new Map<string, string>();
});
vi.mock('../../utils/secureLocalStore', () => ({
    default: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => { mem.set(k, v); },
        removeItem: (k: string) => { mem.delete(k); },
    },
}));
const sinkCalls = vi.hoisted(() => [] as unknown[]);
vi.mock('../../utils/audioOutput', () => ({ outputSinkRef: (el: unknown) => { sinkCalls.push(el); } }));

import { encodeWaveformB64, parseVoiceNote } from '@cipherline/shared';
import VoiceNotePlayer, { type VoiceNotePlayerProps } from './VoiceNotePlayer';
import { __resetVoicePlaybackForTests, currentVoicePlayback } from '../../utils/voiceNote/playback';

// jsdom has no media pipeline: a tiny stand-in that keeps `paused` and fires the events React listens to.
type FakeMedia = HTMLMediaElement & { _playing?: boolean };
Object.defineProperty(HTMLMediaElement.prototype, 'paused', { configurable: true, get(this: FakeMedia) { return !this._playing; } });
HTMLMediaElement.prototype.play = function (this: FakeMedia) { this._playing = true; this.dispatchEvent(new Event('play')); return Promise.resolve(); };
HTMLMediaElement.prototype.pause = function (this: FakeMedia) { if (!this._playing) return; this._playing = false; this.dispatchEvent(new Event('pause')); };
HTMLCanvasElement.prototype.getContext = (() => null) as never;

const voice = parseVoiceNote({ mime: 'audio/webm', voice: { duration_ms: 12_480, waveform_b64: encodeWaveformB64(Uint8Array.from({ length: 64 }, (_, i) => (i * 37) % 256)) } })!;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    mem.clear(); mem.set('cipherline_user_id', 'u1');
    sinkCalls.length = 0;
    __resetVoicePlaybackForTests();
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const render = async (props: Partial<VoiceNotePlayerProps> & { playerKey?: string } = {}, into: Root = root) => {
    await act(async () => {
        into.render(React.createElement(VoiceNotePlayer, { src: 'blob:fake', voice, playerKey: 'm1', ...props }));
    });
};
const q = <T extends Element = HTMLElement>(sel: string, scope: ParentNode = host) => scope.querySelector(sel) as T;
const slider = (scope: ParentNode = host) => q<HTMLDivElement>('[role=slider]', scope);
const key = async (k: string, scope: ParentNode = host) => {
    await act(async () => { slider(scope).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
};

describe('VoiceNotePlayer', () => {
    it('while decrypting: a busy, disabled play button with a progress ring, and the sender\'s length', async () => {
        await render({ src: null, loadingProgress: 40 });
        const play = q<HTMLButtonElement>('.vn-play');
        expect(play.disabled).toBe(true);
        expect(play.getAttribute('aria-label')).toBe('Loading voice message');
        expect(q('.vn-ring')?.getAttribute('data-indeterminate')).toBe('false');
        expect(q('.vn-player').getAttribute('aria-busy')).toBe('true');
        expect(q('.vn-clock').textContent).toBe('0:12');
        expect(slider().getAttribute('tabindex')).toBe('-1');
        expect(host.querySelector('audio')).toBeNull();
    });

    it('is a keyboard slider: arrows skip 5 s, Home / End jump, and it never leaves 0..length', async () => {
        await render();
        const s = slider();
        expect(s.getAttribute('aria-valuetext')).toBe('0:00 of 0:12');
        expect(s.tabIndex).toBe(0);
        await key('ArrowRight');
        expect(s.getAttribute('aria-valuetext')).toBe('0:05 of 0:12');
        await key('ArrowRight'); await key('ArrowRight');
        expect(s.getAttribute('aria-valuetext')).toBe('0:12 of 0:12');
        await key('Home');
        expect(s.getAttribute('aria-valuenow')).toBe('0');
        await key('ArrowLeft');
        expect(s.getAttribute('aria-valuetext')).toBe('0:00 of 0:12');
        await key('End');
        expect(s.getAttribute('aria-valuetext')).toBe('0:12 of 0:12');
        expect(q('.vn-clock').textContent).toBe('0:12 / 0:12');
    });

    it('click or drag on the bars scrubs (pointer capture)', async () => {
        await render();
        const s = slider();
        s.getBoundingClientRect = () => ({ left: 100, width: 200, top: 0, height: 30, right: 300, bottom: 30, x: 100, y: 0, toJSON: () => ({}) });
        const capture = vi.fn();
        s.setPointerCapture = capture;
        s.releasePointerCapture = vi.fn();
        await act(async () => { s.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 200, button: 0 })); });
        expect(capture).toHaveBeenCalled();
        expect(s.getAttribute('aria-valuetext')).toBe('0:06 of 0:12');
        await act(async () => { s.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 250 })); });
        expect(s.getAttribute('aria-valuetext')).toBe('0:09 of 0:12');
        await act(async () => { s.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 250 })); });
        await act(async () => { s.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 120 })); });
        expect(s.getAttribute('aria-valuetext')).toBe('0:09 of 0:12'); // hover after release does not seek
    });

    it('a received note shows the coral dot until it is played here; the mark stays on this device', async () => {
        await render();
        expect(q('[data-testid=vn-unplayed]')).not.toBeNull();
        await key(' ');
        expect(q('.vn-player').getAttribute('data-playing')).toBe('true');
        expect(q('.vn-play').getAttribute('aria-label')).toBe('Pause voice message');
        expect(q('[data-testid=vn-unplayed]')).toBeNull();
        expect(JSON.parse(mem.get('cipherline_voice_note_played_u1')!)).toEqual(['m1']);
        await key('Enter');
        expect(q('.vn-player').getAttribute('data-playing')).toBe('false');
    });

    it('your own note and the review step never show the dot', async () => {
        await render({ own: true });
        expect(q('[data-testid=vn-unplayed]')).toBeNull();
        expect(q('.vn-player').getAttribute('data-own')).toBe('true');
        await render({ variant: 'review', own: false, playerKey: 'review' });
        expect(q('[data-testid=vn-unplayed]')).toBeNull();
    });

    it('the speed chip cycles 1x → 1.5x → 2x → 1x, is remembered, and the compact row has none', async () => {
        await render();
        const chip = () => q<HTMLButtonElement>('.vn-speed');
        expect(chip().textContent).toBe('1x');
        await act(async () => { chip().click(); });
        expect(chip().textContent).toBe('1.5x');
        expect(mem.get('cipherline_voice_note_speed_u1')).toBe('1.5');
        await act(async () => { chip().click(); });
        await act(async () => { chip().click(); });
        expect(chip().textContent).toBe('1x');
        await render({ variant: 'compact' });
        expect(chip()).toBeNull();
    });

    it('plays through the picked output device, and the decoded length replaces the sender\'s claim', async () => {
        await render();
        const audio = host.querySelector('audio')!;
        expect(sinkCalls).toContain(audio);
        Object.defineProperty(audio, 'duration', { configurable: true, value: 9.2 });
        await act(async () => { audio.dispatchEvent(new Event('loadedmetadata')); });
        expect(q('.vn-clock').textContent).toBe('0:09');
        expect(slider().getAttribute('aria-valuetext')).toBe('0:00 of 0:09');
    });

    it('one note at a time: starting another pauses the first; the end starts the next note', async () => {
        const host2 = document.createElement('div'); document.body.appendChild(host2);
        const root2 = createRoot(host2);
        await render({ playerKey: 'a', nextKey: 'b' });
        await render({ playerKey: 'b' }, root2);
        await key(' ');
        expect(currentVoicePlayback()).toBe('a');
        await key(' ', host2);
        expect(currentVoicePlayback()).toBe('b');
        expect(q('.vn-player').getAttribute('data-playing')).toBe('false');
        // b pauses, a plays to its end, and b starts again by itself.
        await key(' ', host2);
        await key(' ');
        const a = host.querySelector('audio') as FakeMedia;
        await act(async () => { a._playing = false; a.dispatchEvent(new Event('ended')); });
        expect(currentVoicePlayback()).toBe('b');
        expect(q('.vn-player', host2).getAttribute('data-playing')).toBe('true');
        act(() => root2.unmount()); host2.remove();
    });

    it('an undecodable file hands back to the caller (the ordinary file card)', async () => {
        const onMediaError = vi.fn();
        await render({ onMediaError });
        await act(async () => { host.querySelector('audio')!.dispatchEvent(new Event('error')); });
        expect(onMediaError).toHaveBeenCalledTimes(1);
    });
});
