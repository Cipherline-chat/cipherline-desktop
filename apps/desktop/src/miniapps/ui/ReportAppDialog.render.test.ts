// @vitest-environment jsdom
/** "Report this app": the body it sends, the line for each answer of the server, and the note kept on every failure. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
});
const post = vi.hoisted(() => vi.fn());
vi.mock('axios', async (orig) => {
    const real = await orig<typeof import('axios')>();
    return { ...real, default: Object.assign(Object.create(real.default), { post }) };
});

Element.prototype.scrollIntoView = () => {};

import { ReportAppDialog } from './ReportAppDialog';
import { openAppReport } from './reportApp';

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { post.mockReset(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name)!;
const note = () => document.querySelector<HTMLTextAreaElement>('#app-report-note')!;

async function fill(): Promise<void> {
    await act(async () => { root.render(React.createElement(ReportAppDialog, { token: 'tk' })); openAppReport('11111111-1111-1111-1111-111111111111', 'Table Flip'); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Reason"]')!.click(); });
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[role=option]')].find((o) => /Spam/.test(o.textContent ?? ''))!.click(); });
    // ClSelect tells its owner after the picked row's flash.
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note(), 'it posts ads');
        note().dispatchEvent(new Event('input', { bubbles: true }));
    });
}
const refuse = (status: number, code?: string) => post.mockRejectedValue(Object.assign(new Error('x'), { isAxiosError: true, response: { status, data: code ? { code } : {} } }));

describe('ReportAppDialog', () => {
    it('sends the body of a file report and says thank you', async () => {
        post.mockResolvedValue({ data: { ok: true } });
        await fill();
        await act(async () => { button('Send').click(); });
        expect(post.mock.calls[0][0]).toContain('/miniapps/installs/11111111-1111-1111-1111-111111111111/report');
        expect(post.mock.calls[0][1]).toEqual({ report_type: 'spam', description: 'it posts ads' });
        expect(document.body.textContent).toContain('Thank you');
    });

    it.each([
        [409, 'MINIAPP_ALREADY_REPORTED', 'You already reported this app. Our team is looking at it.'],
        [404, 'MINIAPP_NOT_FOUND', 'This app isn\'t here any more.'],
        [410, 'MINIAPP_DISABLED', 'This app has been switched off.'],
        [429, undefined, 'You\'ve sent several reports. Try again in an hour.'],
        [503, 'MIGRATION_PENDING', 'Couldn\'t send your report. Try again later.'],
        [500, undefined, 'Couldn\'t send your report. Try again.'],
    ])('a %i says why and keeps the note', async (status, code, line) => {
        refuse(status, code);
        await fill();
        await act(async () => { button('Send').click(); });
        expect(document.body.textContent).toContain(line);
        expect(note().value).toBe('it posts ads');
        expect(button('Send').disabled).toBe(false);
    });
});
