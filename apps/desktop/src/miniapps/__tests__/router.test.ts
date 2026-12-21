import { describe, expect, it } from 'vitest';
import { createBridgeRouter, type Handler } from '../bridge/router';
import { ActivationTracker } from '../bridge/limits';
import type { Capability } from '../contract';

const strip = async <T,>(v: T) => v; // the contract's own #k= stripper still runs inside the router
const req = (id: number, m: string, p?: unknown) => ({ v: 1, id, m, ...(p === undefined ? {} : { p }) });

function mk(caps: Capability[], handlers: Record<string, Handler>, clock = { t: 1_000_000 }) {
    const activation = new ActivationTracker();
    const r = createBridgeRouter({ capabilities: caps, handlers, stripKeyFragments: strip, now: () => clock.t, activation });
    return { r, activation, clock };
}

describe('bridge router', () => {
    it('M1: a #k= key fragment never leaves the host in a result or an event', async () => {
        const { r } = mk([], { 'settings.get': () => ({ values: { link: 'https://cipherline.chat/f/abc#k=SECRETKEY' } }) });
        const res = await r.handle(req(1, 'settings.get'));
        expect(JSON.stringify(res)).not.toContain('SECRETKEY');
        expect(res.ok).toBe(true);
        const ev = await r.event('host.closing', { reason: 'x#k=SECRETKEY' });
        expect(JSON.stringify(ev)).not.toContain('SECRETKEY');
    });

    it('a stripper that throws still answers the call (fails closed) instead of leaving the app waiting', async () => {
        const activation = new ActivationTracker();
        const boom = async () => { throw new Error('BOTP:UNSUPPORTED'); };
        const r = createBridgeRouter({ capabilities: [], handlers: { 'settings.get': () => ({ values: { c: '#0b0b0b' } }) }, stripKeyFragments: boom, activation });
        const res = await r.handle(req(1, 'settings.get'));
        expect(res.ok === false && res.e.code).toBe('MINIAPP_INTERNAL');
    });

    it('refuses unknown methods, methods with no handler and methods outside the capabilities', async () => {
        const { r } = mk(['members.names'], { 'members.get': () => [], 'chat.postCard': () => undefined });
        expect((await r.handle(req(1, 'shell.exec'))).ok).toBe(false);
        const noHandler = await r.handle(req(2, 'time.now'));
        expect(noHandler.ok === false && noHandler.e.code).toBe('MINIAPP_UNSUPPORTED');
        const card = await r.handle(req(3, 'chat.postCard', { title: 'x', body: '', button: { label: 'Go', payload: {} } }));
        expect(card.ok === false && card.e.code).toBe('MINIAPP_NOT_ALLOWED');
    });

    it('validates params against the shared schema', async () => {
        const { r } = mk([], { 'ui.toast': () => undefined });
        const res = await r.handle(req(1, 'ui.toast', { message: 42 }));
        expect(res.ok === false && res.e.code).toBe('MINIAPP_BAD_REQUEST');
    });

    it('M6/M10: a card needs a click in the last 5 s and at most one per 10 s', async () => {
        const { r, activation, clock } = mk(['chat.post_card'], { 'chat.postCard': () => undefined });
        const card = (id: number) => r.handle(req(id, 'chat.postCard', { title: 'Hi', body: '', button: { label: 'Go', payload: {} } }));
        expect((await card(1)).ok).toBe(false);                 // no click
        activation.note(clock.t);
        clock.t += 1000;
        expect((await card(2)).ok).toBe(true);
        clock.t += 1000; activation.note(clock.t);
        const second = await card(3);
        expect(second.ok === false && second.e.code).toBe('MINIAPP_RATE_LIMITED');
        clock.t += 10_000; activation.note(clock.t);
        expect((await card(4)).ok).toBe(true);
        clock.t += 20_000;                                       // a stale click no longer counts
        expect((await card(5)).ok).toBe(false);
    });

    it('the email question and the automations sheet each need a fresh click', async () => {
        const { r, activation, clock } = mk(['email', 'automations'], { 'email.set': () => ({ on: true, confirmed: true }), 'automations.edit': () => ({ saved: false }) });
        for (const [m, p] of [['email.set', { on: true }], ['automations.edit', { on: 'passed' }]] as const) {
            const cold = await r.handle(req(1, m, p));
            expect(cold.ok === false && cold.e.code).toBe('MINIAPP_NOT_ALLOWED');
            activation.note(clock.t);
            expect((await r.handle(req(2, m, p))).ok).toBe(true);
            // One click, one sheet.
            expect((await r.handle(req(3, m, p))).ok).toBe(false);
            clock.t += 10_000;
        }
    });

    it('full screen needs a click in the last second', async () => {
        const { r, activation, clock } = mk(['ui.fullscreen'], { 'ui.requestFullscreen': () => undefined });
        activation.note(clock.t);
        clock.t += 2000;
        expect((await r.handle(req(1, 'ui.requestFullscreen'))).ok).toBe(false);
        activation.note(clock.t);
        expect((await r.handle(req(2, 'ui.requestFullscreen'))).ok).toBe(true);
    });

    it('M12: JSON over 256 KB is refused, binary up to 25 MB is not counted against it', async () => {
        const { r } = mk(['files'], { 'files.upload': () => ({ id: 'f1', name: 'a', labels: [], class: 'audio', bytes: 1, uploader: 'u'.repeat(22), created: 'x' }) });
        const big = await r.handle(req(1, 'files.upload', { bytes: new ArrayBuffer(2 * 1024 * 1024), name: 'clip.wav' }));
        expect(big.ok).toBe(true);
        const json = await r.handle(req(2, 'files.upload', { bytes: new ArrayBuffer(8), name: 'x'.repeat(300 * 1024) }));
        expect(json.ok === false && json.e.code).toBe('MINIAPP_TOO_LARGE');
        const huge = await r.handle(req(3, 'files.upload', { bytes: new ArrayBuffer(26 * 1024 * 1024), name: 'a' }));
        expect(huge.ok === false && huge.e.code).toBe('MINIAPP_TOO_LARGE');
    });

    it('M12: a request flood is rate limited', async () => {
        const { r } = mk([], { 'time.now': () => ({ server_ms: 1 }) });
        const out = await Promise.all(Array.from({ length: 260 }, (_, i) => r.handle(req(i, 'time.now'))));
        expect(out.some(x => x.ok === false && x.e.code === 'MINIAPP_RATE_LIMITED')).toBe(true);
    });

    it('only sends events the app\'s capabilities allow', async () => {
        const { r } = mk([], {});
        expect(await r.event('call.changed', { in_call: true, can_speak: true })).toBeNull();
        const withCap = mk(['call.sound', 'files'], {}).r;
        expect(await withCap.event('call.changed', { in_call: true, can_speak: true })).not.toBeNull();
        expect(await withCap.event('theme.changed', { theme: 'nope' })).toBeNull(); // invalid body is never sent
    });

    it('delivers a card button payload as an open event (contract §9.5), within the card payload size', async () => {
        const { r } = mk([], {});
        expect(await r.event('open', { payload: { seat: 2 } })).toEqual({ v: 1, ev: 'open', p: { payload: { seat: 2 } } });
        expect(await r.event('open', { payload: 'x'.repeat(2000) })).toBeNull();
    });

    it('a handler error never leaks its message unless it is a MiniappError', async () => {
        const { r } = mk([], { 'time.now': () => { throw new Error('secret stack /home/x'); } });
        const res = await r.handle(req(1, 'time.now'));
        expect(res.ok === false && res.e.code).toBe('MINIAPP_INTERNAL');
        expect(JSON.stringify(res)).not.toContain('/home/x');
    });

    it('mentions: pick and open need the capability and a fresh click; resolve needs only the capability', async () => {
        const CH = '3f2b8c1e-5a4d-4e7b-9c10-0123456789ab';
        const tok = `<#${CH}>`;
        const handlers = { 'mentions.resolve': () => [], 'mentions.pick': () => null, 'mentions.open': () => undefined };
        const none = mk([], handlers);
        const denied = await none.r.handle(req(1, 'mentions.resolve', { tokens: [tok] }));
        expect(denied.ok === false && denied.e.code).toBe('MINIAPP_NOT_ALLOWED');
        const { r, activation, clock } = mk(['mentions'], handlers);
        expect((await r.handle(req(2, 'mentions.resolve', { tokens: [tok] }))).ok).toBe(true);
        expect((await r.handle(req(3, 'mentions.pick', { kinds: ['channel'] }))).ok).toBe(false);
        expect((await r.handle(req(4, 'mentions.open', { token: tok }))).ok).toBe(false);
        activation.note(clock.t);
        expect((await r.handle(req(5, 'mentions.pick', { kinds: ['channel'] }))).ok).toBe(true);
        // one click, one action
        expect((await r.handle(req(6, 'mentions.open', { token: tok }))).ok).toBe(false);
        activation.note(clock.t);
        expect((await r.handle(req(7, 'mentions.open', { token: tok }))).ok).toBe(true);
        clock.t += 20_000;
        expect((await r.handle(req(8, 'mentions.pick', { kinds: ['member'] }))).ok).toBe(false);
    });
});
