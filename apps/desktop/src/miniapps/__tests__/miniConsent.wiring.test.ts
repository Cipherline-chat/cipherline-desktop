// The small window stays off the questions that ask before a website or YouTube is contacted (found at 1.5 scale: it lay
// over the website question's "Show" button).
import { describe, expect, it } from 'vitest';
import { KEEP_CLEAR } from '../mini/around';

describe('what the small window keeps clear of', () => {
    it('includes the website and YouTube consent cards', () => {
        const parts = KEEP_CLEAR.split(', ');
        expect(parts).toContain('.cl-web-card');
        expect(parts).toContain('.cl-media-consent');
    });
});
