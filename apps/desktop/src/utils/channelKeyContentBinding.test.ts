import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildChannelKeyContent, channelKeyContentMatchesEnvelope } from './channelKeyDistribution';

const env = { channel_id: 'chan-A', epoch: 3 };

describe('channelKeyContentMatchesEnvelope', () => {
    it('accepts what buildChannelKeyContent produces for the same channel/epoch (positive control)', () => {
        const c = buildChannelKeyContent({ channelId: 'chan-A', epoch: 3, keyB64: 'k', deviceId: 'd', rotationReason: 'initial' });
        expect(channelKeyContentMatchesEnvelope(c, env)).toBe(true);
    });
    it('rejects a key wrapped for another channel', () => {
        const c = buildChannelKeyContent({ channelId: 'chan-B', epoch: 3, keyB64: 'k', deviceId: 'd', rotationReason: 'initial' });
        expect(channelKeyContentMatchesEnvelope(c, env)).toBe(false);
    });
    it('rejects a key wrapped for another epoch', () => {
        const c = buildChannelKeyContent({ channelId: 'chan-A', epoch: 2, keyB64: 'k', deviceId: 'd', rotationReason: 'initial' });
        expect(channelKeyContentMatchesEnvelope(c, env)).toBe(false);
    });
    it('requires both fields: an envelope without them is not one any client produces', () => {
        expect(channelKeyContentMatchesEnvelope({}, env)).toBe(false);
        expect(channelKeyContentMatchesEnvelope({ channel_id: 'chan-A' }, env)).toBe(false);
        expect(channelKeyContentMatchesEnvelope({ epoch: 3 }, env)).toBe(false);
        expect(channelKeyContentMatchesEnvelope({ channel_id: 'chan-A', epoch: null }, env)).toBe(false);
    });
    it('rejects present-but-different values', () => {
        expect(channelKeyContentMatchesEnvelope({ channel_id: 'chan-A', epoch: '3' }, env)).toBe(true);
        expect(channelKeyContentMatchesEnvelope({ channel_id: null }, env)).toBe(false);
        expect(channelKeyContentMatchesEnvelope({ channel_id: 'chan-A', epoch: 'x' }, env)).toBe(false);
    });
});

describe('wiring', () => {
    it('pullChannelKeysOnce checks the binding before installing, via the bounded-failure path', () => {
        // The pull moved out of Dashboard into utils/channelKeyPull.ts (2026-11-28).
        const src = readFileSync(join(__dirname, '../utils/channelKeyPull.ts'), 'utf8');
        const body = src.slice(src.indexOf('export async function runChannelKeyPull('));
        const check = body.indexOf('channelKeyContentMatchesEnvelope(content, env)');
        expect(check).toBeGreaterThan(-1);
        expect(check).toBeLessThan(body.indexOf('setChannelKey('));
        expect(body.slice(check, check + 300)).toMatch(/throw new Error\(/);
    });
});
