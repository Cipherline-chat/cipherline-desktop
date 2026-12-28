/** The sound apps shown as being in a call, and the two ways their sound is turned down. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const store = new Map<string, string>();
vi.mock('../../utils/audioOutput', () => ({ applyOutputDevice: () => {}, registerOutputAudioContext: () => {}, unregisterOutputAudioContext: () => {}, unregisterOutputDeviceTarget: () => {} }));
vi.mock('../../utils/remoteTrackTrust', () => ({ isRemoteMediaLabelledEncrypted: () => true }));
vi.mock('../../utils/secureLocalStore', () => ({ default: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
} }));
import { appDisconnects, appGain, appsInCall, decodeCallApps, encodeCallApps, serverMutedApps, setAppMuted, setAppVolume } from './callApps';
import { MiniappSoundReceiver } from './receive';
import { shareAudioHelperIdentity } from '../../utils/shareAudioHelper';
import { attachAppMedia, callSoundHost, obeyDisconnects, _setLiveCallForTest } from './index';

const race = { id: 'ab.race', name: 'Race Control' };
beforeEach(() => store.clear());

describe('who is in the call', () => {
    it('one entry an app however many have it open, lit while anybody’s plays it', () => {
        const mine = { attributes: { 'cl.apps': encodeCallApps([race]), 'cl.appplay': '' } };
        const theirs = { attributes: { 'cl.apps': encodeCallApps([race]), 'cl.appplay': 'ab.race' } };
        const got = appsInCall([mine, theirs, {}]);
        expect(got.apps).toEqual([race]);
        expect([...got.playing]).toEqual(['ab.race']);
    });
    it('takes nothing from another member that is not an app list', () => {
        for (const raw of ['{', '{}', '[1]', '[{"id":"../x","n":"a"}]', '[{"id":"ab.race"}]']) expect(decodeCallApps(raw)).toEqual([]);
        expect([...serverMutedApps('nonsense')]).toEqual([]);
    });
});

describe('volume, mute, server mute', () => {
    it('mine turns it down; a moderator’s silences it whatever mine says', () => {
        setAppVolume('ab.race', 0.4);
        expect(appGain('ab.race', new Set())).toBe(0.4);
        expect(appGain('ab.race', serverMutedApps('{"muted_apps":["ab.race"]}'))).toBe(0);
        setAppMuted('ab.race', true);
        expect(appGain('ab.race', new Set())).toBe(0);
        expect(appGain(undefined, new Set())).toBe(1);
    });
    it('a server-muted app cannot be played', async () => {
        const play = vi.fn(async () => true);
        _setLiveCallForTest(null);
        _setLiveCallForTest({
            state: { inCall: true, canSpeak: true, serverMuted: false, listeningOnly: false, deafened: false },
            publisher: { play, stop: vi.fn(), setReady: vi.fn(), prepare: vi.fn() } as never, serverId: 'srv',
            mutedApps: () => new Set(['ab.race']),
        });
        const viewer = { installId: 'i', appId: 'ab.race', appName: 'Race Control', serverId: 'srv', own: false };
        expect(await callSoundHost.play(viewer, { key: 'k', load: async () => new ArrayBuffer(1) })).toBe('cannot_speak');
        expect(play).not.toHaveBeenCalled();
    });
});

describe('a disconnected app', () => {
    const viewer = { installId: 'install-1', appId: 'ab.race', appName: 'Race Control', serverId: 'srv', own: false };
    it('leaves the call and comes back when opened again', async () => {
        const publisher = { play: vi.fn(async () => true), stop: vi.fn(), setReady: vi.fn(), prepare: vi.fn() };
        const said: Array<Record<string, string>> = [];
        _setLiveCallForTest(null);
        _setLiveCallForTest({
            state: { inCall: true, canSpeak: true, serverMuted: false, listeningOnly: false, deafened: false },
            publisher: publisher as never, serverId: 'srv', announce: a => { said.push(a); }, kicks: {},
        });
        const close = callSoundHost.hold(viewer);
        obeyDisconnects('{"app_kicks":{"ab.race":1}}');
        expect(said.at(-1)).toEqual({ 'cl.apps': '' });
        expect(await callSoundHost.play(viewer, { key: 'k', load: async () => new ArrayBuffer(1) })).toBe('not_in_call');
        close();
        callSoundHost.hold(viewer);
        expect(decodeCallApps(said.at(-1)!['cl.apps'])).toEqual([{ ...race, install: 'install-1' }]);
        expect([...Object.keys(appDisconnects('x'))]).toEqual([]);
    });
});

describe('a sound sent from a phone', () => {
    it('takes the app’s volume and mute from the name on their own connection', () => {
        const el = { volume: 1, muted: false, remove() { /* gone */ } } as unknown as HTMLAudioElement;
        const track = { kind: 'audio', attach: () => el, detach: () => undefined, mediaStreamTrack: {} };
        const pub = { trackSid: 't', trackName: 'miniapp_sound', kind: 'audio', isDesired: true, isEncrypted: true, track, setSubscribed: vi.fn() };
        const phone = { identity: 'u1', attributes: { 'cl.appplay': 'ab.race' }, trackPublications: new Map() };
        const helper = { identity: shareAudioHelperIdentity('u1'), attributes: {}, trackPublications: new Map([['t', pub]]) };
        const room = { on: vi.fn(), off: vi.fn(), remoteParticipants: new Map<string, unknown>([['u1', phone], [helper.identity, helper]]), localParticipant: { identity: 'me' } };
        setAppVolume('ab.race', 0.4);
        const rx = new MiniappSoundReceiver(room as never);
        expect(el.volume).toBeCloseTo(0.4);
        setAppMuted('ab.race', true);
        expect(el.volume).toBe(0);
        rx.dispose();
    });
});


describe('an app with its own player', () => {
    const viewer = { installId: 'p', appId: 'cl.watchparty', appName: 'Watch Party', serverId: 'srv', own: false };
    const player = () => {
        let snap = { video: null as unknown, state: 'closed', consent: 'granted' as string | null };
        let tell = () => {};
        const media = { subscribe: (fn: () => void) => { tell = fn; return () => {}; }, snapshot: () => snap, setCallMix: vi.fn(), stop: vi.fn() };
        return { media, set: (p: Partial<typeof snap>) => { snap = { ...snap, ...p }; tell(); } };
    };
    const call = (serverId: string | null, muted: string[] = []) => {
        const attrs: Record<string, string> = {};
        _setLiveCallForTest(null);
        _setLiveCallForTest({
            state: { inCall: true, canSpeak: false, serverMuted: false, listeningOnly: false, deafened: false },
            publisher: { play: vi.fn(), stop: vi.fn(), setReady: vi.fn(), prepare: vi.fn() } as never, serverId,
            announce: next => Object.assign(attrs, next), mutedApps: () => new Set(muted),
        });
        return attrs;
    };

    it('is in the call while a video is loaded and lit while it plays', () => {
        const attrs = call('srv');
        const { media, set } = player();
        const off = attachAppMedia(viewer, media);
        expect(decodeCallApps(attrs['cl.apps'])).toEqual([]);
        set({ video: {}, state: 'playing' });
        expect(decodeCallApps(attrs['cl.apps']).map(a => a.id)).toEqual(['cl.watchparty']);
        expect(attrs['cl.appplay']).toBe('cl.watchparty');
        set({ state: 'paused' });
        expect(attrs['cl.appplay']).toBe('');
        off();
        expect(decodeCallApps(attrs['cl.apps'])).toEqual([]);
    });
    it('takes my mute and a moderator’s, and a disconnect closes it', () => {
        call('srv', ['cl.watchparty']);
        const { media, set } = player();
        const off = attachAppMedia(viewer, media);
        set({ video: {}, state: 'playing' });
        expect(media.setCallMix).toHaveBeenLastCalledWith(0);
        obeyDisconnects('{"app_kicks":{"cl.watchparty":1}}');
        expect(media.stop).toHaveBeenCalled();
        off();
    });
    it('is left alone by a call of another server', () => {
        const attrs = call('other', ['cl.watchparty']);
        const { media, set } = player();
        const off = attachAppMedia(viewer, media);
        set({ video: {}, state: 'playing' });
        expect(decodeCallApps(attrs['cl.apps'])).toEqual([]);
        expect(media.setCallMix).toHaveBeenLastCalledWith(1);
        off();
    });
});
