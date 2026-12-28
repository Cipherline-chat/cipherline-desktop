import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * main.ts imports `electron` and cannot load under vitest, so — like
 * updater.wiring.test.ts — this reads the source to pin the WIRING of the
 * crash-vs-quit rules. The rules themselves are tested in
 * session-lifecycle.test.ts; a rule nobody calls protects nothing.
 */
const MAIN = fs.readFileSync(path.resolve(__dirname, 'main.ts'), 'utf8');
/** main.ts with // comments removed, so prose cannot satisfy a code check. */
const CODE = MAIN.split('\n').map(l => l.replace(/^\s*\/\/.*$/, '')).join('\n');

function block(src: string, marker: string, open = '{', close = '}'): string {
    const start = src.indexOf(marker);
    expect(start, `no "${marker}" in main.ts`).toBeGreaterThan(-1);
    const o = src.indexOf(open, start);
    let depth = 0;
    for (let i = o; i < src.length; i++) {
        if (src[i] === open) depth++;
        else if (src[i] === close && --depth === 0) return src.slice(start, i + 1);
    }
    throw new Error(`unbalanced after "${marker}"`);
}

describe('crash-vs-quit wiring in main.ts', () => {
    it('every crash source goes through recordCrash(event) → crashRecordFor with the quitting state', () => {
        // main-process exceptions: via net-error.ts's handler, whose fatal path is this recordCrash
        expect(CODE).toContain("recordCrash({ source: 'main-exception', thrown, origin })");
        expect(CODE).toContain("process.on('uncaughtException', createMainErrorHandler('uncaughtException', mainErrorDeps))");
        expect(CODE).toContain("process.on('unhandledRejection', createMainErrorHandler('unhandledRejection', mainErrorDeps))");
        // …and nothing registers a bare, unclassified handler next to it
        expect(CODE.match(/process\.on\('(uncaughtException|unhandledRejection)'/g)).toHaveLength(2);
        expect(CODE).toContain("recordCrash({ source: 'render-process-gone', details })");
        expect(CODE).toContain("recordCrash({ source: 'child-process-gone', details })");
        expect(CODE).toContain("recordCrash({ source: 'renderer-report', payload })");
        expect(block(CODE, 'const recordCrash = ')).toContain('crashRecordFor(event, sessionLifecycle.ignoresCrashes,');
        // No path builds a record without the gate.
        expect(CODE).not.toMatch(/pendingCrashes\.add\(crashFrom/);
        expect(CODE).not.toMatch(/\bcrashFrom(RenderGone|ChildGone|MainError|RendererReport)\(/);
    });

    it('the FIRST before-quit listener drops the marker (a throwing later listener cannot skip it)', () => {
        // Listeners run in registration order. Module top level (column 0)
        // registers before anything inside app.whenReady() (indented), so the
        // first column-0 one is the first to run.
        const topLevel = [...CODE.matchAll(/^app\.on\('before-quit'.*$/gm)].map(m => m[0]);
        expect(topLevel[0]).toBe("app.on('before-quit', () => beginQuit('before-quit'));");
        expect(topLevel.length).toBeGreaterThan(1);
        // will-quit keeps an idempotent fallback
        expect(block(CODE, "app.on('will-quit', () => {\n  try { secureStore.flush()")).toContain("beginQuit('before-quit')");
    });

    it('Restart & install drops the marker BEFORE handing over to the installer, and a failed install re-arms it', () => {
        const install = block(CODE, "ipcMain.handle('updater:quit-and-install'", '(', ')');
        const begin = install.indexOf("beginQuit('quit-and-install')");
        expect(begin).toBeGreaterThan(-1);
        expect(install.indexOf('autoUpdater.quitAndInstall(')).toBeGreaterThan(begin);
        const onError = block(CODE, "autoUpdater.on('error'", '(', ')');
        expect(onError).toMatch(/if \(installRequested\) \{[\s\S]*setIsQuitting\(false\);[\s\S]*sessionLifecycle\.cancelQuit\(\);/);
    });

    it('OS session end, OS shutdown and relaunch are quits', () => {
        expect(CODE).toContain("mainWindow.on('session-end', () => beginQuit('session-end'));");
        expect(CODE).toContain("powerMonitor.on('shutdown', () => beginQuit('os-shutdown'));");
        expect(block(CODE, "ipcMain.handle('app:relaunch'", '(', ')')).toMatch(/beginQuit\('relaunch'\);\s*app\.relaunch\(relaunchOptions\(/);
    });

    it('the marker is taken over only after the port is won — never before the second-instance hand-off', () => {
        const cw = block(CODE, 'async function createWindow(');
        const handoff = cw.indexOf('handOffToRunningInstance(');
        const exit0 = cw.indexOf('app.exit(0)');
        const serving = cw.indexOf('Serving dist/ on');
        expect(handoff).toBeGreaterThan(-1);
        expect(exit0).toBeGreaterThan(handoff);
        const starts = [...cw.matchAll(/startSessionMarker\(\);/g)].map(m => m.index!);
        // exactly two: the dev-server branch and right after a successful bind
        expect(starts).toHaveLength(2);
        const devBranch = cw.indexOf('if (url) {');
        expect(starts[0]).toBeGreaterThan(devBranch);
        expect(starts[0]).toBeLessThan(cw.indexOf('} else {', devBranch));
        expect(starts[1]).toBeGreaterThan(serving);
        expect(starts[1]).toBeGreaterThan(exit0);
        // and nowhere else in main.ts
        expect([...CODE.matchAll(/startSessionMarker\(\);/g)]).toHaveLength(2);
    });

    it('macOS re-creating the window reuses this process\'s server instead of handing off to itself + app.exit(0)', () => {
        const cw = block(CODE, 'async function createWindow(');
        const reuse = cw.indexOf('} else if (prodServerListening) {');
        expect(reuse).toBeGreaterThan(-1);
        expect(reuse).toBeLessThan(cw.indexOf('http.createServer('));
        expect(cw).toMatch(/Serving dist\/ on[^\n]*\n\s*prodServerListening = true;/);
    });

    it('a renderer gone during a quit is not "recovered" (no reload, no error dialog)', () => {
        const gone = block(CODE, "mainWindow.webContents.on('render-process-gone'", '(', ')');
        const guard = gone.indexOf('if (sessionLifecycle.isQuitting) {');
        expect(guard).toBeGreaterThan(-1);
        expect(gone.indexOf('dialog.showErrorBox')).toBeGreaterThan(guard);
        expect(gone.indexOf('webContents.reload()')).toBeGreaterThan(guard);
    });

    it('a Windows shutdown negotiation (query-session-end) suspects the end, never quits, never holds the OS up', () => {
        const q = block(CODE, "mainWindow.on('query-session-end'", '(', ')');
        expect(q).toContain('sessionLifecycle.suspectSessionEnd()');
        expect(q).toContain('sessionLifecycle.resumeAfterSuspectedEnd()');
        expect(q).not.toContain('beginQuit');         // cancellable: close-to-tray must keep hiding the window
        expect(q).not.toContain('preventDefault');    // never delay a shutdown
        expect(CODE).toMatch(/const SESSION_END_SUSPECT_MS = \d/);
    });

    it('the log-off exit code is a quit signal, handled before the crash record (and the GPU-restart signal ignores it)', () => {
        expect(block(CODE, 'const noteOsSessionEndExit = ')).toContain("beginQuit('session-end')");
        const childGone = block(CODE, "app.on('child-process-gone', (_e, details) => {", '(', ')');
        expect(childGone.indexOf('noteOsSessionEndExit(details)')).toBeGreaterThan(-1);
        expect(childGone.indexOf('noteOsSessionEndExit(details)')).toBeLessThan(childGone.indexOf('recordCrash('));
        const gone = block(CODE, "mainWindow.webContents.on('render-process-gone'", '(', ')');
        expect(gone.indexOf('noteOsSessionEndExit(details)')).toBeGreaterThan(-1);
        expect(gone.indexOf('noteOsSessionEndExit(details)')).toBeLessThan(gone.indexOf('recordCrash('));
    });

    it('a transient net::ERR rejection is logged as a diagnostics event, not recorded as a crash', () => {
        // The classification + "event, not crash" branch live in net-error.ts's
        // createMainErrorHandler (unit-tested in net-error.test.ts); main.ts must
        // route BOTH global handlers through it, with the freezeMonitor event sink.
        expect(CODE).toContain("process.on('unhandledRejection', createMainErrorHandler('unhandledRejection', mainErrorDeps))");
        expect(CODE).toContain("process.on('uncaughtException', createMainErrorHandler('uncaughtException', mainErrorDeps))");
        const deps = block(CODE, 'const mainErrorDeps = ');
        expect(deps).toContain('event: (name: string, ms: number, detail: string) => freezeMonitor.event(name, ms, detail)');
        expect(deps).toContain("source: 'main-exception'");
    });

    it('the marker stays off under the smoke test (no startup disk writes)', () => {
        expect(CODE).toMatch(/const SESSION_MARKER_ENABLED = !IS_SMOKE_TEST && /);
        expect(block(CODE, 'const sessionLifecycle = new SessionLifecycle(')).toContain('markerEnabled: SESSION_MARKER_ENABLED');
    });
});

describe('Linux / macOS quit paths drop the marker', () => {
    it('SIGTERM and SIGHUP (desktop-session logout, `kill`) are a quit request: marker dropped, then a normal quit', () => {
        const handler = block(CODE, 'const onTermSignal = ');
        expect(handler).toContain("beginQuit('signal')");
        expect(handler.indexOf("beginQuit('signal')")).toBeLessThan(handler.indexOf('app.quit()'));
        expect(CODE).toContain("process.on('SIGTERM', () => onTermSignal('SIGTERM'))");
        expect(CODE).toContain("process.on('SIGHUP', () => onTermSignal('SIGHUP'))");
    });
    it('a second signal while the quit is running ends the process (a stuck quit must not make kill useless)', () => {
        expect(block(CODE, 'const onTermSignal = ')).toContain('process.exit(0)');
    });
    it('macOS Cmd+Q / Dock Quit / the last window closing all reach before-quit (which drops the marker)', () => {
        // Cmd+Q and Dock > Quit raise app.quit() -> before-quit; window-all-closed only calls app.quit().
        const wac = block(CODE, "app.on('window-all-closed'");
        expect(wac).toContain('app.quit()');
        expect(wac).not.toMatch(/app\.exit\(/);
        expect(CODE).toContain("app.on('before-quit', () => beginQuit('before-quit'));");
    });
});

describe('unclean-exit classification wiring', () => {
    const start = block(CODE, 'const startSessionMarker = ');
    it('every unclean exit is judged before it can become a pending record, and a suppressed one is never added', () => {
        expect(start).toContain('judgeUncleanExit(uncleanLedger, deadSessionFrom(');
        expect(start).toMatch(/if \(verdict\.action === 'keep'\) pendingCrashes\.add\(crash, prev, verdict\.seen\)/);
        // the only other add is for non-unclean kinds / disabled marker
        expect(start.match(/pendingCrashes\.add\(/g)).toHaveLength(2);
    });
    it('the classifier is fed the real exe change time and OS uptime', () => {
        expect(start).toContain('classifyEnvNow(');
        expect(start).toContain('process.execPath');
        expect(start).toContain('os.uptime()');
    });
    it('the ledger is gated like the marker (no disk under the smoke test)', () => {
        expect(CODE).toMatch(/new UncleanLedgerStore\(fs, \(\) => path\.join\(app\.getPath\('userData'\), UNCLEAN_LEDGER_FILE\), SESSION_MARKER_ENABLED\)/);
    });
    it('the new modules never import from src/ (rootDir trap)', () => {
        for (const f of ['unclean-exit-classify.ts', 'unclean-exit-ledger.ts']) {
            const src = fs.readFileSync(path.resolve(__dirname, f), 'utf8');
            expect(src).not.toMatch(/from\s+['"]\.\.\/src\//);
        }
    });
});
