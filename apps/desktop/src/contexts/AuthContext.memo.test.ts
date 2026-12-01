// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act, memo } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('../utils/secureLocalStore', () => {
    const api = { getItem: () => null, setItem: () => {}, removeItem: () => {}, whenAccountReady: async () => {} };
    return { default: api, secureLocalStore: api };
});

import { AuthProvider, useAuth } from './AuthContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(async () => { await act(async () => { root?.unmount(); }); root = null; });

describe('AuthProvider value', () => {
    it('keeps its identity, and so its consumers still, until auth state changes', async () => {
        const seen: ReturnType<typeof useAuth>[] = [];
        const Consumer = memo(function Consumer() { seen.push(useAuth()); return null; });
        const child = React.createElement(Consumer);
        const tree = () => React.createElement(AuthProvider, null, child);

        root = createRoot(document.createElement('div'));
        await act(async () => { root!.render(tree()); });
        const settled = seen.length;
        const before = seen[settled - 1];

        // A re-render from above with nothing changed in the context.
        await act(async () => { root!.render(tree()); });
        await act(async () => { root!.render(tree()); });
        expect(seen.length).toBe(settled);

        // A real state change still reaches the consumer; the actions stay stable.
        await act(async () => { before.logout('bye'); });
        const after = seen[seen.length - 1];
        expect(seen.length).toBe(settled + 1);
        expect(after.logoutReason).toBe('bye');
        for (const k of ['login', 'logout', 'refreshAccessToken', 'refreshProfile', 'updateTokens', 'clearLogoutReason'] as const) {
            expect(after[k]).toBe(before[k]);
        }
    });
});
