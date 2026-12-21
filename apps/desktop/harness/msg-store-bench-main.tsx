// Message-store bench: a stand-in Dashboard (240 plain child components + a message pane + a channel-list badge) fed 200
// events across 50 channels, in two builds of the SAME state shape:
//   "state"  = the old pattern: threads and counts are useState in the host (what Dashboard did)
//   "store"  = the new pattern: the REAL utils/keyedStore + channelMessageStore, subscribers per key, coalesced counts
// Counts renders of the host and of the subscribers. This measures the pattern, not the signed-in app.
//   MSB_OUT=/tmp/msb npx vite build --config harness/msg-store-bench.vite.config.ts
//   python3 -m http.server 5422 --directory /tmp/msb  -> /harness/msg-store-bench.html, then `await __msb.all()`
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { channelMessageStore, channelUnreadStore, COUNT_PUBLISH_MS } from '../src/utils/channelMessageStore';
import { useStoreKey, useCoalescedStoreState } from '../src/utils/keyedStore';

const counters = { host: 0, pane: 0, badge: 0 };
let apply: (kind: 'msg' | 'react' | 'edit', ch: string, i: number) => void = () => {};
const VIEWED = 'c0';

const Row: React.FC<{ i: number }> = React.memo(({ i }) => <div style={{ height: 1 }}>{i}</div>);
const Rows = React.memo(() => <>{Array.from({ length: 240 }, (_, i) => <Row key={i} i={i} />)}</>);
const Pane: React.FC<{ messages: any[] }> = ({ messages }) => { counters.pane++; return <div>{messages.length}</div>; };
const Badge: React.FC<{ counts: Record<string, number> }> = ({ counts }) => { counters.badge++; return <div>{Object.keys(counts).length}</div>; };

const bump = (prev: any[], kind: string, i: number) => {
    const thread = [...prev];
    if (kind === 'msg') return [...thread, { id: 'm' + i, t: i }];
    const idx = thread.length - 1;
    if (idx >= 0) thread[idx] = { ...thread[idx], reactions: { x: [i] } };
    return thread;
};

// Host re-renders are counted by the host's own body, NOT by children: children are memoised and measured on their own.
const StateHost: React.FC = () => {
    counters.host++;
    const [msgs, setMsgs] = useState<Record<string, any[]>>({});
    const [unread, setUnread] = useState<Record<string, number>>({});
    apply = (kind, ch, i) => {
        setMsgs(p => ({ ...p, [ch]: bump(p[ch] ?? [], kind, i) }));
        if (kind === 'msg' && ch !== VIEWED) setUnread(p => ({ ...p, [ch]: (p[ch] ?? 0) + 1 }));
    };
    return <><Pane messages={msgs[VIEWED] ?? []} /><Badge counts={unread} /><Rows /></>;
};

const BoundPane: React.FC = () => { const m = useStoreKey(channelMessageStore, VIEWED) ?? []; return <Pane messages={m} />; };
const StoreHost: React.FC = () => {
    counters.host++;
    const unread = useCoalescedStoreState(channelUnreadStore, COUNT_PUBLISH_MS);
    useEffect(() => { channelMessageStore.reset(); channelUnreadStore.reset(); }, []);
    apply = (kind, ch, i) => {
        channelMessageStore.set(p => ({ ...p, [ch]: bump(p[ch] ?? [], kind, i) }));
        if (kind === 'msg' && ch !== VIEWED) channelUnreadStore.set(p => ({ ...p, [ch]: (p[ch] ?? 0) + 1 }));
    };
    return <><BoundPane /><Badge counts={unread} /><Rows /></>;
};

let root: ReturnType<typeof createRoot> | null = null;
const tick = (ms = 0) => new Promise<void>(r => setTimeout(r, ms));
async function mount(kind: 'state' | 'store') {
    root?.unmount(); await tick(20);
    root = createRoot(document.getElementById('root')!);
    root.render(kind === 'state' ? <StateHost /> : <StoreHost />); await tick(100);
}
async function run(kind: 'state' | 'store', name: string, n: number, make: (i: number) => ['msg' | 'react' | 'edit', string]) {
    await mount(kind);
    for (let i = 0; i < 50; i++) apply('msg', 'c' + i, 1000 + i); // some history everywhere
    await tick(COUNT_PUBLISH_MS + 50);
    const c0 = { ...counters }, t0 = performance.now();
    for (let i = 0; i < n; i++) { const [k, ch] = make(i); apply(k, ch, i); await tick(); }
    await tick(COUNT_PUBLISH_MS + 100);
    return { kind, name, events: n, hostRenders: counters.host - c0.host, viewedPaneRenders: counters.pane - c0.pane, badgeRenders: counters.badge - c0.badge, ms: Math.round(performance.now() - t0) };
}
(window as any).__msb = {
    async all() {
        const out = [];
        for (const kind of ['state', 'store'] as const) {
            out.push(await run(kind, 'message in a channel nobody is viewing', 200, i => ['msg', 'c' + (1 + (i % 49))]));
            out.push(await run(kind, 'reaction in a channel nobody is viewing', 200, i => ['react', 'c' + (1 + (i % 49))]));
            out.push(await run(kind, 'edit in a channel nobody is viewing', 200, i => ['edit', 'c' + (1 + (i % 49))]));
            out.push(await run(kind, 'message in the viewed channel', 200, () => ['msg', VIEWED]));
            out.push(await run(kind, 'mixed: 50 channels, viewed gets 1 in 25', 200, i => ['msg', i % 25 === 0 ? VIEWED : 'c' + (1 + (i % 49))]));
        }
        (window as any).__res = out; return out;
    },
};
