import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CALL_SERVER_HOSTS, CALL_SERVER_LABELS, _setNearestCallRegion, callServerHeaders, ensureFreshRegionForStart, describeCallServer, pickNearest } from './callServers';

describe('callServerHeaders', () => {
    beforeEach(() => _setNearestCallRegion(undefined));
    it('adds the supported list on call start and join (any id shape), fallback_sfu and Calls channels', () => {
        const sid = '3f9d2c1e-aaaa-bbbb-cccc-1234567890ab';
        for (const u of ['/v1/calls/start', 'http://x/v1/calls/start', `/v1/calls/${sid}/join`, `/v1/calls/${sid}/fallback_sfu`, `/v1/huddles/${sid}/calls`, `/v1/huddles/calls/${sid}/join`]) {
            expect(callServerHeaders(u)['x-call-servers'], u).toBe('nyc,la,eu,chi');
        }
    });
    it('adds nothing to any other request (voice channels, huddle moves, status, end, other APIs)', () => {
        const sid = '3f9d2c1e-aaaa-bbbb-cccc-1234567890ab';
        for (const u of [undefined, '/v1/messages', `/v1/calls/${sid}/end`, `/v1/calls/${sid}/status`, `/v1/huddles/calls/${sid}/leave`, `/v1/huddles/calls/${sid}/move`, '/v1/channels/c/join_voice', '/v1/calls/missed/ack']) {
            expect(callServerHeaders(u as string), String(u)).toEqual({});
        }
    });
    it('sends the nearest city only once one has been measured', () => {
        expect(callServerHeaders('/v1/calls/start')['x-call-region']).toBeUndefined();
        _setNearestCallRegion('eu');
        expect(callServerHeaders('/v1/calls/start')['x-call-region']).toBe('eu');
    });
});

describe('pickNearest', () => {
    it('picks the lowest round trip', () => {
        expect(pickNearest({ stl: 60, nyc: 20, la: 90, eu: 140 })).toBe('nyc');
    });
    it('always takes the nearest, with no head start for the core (owner 2026-12-10)', () => {
        expect(pickNearest({ stl: 30, nyc: 25 })).toBe('nyc');
        expect(pickNearest({ stl: 24, nyc: 25 })).toBe('stl');
    });
    it('ignores unreachable cities and handles nothing measured', () => {
        expect(pickNearest({ stl: 60, nyc: undefined, la: NaN })).toBe('stl');
        expect(pickNearest({ nyc: undefined })).toBeUndefined();
        expect(pickNearest({ stl: undefined, eu: 50 })).toBe('eu');
    });
});

describe('CSP host list stays in step with the renderer list', () => {
    const hostsSrc = fs.readFileSync(path.join(__dirname, '../../electron/call-server-hosts.ts'), 'utf8');
    const main = fs.readFileSync(path.join(__dirname, '../../electron/main.ts'), 'utf8');
    it('electron/call-server-hosts.ts lists exactly the renderer hosts', () => {
        for (const [id, host] of Object.entries(CALL_SERVER_HOSTS)) expect(hostsSrc).toContain(`${id}: '${host}'`);
        expect((hostsSrc.match(/^\s+[a-z]+: '[a-z.-]+',$/gm) ?? []).length).toBe(Object.keys(CALL_SERVER_HOSTS).length);
    });
    it('main.ts puts it in connect-src, and never as a wildcard', () => {
        const connect = main.match(/`connect-src ([^`]*)`/)![1];
        expect(connect).toContain('${CALL_SERVER_CSP_CONNECT}');
        expect(connect).not.toMatch(/\*\.cipherline\.chat/);
    });
});

describe('describeCallServer (ping hover names)', () => {
    it('names each city server by its exact host', () => {
        expect(describeCallServer('wss://rtc.cipherline.chat')).toEqual({ name: 'CL-Central-01', city: 'Central US' });
        expect(describeCallServer('wss://rtc-nyc.cipherline.chat/')).toEqual({ name: 'CL-East-01', city: 'New York' });
        expect(describeCallServer('wss://rtc-la.cipherline.chat')).toEqual({ name: 'CL-West-01', city: 'Los Angeles' });
        expect(describeCallServer('wss://RTC-EU.cipherline.chat/rtc?x=1')).toEqual({ name: 'CL-EU-01', city: 'Strasbourg' });
    });
    it('has a label for every city this build can be sent to', () => {
        for (const id of ['stl', ...Object.keys(CALL_SERVER_HOSTS)]) expect(CALL_SERVER_LABELS[id], id).toBeDefined();
        const names = Object.values(CALL_SERVER_LABELS).map(l => l.name);
        expect(new Set(names).size).toBe(names.length);
        for (const n of names) expect(n).toMatch(/^CL-[A-Za-z]+-\d{2}$/);
    });
    it('never gives a lookalike host one of our names', () => {
        expect(describeCallServer('wss://rtc-nyc.cipherline.chat.evil.example')).toEqual({ name: 'rtc-nyc.cipherline.chat.evil.example', city: '' });
        expect(describeCallServer('wss://xrtc.cipherline.chat')?.name).toBe('xrtc.cipherline.chat');
    });
    it('labels the dev box LiveKit (plain ws://) as local', () => {
        expect(describeCallServer('ws://192.168.1.50:7880')).toEqual({ name: 'Local dev server', city: '192.168.1.50' });
        expect(describeCallServer('ws://localhost:7880')?.name).toBe('Local dev server');
    });
    it('returns null for nothing or garbage', () => {
        expect(describeCallServer(null)).toBeNull();
        expect(describeCallServer('')).toBeNull();
        expect(describeCallServer('not a url')).toBeNull();
    });
});

describe('ensureFreshRegionForStart (a VPN switch fires no network event)', () => {
    it('does not measure for joins, other routes, or when the last answer is fresh', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(''));
        try {
            _setNearestCallRegion('nyc', Date.now());
            await ensureFreshRegionForStart('/v1/calls/start');
            await ensureFreshRegionForStart('/v1/calls/00000000-0000-0000-0000-000000000000/join');
            await ensureFreshRegionForStart('/v1/messages/send');
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally { fetchSpy.mockRestore(); _setNearestCallRegion(undefined); }
    });
    it('re-measures before a call start (DM / group and Calls channel) when the answer is stale', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(''));
        try {
            _setNearestCallRegion('nyc', Date.now() - 6_000);
            await ensureFreshRegionForStart('/v1/calls/start');
            expect(fetchSpy).toHaveBeenCalled();
            fetchSpy.mockClear();
            _setNearestCallRegion('nyc', Date.now() - 6_000);
            await ensureFreshRegionForStart('/v1/huddles/00000000-0000-0000-0000-000000000000/calls');
            expect(fetchSpy).toHaveBeenCalled();
        } finally { fetchSpy.mockRestore(); _setNearestCallRegion(undefined); }
    });
    it('never holds a call start back longer than about 2 s', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => undefined));
        try {
            _setNearestCallRegion(undefined);
            const t0 = Date.now();
            await ensureFreshRegionForStart('/v1/calls/start');
            expect(Date.now() - t0).toBeLessThan(3_000);
        } finally { fetchSpy.mockRestore(); }
    });
});
