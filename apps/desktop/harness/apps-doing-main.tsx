/* eslint-disable -- harness, not shipped */
/**
 * What apps can do in a server (contract §17), drawn for real against a fake API (axios adapter):
 *   ?scene=list     the sheet with automations already set up
 *   ?scene=new      the sheet with nothing set up (straight into the builder)
 *   ?scene=email    the builder editing "email the person" and "email the team"
 *   ?scene=consent  "Let Forms email you?"
 *   ?scene=install  the install sheet with the three new permissions
 *   ?scene=notify   the app header's notification choice
 *   ?theme=dark|light   ?broken=1 (overflow negative control)
 */
import { createRoot } from 'react-dom/client';
import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { AUTOMATION_SCHEMA, Permissions } from '@cipherline/shared';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import '../src/styles/server-dock.css';
import { applyTheme } from '../src/theme/engine';
import { resolveTheme } from '../src/theme/themes';
import { ToastProvider } from '../src/contexts/ToastContext';
import { AutomationSheetHost } from '../src/miniapps/automations/AutomationSheet';
import { openAutomationSheet } from '../src/miniapps/automations/sheetState';
import { InstallConsentSheet, MemberConsentHost, requestMemberConsent } from '../src/miniapps/ui/consent';
import { AppHeader } from '../src/miniapps/ui/AppHeader';
import type { MiniappManifest } from '../src/miniapps/contract';
import '../src/miniapps/ui/miniapps.css';

const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'list';
applyTheme(resolveTheme(q.get('theme') === 'light' ? 'light' : 'dark'));
document.body.style.background = 'var(--cl-abyss, #070B14)';
if (q.get('broken') === '1') {
    const st = document.createElement('style');
    st.textContent = '[role=dialog] .mapp-auto{min-width:1400px!important}';
    document.head.appendChild(st);
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERVER = U(1), INSTALL = U(3), OWNER = U(7);
const EVERYONE = U(10), MODS = U(11), MEMBERS = U(12), VERIFIED = U(13);

const roles = [
    { role_id: EVERYONE, name: '@everyone', position: 0, is_everyone: true, permissions: String(Permissions.VIEW_CHANNEL) },
    { role_id: MEMBERS, name: 'Members', position: 1, is_everyone: false, permissions: '0' },
    { role_id: VERIFIED, name: 'Tournament players with a very long role name indeed', position: 2, is_everyone: false, permissions: '0' },
    { role_id: MODS, name: 'Moderators', position: 3, is_everyone: false, permissions: String(Permissions.MANAGE_MESSAGES) },
];
const channels = [{ channel_id: U(20), name: 'sign-ups', kind: 'app' }, { channel_id: U(21), name: 'general', kind: 'text' }];
const members = [
    { user_id: OWNER, username: 'dawson', nickname: 'Dawson' },
    { user_id: U(30), username: 'rio', nickname: 'Rio from the events team' },
];
const trigger = (kind: string) => ({ kind, install_id: INSTALL, box: 'signup' });
const row = (id: string, name: string, t: Record<string, unknown>, actions: unknown[], over: Record<string, unknown> = {}) => ({
    id, name, category: 'roles', trigger_kind: t.kind, enabled: true, mode: 'on', paused_reason: null, paused_at: null, version: 2, runs_on: 'server', updated_at: '2026-12-14T06:00:00Z',
    automation: { schema: AUTOMATION_SCHEMA, name, category: 'roles', enabled: true, mode: 'on', trigger: t, conditions: [], actions }, ...over,
});
const rows = [
    row(U(40), 'Give approved players their role', trigger('app_submission_approved'), [{ type: 'add_role', role_id: VERIFIED }, { type: 'send_email', to: 'subject', body: 'You are in. See you on Saturday.' }]),
    row(U(41), 'Tell the team about every approval', trigger('app_submission_approved'), [{ type: 'alert_mods' }], { mode: 'test' }),
];
const emailRow = row(U(42), 'Email the person and the team', trigger('app_submission_approved'), [
    { type: 'send_email', to: 'subject', body: 'You are in.\nBring your own controller.' },
    { type: 'send_email', to: 'team', body: 'A sign-up was approved.', members: [OWNER], addresses: [U(50)] },
]);

axios.defaults.adapter = (async (config: any) => {
    const url = String(config.url ?? '');
    const ok = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config, request: {} });
    await new Promise(r => setTimeout(r, 30));
    if (/\/automations$/.test(url)) return ok({ pending_migration: false, can_edit: true, automations: scene === 'new' ? [] : scene === 'email' ? [emailRow] : rows, limits: { automations: 50, schedules: 20 }, used: { total: 2, schedules: 0 } });
    if (/\/automations\/simulate$/.test(url)) return ok({ matched: 0, samples: [] });
    if (/\/roles$/.test(url)) return ok(roles);
    if (/\/channels$/.test(url)) return ok(channels);
    if (/\/members$/.test(url)) return ok(members);
    if (/\/installs$/.test(url)) return ok({ installs: [{ install_id: INSTALL, channel_id: U(20), app_id: 'app.cipherline.forms', capabilities: ['automations', 'email', 'notify'] }] });
    if (/\/app-emails$/.test(url)) return ok({ addresses: [{ address_id: U(50), email: 'ev***@example.org', confirmed: true }, { address_id: U(51), email: 'a-rather-long-organisers-address***@example.org', confirmed: false }] });
    if (/\/scheduled-messages$/.test(url)) return ok({ pending_migration: false, series: [], messages: [] });
    if (/\/templates$/.test(url)) return ok([]);
    return ok({});
}) as any;

const manifest = {
    manifest_version: 1, id: 'cl.forms', name: 'Forms', version: '1.0.0', description: 'Sign-ups, applications and polls that only your server can read.',
    icon: 'icon.png', age_rating: '0+', kind: 'on_device', bridge: 1, entry: 'index.html', platforms: ['desktop', 'phone'], sessions: { shared: true },
    layouts: ['center'], capabilities: ['members.names', 'notify', 'email', 'automations'], actions: [{ id: 'forms.build', label: 'Build forms', default: 'managers' }], settings: [],
} as unknown as MiniappManifest;

const Notify: React.FC = () => {
    const [level, setLevel] = useState<'all' | 'direct' | 'none'>('direct');
    useEffect(() => { setTimeout(() => (document.querySelector('.mapp-head button[aria-haspopup="menu"]') as HTMLElement | null)?.click(), 200); }, []);
    return (
        <div style={{ marginLeft: 312, marginRight: 240 }}>
            <AppHeader appId="cl.forms" name="Forms" status="Shared" sessions={[]} sessionId="" onSession={() => undefined} layouts={['center']} layout="center" onLayout={() => undefined}
                live={false} notify={{ level, onChange: setLevel }} onClose={() => undefined} />
        </div>
    );
};

const Scene: React.FC = () => {
    useEffect(() => {
        if (scene === 'consent') void requestMemberConsent(INSTALL, 'cl.forms', 'Forms', 'email');
        if (scene === 'list' || scene === 'new' || scene === 'email') void openAutomationSheet({ serverId: SERVER, installId: INSTALL, appName: 'Forms', ref: { on: 'approved', box: 'signup' }, token: 'jwt', userId: OWNER });
    }, []);
    return (
        <>
            {scene === 'notify' && <Notify />}
            {scene === 'install' && <InstallConsentSheet open manifest={manifest} onCancel={() => undefined} onInstall={() => undefined} />}
            <AutomationSheetHost />
            <MemberConsentHost />
        </>
    );
};

createRoot(document.getElementById('root')!).render(<ToastProvider><div style={{ color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif', minHeight: '100vh' }}><Scene /></div></ToastProvider>);
(window as any).__ready = true;
