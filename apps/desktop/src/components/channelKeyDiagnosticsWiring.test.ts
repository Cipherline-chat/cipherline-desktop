import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Wiring guard for the new-member / new-device channel-key path.
 *
 * Owner report (2026-10-07): a member joining a server sat on "Waiting for
 * channel keys" while key holders were online. Reproducing it with real
 * clients against a real API on this code did NOT fail — keys arrived in
 * 6–17 s for a new member (active or idle holder), a new device of an
 * existing member, and the joiner's other online device. What made the
 * owner's case undiagnosable is that every hop that CAN drop the key did so
 * silently: the holder skipped a requester it could not find, skipped a
 * new member with no listed device, swallowed handshake POST failures, and
 * the keyless side swallowed key-request and pull failures — none of it
 * reached Settings → Advanced → Delivery diagnostics, whose
 * `channel_key_distribute` kind was declared and never recorded.
 *
 * These assertions pin each of those hops to a recorded diagnostic, and pin
 * that one failing request no longer aborts the rest of a serve pass.
 */
const src = readFileSync(join(__dirname, 'Dashboard.tsx'), 'utf8');
// The pull moved to utils/channelKeyPull.ts (runChannelKeyPull) on 2026-11-28.
const pullSrc = readFileSync(join(__dirname, '..', 'utils', 'channelKeyPull.ts'), 'utf8');
// The serve pass and the member_join decision moved to utils/keyServePass.ts
// (2026-10-11); Dashboard supplies their effects, recordDelivery included.
const servePass = readFileSync(join(__dirname, '..', 'utils', 'keyServePass.ts'), 'utf8');

function sliceOf(text: string, startMarker: string, endMarker: string): string {
    const a = text.indexOf(startMarker);
    expect(a, `marker not found: ${startMarker}`).toBeGreaterThan(-1);
    const b = text.indexOf(endMarker, a + startMarker.length);
    expect(b, `end marker not found after ${startMarker}: ${endMarker}`).toBeGreaterThan(a);
    return text.slice(a, b);
}
const passBody = () => sliceOf(servePass, 'export function serveKeyRequestsPass(', 'export interface MemberJoinDeps');
const joinBody = () => sliceOf(servePass, 'export async function runMemberJoinDistribution(', '\n}\n');

function body(startMarker: string, endMarker: string): string {
    const a = src.indexOf(startMarker);
    expect(a, `marker not found: ${startMarker}`).toBeGreaterThan(-1);
    const b = src.indexOf(endMarker, a + startMarker.length);
    expect(b, `end marker not found after ${startMarker}: ${endMarker}`).toBeGreaterThan(a);
    return src.slice(a, b);
}

const serve = () => body('const serveKeyRequests = useCallback', 'const channelKeyOpsRef = useRef(');
const distribute = () => body('const distributeChannelKeys = useCallback', 'const mayMintChannelKey = useCallback');
// The ask path (2026-10-21 per-server batch): prepareKeyAsk -> POST (one channel,
// or fileKeyRequests = one server) -> finishKeyAsk applies the answer.
const finishAsk = () => body('const finishKeyAsk = useCallback', 'const fileKeyRequest = useCallback');
const askOne = () => body('const fileKeyRequest = useCallback', 'const fileKeyRequests = useCallback');
const askMany = () => body('const fileKeyRequests = useCallback', 'const fileKeyRequestsRef = useRef(');
const pull = () => pullSrc.slice(pullSrc.indexOf('export async function runChannelKeyPull('));
const memberJoined = () => body('const distributeKeysToNewMember = (server_id: string, newUserId: string) => {', '}, [serverMemberJoinedEvents]);');

describe('holder side: serving a key request', () => {
    it('records a requester device that is not listed with a key bundle instead of skipping it silently', () => {
        const pass = passBody();
        // the per-request path…
        const skip = pass.slice(pass.lastIndexOf('if (!dev)'));
        expect(skip.slice(0, skip.indexOf('continue;'))).toContain('deps.onNoRecipientBundle?.(req);');
        // …and the one-call-per-device path (distributeMany)
        const many = pass.slice(pass.indexOf('if (!dev)'));
        expect(many.slice(0, 200)).toContain('deps.onNoRecipientBundle?.(first);');
        const hook = serve().slice(serve().indexOf('onNoRecipientBundle: (req) => {'));
        expect(hook.slice(0, 700)).toContain("recordDelivery('channel_key_distribute'");
        expect(hook.slice(0, 700)).toContain('[E2EE:NO_RECIPIENT_BUNDLE]');
    });

    it('isolates each request: a throw is caught and recorded INSIDE the loop, so later requests are still served', () => {
        const pass = passBody();
        const loop = pass.slice(pass.indexOf('for (let i = 0; i < phases.length; i++) {'));
        const perRequest = loop.slice(0, loop.lastIndexOf('if (stop) { stoppedAt = i; break; }'));
        expect(perRequest).toMatch(/\} catch \(e\) \{\s*for \(const en of entries\) unfinished\.add\(en\.requestVersion\);\s*deps\.onRequestError\?\.\(first, e\)/);
        // The per-request try must have its own catch before its finally.
        expect(perRequest).toMatch(/\} catch \(e\) \{[\s\S]*deps\.onRequestError\?\.\(req, e\)/);
        expect(serve()).toMatch(/onRequestError: \(req, e\) => \{[\s\S]*recordDelivery\('channel_key_distribute', e/);
    });

    it('records a failure to list pending requests at all', () => {
        const fn = serve();
        const outer = fn.slice(fn.lastIndexOf("console.warn('[Channels] serveKeyRequests failed:'"));
        expect(outer).toContain("recordDelivery('channel_key_distribute', e");
    });
});

describe('holder side: wrapping and posting envelopes', () => {
    it('records a per-device wrap failure', () => {
        const fn = distribute();
        const wrap = fn.slice(fn.indexOf("Failed to wrap channel key for device"));
        expect(wrap.slice(0, 400)).toContain("recordDelivery('channel_key_distribute', e");
    });

    it('records a failed key-handshake POST (403/429/5xx) instead of only warning', () => {
        const fn = distribute();
        const post = fn.slice(fn.indexOf('/key-handshake`'));
        // (the batch route's postBatch/batchSupport sit between post and onPostError)
        expect(post.slice(0, 1600)).toContain("recordDelivery('channel_key_distribute', e");
    });
});

describe('holder side: server:member_joined distribution', () => {
    it('records a new member with no listed device instead of returning silently', () => {
        const join = joinBody();
        const noDev = join.slice(join.indexOf('if (!newMemberDevices.length)'));
        expect(noDev.slice(0, noDev.indexOf('return '))).toContain('deps.onNoRecipientBundle?.();');
        const hook = memberJoined().slice(memberJoined().indexOf('onNoRecipientBundle: () => {'));
        expect(hook.slice(0, 600)).toContain('[E2EE:NO_RECIPIENT_BUNDLE]');
    });

    it('records a failed distribution', () => {
        const fn = memberJoined();
        expect(fn).toMatch(/Failed to distribute channel keys to new member[\s\S]*recordDelivery\('channel_key_distribute', e/);
    });
});

describe('keyless side: requesting and pulling', () => {
    it('records a failed key-request POST', () => {
        expect(finishAsk()).toMatch(/key-request failed for[\s\S]*recordDelivery\('channel_key_request', answer\.error/);
        // Both POST paths hand their failure to it: the single ask's catch, and
        // the batch's catch AND its per-channel `refused` result.
        expect(askOne()).toMatch(/\} catch \(e\) \{[\s\S]*finishKeyAsk\(serverId, channelId, ask, \{ ok: false, error: e \}\)/);
        expect(askMany()).toMatch(/finishKeyAsk\(serverId, l\.channelId, l\.ask, \{ ok: false, error: new Error\('key request refused'\) \}\)/);
        expect(askMany()).toMatch(/\} catch \(e\) \{[\s\S]*finishKeyAsk\(serverId, l\.channelId, l\.ask, \{ ok: false, error: e \}\)/);
    });

    it('records a failed pending-envelope pull', () => {
        expect(pull()).toMatch(/pullChannelKeys failed:[\s\S]*recordDelivery\('channel_key_pull', e/);
    });

    it('gives a distributor rejection and an unresolved epoch conflict their own codes', () => {
        const fn = pull();
        expect(fn).toContain('[E2EE:KEY_DISTRIBUTOR_REJECTED]');
        expect(fn).toContain('[E2EE:EPOCH_CONFLICT]');
    });
});
