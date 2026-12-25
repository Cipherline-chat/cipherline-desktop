/**
 * The page's only way out: messages to the native app, and an axios adapter on top of them. The page holds no token and has no network
 * (CSP connect-src 'none'); every request becomes `{id, method, path, query, body}`, and the native app answers `{id, status, data}` through
 * `window.clReply`, using its own signed-in client. Protocol: docs/plans/apps/phone-automations-bridge.md.
 */
import { AxiosError, CanceledError, type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { matchRule, type Method, type Rule } from './allowList';

export const REQUEST_TIMEOUT_MS = 30_000;
/** Saving or reading a wording may wait for this device's channel keys. */
export const LOCAL_TIMEOUT_MS = 60_000;
export const MAX_BODY_CHARS = 200_000;

export interface NativeRequest { id: string; method: Method; path: string; query: Record<string, string | number | boolean>; body: unknown }
export type NativeNotice =
    | { type: 'ready' }
    | { type: 'title'; title: string }
    | { type: 'unsaved'; value: boolean }
    | { type: 'saved' }
    | { type: 'close'; saved: boolean }
    | { type: 'failed'; reason: 'bad_start' };

export interface BridgeSession { serverId: string; mayCreateRoles: boolean }

interface Pending { finish: (reply: { status: number; data: unknown } | null) => void; drop: () => void }

type NativeWindow = {
    ClNative?: { send?: (json: string) => void };
    webkit?: { messageHandlers?: { cl?: { postMessage?: (json: string) => void } } };
};

/** Android's JavaScript interface, else iOS's message handler, else null (a plain browser). */
export function nativeSender(win: unknown): ((json: string) => void) | null {
    const w = win as NativeWindow;
    const android = w.ClNative;
    if (android && typeof android.send === 'function') return json => android.send!(json);
    const ios = w.webkit?.messageHandlers?.cl;
    if (ios && typeof ios.postMessage === 'function') return json => ios.postMessage!(json);
    return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The path and query of one axios request, or null for anything that is not a plain same-API path. */
function splitUrl(config: InternalAxiosRequestConfig): { path: string; query: NativeRequest['query'] } | null {
    const url = config.url ?? '';
    if (config.baseURL || !url.startsWith('/') || url.startsWith('//') || url.includes('#') || url.includes('\\')) return null;
    const [path, inline, ...rest] = url.split('?');
    if (rest.length) return null;
    const query: NativeRequest['query'] = {};
    if (inline) for (const [k, v] of new URLSearchParams(inline)) query[k] = v;
    if (config.params !== undefined && config.params !== null) {
        if (!isRecord(config.params)) return null;
        for (const [k, v] of Object.entries(config.params)) {
            if (v === undefined || v === null) continue;
            if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return null;
            query[k] = v;
        }
    }
    return { path, query };
}

/** axios has already turned an object body into JSON text by the time an adapter sees it. */
function bodyOf(config: InternalAxiosRequestConfig, method: Method): { ok: true; body: unknown } | { ok: false } {
    if (method === 'GET' || method === 'DELETE' || config.data === undefined || config.data === null || config.data === '') return { ok: true, body: null };
    let body: unknown = config.data;
    if (typeof body === 'string') {
        if (body.length > MAX_BODY_CHARS) return { ok: false };
        try { body = JSON.parse(body); } catch { return { ok: false }; }
    }
    if (!isRecord(body) || Object.getPrototypeOf(body) !== Object.prototype) return { ok: false };
    return JSON.stringify(body).length > MAX_BODY_CHARS ? { ok: false } : { ok: true, body };
}

export interface Bridge {
    adapter: AxiosAdapter;
    /** `window.clReply`: an object or its JSON text. Unknown, late and repeated ids are ignored. */
    reply: (raw: unknown) => void;
    /** A notice to the native app; false when there is no native app to hear it. */
    post: (notice: NativeNotice) => boolean;
    /** Start (or end, with null) a session: what the allow-list is pinned to. Requests still waiting are dropped. */
    setSession: (session: BridgeSession | null) => void;
    pendingCount: () => number;
}

export function createBridge(opts: {
    send: () => ((json: string) => void) | null;
    timeoutMs?: number;
    localTimeoutMs?: number;
}): Bridge {
    const pending = new Map<string, Pending>();
    let session: BridgeSession | null = null;
    let seq = 0;
    // A reply meant for the page that was here before a reload must not answer a request of this one.
    const page = Math.random().toString(36).slice(2, 8);

    const post = (message: NativeNotice | NativeRequest): boolean => {
        const send = opts.send();
        if (!send) return false;
        try { send(JSON.stringify(message)); return true; } catch { return false; }
    };

    const adapter: AxiosAdapter = config => new Promise<AxiosResponse>((resolve, reject) => {
        const refuse = (message: string, code: string) => reject(new AxiosError(message, code, config));
        if (config.signal?.aborted) { reject(new CanceledError(undefined, undefined, config)); return; }
        const method = (config.method ?? 'get').toUpperCase() as Method;
        const target = splitUrl(config);
        const rule: Rule | null = target ? matchRule(method, target.path, session?.serverId ?? null) : null;
        if (!target || !rule || (rule.needsRoleCreate && !session?.mayCreateRoles) || Object.keys(target.query).some(k => !rule.query?.includes(k))) {
            // Ids removed: this is for whoever added a call to the editor and forgot the list (the harness fails on it).
            console.error(`[phone-automations] not allowed: ${method} ${(target?.path ?? 'another address').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '{id}')}`);
            refuse('This page may not ask for that.', 'ERR_NOT_ALLOWED');
            return;
        }
        const body = bodyOf(config, method);
        if (!body.ok) { refuse('This page may not send that.', 'ERR_NOT_ALLOWED'); return; }

        const id = `${page}-${++seq}`;
        const onAbort = () => { done(); reject(new CanceledError(undefined, undefined, config)); };
        const done = () => {
            const p = pending.get(id);
            if (!p) return;
            pending.delete(id);
            clearTimeout(timer);
            config.signal?.removeEventListener?.('abort', onAbort);
        };
        const timer = setTimeout(() => {
            done();
            refuse('The app did not answer in time.', 'ECONNABORTED');
        }, config.timeout || (rule.local ? opts.localTimeoutMs ?? LOCAL_TIMEOUT_MS : opts.timeoutMs ?? REQUEST_TIMEOUT_MS));
        pending.set(id, {
            drop: () => { done(); reject(new CanceledError(undefined, undefined, config)); },
            finish: answer => {
                done();
                // status 0: the native app could not reach the server.
                if (!answer || answer.status === 0) { refuse('Network Error', AxiosError.ERR_NETWORK); return; }
                const response: AxiosResponse = { data: answer.data, status: answer.status, statusText: '', headers: {}, config, request: null };
                const ok = config.validateStatus ? config.validateStatus(answer.status) : answer.status >= 200 && answer.status < 300;
                if (!ok) {
                    reject(new AxiosError(`Request failed with status code ${answer.status}`, answer.status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST, config, null, response));
                    return;
                }
                if (rule.saves) post({ type: 'saved' });
                resolve(response);
            },
        });
        config.signal?.addEventListener?.('abort', onAbort);
        if (!post({ id, method, path: target.path, query: target.query, body: body.body })) {
            done();
            refuse('There is no app to ask.', AxiosError.ERR_NETWORK);
        }
    });

    const reply = (raw: unknown) => {
        let msg = raw;
        if (typeof msg === 'string') { try { msg = JSON.parse(msg); } catch { return; } }
        if (!isRecord(msg) || typeof msg.id !== 'string') return;
        const waiting = pending.get(msg.id);
        if (!waiting) return;
        const status = msg.status;
        const valid = typeof status === 'number' && Number.isInteger(status) && (status === 0 || (status >= 100 && status <= 599));
        waiting.finish(valid ? { status, data: msg.data ?? null } : null);
    };

    return {
        adapter,
        reply,
        post,
        setSession: next => {
            for (const p of [...pending.values()]) p.drop();
            session = next;
        },
        pendingCount: () => pending.size,
    };
}
