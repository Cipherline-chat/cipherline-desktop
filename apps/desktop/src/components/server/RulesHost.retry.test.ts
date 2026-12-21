// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { LISTS_RETRY_DELAYS_MS, listsRetryDelay } from '../../utils/rules/rulesRetry';
vi.mock('../../utils/secureLocalStore', () => ({
    default: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined, whenAccountReady: async () => undefined },
}));
const { onPolicyKeysMayHaveArrived, resetRulesRegistryForTests, setRuntimeForTests } = await import('../../utils/rules/rulesRegistry');

describe('rules lists retry', () => {
    it('backs off from quick retries to a steady 15 s, never faster than the table', () => {
        expect(listsRetryDelay(1)).toBe(2_000);
        expect(listsRetryDelay(4)).toBe(15_000);
        expect(listsRetryDelay(500)).toBe(15_000);
        expect(Math.max(...LISTS_RETRY_DELAYS_MS)).toBe(15_000);
    });
    it('retries the lists at once when policy keys arrive for a waiting server, and only then', () => {
        const retryLists = vi.fn(async () => undefined);
        const mk = (pending: boolean) => ({ getState: () => ({ listsPending: pending }), retryLists, dispose: () => undefined }) as never;
        setRuntimeForTests('s1', mk(false));
        onPolicyKeysMayHaveArrived('s1');
        expect(retryLists).not.toHaveBeenCalled();
        setRuntimeForTests('s2', mk(true));
        onPolicyKeysMayHaveArrived('s2');
        expect(retryLists).toHaveBeenCalledTimes(1);
        resetRulesRegistryForTests();
    });
});
