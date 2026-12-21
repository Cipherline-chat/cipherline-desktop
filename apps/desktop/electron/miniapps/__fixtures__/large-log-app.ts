/** The app of the Electron run: what every app does when it opens, with the SDK. It tells the window how long it waited. */
import { connectStore, connectToHost, createStore, ready, REJECT } from '../../../../../packages/miniapps-sdk/src';

void (async () => {
    // Patient unless told otherwise: the run wants the real time, also when it is over the SDK's usual 15 s.
    const client = await connectToHost(globalThis as never, location.hash === '#usual' ? {} : { timeoutMs: 300_000 });
    await ready(client);
    const store = createStore<{ count: number; total: number }>({
        sv: 1, init: () => ({ count: 0, total: 0 }), reducer: (s, e) => (e.type === 'add' ? { count: s.count + 1, total: s.total + (e.body.n as number) } : REJECT),
    });
    const t0 = performance.now();
    let answer = 0;
    const ask = client.request.bind(client);
    client.request = (async (m: string, p?: unknown, x?: Transferable[]) => { const r = await ask(m, p, x); if (m === 'state.load') answer = performance.now() - t0; return r; }) as typeof client.request;
    try {
        await connectStore(client, store, 1);
        parent.postMessage({ answer_ms: Math.round(answer), open_ms: Math.round(performance.now() - t0), ...store.state }, '*');
    } catch (e) { parent.postMessage({ error: String((e as Error).message), open_ms: Math.round(performance.now() - t0) }, '*'); }
})();
