/* eslint-disable -- harness, not shipped */
/**
 * App Settings, the app's own tab, the invite dialog and app links (contract §5.5, §9.5, 2026-12-15). REAL components:
 * AppSettingsDialog (Overview, Permissions with "What people can do in <App>", the app's tab whose frame runs the REAL
 * app bundle against the REAL desktop bridge), the invite dialog, app-link chips. Faked: REST (axios adapter, with a
 * small server that keeps what is saved: settings, access rows, the app's sealed log, Kiosk's sites, Verification's
 * set-up) and the platform host (frames, and a seal/open that round-trips so a saved log reads back).
 *
 *   ?app=<dir>        one of packages/miniapps-builtin/<dir> (default forms); its manifest is the real one
 *   ?frames=<url>     where the app builds are served: <url>/<dir>/index.html   (?forms=<url> = a Forms build, as before)
 *   ?scene=overview|perms|perms-change|perms-advanced|apptab|fields|post|links   ?theme=dark|light   ?broken=1 (overflow control)
 *   ?action=<id>      the row perms-change opens (default: the app's last manager action)
 *   ?link=<app link>  the first message's link in the links scene (the one Copy link gave)
 *   ?fresh=1          start with nothing saved (the URL then drops it, so a reload keeps what was saved)
 *
 * What the page did is kept on window for the shots script: __api (every REST call), __events (every log entry
 * appended, opened), __sent (cards posted), __clip (clipboard), __unknown (REST calls nobody fakes), __remount()
 * (closes the dialog and opens it again: a new frame that reads everything back), __tab() (the dialog's tab).
 */
import { createRoot } from 'react-dom/client';
import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Miniapps, Permissions } from '@cipherline/shared';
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
import { setMiniappsHostForTests, type MiniappsPlatformHost } from '../src/miniapps/host';
import { miniappsStore } from '../src/miniapps/store';
import { setMiniappsIdentity } from '../src/miniapps/runtime/records';
import { dispatchMiniappWs } from '../src/miniapps/runtime/wsBus';
import { registerMentionsLinks } from '../src/miniapps/mentions/host';
import { registerMiniappNavigator } from '../src/miniapps/cards/MiniappCardView';
import { registerMiniappCardSender } from '../src/miniapps/cards/sendCard';
import { InviteDialogHost } from '../src/miniapps/cards/InviteDialog';
import { openCardDialog } from '../src/miniapps/cards/postDialogState';
import { AppLinkChip } from '../src/miniapps/cards/AppLinkChip';
import { renderTextWithMentions } from '../src/components/ChatPane';
import { renderFormatted } from '../src/components/formatting/FormattedText';
import { stripBareCardLinks } from '../src/utils/formatting/inviteLinks';
import { handleMessageCopy } from '../src/utils/formatting/linkDisplay';
import { embedUrlsOf } from '../src/utils/formatting/plainText';
import { embedKindOf } from '../src/utils/formatting/embedKind';
import type { MiniappManifest } from '../src/miniapps/contract';
import { FakeVerify } from '../../../packages/miniapps-sdk/harness/fake-verify';

const manifests = import.meta.glob('../../../packages/miniapps-builtin/*/manifest.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const manifestOf = (dir: string) => manifests[`../../../packages/miniapps-builtin/${dir}/manifest.json`] as MiniappManifest | undefined;

const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'overview';
const light = q.get('theme') === 'light';
const appDir = /^[a-z]+$/.test(q.get('app') ?? '') ? q.get('app')! : 'forms';
applyTheme(resolveTheme(light ? 'light' : 'dark'));
document.body.style.background = 'var(--cl-abyss, #070B14)';
document.body.style.margin = '0';
if (q.get('broken') === '1') {
    const st = document.createElement('style');
    // The 1400px rows, and the app's page at its old height below something tall (a small window in a scrolling tab).
    st.textContent = '.mapp-who-row{min-width:1400px!important} .mapp-invite-preview{min-width:1400px!important} .mapp-applink{min-width:1400px!important} .mapp-admin-block.mapp-settings-page{min-height:0!important;margin-top:900px!important}';
    document.head.appendChild(st);
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERVER = U(1), CH = U(2), INSTALL = U(3), REL = U(4), OWNER = U(7), CAT = U(5), SB = U(30), SB_CH = U(31), SB_REL = U(32);
const EVERYONE = U(10), MODS = U(11), MEMBERS = U(12), ADMINS = U(13), NEWBIES = U(14);
const GENERAL = U(40), EVENTS = U(41), RULES = U(42), STAFF = U(43);
const ME = OWNER, MY_DEVICE = '44444444-4444-4444-8444-444444444444';

const real = manifestOf(appDir);
if (!real) throw new Error(`no app "${appDir}" in packages/miniapps-builtin`);
const manifest = real;
const soundboardFields: MiniappManifest = {
    manifest_version: 1, id: 'cl.soundboard', name: 'Soundboard', version: '1.2.0', description: 'Short sounds everyone in a call can play.',
    icon: 'icon.png', age_rating: '0+', kind: 'on_device', bridge: 1, entry: 'index.html', platforms: ['desktop'], sessions: { shared: true },
    layouts: ['right_panel'], capabilities: ['files', 'call.sound'],
    actions: [{ id: 'sounds.play', label: 'Play sounds', default: 'everyone' }, { id: 'sounds.add', label: 'Add sounds', default: 'managers' }],
    settings: [
        { id: 'volume_cap', label: 'Loudest a sound may play', description: 'Percent of the caller\'s own volume.', type: 'number', default: 80, min: 10, max: 100 },
        { id: 'cooldown', label: 'Wait between sounds', type: 'choice', default: '2', choices: [{ id: '0', label: 'No wait' }, { id: '2', label: '2 seconds' }, { id: '5', label: '5 seconds' }] },
        { id: 'show_names', label: 'Show who played a sound', type: 'switch', default: true },
    ],
} as MiniappManifest;
const fields = scene === 'fields';
const install = fields ? SB : INSTALL, channel = fields ? SB_CH : CH, release = fields ? SB_REL : REL, man = fields ? soundboardFields : manifest;

const P = Permissions;
const longRole = `${man.name} admins with a long role name`;
const roles = [
    { role_id: EVERYONE, name: '@everyone', position: 0, is_everyone: true, color: 0, permissions: String(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.READ_MESSAGE_HISTORY | P.ADD_REACTIONS | P.ATTACH_FILES | P.EMBED_LINKS) },
    { role_id: NEWBIES, name: 'New here', position: 1, is_everyone: false, color: 0x8a8f98, permissions: '0' },
    { role_id: MEMBERS, name: 'Members', position: 2, is_everyone: false, color: 0x4fb3ff, permissions: '0' },
    { role_id: MODS, name: 'Moderators', position: 3, is_everyone: false, color: 0x2dd4a7, permissions: String(P.MANAGE_MESSAGES | P.KICK_MEMBERS) },
    { role_id: ADMINS, name: longRole, position: 4, is_everyone: false, color: 0xf5a524, permissions: '0' },
];
const members = [
    { user_id: OWNER, username: 'dawson', nickname: 'Dawson', role_ids: [], muted_until: null },
    { user_id: U(20), username: 'rio', nickname: 'Rio', role_ids: [MEMBERS, ADMINS], muted_until: null },
    { user_id: U(21), username: 'sam', nickname: 'Sam', role_ids: [MEMBERS], muted_until: null },
    { user_id: U(22), username: 'noisy', nickname: 'Noisy Neighbour', role_ids: [MEMBERS], muted_until: null },
    { user_id: U(23), username: 'kit', nickname: 'Kit', role_ids: [NEWBIES], muted_until: null },
];
// Saved rows, the same shape for every app (Forms: exactly the rows it always had): @everyone holds what the app gives
// everyone; New here can't use it; the long-named role manages it and holds every manager action; Moderators and Sam
// hold the last manager action; Noisy Neighbour may not do the first everyone action.
const everyoneActs = man.actions.filter(a => a.default === 'everyone').map(a => a.id);
const managerActs = man.actions.filter(a => a.default !== 'everyone').map(a => a.id);
const lastManager = managerActs[managerActs.length - 1] ?? man.actions[0]?.id;
const seedRows = () => fields ? [] : [
    { target_kind: 'role', target_id: EVERYONE, allow_bits: 0, deny_bits: 0, allow_actions: everyoneActs, deny_actions: [] },
    { target_kind: 'role', target_id: NEWBIES, allow_bits: 0, deny_bits: 1, allow_actions: [], deny_actions: [] },
    { target_kind: 'role', target_id: ADMINS, allow_bits: 2, deny_bits: 0, allow_actions: managerActs, deny_actions: [] },
    ...(lastManager ? [
        { target_kind: 'role', target_id: MODS, allow_bits: 0, deny_bits: 0, allow_actions: [lastManager], deny_actions: [] },
        { target_kind: 'member', target_id: U(21), allow_bits: 0, deny_bits: 0, allow_actions: [lastManager], deny_actions: [] },
    ] : []),
    ...(everyoneActs.length ? [{ target_kind: 'member', target_id: U(22), allow_bits: 0, deny_bits: 0, allow_actions: [], deny_actions: [everyoneActs[0]] }] : []),
];
// A per-app id: 26 letters a-z and digits 2-7 (contract §2), made from the member's last digits.
const appUser = (uid: string) => ('m' + uid.replace(/-/g, '').slice(-12).replace(/[0189]/g, (d) => 'abcd'['0189'.indexOf(d)])).padEnd(26, 'q');

// ── the fake server's saved state (sessionStorage, so a reload of the page reads back what was saved) ───────────
type Row = { seq: number; author_user_id: string; author_device_id: string; client_event_id: string; epoch: number; nonce: string; ct: string; sig: string };
type Srv = {
    settings: Record<string, boolean | number | string>; cap: number | null; rows: any[];
    events: Record<string, Row[]>; snaps: Record<string, (Omit<Row, 'seq'> & { upto_seq: number }) | null>;
    sites: Array<{ host: string; subdomains: boolean; state: 'ok' | 'off' }>;
    verify: { config: unknown; answers: unknown; version: number } | null;
    topics: { create_every_s: number; reply_every_s: number };
};
const KEY = `ast:${appDir}:${fields ? 'fields' : 'app'}`;
if (q.get('fresh') === '1') {
    sessionStorage.removeItem(KEY);
    q.delete('fresh');
    history.replaceState(null, '', `${location.pathname}?${q.toString()}`);
}
const blank = (): Srv => ({
    settings: fields ? { volume_cap: 70 } : {}, cap: 500 * 1024 * 1024, rows: seedRows(), events: {}, snaps: {},
    sites: man.capabilities.includes('web.page') ? [
        { host: 'status.example.org', subdomains: false, state: 'ok' },
        { host: 'docs.a-very-long-documentation-site-name-for-the-tournament.example.org', subdomains: true, state: 'ok' },
    ] : [],
    verify: null,
    topics: { create_every_s: 0, reply_every_s: 0 },
});
const srv: Srv = (() => { try { return { ...blank(), ...JSON.parse(sessionStorage.getItem(KEY) ?? 'null') }; } catch { return blank(); } })();
const keep = () => sessionStorage.setItem(KEY, JSON.stringify(srv));

// Verification's server (contract §18): the SDK stand-in's toy, in the real shapes.
const verify = man.capabilities.includes('verify') ? new FakeVerify({ manifest: man, data: { readers: new Set(), boxes: new Map() }, memberById: () => null } as any) : null;
if (verify && srv.verify) Object.assign(verify, srv.verify);
const verifyMe = { id: appUser(ME), manager: true, actions: () => man.actions.map(a => a.id), push: () => undefined } as any;

const W = window as any;
W.__api = [] as Array<{ method: string; path: string; body?: unknown }>;
W.__events = [] as Array<{ type: string; body: unknown }>;
W.__sent = [] as Array<{ conversation_id: string; content: unknown }>;
W.__unknown = [] as string[];
W.__clip = null as string | null;

const enc = (x: unknown) => btoa(unescape(encodeURIComponent(JSON.stringify(x))));
const dec = (s: string) => JSON.parse(decodeURIComponent(escape(atob(s))));
const push = (type: string, payload: unknown) => setTimeout(() => dispatchMiniappWs(type, payload), 15);

axios.defaults.adapter = (async (config: any) => {
    const full = new URL(String(config.url ?? ''), location.href);
    const url = full.pathname;
    const method = (config.method ?? 'get').toLowerCase();
    const body = typeof config.data === 'string' ? (() => { try { return JSON.parse(config.data); } catch { return config.data; } })() : config.data;
    W.__api.push({ method, path: url + full.search, ...(body !== undefined ? { body } : {}) });
    const ok = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config, request: {} });
    const fail = (status: number, data: unknown) => Promise.reject(Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, config, response: { status, data, headers: {}, config } }));
    await new Promise(r => setTimeout(r, 20));
    let m: RegExpMatchArray | null;
    const settingsNow = () => ({ ...srv.settings });
    if (/\/miniapps\/servers\/[^/]+\/installs$/.test(url)) return ok({ installs: [{
        install_id: install, channel_id: channel, app_id: man.id, release_id: release, pending_release_id: null, capabilities: man.capabilities,
        settings: settingsNow(), storage_cap_bytes: srv.cap, stored_bytes: 2_400_000, created_at: '2026-12-12T00:00:00Z', can_use: true, can_manage: true,
    }] });
    if (url.includes('/miniapps/releases/')) return ok({ release_id: release, app_id: man.id, version: man.version, bundle_hash: 'h', manifest: man });
    if (url.endsWith(`/installs/${install}/access`) && method === 'get') return ok({ actions: man.actions, overrides: srv.rows, me: { use: true, manage: true, actions: man.actions.map(a => a.id) } });
    if (url.endsWith(`/installs/${install}/access`) && method === 'put') {
        const r = body as any;
        srv.rows = srv.rows.filter(x => !(x.target_kind === r.target_kind && x.target_id === r.target_id));
        if (r.allow_bits || r.deny_bits || r.allow_actions?.length || r.deny_actions?.length) srv.rows.push(r);
        keep(); push('miniapp:actions', { install_id: install });
        return ok({ ok: true });
    }
    if (url.endsWith(`/installs/${install}`) && method === 'patch') {
        const b = body as any;
        if (b.settings) srv.settings = { ...b.settings };
        if ('storage_cap_mb' in b) srv.cap = b.storage_cap_mb === null ? null : b.storage_cap_mb * 1024 * 1024;
        keep(); push('miniapp:install', { install_id: install });
        return ok({ ok: true });
    }
    if (url.endsWith(`/installs/${install}/grants`)) return ok({ grants: {} });
    if (url.endsWith(`/installs/${install}/member-grants`)) return fail(404, { code: 'NOT_FOUND' });
    if (url.endsWith(`/installs/${install}/me`)) return ok({
        install_id: install, app_id: man.id, release_id: release, pending_release_id: null, channel_id: channel, capabilities: man.capabilities, settings: settingsNow(),
        actions: man.actions.map(a => a.id), can_manage: true, app_user_id: appUser(ME), storage: { stored_bytes: 0, cap_bytes: srv.cap },
        trust: { tier: 'cipherline', kind: 'on_device', approved_domains: [], minors_can_open: true },
    });
    if ((m = url.match(/\/miniapps\/installs\/[^/]+\/members$/))) {
        const ids: string[] = String(config.params?.ids ?? '').split(',').filter(Boolean);
        return ok({ members: members.filter(x => ids.length === 0 || ids.includes(x.user_id) || ids.includes(appUser(x.user_id))).map(x => ({ user_id: x.user_id, app_user_id: appUser(x.user_id) })) });
    }
    if (url.match(/\/miniapps\/installs\/[^/]+\/sessions$/)) return ok({ sessions: [{ session_id: install, install_id: install, mode: 'shared', created_by: ME, spectators: false, head_seq: (srv.events[install] ?? []).length, players: [] }] });
    if ((m = url.match(/\/miniapps\/sessions\/([^/]+)\/events$/))) {
        const sid = m[1];
        const log = srv.events[sid] ??= [];
        if (method === 'post') {
            const b = body as Omit<Row, 'seq'>;
            const dup = log.find(r => r.client_event_id === b.client_event_id);
            if (dup) return ok({ seq: dup.seq, duplicate: true });
            const row: Row = { ...b, seq: log.length + 1, author_user_id: ME };
            log.push(row); keep();
            try { W.__events.push(dec(row.ct)); } catch { /* not ours */ }
            push('miniapp:event', { install_id: install, session_id: sid, seq: row.seq, sealed: row });
            return ok({ seq: row.seq });
        }
        const after = Number(config.params?.after ?? full.searchParams.get('after') ?? 0) || 0;
        return ok({ events: log.filter(r => r.seq > after), head_seq: log.length });
    }
    if ((m = url.match(/\/miniapps\/sessions\/([^/]+)\/snapshot$/))) return ok({ head_seq: (srv.events[m[1]] ?? []).length, snapshot: srv.snaps[m[1]] ?? null });
    if ((m = url.match(/\/miniapps\/sessions\/([^/]+)\/snapshots$/))) { srv.snaps[m[1]] = { ...(body as any), author_user_id: ME }; keep(); return ok({ ok: true }); }
    if (url.endsWith(`/installs/${install}/files`) && method === 'get') return ok({ files: [] });
    if (url.endsWith(`/installs/${install}/web/sites`)) {
        if (method === 'get') return ok({ sites: srv.sites, may_edit: true, on: 'desktop' });
        const b = body as { host: string; subdomains: boolean };
        const host = String(b.host).toLowerCase();
        if (srv.sites.some(s => s.host === host)) return fail(409, { code: 'MINIAPP_WEB_SITE_EXISTS' });
        const site = { host, subdomains: !!b.subdomains, state: 'ok' as const };
        srv.sites.push(site); keep(); push('miniapp:web', { install_id: install });
        return ok(site);
    }
    if ((m = url.match(/\/installs\/[^/]+\/web\/sites\/([^/]+)$/)) && method === 'delete') {
        const host = decodeURIComponent(m[1]);
        srv.sites = srv.sites.filter(s => s.host !== host); keep(); push('miniapp:web', { install_id: install });
        return ok({});
    }
    if (verify && (m = url.match(/\/installs\/[^/]+\/verify(\/.*)?$/))) {
        const path = m[1] ?? '';
        const named: Record<string, [string, unknown]> = {
            'get ': ['verify.get', {}], 'get /config': ['verify.config', {}], 'put /config': ['verify.save', body],
            'get /setup': ['verify.setup', { do: 'plan' }], 'post /setup/apply': ['verify.setup', { do: 'apply' }], 'post /setup/undo': ['verify.setup', { do: 'undo' }],
            'get /waiting': ['verify.waiting', {}], 'get /queue': ['verify.queue', config.params ?? {}], 'get /stats': ['verify.stats', config.params ?? {}],
            'post /ask-again': ['verify.askAgain', {}],
        };
        const [vm, vp] = named[`${method} ${path}`] ?? [`verify.${path.slice(1)}`, body ?? {}];
        try {
            const r = await verify.handle(verifyMe, vm, vp);
            if (vm === 'verify.save') { srv.verify = { config: verify.config, answers: verify.answers, version: verify.version }; keep(); }
            return ok(r);
        } catch (e: any) { return fail(e?.code === 'MINIAPP_NOT_ALLOWED' ? 403 : 400, { code: e?.code, message: e?.message }); }
    }
    if (url.endsWith(`/installs/${install}/topics/config`)) {
        if (method === 'put') { srv.topics = { ...srv.topics, ...(body as any) }; keep(); }
        return ok(srv.topics);
    }
    if (url.match(/\/keys\/identity_keys$/)) return ok([{ device_id: MY_DEVICE, identity_key_pub_b64: 'cHVi' }]);
    if (url.endsWith(`/servers/${SERVER}/automations`)) return fail(404, { code: 'NOT_FOUND' });
    if ((m = url.match(/\/channels\/([^/]+)\/messages$/)) && method === 'post') return ok({ id: crypto.randomUUID(), sender_user_id: ME });
    if (url.endsWith('/miniapps/catalog')) return ok({ apps: [] });
    if (url.endsWith('/miniapps/me')) return ok({ enabled: true, can_install: true });
    if (url.endsWith(`/channels/${channel}/overrides`)) return ok([]);
    if (url.endsWith(`/categories/${CAT}/overrides`)) return ok([]);
    if (url.endsWith('/roles')) return ok(roles);
    if (url.endsWith('/members')) return ok(members);
    if (url.endsWith(`/servers/${SERVER}/members/page`)) return ok({ members, next_cursor: null });
    if (url.endsWith('/me/permissions')) return ok({ permissions: '-1' });
    W.__unknown.push(`${method} ${url}`);
    return ok({});
}) as any;

// What Electron's preload gives the renderer, as far as this page needs it: the channel key epoch, the clipboard and
// channel-message sealing (the card dialog's Post). Nothing here is real crypto: the harness only proves the flow.
// `apps.stripKeyFragments` is Electron's (electron/app-crypto.ts, copied: that file needs Node's crypto): only fragments
// that carry k= / sk= go. Without it the renderer falls back to removing EVERY `#...`, which no shipped desktop does.
const FRAGMENT_RE = /#[^\s#"'<>()[\]{}`]*/g;
const ENCODED_FRAGMENT_RE = /%23[^\s#"'<>()[\]{}`]*/gi;
const secretFrag = (frag: string) => frag.slice(1).split(/[&;]/).some((p) => { const eq = p.indexOf('='); return eq >= 0 && ['k', 'sk'].includes(p.slice(0, eq).toLowerCase()); });
const stripStr = (s: string) => s.replace(FRAGMENT_RE, (f) => (secretFrag(f) ? '' : f)).replace(ENCODED_FRAGMENT_RE, (e) => {
    let d = e; try { d = decodeURIComponent(e); } catch { /* kept */ }
    return d.startsWith('#') && secretFrag('#' + d.slice(1).split(/[\s#]/)[0]) ? '' : e;
});
const stripDeep = (x: unknown): unknown => typeof x === 'string' ? stripStr(x) : Array.isArray(x) ? x.map(stripDeep)
    : x && typeof x === 'object' && !(x instanceof ArrayBuffer) && !ArrayBuffer.isView(x) ? Object.fromEntries(Object.entries(x).map(([k, v]) => [stripStr(k), stripDeep(v)])) : x;
W.electronAPI = {
    apps: { stripKeyFragments: async (v: unknown) => ({ value: stripDeep(v), removed: 0 }) },
    getLatestChannelEpoch: async () => 1,
    writeClipboard: async (t: string) => { W.__clip = t; },
    encryptChannelMessage: async (json: string) => ({ epoch: 1, nonce_b64: 'bm9uY2U=', ciphertext_b64: enc(json), signature_b64: 'c2ln' }),
};
registerMiniappCardSender({ token: 'jwt', userId: ME, deviceId: MY_DEVICE, onSent: (msg) => { W.__sent.push({ conversation_id: msg.conversation_id, content: msg.content }); } });

// The platform host: the frame is the REAL app build, served by the shots script on another origin.
const framesBase = q.get('frames');
const formsUrl = q.get('forms');
const frameSrc = framesBase ? `${framesBase}/${appDir}/index.html` : formsUrl && appDir === 'forms' ? `${formsUrl}/index.html` : `${location.origin}/harness/miniapps-stub-frame.html`;
W.__webHostCalls = [] as string[];
const host: MiniappsPlatformHost = {
    prepare: async () => ({ frame_id: `f${Math.random().toString(36).slice(2, 8)}`, frame_src: frameSrc }),
    closeFrame: async () => undefined, setFrameVisible: async () => undefined, revoke: async () => undefined,
    // A seal that opens again (base64 of the record): enough for the log to read back what the page saved.
    seal: async (_ctx: unknown, type: string, body: unknown, h?: unknown) => ({ nonce_b64: 'bm9uY2U=', ciphertext_b64: enc({ type, body, ...(h ? { h } : {}) }), signature_b64: 'c2ln' }),
    open: async (_ctx: unknown, sealed: { ciphertext_b64: string }) => dec(sealed.ciphertext_b64),
    cacheUsage: async () => ({ used_bytes: 0, budget_bytes: 0 }), setCacheBudget: async () => undefined, clearCache: async () => undefined,
    onFrameStopped: () => () => undefined,
    // A web slot that only records: nothing on the settings page may ever reach it (contract §5.5).
    web: new Proxy({}, { get: (_t, k) => k === 'onEvent' ? () => () => undefined : async (a: unknown) => { W.__webHostCalls.push(String(k)); return a; } }),
} as unknown as MiniappsPlatformHost;
setMiniappsHostForTests(host);
setMiniappsIdentity({ userId: ME, deviceId: MY_DEVICE });
miniappsStore.setAccount(ME);
const SEE_SEND = String(P.VIEW_CHANNEL | P.SEND_MESSAGES);
const chans = [
    { channel_id: GENERAL, server_id: SERVER, kind: 'text', name: 'general', topic: null, position: 0, parent_category_id: null, my_permissions: SEE_SEND },
    { channel_id: EVENTS, server_id: SERVER, kind: 'text', name: 'events-and-sign-ups-for-the-saturday-tournament', topic: null, position: 1, parent_category_id: null, my_permissions: SEE_SEND },
    { channel_id: RULES, server_id: SERVER, kind: 'text', name: 'rules', topic: null, position: 2, parent_category_id: null, my_permissions: String(P.VIEW_CHANNEL) },
    { channel_id: STAFF, server_id: SERVER, kind: 'text', name: 'staff', topic: null, position: 3, parent_category_id: null, my_permissions: SEE_SEND },
    { channel_id: CH, server_id: SERVER, kind: 'app', name: man.name, topic: null, position: 4, parent_category_id: CAT, my_permissions: SEE_SEND, miniapp_install_id: INSTALL, miniapp_app_id: man.id },
];
registerMentionsLinks({
    channels: (s) => (s === SERVER ? chans : []) as any,
    openChannel: () => true,
    openProfile: () => undefined,
    findApp: (id) => (id === INSTALL ? { serverId: SERVER, serverName: 'Fusion', channelId: CH, appId: man.id, name: man.name } : null),
});
W.__opened = [] as Array<{ serverId: string; installId: string }>;
registerMiniappNavigator((serverId, installId) => { W.__opened.push({ serverId, installId }); return true; });

const Shell: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <div style={{ display: 'flex', height: '100vh', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif', overflow: 'hidden' }}>
        <div style={{ width: 72, flexShrink: 0, background: 'var(--cl-abyss)' }} />
        <div style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 12 }}>
            <div style={{ fontWeight: 800, padding: '4px 8px 14px' }}>Fusion</div>
            {['general', 'events', 'rules', 'staff'].map(n => <div key={n} style={{ padding: '6px 8px', opacity: .75 }}># {n}</div>)}
            <div style={{ fontSize: 10, letterSpacing: 1.3, opacity: .6, padding: '14px 8px 6px', fontWeight: 700 }}>APPS</div>
            <div style={{ padding: '6px 8px', opacity: .9 }}>{man.name}</div>
        </div>
        <div data-testid="chat" style={{ flex: 1, minWidth: 0, background: 'var(--cl-base, var(--cl-abyss))', overflowY: 'auto', padding: scene === 'links' ? '24px 20px' : 0 }}>{children}</div>
        <div style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 16, opacity: .8 }}>Members</div>
    </div>
);

const pasted = q.get('link');
const link = Miniapps.buildAppLink(INSTALL, 'Staff application for the Saturday tournament crew', { form: 'f12' });
const elsewhere = Miniapps.buildAppLink(U(99), 'Bug report', { form: 'f3' });
// A title whose base64url ends in `_` (the link must still be read whole, never cut before its last character).
const underscore = Miniapps.buildAppLink(INSTALL, 'What should we play on Friday?', { form: 'f1' });
const poll = Miniapps.buildAppLink(INSTALL, 'Map vote', { form: 'f7' });
/**
 * One chat message, drawn the way ChatPane draws it (2026-12-15): the text with bare card links taken out
 * (stripBareCardLinks: a message that is only app links shows only their chips), the rest through the REAL
 * formatter and renderTextWithMentions (an app link in words reads `cipherline.chat/app/…`), Ctrl+C restoring
 * full links, then the embed row with a chip for each app link (the first three links, as ChatPane).
 */
const Msg: React.FC<{ who: string; text: string; dm?: boolean }> = ({ who, text, dm }) => {
    const shown = stripBareCardLinks(text);
    const chips = embedUrlsOf(text).slice(0, 3).filter(u => embedKindOf(u) === 'applink');
    return (
        <div data-testid="msg" data-who={who} style={{ display: 'flex', gap: 12, padding: '8px 0' }}>
            <div style={{ width: 40, height: 40, borderRadius: 20, background: 'var(--cl-raise)', flexShrink: 0 }} />
            <div className="cl-msg-col" style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 14 }}>{who} <span style={{ opacity: .5, fontWeight: 500, fontSize: 12 }}>Today at 9:41</span></div>
                {shown.trim() !== '' && (
                    <div data-testid="msg-text" onCopy={handleMessageCopy} style={{ fontSize: 15, lineHeight: 1.375, wordBreak: 'break-word', margin: '2px 0 6px' }}>
                        {renderFormatted(shown, { renderLeaf: (leaf, _k, ctx) => (ctx.inLink ? leaf : renderTextWithMentions(leaf, ME, {}, undefined, undefined, 'jwt')) })}
                    </div>
                )}
                <div className="cl-embed-row flex flex-col gap-1 w-full items-start" style={{ marginTop: shown.trim() === '' ? 4 : 0 }}>
                    {chips.map(u => <AppLinkChip key={u} url={u} token="jwt" currentServerId={dm ? null : SERVER} />)}
                </div>
            </div>
        </div>
    );
};

const tabFor: Record<string, 'overview' | 'permissions' | 'settings'> = { overview: 'overview', perms: 'permissions', 'perms-change': 'permissions', 'perms-advanced': 'permissions', apptab: 'settings', fields: 'settings' };

/** The dialog, and a way to close and open it again (a new frame, reading everything back). */
const Dialog: React.FC = () => {
    const [n, setN] = useState(0);
    const [open, setOpen] = useState(true);
    useEffect(() => { W.__remount = () => { setOpen(false); setTimeout(() => { setOpen(true); setN(x => x + 1); }, 60); }; W.__closed = !open; }, [open]);
    if (!open) return null;
    return (
        <AppSettingsDialog key={n} serverId={SERVER} token="jwt" installId={install} parentCategoryId={CAT} parentCategoryName="Apps"
            ownerUserId={OWNER} currentUserId={ME} myPermissions={P.ADMINISTRATOR | P.MANAGE_CHANNELS} initialTab={tabFor[scene]}
            initialAction={scene === 'perms-change' ? (q.get('action') ?? lastManager ?? null) : null} onClose={() => setOpen(false)} />
    );
};
W.__tab = () => document.querySelector('[role=dialog] [role=tab][aria-selected=true], [role=dialog] [aria-pressed=true][data-value], [role=dialog] [aria-checked=true]')?.textContent?.trim() ?? null;

void (async () => {
    const root = createRoot(document.getElementById('root')!);
    root.render(
        <ToastProvider>
            <Shell>
                {scene === 'links' && <>
                    {/* The first three chips keep their places (the shots script clicks chip 1 and 2). */}
                    <Msg who="Dawson" text={`Crew sign-ups are open, fill this in by Friday: ${link}`} />
                    <Msg who="Rio" text={elsewhere} />
                    {pasted && <Msg who="Sam" dm text={`(in a DM) the link you copied: ${pasted}`} />}
                    <Msg who="Lee" text={`${underscore}\n${poll}`} />
                    <Msg who="Kai" text={`${poll}, can someone check the map list before tonight?`} />
                    <Msg who="Mo" text={`The old form from the other server ${elsewhere} is closed now`} />
                </>}
                {tabFor[scene] && <Dialog />}
            </Shell>
            <InviteDialogHost />
        </ToastProvider>,
    );
    if (scene === 'post') {
        await openCardDialog({
            serverId: SERVER, appChannelId: CH, appName: man.name, owner: {}, link,
            card: { type: 'miniapp_card', install_id: INSTALL, app_id: man.id, title: 'Staff application for the Saturday tournament crew', body: 'Tell us when you can help and which games you know. Takes about five minutes.', button: { label: 'Fill in', payload: '{"form":"f12"}' } } as any,
        });
    }
    (window as any).__ready = true;
})();
