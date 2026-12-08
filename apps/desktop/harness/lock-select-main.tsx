/* eslint-disable -- visual harness, not shipped */
// ?top=<px> pushes the settings block down, so the menu opens near the bottom of the window.
import { createRoot } from 'react-dom/client';
import { StrictMode } from 'react';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/modstate.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/settings-descent.css';
import '../src/styles/layout-drift.css';
import '../src/styles/night-dive.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/role-style.css';
import '../src/styles/theme-contrast.css';
import { loadWebFonts } from '../src/utils/webFonts';
import ScreenLockSettings from '../src/components/ScreenLockSettings';
import { useScreenLock } from '../src/hooks/useScreenLock';

loadWebFonts();
const top = Number(new URLSearchParams(location.search).get('top') ?? 0);
function Scene() {
    const screenLock = useScreenLock();
    // Mounted locked (PIN configured); the harness only wants the settings pane.
    const keybinds = { binds: {} } as any;
    return (
        <div style={{ paddingTop: top, width: 700, color: '#fff' }}>
            <ScreenLockSettings screenLock={screenLock} keybinds={keybinds} />
        </div>
    );
}
createRoot(document.getElementById('root')!).render(<StrictMode><Scene /></StrictMode>);
