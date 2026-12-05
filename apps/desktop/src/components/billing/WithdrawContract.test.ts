// @vitest-environment jsdom
/**
 * "Withdraw from contract" (EEA/UK, Terms §7.7). The server decides and moves
 * the money; this pins the client side: nothing is sent until the customer
 * confirms, one POST per confirm, the refund is reported, errors are shown.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...a: unknown[]) => post(...a) } }));
vi.mock('../cl', () => ({
    ClButton: (p: { children: React.ReactNode; onClick?: () => void; disabled?: boolean; loading?: boolean }) =>
        React.createElement('button', { onClick: p.onClick, disabled: p.disabled || p.loading }, p.children),
}));
vi.mock('../../constants', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../constants')>()),
    API_BASE: 'http://api/v1',
}));

import { WithdrawContract } from './WithdrawContract';

let root: Root | null = null;
let host: HTMLElement;
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
const text = () => document.body.textContent ?? '';
const click = async (label: RegExp) => {
    const b = Array.from(document.body.querySelectorAll('button')).find((x) => label.test(x.textContent ?? ''));
    if (!b) throw new Error(`no button ${label}`);
    await act(async () => { b.click(); });
    await flush();
};
const onWithdrawn = vi.fn();
const mount = async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
        root!.render(React.createElement(WithdrawContract, { until: '2027-01-15T23:59:59.999Z', token: 'jwt', onWithdrawn }));
    });
    await flush();
};

beforeEach(() => { post.mockReset(); onWithdrawn.mockReset(); });
afterEach(() => { act(() => { root?.unmount(); }); root = null; host?.remove(); });

describe('WithdrawContract', () => {
    it('says until when, and sends NOTHING until the customer confirms', async () => {
        await mount();
        expect(text()).toContain('without giving a reason');
        await click(/^Withdraw from contract$/);
        expect(post).not.toHaveBeenCalled();
        expect(text()).toContain('Pro ends immediately');
        await click(/^Keep Pro$/);
        expect(post).not.toHaveBeenCalled();
    });

    it('confirm: one POST to /billing/withdrawal with the JWT, reports the refund, refreshes status', async () => {
        post.mockResolvedValue({ data: { refunded_minor: 333, currency: 'eur' } });
        await mount();
        await click(/^Withdraw from contract$/);
        await click(/^Withdraw and refund$/);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0][0]).toBe('http://api/v1/billing/withdrawal');
        expect(post.mock.calls[0][2]).toMatchObject({ headers: { Authorization: 'Bearer jwt' } });
        expect(text()).toContain('€3.33');
        expect(onWithdrawn).toHaveBeenCalledTimes(1);
    });

    it('a refusal is shown and nothing is reported as done', async () => {
        post.mockRejectedValue(Object.assign(new Error('x'), {
            response: { data: { message: 'The 14-day withdrawal period for this subscription ended on Jan 15, 2027.' } },
        }));
        await mount();
        await click(/^Withdraw from contract$/);
        await click(/^Withdraw and refund$/);
        expect(text()).toContain('withdrawal period for this subscription ended');
        expect(onWithdrawn).not.toHaveBeenCalled();
    });
});
