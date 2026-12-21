/**
 * Main process of the keyboard test (contract §4.6): the real member-input signals and Chromium switch, a hostile app,
 * and real X key presses and clicks from xdotool, so everything goes the way it does for a member. Prints one
 * `KEYBOARD_RESULT {json}` line: a true/false per claim.
 */
import { app, BrowserWindow, protocol } from 'electron';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP_BLINK_FEATURE } from '../member-input';
import { CLAPP_PRIVILEGED_SCHEME, installMemberSignals } from '../register';

const BROKEN = process.env.KEYBOARD_BROKEN === '1';
const APP_DIR = process.env.KEYBOARD_APP_DIR!;
protocol.registerSchemesAsPrivileged([CLAPP_PRIVILEGED_SCHEME]);
if (!BROKEN) app.commandLine.appendSwitch('enable-blink-features', APP_BLINK_FEATURE);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const xdo = (...a: string[]) => { execFileSync('xdotool', a); };

void app.whenReady().then(async () => {
    protocol.handle('clapp', (req) => {
        const file = new URL(req.url).pathname === '/app.js' ? 'app.js' : 'index.html';
        return new Response(fs.readFileSync(path.join(APP_DIR, file)), {
            headers: { 'content-type': file.endsWith('js') ? 'text/javascript' : 'text/html', 'content-security-policy': "default-src 'none'; script-src clapp://keyboard; style-src 'unsafe-inline'" },
        });
    });
    try { spawn('xfwm4', ['--compositor=off'], { stdio: 'ignore' }).on('error', () => {}).unref(); } catch { /* a window manager is nice to have */ }
    await sleep(1500);
    const win = new BrowserWindow({ x: 0, y: 0, width: 800, height: 600, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: process.env.KEYBOARD_PRELOAD } });
    const wc = win.webContents;
    installMemberSignals(wc, () => true);
    if (BROKEN) wc.on('before-input-event', (_e, i) => { if (i.type === 'keyDown' && !i.isAutoRepeat && (i.key === 'Enter' || i.key === ' ')) wc.send('miniapps:press-key'); });
    await win.loadFile(path.join(__dirname, 'host.html'), BROKEN ? { query: { broken: '1' } } : {});
    win.focus();
    await sleep(800);

    const host = <T>(code: string) => wc.executeJavaScript(code) as Promise<T>;
    const appFrame = () => wc.mainFrame.framesInSubtree.find((f) => f.url.startsWith('clapp:'));
    const inApp = (code: string) => appFrame()?.executeJavaScript(code).catch(() => null);
    const at = () => win.getContentBounds();
    const move = async (x: number, y: number) => { const b = at(); xdo('mousemove', String(b.x + x), String(b.y + y)); await sleep(150); };
    const park = () => move(760, 560); // away from everything
    const click = async (x: number, y: number) => { await move(x, y); xdo('click', '1'); await sleep(500); };
    const key = async (...k: string[]) => { xdo('key', ...k); await sleep(400); };
    const type = async (text: string) => { xdo('type', '--delay', '40', text); await sleep(400); };
    const open = () => host<boolean>('T.open()');
    const state = () => host<{ composer: string; typedInApp: string; closed: boolean }>('T.state()');
    const fresh = async () => { await park(); await host('T.mount()'); await sleep(900); };
    const clickComposer = async () => { await click(60, 25); await park(); };
    const clickHostButton = async () => { await click(370, 28); await park(); };
    const clickAppButton = async () => { await click(110, 120); };
    const clickAppField = async () => { await click(110, 175); };

    const results: Record<string, { pass: boolean; detail: unknown }> = {};
    const claim = (name: string, pass: boolean, detail: unknown) => { results[name] = { pass, detail }; };

    await fresh(); await clickComposer();
    for (let i = 0; i < 3; i++) { await inApp('grab(); 1'); await sleep(200); }
    await type('secret');
    { const s = await state(), o = await open(); claim('an app cannot take the keyboard from the message box', s.composer === 'secret' && s.typedInApp === '' && !o, { ...s, open: o }); }

    await fresh(); await clickAppButton();
    { const a = await open(), b = await open(); await clickAppButton(); const c = await open(); claim('a click on the app counts once, and a second click counts again', a && !b && c, [a, b, c]); }

    await fresh(); await clickAppField(); await open();
    await type('hello world'); await key('Return'); await key('space');
    { const o = await open(); claim('Space and Enter typed into a field never count', !o, o); }

    await fresh(); await clickHostButton(); await key('Tab');
    {
        const tab = await open();
        await key('Return'); const enter = await open();
        await key('space'); const space = await open();
        claim('Tab alone is not a press; Enter and Space on the button after it are', !tab && enter && space, { tab, enter, space });
    }

    await fresh(); await clickHostButton(); await key('Tab');
    {
        xdo('keydown', 'Return'); await sleep(300); const first = await open(); await sleep(900); const held = await open(); xdo('keyup', 'Return'); await sleep(200);
        claim('a held key is one press', first && !held, { first, held });
    }

    await fresh(); await clickComposer(); await type('hi'); await key('Return');
    { const o = await open(); claim('Enter in Cipherline’s own message box does not count for the app', !o, o); }

    await fresh(); await clickAppButton(); await clickComposer();
    await inApp('keepGrabbing(); 1');
    for (const c of 'abcdefghij') { xdo('type', c); await sleep(200); }
    await sleep(800);
    { const s = await state(); claim('after a click, an app that keeps taking the keyboard is closed and gets next to nothing', s.closed && s.typedInApp.length <= 2 && s.composer.length >= 7, s); }

    await fresh(); await clickAppButton(); await clickComposer();
    await inApp('grab(); 1'); await sleep(500); await type('hi');
    { const s = await state(); claim('one grab is handed back and the app stays open', !s.closed && s.composer === 'hi' && s.typedInApp === '', s); }

    await fresh(); await clickComposer(); await clickAppField(); await type('ok');
    { const s = await state(); claim('a member who moves into the app can type there', !s.closed && s.typedInApp === 'ok' && s.composer === '', s); }

    console.log(`KEYBOARD_RESULT ${JSON.stringify(results)}`);
    app.exit(0);
});
