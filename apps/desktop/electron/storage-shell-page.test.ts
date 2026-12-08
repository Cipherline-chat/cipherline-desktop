import { describe, it, expect } from 'vitest';
import * as crypto from 'crypto';
import { storageShellHtml, scriptHash, missingReasonText, moveErrorText, stageText, formatBytes, viewForPage } from './storage-shell-page';

describe('storage shell page', () => {
    const html = storageShellHtml();

    it('allows exactly its own inline script, by hash, and nothing remote', () => {
        const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)![1];
        expect(csp).toContain("default-src 'none'");
        expect(csp).toContain(`script-src 'sha256-${scriptHash()}'`);
        expect(csp).not.toMatch(/unsafe-eval|https?:/);
        const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
        expect(scripts).toHaveLength(1);
        expect(crypto.createHash('sha256').update(scripts[0], 'utf8').digest('base64')).toBe(scriptHash());
    });

    it('never builds markup from strings: no innerHTML / insertAdjacentHTML / document.write', () => {
        expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    });

    it('every reason, error and stage has words', () => {
        for (const r of ['missing-dir', 'timeout', 'missing-marker', 'other-store', 'pointer-corrupt', 'journal-corrupt', 'error'] as const) {
            expect(missingReasonText(r).length).toBeGreaterThan(10);
        }
        for (const c of ['app-still-running', 'source-missing', 'target-not-empty', 'no-space', 'copy-failed', 'verify-failed', 'switch-failed', 'cancelled', 'unexpected'] as const) {
            expect(moveErrorText(c).length).toBeGreaterThan(10);
        }
        expect(stageText('copying', 512, 2048)).toBe('Copying… 512 B of 1.0 KB');
        expect(stageText('verifying', 1536, 2048)).toBe('Checking the copy… 512 B of 1.0 KB');
    });

    it('formatBytes', () => {
        expect(formatBytes(0)).toBe('0 B');
        expect(formatBytes(1536)).toBe('1.5 KB');
        expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB');
        expect(formatBytes(-1)).toBe('0 B');
    });

    it('the view the page gets carries its derived text', () => {
        expect(viewForPage({ mode: 'missing', dir: '/x', reason: 'timeout', busy: null, notice: null }).reasonText).toBe(missingReasonText('timeout'));
    });
});
