import { beforeEach, describe, expect, it, vi } from 'vitest';

const http = vi.hoisted(() => ({ post: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock('axios', () => ({ default: http }));
// The real pacers wait out the server's windows (2 calls / 60 s); here they never wait, so the tests stay instant.
vi.mock('../../modmode/raidActions', async (orig) => {
    const real = await orig<typeof import('../../modmode/raidActions')>();
    return {
        ...real,
        createPacer: () => ({ take: async () => undefined, waitMs: () => 0 }),
        banMany: vi.fn(async (_sid: string, _t: string, ids: readonly string[]) => ({ banned: [ids[0]], refused: ids.slice(1), failed: [] })),
    };
});

import { BULK_MEMBERS_MAX, bulkBan, bulkCase, bulkErrorMessage, bulkKick, bulkRole, estimateSeconds, isRefusal } from './bulkMemberActions';

const err = (status: number, data?: unknown) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });
const ids = (n: number, p = 'u') => Array.from({ length: n }, (_, i) => `${p}${i}`);
const noSleep = vi.fn(async () => undefined);

beforeEach(() => { http.post.mockReset(); http.put.mockReset(); http.delete.mockReset(); noSleep.mockClear(); });

describe('bulkCase (warn / time out through members/bulk)', () => {
    it('sends 200 a call, de-duplicated, with the action body, and sorts each result', async () => {
        http.post.mockImplementation(async (_url: string, body: { user_ids: string[] }) => ({
            data: { results: body.user_ids.map((id, i) => ({ user_id: id.toUpperCase(), status: ['ok', 'forbidden', 'protected', 'not_member', 'error'][i % 5] })) },
        }));
        const list = [...ids(450), 'u0', 'u1'];
        const progress: number[] = [];
        const out = await bulkCase('s1', 'tok', list, { action: 'timeout', reason: 'spam', duration_seconds: 600 }, { onProgress: p => progress.push(p.done), sleep: noSleep });

        expect(http.post).toHaveBeenCalledTimes(3);
        expect(http.post.mock.calls.map(c => (c[1] as { user_ids: string[] }).user_ids.length)).toEqual([BULK_MEMBERS_MAX, BULK_MEMBERS_MAX, 50]);
        const [url, body, cfg] = http.post.mock.calls[0];
        expect(url).toMatch(/\/servers\/s1\/members\/bulk$/);
        expect(body).toMatchObject({ action: 'timeout', reason: 'spam', duration_seconds: 600 });
        expect(cfg).toMatchObject({ headers: { Authorization: 'Bearer tok' } });
        // Results match ids case-insensitively; forbidden / protected / not_member are refusals, anything else a failure.
        expect(out.ok).toHaveLength(90);
        expect(out.refused).toHaveLength(270);
        expect(out.failed).toHaveLength(90);
        expect(progress).toEqual([200, 400, 450]);
    });
    it('a member missing from the results counts as failed, never as done', async () => {
        http.post.mockResolvedValue({ data: { results: [{ user_id: 'a', status: 'ok' }] } });
        expect(await bulkCase('s', 't', ['a', 'b'], { action: 'warn' }, { sleep: noSleep })).toEqual({ ok: ['a'], refused: [], failed: ['b'] });
    });
    it('a 429 is waited out once and retried; a second 429 is thrown', async () => {
        http.post.mockRejectedValueOnce(err(429)).mockResolvedValueOnce({ data: { results: [{ user_id: 'a', status: 'ok' }] } });
        expect((await bulkCase('s', 't', ['a'], { action: 'warn' }, { sleep: noSleep })).ok).toEqual(['a']);
        expect(noSleep).toHaveBeenCalledWith(60_000);

        http.post.mockReset().mockRejectedValue(err(429));
        await expect(bulkCase('s', 't', ['a'], { action: 'warn' }, { sleep: noSleep })).rejects.toThrow('HTTP 429');
        expect(http.post).toHaveBeenCalledTimes(2);
    });
    it('a whole-call refusal (missing reason) is thrown so the dialog can show it', async () => {
        http.post.mockRejectedValue(err(400, { code: 'REASON_REQUIRED' }));
        const e = await bulkCase('s', 't', ['a'], { action: 'warn' }, { sleep: noSleep }).catch(x => x);
        expect(bulkErrorMessage(e)).toBe('This server requires a reason for moderation actions.');
    });
    it('Stop takes effect before the next batch', async () => {
        http.post.mockImplementation(async (_u: string, b: { user_ids: string[] }) => ({ data: { results: b.user_ids.map(user_id => ({ user_id, status: 'ok' })) } }));
        let calls = 0;
        const out = await bulkCase('s', 't', ids(500), { action: 'warn' }, { stopped: () => calls++ >= 1, sleep: noSleep });
        expect(http.post).toHaveBeenCalledTimes(1);
        expect(out.ok).toHaveLength(200);
    });
});

describe('bulkKick (one call each)', () => {
    it('kicks each member once with the reason, sorting refusals from failures', async () => {
        http.post.mockImplementation(async (url: string) => {
            if (url.includes('/members/b/')) throw err(403);
            if (url.includes('/members/c/')) throw err(500);
            return { data: {} };
        });
        const out = await bulkKick('s1', 'tok', ['a', 'b', 'c', 'a'], 'raid', { sleep: noSleep });
        expect(http.post).toHaveBeenCalledTimes(3);
        expect(http.post.mock.calls[0][0]).toMatch(/\/servers\/s1\/members\/a\/kick$/);
        expect(http.post.mock.calls[0][1]).toEqual({ reason: 'raid' });
        expect(out).toEqual({ ok: ['a'], refused: ['b'], failed: ['c'] });
    });
    it('stops between members', async () => {
        http.post.mockResolvedValue({ data: {} });
        let n = 0;
        const out = await bulkKick('s', 't', ids(10), undefined, { stopped: () => n++ >= 3, sleep: noSleep });
        expect(out.ok).toEqual(['u0', 'u1', 'u2']);
    });
});

describe('bulkRole', () => {
    it('adds with PUT and removes with DELETE on the member role route', async () => {
        http.put.mockResolvedValue({});
        http.delete.mockRejectedValueOnce(err(404)).mockResolvedValue({});
        expect(await bulkRole('s1', 'tok', ['a', 'b'], 'r9', true, { sleep: noSleep })).toEqual({ ok: ['a', 'b'], refused: [], failed: [] });
        expect(http.put.mock.calls[1][0]).toMatch(/\/servers\/s1\/members\/b\/roles\/r9$/);
        expect(await bulkRole('s1', 'tok', ['a', 'b'], 'r9', false, { sleep: noSleep })).toEqual({ ok: ['b'], refused: ['a'], failed: [] });
        expect(http.delete).toHaveBeenCalledTimes(2);
        expect(http.post).not.toHaveBeenCalled();
    });
});

describe('bulkBan', () => {
    it('reuses the raid view\'s banMany and maps its outcome', async () => {
        expect(await bulkBan('s', 't', ['a', 'b'], { reason: 'x' })).toEqual({ ok: ['a'], refused: ['b'], failed: [] });
    });
});

describe('helpers', () => {
    it('refusals are the deliberate 4xx answers; 429 and 5xx and network errors are not', () => {
        for (const s of [400, 403, 404, 409]) expect(isRefusal(err(s))).toBe(true);
        for (const s of [401, 429, 500, 503]) expect(isRefusal(err(s))).toBe(false);
        expect(isRefusal(new Error('offline'))).toBe(false);
    });
    it('error copy: known codes in plain words, else the server message, else nothing', () => {
        expect(bulkErrorMessage(err(409, { code: 'MIGRATION_PENDING' }))).toBe('Warnings are not available on this server yet.');
        expect(bulkErrorMessage(err(403, { message: 'Missing permission' }))).toBe('Missing permission');
        expect(bulkErrorMessage(new Error('x'))).toBeNull();
    });
    it('time estimates follow each route\'s bucket', () => {
        expect(estimateSeconds('warn', 0)).toBe(0);
        expect(estimateSeconds('warn', 400)).toBe(0); // 2 calls fit in one window
        expect(estimateSeconds('timeout', 401)).toBe(60); // a third call waits a window
        expect(estimateSeconds('ban', 1000)).toBe(120); // 5 calls → 3 windows
        expect(estimateSeconds('kick', 10)).toBe(0);
        expect(estimateSeconds('kick', 11)).toBe(10);
        expect(estimateSeconds('role', 15)).toBe(0);
        expect(estimateSeconds('role', 200)).toBe(130);
    });
});
