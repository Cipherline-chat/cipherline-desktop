// @vitest-environment jsdom
/**
 * Resolving / opening the originals of cross-channel replies (hooks/useCrossChannelReplies.ts) with stand-in deps:
 * one fetch per source channel per tick, the four outcomes (found / deleted / forbidden / error + retry), and the
 * jump (navigate only once the original is confirmed there for this reader).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useCrossChannelReplies, type CrossReplyApi, type CrossReplyDeps } from './useCrossChannelReplies';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ANN = 'chan-ann';
type Row = { id: string; deleted?: boolean; content?: { client_msg_id?: string; text?: string } };

let root: Root;
let host: HTMLDivElement;
let api: CrossReplyApi;
let threads: Record<string, Row[]>;

function mount(deps: Partial<CrossReplyDeps>) {
    const full: CrossReplyDeps = {
        fetchRows: vi.fn(async () => []),
        ingest: vi.fn(async (cid: string, rows: Array<{ id: string }>) => { threads[cid] = [...(threads[cid] ?? []), ...rows as Row[]]; return rows.map(r => r.id); }),
        threadOf: (cid: string) => threads[cid],
        navigate: vi.fn(),
        channelKnown: (cid: string) => cid === ANN,
        ...deps,
    };
    const Probe: React.FC = () => { api = useCrossChannelReplies(full); return null; };
    act(() => { root.render(React.createElement(Probe)); });
    return full;
}
const flush = async () => { await act(async () => { await new Promise(r => setTimeout(r, 5)); }); };
const err = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

beforeEach(() => {
    threads = {};
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('useCrossChannelReplies', () => {
    it('two originals of one channel requested in the same render share ONE fetch; both then resolve from the cache', async () => {
        const fetchRows = vi.fn(async (_c: string, ids: string[]) => ids.map(id => ({ id })));
        const deps = mount({ fetchRows });
        act(() => { api.request(ANN, 'm-1'); api.request(ANN, 'm-2'); });
        expect(api.lookup(ANN, 'm-1').status).toBe('loading');
        await flush();
        expect(fetchRows).toHaveBeenCalledTimes(1);
        expect(fetchRows.mock.calls[0]).toEqual([ANN, ['m-1', 'm-2']]);
        expect(deps.ingest).toHaveBeenCalledTimes(1);
        expect(api.lookup(ANN, 'm-1')).toMatchObject({ status: 'found', target: { id: 'm-1' } });
        // Asked once per session: a second request does not refetch.
        act(() => { api.request(ANN, 'm-1'); });
        await flush();
        expect(fetchRows).toHaveBeenCalledTimes(1);
    });

    it('an original already cached is never fetched (also matched by client_msg_id)', async () => {
        threads[ANN] = [{ id: 'server-id', content: { client_msg_id: 'm-1' } }];
        const fetchRows = vi.fn(async () => []);
        mount({ fetchRows });
        act(() => { api.request(ANN, 'm-1'); });
        await flush();
        expect(fetchRows).not.toHaveBeenCalled();
        expect(api.lookup(ANN, 'm-1').status).toBe('found');
    });

    it('a tombstone, or no row at all, resolves DELETED and is not ingested', async () => {
        const deps = mount({ fetchRows: vi.fn(async () => [{ id: 'm-1', deleted: true }]) });
        act(() => { api.request(ANN, 'm-1'); api.request(ANN, 'm-2'); });
        await flush();
        expect(api.lookup(ANN, 'm-1').status).toBe('deleted');
        expect(api.lookup(ANN, 'm-2').status).toBe('deleted');
        expect(deps.ingest).not.toHaveBeenCalled();
    });

    it('a 403 resolves FORBIDDEN ("you no longer have access"); a network error resolves ERROR and can be retried', async () => {
        const fetchRows = vi.fn()
            .mockRejectedValueOnce(err(403))
            .mockRejectedValueOnce(new Error('Network Error'))
            .mockResolvedValueOnce([{ id: 'm-2' }]);
        mount({ fetchRows });
        act(() => { api.request(ANN, 'm-1'); });
        await flush();
        expect(api.lookup(ANN, 'm-1').status).toBe('forbidden');
        act(() => { api.request(ANN, 'm-2'); });
        await flush();
        expect(api.lookup(ANN, 'm-2').status).toBe('error');
        act(() => { api.request(ANN, 'm-2'); }); // Retry
        await flush();
        expect(api.lookup(ANN, 'm-2').status).toBe('found');
    });

    it('fetched but dropped by ingest (retention, a refused row) = deleted, never a quote of nothing', async () => {
        mount({ fetchRows: vi.fn(async () => [{ id: 'm-1' }]), ingest: vi.fn(async () => []) });
        act(() => { api.request(ANN, 'm-1'); });
        await flush();
        expect(api.lookup(ANN, 'm-1').status).toBe('deleted');
    });

    it('a CHILD reading lookup() while it renders sees the fetched original in the same pass (the chat pane does this)', async () => {
        // Regression: refreshing the hook's deps in an effect served the child the previous render's threads, so a
        // fetched original stayed on "loading" for good (harness/cross-reply-shots.mjs caught it in the real pane).
        const seen: string[] = [];
        const Child: React.FC<{ api: CrossReplyApi }> = ({ api: a }) => { const l = a.lookup(ANN, 'm-1'); seen.push(`${l.status}:${l.target ? 'held' : 'none'}`); return null; };
        const Parent: React.FC = () => {
            const [t, setT] = React.useState<Record<string, Row[]>>({});
            api = useCrossChannelReplies({
                fetchRows: async () => [{ id: 'm-1' }],
                ingest: async (cid, rows) => { setT(prev => ({ ...prev, [cid]: rows as Row[] })); return rows.map(r => r.id); },
                threadOf: cid => t[cid], navigate: () => {}, channelKnown: () => true,
            });
            return React.createElement(Child, { api });
        };
        act(() => { root.render(React.createElement(Parent)); });
        act(() => { api.request(ANN, 'm-1'); });
        await flush();
        expect(seen[seen.length - 1]).toBe('found:held');
    });

    describe('open (the jump)', () => {
        it('cached original: navigates straight away', async () => {
            threads[ANN] = [{ id: 'm-1' }];
            const deps = mount({});
            let res = '';
            await act(async () => { res = await api.open(ANN, 'm-1'); });
            expect(res).toBe('ok');
            expect(deps.navigate).toHaveBeenCalledWith(ANN, 'm-1');
            expect(deps.fetchRows).not.toHaveBeenCalled();
        });

        it('not cached: fetches it first (the quote shows "opening" meanwhile), then navigates', async () => {
            let release!: () => void;
            const gate = new Promise<void>(r => { release = r; });
            const deps = mount({ fetchRows: vi.fn(async () => { await gate; return [{ id: 'm-1' }]; }) });
            let p!: Promise<string>;
            act(() => { p = api.open(ANN, 'm-1'); });
            expect(api.opening.has(`${ANN}:m-1`)).toBe(true);
            expect(deps.navigate).not.toHaveBeenCalled();
            release();
            let res = '';
            await act(async () => { res = await p; });
            expect(res).toBe('ok');
            expect(deps.navigate).toHaveBeenCalledWith(ANN, 'm-1');
            expect(api.opening.size).toBe(0);
        });

        it('deleted original: no navigation, result "deleted"', async () => {
            const deps = mount({ fetchRows: vi.fn(async () => []) });
            let res = '';
            await act(async () => { res = await api.open(ANN, 'm-1'); });
            expect(res).toBe('deleted');
            expect(deps.navigate).not.toHaveBeenCalled();
        });

        it('a channel no longer in the reader\'s list: "forbidden" without even asking the server', async () => {
            const deps = mount({});
            let res = '';
            await act(async () => { res = await api.open('chan-gone', 'm-1'); });
            expect(res).toBe('forbidden');
            expect(deps.fetchRows).not.toHaveBeenCalled();
            expect(deps.navigate).not.toHaveBeenCalled();
        });

        it('a 403 on the check: "forbidden", no navigation', async () => {
            const deps = mount({ fetchRows: vi.fn(async () => { throw err(403); }) });
            let res = '';
            await act(async () => { res = await api.open(ANN, 'm-1'); });
            expect(res).toBe('forbidden');
            expect(deps.navigate).not.toHaveBeenCalled();
        });
    });
});
