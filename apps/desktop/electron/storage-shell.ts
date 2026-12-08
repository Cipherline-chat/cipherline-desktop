/**
 * The storage shell: a minimal Electron app that electron/entry.ts loads
 * INSTEAD of main.ts when
 *   - the user's chosen storage folder is missing (drive unplugged, share
 *     offline, a different disk on the same letter), or
 *   - a storage move is in flight (the copy must run while the app — and
 *     Chromium's handles on the profile — are NOT running).
 * Design: docs/plans/desktop-storage-location.md §3–4.
 *
 * It never opens the user's real profile: its own userData is
 * `<bootstrap>/storage-shell`. Its one window is sandboxed, context-isolated,
 * node-less, loads a data: page under `default-src 'none'` (hashed inline
 * script), and talks to main through a three-function preload. Every IPC
 * message is checked to come from that window's main frame.
 */
import * as fs from 'fs';
import * as path from 'path';
import { app, BrowserWindow, dialog, ipcMain, session, type IpcMainEvent } from 'electron';
import {
    SHELL_PROFILE_DIR, readJournal, readPointer, writePointer, clearPointer, type BootDecision, type MoveJournal,
} from './storage-location';
import { runMove, rollbackMove, locateStoreDir, setAsideBootstrapProfile, MoveError, type MoveProgress } from './storage-move';
import { checkStoreAsync } from './storage-probe';
import { storageShellHtml, viewForPage, moveErrorText, type ShellView } from './storage-shell-page';
import { relaunchOptions } from './keyring-ipc';
import { lockPageZoom } from './page-zoom-lock';
import { bootPalette } from './theme-boot';

type ShellDecision = Extract<BootDecision, { kind: 'missing' } | { kind: 'move' }>;

const RETRY_TIMEOUT_MS = 10_000;

export function runStorageShell(bootstrapDir: string, decision: ShellDecision): void {
    const profile = path.join(bootstrapDir, SHELL_PROFILE_DIR);
    try { fs.mkdirSync(profile, { recursive: true, mode: 0o700 }); } catch { /* setPath reports it */ }
    app.setPath('userData', profile);
    app.setPath('sessionData', profile);

    // One shell at a time (a second launch during a move must not start a second copy).
    if (!app.requestSingleInstanceLock()) {
        app.exit(0);
        return;
    }

    let win: BrowserWindow | null = null;
    let view: ShellView = decision.kind === 'missing'
        ? { mode: 'missing', dir: decision.dir, reason: decision.reason, busy: null, notice: null }
        : {
            mode: 'move', from: decision.journal.from, to: decision.journal.to, toDefault: decision.journal.toDefault,
            stage: 'waiting', done: 0, total: 0, cancelling: false, error: null, finished: null,
        };
    let expectedStoreId = decision.kind === 'missing' ? decision.storeId : null;
    let moveAbort: AbortController | null = null;
    let moveRunning = false;

    const push = () => {
        if (win && !win.isDestroyed()) win.webContents.send('storage-shell:view', viewForPage(view));
    };
    const setView = (patch: Partial<ShellView>) => {
        view = { ...view, ...patch } as ShellView;
        push();
    };
    const relaunch = () => {
        app.relaunch(relaunchOptions(process.env, process.argv));
        app.exit(0);
    };

    // ── Missing mode ───────────────────────────────────────────────────────
    const retry = async () => {
        if (view.mode !== 'missing' || view.busy) return;
        setView({ busy: 'retry', notice: null });
        let pointer;
        try {
            pointer = readPointer(fs, bootstrapDir);
        } catch {
            setView({ busy: null, reason: 'pointer-corrupt', notice: 'Still can’t read the location setting. Use “Find the folder…” to point Cipherline at your data.' });
            return;
        }
        if (!pointer) { relaunch(); return; } // the setting was cleared: the default folder is the location again
        const r = await checkStoreAsync(pointer.path, pointer.storeId, RETRY_TIMEOUT_MS);
        if (r === 'ok') { relaunch(); return; }
        expectedStoreId = pointer.storeId;
        setView({ busy: null, dir: pointer.path, reason: r, notice: 'Still not reachable.' });
    };

    const locate = async () => {
        if (view.mode !== 'missing' || view.busy || !win) return;
        setView({ busy: 'locate', notice: null });
        try {
            const res = await dialog.showOpenDialog(win, {
                title: 'Find your Cipherline data folder',
                buttonLabel: 'Use this folder',
                properties: ['openDirectory', 'dontAddToRecent'],
            });
            const picked = res.canceled ? null : res.filePaths[0];
            if (!picked) { setView({ busy: null }); return; }
            const found = locateStoreDir(fs, picked);
            if (!found) {
                setView({ busy: null, notice: 'That folder doesn’t hold Cipherline data. Pick the “Cipherline” folder your history was moved to.' });
                return;
            }
            if (expectedStoreId && found.storeId !== expectedStoreId) {
                const { response } = await dialog.showMessageBox(win, {
                    type: 'warning',
                    buttons: ['Cancel', 'Use this folder'],
                    defaultId: 0,
                    cancelId: 0,
                    noLink: true,
                    title: 'Different data folder',
                    message: 'This is a different Cipherline data folder.',
                    detail: 'It isn’t the one this computer was last using. If it came from another computer, its keys may not unlock here and you’ll need your recovery key.\n\nUse it anyway?',
                });
                if (response !== 1) { setView({ busy: null }); return; }
            }
            writePointer(fs, bootstrapDir, { path: found.dir, storeId: found.storeId });
            relaunch();
        } catch (e) {
            setView({ busy: null, notice: `Couldn’t use that folder: ${(e as Error)?.message ?? 'unknown error'}` });
        }
    };

    const useDefault = async () => {
        if (view.mode !== 'missing' || view.busy) return;
        setView({ busy: 'default', notice: null });
        try {
            // Anything left in the default folder (an old copy whose cleanup failed) is set
            // aside, never reused and never deleted.
            await setAsideBootstrapProfile(bootstrapDir);
            clearPointer(fs, bootstrapDir);
            relaunch();
        } catch (e) {
            setView({ busy: null, notice: `Couldn’t switch to the default location: ${(e as Error)?.message ?? 'unknown error'}` });
        }
    };

    // ── Move mode ──────────────────────────────────────────────────────────
    const currentJournal = (): MoveJournal | null => {
        try { return readJournal(fs, bootstrapDir); } catch { return null; }
    };

    const startMove = (journal: MoveJournal) => {
        if (moveRunning) return;
        moveRunning = true;
        moveAbort = new AbortController();
        setView({ stage: 'waiting', done: 0, total: 0, cancelling: false, error: null, finished: null });
        let lastPush = 0;
        const onProgress = (p: MoveProgress) => {
            if (view.mode !== 'move') return;
            const t = Date.now();
            const stageChanged = p.stage !== view.stage;
            view = { ...view, stage: p.stage, done: p.done, total: p.total };
            if (stageChanged || t - lastPush > 100) { lastPush = t; push(); }
        };
        runMove(journal, { bootstrapDir }, onProgress, moveAbort.signal)
            .then(res => {
                moveRunning = false;
                setView({ finished: { leftover: res.leftover }, cancelling: false });
                if (!res.leftover) setTimeout(relaunch, 1200);
            })
            .catch(async (e: unknown) => {
                moveRunning = false;
                if (e instanceof MoveError && e.code === 'cancelled') {
                    const j = currentJournal() ?? journal;
                    await rollbackMove(j, { bootstrapDir }).catch(() => false);
                    relaunch();
                    return;
                }
                const code = e instanceof MoveError ? e.code : 'unexpected';
                process.stderr.write(`[storage-shell] move failed: ${(e as Error)?.message}\n`);
                setView({ error: { code, text: moveErrorText(code) }, cancelling: false });
            });
    };

    const cancelMove = () => {
        if (view.mode !== 'move' || !moveRunning || !moveAbort) return;
        if (view.stage === 'switching' || view.stage === 'cleaning') return; // past the point of no return
        setView({ cancelling: true });
        moveAbort.abort();
    };

    const retryMove = () => {
        if (view.mode !== 'move' || moveRunning) return;
        const j = currentJournal();
        if (!j) { relaunch(); return; }
        startMove(j);
    };

    const rollback = async () => {
        if (view.mode !== 'move' || moveRunning) return;
        const j = currentJournal();
        if (j) await rollbackMove(j, { bootstrapDir }).catch(() => false);
        relaunch();
    };

    // ── IPC (only from our window's main frame) ────────────────────────────
    const fromShell = (e: IpcMainEvent) => !!win && !win.isDestroyed()
        && e.sender.id === win.webContents.id && e.senderFrame === win.webContents.mainFrame;

    ipcMain.on('storage-shell:ready', (e) => {
        if (!fromShell(e)) return;
        push();
        if (decision.kind === 'move' && !moveRunning && view.mode === 'move' && !view.error && !view.finished) {
            startMove(decision.journal);
        }
    });
    ipcMain.on('storage-shell:act', (e, name: unknown) => {
        if (!fromShell(e) || typeof name !== 'string') return;
        switch (name) {
            case 'retry': void retry(); break;
            case 'locate': void locate(); break;
            case 'use-default': void useDefault(); break;
            case 'quit': if (!moveRunning) app.quit(); break;
            case 'cancel': cancelMove(); break;
            case 'retry-move': retryMove(); break;
            case 'rollback': void rollback(); break;
            case 'relaunch': if (!moveRunning) relaunch(); break;
            default: break;
        }
    });

    app.on('second-instance', () => {
        if (!win || win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
    });
    app.on('window-all-closed', () => app.quit());

    app.whenReady().then(() => {
        // Nothing in this profile ever needs a permission.
        session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
        session.defaultSession.setPermissionCheckHandler(() => false);
        win = new BrowserWindow({
            width: 580,
            height: 560,
            minWidth: 460,
            minHeight: 460,
            show: false,
            center: true,
            title: 'Cipherline',
            backgroundColor: bootPalette().abyss,
            autoHideMenuBar: true,
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                webSecurity: true,
                spellcheck: false,
                preload: path.join(__dirname, 'storage-shell-preload.js'),
            },
        });
        win.removeMenu();
        win.setContentProtection(true);
        lockPageZoom(win.webContents);
        win.webContents.on('will-navigate', ev => ev.preventDefault());
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.once('ready-to-show', () => win?.show());
        win.on('close', (ev) => {
            // Closing mid-copy is safe (the move resumes next launch), but say so rather than vanish.
            if (!moveRunning || !win) return;
            const choice = dialog.showMessageBoxSync(win, {
                type: 'question',
                buttons: ['Keep moving', 'Close'],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
                title: 'Close Cipherline?',
                message: 'The move isn’t finished.',
                detail: 'Your data stays in the old folder, and the move picks up again the next time you open Cipherline.',
            });
            if (choice === 0) ev.preventDefault();
        });
        win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(storageShellHtml())).catch((e: unknown) => {
            process.stderr.write(`[storage-shell] page failed to load: ${(e as Error)?.message}\n`);
        });
    }).catch((e: unknown) => {
        process.stderr.write(`[storage-shell] failed to start: ${(e as Error)?.message}\n`);
        app.exit(1);
    });
}
