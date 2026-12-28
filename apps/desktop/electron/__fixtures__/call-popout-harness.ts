/**
 * Test only (call-popout.electron.test.ts): the real host module in a real Electron, with a page, an app-like frame and a
 * website's frame that all try to open windows. Prints one line, `POPOUT_RESULT {json}`.
 */
import { app, BrowserWindow, ipcMain, screen, session } from 'electron';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createCallPopout } from '../call-popout';
import { popoutMay, type PopoutPlaces } from '../call-popout-policy';
import { isTrustedSenderUrl } from '../ipc-guard';

const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
async function until(f: () => boolean, ms = 5_000) { for (let t = 0; t < ms; t += 25) { if (f()) return true; await wait(25); } return false; }

const FRAME = `<!doctype html><title>frame</title><script>
addEventListener('message', (e) => { if (!e.data || !e.data.go) return; const out = {};
  for (const [k, a] of Object.entries(e.data.go)) { try { out[k] = window.open(...a) ? 'opened' : 'null'; } catch (x) { out[k] = 'threw'; } }
  let bridge = 'none'; try { if (window.electronAPI) bridge = 'own'; else if (parent.electronAPI) bridge = 'parent'; } catch (x) { /* another origin */ }
  parent.postMessage({ frame: e.data.id, out, bridge }, '*'); });
</script>`;
const PAGE = (other: string) => `<!doctype html><title>app</title><body>
<iframe id="app" sandbox="allow-scripts" src="/frame"></iframe>
<iframe id="embed" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-same-origin" src="${other}/frame"></iframe></body>`;

async function main() {
    const out: Record<string, unknown> = {};
    const serve = () => new Promise<string>((done) => {
        const s = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(q.url === '/frame' ? FRAME : PAGE(others[0] ?? '')); });
        s.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
    });
    const others: string[] = [];
    others.push(await serve());
    const origin = await serve();
    const port = Number(new URL(origin).port);

    // The same guard main.ts puts around every channel.
    const refused: string[] = [];
    const guarded = {
        handle: (ch: string, f: (e: Electron.IpcMainInvokeEvent, ...a: unknown[]) => unknown) => ipcMain.handle(ch, (e, ...a) => {
            if (!isTrustedSenderUrl(e.senderFrame?.url, undefined, port)) { refused.push(ch); throw new Error('untrusted'); } return f(e, ...a);
        }),
        on: (ch: string, f: (e: Electron.IpcMainEvent, ...a: unknown[]) => void) => ipcMain.on(ch, (e, ...a) => { if (isTrustedSenderUrl(e.senderFrame?.url, undefined, port)) f(e, ...a); else refused.push(ch); }),
    } as unknown as typeof ipcMain;

    let stored: PopoutPlaces | null = null;
    const logs: string[] = [];
    const host = createCallPopout({
        ipcMain: guarded, displays: () => screen.getAllDisplays(), displayFor: (r) => screen.getDisplayMatching(r),
        chrome: () => ({ backgroundColor: 'black', titleBarStyle: 'hidden' }),
        fullscreen: () => ({ active: () => false }), read: () => stored, write: (p) => { stored = p; }, log: (l) => logs.push(l),
    });
    const asked: string[] = [];
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, d) => {
        if (wc.id === host.window()?.webContents.id) { asked.push(permission); return cb(popoutMay(permission, d.isMainFrame)); }
        cb(false);
    });

    const newMain = async () => {
        const w = new BrowserWindow({ width: 900, height: 600, show: true, webPreferences: { preload: process.env.POPOUT_PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
        host.attach(w);
        await w.loadURL(origin);
        return w;
    };
    let main = await newMain();
    const js = <T,>(code: string): Promise<T> => main.webContents.executeJavaScript(code, true) as Promise<T>;
    const count = () => BrowserWindow.getAllWindows().length;
    const tryOpen = async (code: string) => { const n = count(); const got = await js<string>(code); await wait(150); return `${got}/${count() - n}`; };
    const OPEN = `(async () => { const n = await electronAPI.callPopout.ticket(); window.kid = window.open('about:blank', n, 'popup'); return window.kid ? 'opened' : 'null'; })()`;

    // ── What must not open ──
    out.noTicket = await tryOpen(`window.open('about:blank', 'x', 'popup') ? 'opened' : 'null'`);
    out.prefixOnly = await tryOpen(`window.open('about:blank', 'cl-call-', 'popup') ? 'opened' : 'null'`);
    out.website = await tryOpen(`(async () => { const n = await electronAPI.callPopout.ticket(); return window.open('${others[0]}/', n, 'popup') ? 'opened' : 'null'; })()`);
    out.usedUp = await tryOpen(`(async () => { const n = await electronAPI.callPopout.ticket(); window.open('${others[0]}/', n, 'popup'); return window.open('about:blank', n, 'popup') ? 'opened' : 'null'; })()`);
    out.features = await tryOpen(`(async () => { const n = await electronAPI.callPopout.ticket(); return window.open('about:blank', n, 'popup,nodeIntegration=yes,preload=/tmp/x.js') ? 'opened' : 'null'; })()`);
    out.link = await tryOpen(`(async () => { const n = await electronAPI.callPopout.ticket(); const a = document.createElement('a'); a.href = '${others[0]}/'; a.target = n; document.body.append(a); a.click(); a.remove(); return 'null'; })()`);
    const frames = await js<{ frame: string; out: Record<string, string>; bridge: string }[]>(`(async () => {
        await electronAPI.callPopout.ticket(); // one is out while they try
        const got = []; const done = new Promise((r) => { addEventListener('message', (e) => { if (e.data && e.data.frame) { got.push(e.data); if (got.length === 2) r(); } }); setTimeout(r, 4000); });
        const go = { blank: ['about:blank', 'x', 'popup'], guess: ['about:blank', 'cl-call-guess', 'popup'], plain: ['about:blank'], site: ['${others[0]}/', '_blank'] };
        for (const id of ['app', 'embed']) document.getElementById(id).contentWindow.postMessage({ go, id }, '*');
        await done; return got; })()`);
    out.frames = frames;
    out.windowsAfterRefusals = count();

    // ── The one that may ──
    out.opened = await tryOpen(OPEN);
    const kid = host.window();
    if (!kid) throw new Error('the window did not open');
    const kidWc = kid.webContents;
    const inKid = <T,>(code: string, gesture = true): Promise<T> => kidWc.executeJavaScript(code, gesture) as Promise<T>;
    const prefs = (kidWc as unknown as { getLastWebPreferences(): Record<string, unknown> }).getLastWebPreferences();
    out.prefs = Object.fromEntries(['sandbox', 'contextIsolation', 'nodeIntegration', 'nodeIntegrationInSubFrames', 'nodeIntegrationInWorker', 'webviewTag', 'webSecurity', 'preload'].map((k) => [k, prefs[k] ?? null]));
    out.kidGlobals = await inKid(`({ electronAPI: typeof window.electronAPI, require: typeof require, process: typeof process, module: typeof module, url: location.href })`);
    out.sameProcess = kidWc.getOSProcessId() === main.webContents.getOSProcessId();
    out.reachable = await js(`(() => { kid.document.body.innerHTML = '<p id=hi>hi</p>'; return kid.document.getElementById('hi').textContent; })()`);
    out.second = await tryOpen(`(async () => { const n = await electronAPI.callPopout.ticket(); return window.open('about:blank', n, 'popup') ? 'opened' : 'null'; })()`);
    const before = count();
    out.kidOpens = await inKid(`[window.open('about:blank','y','popup'), window.open('${others[0]}/'), window.open('about:blank')].map((w) => w ? 'opened' : 'null')`);
    await js(`(() => { const a = kid.document.createElement('a'); a.href = '${others[0]}/'; a.target = '_blank'; kid.document.body.append(a); a.click(); a.target = ''; a.click(); })()`);
    await inKid(`void (location.href = '${others[0]}/')`).catch(() => undefined);
    await wait(400);
    out.kidWindows = count() - before;
    out.kidUrl = kidWc.getURL() || 'about:blank';
    out.kidStill = await js(`!!kid.document.getElementById('hi')`);
    out.kidMedia = await inKid(`navigator.mediaDevices ? navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'granted', (e) => e.name) : 'no mediaDevices'`);
    out.kidFull = await inKid(`document.documentElement.requestFullscreen().then(() => !!document.fullscreenElement, (e) => String(e))`);
    await inKid(`document.exitFullscreen().catch(() => 0)`);
    out.asked = asked;
    // Channels cannot be reached from in there; if they could, the guard refuses an empty page.
    out.guardRefusesBlank = !isTrustedSenderUrl('about:blank', undefined, port) && !isTrustedSenderUrl('', undefined, port);

    // ── On top, remembered place, privacy setting ──
    await js(`electronAPI.callPopout.control('always-on-top', true)`);
    await until(() => stored?.alwaysOnTop === true);
    out.onTop = [kid.isAlwaysOnTop(), stored?.alwaysOnTop];
    kid.setBounds({ x: 40, y: 50, width: 700, height: 420 });
    await until(() => !!stored?.last && stored.on[stored.last].width === 700, 3_000);
    const work = screen.getPrimaryDisplay().workArea;
    out.placeSaved = stored?.last ? [stored.on[stored.last].width, stored.on[stored.last].height, stored.on[stored.last].x + work.x, stored.on[stored.last].y + work.y] : null;
    const protections: boolean[] = [];
    const real = kid.setContentProtection.bind(kid);
    kid.setContentProtection = (on: boolean) => { protections.push(on); real(on); };
    host.setContentProtection(true); host.setContentProtection(false);
    out.protections = protections;

    // ── Its life ──
    await js(`window.states = []; electronAPI.callPopout.onState((s) => states.push(s.open)); 0`);
    kid.close();
    out.closedByMember = await until(() => !host.window());
    await wait(100);
    out.told = await js(`[states.at(-1), kid.closed]`);
    out.again = await tryOpen(OPEN);
    out.samePlace = host.window()?.getBounds();
    await js(`history.pushState({}, '', '/channel/1')`); await wait(200);
    out.routeChangeKeeps = !!host.window();
    await js(`electronAPI.callPopout.control('close')`);
    out.closedByApp = await until(() => !host.window());
    await tryOpen(OPEN);
    main.webContents.reload();
    out.closedByReload = await until(() => !host.window());
    await until(() => !main.webContents.isLoading()); await wait(200);
    out.afterReload = await tryOpen(OPEN);
    main.webContents.forcefullyCrashRenderer();
    out.closedByCrash = await until(() => !host.window());
    main.destroy();
    main = await newMain();
    out.newMain = await tryOpen(OPEN);
    main.close();
    out.closedWithApp = await until(() => count() === 0);
    out.refused = refused;
    out.logs = logs;
    console.log(`POPOUT_RESULT ${JSON.stringify(out)}`);
}

// A microphone that exists, so "no" is the permission's answer.
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.on('window-all-closed', () => { /* the harness decides */ });
app.whenReady().then(main).catch((e: unknown) => { console.log(`POPOUT_RESULT ${JSON.stringify({ error: String((e as Error)?.stack ?? e) })}`); }).finally(() => app.exit(0));
setTimeout(() => app.exit(3), 80_000);
