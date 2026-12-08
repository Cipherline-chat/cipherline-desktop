import { describe, it, expect } from 'vitest';
import { buildWsConnect, toBase64Url } from './wsAuth';

describe('buildWsConnect (N-02)', () => {
    const base = 'wss://h/v1/ws';
    it('header mode: token and attest are NOT in the URL', () => {
        const r = buildWsConnect({ base, token: 'aaa.bbb.ccc', version: '0.1.6', attest: 'ab+/c=', deviceId: 'dev 1' });
        expect(r.url).toBe('wss://h/v1/ws?version=0.1.6&device_id=dev%201');
        expect(r.url).not.toContain('aaa.bbb.ccc');
        expect(r.protocols).toEqual(['cipherline.v1', 'cl-token.aaa.bbb.ccc', 'cl-attest.ab-_c']);
    });
    it('header mode without attest/device', () => {
        const r = buildWsConnect({ base, token: 't', version: '1' });
        expect(r.protocols).toEqual(['cipherline.v1', 'cl-token.t']);
        expect(r.url).toBe('wss://h/v1/ws?version=1');
    });
    it('query mode is the legacy form with no subprotocols', () => {
        const r = buildWsConnect({ base, token: 't', version: '1', attest: 'a+', deviceId: 'd', mode: 'query' });
        expect(r.url).toBe('wss://h/v1/ws?token=t&version=1&attest=a%2B&device_id=d');
        expect(r.protocols).toBeUndefined();
    });
    it('names the call cities this build can reach, when given', () => {
        expect(buildWsConnect({ base, token: 't', version: '1', callServers: ['nyc', 'la'] }).url).toBe('wss://h/v1/ws?version=1&call_servers=nyc,la');
    });
    it('base64url output only uses subprotocol-token characters', () => {
        expect(toBase64Url('+/+/==')).toMatch(/^[A-Za-z0-9\-_]*$/);
    });
});
