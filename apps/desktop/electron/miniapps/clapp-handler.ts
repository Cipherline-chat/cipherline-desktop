/**
 * The `clapp:` scheme (contract §4.2). `clapp://<first 32 hex of bundle_hash>/<path>`
 * serves only files of a bundle the host has opened (verified, pinned) for a frame,
 * and only paths listed in that signed release. Every response carries the
 * contract's CSP; `'unsafe-eval'` is never present.
 *
 * No `electron` import: `register.ts` hands `protocol.handle` the function
 * `createClappHandler` returns.
 */
import { EXT_CONTENT_TYPE, extOf, hostForBundle, type MiniappRelease } from './release';
import { cspSources, releaseDomains } from './domains';
import { tameHtml } from './frame-html';
import { NET_GUARD_JS } from './netguard';

export const CLAPP_SCHEME = 'clapp';
/** Host-supplied script every app document loads first. Reserved: a bundle may not contain `__cl/` paths. */
export const PRELUDE_PATH = '__cl/prelude.js';

/**
 * CSP does not govern WebRTC: an app could open UDP to any address through RTCPeerConnection's ICE servers
 * (measured in the real-Electron hostile test: STUN packets reached a local listener). The frame has no second
 * realm (no iframes, workers or popups), so removing the constructors from its only global closes that path.
 * The same goes for WebTransport. Defence in depth on top of the CSP, not a replacement for it.
 */
const NO_WEBRTC_JS = `(function(){var g=globalThis;['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCSessionDescription','RTCIceCandidate','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver','RTCSctpTransport','RTCDtlsTransport','RTCIceTransport','RTCCertificate','RTCPeerConnectionIceEvent','RTCDataChannelEvent','WebTransport','WebTransportBidirectionalStream','WebTransportDatagramDuplexStream'].forEach(function(n){try{Object.defineProperty(g,n,{value:undefined,configurable:false,writable:false,enumerable:false});}catch(e){try{delete g[n];}catch(_){}}});})();\n`;

/** What every app document runs first: no WebRTC, and no early connection to a name the app picked (packages/shared/miniapps/netguard.js). */
/**
 * §32 the drop zone: a file dragged straight onto a frame never reaches the window around it, so the frame says only THAT
 * one is over it; the window then lays its own drop zone on top (for apps that take files), and the drop lands there.
 */
const FILE_DRAG_JS = `(function(){var w=window;if(w===w.top)return;var p=w.parent,post=p.postMessage,last=0;w.addEventListener('dragover',function(e){var t=e.dataTransfer&&e.dataTransfer.types;if(t&&Array.prototype.indexOf.call(t,'Files')>=0&&Date.now()-last>100){last=Date.now();post.call(p,{cl:'filedrag'},'*');}},true);})();\n`;

export const PRELUDE_JS = NO_WEBRTC_JS + FILE_DRAG_JS + NET_GUARD_JS;

/** Insert the prelude <script> after any BOM / comments / doctype, before everything else (never relying on <head>), and tame the page itself. */
export function injectPrelude(html: string): string {
    const tag = `<script src="/${PRELUDE_PATH}"></script>`;
    const m = /^\uFEFF?(?:\s*<!--[\s\S]*?-->)*\s*(?:<!doctype[^>]*>)?/i.exec(html);
    const at = m ? m[0].length : 0;
    return tameHtml(html.slice(0, at)) + tag + tameHtml(html.slice(at));
}
const HOST_RE = /^[0-9a-f]{32}$/;

/**
 * The ONE place the frame's address is spelled. Electron serves `clapp://<host>/`; the Next host on WebView2 sees
 * `http://clapp.localhost/<host>/` (P4 finding), so its twin of this helper differs while the CSP source and the
 * frame `src` always come from the same function on each host.
 */
export const clappOrigin = (host: string): string => `${CLAPP_SCHEME}://${host}`;
export const clappEntryUrl = (host: string, entry: string): string => `${clappOrigin(host)}/${entry}`;

/**
 * `domains`: a connected app's signed, admin-approved https hosts (apps-store plan 5.1). They are added to connect-src,
 * img-src and media-src ONLY: never script-src (no remote code, T7), frame-src, worker-src or form-action.
 */
export function clappCsp(host: string, ancestors: readonly string[], domains: readonly string[] = []): string {
    const self = clappOrigin(host);
    const net = domains.length ? ` ${cspSources(domains)}` : '';
    return [
        "default-src 'none'",
        `script-src ${self} 'wasm-unsafe-eval'`,
        `style-src ${self} 'unsafe-inline'`,
        `img-src ${self} blob: data:${net}`,
        `media-src ${self} blob:${net}`,
        `font-src ${self}`,
        // §34: the same approved hosts over `wss://`, default port. Never `ws:`.
        `connect-src ${self}${net}${net.replace(/https:\/\//g, 'wss://')}`,
        "frame-src 'none'", "child-src 'none'", "worker-src 'none'", "object-src 'none'",
        "base-uri 'none'", "form-action 'none'",
        `frame-ancestors ${ancestors.length ? ancestors.join(' ') : "'none'"}`,
    ].join('; ');
}

export function clappHeaders(host: string, ancestors: readonly string[], contentType?: string, domains: readonly string[] = []): Record<string, string> {
    const h: Record<string, string> = {
        'Content-Security-Policy': clappCsp(host, ancestors, domains),
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        // CSP does not govern DNS prefetch; this header does (M4: no lookups for names the app never fetches).
        'X-DNS-Prefetch-Control': 'off',
    };
    if (contentType) h['Content-Type'] = contentType;
    return h;
}

export interface ClappDeps {
    /** Release of a bundle a frame has open, by host name. null = not open → 404. */
    lookup: (host: string) => MiniappRelease | null;
    read: (rec: MiniappRelease, path: string) => Promise<Uint8Array | null>;
    /** Origins allowed to frame the app (the renderer's own origin). */
    ancestors: () => readonly string[];
}

export interface ClappResult { status: number; headers: Record<string, string>; body: Uint8Array | null }

/** Pure request → response (testable without Electron). */
export async function serveClapp(method: string, rawUrl: string, range: string | null, deps: ClappDeps): Promise<ClappResult> {
    const none = (status: number): ClappResult => ({ status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" }, body: null });
    if (method !== 'GET' && method !== 'HEAD') return none(405);
    let u: URL;
    try { u = new URL(rawUrl); } catch { return none(400); }
    if (u.protocol !== `${CLAPP_SCHEME}:` || !HOST_RE.test(u.hostname) || u.username || u.password || u.port) return none(404);
    const rec = deps.lookup(u.hostname);
    if (!rec || hostForBundle(rec.bundle_hash) !== u.hostname) return none(404);

    let p: string;
    try { p = decodeURIComponent(u.pathname.replace(/^\/+/, '')); } catch { return none(400); }
    if (p === '') p = String(rec.manifest.entry);
    if (p.includes('\\') || p.includes('\0')) return none(404);
    let body: Uint8Array | null;
    if (p === PRELUDE_PATH) body = Buffer.from(PRELUDE_JS, 'utf8');
    else {
        const file = rec.files.find((f) => f.path === p); // exact match against the signed list
        if (!file) return none(404);
        body = await deps.read(rec, p);
        if (body && extOf(p) === 'html') body = Buffer.from(injectPrelude(Buffer.from(body).toString('utf8')), 'utf8');
    }
    if (!body) return none(404);

    const ct = p === PRELUDE_PATH ? EXT_CONTENT_TYPE.js : (EXT_CONTENT_TYPE[extOf(p)] ?? 'application/octet-stream');
    const headers = clappHeaders(u.hostname, deps.ancestors(), ct, releaseDomains(rec.manifest));
    headers['Accept-Ranges'] = 'bytes';
    const m = range ? /^bytes=(\d{1,15})-(\d{0,15})$/.exec(range) : null;
    if (m) {
        const start = Number(m[1]);
        const end = m[2] === '' ? body.byteLength - 1 : Math.min(Number(m[2]), body.byteLength - 1);
        if (start > end || start >= body.byteLength) return { status: 416, headers: { ...headers, 'Content-Range': `bytes */${body.byteLength}` }, body: null };
        const part = body.subarray(start, end + 1);
        return { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${body.byteLength}`, 'Content-Length': String(part.byteLength) }, body: method === 'HEAD' ? null : part };
    }
    headers['Content-Length'] = String(body.byteLength);
    return { status: 200, headers, body: method === 'HEAD' ? null : body };
}

/** Handler in the shape of Electron's `protocol.handle` (Request → Response). */
export function createClappHandler(deps: ClappDeps): (req: Request) => Promise<Response> {
    return async (req) => {
        const r = await serveClapp(req.method, req.url, req.headers.get('range'), deps);
        return new Response(r.body as BodyInit | null, { status: r.status, headers: r.headers });
    };
}
