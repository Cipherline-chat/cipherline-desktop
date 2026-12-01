// @vitest-environment jsdom
/**
 * The drawn pieces of cross-channel replies (components/CrossChannelReply.tsx) and the follow-the-user flow they
 * sit in: the composer chip across channel switches (kept inside the server, cancelled on leaving it), and the
 * reader states of the quote (visible / can't see / deleted / no access), including the leak check on the DOM.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// utils/clPhysics.ts (via ClButton) reads window.matchMedia at module load; jsdom has none. Before any import.
vi.hoisted(() => {
    window.matchMedia = ((query: string) => ({
        matches: false, media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
});
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CrossReplyChip, CrossReplyQuote } from './CrossChannelReply';
import { crossQuoteView, replyModeFor, shouldKeepPendingReply, type PendingReply } from '../utils/crossChannelReply';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const S1 = 'server-1', S2 = 'server-2';
const ANN = '20000000-0000-4000-8000-00000000000a';
const GEN = '20000000-0000-4000-8000-00000000000b';
const STAFF = '20000000-0000-4000-8000-00000000000c';
const NAMES: Record<string, string> = { [ANN]: 'announcements', [GEN]: 'general', [STAFF]: 'staff-secret-plans' };
const READ = ((1n << 16n) | (1n << 21n)).toString();
const lineOf = (c: unknown) => String((c as { text?: string })?.text ?? '');

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = (el: React.ReactElement) => act(() => { root.render(el); });
const q = (sel: string) => host.querySelector(sel) as HTMLElement | null;

describe('CrossReplyQuote — reader states', () => {
    it('VISIBLE: a button with the author, "in #announcements" and the line; click opens the original', () => {
        const onOpen = vi.fn();
        const view = crossQuoteView({ source: { kind: 'cross', channelId: ANN }, channel: { name: 'announcements', my_permissions: READ }, status: 'found', target: { content: { text: 'Server maintenance tonight' } }, author: 'mira', lineOf })!;
        render(React.createElement(CrossReplyQuote, { view, onOpen, onRetry: vi.fn() }));
        const el = q('[data-testid="reply-quote"]')!;
        expect(el.tagName).toBe('BUTTON'); // keyboard-reachable: Tab + Enter
        expect(el.getAttribute('data-reply-state')).toBe('resolved');
        expect(q('[data-testid="reply-quote-author"]')!.textContent).toBe('mira');
        expect(q('[data-testid="reply-quote-channel"]')!.textContent).toBe('announcements');
        expect(el.textContent).toContain('Server maintenance tonight');
        act(() => { el.click(); });
        expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it("CAN'T SEE: the fixed line only — no channel name, no content, nothing to click (DOM leak check + positive control)", () => {
        const hidden = crossQuoteView({ source: { kind: 'hidden' }, channel: null, status: 'idle', lineOf })!;
        render(React.createElement(CrossReplyQuote, { view: hidden, onOpen: vi.fn(), onRetry: vi.fn() }));
        const el = q('[data-testid="reply-quote"]')!;
        expect(el.textContent).toBe("Replying to a message you can't see");
        expect(el.tagName).not.toBe('BUTTON');
        expect(host.innerHTML).not.toContain('staff');
        expect(q('[data-testid="reply-quote-channel"]')).toBeNull();
        // Positive control: the visible path for the same channel DOES put its name in the DOM.
        const visible = crossQuoteView({ source: { kind: 'cross', channelId: STAFF }, channel: { name: NAMES[STAFF], my_permissions: READ }, status: 'found', target: { content: { text: 'plans' } }, author: 'mira', lineOf })!;
        render(React.createElement(CrossReplyQuote, { view: visible, onOpen: vi.fn(), onRetry: vi.fn() }));
        expect(host.innerHTML).toContain('staff-secret-plans');
    });

    it('DELETED: names the channel, says so, is not a button', () => {
        const view = crossQuoteView({ source: { kind: 'cross', channelId: ANN }, channel: { name: 'announcements', my_permissions: READ }, status: 'deleted', lineOf })!;
        render(React.createElement(CrossReplyQuote, { view, onOpen: vi.fn(), onRetry: vi.fn() }));
        const el = q('[data-testid="reply-quote"]')!;
        expect(el.getAttribute('data-reply-state')).toBe('deleted');
        expect(el.textContent).toContain('Original message was deleted');
        expect(el.tagName).not.toBe('BUTTON');
    });

    it('NO ACCESS any more: no name, not clickable', () => {
        const view = crossQuoteView({ source: { kind: 'cross', channelId: ANN }, channel: null, status: 'idle', lineOf })!;
        render(React.createElement(CrossReplyQuote, { view, onOpen: vi.fn(), onRetry: vi.fn() }));
        expect(q('[data-testid="reply-quote"]')!.textContent).toBe('You no longer have access to this message');
        expect(host.innerHTML).not.toContain('announcements');
    });

    it('LOADING shows a spinner state (aria-busy); OPENING says where it is going; ERROR retries', () => {
        const base = { source: { kind: 'cross' as const, channelId: ANN }, channel: { name: 'announcements', my_permissions: READ }, lineOf };
        render(React.createElement(CrossReplyQuote, { view: crossQuoteView({ ...base, status: 'loading' })!, onOpen: vi.fn(), onRetry: vi.fn() }));
        expect(q('[data-testid="reply-quote"]')!.getAttribute('aria-busy')).toBe('true');
        render(React.createElement(CrossReplyQuote, { view: crossQuoteView({ ...base, status: 'found', target: { content: { text: 'x' } }, opening: true })!, onOpen: vi.fn(), onRetry: vi.fn() }));
        expect(q('[data-testid="reply-quote"]')!.textContent).toContain('Opening #announcements');
        const onRetry = vi.fn();
        render(React.createElement(CrossReplyQuote, { view: crossQuoteView({ ...base, status: 'error' })!, onOpen: vi.fn(), onRetry }));
        act(() => { q('[data-testid="reply-quote"]')!.click(); });
        expect(onRetry).toHaveBeenCalledTimes(1);
    });
});

/**
 * The follow-the-user flow as Dashboard + ChatPane run it: Dashboard holds the pending reply and cancels it when the
 * view leaves the server (shouldKeepPendingReply); the pane draws the chip when the reply is in another channel
 * (replyModeFor). Driven through a sequence of views.
 */
type View = { tab: string; serverId: string | null; channelId: string | null; channelServerId: string | null; dmOpen: boolean };
const Flow: React.FC<{ view: View; initial: PendingReply }> = ({ view, initial }) => {
    const [pending, setPending] = React.useState<PendingReply | null>(initial);
    React.useEffect(() => {
        if (pending && !shouldKeepPendingReply(pending, view)) setPending(null);
    }, [pending, view]);
    const mode = replyModeFor(pending, { serverId: view.channelServerId, channelId: view.channelId });
    return React.createElement('div', { 'data-pending': pending ? pending.messageId : 'none', 'data-mode': mode.kind },
        mode.kind === 'cross'
            ? React.createElement(CrossReplyChip, {
                reply: mode.reply, channelName: `#${NAMES[mode.reply.channelId]}`, canSendHere: true,
                onCancel: () => setPending(null), onJumpToSource: () => undefined,
            })
            : null);
};

describe('the pending reply across channel switches', () => {
    const picked: PendingReply = { serverId: S1, channelId: ANN, messageId: 'm-1', authorName: 'mira', snippet: 'Server maintenance tonight' };
    const inChannel = (channelId: string, serverId = S1): View => ({ tab: 'servers', serverId, channelId, channelServerId: serverId, dmOpen: false });
    const state = () => ({ pending: q('[data-pending]')!.getAttribute('data-pending'), mode: q('[data-pending]')!.getAttribute('data-mode'), chip: q('[data-testid="cross-reply-chip"]')?.textContent ?? null });

    it('source channel: today\'s reply (no chip here); #general: "Replying to @mira in #announcements"; #staff: still follows', () => {
        render(React.createElement(Flow, { view: inChannel(ANN), initial: picked }));
        expect(state()).toMatchObject({ pending: 'm-1', mode: 'same', chip: null });
        render(React.createElement(Flow, { view: inChannel(GEN), initial: picked }));
        expect(state().mode).toBe('cross');
        expect(state().chip).toContain('Replying to');
        expect(state().chip).toContain('@mira');
        expect(state().chip).toContain('in');
        expect(state().chip).toContain('announcements');
        render(React.createElement(Flow, { view: inChannel(STAFF), initial: picked }));
        expect(state()).toMatchObject({ pending: 'm-1', mode: 'cross' });
    });

    it('switching to another server cancels it (and coming back does not restore it)', () => {
        render(React.createElement(Flow, { view: inChannel(GEN), initial: picked }));
        expect(state().pending).toBe('m-1');
        render(React.createElement(Flow, { view: inChannel('other-chan', S2), initial: picked }));
        expect(state()).toMatchObject({ pending: 'none', mode: 'none', chip: null });
        render(React.createElement(Flow, { view: inChannel(GEN), initial: picked }));
        expect(state().pending).toBe('none');
    });

    it('a DM or Home cancels it', () => {
        render(React.createElement(Flow, { view: inChannel(GEN), initial: picked }));
        render(React.createElement(Flow, { view: { tab: 'dms', serverId: S1, channelId: null, channelServerId: null, dmOpen: true }, initial: picked }));
        expect(state().pending).toBe('none');
    });

    it("the chip's Cancel drops it", () => {
        render(React.createElement(Flow, { view: inChannel(GEN), initial: picked }));
        const cancel = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Cancel'))!;
        act(() => { cancel.click(); });
        expect(state()).toMatchObject({ pending: 'none', chip: null });
    });
});

describe('CrossReplyChip', () => {
    const r: PendingReply = { serverId: S1, channelId: ANN, messageId: 'm-1', authorName: 'mira', snippet: 'Server maintenance tonight' };
    it('says where it is going; the channel name jumps back to the original; Cancel is a reachable button', () => {
        const onJump = vi.fn(), onCancel = vi.fn();
        render(React.createElement(CrossReplyChip, { reply: r, channelName: '#announcements', canSendHere: true, onCancel, onJumpToSource: onJump }));
        const chip = q('[data-testid="cross-reply-chip"]')!;
        expect(chip.getAttribute('aria-label')).toBe('Replying to @mira in #announcements');
        act(() => { q('[data-testid="cross-reply-chip-source"]')!.click(); });
        expect(onJump).toHaveBeenCalledTimes(1);
        const cancel = [...chip.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Cancel reply (Esc)')!;
        expect(cancel).toBeTruthy();
        act(() => { cancel.click(); });
        expect(onCancel).toHaveBeenCalledTimes(1);
    });
    it('in a channel the user cannot post in, it says what to do next', () => {
        render(React.createElement(CrossReplyChip, { reply: r, channelName: '#announcements', canSendHere: false, onCancel: vi.fn(), onJumpToSource: vi.fn() }));
        expect(q('[data-testid="cross-reply-chip"]')!.textContent).toContain('Open a channel you can post in to send it.');
    });
});
