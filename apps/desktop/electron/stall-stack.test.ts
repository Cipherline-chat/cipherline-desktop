import { describe, it, expect } from 'vitest';
import { formatFrame, formatStack } from './stall-stack';
import { DETAIL_RE } from './freeze-monitor';

describe('stall-stack formatting', () => {
    it('keeps only the basename and a 1-based line, never a path', () => {
        const s = formatFrame({ functionName: 'readVault', url: 'file:///C:/Users/Jane Doe/AppData/Local/Programs/Cipherline/resources/app.asar/dist-electron/main.js?x=1#h', lineNumber: 41 });
        expect(s).toBe('readVault(main.js:42)');
        expect(s).not.toMatch(/Jane|Users|AppData/);
    });
    it('names anonymous frames and replaces unsafe characters', () => {
        expect(formatFrame({ functionName: '', url: '', lineNumber: 0 })).toBe('anon(:1)');
        expect(formatFrame({ functionName: 'a<b>$c', url: 'x y.js', lineNumber: 'bad' })).toBe('a_b__c(x_y.js:0)');
    });
    it('always satisfies the log detail pattern and stays within 240 chars', () => {
        const frames = Array.from({ length: 9 }, (_, i) => ({ functionName: 'f'.repeat(80) + i, url: '/p/' + 'g'.repeat(80) + '.js', lineNumber: i }));
        const s = formatStack(frames, true);
        expect(s.length).toBeLessThanOrEqual(240);
        expect(DETAIL_RE.test(s)).toBe(true);
        expect(formatStack([{ functionName: 'weird\u0000\n"<script>', url: 'C:\\a\\b.js', lineNumber: 3 }], false)).toMatch(DETAIL_RE);
        expect(formatStack([], false)).toBe('late');
    });
    it('caps the number of frames', () => {
        const s = formatStack(Array.from({ length: 20 }, () => ({ functionName: 'f', url: 'a.js', lineNumber: 1 })), true);
        expect(s.split('|').length).toBe(6); // marker + 5 frames
    });
});
