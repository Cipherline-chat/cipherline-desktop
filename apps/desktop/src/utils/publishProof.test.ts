import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { armPublishProof, publishProofHeaders, isTokenMintRequest, PUBLISH_PROOF_HEADER, type ProofRoom } from './publishProof';

class FakeRoom extends EventEmitter {
    name = 'room-1';
    state = 'disconnected';
    localParticipant = Object.assign(new EventEmitter(), { permissions: { canPublish: false } as { canPublish?: boolean } | undefined });
    connect() { this.state = 'connected'; this.emit('connected'); }
    reconnect(full: boolean, gated = false) {
        this.state = 'connected';
        if (full) this.localParticipant.permissions = { canPublish: !gated };
        this.emit('reconnected');
    }
    grant() { this.localParticipant.permissions = { canPublish: true }; this.localParticipant.emit('participantPermissionsChanged'); }
}
const asRoom = (r: FakeRoom) => r as unknown as ProofRoom;

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('publishProofHeaders', () => {
    it('stamps every call-token mint, POST only', () => {
        for (const u of ['/v1/calls/start', '/v1/calls/abc12345-aaaa/join', '/v1/calls/abc12345-aaaa/fallback_sfu',
            'https://api.x/v1/channels/0a1b2c3d/join_voice', '/v1/huddles/0a1b2c3d-1/calls', '/v1/huddles/calls/0a1b2c3d-1/join']) {
            expect(publishProofHeaders(u, 'post'), u).toEqual({ [PUBLISH_PROOF_HEADER]: '1' });
            expect(publishProofHeaders(u, 'get'), u).toEqual({});
        }
    });
    it('nothing else', () => {
        for (const u of ['/v1/calls/abc12345-aaaa/status', '/v1/calls/publish-ready', '/v1/channels/0a1b2c3d/leave_voice', '/v1/huddles/calls/0a1b2c3d-1/leave', '/v1/auth/login', undefined]) {
            expect(isTokenMintRequest(u as string, 'post'), String(u)).toBe(false);
        }
    });
});

describe('armPublishProof', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    function setup(over: Partial<Parameters<typeof armPublishProof>[1]> = {}) {
        const room = new FakeRoom();
        const postReady = vi.fn(async (_n: string) => ({ released: true }));
        const onReleased = vi.fn();
        const onFailure = vi.fn();
        const ctl = armPublishProof(asRoom(room), { postReady, onReleased, onFailure, ...over });
        return { room, postReady, onReleased, onFailure, ctl };
    }

    it('gated token: asks once, only after E2EE is active, then releases on the permission update', async () => {
        const { room, postReady, onReleased, ctl } = setup();
        room.connect();
        await flush();
        expect(postReady).not.toHaveBeenCalled(); // connected but E2EE not active yet
        ctl.markActive();
        await flush();
        expect(postReady).toHaveBeenCalledTimes(1);
        expect(postReady).toHaveBeenCalledWith('room-1');
        expect(onReleased).not.toHaveBeenCalled(); // no permission yet
        room.grant();
        await flush();
        expect(onReleased).toHaveBeenCalledTimes(1);
    });

    it('active before connect: waits for the connection', async () => {
        const { room, postReady, ctl } = setup();
        ctl.markActive();
        await flush();
        expect(postReady).not.toHaveBeenCalled();
        room.connect();
        await flush();
        expect(postReady).toHaveBeenCalledTimes(1);
    });

    it('ungated token (old server): never asks, never releases', async () => {
        const { room, postReady, onReleased, ctl } = setup();
        room.localParticipant.permissions = { canPublish: true };
        room.connect(); ctl.markActive();
        await flush();
        expect(postReady).not.toHaveBeenCalled();
        expect(onReleased).not.toHaveBeenCalled();
    });

    it('keyless mount: markActive is never called, so it never asks', async () => {
        const { room, postReady, onReleased } = setup();
        room.connect();
        room.reconnect(true, true);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(postReady).not.toHaveBeenCalled();
        expect(onReleased).not.toHaveBeenCalled();
    });

    it('released:false (server mute / listener-only): asked once, no loop, no failure', async () => {
        const { room, onReleased, onFailure, ctl } = setup({ postReady: vi.fn(async () => ({ released: false })) });
        room.connect(); ctl.markActive();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(onReleased).not.toHaveBeenCalled();
        expect(onFailure).not.toHaveBeenCalled();
    });

    it('released:false calls publish-ready exactly once', async () => {
        const post = vi.fn(async () => ({ released: false }));
        const { room, ctl } = setup({ postReady: post });
        room.connect(); ctl.markActive();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('retries with backoff on failure, then succeeds', async () => {
        const post = vi.fn().mockRejectedValueOnce(new Error('503')).mockRejectedValueOnce(new Error('503')).mockResolvedValue({ released: true });
        const { room, onReleased, onFailure, ctl } = setup({ postReady: post, retryDelaysMs: [100, 200, 400] });
        room.connect(); ctl.markActive();
        await vi.advanceTimersByTimeAsync(1000);
        expect(post).toHaveBeenCalledTimes(3);
        room.grant();
        await flush();
        expect(onReleased).toHaveBeenCalledTimes(1);
        expect(onFailure).not.toHaveBeenCalled();
    });

    it('never succeeds: reports failure after the last retry (not silently muted)', async () => {
        const post = vi.fn().mockRejectedValue(new Error('down'));
        const { room, onReleased, onFailure, ctl } = setup({ postReady: post, retryDelaysMs: [100, 200, 400] });
        room.connect(); ctl.markActive();
        await vi.advanceTimersByTimeAsync(5000);
        expect(post).toHaveBeenCalledTimes(4);
        expect(onFailure).toHaveBeenCalledTimes(1);
        expect(onReleased).not.toHaveBeenCalled();
    });

    it('released:true but the permission update never arrives: asks again, then fails', async () => {
        const post = vi.fn(async () => ({ released: true }));
        const { room, onFailure, ctl } = setup({ postReady: post, retryDelaysMs: [100], permissionWaitMs: 500 });
        room.connect(); ctl.markActive();
        await vi.advanceTimersByTimeAsync(5000);
        expect(post).toHaveBeenCalledTimes(2);
        expect(onFailure).toHaveBeenCalledTimes(1);
    });

    it('a full reconnect that hands back a gated token asks again; a resume of a released room does not', async () => {
        const { room, postReady, onReleased, ctl } = setup();
        room.connect(); ctl.markActive();
        await flush();
        room.grant();
        await flush();
        expect(postReady).toHaveBeenCalledTimes(1);
        expect(onReleased).toHaveBeenCalledTimes(1);
        room.reconnect(false); // resume: still released
        await flush();
        expect(postReady).toHaveBeenCalledTimes(1);
        room.reconnect(true, true); // full reconnect: gated again
        await flush();
        expect(postReady).toHaveBeenCalledTimes(2);
        room.grant();
        await flush();
        expect(onReleased).toHaveBeenCalledTimes(2);
    });

    it('dispose stops everything', async () => {
        const { room, postReady, ctl } = setup();
        ctl.dispose();
        room.connect(); ctl.markActive();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(postReady).not.toHaveBeenCalled();
    });
});
