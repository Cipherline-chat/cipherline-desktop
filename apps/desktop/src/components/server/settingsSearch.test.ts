import { describe, it, expect } from 'vitest';
import { SETTINGS_INDEX, searchSettings } from './settingsSearch';
import { serverSettingsTabVisibility } from '../../utils/serverSettingsAccess';
import { Permissions } from '@cipherline/shared';

const ALL = serverSettingsTabVisibility(0n, true);

describe('settings search', () => {
    it('finds pages and synonyms (automod -> Rules & filters, immune -> Protected roles, mute -> Time out)', () => {
        expect(searchSettings('automod', ALL)[0].tab).toBe('rules');
        expect(searchSettings('immune', ALL)[0]).toMatchObject({ tab: 'safety', label: 'Protected roles' });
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

    it('finds what owners actually type for the moderation update (audit 2026-12-07: 20 of 41 terms found nothing)', () => {
        const opts = { canOpenInbox: true };
        const first = (q: string) => searchSettings(q, ALL, 8, opts)[0];
        expect(first('welcome message')).toMatchObject({ tab: 'welcome', label: 'Welcome message' });
        expect(first('join questions')).toMatchObject({ tab: 'welcome', label: 'Onboarding questions' });
        expect(first('questions')).toMatchObject({ label: 'Onboarding questions' });
        expect(first('onboarding')!.tab).toBe('welcome');
        expect(first('server guide')).toMatchObject({ label: 'Server guide', opens: 'server_guide' });
        expect(first('guide')).toMatchObject({ label: 'Server guide' });
        for (const q of ['approve', 'waiting room', 'verification', 'captcha']) {
            expect(searchSettings(q, ALL, 8, opts).map(r => r.label), q).toContain('Join checks');
        }
        expect(searchSettings('waiting room', ALL, 8, opts).map(r => r.label)).toContain('Waiting to join');
        expect(first('mod inbox')).toMatchObject({ label: 'Moderation inbox', opens: 'mod_inbox' });
        expect(first('inbox')).toMatchObject({ opens: 'mod_inbox' });
        expect(first('live moderation')).toMatchObject({ opens: 'mod_inbox' });
        expect(first('appeal')).toMatchObject({ tab: 'safety', label: 'Appeals' });
        expect(first('auto role')).toMatchObject({ tab: 'welcome', label: 'Starting roles' });
        expect(first('autorole')).toMatchObject({ label: 'Starting roles' });
        expect(searchSettings('auto reply', ALL, 8, opts).every(r => r.tab === 'automations')).toBe(true);
        expect(searchSettings('scheduled message', ALL, 8, opts)[0].tab).toBe('automations');
        expect(first('nsfw')).toMatchObject({ tab: 'rules', rulesPage: 'filters' });
    });

    it('"filters" opens the Filters sub-page, and the word lists open Lists', () => {
        expect(searchSettings('filters', ALL).find(r => r.label === 'Filters')).toMatchObject({ tab: 'rules', rulesPage: 'filters' });
        expect(searchSettings('blocked words', ALL).find(r => r.label === 'Word and link lists')).toMatchObject({ rulesPage: 'lists' });
    });

    it('matches from the start of a word, not anywhere inside one ("age" no longer finds Storage)', () => {
        expect(searchSettings('age', ALL).map(r => r.tab)).not.toContain('storage');
        expect(searchSettings('age', ALL)[0].label).toBe('Join checks');
        expect(searchSettings('welc', ALL).length).toBeGreaterThan(0);
    });

    it('a Safety result lands on its own sub-page or section, not the top of the long Safety page', () => {
        expect(searchSettings('appeals', ALL)[0]).toMatchObject({ tab: 'safety', safetyTarget: 'logs' });
        expect(searchSettings('honeypot', ALL)[0]).toMatchObject({ safetyTarget: 'spam' });
        expect(searchSettings('anti nuke', ALL).find(r => r.label === 'Rogue-moderator protection')).toMatchObject({ safetyTarget: 'rogue' });
        expect(searchSettings('ban sync', ALL)[0]).toMatchObject({ label: 'Ban sync', safetyTarget: 'bansync' });
        const loose = SETTINGS_INDEX.filter(e => e.tab === 'safety' && !e.isPage && !e.opens && !e.safetyTarget).map(e => e.label);
        expect(loose).toEqual(['Lock down the server']); // its button is at the top of the page
    });

    it('offers the Moderation inbox only to someone who can open it', () => {
        expect(searchSettings('mod inbox', ALL).some(r => r.opens === 'mod_inbox')).toBe(false);
        expect(searchSettings('mod inbox', ALL, 8, { canOpenInbox: true }).some(r => r.opens === 'mod_inbox')).toBe(true);
    });
});

describe('looking for', () => {
    it('links settings that live on another page, only to pages the viewer can see', async () => {
        const { lookingFor } = await import('./settingsSearch');
        const inv = lookingFor('invites', ALL).map(r => r.label);
        expect(inv).toEqual(expect.arrayContaining(['Join checks', 'Lock down the server', 'Where new members land', 'Waiting to join']));
        const auto = lookingFor('automations', ALL);
        expect(auto[0]).toMatchObject({ tab: 'safety', label: 'Warnings & timeouts', safetyTarget: 'mods' });
        expect(lookingFor('invites', { invites: true, welcome: true }).map(r => r.tab)).toEqual(['welcome']);
        for (const tab of Object.keys(ALL) as Array<keyof typeof ALL>) for (const r of lookingFor(tab, ALL)) expect(r.tab).not.toBe(tab);
    });
});
