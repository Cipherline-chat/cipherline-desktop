import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('../secureLocalStore', () => ({
    default: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
    },
}));

import {
    DEFAULT_EXPLICIT_BLUR_SETTINGS, EXPLICIT_BLUR_STORAGE_KEY, loadExplicitBlurSettings,
    failurePolicy, isForcedBlur, parseExplicitBlurSettings, shouldCheckImage, shouldCheckUpload, updateExplicitBlurSettings,
    type BlurMode, type BlurScope, type BlurSurface, type ExplicitBlurSettings,
} from './settings';

beforeEach(() => { store.clear(); });

describe('settings persistence', () => {
    it('defaults (D3a): Everywhere, Strict, Blur', () => {
        expect(DEFAULT_EXPLICIT_BLUR_SETTINGS).toEqual({ mode: 'everywhere', blurProfileImages: true, level: 'strict', action: 'blur' });
        expect(loadExplicitBlurSettings()).toEqual(DEFAULT_EXPLICIT_BLUR_SETTINGS);
    });

    it('round-trips through secureLocalStore under the registered key', () => {
        updateExplicitBlurSettings({ mode: 'everywhere', level: 'strict' });
        expect(JSON.parse(store.get(EXPLICIT_BLUR_STORAGE_KEY)!)).toEqual({ mode: 'everywhere', blurProfileImages: true, level: 'strict', action: 'blur' });
        expect(loadExplicitBlurSettings().mode).toBe('everywhere');
        updateExplicitBlurSettings({ mode: 'off' });
        expect(loadExplicitBlurSettings()).toEqual({ mode: 'off', blurProfileImages: true, level: 'strict', action: 'blur' });
    });

    it('a malformed or hostile record can only fall back to defaults, field by field', () => {
        expect(parseExplicitBlurSettings('not json')).toEqual(DEFAULT_EXPLICIT_BLUR_SETTINGS);
        expect(parseExplicitBlurSettings('[]')).toEqual(DEFAULT_EXPLICIT_BLUR_SETTINGS);
        expect(parseExplicitBlurSettings(null)).toEqual(DEFAULT_EXPLICIT_BLUR_SETTINGS);
        expect(parseExplicitBlurSettings({ mode: 'sometimes', blurProfileImages: 'yes', level: 'max' })).toEqual(DEFAULT_EXPLICIT_BLUR_SETTINGS);
        expect(parseExplicitBlurSettings({ mode: 'off' })).toEqual({ ...DEFAULT_EXPLICIT_BLUR_SETTINGS, mode: 'off' });
    });

    it('stores only the four preference fields: no score, hash or verdict has a slot', () => {
        updateExplicitBlurSettings({ mode: 'servers', ...({ score: 0.9, verdict: 'explicit' } as object) });
        expect(Object.keys(JSON.parse(store.get(EXPLICIT_BLUR_STORAGE_KEY)!)).sort()).toEqual(['action', 'blurProfileImages', 'level', 'mode']);
    });
});

describe('shouldCheckImage: mode x scope x surface', () => {
    const settings = (mode: BlurMode, blurProfileImages = true): ExplicitBlurSettings => ({ mode, blurProfileImages, level: 'standard', action: 'blur' });
    const run = (mode: BlurMode, scope: BlurScope, surface: BlurSurface, extra: Partial<Parameters<typeof shouldCheckImage>[0]> = {}, profile = true) =>
        shouldCheckImage({ settings: settings(mode, profile), scope, surface, ...extra });

    it('Off checks nothing', () => {
        for (const scope of ['server', 'dm'] as const) for (const surface of ['media', 'profile', 'server-image'] as const) {
            expect(run('off', scope, surface)).toBe(false);
        }
    });

    it('In servers only: server media yes, DM media no', () => {
        expect(run('servers', 'server', 'media')).toBe(true);
        expect(run('servers', 'dm', 'media')).toBe(false);
    });

    it('In servers only: avatars follow the scope, server images always count as server', () => {
        expect(run('servers', 'server', 'profile')).toBe(true);
        expect(run('servers', 'dm', 'profile')).toBe(false);
        expect(run('servers', 'dm', 'server-image')).toBe(true);
        expect(run('servers', 'server', 'server-image')).toBe(true);
    });

    it('Everywhere checks everything', () => {
        for (const scope of ['server', 'dm'] as const) for (const surface of ['media', 'profile', 'server-image'] as const) {
            expect(run('everywhere', scope, surface)).toBe(true);
        }
    });

    it('"Also blur profile pictures and banners" off exempts avatars and server images but never chat media', () => {
        expect(run('everywhere', 'server', 'profile', {}, false)).toBe(false);
        expect(run('everywhere', 'server', 'server-image', {}, false)).toBe(false);
        expect(run('everywhere', 'server', 'media', {}, false)).toBe(true);
    });

    it('your own picture is never blurred to you, in any mode', () => {
        expect(run('everywhere', 'server', 'profile', { isOwn: true })).toBe(false);
        expect(run('servers', 'server', 'profile', { isOwn: true })).toBe(false);
    });

    it('server rules integration point: forces checking of server media even when Off, never DMs', () => {
        expect(run('off', 'server', 'media', { serverForcesBlur: true })).toBe(true);
        expect(run('off', 'dm', 'media', { serverForcesBlur: true })).toBe(false);
        expect(run('off', 'server', 'profile', { serverForcesBlur: true })).toBe(false);
    });
});

describe('D3 policy helpers', () => {
    const on: ExplicitBlurSettings = { mode: 'servers', blurProfileImages: true, level: 'standard', action: 'blur' };

    it('forced blur is chat media inside a server only, never the viewer\'s own', () => {
        expect(isForcedBlur({ serverForcesBlur: true, surface: 'media', scope: 'server' })).toBe(true);
        expect(isForcedBlur({ serverForcesBlur: true, surface: 'media', scope: 'dm' })).toBe(false);
        expect(isForcedBlur({ serverForcesBlur: true, surface: 'profile', scope: 'server' })).toBe(false);
        expect(isForcedBlur({ serverForcesBlur: true, surface: 'media', scope: 'server', isOwn: true })).toBe(false);
        expect(isForcedBlur({ serverForcesBlur: false, surface: 'media', scope: 'server' })).toBe(false);
        expect(isForcedBlur({ surface: 'media', scope: 'server' })).toBe(false);
    });

    it('failure policy: personal blur fails OPEN, server-forced blur fails CLOSED', () => {
        expect(failurePolicy(false)).toBe('fail-open');
        expect(failurePolicy(true)).toBe('fail-closed');
    });

    it('the upload pre-check runs only when blur applies at the destination', () => {
        expect(shouldCheckUpload({ settings: on })).toBe(true);                                             // default In servers only
        expect(shouldCheckUpload({ settings: { ...on, mode: 'everywhere' } })).toBe(true);
        expect(shouldCheckUpload({ settings: { ...on, mode: 'off' } })).toBe(false);                        // nobody's benefit
        expect(shouldCheckUpload({ settings: { ...on, blurProfileImages: false } })).toBe(false);           // the sender does not blur profile images
        expect(shouldCheckUpload({ settings: { ...on, mode: 'off' }, serverForcesBlur: true })).toBe(true); // the server asked
        expect(shouldCheckUpload({ settings: DEFAULT_EXPLICIT_BLUR_SETTINGS })).toBe(true);
    });

    it('a forcing server checks its media even when the viewer has blur Off (via shouldCheckImage)', () => {
        const off: ExplicitBlurSettings = { ...on, mode: 'off' };
        expect(shouldCheckImage({ settings: off, scope: 'server', surface: 'media', serverForcesBlur: true })).toBe(true);
        expect(shouldCheckImage({ settings: off, scope: 'dm', surface: 'media', serverForcesBlur: true })).toBe(false);
    });
});

describe('the action (Blur / Block)', () => {
    it('defaults to Blur, accepts Block, and any unknown value falls back to Blur', () => {
        expect(parseExplicitBlurSettings({}).action).toBe('blur');
        expect(parseExplicitBlurSettings({ action: 'block' }).action).toBe('block');
        expect(parseExplicitBlurSettings({ action: 'delete' }).action).toBe('blur');
        expect(parseExplicitBlurSettings({ action: true }).action).toBe('blur');
    });
    it('an old stored record with no action reads as Blur (nothing changes for existing users)', () => {
        expect(parseExplicitBlurSettings(JSON.stringify({ mode: 'everywhere', blurProfileImages: false, level: 'strict' }))).toEqual({ mode: 'everywhere', blurProfileImages: false, level: 'strict', action: 'blur' });
    });
    it('persists under the SAME registered key (so backupRegistry already classifies it: no new key)', () => {
        updateExplicitBlurSettings({ action: 'block' });
        expect(JSON.parse(store.get(EXPLICIT_BLUR_STORAGE_KEY)!).action).toBe('block');
        expect(loadExplicitBlurSettings().action).toBe('block');
    });
});
