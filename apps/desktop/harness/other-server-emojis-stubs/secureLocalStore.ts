// In-memory stand-in for secureLocalStore (harness only).
const m = new Map<string, string>([['cipherline_user_id', 'u-harness']]);
export const secureLocalStore = {
    getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); },
    key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; }, keys: () => [...m.keys()],
};
export const REBIND_DELAY_MS = 2000;
export class NotDurableError extends Error {}
export default secureLocalStore;
