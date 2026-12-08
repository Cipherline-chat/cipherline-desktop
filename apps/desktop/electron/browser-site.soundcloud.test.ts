// SoundCloud in a browser: while a track plays, soundcloud.com's tab title is
// "<track> by <uploader>" or "<track> in <playlist>" - no site name in it.
import { describe, it, expect } from 'vitest';
import { siteFromWindowTitles } from './browser-site';
import { pickWindowsSession } from './media-session';

const TRACK = 'Flickermood';
const meta = { artist: 'Forss', album: '' };
const site = (win: string, session = meta, title = TRACK) => siteFromWindowTitles(title, [win], session);

describe('SoundCloud\'s now-playing tab title', () => {
    it('"<track> by <uploader>" in Chrome, Edge, Firefox, and an installed web app', () => {
        expect(site('Flickermood by Forss - Google Chrome')).toBe('soundcloud');
        expect(site('Flickermood by Forss - Personal - Microsoft​ Edge')).toBe('soundcloud');
        expect(site('Flickermood by Forss — Mozilla Firefox')).toBe('soundcloud');
        expect(site('▶ Flickermood by Forss - Google Chrome')).toBe('soundcloud');
        expect(site('SoundCloud - Flickermood by Forss')).toBe('soundcloud');
    });

    it('inside a playlist: "<track> in <playlist>", matched against the album the page reports', () => {
        expect(site('Flickermood in Soulhack - Google Chrome', { artist: 'Forss', album: 'Soulhack' })).toBe('soundcloud');
    });

    it('the site\'s other languages', () => {
        for (const j of [' von ', ' de ', ' par ', ' di ', ' van ', ' av ', ', ']) expect(site(`Flickermood${j}Forss - Google Chrome`)).toBe('soundcloud');
        expect(site('Flickermood dans Soulhack - Google Chrome', { artist: 'Forss', album: 'Soulhack' })).toBe('soundcloud');
    });

    it('a track title with a dash in it', () => {
        expect(site('Massive Attack - Teardrop by DJ Someone - Google Chrome', { artist: 'DJ Someone', album: '' }, 'Massive Attack - Teardrop')).toBe('soundcloud');
    });

    it('only the whole title, built from the session\'s own fields', () => {
        expect(site('Review: Flickermood by Forss - Google Chrome')).toBeNull();
        expect(site('Flickermood by Forss and friends - Google Chrome')).toBeNull();
        expect(site('Flickermood by Somebody Else - Google Chrome')).toBeNull();
        expect(site('Flickermood in Soulhack - Google Chrome')).toBeNull();
        expect(site('Flickermood by Forss - Google Chrome (Incognito)')).toBeNull();
        expect(siteFromWindowTitles(TRACK, ['Flickermood by Forss - Google Chrome'])).toBeNull();
    });
});

const png = Buffer.alloc(32);
png.set([0x89, 0x50, 0x4e, 0x47]);
png.writeUInt32BE(500, 16);
png.writeUInt32BE(500, 20);
const line = (o: object) => JSON.stringify({ ok: true, cur: 'chrome.exe', sessions: [{ app: 'chrome.exe', status: 4, title: TRACK, artist: 'Forss', ptype: 1, ...o }] });
const opts = { includeBrowser: true, now: 0 };

describe('a SoundCloud tab, from the Windows helper to what is shown', () => {
    it('is SoundCloud, with its cover', () => {
        const r = pickWindowsSession(line({ wins: ['Flickermood by Forss - Google Chrome'], art: png.toString('base64') }), opts);
        expect(r.playing).toMatchObject({ kind: 'listening', source: 'soundcloud', title: TRACK, artist: 'Forss' });
        expect([...r.arts.values()][0]).toMatch(/^data:image\/png;base64,/);
    });

    it('stays SoundCloud when you switch to another tab mid-track', () => {
        const first = pickWindowsSession(line({ wins: ['Flickermood by Forss - Google Chrome'] }), opts);
        const siteFor = (k: string) => first.sites.get(k) ?? null;
        const away = line({ wins: ['Inbox - Gmail - Google Chrome'] });
        expect(pickWindowsSession(away, { ...opts, siteFor }).playing?.source).toBe('soundcloud');
        // The next track, never seen in a window, is not guessed.
        const next = pickWindowsSession(line({ title: 'Journeyman', album: 'Soulhack', wins: ['Inbox - Gmail - Google Chrome'] }), { ...opts, siteFor });
        expect(next.playing?.source).toBe('browser');
    });

    it('is not even looked at with "Include my browser" off', () => {
        const r = pickWindowsSession(line({ wins: ['Flickermood by Forss - Google Chrome'] }), { includeBrowser: false, now: 0 });
        expect(r.playing).toBeNull();
        expect(r.sites.size).toBe(0);
    });
});
