/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import React from 'react';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';

const q = new URLSearchParams(location.search);
const calls: Array<[string, any]> = [];
let push: (v: any) => void = () => {};
const base = { installId: 'i1', appName: 'Race Control', waiting: false, resumable: false, keep: false };
const ROWS = [
    { ...base, id: 't-1', name: 'monza-track-pack-with-a-very-long-file-name-that-has-to-be-cut-somewhere-v2.7z', direction: 'up', site: 'files.a-rather-long-subdomain.racecontrol.example.com', state: 'running', done: 420_000_000, total: 1_300_000_000 },
    { ...base, id: 't-2', name: 'results-2026-12-24.json', direction: 'down', site: 'files.racecontrol.example.com', state: 'running', waiting: true, done: 0, total: null },
    { ...base, id: 't-3', name: 'replay.acreplay', direction: 'down', site: 'files.racecontrol.example.com', state: 'failed', fail: 'connection', resumable: true, done: 90_000_000, total: 200_000_000 },
    { ...base, id: 't-4', name: 'setup.ini', direction: 'down', site: 'files.racecontrol.example.com', state: 'done', done: 2048, total: 2048 },
    { ...base, id: 't-5', name: 'skin.zip', direction: 'up', site: 'files.racecontrol.example.com', state: 'failed', fail: 'status', status: 413, done: 0, total: 900 },
];
(window as any).electronAPI = {
    miniapps: {
        files: async (op: string, args: any) => { calls.push([op, args]); if (op === 'cancel') push({ ...ROWS.find((r) => r.id === args.id), state: 'canceled' }); if (op === 'keep') push({ ...ROWS.find((r) => r.id === args.id), keep: args.keep }); return { ok: true, value: op === 'list' ? [] : true }; },
        filesTakeDrop: async () => ({ ok: true, value: { files: [{ h: 'f-aaaaaaaa', name: 'mod.zip', size: 3, mime: 'application/zip' }], skipped: 1 } }),
        onTransfer: (cb: (v: any) => void) => { push = cb; return () => {}; },
    },
};
(window as any).__calls = calls;

async function boot() {
    const [{ FilesHost }, { ToastProvider }, targets, share, { registerMentionsLinks }] = await Promise.all([
        import('../src/miniapps/abilities/files/FilesHost'),
        import('../src/contexts/ToastContext'),
        import('../src/miniapps/abilities/files/targets'),
        import('../src/miniapps/abilities/files/share'),
        import('../src/miniapps/mentions/host'),
    ]);
    registerMentionsLinks({
        channels: () => ['general', 'race-night', 'setups-and-skins-for-the-endurance-championship-2027-season-one', 'clips'].map((name, i) => ({ channel_id: `c${i}`, server_id: 's1', name, kind: 'text', position: i, my_permissions: 0xffffffff })),
        openChannel: (_s: string, id: string) => { (window as any).__opened = id; return true; },
    } as never);
    const FakeApp = () => (
        <div style={{ display: 'flex', height: '100vh', color: 'var(--cl-muted)', background: 'var(--cl-abyss)', font: '14px Nunito, sans-serif' }}>
            <div style={{ width: 312, background: 'var(--cl-deep)', flex: 'none' }} />
            <div style={{ flex: 1, position: 'relative' }}>
                <div className="mapp-layer"><div className="mapp-positioned" data-mapp-view="i1" style={{ position: 'absolute', inset: '56px 16px 16px 16px', background: 'var(--cl-deep)', borderRadius: 12, padding: 16 }}>The app's frame</div></div>
            </div>
        </div>
    );
    createRoot(document.getElementById('root')!).render(<ToastProvider><FakeApp /><FilesHost /></ToastProvider>);
    const theme = q.get('theme');
    if (theme) engine.applyTheme(themes.resolveTheme(theme as never));
    (window as any).__h = {
        rows: () => ROWS.forEach((r) => push(r)),
        target: (got: (x: any) => void) => targets.setDropTarget('o1', { frame: { owner: 'o1', release_id: 'r', install_id: 'i1' }, appName: 'Race Control', dropped: (f) => { (window as any).__dropped = f; } }),
        share: () => share.openShare({ serverId: 's1', appName: 'Race Control', name: 'a-very-long-setup-file-name-that-must-wrap-or-be-cut-nicely-gt3-monza.ini', size: 100, load: async (p) => { p(1); return new File(['x'], 'setup.ini'); }, done: () => { (window as any).__shareDone = true; } }),
    };
    (window as any).__booted = true;
}
boot();
