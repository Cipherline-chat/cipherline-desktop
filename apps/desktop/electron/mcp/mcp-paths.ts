/**
 * Where the MCP relay binary and the bridge socket live. Pure (inputs injected) so the rules are unit-tested.
 *
 * RELAY: same stance as near-helper-path.ts. PACKAGED build: ONLY `<resourcesPath>/cipherline-mcp[.exe]`; a stray env
 * override or a binary in a user-writable place is ignored (the relay is what an AI host launches, so a swapped binary would
 * run attacker code with the user's rights, and would see tool arguments). Unpackaged (dev): the env override, then the
 * in-tree cargo build. `null` = this build has no relay (the settings then say so instead of offering a broken snippet).
 *
 * SOCKET DIRECTORY (macOS / Linux): a 0700 directory in the user's own space; Linux prefers $XDG_RUNTIME_DIR/cipherline (a
 * per-user tmpfs, 0700, cleaned on logout). The path must fit sun_path (100 bytes with margin): if the app's data directory is
 * too deep, fall back to /tmp/cl-mcp-<uid> (created 0700 and checked for ownership by ensurePrivateDir). Windows uses a pipe
 * and no directory.
 */
import path from 'node:path';

export const RELAY_FILE = 'cipherline-mcp';
export const RELAY_CARGO_BIN = 'cipherline-mcp';
const MAX_SOCKET_PATH = 100;

const exe = (name: string, platform: NodeJS.Platform) => (platform === 'win32' ? `${name}.exe` : name);

export interface RelayPathInput {
    isPackaged: boolean;
    envRelay: string | undefined;
    resourcesPath: string | undefined;
    /** `path.join(__dirname, '../../desktop-host/mcp-relay/target')` */
    devTargetDir: string;
    exists: (p: string) => boolean;
    platform?: NodeJS.Platform;
}

export function resolveRelay(i: RelayPathInput): { path: string; source: 'packaged' | 'env' | 'dev' } | null {
    const platform = i.platform ?? process.platform;
    const join = platform === 'win32' ? path.win32.join : path.posix.join;
    const isAbs = platform === 'win32' ? path.win32.isAbsolute : path.posix.isAbsolute;
    const packaged = i.resourcesPath ? join(i.resourcesPath, exe(RELAY_FILE, platform)) : '';
    if (i.isPackaged) return packaged && i.exists(packaged) ? { path: packaged, source: 'packaged' } : null;
    if (i.envRelay && isAbs(i.envRelay) && i.exists(i.envRelay)) return { path: i.envRelay, source: 'env' };
    if (packaged && i.exists(packaged)) return { path: packaged, source: 'packaged' };
    for (const profile of ['release', 'debug']) {
        const p = join(i.devTargetDir, profile, exe(RELAY_CARGO_BIN, platform));
        if (i.exists(p)) return { path: p, source: 'dev' };
    }
    return null;
}

export function chooseSocketDir(platform: NodeJS.Platform, env: Record<string, string | undefined>, bridgeDir: string, uid: number | null): string | undefined {
    if (platform === 'win32') return undefined;
    const fits = (dir: string) => Buffer.byteLength(path.posix.join(dir, 'bridge.sock')) <= MAX_SOCKET_PATH;
    const xdg = env.XDG_RUNTIME_DIR;
    if (platform === 'linux' && xdg && path.posix.isAbsolute(xdg)) {
        const d = path.posix.join(xdg, 'cipherline');
        if (fits(d)) return d;
    }
    if (fits(bridgeDir)) return bridgeDir;
    return `/tmp/cl-mcp-${uid ?? 'user'}`;
}
