// @vitest-environment jsdom
// Contract §27 on the host's side: what an app is told about an address, what a card carries, and what needs a press.
import { describe, expect, it, vi } from 'vitest';
import { createBridgeRouter } from '../bridge/router';
import { ActivationTracker } from '../bridge/limits';
import { parseMiniappCard } from '../cards/cardModel';
import { inviteContext, sendInvite } from '../cards/inviteSend';
import type { CardDialog } from '../cards/postDialogState';
import type { InviteTarget } from '../cards/inviteTargets';
import { addressWarnings, withoutExtras } from './startAddress';

describe('what an address may carry', () => {
    const of = (url: string, o: { link?: boolean; typed?: boolean } = {}) => addressWarnings({ url, link: o.link ?? true, typed: o.typed ?? false });
    it('says what was typed, what the page did by itself, what follows ? or #, and codes', () => {
        expect(of('https://club.org/menu')).toEqual([]);
        expect(of('https://club.org/news/lunch-menu-for-the-week-of-12')).toEqual([]);
        expect(of('https://club.org/search?q=x', { typed: true, link: false })).toEqual(['typed', 'script', 'query']);
        expect(of('https://club.org/a#tab')).toEqual(['query']);
        expect(of('https://club.org/s/9f8a7b6c5d4e3f2a1b0c9d8e')).toEqual(['code']);
        expect(of('https://club.org/x;jsessionid=A1B2C3D4E5F6A7B8C9D0E1F2')).toEqual(['code']);
        expect(of('nonsense')).toEqual(['script']);
    });
    it('takes off what follows', () => {
        expect(withoutExtras('https://club.org/a?sid=1#x')).toBe('https://club.org/a');
        expect(withoutExtras('https://club.org/a')).toBeNull();
    });
});

describe('the press', () => {
    it('is needed to ask where somebody is, to list, to unlist and to share', async () => {
        let t = 1_000_000;
        const activation = new ActivationTracker();
        const ran: string[] = [];
        const methods = ['web.pickStart', 'web.addSite', 'web.removeSite', 'web.share'] as const;
        const r = createBridgeRouter({ capabilities: ['web.page'], handlers: Object.fromEntries(methods.map((m) => [m, () => { ran.push(m); return m === 'web.pickStart' ? null : {}; }])), stripKeyFragments: async (v) => v, activation, now: () => t });
        const p = { 'web.pickStart': {}, 'web.addSite': { host: 'club.org', subdomains: false }, 'web.removeSite': { host: 'club.org' }, 'web.share': {} };
        for (const m of methods) { const x = await r.handle({ v: 1, id: 1, m, p: p[m] }); expect(x.ok === false && x.e.code, m).toBe('MINIAPP_NOT_ALLOWED'); }
        expect(ran).toEqual([]);
        activation.note(t); t += 6000;
        expect((await r.handle({ v: 1, id: 2, m: 'web.pickStart', p: {} })).ok).toBe(false);
        activation.note(t);
        expect((await r.handle({ v: 1, id: 3, m: 'web.pickStart', p: {} })).ok).toBe(true);
        expect(ran).toEqual(['web.pickStart']);
    });
});

describe('the card', () => {
    const content = { type: 'miniapp_card', install_id: 'inst-0001', app_id: 'cl.kiosk', title: 'Menu', body: 'A page', button: { label: 'Open page', payload: '{}' } };
    const picture = { attachment_id: '0a1b2c3d-0000-4000-8000-000000000001', file_key_b64: Buffer.alloc(32).toString('base64'), file_nonce_b64: Buffer.alloc(12).toString('base64'), mime: 'image/jpeg', width: 640, height: 360, byte_size: 1000, };
    it('keeps a real site name and a whole picture, and drops anything else', () => {
        expect(parseMiniappCard({ ...content, site: 'club.org', picture })).toMatchObject({ site: 'club.org', picture: { attachment_id: '0a1b2c3d-0000-4000-8000-000000000001' } });
        expect(parseMiniappCard({ ...content, site: 'club.org/login?x', picture })?.site).toBeUndefined();
        expect(parseMiniappCard({ ...content, site: 'club.org', picture: { url: 'https://evil.example.org/p.png' } })?.picture).toBeUndefined();
        expect(parseMiniappCard({ ...content, picture })?.picture).toBeUndefined();
    });
    const open = { serverId: 's1', appChannelId: 'app', appName: 'Kiosk', owner: {}, link: '', card: content, page: { site: 'club.org', picture: Promise.resolve(null) } } as unknown as CardDialog;
    const to = { key: 'g', kind: 'group', name: 'Crew', section: 'groups', conversationId: 'g1', avatarId: null } as InviteTarget;
    const run = async (upload: Parameters<typeof inviteContext>[3], shot: Parameters<typeof sendInvite>[4]) => {
        const sent: Array<Record<string, unknown>> = [];
        const ctx = inviteContext({ sendToConversation: async (_: string, c: Record<string, unknown>) => { sent.push(c); return true; }, makeInvite: async () => null } as never, 's1', () => 'id-1', upload);
        await sendInvite(ctx, open, to, undefined, shot);
        return sent[0];
    };
    const shot = { bytes: new Uint8Array(1000), width: 640, height: 360 };
    it('goes out with its picture sealed for the place it goes to', async () => {
        const upload = vi.fn(async () => ({ attachment_id: picture.attachment_id, file_key_b64: picture.file_key_b64, file_nonce_b64: picture.file_nonce_b64, byte_size: 1000 }));
        const c = await run(upload as never, shot);
        expect(upload).toHaveBeenCalledWith({ conversationId: 'g1' }, expect.any(Blob));
        expect(c).toMatchObject({ site: 'club.org', picture: { attachment_id: '0a1b2c3d-0000-4000-8000-000000000001', width: 640 } });
    });
    it('goes out without one when the upload fails or the sharer left it out', async () => {
        const failing = vi.fn(async () => { throw new Error('offline'); });
        expect(await run(failing as never, shot)).toMatchObject({ site: 'club.org' });
        expect((await run(failing as never, shot)).picture).toBeUndefined();
        const upload = vi.fn();
        expect((await run(upload as never, null)).picture).toBeUndefined();
        expect(upload).not.toHaveBeenCalled();
    });
});
