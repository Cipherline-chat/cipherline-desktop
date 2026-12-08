import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Spell check on/off is saved in the profile's Preferences file, and in-memory
// sessions write to that same file. One `setSpellCheckerEnabled(false)` anywhere
// switches spell check off for the whole app from the next launch.
const sources = (readdirSync(__dirname, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => readFileSync(join(__dirname, f), 'utf8'))
    // Comments may name the call; only code counts.
    .map((s) => s.replace(/^\s*\/\/.*$/gm, ''));

describe('spell check stays on', () => {
    it('is never switched off from the main process', () => {
        expect(sources.filter((s) => /setSpellCheckerEnabled\(\s*(?!true\s*\))/.test(s))).toEqual([]);
    });

    it('is switched back on at launch for profiles already saved as off', () => {
        expect(sources.some((s) => s.includes('mainWindow.webContents.session.setSpellCheckerEnabled(true)'))).toBe(true);
    });
});
