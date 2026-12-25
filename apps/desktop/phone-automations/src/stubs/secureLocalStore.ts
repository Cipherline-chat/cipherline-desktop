/**
 * Stands in for src/utils/secureLocalStore.ts: the page keeps NOTHING on the device. The builder only reads it for the titles of
 * scheduled messages written on this computer; on a phone each one is named by its channel and time.
 */
const memory = new Map<string, string>();

export const secureLocalStore = {
    getItem: (key: string): string | null => memory.get(key) ?? null,
    setItem: (key: string, value: string): void => { memory.set(key, value); },
    removeItem: (key: string): void => { memory.delete(key); },
    whenAccountReady: (): Promise<void> => Promise.resolve(),
};
export default secureLocalStore;
