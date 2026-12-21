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
import '../src/styles/night-dive.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/theme-contrast.css';
import '../src/styles/brand-fonts.css';
import * as engine from '../src/theme/engine';
import { applyLanguage } from '../src/i18n/load';
import React from 'react';
import axios from 'axios';
import { AnnouncementPopupDialog } from '../src/components/announcementPopup/AnnouncementPopupDialog';
import { AnnouncementPopupHost } from '../src/components/announcementPopup/AnnouncementPopupHost';
import type { PopupView } from '../src/utils/announcementPopups';
import ogImage from '../../website/public/og-image.png?url';

/**
 * Admin pop-up harness (2026-12-12).
 *   ?d=video|short|image|text|long|links|host  &theme=dark|light  &lang=en|de|pseudo  &thumb=0 (no thumbnail: "Load images: Never")
 * `host` runs the real AnnouncementPopupHost against a stubbed API (records POST /seen in window.__seen).
 */
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'video';
const theme = q.get('theme') ?? 'dark';
const lang = q.get('lang') ?? 'en';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);

// Thumbnails come through the main process in the app; here, the same request from the page.
(window as any).electronAPI = {
    platform: 'windows',
    fetchBinary: async (url: string) => {
        if (q.get('thumb') === '0') throw new Error('blocked');
        const r = await fetch(url);
        if (!r.ok) throw new Error(String(r.status));
        const buf = new Uint8Array(await r.arrayBuffer());
        let s = ''; for (let i = 0; i < buf.length; i++) s += String.fromCharCode(buf[i]);
        return { b64: btoa(s), mimeType: r.headers.get('content-type') || 'image/jpeg' };
    },
    openExternal: async (u: string) => { ((window as any).__opened ||= []).push(u); return true; },
};

const BODY = 'Cipherline Next is the new desktop app for Windows: faster to open, lighter on memory, and the same end-to-end encryption you already have.\n\nWatch the two-minute tour, then switch whenever you like. Your messages and servers come with you.';
const LONG_BODY = BODY + '\n\n' + 'Nothing changes on Mac and Linux. If anything looks off after you switch, Settings → Help → Send a report goes straight to us, and you can always go back to the classic app from the same menu. '.repeat(3);

const base: PopupView = {
    id: 'p1', title: 'Meet Cipherline Next', body: BODY,
    video: { id: 'tSVeO81Hi70', start: 0, short: false },
    image_version: null, image_alt: null,
    buttons: [
        { label: 'Get Cipherline Next', url: 'https://cipherline.chat/next', style: 'primary' },
        { label: 'Release notes', url: 'https://cipherline.chat/changelog', style: 'secondary' },
    ],
    color: 'info', icon: 'rocket', delay_seconds: 0, ends_at: null,
};
const SCENES: Record<string, PopupView> = {
    video: base,
    short: { ...base, title: 'Your Discord server, moved in a minute', body: 'Bring your channels, roles and history across. Watch how.', video: { id: 'YqeAQVeS554', start: 0, short: true }, icon: 'sparkles', buttons: [{ label: 'Try the import', url: 'https://cipherline.chat/discord', style: 'primary' }] },
    image: { ...base, title: 'Cipherline is one month old', video: null, image_version: '1', image_alt: 'Cipherline, end-to-end encrypted community chat', icon: 'gift', body: 'Thank you for being here from the start. Claim the Month One profile effect today only.', buttons: [{ label: 'Claim it', url: 'https://cipherline.chat/month-one', style: 'primary' }] },
    text: { ...base, title: 'Scheduled maintenance on Saturday', video: null, icon: 'wrench', color: 'warn', body: 'Cipherline will be unavailable for about 20 minutes on Saturday, December 20, from 4:00 AM Central. Calls in progress will drop; messages sent meanwhile arrive when we are back.', buttons: [] },
    long: { ...base, title: 'Meet Cipherline Next, the new desktop app for Windows, built from the ground up in Rust', body: LONG_BODY },
    links: { ...base, video: null, title: 'Three things new this week', icon: 'megaphone', body: 'Music cards, the call dock and server discovery are here.', buttons: [
        { label: 'Music cards', url: 'https://cipherline.chat/a', style: 'secondary' },
        { label: 'Call dock', url: 'https://cipherline.chat/b', style: 'secondary' },
        { label: 'Discover servers', url: 'https://cipherline.chat/c', style: 'primary' },
    ] },
};

// The API, for the `host` scene.
axios.defaults.adapter = async (config: any) => {
    const url = String(config.url);
    const ok = (data: any, headers: any = {}) => ({ data, status: 200, statusText: 'OK', headers, config });
    await new Promise(r => setTimeout(r, 30));
    if (/\/announcements\/popups$/.test(url)) return ok({ popups: [{ ...base, delay_seconds: Number(q.get('delay') ?? 0) }] });
    if (/\/seen$/.test(url)) { ((window as any).__seen ||= []).push(url); return ok({ recorded: true }); }
    return ok({});
};

const Backdrop: React.FC = () => (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', background: 'var(--cl-abyss)' }} aria-hidden="true">
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-sink)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2, 3, 4].map(i => <div key={i} style={{ width: 44, height: 44, borderRadius: 14, background: i === 1 ? 'var(--cl-lume)' : 'var(--cl-surface)', opacity: i === 1 ? 0.85 : 1 }} />)}
        </div>
        <div style={{ width: 240, flex: 'none', background: 'var(--cl-deep)', padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ height: 22, width: 150, borderRadius: 6, background: 'var(--cl-surface)' }} />
            {[120, 160, 100, 140, 90].map((w, i) => <div key={i} style={{ height: 14, width: w, borderRadius: 5, background: 'var(--cl-surface)', opacity: 0.7 }} />)}
        </div>
        <div style={{ flex: 1, padding: 24, display: 'flex', flexDirection: 'column', gap: 18 }}>
            {[340, 520, 280, 460, 380].map((w, i) => (
                <div key={i} style={{ display: 'flex', gap: 12 }}>
                    <div style={{ width: 38, height: 38, borderRadius: 19, background: 'var(--cl-surface)', flex: 'none' }} />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ height: 12, width: 110, borderRadius: 4, background: 'var(--cl-raise)' }} />
                        <div style={{ height: 12, width: Math.min(w, 9999), maxWidth: '60vw', borderRadius: 4, background: 'var(--cl-surface)' }} />
                    </div>
                </div>
            ))}
        </div>
    </div>
);

const noop = () => { ((window as any).__closed ||= 0); (window as any).__closed++; };

const Scene: React.FC = () => {
    if (d === 'host') return (<><Backdrop /><AnnouncementPopupHost userId="me" token="t" wsConnectCount={1} enabled /></>);
    const popup = SCENES[d] ?? base;
    return (
        <>
            <Backdrop />
            <AnnouncementPopupDialog popup={popup} imageUrl={popup.image_version ? ogImage : null} onClose={noop} />
        </>
    );
};

(async () => {
    if (lang !== 'en') { try { await applyLanguage(lang === 'pseudo' ? 'en-XA' : lang); } catch (e) { console.warn('lang', e); } }
    createRoot(document.getElementById('root')!).render(<Scene />);
    (window as any).__ready = true;
})();
