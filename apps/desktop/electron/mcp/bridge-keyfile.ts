/**
 * The bridge key file (plan 6.4.3): `<userData>/mcp/bridge.json` = { v:1, endpoint, key_b64 }, readable only by the user
 * (0600; on Windows the per-user AppData ACL). The relay reads it; no secret is ever written into an AI host's config.
 * Turning the feature off, "Disconnect all", or 14 days unused deletes the file and the next turn-on rotates the key.
 *
 * No `electron` import.
 */
import { promises as fsp } from 'fs';
import { dirname } from 'path';
import { randomBytes } from 'crypto';

export interface BridgeKeyFile { v: 1; endpoint: string; key_b64: string }

/** Atomically write the key file (temp file at 0600, then rename). */
export async function writeKeyFile(path: string, file: BridgeKeyFile): Promise<void> {
    await fsp.mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
    try {
        await fsp.writeFile(tmp, JSON.stringify(file), { mode: 0o600 });
        await fsp.chmod(tmp, 0o600).catch(() => undefined);
        await fsp.rename(tmp, path);
    } catch (e) {
        await fsp.rm(tmp, { force: true }).catch(() => undefined);
        throw e;
    }
}

export async function removeKeyFile(path: string): Promise<void> {
    await fsp.rm(path, { force: true }).catch(() => undefined);
}

/** Read and validate; null when absent or malformed. Used by tests and the relay's Node twin. */
export async function readKeyFile(path: string): Promise<BridgeKeyFile | null> {
    try {
        const v = JSON.parse(await fsp.readFile(path, 'utf8')) as Partial<BridgeKeyFile>;
        if (v.v !== 1 || typeof v.endpoint !== 'string' || typeof v.key_b64 !== 'string') return null;
        if (Buffer.from(v.key_b64, 'base64').length !== 32) return null;
        return { v: 1, endpoint: v.endpoint, key_b64: v.key_b64 };
    } catch { return null; }
}
