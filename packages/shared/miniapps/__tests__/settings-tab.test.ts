// §5.5 (the app's own tab) and §9.5 (Copy link, app links), 2026-12-15.
import { describe, expect, it } from 'vitest';
import {
    ACTIVATION_METHODS, AppContextSchema, BRIDGE_METHODS, MANAGE_METHODS, MiniappLimits, SETTINGS_TAB_METHODS, APP_LINK_METHODS,
    appLinkPayloadProblem, appLinkTitleProblem, base64urlDecode, base64urlEncode, buildAppLink, findAppLinks, hasSettingsTab,
    parseAppLink, requiredCapability, settingsSetProblem, validate, validateManifest, validateParams, validateResult,
} from '../index';

const manifest = (extra: Record<string, unknown> = {}) => ({
    manifest_version: 1, id: 'cl.example', name: 'Example', version: '1.0.0', description: 'An example app', icon: 'icon.png',
    age_rating: '0+', kind: 'on_device', bridge: 1, entry: 'index.html', platforms: ['desktop'], sessions: { shared: true },
    layouts: ['center'], capabilities: [], actions: [{ id: 'things.add', label: 'Add things', default: 'everyone' }], ...extra,
});
const uid = (c = 'a') => c.repeat(26);
const ctx = (extra: Record<string, unknown> = {}, me: Record<string, unknown> = {}) => ({
    app: { id: 'cl.example', version: '1.0.0', release_id: 'release-0001' }, install_id: 'install-0001',
    session: { id: 'install-0001', mode: 'shared', players: [], spectators: true, created_by: uid() },
    me: { id: uid(), actions: ['things.add'], ...me }, platform: 'desktop', layout: 'center', locale: 'en-US',
    theme: { mode: 'dark', tokens: {} }, limits: { event_bytes: 1, snapshot_bytes: 1, file_bytes: 0 }, features: [], ...extra,
});

describe('manifest settings_page', () => {
    it('is optional and boolean', () => {
        expect(validateManifest(manifest()).ok).toBe(true);
        expect(validateManifest(manifest({ settings_page: true })).ok).toBe(true);
        expect(validateManifest(manifest({ settings_page: false })).ok).toBe(true);
        const bad = validateManifest(manifest({ settings_page: 'yes' }));
        expect(bad.ok).toBe(false);
        expect(!bad.ok && bad.errors.join()).toMatch(/settings_page: expected boolean/);
    });
    it('the tab exists only with host settings or the app page', () => {
        expect(hasSettingsTab({})).toBe(false);
        expect(hasSettingsTab({ settings: [] })).toBe(false);
        expect(hasSettingsTab({ settings_page: false })).toBe(false);
        expect(hasSettingsTab({ settings_page: true })).toBe(true);
        expect(hasSettingsTab({ settings: [{ id: 'a', label: 'A', type: 'switch', default: true }] })).toBe(true);
    });
});

describe('settings.set values are checked against the declarations', () => {
    const m = { settings: [
        { id: 'on', label: 'On', type: 'switch' as const, default: true },
        { id: 'n', label: 'N', type: 'number' as const, default: 2, min: 1, max: 5 },
        { id: 'greet', label: 'Greeting', type: 'text' as const, default: '', max_length: 10 },
        { id: 'look', label: 'Look', type: 'choice' as const, default: 'a', choices: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
    ] };
    it('accepts declared ids with good values', () => {
        expect(settingsSetProblem(m, { on: false, n: 5, greet: 'hello', look: 'b' })).toBeNull();
        expect(settingsSetProblem(m, {})).toBeNull();
    });
    it.each([
        [{ other: 1 }, /no such setting/], [{ on: 'yes' }, /true or false/], [{ n: 6 }, /above/], [{ n: 0 }, /below/],
        [{ n: Number.NaN }, /number/], [{ greet: 'x'.repeat(11) }, /too long/], [{ look: 'c' }, /choices/],
    ])('refuses %j', (v, re) => { expect(settingsSetProblem(m, v as Record<string, unknown>)).toMatch(re); });
});

describe('context: surface and can_manage are optional', () => {
    it('an old-style context still passes, and the new fields pass', () => {
        expect(validate(AppContextSchema, ctx())).toEqual([]);
        expect(validate(AppContextSchema, ctx({ surface: 'settings' }, { can_manage: true }))).toEqual([]);
    });
    it('only "settings" is a surface and can_manage is a boolean', () => {
        expect(validate(AppContextSchema, ctx({ surface: 'app' })).length).toBeGreaterThan(0);
        expect(validate(AppContextSchema, ctx({}, { can_manage: 'yes' })).length).toBeGreaterThan(0);
    });
});

describe('the new methods', () => {
    it('are known, announced lists match, and the Manage ones are exactly the settings-tab ones', () => {
        for (const m of [...SETTINGS_TAB_METHODS, ...APP_LINK_METHODS]) expect(BRIDGE_METHODS[m]).toBeTruthy();
        expect([...MANAGE_METHODS].sort()).toEqual([...SETTINGS_TAB_METHODS].sort());
    });
    it('the opens and copyLink need a click; settings.set and access.get do not', () => {
        for (const m of ['chat.copyLink', 'ui.openPermissions', 'ui.openSettings']) expect(ACTIVATION_METHODS[m]).toBe(MiniappLimits.CARD_ACTIVATION_WINDOW_MS);
        expect(ACTIVATION_METHODS['settings.set']).toBeUndefined();
        expect(ACTIVATION_METHODS['access.get']).toBeUndefined();
    });
    it('copyLink needs chat.post_card', () => {
        expect(requiredCapability('chat.copyLink')).toBe('chat.post_card');
        expect(requiredCapability('settings.set')).toBeUndefined();
    });
    it('settings.set takes setting ids and simple values only', () => {
        expect(validateParams('settings.set', { values: { greeting: 'hi', on: true, n: 3 } })).toEqual([]);
        expect(validateParams('settings.set', { values: { 'Bad-Id': 1 } }).length).toBeGreaterThan(0);
        expect(validateParams('settings.set', { values: { a: { nested: 1 } } }).length).toBeGreaterThan(0);
        expect(validateParams('settings.set', { values: { a: 'x'.repeat(201) } }).length).toBeGreaterThan(0);
        const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, 1]));
        expect(validateParams('settings.set', { values: many }).length).toBeGreaterThan(0);
    });
    it('access.get answers per-app member ids, role colours as hex, @use/@manage rows', () => {
        const ok = {
            actions: [{ id: 'things.add', label: 'Add things' }],
            who: [
                { action: '@use', everyone: true, roles: [], members: [] },
                { action: 'things.add', everyone: false, roles: [{ id: 'role-0001', name: 'Mods', color: 0xff8800 }, { id: 'role-0002', name: 'Plain', color: null }], members: [{ id: uid('b'), name: 'Ana' }] },
            ],
        };
        expect(validateResult('access.get', ok)).toEqual([]);
        expect(validateResult('access.get', { ...ok, who: [{ ...ok.who[1], members: [{ id: 'not-an-app-id', name: 'x' }] }] }).length).toBeGreaterThan(0);
        expect(validateResult('access.get', { ...ok, who: [{ ...ok.who[0], action: '@owner' }] }).length).toBeGreaterThan(0);
        expect(validateResult('access.get', { ...ok, who: [{ ...ok.who[1], roles: [{ id: 'role-0001', name: 'x', color: '#ff0000' }] }] }).length).toBeGreaterThan(0);
        // A colour is a number: a '#…' string would be cut by every host's key-fragment stripper (M1).
        expect(validateResult('access.get', { ...ok, who: [{ ...ok.who[1], roles: [{ id: 'role-0001', name: 'x', color: 0x1000000 }] }] }).length).toBeGreaterThan(0);
    });
    it('ui.openPermissions takes an optional action; copyLink a title and a JSON payload', () => {
        expect(validateParams('ui.openPermissions', {})).toEqual([]);
        expect(validateParams('ui.openPermissions', { action: 'forms.read' })).toEqual([]);
        expect(validateParams('ui.openPermissions', { action: '@manage' })).toEqual([]);
        expect(validateParams('ui.openPermissions', { action: 'NOPE' }).length).toBeGreaterThan(0);
        expect(validateParams('ui.openSettings', {})).toEqual([]);
        expect(validateParams('chat.copyLink', { title: 'Sign-up', payload: { form: 'f1' } })).toEqual([]);
        expect(validateParams('chat.copyLink', { title: '', payload: {} }).length).toBeGreaterThan(0);
        expect(validateParams('chat.copyLink', { title: 'x'.repeat(81), payload: {} }).length).toBeGreaterThan(0);
        expect(validateParams('chat.copyLink', { title: 'x', payload: { big: 'y'.repeat(1100) } }).length).toBeGreaterThan(0);
        expect(validateResult('chat.copyLink', { copied: true })).toEqual([]);
    });
    it('chat.postCard keeps its empty result (old apps check it strictly)', () => {
        expect(validateResult('chat.postCard', {})).toEqual([]);
        expect(validateResult('chat.postCard', { posted: true }).length).toBeGreaterThan(0);
    });
});

describe('app links', () => {
    const id = '3f1c2b9e-1111-4222-8333-444455556666';
    it('round-trips, keeps content after #, and is canonical base64url', () => {
        const link = buildAppLink(id, 'Sign-up — été 🎉', { form: 'f12', mine: true });
        expect(link.startsWith(`https://cipherline.chat/app/${id}#o=`)).toBe(true);
        expect(link.split('#')[0]).toBe(`https://cipherline.chat/app/${id}`);
        expect(link.split('#')[1]).toMatch(/^o=[A-Za-z0-9_-]+&t=[A-Za-z0-9_-]+$/);
        const back = parseAppLink(link);
        expect(back).toEqual({ installId: id, title: 'Sign-up — été 🎉', payload: '{"form":"f12","mine":true}' });
    });
    it('base64url is strict', () => {
        for (let n = 0; n < 8; n++) {
            const b = new Uint8Array(n).map((_, i) => (i * 97 + 13) & 255);
            const e = base64urlEncode(b);
            expect(e).toMatch(/^[A-Za-z0-9_-]*$/);
            expect(Array.from(base64urlDecode(e)!)).toEqual(Array.from(b));
        }
        expect(base64urlDecode('A')).toBeNull();          // impossible length
        expect(base64urlDecode('AB')).toBeNull();         // non-zero spare bits ("AA" is canonical)
        expect(base64urlDecode('AA')).not.toBeNull();
        expect(base64urlDecode('A+')).toBeNull();         // standard alphabet
        expect(base64urlDecode('AA==')).toBeNull();       // padding
    });
    it('refuses wrong payloads and titles when building', () => {
        expect(() => buildAppLink(id, 'ok', [1, 2])).toThrow(/object/);
        expect(() => buildAppLink(id, 'ok', null)).toThrow(/object/);
        expect(() => buildAppLink(id, 'ok', { x: 'y'.repeat(1100) })).toThrow(/too long/);
        expect(() => buildAppLink(id, '', {})).toThrow(/1-80/);
        expect(() => buildAppLink(id, 'x'.repeat(81), {})).toThrow(/1-80/);
        expect(() => buildAppLink(id, 'two\nlines', {})).toThrow(/plain text/);
        expect(() => buildAppLink('../etc', 'ok', {})).toThrow(/id/);
        expect(appLinkTitleProblem('   ')).toMatch(/1-80/);
        expect(appLinkPayloadProblem('{"a":1}', true)).toBeNull();
        expect(appLinkPayloadProblem('[1]', true)).toMatch(/object/);
    });
    it('anything not exactly an app link is not one', () => {
        const good = buildAppLink(id, 'T', { a: 1 });
        const [base, frag] = good.split('#');
        const [o, t] = frag.split('&');
        const bad = [
            base,                                            // no fragment
            `${base}#${o}`,                                  // no title
            `${base}#${o}&${t}&x=1`,                         // extra part
            `${base}#${o}&${o}`,                             // duplicate
            `http://cipherline.chat/app/${id}#${frag}`,     // not https
            `https://cipherline.chat.evil.com/app/${id}#${frag}`,
            `https://evil.com/?https://cipherline.chat/app/${id}#${frag}`,
            `https://cipherline.chat/app/${id}/x#${frag}`,   // path
            `https://cipherline.chat/app/${id}?q=1#${frag}`, // query
            `${base}#o=${base64urlEncode(new TextEncoder().encode('[1]'))}&${t}`,       // array payload
            `${base}#o=${base64urlEncode(new TextEncoder().encode('{"a":'))}&${t}`,     // not JSON
            `${base}#${o}&t=${base64urlEncode(new TextEncoder().encode('a\u0007b'))}`,  // control character
            `${base}#${o}&t=${base64urlEncode(new Uint8Array([0xff, 0xfe]))}`,          // not UTF-8
            `${base}#${o}&t=`,                               // empty title
            `${good}${'A'.repeat(5000)}`,                    // too long
        ];
        for (const u of bad) expect(parseAppLink(u)).toBeNull();
        expect(parseAppLink(`${base}#${t}&${o}`)).not.toBeNull(); // either order
    });
    it('finds links in text, stops at whitespace and trailing punctuation, and caps the count', () => {
        const a = buildAppLink(id, 'A', { a: 1 });
        const b = buildAppLink(id, 'B', { b: 2 });
        expect(findAppLinks(`see ${a}. and (${b})`).map((l) => l.title)).toEqual(['A', 'B']);
        expect(findAppLinks('https://cipherline.chat/app/nope')).toEqual([]);
        expect(findAppLinks(Array(9).fill(a).join(' '), 3)).toHaveLength(3);
    });
});
