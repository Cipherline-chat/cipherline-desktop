import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { backgroundRetryDelayMs, isBackgroundRequest, isPlainRateLimit, isSelfPacedRequest, isUserActionRequest, retryAfterMs, routeTemplateOf, shouldToastSlowDown, personJustActed, PERSON_ACTED_WINDOW_MS } from './rateLimit';

describe('retryAfterMs', () => {
    it('prefers retry_after_ms in the body (slowmode, and every 429 once G12 lands)', () => {
        expect(retryAfterMs({ 'retry-after': '30' }, { retry_after_ms: 8200 })).toBe(8200);
    });
    it('reads the throttler headers in SECONDS', () => {
        expect(retryAfterMs({ 'retry-after': '8' }, {})).toBe(8000);
        expect(retryAfterMs({ 'retry-after-message': 3 }, undefined)).toBe(3000);
        expect(retryAfterMs({ 'retry-after-call': '2' }, null)).toBe(2000);
    });
    it('falls back to 5 s when the server said nothing readable (a cross-origin renderer may not see the header)', () => {
        expect(retryAfterMs(undefined, undefined)).toBe(5000);
        expect(retryAfterMs({ 'retry-after': 'soon' }, {})).toBe(5000);
        expect(retryAfterMs({ 'retry-after': '-3' }, { retry_after_ms: 0 })).toBe(5000);
    });
    it('reads retry_after_s in the body (the epoch-registration budget sends it), after retry_after_ms and before the headers', () => {
        expect(retryAfterMs({}, { code: 'EPOCH_REGISTRATION_RATE_LIMITED', retry_after_s: 7 })).toBe(7000);
        expect(retryAfterMs({ 'retry-after': '30' }, { retry_after_s: 2 })).toBe(2000);
        expect(retryAfterMs({}, { retry_after_ms: 1500, retry_after_s: 9 })).toBe(1500);
        expect(retryAfterMs({}, { retry_after_s: 0 })).toBe(5000);
        expect(retryAfterMs({}, { retry_after_s: '7' })).toBe(5000);
    });
    it('caps an absurd wait at 5 minutes', () => {
        expect(retryAfterMs({ 'retry-after': '99999' }, {})).toBe(300_000);
        expect(retryAfterMs({}, { retry_after_ms: 1e12 })).toBe(300_000);
    });
});

describe('background writes (the app sent them, not the person)', () => {
    const SID = '3b81b51b-6ea0-43e6-9873-0b310ae4db1a';
    it('key asks, key acks and epoch claims are background; a person-made write and every read are not', () => {
        expect(isBackgroundRequest('post', `https://api.cipherline.chat/v1/servers/${SID}/key-requests`)).toBe(true);
        expect(isBackgroundRequest('POST', `/v1/servers/${SID}/channel-keys/ack`)).toBe(true);
        expect(isBackgroundRequest('post', `/v1/channels/${SID}/epoch?x=1`)).toBe(true);
        expect(isBackgroundRequest('post', `/v1/servers/${SID}/members/${SID}/ban`)).toBe(false);
        expect(isBackgroundRequest('post', '/v1/channels/' + SID + '/messages')).toBe(false);
        expect(isBackgroundRequest('get', `/v1/servers/${SID}/key-requests`)).toBe(false);
        expect(isBackgroundRequest('post', undefined)).toBe(false);
    });
    it('waits the server\'s Retry-After (plus a little) and gives up after three tries or an over-long ban', () => {
        expect(backgroundRetryDelayMs(0, { 'retry-after': '5' }, {})).toBe(5250);
        expect(backgroundRetryDelayMs(2, { 'retry-after': '5' }, {})).toBe(5250);
        expect(backgroundRetryDelayMs(3, { 'retry-after': '5' }, {})).toBeNull();
        expect(backgroundRetryDelayMs(0, { 'retry-after': '120' }, {})).toBeNull();
        expect(backgroundRetryDelayMs(0, undefined, undefined)).toBe(5250); // no header readable: the 5 s default
    });
    it('an hour-long retry_after_s is an over-long ban: give up, do not wait the 5 s default and send again', () => {
        expect(backgroundRetryDelayMs(0, {}, { code: 'EPOCH_REGISTRATION_RATE_LIMITED', retry_after_s: 3511 })).toBeNull();
        expect(backgroundRetryDelayMs(0, {}, { retry_after_s: 4 })).toBe(4250);
    });
    it('epoch claims pace themselves (EpochBackfillGate / the rotation ladder); key asks and acks do not', () => {
        expect(isSelfPacedRequest(`/v1/channels/${SID}/epoch`)).toBe(true);
        expect(isSelfPacedRequest(`https://api.cipherline.chat/v1/channels/${SID}/epoch?x=1`)).toBe(true);
        expect(isSelfPacedRequest(`/v1/servers/${SID}/key-requests`)).toBe(false);
        expect(isSelfPacedRequest(`/v1/servers/${SID}/channel-keys/ack`)).toBe(false);
        expect(isSelfPacedRequest(`/v1/channels/${SID}/epochs`)).toBe(false);
        expect(isSelfPacedRequest(undefined)).toBe(false);
    });
    it('the Dashboard interceptor hands a throttled epoch claim straight back, before any quiet retry, and never toasts it', () => {
        const src = readFileSync(join(__dirname, '../../components/Dashboard.tsx'), 'utf8');
        const at = src.indexOf('isBackgroundRequest(originalRequest.method, originalRequest.url)) {');
        expect(at).toBeGreaterThan(0);
        const branch = src.slice(at, src.indexOf("console.warn('[ratelimit] background write throttled", at));
        const selfPaced = branch.indexOf('if (isSelfPacedRequest(originalRequest.url)) return Promise.reject(error);');
        expect(selfPaced).toBeGreaterThan(0);
        expect(selfPaced).toBeLessThan(branch.indexOf('backgroundRetryDelayMs('));
        expect(selfPaced).toBeLessThan(branch.indexOf('return axios(originalRequest);'));
    });
});

describe('isPlainRateLimit', () => {
    it('is a 429 that is not slowmode', () => {
        expect(isPlainRateLimit(429, {})).toBe(true);
        expect(isPlainRateLimit(429, { code: 'SLOWMODE_ACTIVE', retry_after_ms: 1000 })).toBe(false);
        expect(isPlainRateLimit(403, {})).toBe(false);
        expect(isPlainRateLimit(undefined, {})).toBe(false);
    });
});

describe('shouldToastSlowDown', () => {
    it('never stacks: one toast per window', () => {
        expect(shouldToastSlowDown(1000, null)).toBe(true);
        expect(shouldToastSlowDown(2000, 1000)).toBe(false);
        expect(shouldToastSlowDown(5000, 1000)).toBe(true);
    });
});

describe('isUserActionRequest', () => {
    it('toasts only for writes the person made', () => {
        for (const m of ['post', 'PUT', 'patch', 'delete']) expect(isUserActionRequest(m)).toBe(true);
        for (const m of ['get', 'GET', 'head', 'options', undefined]) expect(isUserActionRequest(m)).toBe(false);
    });
});

describe('routeTemplateOf (logs carry the route, never the ids)', () => {
    it('strips origin, query and every id-shaped segment', () => {
        expect(routeTemplateOf('https://api.cipherline.chat/v1/servers/3b81b51b-6ea0-43e6-9873-0b310ae4db1a/channels/00000000-0000-4000-8000-000000000010/viewers?x=1'))
            .toBe('/v1/servers/:id/channels/:id/viewers');
        expect(routeTemplateOf('/v1/channels/3b81b51b-6ea0-43e6-9873-0b310ae4db1a/epoch')).toBe('/v1/channels/:id/epoch');
        expect(routeTemplateOf('/v1/messages/123456')).toBe('/v1/messages/:id');
        expect(routeTemplateOf(undefined)).toBe('(unknown)');
    });
    it('Dashboard logs the template, not the URL', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const dash = readFileSync(join(__dirname, '..', '..', 'components', 'Dashboard.tsx'), 'utf8');
        expect(dash).toContain("console.warn('[ratelimit] background read throttled', routeTemplateOf(originalRequest?.url));");
        expect(dash).not.toContain("console.warn('[ratelimit] background read throttled', originalRequest?.url);");
    });
});

describe('quiet 429s (owner report 2026-12-23)', () => {
    it('treats writes the app sends by itself as background', () => {
        for (const url of ['/servers/s/channels/c/key-request', '/channels/c/read', '/achievements/me', '/most-played/me', '/me/listening', '/me/listening/cover', '/auth/status', '/miniapps/sessions/x/events']) {
            expect(isBackgroundRequest('post', `https://api.example/v1${url}`), url).toBe(true);
        }
        expect(isBackgroundRequest('post', 'https://api.example/v1/channels/c/messages')).toBe(false);
    });

    it('only counts a request sent just after a click or key press', () => {
        expect(personJustActed(10_000, null)).toBe(false);
        expect(personJustActed(10_000, 9_500)).toBe(true);
        expect(personJustActed(10_000, 10_000 - PERSON_ACTED_WINDOW_MS - 1)).toBe(false);
    });
});

describe('channel-key sharing and other app traffic never toasts (2026-12-27)', () => {
    const ID = '3f2a1b4c-0000-4000-8000-000000000001';
    it('key-handshake, single and batch, is background and paced by its own caller', () => {
        for (const path of [`/v1/servers/${ID}/key-handshake`, `/v1/servers/${ID}/key-handshake/batch`]) {
            expect(isBackgroundRequest('post', `https://api.cipherline.chat${path}`)).toBe(true);
            expect(isSelfPacedRequest(path)).toBe(true);
        }
    });
    it('other sends the app makes by itself are background', () => {
        for (const path of [`/v1/huddles/calls/${ID}/guest-key`, '/v1/calls/publish-ready', '/v1/messages/ack', '/v1/keys/upload_bundle', '/v1/devices/register', `/v1/history/upload/${ID}`, '/v1/attachments/emoji-downloads']) {
            expect(isBackgroundRequest('post', path), path).toBe(true);
        }
    });
    it('things a person does still toast', () => {
        for (const path of [`/v1/channels/${ID}/messages`, `/v1/servers/${ID}/roles`, `/v1/calls/${ID}/join`, '/v1/attachments/initiate', '/v1/friends/request']) {
            expect(isBackgroundRequest('post', path), path).toBe(false);
        }
    });
});
