// @vitest-environment jsdom
/** The Messages builder: saved cards, the visual and text editors, the live preview, Post now / Pin / Schedule, and the Scheduled list with its states. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Permissions } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({ matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

const get = vi.fn(); const post = vi.fn(); const put = vi.fn(); const del = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a) } }));
const push = vi.fn();
vi.mock('../../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
vi.mock('../../../../contexts/AuthContext', () => ({ useAuth: () => ({ deviceId: 'dev1' }) }));
vi.mock('../../../../utils/openExternalLink', () => ({ openExternalLink: () => ({ ok: true }) }));

const mem = new Map<string, string>();
let locked = false;
vi.mock('../../../../utils/secureLocalStore', () => ({
    secureLocalStore: {
        whenAccountReady: async () => {}, isLocked: () => locked,
        getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); },
    },
}));
const postContentNow = vi.fn(); const pinAsInfoCard = vi.fn();
vi.mock('../../../../utils/channelSeal', () => ({
    postContentNow: (...a: unknown[]) => postContentNow(...a), pinAsInfoCard: (...a: unknown[]) => pinAsInfoCard(...a),
    sealChannelContent: async () => ({ epoch: 1, nonce_b64: 'n', ciphertext_b64: 'c', signature_b64: 's' }),
}));

const { MessagesPanel } = await import('./MessagesPanel');
const { draftsKey, parseSaved } = await import('./messagesModel');
const { sourceKey } = await import('../../../../utils/scheduledMessages');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '7d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';
const SER = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f64';
const channels = [{ channel_id: CH, name: 'rules', kind: 'text' }, { channel_id: 'v1', name: 'Lounge', kind: 'voice' }];
const iso = (offsetH: number) => new Date(Date.now() + offsetH * 3_600_000).toISOString();

let root: Root; let host: HTMLDivElement;
let schedList: unknown;
beforeEach(() => {
    [get, post, put, del, push, postContentNow, pinAsInfoCard].forEach(m => m.mockReset());
    mem.clear(); locked = false;
    schedList = { pending_migration: false, messages: [], series: [], refill_below: 4 };
    get.mockImplementation(async (url: string) => {
        if (/\/scheduled-messages$/.test(url)) { if (schedList instanceof Error) throw schedList; return { data: schedList }; }
        throw new Error('unexpected GET ' + url);
    });
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
async function mount(over: Record<string, unknown> = {}, perms: bigint = Permissions.MANAGE_SERVER) {
    await act(async () => { root.render(React.createElement(MessagesPanel, { server: { server_id: SID, name: 'Game night' }, token: 'tok', userId: 'u1', myPermissions: perms, roles: [], channels, ...over } as never)); });
    await settle();
}
const q = (s: string) => document.querySelector<HTMLElement>(s);
const qa = (s: string) => Array.from(document.querySelectorAll<HTMLElement>(s));
const btn = (re: RegExp) => qa('button').find(b => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? ''));
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const type = async (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
    await act(async () => {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
const inp = (id: string) => document.getElementById(id) as HTMLInputElement & HTMLTextAreaElement;
const openTab = async (label: string) => click(btn(new RegExp(`^${label}$`)));

describe('Cards tab', () => {
    it('empty state offers starters; a starter opens the builder with its card in the live preview', async () => {
        await mount();
        expect(q('[data-testid="messages-empty"]')).not.toBeNull();
        await click(q('[data-testid="messages-starter-rules"]'));
        expect(q('[data-testid="msg-builder"]')).not.toBeNull();
        expect(inp('msg-title').value).toBe('Server rules');
        expect(q('[data-testid="msg-preview"] .icard-title')?.textContent).toBe('Server rules');
    });
    it('a locked store says so and still lets you build', async () => {
        locked = true;
        await mount();
        expect(q('[data-testid="messages-error"]')).not.toBeNull();
        await click(btn(/New card/));
        expect(q('[data-testid="msg-builder"]')).not.toBeNull();
    });
    it('saves a draft on this device (classified key), lists it, reopens it, deletes it', async () => {
        await mount();
        await click(btn(/New card/));
        await type(inp('msg-title'), 'Welcome');
        await type(inp('msg-body'), 'Hello there');
        await click(btn(/Save draft/));
        const saved = parseSaved(mem.get(draftsKey('u1')));
        expect(saved).toHaveLength(1);
        expect(saved[0].draft).toMatchObject({ title: 'Welcome', body: 'Hello there' });
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
        await click(btn(/^Close$/));
        expect(qa('[data-testid="messages-saved-row"]')).toHaveLength(1);
        await click(btn(/Open/));
        expect(inp('msg-title').value).toBe('Welcome');
        await click(btn(/^Close$/));
        await click(btn(/Delete Welcome/));
        await click(btn(/^Delete$/));
        expect(qa('[data-testid="messages-saved-row"]')).toHaveLength(0);
        expect(parseSaved(mem.get(draftsKey('u1')))).toEqual([]);
    });
});

describe('builder', () => {
    const start = async () => { await mount(); await click(btn(/New card/)); };
    it('the preview is the member renderer and updates as you type; unfinished buttons are left out and counted', async () => {
        await start();
        await type(inp('msg-title'), 'Hello');
        expect(q('[data-testid="msg-preview"] .icard-title')?.textContent).toBe('Hello');
        await click(btn(/Add a button/));
        expect(q('[data-testid="msg-preview-hidden"]')?.textContent).toMatch(/not finished/);
        await type(document.querySelector<HTMLInputElement>('input[aria-label="Label for button 1"]')!, 'Docs');
        await type(document.querySelector<HTMLInputElement>('input[aria-label="Link for button 1"]')!, 'example.com/docs');
        expect(q('[data-testid="msg-preview-hidden"]')).toBeNull();
        expect(q('[data-testid="msg-preview"] [data-kind="link"]')?.textContent).toContain('Docs');
    });
    it('markup typed into the card stays text in the preview', async () => {
        await start();
        await type(inp('msg-title'), '<img src=x onerror=alert(1)>');
        expect(q('[data-testid="msg-preview"] img')).toBeNull();
        expect(q('[data-testid="msg-preview"] .icard-title')?.textContent).toBe('<img src=x onerror=alert(1)>');
    });
    it('the text editor is the same card: switching carries the words, and typing lines makes buttons', async () => {
        await start();
        await type(inp('msg-title'), 'Rules');
        await click(btn(/^Text$/));
        expect((inp('msg-raw') as HTMLTextAreaElement).value).toBe('Rules');
        await type(inp('msg-raw') as HTMLTextAreaElement, 'Rules\n\nBe kind.\n\n[Read](https://example.com/r)');
        expect(q('[data-testid="msg-preview"] .icard-body')?.textContent).toBe('Be kind.');
        expect(q('[data-testid="msg-preview"] [data-kind="link"]')).not.toBeNull();
        await click(btn(/^Visual$/));
        expect(inp('msg-body').value).toBe('Be kind.');
        expect(document.querySelector<HTMLInputElement>('input[aria-label="Link for button 1"]')?.value).toBe('https://example.com/r');
    });
    it('accent colour is a radio group', async () => {
        await start();
        await click(q('[role="radio"][aria-label="Green"]'));
        expect(q('[role="radio"][aria-label="Green"]')?.getAttribute('aria-checked')).toBe('true');
        await type(inp('msg-title'), 'x');
        expect(q('[data-testid="msg-preview"]')?.style.getPropertyValue('--icard-accent')).toBe('#3ecf8e');
    });
    it('an unfinished card blocks every use, in words; no permanently disabled "auto-reply" button is offered', async () => {
        await start();
        await click(btn(/Post now/));
        expect(q('[data-testid="msg-problems"]')?.textContent).toMatch(/title/);
        expect(q('[data-testid="msg-use-dialog"]')).toBeNull();
        expect(postContentNow).not.toHaveBeenCalled();
        expect(btn(/Use as auto-reply/)).toBeFalsy();
    });
    it('Post now seals and posts as this device in the chosen text channel (voice channels are not offered)', async () => {
        postContentNow.mockResolvedValue('m1');
        await start();
        await type(inp('msg-title'), 'Hello');
        await click(btn(/Post now/));
        expect(q('[data-testid="msg-use-dialog"]')?.textContent).toMatch(/encrypted on your device/);
        await click(qa('[data-testid="msg-use-dialog"] button').find(b => /^Post now$/.test(b.textContent ?? '')));
        expect(postContentNow).toHaveBeenCalledTimes(1);
        const [content, channelId, token, ctx] = postContentNow.mock.calls[0];
        expect(content).toMatchObject({ type: 'card', card: { title: 'Hello', body: '' } });
        expect([channelId, token, ctx]).toEqual([CH, 'tok', { userId: 'u1', deviceId: 'dev1' }]);
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
    });
    it('a refused post shows the words and keeps the dialog', async () => {
        postContentNow.mockRejectedValue({ response: { status: 403, data: {} } });
        await start();
        await type(inp('msg-title'), 'Hello');
        await click(btn(/Post now/));
        await click(qa('[data-testid="msg-use-dialog"] button').find(b => /^Post now$/.test(b.textContent ?? '')));
        expect(q('[data-testid="msg-use-error"]')?.textContent).toMatch(/cannot post in that channel/);
    });
    it('Pin as info card posts then pins; if pinning fails it says the card WAS posted', async () => {
        postContentNow.mockResolvedValue('m9');
        pinAsInfoCard.mockRejectedValueOnce({ response: { status: 403 } }).mockResolvedValue(undefined);
        await start();
        await type(inp('msg-title'), 'Hello');
        await click(btn(/Pin as info card/));
        const go = () => qa('[data-testid="msg-use-dialog"] button').find(b => /Post and pin/.test(b.textContent ?? ''));
        await click(go());
        expect(q('[data-testid="msg-use-error"]')?.textContent).toMatch(/was posted, but pinning it failed/);
        expect(pinAsInfoCard).toHaveBeenCalledWith(SID, CH, 'm9', 'top', 'tok');
    });
});

describe('Scheduled tab', () => {
    it('loading, then empty', async () => {
        await mount();
        await openTab('Scheduled');
        expect(q('[data-testid="sched-empty"]')).not.toBeNull();
    });
    it('shows the skeleton while loading', async () => {
        get.mockImplementation(() => new Promise(() => {}));
        await mount();
        await openTab('Scheduled');
        expect(q('[data-testid="sched-skeleton"]')).not.toBeNull();
    });
    it('a failed read has a retry; a non-manager is told why', async () => {
        schedList = new Error('down');
        await mount();
        await openTab('Scheduled');
        expect(q('[data-testid="sched-error"]')).not.toBeNull();
        schedList = { pending_migration: false, messages: [], series: [] };
        await click(btn(/Try again/));
        expect(q('[data-testid="sched-empty"]')).not.toBeNull();
        await mount({}, 0n);
        expect(q('[data-testid="sched-forbidden"]')).not.toBeNull();
    });
    it('migration pending is its own calm state', async () => {
        schedList = { pending_migration: true, messages: [], series: [] };
        await mount();
        await openTab('Scheduled');
        expect(q('[data-testid="sched-pending"]')).not.toBeNull();
    });
    const seedRows = () => {
        schedList = {
            pending_migration: false, refill_below: 4,
            messages: [
                { id: 'm1', channel_id: CH, series_id: null, release_at: iso(24), status: 'pending', created_by: 'u1' },
                { id: 'm2', channel_id: CH, series_id: null, release_at: iso(-1), status: 'failed', failure_code: 'SENDER_DEVICE_GONE' },
                { id: 'a', channel_id: CH, series_id: SER, release_at: iso(10), status: 'pending' }, { id: 'b', channel_id: CH, series_id: SER, release_at: iso(34), status: 'pending' },
            ],
            series: [{ id: SER, channel_id: CH, cron: '0 9 * * 1,5', tz: 'America/Chicago', paused: false, remaining: 2 }],
        };
    };
    it('lists one-offs and series in words; a failed one says why; a low series that this device cannot top up says so', async () => {
        seedRows();
        await mount();
        await openTab('Scheduled');
        const rows = qa('[data-testid="sched-row"]');
        expect(rows).toHaveLength(3);
        expect(q('[data-testid="sched-failed"]')?.textContent).toMatch(/device that wrote it was removed/);
        const series = rows.find(r => r.getAttribute('data-kind') === 'series')!;
        expect(series.textContent).toContain('Every Monday and Friday at 9:00 AM (America/Chicago)');
        expect(series.getAttribute('data-low')).toBe('true');
        expect(q('[data-testid="sched-needs-refill"]')?.textContent).toMatch(/Needs a refill from the device that made it/);
        expect(rows.every(r => !/Be kind|ciphertext/i.test(r.textContent ?? ''))).toBe(true);
    });
    it('when this device holds the card, a low series offers Top up and a one-off offers Change time', async () => {
        seedRows();
        const card = { title: 'Rules', body: 'x' };
        mem.set(sourceKey('u1', SER), JSON.stringify({ v: 1, kind: 'series', server_id: SID, channel_id: CH, card, cron: '0 9 * * 1,5', tz: 'America/Chicago', saved_at: 1 }));
        mem.set(sourceKey('u1', 'm1'), JSON.stringify({ v: 1, kind: 'once', server_id: SID, channel_id: CH, card, saved_at: 1 }));
        await mount();
        await openTab('Scheduled');
        expect(q('[data-testid="sched-needs-refill"]')).toBeNull();
        expect(btn(/^Top up$/)).toBeTruthy();
        expect(btn(/^Change time$/)).toBeTruthy();
    });
    it('every row has a title (the card name when this device kept it) and its timing; other rows get a plain fallback, never "One-time message"', async () => {
        seedRows();
        mem.set(sourceKey('u1', 'm1'), JSON.stringify({ v: 1, kind: 'once', server_id: SID, channel_id: CH, card: { title: 'Weekend rules', body: 'x' }, saved_at: 1 }));
        await mount();
        await openTab('Scheduled');
        const titles = qa('[data-testid="sched-title"]').map(t => t.textContent?.trim());
        expect(titles).toContain('Weekend rules');
        expect(titles.filter(t => t === 'Scheduled message')).toHaveLength(1);
        expect(titles).toContain('Repeating message');
        expect(document.body.textContent).not.toContain('One-time message');
        const once = qa('[data-testid="sched-row"]').find(r => r.textContent?.includes('Weekend rules'))!;
        expect(once.textContent).toMatch(/Posts /);
    });
    it('a message an automation posts says "From automation: <name>", and cancelling it warns that the automation will stop', async () => {
        seedRows();
        (schedList as { messages: Array<Record<string, unknown>> }).messages[0].automations = [{ id: 'a1', name: 'Weekly rules' }];
        del.mockResolvedValue({ data: { ok: true } });
        await mount();
        await openTab('Scheduled');
        const row = qa('[data-testid="sched-row"]').find(r => r.querySelector('[data-testid="sched-from-automation"]'))!;
        expect(row.querySelector('[data-testid="sched-from-automation"]')?.textContent).toBe('From automation: Weekly rules');
        expect(qa('[data-testid="sched-from-automation"]')).toHaveLength(1);
        await click(Array.from(row.querySelectorAll('button')).find(b => /^Cancel$/.test(b.textContent ?? '')));
        expect(document.body.textContent).toContain('The automation "Weekly rules" posts this message. If you cancel it, that automation will stop posting it.');
        expect(del).not.toHaveBeenCalled();
    });
    it('cancelling asks first, then calls the right route and removes the local copy', async () => {
        seedRows();
        del.mockResolvedValue({ data: { ok: true } });
        mem.set(sourceKey('u1', 'm1'), JSON.stringify({ v: 1, kind: 'once', server_id: SID, channel_id: CH, card: { title: 't', body: '' }, saved_at: 1 }));
        await mount();
        await openTab('Scheduled');
        const row = qa('[data-testid="sched-row"]').find(r => r.getAttribute('data-kind') === 'once' && !r.querySelector('[data-testid="sched-failed"]'))!;
        await click(Array.from(row.querySelectorAll('button')).find(b => /^Cancel$/.test(b.textContent ?? '')));
        expect(del).not.toHaveBeenCalled();
        await click(btn(/^Cancel it$/));
        expect(String(del.mock.calls[0][0])).toMatch(/scheduled-messages\/m1$/);
        expect(mem.has(sourceKey('u1', 'm1'))).toBe(false);
    });
    it('Cancel series and Skip next use their own routes', async () => {
        seedRows();
        del.mockResolvedValue({ data: { ok: true } });
        await mount();
        await openTab('Scheduled');
        await click(btn(/^Skip next$/));
        await click(btn(/^Skip it$/));
        expect(String(del.mock.calls[0][0])).toMatch(/scheduled-messages\/a$/);
        await click(btn(/^Cancel series$/));
        await click(btn(/^Cancel it$/));
        expect(String(del.mock.calls[1][0])).toMatch(new RegExp(`scheduled-messages/series/${SER}$`));
    });
    it('a cancel the server refuses is said in words and the row stays', async () => {
        seedRows();
        del.mockRejectedValue({ response: { status: 404, data: {} } });
        await mount();
        await openTab('Scheduled');
        await click(btn(/^Cancel series$/));
        await click(btn(/^Cancel it$/));
        expect(q('[data-testid="sched-action-error"]')?.textContent).toMatch(/is gone/);
    });
});

describe('Schedule dialog', () => {
    const open = async () => {
        await mount();
        await click(btn(/New card/));
        await type(inp('msg-title'), 'Daily tip');
        await click(btn(/Schedule\.\.\./));
    };
    it('previews the next five times in the chosen zone and posts sealed occurrences (no plaintext on the wire)', async () => {
        post.mockResolvedValue({ data: { ok: true, ids: ['sm1'], series_id: null } });
        await open();
        expect(q('[data-testid="schedule-dialog"]')).not.toBeNull();
        expect(qa('[data-testid="schedule-next"] li')).toHaveLength(1);
        await click(qa('[data-testid="schedule-dialog"] button').find(b => /^Schedule$/.test(b.textContent ?? '')));
        expect(post).toHaveBeenCalledTimes(1);
        const body = post.mock.calls[0][1] as { channel_id: string; occurrences: Array<Record<string, unknown>> };
        expect(body.channel_id).toBe(CH);
        expect(body.occurrences).toHaveLength(1);
        expect(JSON.stringify(body)).not.toContain('Daily tip');
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
        expect(q('[data-testid="sched-empty"], [data-testid="sched-list"], [data-testid="sched-skeleton"]')).not.toBeNull();
    });
    it('a server refusal is shown as words', async () => {
        post.mockRejectedValue({ response: { status: 409, data: { code: 'SCHEDULE_CAP' } } });
        await open();
        await click(qa('[data-testid="schedule-dialog"] button').find(b => /^Schedule$/.test(b.textContent ?? '')));
        expect(q('[data-testid="schedule-error"]')?.textContent).toMatch(/most scheduled messages/);
        expect(q('[data-testid="schedule-dialog"]')).not.toBeNull();
    });
    it('a time in the past is blocked in words and Schedule stays disabled', async () => {
        await open();
        await type(inp('sch-date'), '2020-01-01');
        expect(q('[data-testid="schedule-problems"]')?.textContent).toMatch(/at least a minute/);
        expect((qa('[data-testid="schedule-dialog"] button').find(b => /^Schedule$/.test(b.textContent ?? '')) as HTMLButtonElement).disabled).toBe(true);
        expect(qa('[data-testid="schedule-next"] li')).toHaveLength(0);
    });
});
