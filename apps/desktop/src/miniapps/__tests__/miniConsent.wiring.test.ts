// The small window stays off the questions that ask before a website or YouTube is contacted (found at 1.5 scale: it lay
// over the website question's "Show" button).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('what the small window keeps clear of', () => {
    it('includes the website and YouTube consent cards', () => {
        const line = readFileSync(join(__dirname, '../mini/MiniWindow.tsx'), 'utf8').split('\n').find(l => l.startsWith('const KEEP_CLEAR ='))!;
        expect(line).toContain('.cl-web-card');
        expect(line).toContain('.cl-media-consent');
    });
});
