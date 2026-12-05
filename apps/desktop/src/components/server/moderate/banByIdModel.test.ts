import { describe, it, expect } from 'vitest';
import { BAN_BY_ID_MAX, flagsFor, isOverridable, needsTypedConfirm, parseIds, rowFromError, runBanBatch, summarize, type BanRow } from './banByIdModel';
import { classifyModError } from './moderateModel';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });

describe('parseIds', () => {
    it('splits on lines, commas, semicolons and spaces; lower-cases; de-duplicates; counts repeats', () => {
        const p = parseIds(`${id(1)}\n${id(2).toUpperCase()}, ${id(1)};${id(3)}  ${id(2)}`);
        expect(p.ids).toEqual([id(1), id(2), id(3)]);
        expect(p.duplicates).toBe(2);
        expect(p.invalid).toEqual([]);
        expect(p.truncated).toBe(false);
    });
    it('flags what is not a user id, once', () => {
        const p = parseIds(`${id(1)}\nnot-an-id\nnot-an-id\n12345\n${id(2)}x`);
        expect(p.ids).toEqual([id(1)]);
        expect(p.invalid).toEqual(['not-an-id', '12345', `${id(2)}x`]);
    });
    it('caps at 200 distinct ids and says so', () => {
        const text = Array.from({ length: 205 }, (_, i) => id(i + 1)).join('\n');
        const p = parseIds(text);
        expect(p.ids).toHaveLength(BAN_BY_ID_MAX);
        expect(p.truncated).toBe(true);
        expect(parseIds(Array.from({ length: 200 }, (_, i) => id(i + 1)).join(',')).truncated).toBe(false);
    });
    it('empty text is nothing', () => {
        expect(parseIds('  \n ,; ')).toEqual({ ids: [], invalid: [], duplicates: 0, truncated: false });
    });
});

describe('typed confirmation threshold', () => {
    it('from 10 ids', () => {
        expect(needsTypedConfirm(9)).toBe(false);
        expect(needsTypedConfirm(10)).toBe(true);
        expect(needsTypedConfirm(200)).toBe(true);
    });
});

describe('per-id results', () => {
    it('maps the API errors to rows', () => {
        expect(rowFromError(classifyModError(apiErr(409, { code: 'ALREADY_BANNED' }))).status).toBe('already');
        expect(rowFromError(classifyModError(apiErr(404, { message: 'User not found' }))).status).toBe('not_found');
        expect(rowFromError(classifyModError(apiErr(403, { code: 'PROTECTED_ROLE', message: 'Protected' }))).status).toBe('protected');
        expect(rowFromError(classifyModError(apiErr(403, { message: 'no' }))).status).toBe('forbidden');
        expect(rowFromError(classifyModError(apiErr(409, { code: 'RECENT_ACTION', recent: { case_number: 3, action: 'ban', minutes_ago: '1.0' } }))).status).toBe('recent');
        expect(rowFromError(classifyModError(apiErr(500))).status).toBe('error');
    });
    it('"already banned" and "recent" offer an override with the right flag', () => {
        expect(isOverridable('already')).toBe(true);
        expect(isOverridable('recent')).toBe(true);
        expect(isOverridable('protected')).toBe(false);
        expect(flagsFor('already')).toEqual({ confirmDuplicate: true });
        expect(flagsFor('recent')).toEqual({ confirmRecent: true });
        expect(flagsFor('error')).toEqual({});
    });
    it('summarises, leaving out zero counts', () => {
        const rows: BanRow[] = [{ id: 'a', status: 'banned' }, { id: 'b', status: 'banned' }, { id: 'c', status: 'already' }, { id: 'd', status: 'not_found' }];
        expect(summarize(rows)).toBe('2 banned, 1 already banned, 1 not found');
        expect(summarize([])).toBe('');
    });
});

describe('runBanBatch', () => {
    const run = (send: (id: string) => Promise<number | null>, ids: string[], extra: Partial<Parameters<typeof runBanBatch>[0]> = {}) => {
        const rows: BanRow[] = [];
        const sleeps: number[] = [];
        const p = runBanBatch({ ids, send, onRow: r => rows.push(r), sleep: async ms => { sleeps.push(ms); }, ...extra });
        return { p, rows, sleeps };
    };

    it('bans one after another, in order, paced between requests (not after the last)', async () => {
        const order: string[] = [];
        const { p, rows, sleeps } = run(async i => { order.push(i); return order.length; }, [id(1), id(2), id(3)]);
        const r = await p;
        expect(order).toEqual([id(1), id(2), id(3)]);
        expect(r).toEqual({ banned: 3, stopped: null });
        expect(rows.filter(x => x.status === 'banned').map(x => x.caseNumber)).toEqual([1, 2, 3]);
        expect(sleeps).toHaveLength(2);
    });

    it('records each outcome and carries on past a failure', async () => {
        const { p, rows } = run(async i => {
            if (i === id(2)) throw apiErr(409, { code: 'ALREADY_BANNED' });
            if (i === id(3)) throw apiErr(404, { message: 'User not found' });
            if (i === id(4)) throw apiErr(403, { code: 'PROTECTED_ROLE', message: 'Protected' });
            return null;
        }, [id(1), id(2), id(3), id(4), id(5)]);
        const r = await p;
        const final = new Map(rows.map(x => [x.id, x.status]));
        expect([...final.values()]).toEqual(['banned', 'already', 'not_found', 'protected', 'banned']);
        expect(r.banned).toBe(2);
    });

    it('a 429 waits and retries the same id; after the retries it is a row, not a crash', async () => {
        let calls = 0;
        const ok = run(async () => { calls++; if (calls < 3) throw apiErr(429); return 5; }, [id(1)]);
        expect(await ok.p).toEqual({ banned: 1, stopped: null });
        expect(calls).toBe(3);
        expect(ok.sleeps.filter(ms => ms > 5000)).toHaveLength(2);
        const bad = run(async () => { throw apiErr(429); }, [id(1)], { retries: 1 });
        await bad.p;
        expect(bad.rows.at(-1)?.status).toBe('rate');
    });

    it('REASON_REQUIRED stops the whole run and leaves the rest untried', async () => {
        const { p, rows } = run(async () => { throw apiErr(400, { code: 'REASON_REQUIRED', message: 'x' }); }, [id(1), id(2), id(3)]);
        expect(await p).toEqual({ banned: 0, stopped: 'reason_required' });
        expect(rows.filter(r => r.status === 'skipped').map(r => r.id)).toEqual([id(1), id(2), id(3)]);
    });

    it('Stop skips what has not started', async () => {
        let stop = false;
        const { p, rows } = run(async i => { if (i === id(1)) stop = true; return null; }, [id(1), id(2), id(3)], { isCancelled: () => stop });
        expect(await p).toEqual({ banned: 1, stopped: 'cancelled' });
        expect(rows.filter(r => r.status === 'skipped').map(r => r.id)).toEqual([id(2), id(3)]);
    });
});
