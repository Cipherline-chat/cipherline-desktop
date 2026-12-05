/**
 * Electron wiring for the MCP bridge (docs/plans/mcp-and-templates.md 6.4.5): the `mcp:*` IPC channels, the renderer executor
 * transport, and the file locations. Everything with logic is in the pure modules next to this one (unit-tested); this file only
 * connects them to `ipcMain` and the app window.
 *
 * Every channel is registered through `ipcMain.handle`, which main.ts's `installIpcSenderGuard()` wraps with the origin check:
 * there is NO `UNGUARDED_IPC_CHANNELS` entry. Every argument is validated here (mcp-ipc-args.ts) before it reaches the service.
 * The renderer can turn the feature on and off, decide a connection, and answer an executor request. It cannot widen the op list.
 */
import type { IpcMain, WebContents } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { McpService, type McpPersisted, type McpPublicState } from './mcp-service';
import { RendererExecutor } from './mcp-renderer-executor';
import { chooseSocketDir, resolveRelay } from './mcp-paths';
import { argAssistantName, argBool, argChangeDecision, argChangeSetId, argConnId, argConsentDecision, argDecision, argFingerprint, argLeaveOut, argReason, argServerId, argUserId } from './mcp-ipc-args';
import { claudeConfigPath, writeClaudeConfig, type ConfigIo } from './claude-config';

export const MCP_STATE_CHANNEL = 'mcp:state';
export const MCP_EXEC_CHANNEL = 'mcp:exec';
export const MCP_REVIEWS_CHANNEL = 'mcp:reviews';

export interface McpIpcDeps {
    ipcMain: IpcMain;
    getWebContents: () => WebContents | null;
    userDataDir: string;
    platform: NodeJS.Platform;
    appVersion: string;
    isPackaged: boolean;
    resourcesPath: string | undefined;
    env: Record<string, string | undefined>;
    store: { get(key: string): string | null; set(key: string, value: string): void };
    log: (line: string) => void;
    /** The CI smoke test must not open any endpoint. */
    disabled?: boolean;
    /** The user's home directory (for Claude Desktop's config location). */
    homeDir?: string;
    /** File IO for "Add to Claude Desktop" (injected so it is testable). Default: node:fs/promises. */
    configIo?: ConfigIo;
}

const STORE_KEY = 'mcp_assistant';

export function registerMcpIpc(d: McpIpcDeps): McpService | null {
    if (d.disabled) return null;
    const bridgeDir = path.join(d.userDataDir, 'mcp');
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;

    const send = (channel: string, payload: unknown): boolean => {
        const wc = d.getWebContents();
        if (!wc || wc.isDestroyed()) return false;
        try { wc.send(channel, payload); return true; } catch { return false; }
    };
    const executor = new RendererExecutor({ send: (p) => send(MCP_EXEC_CHANNEL, p) });

    const svc = new McpService({
        platform: d.platform, bridgeDir, socketDir: chooseSocketDir(d.platform, d.env, bridgeDir, uid),
        appVersion: d.appVersion, executor, log: d.log,
        relayPath: () => resolveRelay({
            isPackaged: d.isPackaged, envRelay: d.env.CIPHERLINE_MCP_RELAY, resourcesPath: d.resourcesPath,
            devTargetDir: path.join(__dirname, '../../../desktop-host/mcp-relay/target'),
            exists: (p) => { try { return fs.statSync(p).size > 0; } catch { return false; } },
        })?.path ?? null,
        store: {
            load: () => { try { return d.store.get(STORE_KEY); } catch { return null; } },
            save: (p: McpPersisted) => { d.store.set(STORE_KEY, JSON.stringify(p)); },
        },
        onState: (s: McpPublicState) => {
            send(MCP_STATE_CHANNEL, s);
            if (!s.enabled) executor.cancelAll();
        },
        onReviews: (reviews) => { send(MCP_REVIEWS_CHANNEL, reviews); },
        claudeConfigPath: () => claudeConfigPath(d.platform, d.env, d.homeDir ?? ''),
    });

    const { ipcMain } = d;
    ipcMain.handle('mcp:get-state', () => svc.getState());
    ipcMain.handle('mcp:set-enabled', async (_e, enabled: unknown, userId: unknown) => {
        const on = argBool(enabled);
        if (on === null) throw new Error('bad arguments');
        const uid2 = on ? argUserId(userId) : null;
        if (on && !uid2) throw new Error('bad arguments');
        await svc.setEnabled(on, uid2);
        return svc.getState();
    });
    ipcMain.handle('mcp:bind-account', async (_e, userId: unknown) => {
        const u = argUserId(userId);
        if (!u) throw new Error('bad arguments');
        await svc.bindAccount(u);
        return svc.getState();
    });
    ipcMain.handle('mcp:signed-out', async () => { await svc.signedOut(); return svc.getState(); });
    ipcMain.handle('mcp:decide', (_e, id: unknown, decision: unknown) => {
        const n = argConnId(id);
        const dec = argDecision(decision);
        if (typeof n !== 'number' || !dec) throw new Error('bad arguments');
        return svc.decide(n, dec);
    });
    // The user's decision on a change set's review. Main only accepts it for the exact fingerprint the review carried; an assistant cannot reach this channel.
    ipcMain.handle('mcp:get-reviews', () => svc.getReviews());
    ipcMain.handle('mcp:decide-change-set', async (_e, id: unknown, decision: unknown, fingerprint: unknown, reason: unknown, leaveOut: unknown) => {
        const cs = argChangeSetId(id);
        const dec = argChangeDecision(decision);
        const fp = argFingerprint(fingerprint);
        const why = argReason(reason);
        const out = argLeaveOut(leaveOut);
        if (!cs || !dec || !fp || why === undefined || out === null) throw new Error('bad arguments');
        return svc.decideChangeSet(cs, dec, fp, why, out);
    });
    ipcMain.handle('mcp:decide-consent', (_e, id: unknown, decision: unknown) => {
        const n = argConnId(id);
        const dec = argConsentDecision(decision);
        if (typeof n !== 'number' || !dec) throw new Error('bad arguments');
        return svc.decideConsent(n, dec);
    });
    ipcMain.handle('mcp:forget', (_e, name: unknown) => {
        const n = argAssistantName(name);
        if (!n) throw new Error('bad arguments');
        svc.forget(n);
        return svc.getState();
    });
    // "Add to Claude Desktop": merge one mcpServers entry (relay path + bridge-file path, no secret) into Claude's config, with a backup. User click only.
    ipcMain.handle('mcp:write-claude-config', async () => {
        const st = svc.getState();
        const entry = st.relay.available && st.relay.command ? { command: st.relay.command, args: st.relay.args } : null;
        return writeClaudeConfig(d.configIo ?? defaultConfigIo(), claudeConfigPath(d.platform, d.env, d.homeDir ?? ''), entry, () => Date.now());
    });
    ipcMain.handle('mcp:disconnect', (_e, id: unknown) => {
        const n = argConnId(id);
        if (n === null) throw new Error('bad arguments');
        return svc.disconnect(n);
    });
    ipcMain.handle('mcp:set-no-ai-changes', (_e, serverId: unknown, blocked: unknown) => {
        const s = argServerId(serverId);
        const b = argBool(blocked);
        if (!s || b === null) throw new Error('bad arguments');
        svc.setNoAiChanges(s, b);
        return svc.getState();
    });
    ipcMain.handle('mcp:exec-result', (_e, requestId: unknown, envelope: unknown) => executor.resolve(requestId, envelope));

    return svc;
}

function defaultConfigIo(): ConfigIo {
    const f = fs.promises;
    return {
        exists: async (p) => { try { await f.access(p); return true; } catch { return false; } },
        read: (p) => f.readFile(p, 'utf8'),
        write: (p, t) => f.writeFile(p, t, { encoding: 'utf8', mode: 0o600 }),
        rename: (a, b) => f.rename(a, b),
        copy: (a, b) => f.copyFile(a, b),
        remove: (p) => f.rm(p, { force: true }),
    };
}
