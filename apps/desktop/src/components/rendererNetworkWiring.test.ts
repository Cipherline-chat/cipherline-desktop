// Source pins for the network wiring that lives inside the untestable-in-isolation
// Dashboard / useRealtime bodies. The behaviour itself is tested with each util.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const dashboard = read('./Dashboard.tsx');
const realtime = read('../hooks/useRealtime.ts');

describe('DM pull', () => {
    it('bounds the GET and runs behind the watchdog latch', () => {
        expect(dashboard).toMatch(/messages\/pull`, \{[\s\S]{0,200}timeout: PULL_TIMEOUT_MS/);
        expect(dashboard).toContain('pullLatchRef.current!.request(pullMessagesOnce)');
    });

    it('claims an envelope before decrypting it, and stops taking new ones once superseded', () => {
        const superseded = dashboard.indexOf('if (!lease.isCurrent()) break;');
        const claim = dashboard.indexOf('busyEnvelopeIdsRef.current.add(env.envelope_id)');
        const decrypt = dashboard.indexOf('window.electronAPI!.decryptMessage(env.ciphertext_b64');
        expect(superseded).toBeGreaterThan(-1);
        expect(claim).toBeGreaterThan(superseded);
        expect(decrypt).toBeGreaterThan(claim);
    });

    it('caps held plaintext by not decrypting, never by evicting', () => {
        expect(dashboard).toContain('unpersistedDmRef.current.size + toStore.length >= UNPERSISTED_DM_CAP) continue;');
    });

    it('uses the adaptive fallback poll', () => {
        expect(dashboard).not.toContain('setInterval(pullMessages, 5000)');
        expect(dashboard).toContain('isPullDue(Date.now(), lastPullAtRef.current, getWsHealth())');
    });
});

describe('presence and call-status polls', () => {
    it('keys presence on the listed users, not the conversations array', () => {
        expect(dashboard).toContain('presenceUserKey(conversations)');
        expect(dashboard).toContain('}, [token, presenceIds]);');
    });

    it('polls call status only while visible, and keeps the ghost-banner suppression', () => {
        expect(dashboard).toMatch(/fetchStatus\(\); \}, 3000, \{ immediate: true, onVisible: 'always' \}\)/);
        expect(dashboard).toContain('Date.now() - lastDisconnectTimeRef.current < 20000');
    });
});

describe('WS reconnect', () => {
    it('jitters the backoff and never leaves two dials pending', () => {
        expect(realtime).toMatch(/const scheduleReconnect = \(\) => \{\s*clearRetryTimer\(\);[\s\S]{0,200}setTimeout\(connect, jitteredDelay\(retryDelay\)\)/);
    });

    it('keeps the kill-switch backstop', () => {
        expect(realtime).toContain('retryDelay = 120_000;');
    });
});
