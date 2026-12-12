import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Plain text goes through the ordered delivery queue, which waits out the server's 429 window (withRateLimitRetry), so
// the composer must not refuse it locally - the local 5-per-5 s limit showed "That was a lot at once" in normal fast
// chatting. Files and edits are awaited directly and keep the local limit.
const src = readFileSync(fileURLToPath(new URL('./ChatPane.tsx', import.meta.url)), 'utf8');

describe('composer rate limit', () => {
    it('does not apply the local limiter to queued plain-text sends', () => {
        expect(src).toMatch(/const queuedText = !editingId && stagedFiles\.length === 0 && inputText\.trim\(\)\.length > 0;\n\s*const delay = queuedText \? 0 : getRateLimitDelay\(\);/);
    });
    it('queued text is exactly the instant (textOnly) send path', () => {
        expect(src).toMatch(/const textOnly = !editingId && inputText\.trim\(\)\.length > 0;/);
    });
    it('both queued posts retry a 429 instead of failing', () => {
        expect(src.match(/withRateLimitRetry\(\(\) => axios\.post\(/g)?.length).toBeGreaterThanOrEqual(2);
    });
});
