// The on-device personal-emoji store, in memory (harness only). Records what the carry filed.
const files = new Map<string, { bytes: Uint8Array; meta: { mime: string; animated: boolean; name: string } }>();
(window as unknown as { __carried: typeof files }).__carried = files;
const store = {
    async put(id: string, bytes: Uint8Array, meta: { mime: string; animated: boolean; name: string }) { files.set(id, { bytes, meta }); },
    has: (id: string) => files.has(id),
    ids: () => [...files.keys()],
    meta: (id: string) => { const f = files.get(id); return f ? { m: f.meta.mime, a: f.meta.animated ? 1 : 0, n: f.meta.name } : undefined; },
    async read(id: string) { return files.get(id)?.bytes ?? null; },
    async getUrl() { return null; },
    subscribe: () => () => {},
};
export const personalEmojis = () => ({ store, remove() {}, async restore() { return { ok: true }; } });
export const personalStickers = personalEmojis;
