import { describe, it, expect } from 'vitest';
import { SETTINGS_INDEX, searchSettings } from './settingsSearch';
import { serverSettingsTabVisibility } from '../../utils/serverSettingsAccess';
import { Permissions } from '@cipherline/shared';

const ALL = serverSettingsTabVisibility(0n, true);

describe('settings search', () => {
    it('finds pages and synonyms (automod -> Rules & filters, immune -> Protected roles, mute -> Time out)', () => {
        expect(searchSettings('automod', ALL)[0].tab).toBe('rules');
        expect(searchSettings('immune', ALL)[0]).toMatchObject({ tab: 'moderation', label: 'Protected roles' });
        expect(searchSettings('mute', ALL).map(r => r.label)).toContain('Time out a member');
    });

    it('is case, accent and punctuation insensitive and ANDs the words', () => {
        expect(searchSettings('  LOCK   Down ', ALL)[0].label).toBe('Lock down the server');
        expect(searchSettings('join checks account', ALL)[0].label).toBe('Join checks');
        expect(searchSettings('zzzz qqqq', ALL)).toEqual([]);
        expect(searchSettings('', ALL)).toEqual([]);
        expect(searchSettings('   ', ALL)).toEqual([]);
    });

    it('banned members lands on Members with the banned chip (there is no Bans tab)', () => {
        const r = searchSettings('banned', ALL).find(x => x.label === 'Banned members');
        expect(r).toMatchObject({ tab: 'members', membersFilter: 'banned' });
        expect(SETTINGS_INDEX.some(x => (x.tab as string) === 'bans')).toBe(false);
    });

    it('only offers pages the viewer can see', () => {
        const mod = serverSettingsTabVisibility(Permissions.KICK_MEMBERS, false);
        expect(searchSettings('welcome', mod).filter(r => r.tab === 'welcome')).toEqual([]);
        expect(searchSettings('custom emoji', mod).filter(r => r.tab === 'emojis')).toEqual([]);
        // A moderator now opens Automations view-only (owner decision, gallery problem 14), so search offers it.
        expect(searchSettings('automations', mod).every(r => mod[r.tab])).toBe(true);
        expect(searchSettings('automations', mod).some(r => r.tab === 'automations')).toBe(true);
        expect(searchSettings('kick', mod).every(r => mod[r.tab])).toBe(true);
    });

    it('ranks a label match above a keyword-only match and honours the limit', () => {
        const r = searchSettings('rules', ALL, 3);
        expect(r.length).toBe(3);
        expect(r[0].label).toMatch(/rules/i);
    });

    it('every entry points at a real tab id with a non-empty label', () => {
        const tabs = Object.keys(ALL);
        for (const x of SETTINGS_INDEX) { expect(tabs).toContain(x.tab); expect(x.label.length).toBeGreaterThan(0); }
        expect(new Set(SETTINGS_INDEX.map(x => x.id)).size).toBe(SETTINGS_INDEX.length);
    });
});
