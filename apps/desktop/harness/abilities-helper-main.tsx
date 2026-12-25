/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import React from 'react';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import '../src/components/apps/apps.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { ClModal } from '../src/components/cl';
import { DialogBody, DialogHeader } from '../src/components/dialog/DialogFrame';
import { HelperSection } from '../src/miniapps/ui/helper/HelperSection';
import { RiskyDialog } from '../src/miniapps/ui/helper/HelperAsksHost';

/** ?state=none|waiting|claimed|expired|locked|nomatch|wrong|connected|lost|log|unreviewed|broken|risky  &theme=dark|light */
const q = new URLSearchParams(location.search);
const state = q.get('state') ?? 'none';
const HOUR = 3_600_000;
let gone = false;
const race = { id: 'h1', name: 'Race server in the garage', online: true, lastSeenMs: Date.now(), verified: true, plugins: ['assetto-corsa', 'monitor'] };
const rows = () => {
    if (gone) return [];
    if (['connected', 'log'].includes(state)) return [race, { ...race, id: 'h2', name: 'Printer', plugins: ['printer'] }];
    if (state === 'lost') return [{ ...race, online: false, lastSeenMs: Date.now() - 3 * HOUR }, { ...race, id: 'h3', name: 'Averyveryveryverylonghelpernamewithoutanyspacesatall1234567890', verified: false }];
    return [];
};
const manager: any = {
    list: async () => { if (state === 'broken') throw new Error('down'); return { helpers: rows(), mayManage: true, tier: state === 'unreviewed' ? 'unreviewed' : 'reviewed' }; },
    start: async () => ({ pairing: 'K7Q2M9XD', code: 'K7Q2M9XD-4TRB8WNA-C3HJ6VPE-Z5YF1GSK', expiresAtMs: Date.now() + (state === 'expired' ? 0 : 10 * 60_000) }),
    poll: async () => state === 'claimed' || state === 'nomatch' ? { state: 'claimed', words: ['amber', 'harbor', 'violin', 'glacier', 'pepper'], claim: {} } : state === 'wrong' ? { state: 'wrong_keys' } : state === 'locked' ? { state: 'locked' } : { state: 'waiting' },
    confirm: async () => {}, cancel: async () => {}, rename: async () => {}, disconnect: async () => { gone = true; },
    log: async () => ({ next: 7, entries: [
        { id: 9, atMs: Date.now() - HOUR, userId: 'u1', helper: 'h1', name: 'assetto-corsa.server.restart', outcome: 'done' },
        { id: 8, atMs: Date.now() - 2 * HOUR, userId: 'u2', helper: 'h2', name: 'printer.cancel', outcome: 'failed' },
        { id: 7, atMs: Date.now() - 5 * HOUR, userId: 'u9', helper: 'h1', name: 'assetto-corsa.session.next', outcome: 'unknown' },
    ] }),
};
const names: Record<string, string> = { u1: 'Mira', u2: 'Jonas with a rather long display name' };
const calls = [{ name: 'assetto-corsa.server.restart', label: 'Restarted the game server' }, { name: 'printer.cancel', label: 'Cancelled the print' }, { name: 'assetto-corsa.session.next', label: 'Skipped to the next session' }];

const theme = q.get('theme');
if (theme === 'light') engine.applyTheme(themes.resolveTheme('light' as never));

createRoot(document.getElementById('root')!).render(
    state === 'risky'
        ? <RiskyDialog ask={{ appName: 'Test bench', helperName: 'Home PC', label: 'Accept a player name', args: { player: 'Alex', motd: 'A long value that has to wrap inside the window and not push it wider than it is' }, answer: (yes) => { document.title = yes ? 'yes' : 'no'; } }} />
        : (
            <ClModal open onClose={() => {}} width={620} label="App settings" cardClassName="dlg-card">
                <DialogHeader title="Race Control" subtitle="App settings" />
                <DialogBody>
                    <div style={{ paddingBottom: 16 }}><HelperSection installId="i1" token="t" appName="Race Control" calls={calls} nameOf={(id) => names[id]} manager={manager} /></div>
                </DialogBody>
            </ClModal>
        ),
);
(window as any).__booted = true;
