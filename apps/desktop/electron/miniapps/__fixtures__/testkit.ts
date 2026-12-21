/** Test helpers: build and sign releases the way the release CI job will (contract §3.2). */
import crypto from 'node:crypto';
import { canonicalJson } from '../canonical';
import { computeBundleHash, sha256Hex, type MiniappRelease } from '../release';

export function newKeypair(): { pubB64: string; priv: crypto.KeyObject } {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const raw = Buffer.from((publicKey.export({ format: 'jwk' }) as { x: string }).x, 'base64url');
    return { pubB64: raw.toString('base64'), priv: privateKey };
}

export interface BuiltRelease { rec: MiniappRelease; files: Map<string, Uint8Array> }

export function buildRelease(priv: crypto.KeyObject, over: { app_id?: string; version?: string; files?: Record<string, string | Buffer>; release_id?: string; entry?: string; manifest?: Record<string, unknown> } = {}): BuiltRelease {
    const app_id = over.app_id ?? 'cl.test';
    const version = over.version ?? '1.0.0';
    const entry = over.entry ?? 'index.html';
    const manifest = { manifest_version: 1, id: app_id, name: 'Test', version, entry, kind: 'on_device', bridge: 1, ...(over.manifest ?? {}) };
    const raw: Record<string, string | Buffer> = { 'index.html': '<!doctype html><script src="app.js"></script>', 'app.js': 'console.log(1)', ...(over.files ?? {}) };
    raw['manifest.json'] = JSON.stringify(manifest);
    const files = new Map<string, Uint8Array>();
    const list = Object.entries(raw).map(([path, c]) => {
        const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
        files.set(path, b);
        return { path, sha256: sha256Hex(b), bytes: b.length };
    });
    const unsigned = {
        release_id: over.release_id ?? crypto.randomUUID(), app_id, version, bundle_hash: computeBundleHash(list),
        files: list, manifest, signed_at: '2026-12-12T00:00:00.000Z',
    };
    const sig = crypto.sign(null, Buffer.from(canonicalJson(unsigned), 'utf8'), priv).toString('base64');
    return { rec: { ...unsigned, sig } as MiniappRelease, files };
}

/** Re-sign a modified record (to prove structure checks hold even under a valid signature). */
export function resign(priv: crypto.KeyObject, rec: MiniappRelease): MiniappRelease {
    const { sig: _s, ...rest } = rec;
    return { ...rec, sig: crypto.sign(null, Buffer.from(canonicalJson(rest), 'utf8'), priv).toString('base64') };
}
