/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/styles/brand-fonts.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import '../src/utils/clPhysics';
import React from 'react';
import * as WN from '../src/components/WhatsNewDialog';
import { notesForVersion } from '../src/utils/whatsNew';

/** ?scene=regular | next | next-nonotes   &v=<version>   &theme=light */
const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'regular';
const notes = notesForVersion(q.get('v') ?? '0.1.12')!;
const th = q.get('theme');
if (th) { const t = (THEMES as any)[th]; if (t) applyTheme(t); }

const Backdrop: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div style={{ position: 'relative', minHeight: '100vh', display: 'flex', background: 'var(--cl-abyss)', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif' }}>
        <div style={{ width: 72, background: 'var(--cl-sink)' }} />
        <div style={{ width: 240, background: 'var(--cl-deep)', padding: 16, fontWeight: 700 }}># general</div>
        <div style={{ flex: 1, padding: 24, opacity: .8 }}>Hey! Did everyone see the update?</div>
        {children}
    </div>
);

const Any = WN.WhatsNewDialog as React.FC<any>;
const App = () => {
    const props: any = { notes: scene === 'next-nonotes' ? null : notes, onClose: () => {} };
    if (scene.startsWith('next')) props.edition = 'next';
    return <Backdrop><Any {...props} /></Backdrop>;
};
createRoot(document.getElementById('root')!).render(<App />);
