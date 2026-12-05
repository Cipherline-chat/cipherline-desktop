/**
 * "Add to Claude Desktop" on one click (docs/plans/mcp-and-templates.md 7.1, docs/plans/mod-phase5c-mcp.md): merge ONE `mcpServers.cipherline`
 * entry into Claude Desktop's `claude_desktop_config.json`.
 *
 * Safe by construction:
 *  - It only runs when the USER clicks the button (IPC from our own window); the card shows the file it will edit first.
 *  - The entry is the relay's absolute path and `--bridge-file <path>`. NO key, token or password is ever written into an AI host's config
 *    (the relay reads the user-only key file itself).
 *  - The existing file is backed up next to itself first, parsed as JSON (a file that is not a JSON object is refused, never overwritten), every
 *    other key and every other MCP server is preserved, and the write is atomic (temp file + rename).
 *  - It never creates Claude's own folder: if Claude Desktop is not installed there is nothing to edit.
 *
 * Pure functions plus injected file IO, so it is unit-tested against a temp directory. No `electron` import.
 */
import path from 'node:path';

export interface RelayEntry { command: string; args: string[] }

export function claudeConfigPath(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string): string | null {
    if (platform === 'win32') return env.APPDATA ? path.win32.join(env.APPDATA, 'Claude', 'claude_desktop_config.json') : null;
    if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    if (platform === 'linux') return path.posix.join(env.XDG_CONFIG_HOME || path.posix.join(home, '.config'), 'Claude', 'claude_desktop_config.json');
    return null;
}

export type MergeResult =
    | { ok: true; text: string; replaced: boolean }
    | { ok: false; reason: 'invalid_json' | 'not_an_object' | 'bad_mcp_servers' };

/** Merge the entry into the file's text (null = no file yet). Every other key survives untouched. */
export function mergeClaudeConfig(existing: string | null, entry: RelayEntry): MergeResult {
    let doc: Record<string, unknown> = {};
    if (existing !== null && existing.trim() !== '') {
        let parsed: unknown;
        try { parsed = JSON.parse(existing); } catch { return { ok: false, reason: 'invalid_json' }; }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, reason: 'not_an_object' };
        doc = parsed as Record<string, unknown>;
    }
    const servers = doc.mcpServers;
    if (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers))) return { ok: false, reason: 'bad_mcp_servers' };
    const map = { ...((servers as Record<string, unknown> | undefined) ?? {}) };
    const replaced = Object.prototype.hasOwnProperty.call(map, 'cipherline');
    map.cipherline = { command: entry.command, args: [...entry.args] };
    return { ok: true, text: `${JSON.stringify({ ...doc, mcpServers: map }, null, 2)}\n`, replaced };
}

export interface ConfigIo {
    exists(p: string): Promise<boolean>;
    read(p: string): Promise<string>;
    write(p: string, text: string): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    copy(from: string, to: string): Promise<void>;
    remove(p: string): Promise<void>;
}

export type WriteResult =
    | { ok: true; path: string; backup: string | null; replaced: boolean }
    | { ok: false; reason: 'not_installed' | 'no_relay' | 'invalid_json' | 'not_an_object' | 'bad_mcp_servers' | 'write_failed' };

export async function writeClaudeConfig(io: ConfigIo, configPath: string | null, entry: RelayEntry | null, now: () => number): Promise<WriteResult> {
    if (!entry) return { ok: false, reason: 'no_relay' };
    if (!configPath) return { ok: false, reason: 'not_installed' };
    const sep = configPath.includes('\\') ? '\\' : '/';
    const dir = configPath.slice(0, configPath.lastIndexOf(sep));
    if (!(await io.exists(dir))) return { ok: false, reason: 'not_installed' };
    let existing: string | null = null;
    const had = await io.exists(configPath);
    if (had) { try { existing = await io.read(configPath); } catch { return { ok: false, reason: 'write_failed' }; } }
    const merged = mergeClaudeConfig(existing, entry);
    if (!merged.ok) return merged;
    const tmp = `${configPath}.cipherline-tmp`;
    let backup: string | null = null;
    try {
        if (had) { backup = `${configPath}.cipherline-backup-${now()}`; await io.copy(configPath, backup); }
        await io.write(tmp, merged.text);
        await io.rename(tmp, configPath);
    } catch {
        await io.remove(tmp).catch(() => undefined);
        return { ok: false, reason: 'write_failed' };
    }
    return { ok: true, path: configPath, backup, replaced: merged.replaced };
}
