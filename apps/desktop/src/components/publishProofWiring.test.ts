import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Source-level wiring guard for "publish only after proof" (utils/publishProof.ts; server half in
 * apps/api/src/calls/publish-proof.ts). Pins registration, not logic: the way this fails silently is the header
 * never being sent (tokens stay ungated, nobody notices) or publish-ready being called before E2EE is active
 * (the whole point lost). Same style as e2eeActivationWiring.test.ts.
 */
const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
const activator = read('E2EEActivator.tsx');
const callPane = read('CallPane.tsx');
const bootstrap = read('../utils/httpBootstrap.ts');
const api = read('../utils/publishProofApi.ts');

describe('publish-after-proof wiring', () => {
    it('the shared axios interceptor stamps the header (Electron and Next both run this renderer)', () => {
        expect(bootstrap).toMatch(/import \{ publishProofHeaders \} from '\.\/publishProof'/);
        expect(bootstrap).toMatch(/publishProofHeaders\(config\.url, config\.method\)/);
    });

    it('publish-ready goes to /calls/publish-ready with { room }', () => {
        expect(api).toMatch(/apiUrl`\/calls\/publish-ready`, \{ room: roomName \}/);
    });

    it('the activator tells the controller "active" ONLY from activation onActive, after E2EE is on', () => {
        expect(activator.match(/markActive\(\)/g)).toHaveLength(1);
        const onActive = activator.indexOf('onActive: () => {');
        const mark = activator.indexOf('proofRef.current?.markActive()');
        expect(onActive).toBeGreaterThan(-1);
        expect(mark).toBeGreaterThan(onActive);
        // the keyless early return precedes activation, so a keyless mount can never reach markActive
        const keyless = activator.indexOf('if (!expectEncrypted) {');
        expect(keyless).toBeGreaterThan(-1);
        expect(keyless).toBeLessThan(onActive);
        expect(activator.slice(keyless, onActive)).toMatch(/return;/);
    });

    it('CallPane hands the hooks to the activator inside <LiveKitRoom>, and publish-ready is not called anywhere else', () => {
        const open = callPane.indexOf('<LiveKitRoom');
        const hook = callPane.indexOf('publishProof={proofHooks}');
        expect(hook).toBeGreaterThan(open);
        expect(hook).toBeLessThan(callPane.indexOf('</LiveKitRoom>'));
        expect(callPane.match(/postPublishReady\(/g)).toHaveLength(1);
    });

    it('the mic is NOT requested at connect for a token that cannot publish, and starts only on release', () => {
        expect(callPane).toMatch(/audio=\{joinWithMic\}/);
        expect(callPane).toMatch(/shouldPublishMicAtConnect\(joinIntent, grants\.microphone\)/);
        const rel = callPane.indexOf('const proofOnReleased');
        const body = callPane.slice(rel, rel + 900);
        expect(body).toContain('!joinIntent.muted');
        expect(body).toContain('!joinIntent.deafened');
        expect(body).toContain('pushToTalk');
        expect(body).toContain('setMicrophoneEnabled(true)');
    });

    it('a release that can never succeed ends the call through a visible error, not silence', () => {
        const f = callPane.indexOf('const proofOnFailure');
        const body = callPane.slice(f, f + 800);
        expect(body).toContain("kind: 'error'");
        expect(body).toContain('stableOnLeave()');
    });
});
