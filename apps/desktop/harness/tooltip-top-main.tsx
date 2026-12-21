/* eslint-disable -- harness, not shipped */
// Hover tips for buttons in the title-bar band must open sideways, never under the
// window controls (emulated here as an opaque 3-button strip above everything).
import { createRoot } from 'react-dom/client';
import React from 'react';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-ext.css';
import { useClTooltip } from '../src/components/cl/useClTooltip';

function Btn({ id, tip, style }: { id: string; tip: string; style: React.CSSProperties }) {
    const { anchorProps, tooltip } = useClTooltip(tip);
    return <>
        <button id={id} {...anchorProps} style={{ position: 'fixed', width: 32, height: 28, background: '#1c2340', color: '#F4F7FF', border: '1px solid #3a4470', borderRadius: 6, ...style }}>•</button>
        {tooltip}
    </>;
}

createRoot(document.getElementById('root')!).render(<>
    <div style={{ position: 'fixed', inset: '0 0 auto 0', height: 34, background: '#10152b' }} />
    {/* OS caption buttons: 3 x 46 x 34, above everything incl. tooltips */}
    <div id="controls" style={{ position: 'fixed', top: 0, right: 0, width: 138, height: 34, background: '#e5484d', zIndex: 99999999 }} />
    <Btn id="toggle" tip="Show member list" style={{ top: 3, right: 150 }} />
    <Btn id="settings" tip="Settings" style={{ top: 3, right: 190 }} />
    <Btn id="left" tip="Back to home" style={{ top: 3, left: 20 }} />
    <Btn id="header" tip="Show member list" style={{ top: 44, right: 150 }} />
    <Btn id="below" tip="Low button, tip above as before" style={{ top: 300, right: 150 }} />
</>);

// ?open=<id> opens that button's tip after mount (for headless screenshots).
const openId = new URLSearchParams(location.search).get('open');
if (openId) setTimeout(() => document.getElementById(openId)?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })), 600);
