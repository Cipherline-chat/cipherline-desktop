/* eslint-disable -- harness, not shipped */
/**
 * App settings harness: right-click an app → App Settings. The REAL AppSettingsDialog with the REAL override editor,
 * the REAL app channel row and the REAL context menu, against a fake API (axios adapter).
 *   ?scene=menu|overview|perms|perms-use|perms-member|settings|manager|card   ?theme=dark|light   ?broken=1 (overflow negative control)
 * `manager` is a member who may manage only this app (no Manage Channels): the channel rows lock, the app rows stay.
 */
import { createRoot } from 'react-dom/client';
import React, { useEffect } from 'react';
import axios from 'axios';
import { Permissions } from '@cipherline/shared';
import { SlidersHorizontal, Link as LinkIcon, BellOff } from 'lucide-react';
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
import { AppSettingsDialog } from '../src/miniapps/ui/AppSettingsDialog';
import { ServerAppsPage as BuiltinAppsSection } from '../src/miniapps/ui/ServerAppsPage';
import { AppChannelRow } from '../src/miniapps/ui/AppChannelRow';
import { useContextMenu } from '../src/hooks/useContextMenu';
import type { MiniappManifest } from '../src/miniapps/contract';

const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'overview';
applyTheme(resolveTheme(q.get('theme') === 'light' ? 'light' : 'dark'));
document.body.style.background = 'var(--cl-abyss, #070B14)';
document.body.style.margin = '0';
if (q.get('broken') === '1') {
    const st = document.createElement('style');
    st.textContent = '[role=dialog] .mapp-admin-row{min-width:1400px!important}';
    document.head.appendChild(st);
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERVER = U(1), CH = U(2), INSTALL = U(3), REL = U(4), OWNER = U(7), MANAGER = U(9), CAT = U(5);
const EVERYONE = U(10), MODS = U(11), MEMBERS = U(12), DJ = U(13), NEWBIES = U(14);
const isManager = scene === 'manager';
const ME = isManager ? MANAGER : OWNER;

const manifest: MiniappManifest = {
    manifest_version: 1, id: 'cl.soundboard', name: 'Soundboard', version: '1.2.0', description: 'Short sounds everyone in a call can play. Add your own clips, up to a second each.',
    icon: 'icon.png', age_rating: '0+', kind: 'on_device', bridge: 1, entry: 'index.html', platforms: ['desktop'], sessions: { shared: true },
    layouts: ['right_panel'], capabilities: ['files', 'call.sound'],
    files: { accept: ['audio'], max_bytes: 1024 * 1024, upload_action: 'sounds.add', delete_any_action: 'sounds.remove_any', play_action: 'sounds.play' },
    actions: [
        { id: 'sounds.play', label: 'Play sounds', description: 'Play a sound into the call they are in.', default: 'everyone' },
        { id: 'sounds.add', label: 'Add sounds', description: 'Upload new clips to the board.', default: 'managers' },
        { id: 'sounds.remove_any', label: 'Remove anyone\'s sounds', default: 'managers', risky: true },
    ],
    settings: [
        { id: 'volume_cap', label: 'Loudest a sound may play', description: 'Percent of the caller\'s own volume.', type: 'number', default: 80, min: 10, max: 100 },
        { id: 'cooldown', label: 'Wait between sounds', type: 'choice', default: '2', choices: [{ id: '0', label: 'No wait' }, { id: '2', label: '2 seconds' }, { id: '5', label: '5 seconds' }] },
        { id: 'show_names', label: 'Show who played a sound', type: 'switch', default: true },
    ],
} as MiniappManifest;

const P = Permissions;
const roles = [
    { role_id: EVERYONE, name: '@everyone', position: 0, is_everyone: true, color: 0, permissions: String(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.READ_MESSAGE_HISTORY | P.ADD_REACTIONS | P.ATTACH_FILES | P.EMBED_LINKS | P.CONNECT | P.SPEAK) },
    { role_id: NEWBIES, name: 'New here', position: 1, is_everyone: false, color: 0x8a8f98, permissions: '0' },
    { role_id: MEMBERS, name: 'Members', position: 2, is_everyone: false, color: 0x4fb3ff, permissions: '0' },
    { role_id: DJ, name: 'DJ', position: 3, is_everyone: false, color: 0xf5a524, permissions: '0' },
    { role_id: MODS, name: 'Moderators', position: 4, is_everyone: false, color: 0x2dd4a7, permissions: String(P.MANAGE_MESSAGES | P.KICK_MEMBERS | P.MANAGE_CHANNELS) },
];
const members = [
    { user_id: OWNER, username: 'dawson', nickname: 'Dawson', role_ids: [], muted_until: null },
    { user_id: MANAGER, username: 'rio', nickname: 'Rio', role_ids: [MEMBERS, DJ], muted_until: null },
    { user_id: U(20), username: 'sam', nickname: 'Sam', role_ids: [MEMBERS], muted_until: null },
    { user_id: U(21), username: 'kit', nickname: 'Kit', role_ids: [NEWBIES], muted_until: null },
    { user_id: U(22), username: 'noisy', nickname: 'Noisy Neighbour', role_ids: [MEMBERS], muted_until: null },
];
// Saved: New here can't use it; DJ adds sounds; Noisy Neighbour may not play; Moderators manage it.
const channelOverrides = [
    { target_kind: 'role', target_id: NEWBIES, allow_bits: '0', deny_bits: String(P.ATTACH_FILES) },
];
const accessRows = [
    { target_kind: 'role', target_id: EVERYONE, allow_bits: 0, deny_bits: 0, allow_actions: ['sounds.play'], deny_actions: [] },
    { target_kind: 'role', target_id: NEWBIES, allow_bits: 0, deny_bits: 1, allow_actions: [], deny_actions: [] },
    { target_kind: 'role', target_id: DJ, allow_bits: 0, deny_bits: 0, allow_actions: ['sounds.add'], deny_actions: [] },
    { target_kind: 'role', target_id: MODS, allow_bits: 2, deny_bits: 0, allow_actions: ['sounds.add', 'sounds.remove_any'], deny_actions: [] },
    { target_kind: 'member', target_id: U(22), allow_bits: 0, deny_bits: 0, allow_actions: [], deny_actions: ['sounds.play'] },
    ...(isManager ? [{ target_kind: 'member', target_id: MANAGER, allow_bits: 2, deny_bits: 0, allow_actions: [], deny_actions: [] }] : []),
];

axios.defaults.adapter = (async (config: any) => {
    const url = String(config.url ?? '');
    const method = (config.method ?? 'get').toLowerCase();
    const ok = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config, request: {} });
    await new Promise(r => setTimeout(r, 30));
    if (/\/miniapps\/servers\/[^/]+\/installs$/.test(url)) return ok({ installs: [{
        install_id: INSTALL, channel_id: CH, app_id: 'cl.soundboard', release_id: REL, pending_release_id: null, capabilities: manifest.capabilities,
        settings: { volume_cap: 70 }, storage_cap_bytes: 500 * 1024 * 1024, stored_bytes: 18_400_000, created_at: '2026-12-12T00:00:00Z', can_use: true, can_manage: true,
    }] });
    if (url.includes('/miniapps/releases/')) return ok({ release_id: REL, app_id: 'cl.soundboard', version: '1.2.0', bundle_hash: 'h', manifest });
    if (url.endsWith(`/installs/${INSTALL}/access`) && method === 'get') return ok({
        actions: manifest.actions, overrides: accessRows,
        me: isManager ? { use: true, manage: true, actions: ['sounds.play', 'sounds.add'] } : { use: true, manage: true, actions: manifest.actions.map(a => a.id) },
    });
    if (url.endsWith(`/installs/${INSTALL}/grants`)) return ok({ grants: { 'sounds.play': [EVERYONE], 'sounds.add': [DJ, MODS], 'sounds.remove_any': [MODS] } });
    if (url.endsWith('/miniapps/catalog')) return ok({ apps: [] });
    if (url.endsWith('/miniapps/me')) return ok({ enabled: true, can_install: true });
    if (url.endsWith(`/channels/${CH}/overrides`)) return ok(channelOverrides);
    if (url.endsWith(`/categories/${CAT}/overrides`)) return ok([]);
    if (url.endsWith('/roles')) return ok(roles);
    if (url.endsWith('/members')) return ok(members);
    if (url.endsWith('/me/permissions')) return ok({ permissions: isManager ? String(P.VIEW_CHANNEL | P.SEND_MESSAGES) : '-1' });
    return ok({});
}) as any;

const myPerms = isManager ? (P.VIEW_CHANNEL | P.SEND_MESSAGES) : (P.ADMINISTRATOR | P.MANAGE_CHANNELS);

const Shell: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
    const ctx = useContextMenu();
    const ref = React.useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (scene !== 'menu') return;
        const el = ref.current!; const r = el.getBoundingClientRect();
        ctx.open({ clientX: r.left + 120, clientY: r.top + 16, preventDefault() {}, stopPropagation() {} } as any, [
            { icon: <SlidersHorizontal />, label: 'App Settings', onSelect: () => undefined },
            { divider: true as const },
            { icon: <BellOff />, label: 'Mute Channel', onSelect: () => undefined },
            { icon: <LinkIcon />, label: 'Copy Channel ID', onSelect: () => undefined },
        ], 'Soundboard');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
        <div style={{ display: 'flex', height: '100vh', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif', overflow: 'hidden' }}>
            <div style={{ width: 72, flexShrink: 0, background: 'var(--cl-abyss)' }} />
            <div style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 12 }}>
                <div style={{ fontWeight: 800, padding: '4px 8px 14px' }}>Fusion</div>
                <div style={{ fontSize: 10, letterSpacing: 1.3, opacity: .6, padding: '0 8px 6px', fontWeight: 700 }}>TEXT</div>
                <div style={{ padding: '6px 8px', opacity: .75 }}># general</div>
                <div style={{ padding: '6px 8px', opacity: .75 }}># clips</div>
                <div style={{ fontSize: 10, letterSpacing: 1.3, opacity: .6, padding: '14px 8px 6px', fontWeight: 700 }}>APPS</div>
                <div ref={ref}>
                    <AppChannelRow ch={{ channel_id: CH, server_id: SERVER, name: 'Soundboard', miniapp_install_id: INSTALL, miniapp_app_id: 'cl.soundboard' } as any}
                        className="group flex items-center gap-2 px-2 py-1.5 rounded-[9px] cursor-pointer text-sm select-none relative bg-cl-lume/10 text-cl-lume-text font-semibold"
                        onContextMenu={() => undefined} />
                </div>
            </div>
            <div data-testid="chat" style={{ flex: 1, minWidth: 0, background: 'var(--cl-base, var(--cl-abyss))', overflowY: 'auto', padding: scene === 'card' ? '24px 32px' : 0 }}>{children}</div>
            <div style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 16, opacity: .8 }}>Members</div>
            {ctx.menu}
        </div>
    );
};

const tabFor: Record<string, 'overview' | 'permissions' | 'settings'> = { overview: 'overview', perms: 'permissions', 'perms-use': 'permissions', 'perms-member': 'permissions', settings: 'settings', manager: 'permissions' };

void (async () => {
    const root = createRoot(document.getElementById('root')!);
    root.render(
        <ToastProvider>
            <Shell>
                {scene === 'card' && <BuiltinAppsSection serverId={SERVER} token="jwt" ownerUserId={OWNER} currentUserId={ME} myPermissions={myPerms} />}
                {tabFor[scene] && (
                    <AppSettingsDialog serverId={SERVER} token="jwt" installId={INSTALL} parentCategoryId={CAT} parentCategoryName="Apps"
                        ownerUserId={OWNER} currentUserId={ME} myPermissions={myPerms} initialTab={tabFor[scene]} onClose={() => undefined} />
                )}
            </Shell>
        </ToastProvider>,
    );
    (window as any).__ready = true;
})();
