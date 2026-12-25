// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
// Before the store modules load: their import graph reaches utils/clPhysics.ts, which reads matchMedia at load.
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
import { AppPermissionBits, Permissions } from '@cipherline/shared';
import { bandText, filterStoreApps, heroApp, neverRows, toStoreApp, usedCategories, visibleApps, type StoreApp } from './storeApps';
import { canAddHere, orderChoices, type ServerAccess } from './storeAccess';
import { anyStoreTab, pickTab } from './useStoreTabs';

import { presetFor } from './storeAccess';
import type { CatalogApp } from '../../../miniapps/api';

function cat(over: Partial<CatalogApp> & { app_id: string }): CatalogApp {
    return {
        name: over.app_id, release_id: 'r', version: '1.0.0', bundle_hash: 'h', platforms: ['desktop'], capabilities: [], description: '',
        manifest: { name: over.app_id, capabilities: [] } as unknown as CatalogApp['manifest'],
        ...over,
    } as CatalogApp;
}

const watch = toStoreApp(cat({ app_id: 'cl.watchparty', name: 'Watch Party', description: 'Watch videos together', category: 'watch', featured: true, featured_rank: 1, trust: 'by_cipherline' }));
const board = toStoreApp(cat({ app_id: 'cl.boardnight', name: 'Table Flip', description: 'Chess and more', category: 'games', featured: true, featured_rank: 3 }));
const adult = toStoreApp(cat({ app_id: 'x.adult', name: 'Late Night', description: 'grown-ups', category: 'games', age_rating: '18+', trust: 'reviewed' }));
const all: StoreApp[] = [adult, board, watch];

describe('toStoreApp', () => {
    it('fills defaults for an API that predates the store fields', () => {
        const a = toStoreApp(cat({ app_id: 'cl.calendar', name: 'Calendar' }));
        expect(a).toMatchObject({ slug: 'cl.calendar', category: 'other', featured_rank: null, trust: 'by_cipherline', developer_name: 'Cipherline', kind: 'on_device', server_count_band: '0' });
    });
    it('reads a rating only when it is a real average over at least one review', () => {
        expect(toStoreApp(cat({ app_id: 'a', rating: { average: 4.5, count: 12 } })).rating).toEqual({ average: 4.5, count: 12 });
        expect(toStoreApp(cat({ app_id: 'a' })).rating).toBeNull();
        for (const bad of [{ average: 0, count: 3 }, { average: 5.5, count: 3 }, { average: 4, count: 0 }, { average: NaN, count: 2 }, { average: '4', count: 2 }, { average: 4, count: 1.5 }, null])
            expect(toStoreApp(cat({ app_id: 'a', rating: bad as never })).rating).toBeNull();
    });
    it('ignores an unknown category and a rank on a listing that is not featured', () => {
        const a = toStoreApp(cat({ app_id: 'a', category: 'casino', featured: false, featured_rank: 2 }));
        expect(a.category).toBe('other');
        expect(a.featured_rank).toBeNull();
    });
});

describe('visibleApps (18+)', () => {
    it('hides 18+ apps from under-18s and from accounts that never said', () => {
        expect(visibleApps(all, 'minor').map((a) => a.app_id)).not.toContain('x.adult');
        expect(visibleApps(all, 'unknown').map((a) => a.app_id)).not.toContain('x.adult');
        expect(visibleApps(all, null).map((a) => a.app_id)).not.toContain('x.adult');
    });
    it('shows them to adults', () => {
        expect(visibleApps(all, 'adult').map((a) => a.app_id)).toContain('x.adult');
    });
});

describe('filterStoreApps', () => {
    it('searches name and description, any case', () => {
        expect(filterStoreApps(all, 'CHESS', null).map((a) => a.app_id)).toEqual(['cl.boardnight']);
        // Table Flip is still found by its former name and by what it plays, whatever its description says.
        for (const q of ['board night', 'board games', 'table flip']) expect(filterStoreApps(all, q, null).map((a) => a.app_id), q).toEqual(['cl.boardnight']);
        expect(filterStoreApps(all, '  watch ', null).map((a) => a.app_id)).toEqual(['cl.watchparty']);
        expect(filterStoreApps(all, 'nothing like it', null)).toEqual([]);
    });
    it('filters a category, or Made by Cipherline', () => {
        expect(filterStoreApps(all, '', 'games').map((a) => a.app_id).sort()).toEqual(['cl.boardnight', 'x.adult']);
        expect(filterStoreApps(all, '', 'cipherline').map((a) => a.app_id)).not.toContain('x.adult');
    });
    it('puts featured first, by rank', () => {
        expect(filterStoreApps(all, '', 'featured').map((a) => a.app_id)).toEqual(['cl.watchparty', 'cl.boardnight', 'x.adult']);
    });
});

it('heroApp is the lowest featured rank, else none', () => {
    expect(heroApp(all)?.app_id).toBe('cl.watchparty');
    expect(heroApp([adult])).toBeNull();
});

it('usedCategories keeps the fixed order and drops empty ones', () => {
    expect(usedCategories(all)).toEqual(['games', 'watch']);
});

it('an on-device app can never reach the internet; a connected one says so elsewhere', () => {
    expect(neverRows(watch).join('|')).toMatch(/internet/);
    expect(neverRows({ ...watch, kind: 'connected' }).join('|')).not.toMatch(/internet/);
});

it('bandText never shows a raw count', () => {
    expect(bandText('0')).toBeNull();
    expect(bandText('11-100')).toBe('In 10+ servers');
    expect(bandText('12')).toBeNull();
});

describe('Add to a server', () => {
    const access = (perms: Record<string, bigint>): ServerAccess => ({
        userId: 'me',
        servers: [
            { server_id: 'a', name: 'A', owner_user_id: 'someone' },
            { server_id: 'b', name: 'B', owner_user_id: 'me' },
            { server_id: 'c', name: 'C', owner_user_id: 'someone' },
        ],
        permissions: perms,
        loadPermissions: () => {},
    });
    it('owner always; Manage Apps, Manage Server or Administrator; else no; unknown until loaded', () => {
        const a = access({ a: 0n });
        expect(canAddHere(a, a.servers[0])).toBe(false);
        expect(canAddHere(a, a.servers[1])).toBe(true);
        expect(canAddHere(a, a.servers[2])).toBeNull();
        const b = access({ a: AppPermissionBits.MANAGE_APPLICATIONS, c: Permissions.ADMINISTRATOR });
        expect(canAddHere(b, b.servers[0])).toBe(true);
        expect(canAddHere(b, b.servers[2])).toBe(true);
    });
    it('lists servers you can add to first', () => {
        const a = access({ a: 0n, c: Permissions.ADMINISTRATOR });
        expect(orderChoices(a).map((s) => s.server_id)).toEqual(['b', 'c', 'a']);
    });
});

describe('Discover tabs', () => {
    it('opens the asked tab only if it exists, else the first one that does', () => {
        expect(pickTab({ servers: true, apps: true, bots: true }, 'bots')).toBe('bots');
        expect(pickTab({ servers: true, apps: false, bots: true }, 'apps')).toBe('servers');
        expect(pickTab({ servers: false, apps: false, bots: true }, null)).toBe('bots');
        // Discover public, apps and bots still dark: the compass shows and opens on Servers, even when Apps/Bots is asked for
        expect(anyStoreTab({ servers: true, apps: false, bots: false })).toBe(true);
        expect(pickTab({ servers: true, apps: false, bots: false }, 'apps')).toBe('servers');
        expect(pickTab({ servers: true, apps: false, bots: false }, 'bots')).toBe('servers');
        expect(pickTab({ servers: false, apps: false, bots: false }, 'apps')).toBeNull();
    });
    it('the compass shows when any tab is open', () => {
        expect(anyStoreTab({ servers: false, apps: true, bots: false })).toBe(true);
        expect(anyStoreTab({ servers: false, apps: false, bots: false })).toBe(false);
    });
});

it('a bot preset matches what Server Settings sends to the install review', () => {
    const bot = { application_id: 'app1', install: { scopes: [], permissions: '2048', cl_scopes: ['dm.read'] } } as unknown as Parameters<typeof presetFor>[0];
    expect(presetFor(bot)).toEqual({ client_id: 'app1', scope: 'bot applications.commands', permissions: '2048', cl_scopes: 'dm.read' });
    const plain = { application_id: 'app2', install: { scopes: ['bot'], permissions: '0', cl_scopes: [] } } as unknown as Parameters<typeof presetFor>[0];
    expect(presetFor(plain)).toEqual({ client_id: 'app2', scope: 'bot', permissions: '0' });
});
