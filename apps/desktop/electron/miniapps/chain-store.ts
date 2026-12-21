/**
 * The key chain kept on the device (docs/plans/apps/signing-chain.md section 2.3): `<userData>/miniapps/key-chain.json`.
 * Turns it into the key list + windows that `verifyReleaseRecord` takes. A bad file never replaces a good one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { mergeChain, nodeVerifyEd25519, parseChain, resolveTrust, type KeyChain } from './chain';
import type { VerifyOptions } from './release';

export const CHAIN_MAX_BYTES = 256 * 1024;

export interface ChainStoreOptions {
    file: string;
    roots: readonly string[];
    legacy: readonly string[];
    now?: () => number;
}

export class KeyChainStore {
    private chain: KeyChain | null = null;
    constructor(private readonly o: ChainStoreOptions) {
        try {
            const raw = fs.readFileSync(o.file);
            if (raw.length <= CHAIN_MAX_BYTES) this.chain = parseChain(JSON.parse(raw.toString('utf8')));
        } catch { this.chain = null; }
    }
    private now(): number { return this.o.now?.() ?? Date.now(); }

    /** What `verifyReleaseRecord` needs. `fresh` = the release is being downloaded, not re-opened from the cache. */
    verifyOptions(fresh: boolean, revoked?: ReadonlySet<string>): VerifyOptions {
        const t = resolveTrust({ roots: this.o.roots, legacy: this.o.legacy, chain: this.chain, now: this.now(), fresh, verify: nodeVerifyEd25519 });
        const windows = new Map<string, { from: number; to: number }>();
        for (const k of t.keys) if (k.window) windows.set(k.pubkey, k.window);
        const merged = new Set<string>(revoked ?? []);
        for (const r of t.revoked_releases) merged.add(r);
        return { pubkeys: t.keys.map((k) => k.pubkey), windows, revoked: merged, now: this.now() };
    }

    /** Release ids the signed revocation list names (the host merges them into its revoked set). */
    revokedReleases(): string[] {
        return resolveTrust({ roots: this.o.roots, legacy: [], chain: this.chain, now: this.now(), fresh: false, verify: nodeVerifyEd25519 }).revoked_releases;
    }

    /** Merge a chain received from the API. Returns true when the kept chain changed. */
    ingest(incoming: unknown): boolean {
        const next = mergeChain(this.chain, incoming, this.o.roots, nodeVerifyEd25519);
        if (!next) return false;
        this.chain = next;
        try {
            fs.mkdirSync(path.dirname(this.o.file), { recursive: true });
            const tmp = `${this.o.file}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(next));
            fs.renameSync(tmp, this.o.file);
        } catch { /* best effort: the in-memory chain still works this run */ }
        return true;
    }
}
