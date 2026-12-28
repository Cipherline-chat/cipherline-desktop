import { describe, expect, it } from 'vitest';
import { decideFrameNavigation, decideFrameRequest, isAppFramePermissionRequest, clappHostOf } from './guards';
import { FrameMonitor, MEMORY_LIMIT_BYTES } from './monitor';
import { decidePermissionCheck, decidePermissionRequest } from '../permission-policy';

const H = 'a'.repeat(32);
const frame = `clapp://${H}/index.html`;

describe('M4: requests from an app frame', () => {
    it.each([
        'https://evil.example/x', 'http://127.0.0.1:3005/v1/auth', 'wss://api.cipherline.chat/ws', 'ftp://x/y', 'file:///etc/passwd',
        `clapp://${'b'.repeat(32)}/index.html`, 'chrome-extension://abc/x', 'devtools://devtools/x', 'about:blank', 'not a url',
    ])('blocks %s', (url) => { expect(decideFrameRequest({ url, frameUrl: frame })).toBe('block'); });
    it.each([`clapp://${H}/app.js`, 'data:image/png;base64,AA==', 'blob:null/1234'])('allows %s', (url) => { expect(decideFrameRequest({ url, frameUrl: frame })).toBe('allow'); });
    it('ignores requests from frames that are not app frames (the app itself, other embeds)', () => {
        for (const f of ['http://127.0.0.1:42917/', 'https://www.youtube-nocookie.com/embed/x', undefined, null, '']) expect(decideFrameRequest({ url: 'https://api.cipherline.chat/x', frameUrl: f })).toBe('not_app_frame');
    });
});

describe('permissions (M2)', () => {
    it('denies app frames and opaque origins, ignores others', () => {
        expect(isAppFramePermissionRequest({ requestingUrl: frame })).toBe(true);
        expect(isAppFramePermissionRequest({ securityOrigin: 'null' })).toBe(true);
        expect(isAppFramePermissionRequest({ requestingUrl: 'http://127.0.0.1:42917/' })).toBe(false);
    });
    it('the existing global policy also denies every permission for a clapp: or opaque frame, media included', () => {
        const origins = ['http://127.0.0.1:42917'];
        for (const permission of ['media', 'fullscreen', 'geolocation', 'clipboard-read', 'notifications', 'speaker-selection']) {
            expect(decidePermissionRequest({ permission, requestingUrl: frame, isMainFrame: false, securityOrigin: `clapp://${H}`, topLevelUrl: 'http://127.0.0.1:42917/' }, origins), permission).toBe(false);
            expect(decidePermissionRequest({ permission, requestingUrl: 'null', isMainFrame: false, securityOrigin: 'null', topLevelUrl: 'http://127.0.0.1:42917/' }, origins), permission).toBe(false);
        }
        expect(decidePermissionCheck({ permission: 'media', requestingOrigin: `clapp://${H}`, embeddingOrigin: 'http://127.0.0.1:42917', isMainFrame: false, topLevelUrl: 'http://127.0.0.1:42917/' }, origins)).toBe(false);
    });
});

describe('navigation (contract §4.3)', () => {
    it('the host loading the entry into a blank frame is allowed', () => {
        expect(decideFrameNavigation({ url: frame, frameUrl: '', initiatorUrl: 'http://127.0.0.1:42917/', isMainFrame: false })).toEqual({ action: 'allow' });
    });
    it('a frame that navigates itself (anywhere, even its own bundle) is blocked and destroyed', () => {
        for (const url of ['https://evil.example/', frame, `clapp://${H}/other.html`]) {
            expect(decideFrameNavigation({ url, frameUrl: frame, initiatorUrl: frame, isMainFrame: false })).toEqual({ action: 'block', destroy: true, reason: 'left_page' });
        }
    });
    it('a frame navigating the top window is blocked and destroyed', () => {
        expect(decideFrameNavigation({ url: 'https://evil.example/', frameUrl: 'http://127.0.0.1:42917/', initiatorUrl: frame, isMainFrame: true })).toMatchObject({ action: 'block', destroy: true });
    });
    it('other frames are not our business', () => {
        expect(decideFrameNavigation({ url: 'https://www.youtube-nocookie.com/embed/x', frameUrl: '', initiatorUrl: 'http://127.0.0.1:42917/', isMainFrame: false })).toEqual({ action: 'allow' });
    });
    it('clappHostOf', () => { expect(clappHostOf(frame)).toBe(H); expect(clappHostOf('https://x')).toBeNull(); expect(clappHostOf(undefined)).toBeNull(); });
});

describe('FrameMonitor (contract §4.4)', () => {
    const mk = (): FrameMonitor => { const m = new FrameMonitor(); m.add('f'); return m; };
    it('a runaway amount of memory stops at once', () => {
        expect(mk().sample('f', { cpuPct: 1, memBytes: MEMORY_LIMIT_BYTES + 1, visible: true }, 0)).toBe('memory');
        expect(mk().sample('f', { cpuPct: 1, memBytes: MEMORY_LIMIT_BYTES, visible: true }, 0)).toBe('busy'); // warned, not stopped
    });
    it('visible: > 90% for 20 s warns once and never stops; a dip resets the window', () => {
        const m = mk(); const hot = { cpuPct: 95, memBytes: 1, visible: true };
        expect(m.sample('f', hot, 0)).toBeNull();
        expect(m.sample('f', hot, 19_999)).toBeNull();
        expect(m.sample('f', hot, 20_000)).toBe('busy');
        expect(m.sample('f', hot, 60_000)).toBeNull();
        const n = mk();
        n.sample('f', hot, 0); n.sample('f', { ...hot, cpuPct: 10 }, 10_000);
        expect(n.sample('f', hot, 25_000)).toBeNull();
        expect(n.sample('f', hot, 45_000)).toBe('busy');
    });
    it('hidden: > 10% for 60 s stops, and a hidden frame unloads after 60 s regardless', () => {
        const m = mk();
        expect(m.sample('f', { cpuPct: 50, memBytes: 1, visible: false }, 0)).toBeNull();
        expect(m.sample('f', { cpuPct: 50, memBytes: 1, visible: false }, 59_000)).toBeNull();
        expect(m.sample('f', { cpuPct: 0, memBytes: 1, visible: false }, 60_000)).toBe('hidden_unload');
        const v = mk();
        v.sample('f', { cpuPct: 0, memBytes: 1, visible: false }, 0);
        expect(v.sample('f', { cpuPct: 0, memBytes: 1, visible: true }, 50_000)).toBeNull(); // visible again resets
        expect(v.sample('f', { cpuPct: 0, memBytes: 1, visible: false }, 100_000)).toBeNull();
    });
    it('unknown frames are ignored', () => { expect(new FrameMonitor().sample('x', { cpuPct: 999, memBytes: 1e12, visible: true }, 0)).toBeNull(); });
});

describe('§34: live connections from a connected app', () => {
    const domainsFor = () => ['live.clfixture.org', '*.edge.clfixture.org'];
    const decide = (url: string) => decideFrameRequest({ url, frameUrl: frame, domainsFor });
    it.each(['wss://live.clfixture.org/ws', 'wss://live.clfixture.org:443/ws?x=1', 'wss://a.edge.clfixture.org/s', 'https://live.clfixture.org/api'])('allows %s', (url) => expect(decide(url)).toBe('allow'));
    it.each([
        'ws://live.clfixture.org/ws', 'http://live.clfixture.org/x', 'wss://other.clfixture.org/ws', 'wss://live.clfixture.org.evil.net/ws', 'wss://edge.clfixture.org/ws',
        'wss://live.clfixture.org:8443/ws', 'wss://93.184.216.34/ws', 'wss://[::1]/ws', 'wss://user:pw@live.clfixture.org/ws', 'ftp://live.clfixture.org/x',
    ])('blocks %s', (url) => expect(decide(url)).toBe('block'));
    it('blocks every socket for an app with no sites', () => {
        expect(decideFrameRequest({ url: 'wss://live.clfixture.org/ws', frameUrl: frame })).toBe('block');
    });
});
