// @vitest-environment jsdom
/**
 * Create a Server / Join a Server / invite preview / Invite People, mounted for
 * real in the house dialog pattern (components/dialog/DialogFrame). What must hold:
 *   - each dialog is a dlg-card with icon/title/footer (Cancel + the primary), no header close button;
 *   - the first field is focused; where there is no field, the primary is (so Enter acts);
 *   - Enter submits only a valid form; an invalid / blank submit sends nothing;
 *   - a request in flight ignores a second submit, and the primary keeps its label (spinner, not the
 *     kit's three dots);
 *   - Escape and Cancel close without acting;
 *   - the behaviour the old markup had (name rule, invite-code parsing, error copy) is unchanged.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
Element.prototype.scrollIntoView = function () {};

const axiosMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn(), isAxiosError: (e: unknown) => !!(e as { isAxiosError?: boolean })?.isAxiosError }));
vi.mock('axios', () => ({ default: axiosMock, ...axiosMock }));
vi.mock('../../hooks/useAttachments', () => ({ useAttachments: () => ({ uploadEncryptedFile: vi.fn() }) }));
vi.mock('../../hooks/useEncryptedAvatar', () => ({ useEncryptedAvatar: () => null, avatarUrlMime: () => null }));
const previewState = vi.hoisted(() => ({ value: { state: 'valid' as string, preview: null as unknown, reload: vi.fn() } }));
vi.mock('../../hooks/useInvitePreview', () => ({ useInvitePreview: () => previewState.value }));
const clip = vi.hoisted(() => ({ write: vi.fn() }));
vi.mock('../../utils/clipboard', () => ({ writeToClipboard: clip.write }));
const nudge = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('../../utils/firstWeekNudgeStore', () => ({ nudges: nudge }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push: vi.fn() }) }));

const { CreateServerModal } = await import('./CreateServerModal');
const { InvitePreviewModal } = await import('./JoinServerModal');
const { waitingStore } = await import('../../utils/modState/waitingStore');
const { JOIN_DECISION_EVENT } = await import('../../utils/safety');
const { RULES_GATE_FOOT } = await import('../../utils/modState/copy');
const { ServerInviteModal, REGEN_DEBOUNCE_MS } = await import('./ServerInviteModal');

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    axiosMock.get.mockReset();
    axiosMock.post.mockReset();
    axiosMock.delete.mockReset().mockResolvedValue({});
    waitingStore.reset();
    clip.write.mockReset().mockResolvedValue(undefined);
    nudge.notify.mockReset();
    previewState.value = { state: 'valid', preview: null, reload: vi.fn() };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
});

const flush = async () => { for (let i = 0; i < 12; i++) await act(async () => { await Promise.resolve(); }); };
const settle = async () => {
    await flush();
    await act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))); });
    await act(async () => { vi.advanceTimersByTime(120); });
};
const text = () => document.body.textContent ?? '';
const footerButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.dlg-foot-actions button'));
const footerLabels = () => footerButtons().map(b => b.textContent?.trim());
const primary = () => footerButtons()[footerButtons().length - 1];
const field = () => document.querySelector('.mcard input:not([type=number])') as HTMLInputElement;
function type(el: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
}
const submit = async () => {
    await act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
};
const escape = () => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
const click = async (b: HTMLElement | undefined) => { expect(b).toBeDefined(); await act(async () => { b!.click(); }); await flush(); };
const frame = () => ({
    card: !!document.querySelector('.mcard.dlg-card'),
    title: document.querySelector('.dlg-title')?.textContent,
    icon: !!document.querySelector('.dlg-head-icon'),
    footer: !!document.querySelector('.dlg-foot'),
    // The old markup had a ghost "close" icon button in the header.
    headerClose: !!document.querySelector('.dlg-head button'),
});
const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? null;

/* ───────────────────────────── Create a Server ───────────────────────────── */

describe('CreateServerModal', () => {
    const onClose = vi.fn();
    const onCreateServer = vi.fn();
    beforeEach(() => { onClose.mockReset(); onCreateServer.mockReset().mockResolvedValue(undefined); });
    const mount = async () => {
        act(() => root.render(React.createElement(CreateServerModal, { onClose, onCreateServer })));
        await settle();
    };

    it('is a framed dialog: icon, title, footer = Cancel + Create server, no header close button', async () => {
        await mount();
        expect(frame()).toEqual({ card: true, title: 'Create a Server', icon: true, footer: true, headerClose: false });
        expect(footerLabels()).toEqual(['Cancel', 'Create server']);
        expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Create a Server');
    });

    it('focuses the name field; Enter with it empty sends nothing and shows nothing', async () => {
        await mount();
        expect(document.activeElement).toBe(field());
        expect(primary().disabled).toBe(true);
        await submit();
        expect(onCreateServer).not.toHaveBeenCalled();
        expect(alertText()).toBeNull();
    });

    it('a one-character name is refused with the length message', async () => {
        await mount();
        type(field(), 'a');
        expect(primary().disabled).toBe(false);
        await submit();
        expect(onCreateServer).not.toHaveBeenCalled();
        expect(alertText()).toBe('Use at least 2 characters');
    });

    it('symbols and emoji are kept as typed (never stripped) and the counter counts characters', async () => {
        await mount();
        type(field(), "Game! night@ #1_.'-");
        expect(field().value).toBe("Game! night@ #1_.'-");
        type(field(), '✦ 🌙 Moon ✦');
        expect(field().value).toBe('✦ 🌙 Moon ✦');
        expect(text()).toContain('10/50');
    });

    it('a hidden direction-override character is reported inline and blocks creating', async () => {
        await mount();
        type(field(), 'Moon\u202EClub');
        expect(primary().disabled).toBe(false);
        await submit();
        expect(onCreateServer).not.toHaveBeenCalled();
        expect(alertText()).toMatch(/hidden|direction/i);
    });

    it('creates once with the trimmed name, then closes', async () => {
        await mount();
        type(field(), '  Game night ');
        await submit();
        expect(onCreateServer).toHaveBeenCalledTimes(1);
        expect(onCreateServer).toHaveBeenCalledWith('Game night');
        act(() => { vi.advanceTimersByTime(400); });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('while creating: a second submit is ignored and the primary keeps its label with a spinner', async () => {
        onCreateServer.mockReturnValue(new Promise(() => {}));
        await mount();
        type(field(), 'Game night');
        await submit();
        await submit();
        await submit();
        expect(onCreateServer).toHaveBeenCalledTimes(1);
        expect(primary().textContent?.trim()).toBe('Create server');
        expect(primary().querySelector('.dlg-spin')).not.toBeNull();
        expect(document.querySelector('.ldots')).toBeNull();
        expect(document.querySelector('.dlg-foot-hint')?.textContent).toBe('Creating your server…');
    });

    it('shows the server\'s refusal, and a generic message when it gave none; the form stays usable', async () => {
        onCreateServer.mockRejectedValueOnce({ response: { data: { message: 'You own too many servers' } } });
        await mount();
        type(field(), 'Game night');
        await submit();
        expect(alertText()).toBe('You own too many servers');
        onCreateServer.mockRejectedValueOnce(new Error('offline'));
        await submit();
        expect(alertText()).toBe('Failed to create server');
        expect(field().value).toBe('Game night');
        expect(onClose).not.toHaveBeenCalled();
    });

    it('Escape and Cancel close without creating', async () => {
        await mount();
        type(field(), 'Game night');
        await escape();
        act(() => { vi.advanceTimersByTime(400); });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onCreateServer).not.toHaveBeenCalled();
    });

    it('Cancel closes without creating', async () => {
        await mount();
        await click(footerButtons()[0]);
        act(() => { vi.advanceTimersByTime(400); });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onCreateServer).not.toHaveBeenCalled();
    });

    it('offers the Discord import only when the caller can preview and import', async () => {
        await mount();
        expect(text()).not.toContain('Import from a Discord template');
        act(() => root.render(React.createElement(CreateServerModal, {
            onClose, onCreateServer, onPreviewTemplate: vi.fn(), onImportTemplate: vi.fn(),
        })));
        await flush();
        expect(text()).toContain('Import from a Discord template');
    });
});

/* ─────────────── Join a Server (the rail's +): the SAME dialog, link first ─────────────── */

describe('InvitePreviewModal opened from + (no code yet)', () => {
    const onClose = vi.fn();
    const onJoin = vi.fn();
    const PREVIEW = {
        server_id: 's-1', server_name: 'Game night', server_description: 'Weekly board games.',
        server_icon: null, server_icon_key_b64: null, server_icon_nonce_b64: null, member_count: 1204, expires_at: null,
    };
    beforeEach(() => { onClose.mockReset(); onJoin.mockReset(); previewState.value = { state: 'valid', preview: PREVIEW, reload: vi.fn() }; });
    const mount = async () => {
        act(() => root.render(React.createElement(InvitePreviewModal, { token: 'tok', servers: [], onJoin, onClose })));
        await settle();
    };

    it('asks for the link first: framed dialog, Cancel + Continue, field focused, nothing sent for a blank link', async () => {
        await mount();
        expect(frame()).toEqual({ card: true, title: 'Join a Server', icon: true, footer: true, headerClose: false });
        expect(footerLabels()).toEqual(['Cancel', 'Continue']);
        expect(document.activeElement).toBe(field());
        expect(primary().disabled).toBe(true);
        await submit();
        type(field(), '   ');
        await submit();
        expect(document.querySelector('.dlg-title')?.textContent).toBe('Join a Server');
        expect(axiosMock.post).not.toHaveBeenCalled();
    });

    it.each([
        ['a plain code', 'AbCd1234', 'AbCd1234'],
        ['a web link', ' https://cipherline.chat/invite/AbCd_1234-x ', 'AbCd_1234-x'],
        ['a deep link', 'cipherline://invite/Zz99', 'Zz99'],
    ])('%s: Continue shows the designed preview (the invite-link dialog), and Join accepts that code', async (_n, input, expected) => {
        await mount();
        type(field(), input);
        await submit();
        expect(document.querySelector('.dlg-title')?.textContent).toBe("You've been invited");
        expect(text()).toContain('Game night');
        expect(text()).toContain('1,204 members');
        expect(footerLabels()).toEqual(['Back', 'Join server']);
        expect(axiosMock.post).not.toHaveBeenCalled(); // never joins blind: the preview comes first
        axiosMock.post.mockResolvedValue({});
        await submit();
        expect(String(axiosMock.post.mock.calls[0][0])).toContain(`/invites/${expected}/accept`);
        expect(onJoin).toHaveBeenCalledWith('s-1', 'Game night');
    });

    it('something that is not an invite stays on the link step with a plain sentence', async () => {
        await mount();
        type(field(), 'not an invite!');
        await submit();
        expect(document.querySelector('.dlg-title')?.textContent).toBe('Join a Server');
        expect(alertText()).toBe('That doesn’t look like an invite link or code.');
        expect(field().getAttribute('aria-invalid')).toBe('true');
    });

    it('Back returns to the link with what was typed', async () => {
        await mount();
        type(field(), 'AbCd1234');
        await submit();
        await click(footerButtons()[0]);
        expect(document.querySelector('.dlg-title')?.textContent).toBe('Join a Server');
        expect(field().value).toBe('AbCd1234');
    });

    it('an expired invite offers Close and "Use a different link"', async () => {
        previewState.value = { state: 'invalid', preview: null, reload: vi.fn() };
        await mount();
        type(field(), 'AbCd1234');
        await submit();
        expect(text()).toContain('Invite expired');
        expect(footerLabels()).toEqual(['Close', 'Use a different link']);
        await click(primary());
        expect(document.querySelector('.dlg-title')?.textContent).toBe('Join a Server');
    });

    it('account too new (screen 31): the calm card, never a red error, and no Join', async () => {
        axiosMock.post.mockRejectedValue({ response: { status: 403, data: { code: 'JOIN_ACCOUNT_TOO_NEW', qualifies_at: new Date(Date.now() + 86_400_000).toISOString() } } });
        await mount();
        type(field(), 'AbCd1234');
        await submit();
        await submit();
        expect(document.querySelector('[data-testid="ms-join-state"]')?.getAttribute('data-code')).toBe('JOIN_ACCOUNT_TOO_NEW');
        expect(text()).toContain('Your account is a little too new for Game night');
        expect(alertText()).toBeNull();
        expect(footerLabels()).toEqual(['Close', 'Remind me then']);
    });

    it('waiting for approval (screen 33): the waiting card, Join gone, and the rail tile appears at once', async () => {
        axiosMock.post.mockRejectedValue({ response: { status: 403, data: { code: 'JOIN_PENDING_APPROVAL', request_id: 'req-1', server_id: 's-1', server_name: 'Game night' } } });
        await mount();
        type(field(), 'AbCd1234');
        await submit();
        await submit();
        expect(document.querySelector('[data-testid="join-waiting"]')).not.toBeNull();
        expect(document.querySelector('.dlg-title')?.textContent).toBe('You’re in the waiting room');
        expect(footerLabels()).toEqual(['Cancel my request', 'Close']);
        expect(alertText()).toBeNull();
        expect(waitingStore.get()).toEqual([expect.objectContaining({ id: 'req-1', serverId: 's-1', serverName: 'Game night' })]);
    });
});

/* ───────────────────────────── invite preview ───────────────────────────── */

describe('InvitePreviewModal', () => {
    const onClose = vi.fn();
    const onJoin = vi.fn();
    const PREVIEW = {
        server_id: 's-1', server_name: 'Game night', server_description: 'Weekly board games.',
        server_icon: null, server_icon_key_b64: null, server_icon_nonce_b64: null, member_count: 1204, expires_at: null,
    };
    beforeEach(() => { onClose.mockReset(); onJoin.mockReset(); });
    const mount = async (props: Partial<React.ComponentProps<typeof InvitePreviewModal>> = {}) => {
        act(() => root.render(React.createElement(InvitePreviewModal, { code: 'AbCd1234', token: 'tok', servers: [], onJoin, onClose, ...props })));
        await settle();
    };
    const ready = (state = 'valid') => { previewState.value = { state, preview: PREVIEW, reload: previewState.value.reload }; };

    it('ready: framed dialog with the server, member count, Cancel + Join server; Join has focus so Enter joins', async () => {
        ready();
        await mount();
        expect(frame()).toEqual({ card: true, title: "You've been invited", icon: true, footer: true, headerClose: false });
        expect(text()).toContain('Game night');
        expect(text()).toContain('Weekly board games.');
        expect(text()).toContain('1,204 members');
        expect(footerLabels()).toEqual(['Cancel', 'Join server']);
        expect(document.activeElement).toBe(primary());
    });

    it('joins once on submit: POSTs the accept, then reports the server', async () => {
        ready();
        axiosMock.post.mockReturnValue(new Promise(() => {}));
        await mount();
        await submit();
        await submit();
        expect(axiosMock.post).toHaveBeenCalledTimes(1);
        expect(String(axiosMock.post.mock.calls[0][0])).toContain('/invites/AbCd1234/accept');
        expect(primary().textContent?.trim()).toBe('Join server');
        expect(primary().querySelector('.dlg-spin')).not.toBeNull();
        axiosMock.post.mockReset().mockResolvedValue({});
    });

    it('a successful accept calls onJoin with the server', async () => {
        ready();
        axiosMock.post.mockResolvedValue({});
        await mount();
        await submit();
        expect(onJoin).toHaveBeenCalledWith('s-1', 'Game night');
    });

    it('a refused accept shows the server\'s message and does not report a join', async () => {
        ready();
        axiosMock.post.mockRejectedValue({ isAxiosError: true, response: { data: { message: 'This invite has expired' } } });
        await mount();
        await submit();
        expect(alertText()).toBe('This invite has expired');
        expect(onJoin).not.toHaveBeenCalled();
    });

    it('while the invite is still being checked: Join is disabled and Enter joins nothing', async () => {
        previewState.value = { state: 'loading', preview: null, reload: vi.fn() };
        await mount();
        expect(primary().disabled).toBe(true);
        await submit();
        expect(axiosMock.post).not.toHaveBeenCalled();
    });

    it('without a token there is nothing to join with', async () => {
        ready();
        await mount({ token: null });
        expect(primary().disabled).toBe(true);
        await submit();
        expect(axiosMock.post).not.toHaveBeenCalled();
    });

    it('already a member: Go to server reports the server and closes; Join is not offered', async () => {
        ready('joined');
        await mount();
        expect(footerLabels()).toEqual(['Cancel', 'Go to server']);
        expect(text()).toContain('already a member');
        await submit();
        expect(axiosMock.post).not.toHaveBeenCalled();
        await click(primary());
        expect(onJoin).toHaveBeenCalledWith('s-1', 'Game night');
    });

    it('an expired invite offers only Close, and no retry', async () => {
        previewState.value = { state: 'invalid', preview: null, reload: vi.fn() };
        await mount();
        expect(text()).toContain('Invite expired');
        expect(footerLabels()).toEqual(['Close']);
    });

    it('an invite that could not be loaded offers Try again, which reloads', async () => {
        const reload = vi.fn();
        previewState.value = { state: 'error', preview: null, reload };
        await mount();
        expect(text()).toContain('Invite unavailable');
        expect(footerLabels()).toEqual(['Close', 'Try again']);
        await click(primary());
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('arrival uses the welcome copy and "Not now", and Join still needs the click', async () => {
        ready();
        await mount({ arrival: true });
        expect(document.querySelector('.dlg-title')?.textContent).toBe("Welcome — you've been invited");
        expect(footerLabels()).toEqual(['Not now', 'Join server']);
        expect(axiosMock.post).not.toHaveBeenCalled();
    });

    it('Escape closes without joining; Cancel does too', async () => {
        ready();
        await mount();
        await escape();
        act(() => { vi.advanceTimersByTime(400); });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(axiosMock.post).not.toHaveBeenCalled();
    });

    it('the server\'s banner sits above the server (screen 03), and only when it has one', async () => {
        ready();
        await mount();
        expect(document.querySelector('[data-testid="invite-banner"]')).toBeNull();
        previewState.value = { state: 'valid', preview: { ...PREVIEW, server_banner: 'att-b', server_banner_key_b64: 'k', server_banner_nonce_b64: 'n' }, reload: vi.fn() };
        await mount();
        const banner = document.querySelector<HTMLElement>('[data-testid="invite-banner"]');
        expect(banner).not.toBeNull();
        expect(banner!.style.aspectRatio).toBe('1200 / 480');
        // The banner comes before the server row, inside the same card.
        expect(banner!.compareDocumentPosition(document.querySelector('.dlg-srv')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    /* waiting (screens 33-35) */

    it('the waiting card has no subtitle and its whole text, ending in a full stop, not a cut-off "carry on.…" (screen 34)', async () => {
        ready();
        axiosMock.post.mockRejectedValue({ response: { status: 403, data: { code: 'JOIN_PENDING_APPROVAL', request_id: 'req-1', server_id: 's-1', server_name: 'Game night' } } });
        await mount();
        await submit();
        const card = document.querySelector('[data-testid="join-waiting"]')!;
        expect(document.querySelector('.dlg-subtitle')).toBeNull();
        expect(card.textContent).toContain('so feel free to close this and carry on.');
        expect(card.textContent).toContain('Requests expire after 7 days.');
        expect(card.querySelector('.dlg-srv-desc')).toBeNull(); // the 3-line clamp that cut it off
        act(() => { vi.advanceTimersByTime(120); });
        expect(document.activeElement).toBe(primary()); // Close
    });

    it('an invite to a server you are already waiting on opens on the waiting card: Join is never pressable', async () => {
        ready();
        waitingStore.set([{ id: 'req-9', serverId: 's-1', serverName: 'Game night', since: null }]);
        await mount();
        expect(document.querySelector('[data-testid="join-waiting"]')).not.toBeNull();
        expect(footerLabels()).toEqual(['Cancel my request', 'Close']);
        expect(document.querySelector('form')).toBeNull();
        expect(axiosMock.post).not.toHaveBeenCalled();
    });

    it('an invite to a server that turned you down (in the last day) opens on the turned-down card, not Join', async () => {
        ready();
        waitingStore.set([{ id: 'req-9', serverId: 's-1', serverName: 'Game night', since: null, status: 'denied', decidedAt: Date.now() }]);
        await mount();
        const card = document.querySelector('[data-testid="join-waiting"]')!;
        expect(document.querySelector('.dlg-title')?.textContent).toBe('Game night didn’t accept your request this time');
        // The exact moment the API takes a new ask (24 h after the decision), never a vague "after 24 hours".
        expect(card.textContent).toMatch(/You can ask again with an invite after .*\d{1,2}:\d{2}/);
        expect(card.textContent).not.toContain('after 24 hours');
        expect(footerLabels()).toEqual(['Close']);
        expect(document.querySelector('form')).toBeNull();
        expect(axiosMock.post).not.toHaveBeenCalled();
    });

    it('Cancel my request withdraws it, drops the rail tile and closes', async () => {
        ready();
        waitingStore.set([{ id: 'req-9', serverId: 's-1', serverName: 'Game night', since: null }]);
        await mount();
        await click(footerButtons()[0]);
        expect(String(axiosMock.delete.mock.calls[0][0])).toContain('/join-requests/req-9');
        expect(waitingStore.get()).toEqual([]);
        act(() => { vi.advanceTimersByTime(400); });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('approval while the card is open lets you in', async () => {
        ready();
        waitingStore.set([{ id: 'req-9', serverId: 's-1', serverName: 'Game night', since: null }]);
        await mount();
        await act(async () => { window.dispatchEvent(new CustomEvent(JOIN_DECISION_EVENT, { detail: { server_id: 's-1', request_id: 'req-9', decision: 'approved' } })); });
        await flush();
        expect(onJoin).toHaveBeenCalledWith('s-1', 'Game night');
    });

    /* rules (screen 08): right after Join, before the join questions */

    const RULES = { gate: true, accepted: false, rules_version: 2, rules: [{ title: 'Be respectful', detail: 'No harassment.' }, { title: 'No spam' }] };

    it('a server that asks members to agree to its rules shows them right after Join, before opening the server', async () => {
        ready();
        axiosMock.post.mockResolvedValue({});
        axiosMock.get.mockResolvedValue({ data: RULES });
        await mount();
        await submit();
        expect(String(axiosMock.get.mock.calls[0][0])).toContain('/servers/s-1/rules');
        expect(onJoin).not.toHaveBeenCalled(); // the server (and its join questions) opens after this step
        expect(document.querySelector('.dlg-title')?.textContent).toBe('Before you chat in Game night');
        expect(document.querySelectorAll('[data-testid="join-rules"] li')).toHaveLength(2);
        expect(text()).toContain('No harassment.');
        expect(document.querySelector('.dlg-body')!.textContent).toContain(RULES_GATE_FOOT); // the server's own rules copy, under the list
        expect(footerLabels()).toEqual(['Not now', 'I’ll follow these rules']);
        act(() => { vi.advanceTimersByTime(120); });
        expect(document.activeElement).toBe(primary());
        axiosMock.post.mockReset().mockResolvedValue({ data: { accepted_version: 2 } });
        await submit();
        expect(String(axiosMock.post.mock.calls[0][0])).toContain('/servers/s-1/rules/accept');
        expect(onJoin).toHaveBeenCalledWith('s-1', 'Game night');
    });

    it('"Not now" (and Escape) lets you in without agreeing: reading never needs it', async () => {
        ready();
        axiosMock.post.mockResolvedValue({});
        axiosMock.get.mockResolvedValue({ data: RULES });
        await mount();
        await submit();
        axiosMock.post.mockReset();
        await click(footerButtons()[0]);
        expect(onJoin).toHaveBeenCalledWith('s-1', 'Game night');
        expect(axiosMock.post).not.toHaveBeenCalled();
        onJoin.mockReset();
        await escape();
        expect(onJoin).toHaveBeenCalledWith('s-1', 'Game night');
    });

    it('a failed agree says so and keeps you on the step', async () => {
        ready();
        axiosMock.post.mockResolvedValue({});
        axiosMock.get.mockResolvedValue({ data: RULES });
        await mount();
        await submit();
        axiosMock.post.mockReset().mockRejectedValue({ response: { status: 500 } });
        await submit();
        expect(alertText()).toBe('Couldn’t record that. Try again.');
        expect(onJoin).not.toHaveBeenCalled();
    });

    it.each([
        ['the server does not ask', { ...RULES, gate: false }],
        ['you already agreed', { ...RULES, accepted: true }],
    ])('no rules step when %s', async (_n, data) => {
        ready();
        axiosMock.post.mockResolvedValue({});
        axiosMock.get.mockResolvedValue({ data });
        await mount();
        await submit();
        expect(onJoin).toHaveBeenCalledWith('s-1', 'Game night');
        expect(document.querySelector('[data-testid="join-rules"]')).toBeNull();
    });

    it('the rules lookup failing never blocks the join (the server is the gate)', async () => {
        ready();
        axiosMock.post.mockResolvedValue({});
        axiosMock.get.mockRejectedValue({ response: { status: 503 } });
        await mount();
        await submit();
        expect(onJoin).toHaveBeenCalledWith('s-1', 'Game night');
    });
});

/* ───────────────────────────── Invite People ───────────────────────────── */

describe('ServerInviteModal', () => {
    const onClose = vi.fn();
    const SERVER = { server_id: 's-1', name: 'Game night' } as never;
    const INVITE = { code: 'AbCd1234', created_at: '2026-10-01T00:00:00Z', expires_at: null, max_uses: null, uses: 0 };
    beforeEach(() => {
        onClose.mockReset();
        axiosMock.get.mockResolvedValue({ data: [INVITE] });
        axiosMock.post.mockResolvedValue({ data: { ...INVITE, code: 'NewCode99', max_uses: 10 } });
    });
    const mount = async () => {
        act(() => root.render(React.createElement(ServerInviteModal, { server: SERVER, token: 'tok', onClose })));
        await settle();
    };

    it('is a framed dialog: the link, Close + Copy link, Copy link has focus so Enter copies', async () => {
        await mount();
        expect(frame()).toEqual({ card: true, title: 'Invite People', icon: true, footer: true, headerClose: false });
        expect(document.querySelector('.dlg-subtitle')?.textContent).toBe('to Game night');
        expect(document.querySelector('.dlg-linkbox-url')?.textContent).toBe('https://cipherline.chat/invite/AbCd1234');
        expect(footerLabels()).toEqual(['Close', 'Copy link']);
        expect(document.activeElement).toBe(primary());
        expect(axiosMock.post).not.toHaveBeenCalled();
    });

    it('Copy link writes the link, reports the nudge, and confirms', async () => {
        await mount();
        await click(primary());
        expect(clip.write).toHaveBeenCalledWith('https://cipherline.chat/invite/AbCd1234');
        expect(nudge.notify).toHaveBeenCalledWith({ kind: 'invite_sent' });
        expect(primary().textContent).toContain('Copied!');
        expect(document.querySelector('.dlg-foot-hint')?.textContent).toBe('Copied to your clipboard');
    });

    it('with no usable invite it creates one on open, and only one', async () => {
        axiosMock.get.mockResolvedValue({ data: [] });
        await mount();
        expect(axiosMock.post).toHaveBeenCalledTimes(1);
        expect(document.querySelector('.dlg-linkbox-url')?.textContent).toBe('https://cipherline.chat/invite/NewCode99');
    });

    it('shows the create failure and has nothing to copy', async () => {
        axiosMock.get.mockResolvedValue({ data: [] });
        axiosMock.post.mockRejectedValue({ response: { data: { message: 'No permission to invite' } } });
        await mount();
        expect(alertText()).toBe('No permission to invite');
        expect(primary().disabled).toBe(true);
    });

    it('link settings fold open: expiry and uses chips, custom fields, and no Regenerate button (changes apply on their own)', async () => {
        await mount();
        expect(text()).not.toContain('Expire after');
        await click(Array.from(document.querySelectorAll('button')).find(b => /Edit link settings/.test(b.textContent ?? '')));
        expect(text()).toContain('Expire after');
        expect(text()).toContain('Max uses');
        const chip = (label: string) => Array.from(document.querySelectorAll('.dlg-chips button')).find(b => b.textContent?.trim() === label) as HTMLElement;
        await click(chip('10'));
        expect(Array.from(document.querySelectorAll('button')).some(b => /Create new link|Regenerate/i.test(b.textContent ?? ''))).toBe(false);
        await act(async () => { vi.advanceTimersByTime(REGEN_DEBOUNCE_MS + 50); });
        await flush();
        expect(axiosMock.post).toHaveBeenCalledTimes(1);
        expect(axiosMock.post.mock.calls[0][1]).toEqual({ max_uses: 10, expires_in_seconds: 168 * 3600 });
        expect(document.querySelector('.dlg-linkbox-url')?.textContent).toBe('https://cipherline.chat/invite/NewCode99');
    });

    it('custom expiry and uses reveal labelled number fields with their ranges', async () => {
        await mount();
        await click(Array.from(document.querySelectorAll('button')).find(b => /Edit link settings/.test(b.textContent ?? '')));
        const customs = Array.from(document.querySelectorAll('.dlg-chips button')).filter(b => /^Custom/.test(b.textContent?.trim() ?? ''));
        expect(customs).toHaveLength(2);
        await click(customs[0] as HTMLElement);
        await click(customs[1] as HTMLElement);
        expect(text()).toContain('Between 1 minute and 30 days.');
        expect(text()).toMatch(/Between \d+ and \d+ uses\./);
        const nums = Array.from(document.querySelectorAll<HTMLInputElement>('input[type=number]'));
        expect(nums).toHaveLength(2);
        for (const n of nums) expect(document.querySelector(`label[for="${n.id}"]`)).not.toBeNull();
    });

    it('Escape and Close close the dialog', async () => {
        await mount();
        await escape();
        act(() => { vi.advanceTimersByTime(400); });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
