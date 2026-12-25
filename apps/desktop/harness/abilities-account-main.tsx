/* eslint-disable -- visual harness, not shipped */
// §36 Cipherline's account question, the real component. Serve with abilities-connections.vite.config.ts, then
// node harness/abilities-account-shots.mjs <outDir>.  ?variant=steam|unlinked|minecraft|noid & ?theme=light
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
import { ToastProvider } from '../src/contexts/ToastContext';
import { AccountSheetHost } from '../src/miniapps/abilities/account/AccountSheet';
import { askAccount } from '../src/miniapps/abilities/account/sheetState';

const q = new URLSearchParams(location.search);
const variant = q.get('variant') ?? 'steam';
const theme = q.get('theme');
if (theme) engine.applyTheme(themes.resolveTheme(theme as never));

createRoot(document.getElementById('root')!).render(
    <ToastProvider>
        <AccountSheetHost token="t" userId="u-me" />
    </ToastProvider>,
);
void askAccount({}, {
    installId: 'i1', appId: 'cl.racecontrol', app: variant === 'unlinked' ? 'Race Control for Very Long League Names' : 'Race Control',
    provider: variant === 'minecraft' ? 'minecraft' : 'steam', needs: variant === 'noid' ? 0 : variant === 'minecraft' ? 2 : 3,
    linked: variant !== 'unlinked', recheck: async () => false,
}).then((a) => { (window as any).__answer = a; });
