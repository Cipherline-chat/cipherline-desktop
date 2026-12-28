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

import { AppsAnnouncementDialog } from '../src/components/appsAnnouncement/AppsAnnouncementDialog';

/** ?theme=light */
const th = new URLSearchParams(location.search).get('theme');
if (th) { const t = (THEMES as any)[th]; if (t) applyTheme(t); }

const App = () => (
    <div style={{ position: 'relative', minHeight: '100vh', display: 'flex', background: 'var(--cl-abyss)', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif' }}>
        <div style={{ width: 72, background: 'var(--cl-sink)' }} />
        <div style={{ width: 240, background: 'var(--cl-deep)', padding: 16, fontWeight: 700 }}># general</div>
        <div style={{ flex: 1, padding: 24, opacity: .8 }}>Hey! Did everyone see the update?</div>
        <AppsAnnouncementDialog onClose={() => {}} onBrowse={() => {}} />
    </div>
);
createRoot(document.getElementById('root')!).render(<App />);
