const mem = new Map<string, string>([['cipherline_screenlock_settings', JSON.stringify({
    enabled: true, timeoutMinutes: 5, lockOnOsLock: true, pinLength: 6,
    verifier: { saltB64: '', ivB64: '', ctB64: '', iterations: 1 },
})]]);
export default {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
    flushNow: async () => {},
};
