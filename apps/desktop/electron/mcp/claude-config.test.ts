// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'fs';
import fsp from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { claudeConfigPath, mergeClaudeConfig, writeClaudeConfig, type ConfigIo } from './claude-config';
import { argAssistantName, argChangeDecision, argChangeSetId, argConsentDecision, argDecision, argFingerprint, argReason } from './mcp-ipc-args';

const ENTRY = { command: '/opt/Cipherline/resources/cipherline-mcp', args: ['--bridge-file', '/home/u/.config/Cipherline/mcp/bridge.json'] };
const io: ConfigIo = {
    exists: async (p) => existsSync(p), read: (p) => fsp.readFile(p, 'utf8'), write: (p, t) => fsp.writeFile(p, t, 'utf8'),
    rename: (a, b) => fsp.rename(a, b), copy: (a, b) => fsp.copyFile(a, b), remove: (p) => fsp.rm(p, { force: true }),
};

let dir: string;
let file: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cl-claudecfg-')); mkdirSync(join(dir, 'Claude')); file = join(dir, 'Claude', 'claude_desktop_config.json'); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('mergeClaudeConfig', () => {
    it('adds ONE cipherline entry and keeps every other key and every other MCP server exactly', () => {
        const before = JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x', args: ['1'] } }, preferences: { a: 1 } });
        const r = mergeClaudeConfig(before, ENTRY);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const doc = JSON.parse(r.text);
        expect(doc.theme).toBe('dark');
        expect(doc.preferences).toEqual({ a: 1 });
        expect(doc.mcpServers.other).toEqual({ command: 'x', args: ['1'] });
        expect(doc.mcpServers.cipherline).toEqual({ command: ENTRY.command, args: ENTRY.args });
        expect(r.replaced).toBe(false);
        expect(r.text.endsWith('\n')).toBe(true);
    });

    it('creates the file content when there is none, replaces our own old entry, and never writes a secret', () => {
        const fresh = mergeClaudeConfig(null, ENTRY);
        expect(fresh.ok && JSON.parse(fresh.text)).toEqual({ mcpServers: { cipherline: { command: ENTRY.command, args: ENTRY.args } } });
        const old = mergeClaudeConfig(JSON.stringify({ mcpServers: { cipherline: { command: '/old', args: [] } } }), ENTRY);
        expect(old.ok && old.replaced).toBe(true);
        expect(JSON.stringify(fresh)).not.toMatch(/key_b64|token|password|secret/i);
        expect(mergeClaudeConfig('   ', ENTRY).ok).toBe(true);
    });

    it('refuses (never overwrites) a file that is not a JSON object', () => {
        expect(mergeClaudeConfig('{ not json', ENTRY)).toEqual({ ok: false, reason: 'invalid_json' });
        expect(mergeClaudeConfig('[1,2]', ENTRY)).toEqual({ ok: false, reason: 'not_an_object' });
        expect(mergeClaudeConfig('"x"', ENTRY)).toEqual({ ok: false, reason: 'not_an_object' });
        expect(mergeClaudeConfig('{"mcpServers": []}', ENTRY)).toEqual({ ok: false, reason: 'bad_mcp_servers' });
        expect(mergeClaudeConfig('{"mcpServers": null}', ENTRY)).toEqual({ ok: false, reason: 'bad_mcp_servers' });
    });
});

describe('writeClaudeConfig (real files)', () => {
    it('backs up the old file, writes atomically (no temp file left) and preserves the rest', async () => {
        writeFileSync(file, JSON.stringify({ keep: 1, mcpServers: { a: { command: 'a' } } }));
        const r = await writeClaudeConfig(io, file, ENTRY, () => 111);
        expect(r).toMatchObject({ ok: true, path: file, backup: `${file}.cipherline-backup-111`, replaced: false });
        expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ keep: 1, mcpServers: { a: { command: 'a' }, cipherline: { command: ENTRY.command } } });
        expect(JSON.parse(readFileSync(`${file}.cipherline-backup-111`, 'utf8'))).toEqual({ keep: 1, mcpServers: { a: { command: 'a' } } });
        expect(readdirSync(join(dir, 'Claude')).filter((f) => f.includes('tmp'))).toEqual([]);
    });

    it('does NOT touch an unparseable file (and makes no backup or temp file)', async () => {
        writeFileSync(file, '{ broken');
        expect(await writeClaudeConfig(io, file, ENTRY, () => 1)).toEqual({ ok: false, reason: 'invalid_json' });
        expect(readFileSync(file, 'utf8')).toBe('{ broken');
        expect(readdirSync(join(dir, 'Claude'))).toEqual(['claude_desktop_config.json']);
    });

    it('creates the file when Claude\'s folder exists but the file does not; never creates Claude\'s own folder; no relay = no write', async () => {
        const r = await writeClaudeConfig(io, file, ENTRY, () => 1);
        expect(r).toMatchObject({ ok: true, backup: null });
        expect(existsSync(file)).toBe(true);
        expect(await writeClaudeConfig(io, join(dir, 'NoClaude', 'claude_desktop_config.json'), ENTRY, () => 1)).toEqual({ ok: false, reason: 'not_installed' });
        expect(existsSync(join(dir, 'NoClaude'))).toBe(false);
        expect(await writeClaudeConfig(io, file, null, () => 1)).toEqual({ ok: false, reason: 'no_relay' });
        expect(await writeClaudeConfig(io, null, ENTRY, () => 1)).toEqual({ ok: false, reason: 'not_installed' });
    });

    it('a failed write leaves the original in place and reports write_failed', async () => {
        writeFileSync(file, '{"x":1}');
        const failing: ConfigIo = { ...io, rename: async () => { throw new Error('EPERM'); } };
        expect(await writeClaudeConfig(failing, file, ENTRY, () => 5)).toEqual({ ok: false, reason: 'write_failed' });
        expect(readFileSync(file, 'utf8')).toBe('{"x":1}');
        expect(existsSync(`${file}.cipherline-tmp`)).toBe(false);
    });
});

describe('where Claude Desktop keeps its config', () => {
    it('per platform, and never a guess when the environment is missing', () => {
        expect(claudeConfigPath('win32', { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Roaming\\Claude\\claude_desktop_config.json');
        expect(claudeConfigPath('win32', {}, 'C:\\Users\\u')).toBeNull();
        expect(claudeConfigPath('darwin', {}, '/Users/u')).toBe('/Users/u/Library/Application Support/Claude/claude_desktop_config.json');
        expect(claudeConfigPath('linux', {}, '/home/u')).toBe('/home/u/.config/Claude/claude_desktop_config.json');
        expect(claudeConfigPath('linux', { XDG_CONFIG_HOME: '/x' }, '/home/u')).toBe('/x/Claude/claude_desktop_config.json');
        expect(claudeConfigPath('freebsd' as NodeJS.Platform, {}, '/home/u')).toBeNull();
    });
});

describe('IPC argument validation for the new channels (never coerces)', () => {
    const FP = 'a'.repeat(64);
    const ID = '11111111-1111-4111-8111-111111111111';
    it('change set decisions need a uuid, an approve|reject, a 64-hex fingerprint and a short control-free reason', () => {
        expect(argChangeSetId(ID.toUpperCase())).toBe(ID);
        for (const bad of ['', 'x', 1, null, undefined, `${ID}0`, { toString: () => ID }]) expect(argChangeSetId(bad)).toBeNull();
        expect(argChangeDecision('approve')).toBe('approve');
        for (const bad of ['APPROVE', 'allow', true, undefined, 'approve ']) expect(argChangeDecision(bad)).toBeNull();
        expect(argFingerprint(FP)).toBe(FP);
        for (const bad of ['A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64), 5, null]) expect(argFingerprint(bad)).toBeNull();
        expect(argReason(undefined)).toBeNull();
        expect(argReason(null)).toBeNull();
        expect(argReason('nope')).toBe('nope');
        expect(argReason('x'.repeat(301))).toBeUndefined();
        expect(argReason('bell\u0007')).toBeUndefined();
        expect(argReason(5)).toBeUndefined();
    });
    it('connection and consent decisions, and assistant names', () => {
        expect(argDecision('remember')).toBe('remember');
        expect(argDecision('approve')).toBeNull();
        expect(argConsentDecision('allow')).toBe('allow');
        expect(argConsentDecision('remember')).toBeNull();
        expect(argAssistantName('Claude Desktop')).toBe('Claude Desktop');
        for (const bad of ['', 'x'.repeat(81), 'a\nb', 7]) expect(argAssistantName(bad)).toBeNull();
    });
});
