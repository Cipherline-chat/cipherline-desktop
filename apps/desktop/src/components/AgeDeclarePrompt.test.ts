// @vitest-environment jsdom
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

import { AgeDeclarePromptView } from './AgeDeclarePrompt';
import { ageDeclareError } from '../utils/ageDeclare';

describe('ageDeclareError', () => {
    const err = (status: number, code?: string) => ({ response: { status, data: code ? { code } : {} } });
    it('names each server answer from the contract', () => {
        expect(ageDeclareError(err(403, 'AGE_UNDER_13'))).toMatch(/at least 13/);
        expect(ageDeclareError(err(409, 'AGE_CHANGE_NEEDS_SUPPORT'))).toMatch(/support@cipherline.chat/);
        expect(ageDeclareError(err(400))).toMatch(/real date of birth/);
        expect(ageDeclareError(err(429))).toMatch(/Too many tries/);
        expect(ageDeclareError(new Error('net'))).toMatch(/connection/);
    });
});

describe('AgeDeclarePromptView', () => {
    let root: Root; let host: HTMLDivElement;
    beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
    afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });
    const btn = (label: RegExp) => [...document.querySelectorAll('button')].find(b => label.test(b.textContent ?? '')) as HTMLButtonElement | undefined;

    async function mount(dob: string) {
        const onSubmit = vi.fn(); const onLater = vi.fn();
        await act(async () => { root.render(React.createElement(AgeDeclarePromptView, { open: true, busy: false, error: null, dob, onDob: () => {}, onSubmit, onLater })); });
        await act(async () => { await new Promise(r => setTimeout(r, 0)); });
        return { onSubmit, onLater };
    }

    it('says what it keeps, Continue waits for a date, Not now dismisses', async () => {
        const { onLater } = await mount('');
        const text = document.body.textContent ?? '';
        expect(text).toContain('Confirm your date of birth');
        expect(text).toContain('we keep only the month you turn 18');
        expect(btn(/Continue/)?.disabled).toBe(true);
        await act(async () => { btn(/Not now/)!.click(); });
        expect(onLater).toHaveBeenCalledTimes(1);
    });

    it('Continue submits once a date is entered', async () => {
        const { onSubmit } = await mount('1990-05-20');
        expect(btn(/Continue/)?.disabled).toBe(false);
        await act(async () => { btn(/Continue/)!.click(); });
        expect(onSubmit).toHaveBeenCalledTimes(1);
    });
});
