import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { UpdateQuitGate, canStartInstall, closeMayBeVetoed } from './update-quit';

describe('UpdateQuitGate', () => {
    it('is off, turns on at begin(), and off again on cancel() (install failed)', () => {
        const g = new UpdateQuitGate();
        expect(g.active).toBe(false);
        g.begin();
        expect(g.active).toBe(true);
        g.cancel();
        expect(g.active).toBe(false);
    });
});

describe('closeMayBeVetoed', () => {
    it('a normal close can be hidden to the tray / confirmed', () => {
        expect(closeMayBeVetoed({ updateQuitActive: false, isQuitting: false })).toBe(true);
    });
    it('the update quit lets the close proceed even if isQuitting was reset', () => {
        expect(closeMayBeVetoed({ updateQuitActive: true, isQuitting: false })).toBe(false);
    });
    it('any quit lets the close proceed', () => {
        expect(closeMayBeVetoed({ updateQuitActive: false, isQuitting: true })).toBe(false);
    });
});

describe('canStartInstall', () => {
    it('only a finished download may be installed', () => {
        expect(canStartInstall('ready')).toBe(true);
        for (const p of ['idle', 'available', 'downloading', 'retrying', 'failed', 'manual']) {
            expect(canStartInstall(p)).toBe(false);
        }
    });
});

// main.ts cannot load under vitest: pin the wiring.
const MAIN = fs.readFileSync(path.resolve(__dirname, 'main.ts'), 'utf8');
function body(marker: string, len = 2600): string {
    const i = MAIN.indexOf(marker);
    expect(i, `no "${marker}"`).toBeGreaterThan(-1);
    return MAIN.slice(i, i + len);
}

describe('main.ts wiring', () => {
    it('the main window close handler consults the update-quit gate before hiding or asking', () => {
        const h = body("mainWindow.on('close'");
        expect(h).toContain('closeMayBeVetoed({ updateQuitActive: updateQuit.active, isQuitting })');
        expect(h.indexOf('closeMayBeVetoed')).toBeLessThan(h.indexOf('e.preventDefault()'));
    });
    it('updater:quit-and-install refuses before hiding the window unless the download is ready, then sets the gate', () => {
        const h = body("ipcMain.handle('updater:quit-and-install'", 4200);
        const check = h.indexOf('canStartInstall(updateState.phase)');
        expect(check).toBeGreaterThan(-1);
        expect(check).toBeLessThan(h.indexOf('mainWindow.hide()'));
        expect(check).toBeLessThan(h.indexOf('autoUpdater.quitAndInstall'));
        expect(h.indexOf('updateQuit.begin()')).toBeGreaterThan(check);
        expect(h).toContain("process.platform === 'darwin'");
    });
    it('a failed install clears the gate', () => {
        expect(body("if (installRequested) {\n        installCoordinator.onInstallFailed()", 900)).toContain('updateQuit.cancel()');
    });
});
