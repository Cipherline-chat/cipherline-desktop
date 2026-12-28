import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { SETTINGS_INDEX, searchSettings } from './settingsSearch';
import { serverSettingsTabVisibility, type ServerSettingsTab } from '../../utils/serverSettingsAccess';

// Every page of Server Settings is found by its own name and by an obvious word. A new page is a new ServerSettingsTab:
// this table stops type-checking and the first test fails until the page is listed here and in the search index.
const OBVIOUS: Record<ServerSettingsTab, string[]> = {
    overview: ['server name', 'icon'], storage: ['space'], boosts: ['boost server'], roles: ['permissions'], members: ['kick'], invites: ['invite link'],
    emojis: ['custom emoji'], stickers: ['custom stickers'], safety: ['raid'], rules: ['automod'], moderation: ['cases'],
    audit: ['history'], welcome: ['onboarding'], automations: ['schedule'], insights: ['activity'], discovery: ['discover'],
    miniapps: ['games', 'mini apps'], apps: ['robot', 'integrations'], webhooks: ['integrations', 'webhook url'],
};

const ALL = serverSettingsTabVisibility(0n, true);
const TABS = Object.keys(ALL) as ServerSettingsTab[];
const modal = readFileSync(join(__dirname, 'ServerSettingsModal.tsx'), 'utf8');
/** The names the rail shows, read from the modal itself so a renamed page is caught too. */
const railName = new Map([...modal.matchAll(/\{ id: '(\w+)',\s+get label\(\) \{ return i18n\.t\('((?:[^'\\]|\\.)*)'\)/g)].map(m => [m[1], m[2]]));
const pageFor = (q: string) => searchSettings(q, ALL).filter(r => r.isPage).map(r => r.tab);

describe('every Server Settings page is found', () => {
    it('the rail, the access table and the word table name the same pages', () => {
        expect([...railName.keys()].sort()).toEqual([...TABS].sort());
        expect(Object.keys(OBVIOUS).sort()).toEqual([...TABS].sort());
    });

    it.each(TABS)('%s: by its own name, first', tab => {
        expect(searchSettings(railName.get(tab)!, ALL)[0]).toMatchObject({ tab, isPage: true });
    });

    it.each(TABS)('%s: by an obvious word', tab => {
        for (const word of OBVIOUS[tab]) expect(pageFor(word), word).toContain(tab);
    });

    it('the rail group "Apps and bots" finds its three pages', () => {
        expect(pageFor('apps and bots')).toEqual(expect.arrayContaining(['miniapps', 'apps', 'webhooks']));
    });

    it('has one page entry per page', () => {
        expect(SETTINGS_INDEX.filter(x => x.isPage).map(x => x.tab).sort()).toEqual([...TABS].sort());
    });
});
