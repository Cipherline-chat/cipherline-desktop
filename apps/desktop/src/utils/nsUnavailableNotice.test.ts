import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNsUnavailableHandler, NS_UNAVAILABLE_TOAST_KEY } from './nsUnavailableNotice';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string) => readFileSync(join(SRC, f), 'utf8');

describe('"Noise suppression unavailable" notice', () => {
    it('repeated onNsUnavailable calls produce ONE toast but every telemetry count', () => {
        const push = vi.fn();
        const recordTelemetry = vi.fn();
        const onNsUnavailable = createNsUnavailableHandler({ recordTelemetry, push });
        for (let i = 0; i < 12; i++) onNsUnavailable();
        expect(push).toHaveBeenCalledTimes(1);
        expect(push.mock.calls[0][0]).toMatchObject({ key: NS_UNAVAILABLE_TOAST_KEY, kind: 'warning', title: 'Noise suppression unavailable' });
        expect(recordTelemetry).toHaveBeenCalledTimes(12);
    });

    it('a new call (new handler) may notify again', () => {
        const push = vi.fn();
        createNsUnavailableHandler({ recordTelemetry: () => {}, push })();
        createNsUnavailableHandler({ recordTelemetry: () => {}, push })();
        expect(push).toHaveBeenCalledTimes(2);
    });
});

describe('toast wiring (source scan — the suite runs in node, no DOM)', () => {
    const callPane = read('components/CallPane.tsx');
    const toastCtx = read('contexts/ToastContext.tsx');

    it('CallPane routes onNsUnavailable through the once-per-call handler, not a raw toast.push', () => {
        const block = /onNsUnavailable: \(\) => \{[\s\S]*?\n            \},/.exec(callPane)?.[0] ?? '';
        expect(block).toContain('createNsUnavailableHandler');
        expect(block).not.toContain("title: 'Noise suppression unavailable'");
    });

    it('every repeatable audio toast in the callbacks block carries a dedupe key', () => {
        for (const title of ['Noise suppression paused', 'Noise suppression resumed', 'Switched to Light noise suppression',
            'Switched to basic audio processing', 'Strong has switched to Light']) {
            const i = callPane.indexOf(`title: '${title}'`);
            expect(i, title).toBeGreaterThan(0);
            expect(callPane.slice(Math.max(0, i - 160), i), title).toMatch(/key: 'call-/);
        }
    });

    it('ToastProvider replaces a live toast with the same key instead of stacking', () => {
        expect(toastCtx).toMatch(/key\?: string/);
        expect(toastCtx).toMatch(/keyed\.current\.get\(input\.key\)/);
        expect(toastCtx).toMatch(/prev\.map\(t => \(t\.id === id \? toast : t\)\)/);
    });
});
