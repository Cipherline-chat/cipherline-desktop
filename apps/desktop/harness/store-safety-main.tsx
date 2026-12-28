/* eslint-disable -- visual harness, not shipped */
/**
 * What the member sees after their data on this device was damaged (utils/storeSafety.ts): the REAL screens and dialogs
 * against a mocked host. ?v= picks one: lost, space, restoring, restored, restored-out, cut, midrun, replace, replace-both.
 * &long=1 makes every text 40 % longer, as a translation can be; &broken=1 pushes a button off the window on purpose.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/styles/brand-fonts.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import StoreLostScreen from '../src/components/StoreLostScreen';
import StorageOpeningScreen from '../src/components/StorageOpeningScreen';
import { StoreSafetyHost } from '../src/components/StoreSafetyHost';
import { ShrinkBackupModal } from '../src/components/ShrinkBackupModal';
import { describeLossHold } from '../src/services/backupLossGuard';
import { storeLoaded, storeOpened, storeSafetyBridge } from '../src/utils/storeSafety';

const q = new URLSearchParams(location.search);
let v = q.get('v') ?? 'lost';
const calls: string[] = ((window as any).calls = []);
const at = new Date('2026-12-28T09:41:00').getTime();
const notice = () => (v.startsWith('restored') ? { kind: 'restored', at } : v === 'cut' ? { kind: 'cut', at: null } : null);
const say = (name: string, answer?: unknown) => async () => { calls.push(name); return answer; };
(window as any).electronAPI = {
    relaunchApp: say('relaunch'),
    storeSafety: {
        info: async () => ({ lost: false, space: v === 'space', notice: notice(), hold: null }),
        opened: async () => (v === 'midrun' ? 'restart' : 'ok'),
        loaded: async () => 'ok',
        retry: say('retry', true), accept: say('accept', q.get('fail') !== '1'),
        seenNotice: say('seen'), releaseHold: say('release'), forget: say('forget'), showFolder: say('folder'),
    },
};

const behind = (
    <div style={{ display: 'grid', gridTemplateColumns: '72px 240px 1fr 240px', height: '100vh' }}>
        {['var(--cl-abyss)', 'var(--cl-deep)', 'var(--cl-hull, #141A2E)', 'var(--cl-deep)'].map((b, i) => <div key={i} style={{ background: b }} />)}
    </div>
);
function View() {
    if (v === 'lost' || v === 'space') return <StoreLostScreen space={v === 'space'} />;
    if (v === 'restoring') return <StorageOpeningScreen restoring />;
    if (v.startsWith('replace')) return <>{behind}<ShrinkBackupModal warning={describeLossHold(v === 'replace' ? ['local'] : ['local', 'drive'], 3)} onDecide={() => {}} /></>;
    return <>{behind}<StoreSafetyHost signedIn={v !== 'restored-out'} /></>;
}
const root = createRoot(document.getElementById('root')!);
let n = 0;
/** Show a view in the page that is already open (the shots script goes through all of them). */
const show = ((window as any).show = async (view: string, long = false) => {
    v = view;
    await storeLoaded('ok', 1);
    root.render(<React.StrictMode><View key={++n} /></React.StrictMode>);
    await new Promise((r) => setTimeout(r, 50));
    if (v === 'midrun') await storeOpened(storeSafetyBridge()!, true).catch(() => {});
    if (!long) return;
    await new Promise((r) => setTimeout(r, 50));
    const w = document.createTreeWalker(document.getElementById('root')!.ownerDocument.body, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) if (t.textContent!.trim().length > 1 && t.parentElement?.tagName !== 'SCRIPT') t.textContent += ' ' + t.textContent!.slice(0, Math.ceil(t.textContent!.length * 0.4));
});
void show(v, q.get('long') === '1').then(() => {
    if (q.get('broken') === '1') { const b = document.querySelector('button')!; b.style.position = 'relative'; b.style.left = '3000px'; }
    document.body.dataset.ready = '1';
});
