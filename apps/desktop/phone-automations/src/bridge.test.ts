import axios, { AxiosError, CanceledError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALLOW_LIST, matchRule } from './allowList';
import { createBridge, LOCAL_TIMEOUT_MS, MAX_BODY_CHARS, nativeSender, REQUEST_TIMEOUT_MS, type Bridge, type NativeRequest } from './bridge';

// axios reads `window.location` when it loads; the desktop test setup's `window` stub has none.
vi.hoisted(() => {
    const w = (globalThis as { window?: { location?: unknown } }).window;
    if (w && !w.location) w.location = { href: 'http://localhost/' };
});

const SID = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const AID = '00000000-0000-4000-8000-000000000010';

function setup(opts: { mayCreateRoles?: boolean; native?: boolean } = {}) {
    const sent: Array<Record<string, unknown>> = [];
    const bridge: Bridge = createBridge({ send: () => (opts.native === false ? null : json => { sent.push(JSON.parse(json)); }) });
    bridge.setSession({ serverId: SID, mayCreateRoles: opts.mayCreateRoles ?? false });
    const http = axios.create({ adapter: bridge.adapter });
    const requests = () => sent.filter(m => m.method) as unknown as NativeRequest[];
    const answer = (status: number, data: unknown = null) => bridge.reply({ id: requests().at(-1)!.id, status, data });
    return { bridge, http, sent, requests, answer };
}

/** axios calls its adapter a few microtasks after `http.get(...)`. */
const tick = () => new Promise<void>(r => queueMicrotask(() => queueMicrotask(() => queueMicrotask(r))));
const sendsNext = async (requests: () => NativeRequest[], n = 1) => { for (let i = 0; i < 50 && requests().length < n; i += 1) await tick(); };
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('it should have failed'); }, (e: AxiosError) => e);

let logged: string[] = [];
beforeEach(() => { logged = []; vi.spyOn(console, 'error').mockImplementation(line => { logged.push(String(line)); }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('what reaches the phone', () => {
    it('sends method, path, query and body, and no header', async () => {
        const { http, requests, answer } = setup();
        const p = http.post(`/servers/${SID}/automations/simulate?expand=1`, { a: 1 }, { headers: { Authorization: 'Bearer secret' } });
        await sendsNext(requests);
        const [req] = requests();
        expect(Object.keys(req)).toEqual(['id', 'method', 'path', 'query', 'body']);
        expect(req).toMatchObject({ method: 'POST', path: `/servers/${SID}/automations/simulate`, query: { expand: '1' }, body: { a: 1 } });
        expect(JSON.stringify(req)).not.toContain('secret');
        answer(201, { ok: true });
        expect((await p).data).toEqual({ ok: true });
    });

    it('takes the query from params too, skipping empty values', async () => {
        const { http, requests, answer } = setup();
        const p = http.get('/native/templates/tpl-1', { params: { kind: 'welcome', other: undefined } });
        await sendsNext(requests);
        expect(requests()[0]).toMatchObject({ query: { kind: 'welcome' }, body: null });
        answer(200, { kind: 'ok', text: 'hi' });
        await p;
    });

    it('passes every rule on the list', async () => {
        const fill = (path: string) => path.replace('{sid}', SID).replace('{id}', AID).replace('{tid}', 'tpl_1');
        for (const rule of ALLOW_LIST) {
            const { http, requests, answer } = setup({ mayCreateRoles: true });
            const p = http.request({ method: rule.method, url: fill(rule.path), data: rule.method === 'POST' || rule.method === 'PUT' ? {} : undefined });
            await sendsNext(requests);
            expect(requests().map(r => `${r.method} ${r.path}`)).toEqual([`${rule.method} ${fill(rule.path)}`]);
            answer(200, {});
            await p;
        }
    });

    it('announces a save only for a successful change to automations', async () => {
        const { http, requests, answer, sent } = setup();
        const run = async (call: () => Promise<unknown>, status: number) => {
            const n = requests().length;
            const p = call().catch(() => {});
            await sendsNext(requests, n + 1);
            answer(status, {});
            await p;
        };
        await run(() => http.get(`/servers/${SID}/automations`), 200);
        await run(() => http.post(`/servers/${SID}/automations/simulate`, {}), 200);
        await run(() => http.put(`/servers/${SID}/automations/${AID}`, {}), 400);
        expect(sent.filter(m => m.type === 'saved')).toHaveLength(0);
        await run(() => http.delete(`/servers/${SID}/automations/${AID}`), 200);
        expect(sent.filter(m => m.type === 'saved')).toHaveLength(1);
    });
});

describe('what never reaches the phone', () => {
    const refused: Array<[string, Parameters<ReturnType<typeof setup>['http']['request']>[0]]> = [
        ['another server', { method: 'get', url: `/servers/${OTHER}/automations` }],
        ['a path not on the list', { method: 'get', url: `/servers/${SID}/bans` }],
        ['another method on a listed path', { method: 'delete', url: `/servers/${SID}/roles` }],
        ['a role delete', { method: 'delete', url: `/servers/${SID}/roles/${AID}` }],
        ['my own account', { method: 'get', url: '/users/me' }],
        ['a full address', { method: 'get', url: `https://example.com/servers/${SID}/automations` }],
        ['a protocol-relative address', { method: 'get', url: `//example.com/servers/${SID}/roles` }],
        ['a base address', { method: 'get', baseURL: 'https://example.com', url: `/servers/${SID}/roles` }],
        ['a climb out', { method: 'get', url: `/servers/${SID}/automations/../bans` }],
        ['an encoded climb', { method: 'put', url: `/servers/${SID}/automations/%2e%2e`, data: {} }],
        ['an id that is not one', { method: 'put', url: `/servers/${SID}/automations/everything`, data: {} }],
        ['a wording id of only dots', { method: 'get', url: '/native/templates/..' }],
        ['a fragment', { method: 'get', url: `/servers/${SID}/roles#x` }],
        ['a backslash', { method: 'get', url: `/servers/${SID}\\roles` }],
        ['two question marks', { method: 'get', url: `/servers/${SID}/roles?a=1?b=2` }],
        ['an unlisted query key', { method: 'get', url: `/servers/${SID}/members?limit=100000` }],
        ['an unlisted param', { method: 'get', url: `/servers/${SID}/roles`, params: { all: true } }],
        ['a param that is an object', { method: 'get', url: '/native/templates/a', params: { kind: { x: 1 } } }],
        ['a list as the body', { method: 'post', url: `/servers/${SID}/automations`, data: [1] }],
        ['text as the body', { method: 'post', url: `/servers/${SID}/automations`, data: 'name=x' }],
        ['a form as the body', { method: 'post', url: `/servers/${SID}/automations`, data: new URLSearchParams({ a: '1' }) }],
        ['a body that is too big', { method: 'post', url: `/servers/${SID}/automations`, data: { name: 'x'.repeat(MAX_BODY_CHARS) } }],
        ['creating a role without the right', { method: 'post', url: `/servers/${SID}/roles`, data: { name: 'x' } }],
    ];
    it.each(refused)('%s', async (_what, config) => {
        const { http, requests, bridge } = setup();
        const error = await failure(http.request(config));
        expect(error.code).toBe('ERR_NOT_ALLOWED');
        expect(requests()).toHaveLength(0);
        expect(bridge.pendingCount()).toBe(0);
    });

    it('says which call was refused, without ids', async () => {
        const { http } = setup();
        await failure(http.get(`/servers/${SID}/automations/runs`));
        expect(logged).toEqual(['[phone-automations] not allowed: GET /servers/{id}/automations/runs']);
    });

    it('nothing before the page is started', async () => {
        const { http, bridge, requests } = setup();
        bridge.setSession(null);
        expect((await failure(http.get(`/servers/${SID}/roles`))).code).toBe('ERR_NOT_ALLOWED');
        expect(requests()).toHaveLength(0);
    });

    it('matches nothing for a relative path or no server', () => {
        expect(matchRule('GET', `servers/${SID}/roles`, SID)).toBeNull();
        expect(matchRule('GET', `/servers/${SID}/roles`, null)).toBeNull();
        expect(matchRule('GET', `/servers/${SID}/roles/`, SID)).toBeNull();
    });
});

describe('errors', () => {
    it.each([[400, AxiosError.ERR_BAD_REQUEST], [403, AxiosError.ERR_BAD_REQUEST], [500, AxiosError.ERR_BAD_RESPONSE]])('a %i keeps the server answer', async (status, code) => {
        const { http, requests, answer } = setup();
        const p = failure(http.get(`/servers/${SID}/automations`));
        await sendsNext(requests);
        answer(status, { message: 'No.' });
        const error = await p;
        expect(error.code).toBe(code);
        expect(error.response?.status).toBe(status);
        expect(error.response?.data).toEqual({ message: 'No.' });
    });

    it.each([0, 42, 1000, 200.5, '200', undefined])('status %s reads as no network', async status => {
        const { http, requests, bridge } = setup();
        const p = failure(http.get(`/servers/${SID}/roles`));
        await sendsNext(requests);
        bridge.reply({ id: requests()[0].id, status, data: [] });
        const error = await p;
        expect(error.code).toBe(AxiosError.ERR_NETWORK);
        expect(error.response).toBeUndefined();
    });

    it('no app to ask is a network error', async () => {
        const { http, bridge } = setup({ native: false });
        expect((await failure(http.get(`/servers/${SID}/roles`))).code).toBe(AxiosError.ERR_NETWORK);
        expect(bridge.pendingCount()).toBe(0);
    });

    it('a reply that never comes times out, and a late one is ignored', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { http, requests, answer, bridge, sent } = setup();
        const p = failure(http.post(`/servers/${SID}/automations`, { name: 'x' }));
        await sendsNext(requests);
        await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
        expect(bridge.pendingCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        const error = await p;
        expect(error.code).toBe('ECONNABORTED');
        expect(bridge.pendingCount()).toBe(0);
        answer(201, {});
        expect(sent.filter(m => m.type === 'saved')).toHaveLength(0);
    });

    it('gives the phone longer for its own encryption work', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { http, requests, bridge } = setup();
        const p = failure(http.post('/native/templates', { kind: 'welcome', text: 'hi' }));
        await sendsNext(requests);
        await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
        expect(bridge.pendingCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(LOCAL_TIMEOUT_MS - REQUEST_TIMEOUT_MS);
        expect((await p).code).toBe('ECONNABORTED');
    });

    it('cancels when the caller gives up', async () => {
        const { http, requests, bridge } = setup();
        const stop = new AbortController();
        const p = failure(http.get(`/servers/${SID}/roles`, { signal: stop.signal }));
        await sendsNext(requests);
        stop.abort();
        expect(await p).toBeInstanceOf(CanceledError);
        expect(bridge.pendingCount()).toBe(0);
    });

    it('drops what is waiting when another session starts', async () => {
        const { http, requests, bridge } = setup();
        const p = failure(http.get(`/servers/${SID}/roles`));
        await sendsNext(requests);
        bridge.setSession({ serverId: OTHER, mayCreateRoles: false });
        expect(await p).toBeInstanceOf(CanceledError);
        expect(bridge.pendingCount()).toBe(0);
    });

    it('ignores replies it did not ask for, and takes JSON text', async () => {
        const { http, requests, bridge } = setup();
        const p = http.get(`/servers/${SID}/roles`);
        await sendsNext(requests);
        for (const junk of [null, 7, 'not json', [], {}, { id: 'nope', status: 200 }, { id: 5, status: 200 }]) bridge.reply(junk);
        expect(bridge.pendingCount()).toBe(1);
        bridge.reply(JSON.stringify({ id: requests()[0].id, status: 200, data: ['a'] }));
        expect((await p).data).toEqual(['a']);
        bridge.reply({ id: requests()[0].id, status: 500 });
        expect(bridge.pendingCount()).toBe(0);
    });
});

describe('finding the app', () => {
    it('uses Android first, then iOS, else nothing', () => {
        const android = vi.fn();
        const ios = vi.fn();
        const webkit = { messageHandlers: { cl: { postMessage: ios } } };
        nativeSender({ ClNative: { send: android }, webkit })!('a');
        nativeSender({ webkit })!('b');
        expect(android).toHaveBeenCalledWith('a');
        expect(ios).toHaveBeenCalledExactlyOnceWith('b');
        expect(nativeSender({})).toBeNull();
        expect(nativeSender({ ClNative: {}, webkit: {} })).toBeNull();
    });

    it('a sender that throws does not break the page', () => {
        const bridge = createBridge({ send: () => () => { throw new Error('gone'); } });
        expect(bridge.post({ type: 'ready' })).toBe(false);
    });
});
