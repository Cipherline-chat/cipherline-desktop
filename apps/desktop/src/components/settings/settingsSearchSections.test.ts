import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { searchSettingsIndex } from './settingsSearchIndex';
import { ZONES } from './DepthGauge';
import type { PaneId } from './SettingsScreen';

// Every section of the personal Settings is found by its own name and by an obvious word. A new PaneId stops this table
// type-checking; a new titled section fails the last test until the search index knows it.
const OBVIOUS: Record<PaneId, string[]> = {
    profile: ['avatar', 'username'], activityStyle: ['music', 'emoji'], appearance: ['theme', 'language'], accessibility: ['font', 'zoom'],
    devices: ['password', '2fa'], voice: ['microphone', 'camera'], notifications: ['sounds', 'popups'], keybinds: ['hotkeys', 'shortcut'],
    activity: ['game', 'playing'], privacy: ['pin', 'friend requests'], storage: ['backup'], billing: ['subscription', 'pro'],
    advanced: ['bug', 'proxy'], danger: ['delete account', 'log out'],
};

const items = ZONES.flatMap(z => z.items);
/** What the search box shows: the section whose name matches, or that holds a matching setting. */
const found = (q: string): PaneId[] => {
    const needle = q.toLowerCase();
    const deep = searchSettingsIndex(needle);
    return items.filter(i => i.label.toLowerCase().includes(needle) || !!deep[i.id]).map(i => i.id);
};

const files = [__dirname, join(__dirname, 'panes')]
    .flatMap(d => readdirSync(d).filter(f => f.endsWith('.tsx') && !f.includes('.test.')).map(f => readFileSync(join(d, f), 'utf8')));
const literal = `(?:\\{(?:i18n\\.)?t\\('((?:[^'\\\\]|\\\\.)*)'\\)\\}|"([^"]*)")`;
const headings = files.flatMap(src => [
    ...[...src.matchAll(new RegExp(`<SettingsDisclosure\\b[^>]*?\\btitle=${literal}`, 'g'))].map(m => m[1] ?? m[2]),
    ...[...src.matchAll(/<h[2-4]\b[^>]*>\s*\{(?:i18n\.)?t\('((?:[^'\\]|\\.)*)'\)\}/g)].map(m => m[1]),
]);

describe('every personal Settings section is found', () => {
    it('the word table covers every section', () => {
        expect(Object.keys(OBVIOUS).sort()).toEqual(items.map(i => i.id).sort());
    });

    it.each(items.map(i => [i.id, i.label] as const))('%s: by its own name', (id, label) => {
        expect(found(label)).toContain(id);
    });

    it.each(Object.entries(OBVIOUS) as Array<[PaneId, string[]]>)('%s: by an obvious word', (id, words) => {
        for (const w of words) expect(found(w), w).toContain(id);
    });

    it('every titled block inside a section is found by its title', () => {
        expect(headings.length).toBeGreaterThan(8);
        expect([...new Set(headings)].filter(h => found(h).length === 0).join(' | ')).toBe('');
    });
});
