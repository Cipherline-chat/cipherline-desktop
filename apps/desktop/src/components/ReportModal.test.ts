// @vitest-environment jsdom
/** Report dialog: house frame, submit gated on a reason, posts once, shows the sent state. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

Element.prototype.scrollIntoView = function scrollIntoView() {};
const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...a: unknown[]) => post(...a) } }));

const { ReportModal } = await import('./ReportModal');

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    vi.useFakeTimers();
    post.mockReset();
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

async function mount(initialSnippet?: string) {
    const onClose = vi.fn();
    await act(async () => {
        root.render(React.createElement(ReportModal, { targetUserId: 'u-1', targetUsername: 'Mira', token: 't', onClose, initialSnippet }));
    });
    await act(async () => { vi.advanceTimersByTime(80); });
    return { onClose };
}
async function subject(label: string) {
    const r = [...document.querySelectorAll('[data-testid="report-subject"] [role="radio"]')].find(b => b.textContent?.includes(label)) as HTMLButtonElement;
    await act(async () => { r.click(); });
}
async function reason(label: string) {
    await act(async () => { (document.querySelector('button.selt') as HTMLButtonElement).click(); });
    const opt = [...document.querySelectorAll('[role="option"]')].find(o => o.textContent?.includes(label)) as HTMLButtonElement;
    await act(async () => { opt.click(); });
    await act(async () => { vi.advanceTimersByTime(400); });
}
const footBtn = (t: string) => [...document.querySelectorAll('.dlg-foot-actions button')].find(b => b.textContent?.trim() === t) as HTMLButtonElement | undefined;

describe('ReportModal', () => {
    it('uses the house frame: danger tile, title naming the person, Cancel + danger Submit', async () => {
        await mount();
        expect(document.querySelector('.dlg-title')?.textContent).toBe('Report Mira');
        expect(document.querySelector('.dlg-head-icon--danger')).not.toBeNull();
        expect([...document.querySelectorAll('.dlg-foot-actions button')].map(b => b.textContent?.trim())).toEqual(['Cancel', 'Submit report']);
    });

    it('shows ONE short privacy line (the false-report warning), not the two long notes, and no raw checkbox inputs', async () => {
        await mount();
        const notes = [...document.querySelectorAll('.dlg-note')].filter(n => n.getAttribute('data-testid') !== 'report-message-tip');
        expect(notes).toHaveLength(1);
        expect(notes[0].textContent).toMatch(/False reports/);
        expect((notes[0].textContent ?? '').length).toBeLessThan(100);
        expect(document.querySelector('input[type="checkbox"]')).toBeNull();
    });

    // Owner 2026-12-05: a report about something a person SENT must be made on the message.
    it('an account report first asks what it is about; "something they sent" files nothing and points at Report Message', async () => {
        await mount();
        expect(document.querySelector('[data-testid="report-subject"]')).not.toBeNull();
        expect(document.querySelector('button.selt')).toBeNull(); // no reason picker until it is answered
        expect(footBtn('Submit report')!.disabled).toBe(true);
        await subject('Something they sent');
        const tip = document.querySelector('[data-testid="report-message-tip"]');
        expect(tip?.textContent).toMatch(/Report Message/);
        expect(tip?.textContent).toMatch(/Only the messages you pick are shared/);
        expect(footBtn('Submit report')).toBeUndefined();
        expect(document.querySelector('button.selt')).toBeNull();
        expect(document.querySelector('#report-snippet')).toBeNull();
        await act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
        expect(post).not.toHaveBeenCalled();
        expect(footBtn('Got it')).toBeDefined();
    });

    it('"their profile" opens the form, and it needs a description (or an excerpt / screenshot) before it can be sent', async () => {
        await mount();
        await subject('Their profile');
        await reason('Impersonation');
        expect(footBtn('Submit report')!.disabled).toBe(true);
        const ta = document.querySelector('#report-description') as HTMLTextAreaElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        await act(async () => { setter.call(ta, 'Says they work for Cipherline'); ta.dispatchEvent(new Event('input', { bubbles: true })); });
        expect(footBtn('Submit report')!.disabled).toBe(false);
    });

    it('"something else" keeps every reason, child safety included, for a call or a message that is gone', async () => {
        await mount('threatening text');
        await subject('Something else');
        await reason('Child sexual abuse');
        expect(footBtn('Submit report')!.disabled).toBe(false); // the pre-filled excerpt counts as detail
    });

    it('a message report goes straight to the form (no "what is this about" question)', async () => {
        await act(async () => {
            root.render(React.createElement(ReportModal, { targetUserId: 'u-1', targetUsername: 'Mira', token: 't', onClose: () => {}, message: { content: { type: 'text', text: 'hi' }, franking: null, sender_user_id: 'u-1' } } as never));
        });
        await act(async () => { vi.advanceTimersByTime(80); });
        expect(document.querySelector('[data-testid="report-subject"]')).toBeNull();
        expect(document.querySelector('button.selt')).not.toBeNull();
    });

    it('Cancel closes after the exit animation without posting', async () => {
        const { onClose } = await mount();
        await act(async () => { footBtn('Cancel')!.click(); });
        await act(async () => { vi.advanceTimersByTime(400); });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(post).not.toHaveBeenCalled();
    });
});
