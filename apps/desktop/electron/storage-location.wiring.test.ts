import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Wiring for "choose where local data is stored" (docs/plans/desktop-storage-location.md).
 * entry.ts / storage-boot.ts / storage-shell.ts / main.ts import `electron` and cannot run
 * under vitest, so — like the other *.wiring tests — this pins the wiring by reading the
 * source. The decisions themselves are tested in storage-location / storage-move /
 * storage-location-ipc / storage-probe / storage-network tests.
 */
const read = (f: string) => fs.readFileSync(path.resolve(__dirname, f), 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const ENTRY = code(read('entry.ts'));
const BOOT = code(read('storage-boot.ts'));
const SHELL = code(read('storage-shell.ts'));
const SHELL_PRELOAD = code(read('storage-shell-preload.ts'));
const MAIN = code(read('main.ts'));
const PRELOAD = code(read('preload.ts'));

describe('entry.ts: the storage decision is made before main.ts loads', () => {
    it('names the app, then decides, then loads the shell or main — in that order', () => {
        const ident = ENTRY.indexOf("require('./app-identity-init')");
        const boot = ENTRY.indexOf("require('./storage-boot')");
        const decide = ENTRY.indexOf('decideStorageBoot()');
        const shell = ENTRY.indexOf("require('./storage-shell')");
        const main = ENTRY.indexOf("require('./main')");
        expect(ident).toBeGreaterThan(-1);
        expect(ident).toBeLessThan(boot);
        expect(boot).toBeLessThan(decide);
        expect(decide).toBeLessThan(shell);
        expect(decide).toBeLessThan(main);
    });
    it('the shell runs INSTEAD of main for a missing folder or a pending move', () => {
        expect(ENTRY).toMatch(/if \(boot\.decision\.kind === 'missing' \|\| boot\.decision\.kind === 'move'\) \{[\s\S]*?runStorageShell[\s\S]*?\} else \{\s*(?:enableMainCompileCache\(\);\s*)?(?:\/\/[^\n]*\n\s*)*require\('\.\/main'\);/);
    });
});

describe('storage-boot.ts', () => {
    it('points userData AND sessionData at the chosen folder, only when it checked out', () => {
        expect(BOOT).toMatch(/if \(decision\.kind === 'relocated'\) \{\s*app\.setPath\('userData', decision\.dir\);\s*app\.setPath\('sessionData', decision\.dir\);/);
        expect(BOOT.match(/app\.setPath\(/g)).toHaveLength(2);
    });
    it('the boot check is bounded (a dead mount cannot hang startup)', () => {
        expect(BOOT).toContain('checkStoreBlocking(dir, storeId, BOOT_CHECK_TIMEOUT_MS)');
    });
    it('a failed decision never falls back to the default folder while a pointer exists', () => {
        expect(BOOT).toMatch(/catch \(e\) \{[\s\S]*?existsSync\(path\.join\(bootstrapDir, POINTER_FILE\)\)\s*\?\s*\{ kind: 'missing'/);
    });
});

describe('storage shell window', () => {
    it('uses its own throw-away profile, set before ready', () => {
        const set = SHELL.indexOf("app.setPath('userData', profile)");
        expect(set).toBeGreaterThan(-1);
        expect(set).toBeLessThan(SHELL.indexOf('app.whenReady()'));
        expect(SHELL).toContain("app.setPath('sessionData', profile)");
        expect(SHELL).toContain('app.requestSingleInstanceLock()');
    });
    it('is sandboxed, isolated, node-less, content-protected, with no navigation or popups', () => {
        expect(SHELL).toContain('contextIsolation: true');
        expect(SHELL).toContain('nodeIntegration: false');
        expect(SHELL).toContain('sandbox: true');
        expect(SHELL).toContain('win.setContentProtection(true)');
        expect(SHELL).toContain("win.webContents.on('will-navigate', ev => ev.preventDefault())");
        expect(SHELL).toContain("setWindowOpenHandler(() => ({ action: 'deny' }))");
        expect(SHELL).toContain("loadURL('data:text/html;charset=utf-8,'");
        expect(SHELL).not.toMatch(/nodeIntegration: true|contextIsolation: false|sandbox: false|webSecurity: false/);
    });
    it('every IPC message is checked to come from the shell window main frame', () => {
        const ons = SHELL.match(/ipcMain\.on\('storage-shell:[a-z-]+', \(e[^)]*\) => \{\s*if \(!fromShell\(e\)/g) ?? [];
        expect(ons).toHaveLength((SHELL.match(/ipcMain\.on\(/g) ?? []).length);
        expect(SHELL).toContain('e.senderFrame === win.webContents.mainFrame');
        expect(SHELL).not.toMatch(/ipcMain\.handle\(/);
    });
    it('its preload exposes only ready / act / onView, and act takes a fixed action name', () => {
        expect(SHELL_PRELOAD).toMatch(/exposeInMainWorld\('storageShell', \{\s*ready:[\s\S]*act:[\s\S]*onView:[\s\S]*\}\);/);
        expect(SHELL_PRELOAD).toContain('ACTIONS.has(name)');
        expect(SHELL_PRELOAD).not.toMatch(/invoke\(/);
    });
});

describe('main.ts and the preload bridge', () => {
    it('main registers the storage-location IPC with a main-process folder dialog', () => {
        expect(MAIN).toContain('registerStorageLocationIpc({');
        expect(MAIN).toMatch(/pickFolder: async \(\) => \{[\s\S]{0,400}dialog\.showOpenDialog/);
        expect(MAIN).toContain("import { getStorageBootState } from './storage-boot';");
    });
    it('the preload never sends a path: startMove sends a token string only', () => {
        expect(PRELOAD).toContain("startMove: (token: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('storage-location:start-move', String(token))");
        const block = PRELOAD.slice(PRELOAD.indexOf('storageLocation: {'), PRELOAD.indexOf('storageLocation: {') + 1400);
        // get, choose, preflight-default, attach-choose, detach, recheck, restart: none takes an argument.
        expect(block.match(/ipcRenderer\.invoke\('storage-location:[a-z-]+'\)/g)).toHaveLength(7);
        expect(PRELOAD).toContain("attachConfirm: (token: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('storage-location:attach-confirm', String(token))");
    });
});

describe('renderer mounts', () => {
    const settings = read('../src/components/settings/SettingsScreen.tsx');
    const app = read('../src/App.tsx');
    const card = read('../src/components/settings/StorageLocationCard.tsx');
    it('Settings → Storage shows the card', () => {
        expect(settings).toMatch(/pane === 'storage' && \([\s\S]{0,300}<StorageLocationCard \/>/);
    });
    it('the move dialog shows the recovery-key card and requires the "saved it" tick', () => {
        expect(card).toContain('<RecoveryKeyCard />');
        expect(card).toMatch(/disabled=\{!keySaved\}/);
    });
    it('the renderer flushes its store before the app closes for the copy', () => {
        expect(card.indexOf('secureLocalStore.flushNow()')).toBeGreaterThan(-1);
        expect(card.indexOf('secureLocalStore.flushNow()')).toBeLessThan(card.indexOf('api.startMove(pf.token)'));
    });
    it('the unreachable dialog is mounted at the App root, outside AppInner', () => {
        const appFn = app.slice(app.indexOf('function App()'));
        expect(appFn).toContain('<StorageUnreachableHost />');
    });
});
