// @vitest-environment jsdom
/** A render crash under the router must reach RootErrorBoundary, not react-router's developer page. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { RootErrorBoundary } from './RootErrorBoundary';
import { RouteErrorRethrow } from './RouteErrorRethrow';

vi.mock('../utils/clipboard', () => ({ copyText: async () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const Boom = (): never => { throw new Error('Minified React error #185'); };

afterEach(() => vi.restoreAllMocks());

describe('RouteErrorRethrow', () => {
    it('shows the Cipherline crash screen with a reload button', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const router = createMemoryRouter([{ path: '*', element: React.createElement(Boom), errorElement: React.createElement(RouteErrorRethrow) }]);
        const host = document.body.appendChild(document.createElement('div'));
        const root = createRoot(host);
        await act(async () => {
            root.render(React.createElement(RootErrorBoundary, null, React.createElement(RouterProvider, { router })));
        });
        expect(host.textContent).toContain('Cipherline hit a snag');
        expect(host.textContent).toContain('Reload Cipherline');
        expect(host.textContent).not.toContain('Unexpected Application Error');
        act(() => root.unmount());
        host.remove();
    });
});
