// @vitest-environment jsdom
/**
 * The channel-post interceptor must not declare `ruleset_version` / `engine_level` to an API that has no server rules.
 *
 * Regression (owner, 2026-12-02): a staging desktop build (moderation on) signed in against the prod API (moderation off) got a 400 on
 * EVERY channel send — prod's PostChannelMessageDto runs with forbidNonWhitelisted and does not know those two fields. An API with rules
 * always answers GET servers/:sid/ruleset (200, version 0 when the server has none); one without has no such route (404).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosError, type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

vi.mock('../secureLocalStore', () => ({
    default: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined, whenAccountReady: async () => undefined },
}));

const reg = await import('./rulesRegistry');

const SID = '11111111-1111-4111-8111-111111111111';
const CH = '22222222-2222-4222-8222-222222222222';

let hasRulesRoute: boolean;
let posts: Array<Record<string, unknown>>;

const respond = (config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosResponse => {
    const res = { data, status, statusText: String(status), headers: {}, config } as AxiosResponse;
    const ok = config.validateStatus ? config.validateStatus(status) : status >= 200 && status < 300;
    if (!ok) throw new AxiosError(`status ${status}`, String(status), config, null, res);
    return res;
};

const adapter: AxiosAdapter = async (config) => {
    const url = (config.url ?? '').split('?')[0];
    const method = (config.method ?? 'get').toLowerCase();
    if (method === 'get' && url.endsWith(`/servers/${SID}/ruleset`)) {
        return hasRulesRoute ? respond(config, 200, { version: 0, pending_migration: false, policy_channel_id: null })
            : respond(config, 404, { message: `Cannot GET ${url}` });
    }
    if (method === 'post' && url.endsWith(`/channels/${CH}/messages`)) {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : (config.data ?? {});
        posts.push(body);
        // What the prod DTO does with a field it does not know.
        if (!hasRulesRoute && ('engine_level' in body || 'ruleset_version' in body)) return respond(config, 400, { message: ['property engine_level should not exist'] });
        return respond(config, 201, { id: 'm1' });
    }
    return respond(config, 404, {});
};

const send = () => axios.post(`/v1/channels/${CH}/messages`, { sender_device_id: 'd', epoch: 1, nonce_b64: 'n', ciphertext_b64: 'c', signature_b64: 's' });

const realAdapter = axios.defaults.adapter;
beforeEach(() => {
    posts = [];
    axios.defaults.adapter = adapter;
    reg.installRulesAxiosInterceptor();
    reg.bindRulesSession({ token: 't', userId: 'u', deviceId: 'd' });
    reg.noteServerChannels(SID, [CH]);
});
afterEach(() => {
    axios.defaults.adapter = realAdapter;
    reg.resetRulesRegistryForTests();
});

describe('declaring the rule set only to an API that has server rules', () => {
    it('API without rules (ruleset route 404): the send carries no rules fields and goes through', async () => {
        hasRulesRoute = false;
        await reg.openRulesRuntime(SID);
        const r = await send();
        expect(r.status).toBe(201);
        expect(posts[0]).not.toHaveProperty('engine_level');
        expect(posts[0]).not.toHaveProperty('ruleset_version');
    });

    it('API without rules, no runtime opened for the server yet: still nothing declared', async () => {
        hasRulesRoute = false;
        const r = await send();
        expect(r.status).toBe(201);
        expect(posts[0]).not.toHaveProperty('engine_level');
    });

    it('API with rules (ruleset route answers, even version 0): the send declares version and engine level as before', async () => {
        hasRulesRoute = true;
        await reg.openRulesRuntime(SID);
        const r = await send();
        expect(r.status).toBe(201);
        expect(posts[0]).toHaveProperty('engine_level');
        expect(posts[0]).toHaveProperty('ruleset_version', 0);
    });
});
