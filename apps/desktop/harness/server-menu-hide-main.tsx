/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import React from 'react';
import { ContextMenu } from '../src/components/primitives/ContextMenu';
import { buildServerMenuItems } from '../src/components/server/menu/serverMenu';
import { SERVER_MENU_WIDTH } from '../src/components/server/menu/serverMenu';

/** The REAL server menu rows (buildServerMenuItems) in the REAL ContextMenu: before (every page row, as shipped) vs after (member, nothing set up) vs after (everything on). */
const n = () => {};
const common = { onNotifications: n, onProfile: n, onStorage: n, onInvite: n, onLeave: n, isOwner: false };
const all = { onGuide: n, onRoles: n, onActivity: n };
const Col: React.FC<{ x: number; label: string; a: any }> = ({ x, label, a }) => (
    <>
        <div style={{ position: 'fixed', left: x, top: 8, color: '#9aa4c7', font: '600 13px system-ui' }}>{label}</div>
        <ContextMenu anchor={{ x, y: 36 }} items={buildServerMenuItems(a)} onClose={n} title="Cipherline HQ" width={SERVER_MENU_WIDTH} />
    </>
);
createRoot(document.getElementById('root')!).render(
    <div style={{ height: 520 }}>
        <Col x={16} label="BEFORE (every server)" a={{ ...common, ...all }} />
        <Col x={336} label="AFTER: nothing set up" a={{ ...common }} />
        <Col x={656} label="AFTER: everything on" a={{ ...common, ...all }} />
    </div>,
);
