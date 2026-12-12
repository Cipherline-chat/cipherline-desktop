import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    __resetAttachmentSendForTests, clearUploadProgress, runUploadInTurn, setUploadProgress, uploadHoldsLane, uploadProgressOf,
} from './attachmentSend';
import { UNDELIVERED_AFTER_MS } from './undeliveredSend';

describe('attachmentSend', () => {
    beforeEach(() => { vi.useFakeTimers(); __resetAttachmentSendForTests(); });
    afterEach(() => { vi.useRealTimers(); });

    it('tracks a row\'s progress until it is cleared', () => {
        expect(uploadProgressOf('m1')).toBeNull();
        setUploadProgress('m1', 'lane', 0);
        expect(uploadProgressOf('m1')).toBe(0);
        setUploadProgress('m1', 'lane', 42.4);
        expect(uploadProgressOf('m1')).toBe(42);
        setUploadProgress('m1', 'lane', 140);
        expect(uploadProgressOf('m1')).toBe(100);
        clearUploadProgress('m1');
        expect(uploadProgressOf('m1')).toBeNull();
    });

    it('a moving upload holds its lane; a stalled one stops holding it after the undelivered window', () => {
        expect(uploadHoldsLane('lane')).toBe(false);
        setUploadProgress('m1', 'lane', 5);
        expect(uploadHoldsLane('lane')).toBe(true);
        expect(uploadHoldsLane('other')).toBe(false);
        vi.advanceTimersByTime(UNDELIVERED_AFTER_MS - 1);
        setUploadProgress('m1', 'lane', 6); // progress resets the window
        vi.advanceTimersByTime(UNDELIVERED_AFTER_MS - 1);
        expect(uploadHoldsLane('lane')).toBe(true);
        vi.advanceTimersByTime(2);
        expect(uploadHoldsLane('lane')).toBe(false); // stalled: the rows may show their "!"
    });

    it('a finished upload gives the rows queued behind it a fresh window', () => {
        setUploadProgress('m1', 'lane', 50);
        vi.advanceTimersByTime(UNDELIVERED_AFTER_MS + 5);
        clearUploadProgress('m1');
        expect(uploadHoldsLane('lane')).toBe(true);
    });

    it('runs uploads one at a time, in order, and a failure does not stop the next', async () => {
        vi.useRealTimers();
        const log: string[] = [];
        let releaseA!: () => void;
        const a = runUploadInTurn(() => new Promise<string>((res) => { log.push('a start'); releaseA = () => { log.push('a end'); res('a'); }; }));
        const b = runUploadInTurn(async () => { log.push('b start'); throw new Error('b failed'); });
        const c = runUploadInTurn(async () => { log.push('c start'); return 'c'; });
        await Promise.resolve(); await Promise.resolve();
        expect(log).toEqual(['a start']);
        releaseA();
        await expect(a).resolves.toBe('a');
        await expect(b).rejects.toThrow('b failed');
        await expect(c).resolves.toBe('c');
        expect(log).toEqual(['a start', 'a end', 'b start', 'c start']);
    });
});
