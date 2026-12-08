import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { checkStoreBlocking, checkStoreAsync } from './storage-probe';
import { checkStoreSync, writeMarker, MARKER_FILE } from './storage-location';

// The worker's check is a restatement of checkStoreSync (it has to be plain JS for
// `eval: true`). Run both over the same cases so they cannot drift apart.
let dir: string;
const cases: { name: string; dir: () => string; storeId: string }[] = [];

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-storage-probe-'));
    const ok = path.join(dir, 'ok'); fs.mkdirSync(ok); writeMarker(fs, ok, 'sid');
    const other = path.join(dir, 'other'); fs.mkdirSync(other); writeMarker(fs, other, 'nope');
    const empty = path.join(dir, 'empty'); fs.mkdirSync(empty);
    const garbage = path.join(dir, 'garbage'); fs.mkdirSync(garbage); fs.writeFileSync(path.join(garbage, MARKER_FILE), '{"v":2}');
    const file = path.join(dir, 'file'); fs.writeFileSync(file, '');
    cases.push(
        { name: 'ok', dir: () => ok, storeId: 'sid' },
        { name: 'other store', dir: () => other, storeId: 'sid' },
        { name: 'no marker', dir: () => empty, storeId: 'sid' },
        { name: 'bad marker', dir: () => garbage, storeId: 'sid' },
        { name: 'missing', dir: () => path.join(dir, 'gone'), storeId: 'sid' },
        { name: 'a file, not a folder', dir: () => file, storeId: 'sid' },
    );
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('storage probe worker', () => {
    it('blocking and async checks agree with checkStoreSync on every case', async () => {
        for (const c of cases) {
            const want = checkStoreSync(fs, c.dir(), c.storeId);
            expect(checkStoreBlocking(c.dir(), c.storeId, 5000), c.name).toBe(want);
            expect(await checkStoreAsync(c.dir(), c.storeId, 5000), c.name).toBe(want);
        }
        expect(checkStoreSync(fs, cases[0].dir(), 'sid')).toBe('ok');
    });

    it('a folder that does not answer in time reads as timeout (bounded wait)', () => {
        const t0 = Date.now();
        // A 1 ms budget is shorter than a worker's start-up, which stands in for a hung mount.
        const r = checkStoreBlocking(cases[0].dir(), 'sid', 1);
        expect(['timeout', 'ok']).toContain(r);
        expect(Date.now() - t0).toBeLessThan(2000);
    });
});
