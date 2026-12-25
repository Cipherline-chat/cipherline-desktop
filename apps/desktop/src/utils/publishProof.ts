/**
 * Publish only after proof, client side (security report 2026-12-19, "version header bypass", step 2).
 * Server half: apps/api/src/calls/publish-proof.ts.
 *
 * Contract:
 *  1. Every request that mints a LiveKit token for a call carries `X-Cipherline-Publish-Proof: 1`
 *     (`publishProofHeaders`, stamped by the axios interceptor in httpBootstrap.ts, so Electron and Cipherline Next
 *     both send it: both run this renderer and its axios).
 *  2. The server then returns a token with `canPublish:false`. Once the room is connected AND E2EE is active
 *     (worker acknowledged, key installed: E2EEActivator `onActive`) and `localParticipant.permissions.canPublish`
 *     is still false, we POST `/calls/publish-ready` ONCE for that connection. LiveKit pushes a permission update
 *     and only then does `onReleased` start the mic / camera.
 *  3. A keyless / unencrypted mount never reaches `markActive`, so it never asks and stays unable to publish.
 *  4. Every (re)connect re-runs the check (a full reconnect gets the gated token again). `released:false` (server
 *     mute, listener-only member) is a legitimate final answer: no loop.
 *  5. Old servers hand out canPublish:true tokens: nothing is asked, nothing changes.
 *  6. A request that fails is retried with backoff; when it can never succeed `onFailure` fires (CallPane then
 *     uses its existing call-error path) instead of leaving the member silently muted.
 */

export const PUBLISH_PROOF_HEADER = 'X-Cipherline-Publish-Proof';

const ID = '[0-9a-zA-Z_-]{4,64}';
const TAIL = '(\\?.*)?$';
/** Routes whose response carries a `livekit_token` for the caller (method POST only; see the API's controllers). */
const MINT_ROUTES: RegExp[] = [
    new RegExp(`/calls/start${TAIL}`, 'i'),
    new RegExp(`/calls/${ID}/(join|fallback_sfu)${TAIL}`, 'i'),
    new RegExp(`/channels/${ID}/join_voice${TAIL}`, 'i'),
    new RegExp(`/huddles/${ID}/calls${TAIL}`, 'i'),
    new RegExp(`/huddles/calls/${ID}/join${TAIL}`, 'i'),
];

/** True for a request that mints a call token for the caller. */
export function isTokenMintRequest(url: string | undefined, method: string | undefined): boolean {
    if (!url || (method ?? 'get').toLowerCase() !== 'post') return false;
    return MINT_ROUTES.some(r => r.test(url));
}

/** Headers to add to a request (empty for anything that does not mint a call token). */
export function publishProofHeaders(url: string | undefined, method: string | undefined): Record<string, string> {
    return isTokenMintRequest(url, method) ? { [PUBLISH_PROOF_HEADER]: '1' } : {};
}

/** The slice of livekit-client's Room this module needs. Structural so tests drive a fake. */
export interface ProofRoom {
    name: string;
    state: string;
    localParticipant: {
        permissions?: { canPublish?: boolean } | undefined;
        on(event: string, listener: (...args: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
        off(event: string, listener: (...args: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    on(event: string, listener: (...args: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
    off(event: string, listener: (...args: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface PublishProofHooks {
    /** POST /v1/calls/publish-ready. Resolves with the server's `released`; rejects on any failure. */
    postReady(roomName: string): Promise<{ released: boolean }>;
    /** Publish permission now exists (after our ask). Start the mic / camera the user wants. */
    onReleased(): void;
    /** Could never succeed after all retries. */
    onFailure(err: unknown): void;
    /** Backoff between failed attempts, in ms; its length + 1 is the attempt count. */
    retryDelaysMs?: number[];
    /** How long to wait for LiveKit's permission update after `released:true` before asking again. */
    permissionWaitMs?: number;
}

export const DEFAULT_RETRY_DELAYS_MS = [500, 1500, 4000];
export const DEFAULT_PERMISSION_WAIT_MS = 6000;

// livekit-client event names (string values of RoomEvent / ParticipantEvent), kept literal so this module needs no SDK import.
const EV_CONNECTED = 'connected';
const EV_RECONNECTED = 'reconnected';
const EV_PERMS = 'participantPermissionsChanged';

export interface PublishProofController {
    /** E2EE is active (worker ack + key installed). Call from E2EEActivator's onActive ONLY. */
    markActive(): void;
    dispose(): void;
}

export function armPublishProof(room: ProofRoom, hooks: PublishProofHooks): PublishProofController {
    const delays = hooks.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    const permWait = hooks.permissionWaitMs ?? DEFAULT_PERMISSION_WAIT_MS;
    let active = false;
    let disposed = false;
    /** Bumps on every (re)connect; a run belonging to an older connection stops. */
    let generation = 0;
    let runningFor = -1;
    let timers = new Set<ReturnType<typeof setTimeout>>();

    const gated = () => room.localParticipant.permissions?.canPublish === false;
    const sleep = (ms: number) => new Promise<void>(res => {
        const t = setTimeout(() => { timers.delete(t); res(); }, ms);
        timers.add(t);
    });

    /** Resolves true when canPublish turns true, false on timeout. */
    const waitForPermission = (ms: number) => new Promise<boolean>(res => {
        if (!gated()) { res(true); return; }
        const done = (v: boolean) => { clearTimeout(t); timers.delete(t); room.localParticipant.off(EV_PERMS, onPerms); res(v); };
        const onPerms = () => { if (!gated()) done(true); };
        const t = setTimeout(() => done(false), ms);
        timers.add(t);
        room.localParticipant.on(EV_PERMS, onPerms);
    });

    async function run(gen: number) {
        let lastErr: unknown;
        for (let attempt = 0; attempt <= delays.length; attempt++) {
            if (disposed || gen !== generation) return;
            if (!gated()) { if (attempt > 0) hooks.onReleased(); return; }
            try {
                const { released } = await hooks.postReady(room.name);
                if (disposed || gen !== generation) return;
                if (!released) { if (gated()) return; /* legitimate: server mute / listener-only */ }
                if (await waitForPermission(permWait)) {
                    if (disposed || gen !== generation) return;
                    hooks.onReleased();
                    return;
                }
                if (!released) return;
                lastErr = new Error('publish permission did not arrive after publish-ready');
            } catch (err) {
                lastErr = err;
            }
            if (attempt < delays.length) await sleep(delays[attempt]);
        }
        if (!disposed && gen === generation) hooks.onFailure(lastErr);
    }

    const check = () => {
        if (disposed || !active || room.state !== 'connected') return;
        if (!gated()) return; // old server / ungated token / already released
        if (runningFor === generation) return; // once per connection
        runningFor = generation;
        void run(generation);
    };
    const onConnect = () => { generation++; check(); };

    room.on(EV_CONNECTED, onConnect);
    room.on(EV_RECONNECTED, onConnect);
    return {
        markActive() { active = true; check(); },
        dispose() {
            disposed = true;
            room.off(EV_CONNECTED, onConnect);
            room.off(EV_RECONNECTED, onConnect);
            for (const t of timers) clearTimeout(t);
            timers = new Set();
        },
    };
}
