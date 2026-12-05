// @vitest-environment node
/**
 * Structural security invariants for the AI-assistant bridge, enforced by reading the source (the same style as the repo's other
 * wiring tests). A change that breaks one of these is a security review, not a refactor.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join, resolve } from 'path';

const desktop = resolve(__dirname, '../..');
const mcpDir = __dirname;
const read = (p: string) => readFileSync(p, 'utf8');
const shipped = readdirSync(mcpDir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('electron/mcp: what the main-process code may and may not do', () => {
    it('only mcp-ipc.ts touches electron (types only); every other file is unit-testable without it', () => {
        for (const f of shipped) {
            const src = stripComments(read(join(mcpDir, f)));
            const imports = [...src.matchAll(/from\s+['"]electron['"]/g)];
            if (f === 'mcp-ipc.ts') expect(src).toMatch(/import type \{[^}]*\} from 'electron'/);
            else expect(imports, f).toHaveLength(0);
            if (f === 'mcp-ipc.ts') expect(src).not.toMatch(/import \{[^}]*\} from 'electron'/);
        }
    });

    it('never imports from src/ or @cipherline/shared (the Electron rootDir trap: it breaks only a packaged build)', () => {
        for (const f of shipped) {
            const src = stripComments(read(join(mcpDir, f)));
            expect(src, f).not.toMatch(/from\s+['"](\.\.\/)+src\//);
            expect(src, f).not.toMatch(/@cipherline\/shared/);
        }
    });

    it('spawns nothing, runs no dynamic code, opens no external URL, and never listens on a TCP port', () => {
        for (const f of shipped) {
            const src = stripComments(read(join(mcpDir, f)));
            expect(src, f).not.toMatch(/child_process|\bspawn\(|\bexec\(|execFile|fork\(/);
            expect(src, f).not.toMatch(/\beval\(|new Function\(|shell\.|openExternal/);
            expect(src, f).not.toMatch(/127\.0\.0\.1|localhost|0\.0\.0\.0|\bhttp\.createServer|\bhttps\.createServer|\bdgram\b|\bWebSocket\b/);
            // the one net listener must be a path (pipe / unix socket), never { port }
            for (const m of src.matchAll(/\.listen\(\s*\{([^}]*)\}/g)) expect(m[1], f).toMatch(/\bpath\b/);
            expect(src, f).not.toMatch(/\.listen\(\s*\d/);
        }
    });

    it('has exactly one write op, no generic "call this route / fetch this URL" op, and only the write-tool file declares writable tools', () => {
        const ops = read(join(mcpDir, 'mcp-ops.ts'));
        const list = /READ_OPS = \[([^\]]*)\]/.exec(stripComments(ops))![1];
        for (const name of list.match(/'[^']+'/g)!) expect(name).toMatch(/\.(list|get|snapshot|simulate|read|validate|plan)'$/);
        expect(/WRITE_OPS = \[([^\]]*)\]/.exec(stripComments(ops))![1].match(/'[^']+'/g)).toEqual(["'batch.apply'"]);
        expect(stripComments(ops)).not.toMatch(/'(http|fetch|request|post|put|patch|delete)[.']/i);
        const tools = read(join(mcpDir, 'mcp-tools.ts'));
        expect(stripComments(tools)).not.toMatch(/readOnlyHint:\s*false/);
        for (const m of tools.matchAll(/inputSchema:\s*z\.(\w+)/g)) expect(m[1]).toBe('strictObject');
    });

    it('batch.apply is named in exactly two places: the op list and the service approval path (applyChangeSet), never in a tool or the IPC layer', () => {
        for (const f of shipped) {
            const src = stripComments(read(join(mcpDir, f)));
            const has = /batch\.apply/.test(src);
            expect(has, f).toBe(f === 'mcp-ops.ts' || f === 'mcp-service.ts');
        }
        const svc = stripComments(read(join(mcpDir, 'mcp-service.ts')));
        expect(svc.match(/batch\.apply/g)).toHaveLength(1);
        expect(svc.indexOf("'batch.apply'")).toBeGreaterThan(svc.indexOf('private async applyChangeSet'));
        // the ONLY caller of the manager's approve path is the guarded IPC handler
        const ipc = stripComments(read(join(mcpDir, 'mcp-ipc.ts')));
        expect(ipc.match(/decideChangeSet\(/g)).toHaveLength(1);
        for (const f of shipped) if (f !== 'mcp-ipc.ts' && f !== 'mcp-service.ts') expect(stripComments(read(join(mcpDir, f))), f).not.toMatch(/\.decideChangeSet\(|\.decide\(\s*cs/);
    });

    it('the write tools are drafts: every one is annotated non-destructive, none names forbidden words, and the file never calls the executor', () => {
        const w = stripComments(read(join(mcpDir, 'mcp-write-tools.ts')));
        expect(w).toMatch(/destructiveHint: false/);
        expect(w).not.toMatch(/runOp|executor|runWrite|batch\./i);
        for (const m of w.matchAll(/inputSchema:\s*z\.(\w+)/g)) expect(m[1]).toBe('strictObject');
    });
});

describe('wiring', () => {
    const preload = read(join(desktop, 'electron/preload.ts'));
    const ipc = read(join(mcpDir, 'mcp-ipc.ts'));
    const main = read(join(desktop, 'electron/main.ts'));

    it('every preload invoke has a main handler, and the reverse (no orphan channel)', () => {
        const block = preload.slice(preload.indexOf("exposeInMainWorld('aiAssistant'"));
        const invokes = new Set([...block.matchAll(/ipcRenderer\.invoke\('(mcp:[a-z-]+)'/g)].map((m) => m[1]));
        const handles = new Set([...ipc.matchAll(/ipcMain\.handle\('(mcp:[a-z-]+)'/g)].map((m) => m[1]));
        expect([...invokes].sort()).toEqual([...handles].sort());
        expect(invokes.size).toBe(13);
    });

    it('the two push channels match between main and preload', () => {
        const block = preload.slice(preload.indexOf("exposeInMainWorld('aiAssistant'"));
        for (const ch of ['mcp:state', 'mcp:exec', 'mcp:reviews']) { expect(block).toContain(`'${ch}'`); expect(ipc).toContain(`'${ch}'`); }
    });

    it('main registers it behind the smoke-test switch and starts it only after the secure store is ready', () => {
        expect(main).toMatch(/registerMcpIpc\(\{[\s\S]*?disabled: IS_SMOKE_TEST,[\s\S]*?\}\);/);
        expect(main).toMatch(/storeReady\.then\(\(\) => mcpService\.start\(\)\)/);
        expect(main).toMatch(/app\.on\('before-quit', \(\) => \{ void mcpService\.stop\(\); \}\)/);
    });

    it('the stored setting is excluded from backups (a restore must never turn AI access on)', () => {
        const reg = read(join(desktop, 'src/services/backupRegistry.ts'));
        expect(reg).toMatch(/SECURE_STORE_EXCLUDED = \[[\s\S]*?'mcp_assistant'/);
        expect(ipc).toContain("const STORE_KEY = 'mcp_assistant'");
    });

    it('the renderer state type mirrors the main-process state type field for field', () => {
        const fields = (src: string, name: string) => {
            const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(src)![1];
            return [...body.matchAll(/^\s{4}([a-z_]+)\??:/gm)].map((m) => m[1]).sort();
        };
        const main_ = fields(read(join(mcpDir, 'mcp-service.ts')), 'McpPublicState');
        const rend = fields(read(join(desktop, 'src/utils/mcpAssistant/types.ts')), 'McpState');
        expect(rend).toEqual(main_);
        expect(rend.length).toBeGreaterThan(10);
    });

    it('the runAsNode fuse stays OFF (the relay is a native binary precisely so it never needs it) and the relay is packaged', () => {
        const pkg = JSON.parse(read(join(desktop, 'package.json')));
        expect(pkg.build.electronFuses.runAsNode).toBe(false);
        const extra = JSON.stringify(pkg.build.extraResources);
        expect(extra).toContain('cipherline-mcp');
        expect(extra).toContain('cipherline-mcp.exe');
    });

    it('the SDK is a pinned, Apache-2.0 production dependency', () => {
        const pkg = JSON.parse(read(join(desktop, 'package.json')));
        expect(pkg.dependencies['@modelcontextprotocol/server']).toBe('2.4.0');
        expect(pkg.dependencies.zod).toMatch(/^\^4/);
        const sdk = JSON.parse(read(join(desktop, '../../node_modules/@modelcontextprotocol/server/package.json')));
        expect(sdk.license).toBe('Apache-2.0');
        expect(sdk.version).toBe('2.4.0');
    });
});
