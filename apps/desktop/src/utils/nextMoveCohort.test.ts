import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { parseNextMove, isInNextMoveCohort, hashUserId, hashDeviceId, bucketOf, NEXT_MOVE_OFF } from './nextMoveCohort';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ids = { userId: 'user-1', deviceId: 'device-1' };

describe('parseNextMove (fails closed)', () => {
    it('nothing / junk → nobody', () => {
        for (const v of [undefined, null, 'x', 5, [], {}]) expect(parseNextMove(v)).toEqual(NEXT_MOVE_OFF);
    });
    it('clamps percent, floors it, drops bad allow entries', () => {
        expect(parseNextMove({ percent: 250 }).percent).toBe(100);
        expect(parseNextMove({ percent: -3 }).percent).toBe(0);
        expect(parseNextMove({ percent: 12.9 }).percent).toBe(12);
        expect(parseNextMove({ percent: '50' }).percent).toBe(0);
        const good = 'a'.repeat(16);
        expect(parseNextMove({ allow: [good, 'abc', 'ZZ'.repeat(10), 5, 'A'.repeat(16)] }).allow).toEqual([good]);
    });
});

describe('isInNextMoveCohort', () => {
    it('hash scheme matches the documented sha256 domain strings', async () => {
        expect(await hashUserId('u')).toBe(sha('cl-next-move-v1:user:u'));
        expect(await hashDeviceId('d')).toBe(sha('cl-next-move-v1:device:d'));
    });
    it('default config moves nobody, even a 0% with no list', async () => {
        expect(await isInNextMoveCohort(NEXT_MOVE_OFF, ids)).toBe(false);
    });
    it('allowlist by user id prefix or device id prefix', async () => {
        const u = (await hashUserId(ids.userId)).slice(0, 16);
        const d = (await hashDeviceId(ids.deviceId)).slice(0, 20);
        expect(await isInNextMoveCohort({ percent: 0, allow: [u] }, ids)).toBe(true);
        expect(await isInNextMoveCohort({ percent: 0, allow: [d] }, ids)).toBe(true);
        expect(await isInNextMoveCohort({ percent: 0, allow: [u] }, { userId: 'other', deviceId: 'other' })).toBe(false);
    });
    it('percent is a stable per-device bucket and is monotonic', async () => {
        const b = bucketOf(await hashDeviceId(ids.deviceId));
        expect(await isInNextMoveCohort({ percent: b, allow: [] }, ids)).toBe(false);
        expect(await isInNextMoveCohort({ percent: b + 1, allow: [] }, ids)).toBe(true);
        expect(await isInNextMoveCohort({ percent: 100, allow: [] }, ids)).toBe(true);
    });
    it('buckets spread roughly evenly (1000 devices, 10% ≈ 100 ± 40)', async () => {
        let n = 0;
        for (let i = 0; i < 1000; i++) if (await isInNextMoveCohort({ percent: 10, allow: [] }, { userId: 'x', deviceId: `dev-${i}` })) n++;
        expect(n).toBeGreaterThan(60); expect(n).toBeLessThan(140);
    });
});
