import { describe, expect, it, vi } from 'vitest';
import { beginMicCall, classifyChannels, createChannelRouter, decideLayout, gainsFor, isMultiChannel } from './micChannels';

const tone = (amp: number, step = 0.05) => Float32Array.from({ length: 2048 }, (_, i) => amp * Math.sin(i * step));
const silent = new Float32Array(2048);

describe('classifyChannels', () => {
    it('finds a mic that only has sound on one side', () => {
        expect(classifyChannels(silent, tone(0.2))).toBe('right');
        expect(classifyChannels(tone(0.2), silent)).toBe('left');
        expect(classifyChannels(tone(0.001), tone(0.2))).toBe('right');
    });
    it('tells a doubled mono mic from true stereo', () => {
        expect(classifyChannels(tone(0.2), tone(0.2))).toBe('same');
        expect(classifyChannels(tone(0.2), tone(0.2, 0.31))).toBe('stereo');
    });
    it('says nothing in silence', () => {
        expect(classifyChannels(silent, silent)).toBeNull();
    });
});

describe('classifyChannels and hiss', () => {
    it('does not count hiss on a dead side, even next to a quiet voice', () => {
        expect(classifyChannels(tone(0.006), tone(0.0009, 0.31))).toBe('left');
    });
    it('judges nothing while there is only hiss', () => {
        expect(classifyChannels(tone(0.002), tone(0.002, 0.31))).toBeNull();
    });
});

describe('decideLayout', () => {
    it('goes with most of the windows', () => {
        expect(decideLayout(['left', 'left', 'left', 'stereo'])).toBe('left');
        expect(decideLayout(['right', 'right', 'same'])).toBe('right');
        expect(decideLayout(['stereo', 'stereo', 'same', 'same'])).toBe('stereo');
        expect(decideLayout(['same', 'same', 'stereo'])).toBe('same');
    });
});

describe('gainsFor', () => {
    it('takes only the live side, or mixes both', () => {
        expect(gainsFor('left')).toEqual({ l: 1, r: 0 });
        expect(gainsFor('right')).toEqual({ l: 0, r: 1 });
        expect(gainsFor('stereo')).toEqual({ l: 0.5, r: 0.5 });
    });
});

describe('one decision per call', () => {
    // A fake audio graph: the meters read whatever `input` holds at that moment.
    const input = { left: silent, right: silent };
    const made: { gain: { value: number; setTargetAtTime: (v: number) => void } }[] = [];
    let meters = 0;
    const node = () => ({ connect: () => {}, disconnect: () => {} });
    const ctx = {
        currentTime: 0,
        createChannelSplitter: node,
        createGain: () => {
            const gain = { value: 1, setTargetAtTime(v: number) { gain.value = v; } };
            const n = { ...node(), gain };
            made.push(n);
            return n;
        },
        createAnalyser: () => {
            const ch = meters++ % 2;
            return { ...node(), fftSize: 0, getFloatTimeDomainData: (a: Float32Array<ArrayBuffer>) => a.set((ch ? input.right : input.left) as Float32Array<ArrayBuffer>) };
        },
    } as unknown as AudioContext;
    const open = (device: string) => {
        made.length = 0;
        const router = createChannelRouter(ctx, node() as unknown as AudioNode, device);
        return { router, gains: () => [made[0].gain.value, made[1].gain.value] };
    };
    const talk = (left: typeof silent, right: typeof silent) => {
        input.left = left; input.right = right;
        vi.advanceTimersByTime(2000);
    };

    it('keeps the first answer until the call or the mic changes', () => {
        vi.useFakeTimers();
        beginMicCall('');
        const a = open('usb');
        talk(silent, silent);
        expect(a.gains()).toEqual([0.5, 0.5]);
        talk(tone(0.2), silent);
        expect(a.gains()).toEqual([1, 0]);
        talk(tone(0.2), tone(0.2, 0.31));
        expect(a.gains()).toEqual([1, 0]);
        a.router.stop();
        expect(open('usb').gains()).toEqual([1, 0]);
        expect(open('headset').gains()).toEqual([0.5, 0.5]);
        beginMicCall('');
        expect(open('usb').gains()).toEqual([0.5, 0.5]);
        vi.useRealTimers();
    });
});

describe('isMultiChannel', () => {
    it('is false for mono or an unknown count', () => {
        const track = (channelCount?: number) => ({ getSettings: () => ({ channelCount }) }) as unknown as MediaStreamTrack;
        expect(isMultiChannel(track(2))).toBe(true);
        expect(isMultiChannel(track(1))).toBe(false);
        expect(isMultiChannel(track(undefined))).toBe(false);
        expect(isMultiChannel(undefined)).toBe(false);
    });
});
