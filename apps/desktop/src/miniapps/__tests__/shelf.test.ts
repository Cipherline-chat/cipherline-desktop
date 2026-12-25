// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeCallChoice, currentCallChoice } from '../runtime/callChoice';
import { createShelfHandlers } from '../runtime/shelf';
import { registerCallSoundHost, registerShelfEncoder } from '../runtime/extensions';
import type { MiniappManifest } from '../contract';
import type { InstallMe } from '../api';

const manifest = (files: Partial<NonNullable<MiniappManifest['files']>> = {}) => ({
    id: 'cl.soundboard', name: 'Soundboard', version: '1.0.0', capabilities: ['files', 'call.sound'], actions: [],
    files: { accept: ['audio'], max_bytes: 1024, upload_action: 'sounds.add', ...files },
} as unknown as MiniappManifest);
const me = (actions: string[]) => ({ app_user_id: 'u'.repeat(22), actions } as unknown as InstallMe);
const scope = () => ({ token: 'T', host: {} as never, installId: 'i1', channelId: 'c1', sessionId: 'i1' });

afterEach(() => { registerShelfEncoder(null); registerCallSoundHost(null); });

describe('file shelf and call sound (host side)', () => {
    it('upload needs the upload action and an encoder', async () => {
        const h = createShelfHandlers({ scope, serverId: 's1', manifest: manifest(), me: me([]) });
        await expect(Promise.resolve(h['files.upload']({ bytes: new ArrayBuffer(4), name: 'a' }))).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        const h2 = createShelfHandlers({ scope, serverId: 's1', manifest: manifest(), me: me(['sounds.add']) });
        await expect(Promise.resolve(h2['files.upload']({ bytes: new ArrayBuffer(4), name: 'a' }))).rejects.toMatchObject({ code: 'MINIAPP_UNSUPPORTED' });
    });

    it('max_bytes is checked on the encoder OUTPUT, not the input (contract §8.2)', async () => {
        const encode = vi.fn(async () => ({ class: 'audio' as const, mime: 'audio/webm', bytes: new Uint8Array(2048) }));
        registerShelfEncoder(encode);
        const h = createShelfHandlers({ scope, serverId: 's1', manifest: manifest(), me: me(['sounds.add']) });
        await expect(Promise.resolve(h['files.upload']({ bytes: new ArrayBuffer(5 * 1024 * 1024), name: 'big.wav' }))).rejects.toMatchObject({ code: 'MINIAPP_TOO_LARGE' });
        expect(encode).toHaveBeenCalledWith(expect.any(ArrayBuffer), expect.objectContaining({ accept: ['audio'], maxBytes: 1024 }));
    });

    it('encoder refusals map to bridge errors', async () => {
        registerShelfEncoder(async () => { throw Object.assign(new Error('That file is a program'), { code: 'program' }); });
        const h = createShelfHandlers({ scope, serverId: 's1', manifest: manifest(), me: me(['sounds.add']) });
        await expect(Promise.resolve(h['files.upload']({ bytes: new ArrayBuffer(4), name: 'x.exe' }))).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST' });
    });

    it('playSound requires files.play_action when the manifest names one', async () => {
        const play = vi.fn(async () => null);
        registerCallSoundHost({ state: () => ({ in_call: true, can_speak: true }), onChange: () => () => undefined, play, stop: vi.fn() });
        const h = createShelfHandlers({ scope, serverId: 's1', manifest: manifest({ play_action: 'sounds.play' }), me: me([]) });
        await expect(Promise.resolve(h['call.playSound']({ file_id: 'f' }))).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        expect(play).not.toHaveBeenCalled();
    });

    it('stopSound reaches the call-sound host; state answers not-in-call without one', async () => {
        const h0 = createShelfHandlers({ scope, serverId: 's1', manifest: manifest(), me: me([]) });
        expect(await h0['call.state']({})).toEqual({ in_call: false, can_speak: false });
        const stop = vi.fn();
        registerCallSoundHost({ state: () => ({ in_call: true, can_speak: true }), onChange: () => () => undefined, play: async () => null, stop });
        await h0['call.stopSound']({});
        expect(stop).toHaveBeenCalledOnce();
    });

    it('call.join opens the list for the server this app is in', async () => {
        const h = createShelfHandlers({ scope, serverId: 's1', manifest: manifest(), me: me([]) });
        await h['call.join']({});
        expect(currentCallChoice()).toBe('s1');
        closeCallChoice();
        expect(currentCallChoice()).toBeNull();
    });
});
