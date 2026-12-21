/** The renderer of the Electron run: opens the app's frame, answers it with the real handlers and router, and notes the times. */
import axios from 'axios';
import { helloMessage, isHelloAck } from '../../../src/miniapps/bridge/router';
import { stripKeyFragments, wrapRawHost, type RawMiniappsHost } from '../../../src/miniapps/host';
import { setMiniappsIdentity } from '../../../src/miniapps/runtime/records';
import { openView } from './large-log-view';

interface Case { frame: string; installId: string; channelId: string; user: string; device: string; app: string; manager: boolean }
const bridge = window as unknown as { electronAPI: { miniapps: RawMiniappsHost }; runCase: (c: Case) => Promise<unknown> };

let waiting = 0;
axios.interceptors.request.use((c) => { (c as { t0?: number }).t0 = performance.now(); return c; });
axios.interceptors.response.use((r) => { waiting += performance.now() - ((r.config as { t0?: number }).t0 ?? 0); return r; });

bridge.runCase = (c) => new Promise((resolve) => {
    setMiniappsIdentity({ userId: c.user, deviceId: c.device });
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    const { port1, port2 } = new MessageChannel();
    const t: Record<string, number> = {};
    const raw = wrapRawHost(bridge.electronAPI.miniapps);
    let opening = 0, lastOpen = 0;
    const host = { ...raw, open: async (...a: Parameters<typeof raw.open>) => { const t0 = performance.now(); try { return await raw.open(...a); } finally { lastOpen = performance.now(); opening += lastOpen - t0; } } };
    const view = openView({
        installId: c.installId, channelId: c.channelId, me: c.app, manager: c.manager, host, stripKeyFragments, post: (m) => port1.postMessage(m),
    });
    port1.onmessage = async (ev) => {
        if (isHelloAck(ev.data)) return;
        const load = (ev.data as { m?: string }).m === 'state.load';
        if (load) { t.asked = performance.now(); waiting = 0; }
        const res = await view.handle(ev.data);
        const ready = performance.now();
        port1.postMessage(res);
        if (load) { t.post = performance.now() - ready; t.answered = performance.now(); t.opening = opening; t.after = t.answered - lastOpen; t.network = waiting; t.ok = res.ok ? 1 : 0; }
    };
    const done = (e: MessageEvent) => {
        if (e.source !== frame.contentWindow) return;
        removeEventListener('message', done);
        resolve({ ...(e.data as object), host_ms: Math.round(t.answered - t.asked), network_ms: Math.round(t.network), opening_ms: Math.round(t.opening), checking_ms: Math.round(t.after - t.post), post_ms: Math.round(t.post), answered_ok: t.ok === 1 });
    };
    addEventListener('message', done);
    frame.onload = () => frame.contentWindow!.postMessage(helloMessage(), '*', [port2]);
    frame.src = c.frame;
    document.body.append(frame);
});
