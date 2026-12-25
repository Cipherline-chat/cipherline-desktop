/** §37.1 files: 4 MB pieces, each sealed with a key made for this file. The same bytes as `packages/bot-protocol/src/helper.ts`. */
export const PIECE = 4 * 1024 * 1024;
export interface FileKey { file_id: string; key: Uint8Array; size: number }

const lp = (parts: string[]): Uint8Array<ArrayBuffer> => {
    const enc = new TextEncoder();
    const bytes = parts.map((p) => enc.encode(p));
    const out = new Uint8Array(bytes.reduce((n, b) => n + 4 + b.length, 0));
    let at = 0;
    for (const b of bytes) { new DataView(out.buffer).setUint32(at, b.length); out.set(b, at + 4); at += 4 + b.length; }
    return out;
};
export const pieces = (size: number): number => Math.max(1, Math.ceil(size / PIECE));

async function params(f: FileKey, index: number) {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setUint32(8, index);
    return {
        key: await crypto.subtle.importKey('raw', new Uint8Array(f.key), 'AES-GCM', false, ['encrypt', 'decrypt']),
        alg: { name: 'AES-GCM', iv, additionalData: lp(['cipherline/helper/v1/aad/file', f.file_id, String(index), String(pieces(f.size)), String(f.size)]) },
    };
}
export async function sealPiece(f: FileKey, index: number, plain: Uint8Array): Promise<Uint8Array> {
    const p = await params(f, index);
    return new Uint8Array(await crypto.subtle.encrypt(p.alg, p.key, new Uint8Array(plain)));
}
export async function openPiece(f: FileKey, index: number, sealed: Uint8Array): Promise<Uint8Array> {
    const p = await params(f, index);
    return new Uint8Array(await crypto.subtle.decrypt(p.alg, p.key, new Uint8Array(sealed)));
}

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fileRefText = (f: FileKey): string => `h1.${f.file_id}.${b64url(f.key)}.${f.size}`;
export function parseFileRef(text: unknown): FileKey | null {
    const m = typeof text === 'string' ? /^h1\.([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})\.(\d{1,11})$/.exec(text) : null;
    if (!m) return null;
    const key = Uint8Array.from(atob(m[2]!.replace(/-/g, '+').replace(/_/g, '/') + '='), (c) => c.charCodeAt(0));
    return { file_id: m[1]!, key, size: Number(m[3]) };
}
