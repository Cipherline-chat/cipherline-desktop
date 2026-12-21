import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';

/**
 * livekit-client applies the SFU's ICE servers (STUN + the TURN relay) only when the client
 * rtcConfig has no `iceServers` key at all; `iceServers: []` throws them away, so a VPN /
 * UDP-blocked network had no relay to fall back to. Never set the key in CallPane.
 */
const src = readFileSync(join(__dirname, 'CallPane.tsx'), 'utf8');

describe('call ICE config', () => {
    it('does not override the SFU-delivered ICE servers (TURN fallback)', () => {
        expect(src).not.toMatch(/rtcConfig:\s*\{[^}]*iceServers/);
        expect(src).toContain('rtcConfig: {},');
    });
    it('livekit-client still gates server ICE servers on an absent client list', () => {
        let lk: string | null = null;
        try { lk = readFileSync(join(dirname(createRequire(import.meta.url).resolve('livekit-client/package.json')), 'dist/livekit-client.esm.mjs'), 'utf8'); } catch { /* deps not installed here */ }
        if (lk === null) return;
        expect(lk).toContain('serverResponse.iceServers && !rtcConfig.iceServers');
    });
});
