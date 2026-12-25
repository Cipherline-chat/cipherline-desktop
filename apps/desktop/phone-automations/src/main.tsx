/**
 * The page the phone apps open for `automations.edit`: the computer's own sheet (miniapps/automations/AutomationSheet.tsx), asked for the
 * same way the apps host asks for it, with every request going to the native app (install.ts).
 */
import { bridge } from './install';
import { createRoot, type Root } from 'react-dom/client';
// The computer's styles in the computer's order (src/main.tsx), minus what only its other screens use; phone.css last.
import '../../src/index.css';
import '../../src/styles/brand-fonts.css';
import '../../src/styles/cl-kit.css';
import '../../src/styles/cl-kit-ext.css';
import '../../src/styles/theme-light-kit.css';
import '../../src/styles/theme-light.css';
import '../../src/styles/i18n.css';
import { AutomationSheetHost } from '../../src/miniapps/automations/AutomationSheet';
import { sheetTitle } from '../../src/miniapps/automations/appAutomations';
import { dropSheet, openAutomationSheet } from '../../src/miniapps/automations/sheetState';
import { ToastProvider } from './stubs/ToastContext';
import { applyLook, loadLocale } from './look';
import { followViewport, startEachScreenAtTheTop, stepBack } from './phoneBehavior';
import { parseStart } from './startPayload';
import './phone.css';

declare global {
    interface Window {
        clStart: (payload: unknown) => boolean;
        clReply: (message: unknown) => void;
        clBack: () => boolean;
    }
}

let root: Root | null = null;
let generation = 0;
const onUnsaved = (value: boolean) => { bridge.post({ type: 'unsaved', value }); };

window.clReply = message => bridge.reply(message);
window.clBack = () => stepBack();

window.clStart = payload => {
    const p = parseStart(payload);
    if (!p) { bridge.post({ type: 'failed', reason: 'bad_start' }); return false; }
    const mine = ++generation;
    // A second start replaces the first: its sheet goes without a word, and its requests are dropped.
    dropSheet();
    root?.unmount();
    root = null;
    bridge.setSession({ serverId: p.serverId, mayCreateRoles: p.mayCreateRoles });
    applyLook(p);
    void loadLocale(p.locale).then(() => {
        if (mine !== generation) return;
        bridge.post({ type: 'title', title: sheetTitle(p.app.ref) });
        // The token is a placeholder: the adapter sends no headers, and the native app signs the requests itself.
        void openAutomationSheet({ serverId: p.serverId, installId: p.app.installId, appName: p.app.name, ref: p.app.ref, token: 'native', userId: p.userId })
            .then(saved => { if (mine === generation) bridge.post({ type: 'close', saved }); });
        root = createRoot(document.getElementById('root')!);
        root.render(
            <ToastProvider>
                <AutomationSheetHost mayCreateRoles={p.mayCreateRoles} onUnsaved={onUnsaved} />
            </ToastProvider>,
        );
    });
    return true;
};

followViewport();
startEachScreenAtTheTop();
bridge.post({ type: 'ready' });
