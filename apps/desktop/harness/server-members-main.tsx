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
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import React, { useState } from 'react';
import axios from 'axios';
import { Permissions } from '@cipherline/shared';
import { ServerSettingsModal } from '../src/components/server/ServerSettingsModal';
import { ProfileModal } from '../src/components/ProfileModal';
import { ProfileOpenContext, type ProfileRoleCtx } from '../src/contexts/ProfileOpenContext';
import { RolePickerContext } from '../src/contexts/RolePickerContext';
import { useRolePickerHost } from '../src/components/server/roles/useRolePickerHost';
import { bindRosterViewer } from '../src/utils/serverRosterCache';

/**
 * Server Settings → Members harness. The REAL ServerSettingsModal (Members page), role picker and profile card over a
 * stubbed API. ?s=default|loading|error|alone|mod|pro   ?n=<members> (default 2431)   ?theme=dark|light
 * Interactions (select, menus, profile, bulk dialog) are driven by server-members-shots.mjs.
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const s = q.get('s') ?? 'default';
const N = s === 'alone' ? 1 : Number(q.get('n') ?? 2431);
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

// ── Deterministic data ───────────────────────────────────────────────────────
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pickOne = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = Date.now();
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();

const SID = 's-1';
const ROLES = [
    { role_id: 'r-every', name: '@everyone', color: -1, position: 0, hoisted: false, is_everyone: true },
    { role_id: 'r-admin', name: 'Admin', color: 0xef4444, position: 9, hoisted: true, is_everyone: false },
    { role_id: 'r-mod', name: 'Moderator', color: 0x25e0c8, position: 8, hoisted: true, is_everyone: false },
    { role_id: 'r-helper', name: 'Helper', color: 0xa78bfa, position: 6, hoisted: true, is_everyone: false },
    { role_id: 'r-host', name: 'Event Host', color: 0xf59e0b, position: 5, hoisted: false, is_everyone: false },
    { role_id: 'r-artist', name: 'Artist', color: 0xf472b6, position: 4, hoisted: false, is_everyone: false },
    { role_id: 'r-verified', name: 'Verified', color: 0x22c55e, position: 3, hoisted: false, is_everyone: false },
    { role_id: 'r-supporter', name: 'Supporter', color: 0xeab308, position: 2, hoisted: false, is_everyone: false },
    { role_id: 'r-new', name: 'Newcomer', color: -1, position: 1, hoisted: false, is_everyone: false },
];
const FIRST = ['Jun', 'Mira', 'Elena', 'Okoye', 'Kenji', 'Zara', 'Marco', 'Sana', 'Priya', 'Tomas', 'Hana', 'José', 'Zoë', 'Aiyana', 'Björn', 'Chidi', 'Dmitri', 'Esme', 'Farah', 'Gus', 'Ines', 'Kofi', 'Lena', 'Mateo', 'Nia', 'Oskar', 'Quinn', 'Rafa', 'Soren', 'Talia', 'Uma', 'Vik', 'Wren', 'Xiomara', 'Yusuf', 'Ziggy'];
const TAIL = ['', '', '', '_gg', '42', '.exe', 'plays', '_tv', 'xo', '_art', 'dev', '99', 'lol', '_ttv', 'Moon', 'Byte', '_irl', 'Fox', '_main', 'Pixel', 'Bean', '07', 'Nova', '_wav'];
const usedNames = new Set<string>();
const uniqueName = (n: string) => { let x = n, k = 2; while (usedNames.has(x)) x = `${n}${k++}`; usedNames.add(x); return x; };
const NICKS = ['the Cartographer', 'Snack Captain', 'raid boss', 'night owl', 'Sana the Extraordinarily Long-Named Cartographer of Westmarch', 'mod on duty', 'DJ'];
const AVATARS = ['img-mira', 'img-jun', 'img-sana', 'img-okoye', 'img-elena', 'img-kenji', 'img-zara', 'img-marco'];

const ME = 'me';
const OWNER = s === 'mod' ? uid(2) : ME;
type M = { user_id: string; username: string; discriminator: number | null; nickname: string | null; avatar_url: string | null; status: string; on_mobile?: boolean; joined_at: string; member_since: string | null; muted_until: string | null; role_ids: string[] };
const members: M[] = [];
for (let i = 0; i < N; i++) {
    const id = i === 0 ? ME : uid(i + 1);
    const base = uniqueName(i === 0 ? 'Dawson' : i === 1 ? 'Okoye' : `${pickOne(FIRST)}${pickOne(TAIL)}`);
    const r = rnd();
    const roles: string[] = [];
    if (i === 0) roles.push(s === 'mod' ? 'r-mod' : 'r-admin', 'r-verified');
    else if (i === 1) roles.push('r-admin');
    else {
        if (r < 0.006) roles.push('r-admin'); else if (r < 0.02) roles.push('r-mod'); else if (r < 0.05) roles.push('r-helper');
        if (rnd() < 0.05) roles.push('r-host');
        if (rnd() < 0.08) roles.push('r-artist');
        if (rnd() < 0.55) roles.push('r-verified');
        if (rnd() < 0.12) roles.push('r-supporter');
        if (rnd() < 0.1) roles.push('r-new');
    }
    // Joined: most over ~3 years, a recent wave this week.
    const joined = i === 0 ? NOW - 900 * DAY : i < 60 ? NOW - rnd() * 6 * DAY : NOW - (7 + rnd() * 1100) * DAY;
    const imported = i > 1 && rnd() < 0.45;
    members.push({
        user_id: id, username: base, discriminator: 1 + Math.floor(rnd() * 9998),
        nickname: i > 1 && rnd() < 0.16 ? pickOne(NICKS) : null,
        avatar_url: rnd() < 0.62 ? (i === 0 ? 'img-me' : pickOne(AVATARS)) : null,
        status: 'offline', joined_at: iso(joined),
        member_since: imported ? `${2017 + Math.floor(rnd() * 7)}-0${1 + Math.floor(rnd() * 9)}-1${Math.floor(rnd() * 9)}` : null,
        muted_until: i > 1 && (i % 211 === 7) ? iso(NOW + (20 + rnd() * 400) * 60_000) : null,
        role_ids: roles,
    });
}
// Live presence (the Dashboard map): ~17% online, a few away / dnd, everyone else absent = offline.
const friendStatuses: Record<string, any> = {};
for (const m of members) {
    const r = rnd();
    if (m.user_id === ME || r < 0.17) friendStatuses[m.user_id] = { status: 'online', on_mobile: rnd() < 0.2 };
    else if (r < 0.22) friendStatuses[m.user_id] = { status: 'away' };
    else if (r < 0.255) friendStatuses[m.user_id] = { status: 'dnd' };
}

// ── API stub ─────────────────────────────────────────────────────────────────
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const never = () => new Promise<never>(() => {});
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url]);
    await wait(40);
    if (/\/servers\/[^/]+\/members$/.test(url) && m === 'get') {
        if (s === 'loading') return never();
        if (s === 'error') throw rej(500);
        await wait(120);
        return ok(members);
    }
    if (/\/servers\/[^/]+\/roles$/.test(url)) return ok(ROLES);
    if (/\/auth\/users\/[^/]+$/.test(url)) {
        const id = decodeURIComponent(url.split('/').pop()!);
        const mm = members.find(x => x.user_id === id);
        if (!mm) throw rej(404);
        return ok({ user_id: id, username: mm.username, discriminator: mm.discriminator, avatar_url: mm.avatar_url, banner_url: null, bio: 'Weekly board games, co-op nights and too many snacks.', status: friendStatuses[id]?.status ?? 'offline', custom_status_text: null, custom_status_emoji: null, last_seen_at: null, is_pro: false, badges: [] });
    }
    if (/\/servers\/[^/]+\/bans$/.test(url)) return ok([
        { user_id: uid(90001), username: 'spambot_9', discriminator: 1, ban_reason: 'Spamming invite links in every channel', banned_at: iso(NOW - 5 * 3_600_000), banned_until: null },
        { user_id: uid(90002), username: 'Troll', discriminator: 666, ban_reason: null, banned_at: iso(NOW - 2 * DAY), banned_until: iso(NOW + 5 * DAY) },
    ]);
    if (/\/mod-settings$/.test(url)) return ok({ pending_migration: false, require_reason: false, confirm_recent_minutes: 10, default_timeout_s: null, ban_cleanup_default_s: null, reasons: [{ name: 'Spam', text: 'Spam or self-promotion' }, { name: 'Raid', text: 'Part of a raid' }], ladder: { enabled: false, warn_expiry_days: null, steps: [] } });
    if (/\/members\/[^/]+\/cases$/.test(url)) return ok({ pending_migration: false, next_before: null, open_warns: 0, cases: [] });
    if (/\/needs-attention$/.test(url)) return ok({ total: 3, pending_join_requests: 3, open_reports: 0, lockdown_active: false, paused_automations: [], runner_error_streaks: [], schedules_running_low: [] });
    if (/\/storage-status$/.test(url) || /\/storage\/status$/.test(url)) {
        if (s === 'pro') return ok({ state: 'grace', transfer: { pro_member_ids: members.slice(3, 9).map(x => x.user_id) } });
        return ok({});
    }
    if (/\/members\/bulk$/.test(url)) { await wait(500); const body = JSON.parse(config.data); return ok({ ok: true, action: body.action, requested: body.user_ids.length, done: body.user_ids.length, results: body.user_ids.map((id: string) => ({ user_id: id, status: 'ok' })) }); }
    if (/\/(channels|roles|emojis|invites|stickers)$/.test(url)) return ok([]);
    return ok({});
};

// ── App-like frame ───────────────────────────────────────────────────────────
const perms = s === 'mod' ? (Permissions.MUTE_MEMBERS | Permissions.KICK_MEMBERS | Permissions.MANAGE_NICKNAMES) : (1n << 40n) - 1n;
const SERVER: any = {
    server_id: SID, name: 'Game night', description: 'Weekly board games.', icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: OWNER, created_at: iso(NOW - 900 * DAY), default_notification_level: 'all', system_channel_id: null,
};
bindRosterViewer(ME);

function App() {
    const [profile, setProfile] = useState<{ uid: string; anchor?: { x: number; y: number }; ctx?: ProfileRoleCtx } | null>(null);
    const picker = useRolePickerHost({ token: 't', myUserId: ME, servers: [SERVER], myPermissions: { [SID]: perms } });
    return (
        <ProfileOpenContext.Provider value={(u, anchor, ctx) => setProfile({ uid: u, anchor, ctx })}>
            <RolePickerContext.Provider value={picker.api}>
                <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep, #0B0F1E)' }}>
                    <div style={{ width: 72, background: 'var(--cl-abyss, #070A15)' }} />
                    <div style={{ flex: 1 }} />
                </div>
                <ServerSettingsModal server={SERVER} token="t" userId={ME} myPermissions={perms} onClose={() => undefined} onServerUpdated={() => undefined}
                    tabRequest={{ tab: 'members', nonce: 1 }} onOpenModInbox={() => undefined} friendStatuses={friendStatuses} presenceAuthoritative />
                {picker.node}
                {profile && (
                    <ProfileModal userId={profile.uid} anchor={profile.anchor} token="t" currentUserId={ME} friendStatuses={friendStatuses as any} myStatus="online"
                        onClose={() => setProfile(null)} serverRoles={profile.ctx?.roles} memberRoleIds={profile.ctx?.roleIds} serverId={profile.ctx?.serverId}
                        currentNickname={profile.ctx?.currentNickname} canSetNickname={profile.ctx?.canSetNickname} autoEditNickname={profile.ctx?.autoEditNickname}
                        onSetNickname={async () => undefined} />
                )}
            </RolePickerContext.Provider>
        </ProfileOpenContext.Provider>
    );
}
createRoot(document.getElementById('root')!).render(<App />);
