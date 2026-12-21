// Live-events bench: the REAL useRealtime hook over a fake WebSocket, hosted by a stand-in "Dashboard"
// (the hook's only consumer in the app) that sits on top of ~240 plain components. Counts how many times the
// host re-renders per realtime event kind. Version-agnostic: runs unchanged against the base and the fixed hook.
//   LEB_OUT=/tmp/leb npx vite build --config harness/live-events-bench.vite.config.ts
//   python3 -m http.server 5421 --directory /tmp/leb  -> /harness/live-events-bench.html, then `await __leb.all()`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { useRealtime } from '../src/hooks/useRealtime';

const subs = import.meta.glob('./live-events-bench-subs.tsx', { eager: true }) as Record<string, { Subs?: React.FC; subCount?: () => number }>;
const Subs = Object.values(subs)[0]?.Subs;
const subCount = Object.values(subs)[0]?.subCount;

class FakeWS {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    static last: FakeWS | null = null;
    readyState = 0; onopen: any; onmessage: any; onclose: any; onerror: any;
    constructor(public url: string) { FakeWS.last = this; setTimeout(() => { this.readyState = 1; this.onopen?.({}); }, 0); }
    send() {} close() { this.readyState = 3; }
    addEventListener() {} removeEventListener() {}
}
(window as any).WebSocket = FakeWS;

let hostRenders = 0;
const Row: React.FC<{ i: number }> = ({ i }) => <div style={{ height: 1 }}>{i}</div>;
const Host: React.FC = () => {
    useRealtime('bench-token', undefined, undefined, 'bench-dev', 'me');
    hostRenders++;
    return <>{Subs ? <Subs /> : null}{Array.from({ length: 240 }, (_, i) => <Row key={i} i={i} />)}</>;
};
createRoot(document.getElementById('root')!).render(<Host />);

const tick = () => new Promise<void>(r => setTimeout(r, 0));
const push = (event: string, data: unknown) => FakeWS.last!.onmessage({ data: JSON.stringify({ event, data }) });
async function run(name: string, n: number, make: (i: number) => [string, unknown]) {
    await tick(); await tick();
    const h0 = hostRenders, s0 = subCount?.() ?? 0, t0 = performance.now();
    for (let i = 0; i < n; i++) { const [e, d] = make(i); push(e, d); await tick(); }
    await tick(); await tick();
    return { name, events: n, hostRenders: hostRenders - h0, subscriberRenders: (subCount?.() ?? 0) - s0, ms: Math.round(performance.now() - t0) };
}
(window as any).__leb = {
    async all() {
        await new Promise(r => setTimeout(r, 300));
        const out = [];
        // 50 conversations, each a typer starting then stopping (new typer = real change; refreshes are de-duplicated)
        out.push(await run('typing start (new typer)', 200, i => ['typing:start', { conversation_id: 'c' + (i % 50), user_id: 'u' + i }]));
        out.push(await run('typing stop', 200, i => ['typing:stop', { conversation_id: 'c' + (i % 50), user_id: 'u' + i }]));
        out.push(await run('read receipt', 200, i => ['message:read', { conversation_id: 'c' + (i % 50), reader_user_id: 'u' + (i % 7), read_at: 1000 + i }]));
        out.push(await run('voice join/leave', 200, i => ['channel:voice_state', { channel_id: 'v' + (i % 20), user_id: 'u' + (i % 30), action: i % 2 ? 'leave' : 'join', display_name: 'U' }]));
        (window as any).__res = out; return out;
    },
};
