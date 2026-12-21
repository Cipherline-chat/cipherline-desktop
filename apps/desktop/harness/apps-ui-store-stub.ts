/* eslint-disable -- harness only: in-memory stand-in for secureLocalStore (named + default export). */
const m = new Map<string, string>();
export const secureLocalStore = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
    subscribe: () => () => undefined,
    isHydrated: () => true,
};
export default secureLocalStore;
