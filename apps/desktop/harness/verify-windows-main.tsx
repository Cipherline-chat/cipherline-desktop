/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/settings-descent.css';
import '../src/styles/layout-drift.css';
import '../src/styles/theme-light.css';
import '../src/styles/brand-fonts.css';
import * as engine from '../src/theme/engine';
import { applyLanguage } from '../src/i18n/load';
import { SetupConfirmHost } from '../src/miniapps/verify/SetupConfirm';
import { confirmSetup } from '../src/miniapps/verify/confirmState';
import { InboxSheetHost } from '../src/miniapps/inbox/InboxSheets';
import { openInboxSheet } from '../src/miniapps/inbox/sheetState';
import { describeValues } from '../src/miniapps/runtime/inbox';
import { packAnswers } from '../../../packages/miniapps-builtin/verification/src/written';

/** ?d=apply|long|undo|answers  &theme=dark|light  &lang=en|de|pseudo. The lines are the ones verify.setup.service.ts writes. */
const q = new URLSearchParams(location.search), d = q.get('d') ?? 'apply', theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);

const APPLY = [
    'Make a role "Verified".',
    'Give "Verified" to the 214 people who are here already.',
    'Hide 23 channels from people without "Verified".',
    'Keep #rules and the channel "Check-in" open to everybody.',
    'Switch on two automations: passing the check gives "Verified", losing the pass takes it back.',
    '3 newcomers have not passed yet. They will only see this app and the rules until they do.',
];
const LONG = [...APPLY, ...Array.from({ length: 9 }, (_, i) => `Stays open to everybody because of its own setting: #a-channel-with-a-really-long-name-that-does-not-want-to-wrap-${i + 1}, #welcome-and-introductions-${i + 1}.`)];
const answers = packAnswers([{ id: 'a', q: 'How did you find us?' }, { id: 'b', q: 'What would you like to do here?' }], { a: 'A friend from the sailing club', b: 'Share pictures of the harbour in the morning, and maybe join the walk on Sunday if there is still a place. '.repeat(3) });
const w = window as any;
void (async () => {
    await applyLanguage((q.get('lang') ?? 'en') as any);
    createRoot(document.getElementById('root')!).render(<div style={{ height: '100vh', background: 'var(--cl-deep)' }}><SetupConfirmHost /><InboxSheetHost /></div>);
    const said = (x: unknown) => { w.__said = x; };
    if (d === 'answers') void openInboxSheet({ kind: 'send', app: 'Verification', readers: [{ name: 'Ann', devices: 2, isNew: true, warn: false }, { name: 'Lou', devices: 1, isNew: false, warn: false }], code: '48213 99107 55310', first: true, reset: false, values: describeValues(answers), files: [] }, {}).then(said);
    else void confirmSetup('i', 'Verification')({ what: d === 'undo' ? 'undo' : 'apply', lines: d === 'long' ? LONG : APPLY } as any).then(said);
    w.__ready = true;
})();
