/* eslint-disable -- visual harness, not shipped */
/**
 * Discover tabs + Cipherline Store harness (apps-store S2, renders 01-02): the REAL DiscoverPane (Servers, Apps, Bots),
 * the REAL app page, "Add to a server" list, consent sheet and bot store, over a stubbed API (axios adapter + the
 * apps-ui appsApi stub). Laid out like Dashboard: rail + the page + the activity panel, so 1000x720 is as narrow as the
 * app gets.
 *   ?tab=servers|apps|bots   ?preset=1 (opened from a server's settings)   ?age=adult|minor|unknown
 *   ?s=default|empty|error|long   ?panel=0 (no activity panel)   ?theme=dark|light   ?tabs=apps (only those tabs open)
 */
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
import '../src/styles/brand-fonts.css';
import * as engine from '../src/theme/engine';
import React from 'react';
import axios from 'axios';
import * as client from '../src/utils/apps/appsClient';
import { DiscoverPane } from '../src/components/discover/DiscoverPane';
import type { ServerAccess } from '../src/components/discover/store/storeAccess';

const q = new URLSearchParams(location.search);
const s = q.get('s') ?? 'default';
const theme = q.get('theme') ?? 'dark';
const tabsOpen = new Set((q.get('tabs') ?? 'servers,apps,bots').split(','));
const LONG = s === 'long';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
if (q.get('broken') === '1') {
    const st = document.createElement('style');
    st.textContent = '.dst-card{min-width:1400px!important}';
    document.head.appendChild(st);
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const never = () => new Promise<never>(() => {});
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// ── Servers tab fixtures (same shape as discovery-main.tsx) ──
const LISTINGS = [
    ['Retro Game Night', 'gaming', 'Weekly retro game nights, speedrun tips and a very patient #help channel.', 1240, true],
    ['Pixel Painters', 'art', 'Share pixel art, get kind critique, join the monthly palette challenge.', 860, true],
    ['Rust Learners', 'tech', 'Ask anything about Rust. Beginners welcome, no question too small.', 15400, true],
    ['Quiet Study Hall', 'study', 'Camera-off study sessions with a timer bot and lo-fi in the voice room.', 312, false],
    ['Synth Workshop', 'music', 'Patch notes, modular rigs and a Friday listening party.', 98, false],
].map(([name, category, tagline, members, featured], i) => ({
    server_id: uid(100 + i), slug: String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, category, tagline, tags: [], language: 'en', featured,
    members, members_label: String(members), icon: null, banner: null,
}));
const META = {
    available: true, visible: true,
    categories: ['gaming', 'tech', 'music', 'art', 'study', 'other'].map(id => ({ id, label: id[0].toUpperCase() + id.slice(1) })),
    languages: [{ id: 'en', label: 'English' }], report_types: [],
    limits: { slug_min: 3, slug_max: 32, tagline_min: 10, tagline_max: 120, tags_max: 5, tag_max_chars: 24 },
};

// ── Apps tab fixtures: the four first-party apps, one reviewed connected app, one 18+ app ──
const mf = (id: string, name: string, description: string, extra: any = {}) => ({
    manifest_version: 1, id, name, version: '1.2.0', description, icon: 'icon.png', age_rating: '0+', kind: 'on_device', bridge: 1,
    entry: 'index.html', platforms: ['desktop'], sessions: { shared: true }, layouts: ['center'], capabilities: ['members.names'],
    actions: [{ id: 'use', label: 'Use it', default: 'everyone' }], settings: [], ...extra,
});
const APPS: Array<{ m: any; listing: any }> = [
    { m: mf('cl.watchparty', LONG ? 'Watch Party With An Extremely Long Name That Keeps Going For Testing' : 'Watch Party',
        'Watch YouTube together in sync. Everyone in the channel sees the same frame, and anyone can pause.\n\nWhat it does:\n- One shared player per channel\n- A queue anyone can add to\n- Reactions over the video',
        { platforms: ['desktop', 'phone'], capabilities: ['members.names', 'media.youtube', 'ui.fullscreen'], layouts: ['split'] }),
      listing: { slug: 'watch-party', category: 'watch', featured: true, featured_rank: 1, trust: 'by_cipherline', developer_name: 'Cipherline', shape: 'full', server_count_band: '101-1000' } },
    { m: mf('cl.calendar', 'Event Calendar', 'Plan events, collect RSVPs and post reminder cards in the channel.', { capabilities: ['members.names', 'chat.post_card'], layouts: ['right_panel'] }),
      listing: { slug: 'event-calendar', category: 'plan', featured: true, featured_rank: 2, trust: 'by_cipherline', developer_name: 'Cipherline', shape: 'panel', server_count_band: '11-100' } },
    { m: mf('cl.boardnight', 'Table Flip', 'Chess, checkers and Connect Four in a channel. Play a friend or let the channel watch.', { platforms: ['desktop', 'phone'] }),
      listing: { slug: 'table-flip', category: 'games', featured: true, featured_rank: 3, trust: 'by_cipherline', developer_name: 'Cipherline', shape: 'text', server_count_band: '11-100' } },
    { m: mf('cl.soundboard', 'Soundboard', 'Short sounds everyone in a call can play. Upload your own clips.', { capabilities: ['call.sound', 'files'] }),
      listing: { slug: 'soundboard', category: 'voice', featured: true, featured_rank: 4, trust: 'by_cipherline', developer_name: 'Cipherline', shape: 'panel', server_count_band: '1-10' } },
    { m: mf('dev.pixeltrivia', 'Pixel Trivia', 'Hosted trivia rounds with a leaderboard per server. Questions come from the developer’s server, so the app talks to it while you play.', { kind: 'connected', domains: ['api.pixeltrivia.example', LONG ? 'a-really-long-subdomain-for-cdn-assets-that-should-wrap.pixeltrivia.example' : 'cdn.pixeltrivia.example'] }),
      listing: { slug: 'pixel-trivia', category: 'games', featured: false, featured_rank: null, trust: 'reviewed', developer_name: 'Pixel Trivia Ltd', kind: 'connected', shape: 'text', server_count_band: '11-100' } },
    { m: mf('dev.latenight', 'Late Night Cards', 'A party card game for adult servers.', { age_rating: '18+' }),
      listing: { slug: 'late-night-cards', category: 'games', featured: false, featured_rank: null, trust: 'reviewed', developer_name: 'Party Co', age_rating: '18+', shape: 'text', server_count_band: '1-10' } },
];
// ?phone=1: one app of each kind (desktop, phone or both), the phone one first.
if (new URLSearchParams(location.search).has('phone')) APPS.unshift({ m: mf('dev.buzzer', 'Pocket Buzzer', 'A buzzer for quiz nights: everyone presses on their own phone.', { platforms: ['phone'] }),
    listing: { slug: 'pocket-buzzer', category: 'games', featured: true, featured_rank: 0, trust: 'reviewed', developer_name: 'Lumen Games', shape: 'full', server_count_band: '1-10' } });
// Store reviews for apps (S6 on S2): ratings on the catalog and the list behind each app page.
const RATINGS: Record<string, { average: number; count: number; hist: [number, number, number, number, number] }> = {
    'cl.watchparty': { average: 4.6, count: 23, hist: [0, 1, 1, 6, 15] },
    'cl.calendar': { average: 4.2, count: 5, hist: [0, 0, 1, 3, 1] },
    'cl.boardnight': { average: 3.5, count: 2, hist: [0, 0, 1, 1, 0] },
};
const ago = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
const REVIEW_TEXT = LONG
    ? ['Lovely and simple. ' + 'It works the same for everyone in the call, even with a slow connection. '.repeat(6) + 'https://example.org/' + 'a'.repeat(120), 'Averyveryveryveryverylongwordwithoutanyspacesatalltotestwrappingintheresultsandnarrowpanes'.repeat(2)]
    : ['Everyone in the call sees the same frame. We use it every Friday night.', 'Works well, the queue could use a shuffle button.'];
const reviewList = (id: string) => {
    const r = RATINGS[id];
    const mk = (i: number, stars: 1 | 2 | 3 | 4 | 5, body: string | null, extra: any = {}) => ({
        id: `rv-${id}-${i}`, stars, body, created_at: ago(2 + i * 3), edited_at: null, author: { user_id: `u${i}`, username: ['marlow', 'quinn_k', 'tobiasv', 'ness'][i % 4], avatar_url: null },
        helpful_count: [7, 3, 0, 1][i % 4], helpful_by_me: false, mine: false, reply: null, ...extra });
    const items = r ? [
        mk(0, 5, REVIEW_TEXT[0], { reply: { body: 'Thanks! A shuffle button is coming in the next version.', created_at: ago(1), edited: false, developer_name: 'Cipherline' } }),
        mk(1, 4, REVIEW_TEXT[1]),
        mk(2, 5, null),
    ] : [];
    return { available: true, summary: { average: r?.average ?? null, count: r?.count ?? 0, histogram: r?.hist ?? [0, 0, 0, 0, 0] }, items, next_cursor: null, mine: null,
        can_review: s === 'noreview' ? { ok: false, reason: 'not_installed', ready_at: null } : { ok: true, reason: null, ready_at: null }, can_reply: false };
};
const rel = (id: string) => `rel-${id}`;
const byRel = new Map(APPS.map(a => [rel(a.m.id), a]));

// ── Your servers (Add to a server) ──
const SERVERS = [
    { server_id: uid(1), name: 'Pixel Farm Co-op', owner_user_id: 'me' },
    { server_id: uid(2), name: LONG ? 'The Extraordinarily Long-Named Society for Collaborative Worldbuilding' : 'Worldbuilders', owner_user_id: 'someone' },
    { server_id: uid(3), name: 'Study Group', owner_user_id: 'someone' },
    { server_id: uid(4), name: 'Family', owner_user_id: 'someone' },
];
const PERMS: Record<string, bigint> = { [uid(2)]: (1n << 36n), [uid(3)]: 0n };
const INSTALLED: Record<string, string[]> = { [uid(1)]: ['cl.calendar'] };

// ── Store pictures: the real ones the API ships (apps/api/store-media), served to the real loader with their hashes ──
const MEDIA = import.meta.glob('../../api/store-media/*/*.jpg', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
const PICTURES: Record<string, { banner?: any; screenshots: any[] }> = {};
const BYTES = new Map<string, ArrayBuffer>();
async function loadPictures() {
    for (const [file, url] of Object.entries(MEDIA).sort()) {
        const [, app, name] = file.match(/store-media\/([^/]+)\/([^/]+)\.jpg$/)!;
        const blob = await (await realFetch(url)).blob();
        const bytes = await blob.arrayBuffer();
        const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
        const bmp = await createImageBitmap(blob);
        const pic = { url: `/store/apps/media/${sha}.jpg`, sha256: sha, width: bmp.width, height: bmp.height };
        BYTES.set(pic.url, bytes);
        PICTURES[app] ??= { screenshots: [] };
        if (name === 'banner') PICTURES[app].banner = pic;
        else PICTURES[app].screenshots.push({ ...pic, caption: LONG ? 'A very long caption that has to wrap without pushing the page sideways '.repeat(2).slice(0, 120) : `Screenshot ${name}` });
    }
}
const realFetch = window.fetch.bind(window);
window.fetch = ((input: any, init?: any) => {
    const hit = /\/store\/apps\/media\/[0-9a-f]{64}\.jpg$/.exec(String(input?.url ?? input))?.[0];
    return hit && BYTES.has(hit) ? Promise.resolve(new Response(BYTES.get(hit)!.slice(0))) : realFetch(input, init);
}) as typeof fetch;

axios.defaults.adapter = (async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '').replace(/^https?:\/\/[^/]+/, '');
    const m = String(config.method ?? 'get').toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config, request: {} });
    ((window as any).__http ||= []).push([m, url]);
    await wait(30);
    if (url.startsWith('/oauth2/authorize/preview')) { // the bot add sheet (?pv=slow keeps waiting, ?pv=fail refuses)
        if (q.get('pv') === 'slow') return never();
        if (q.get('pv') === 'fail') throw rej(500);
        const d = (window as any).__appsHarness.detail(config.params.client_id);
        return ok({ application: { id: d.application_id, name: d.name, description: d.summary, verified: d.verified, privacy_policy_url: null, terms_of_service_url: null, server_count_band: d.server_count_band, cl_reviewed: true },
            scopes: d.install.scopes, permissions: d.install.permissions, dangerous_permissions: '0', cl_scopes: [], guilds: [{ id: config.params.guild_id, name: 'Server', grantable_permissions: d.install.permissions, installed: false }] });
    }
    if (url === '/discovery/meta') return tabsOpen.has('servers') ? ok(META) : ok({ ...META, visible: false });
    if (url === '/discovery/servers') return ok({ available: true, items: LISTINGS, featured: LISTINGS.filter(l => l.featured), total: LISTINGS.length, offset: 0, limit: 24 });
    if (url === '/miniapps/me') { if (!tabsOpen.has('apps')) throw rej(404, { code: 'MINIAPPS_NOT_AVAILABLE' }); return ok({ enabled: true, can_install: true }); }
    if (url === '/miniapps/catalog') {
        if (s === 'error') throw rej(500);
        if (s === 'loading') return never();
        const list = s === 'empty' ? [] : APPS;
        return ok({ apps: list.map(({ m: x, listing }) => ({ app_id: x.id, name: x.name, release_id: rel(x.id), version: x.version, bundle_hash: 'h', platforms: x.platforms, capabilities: x.capabilities,
            ...PICTURES[x.id], description: x.description, age_rating: x.age_rating, kind: x.kind, domains: x.domains ?? [], updated_at: '2026-12-12T00:00:00Z', ...(RATINGS[x.id] && s !== 'noratings' ? { rating: { average: RATINGS[x.id].average, count: RATINGS[x.id].count } } : {}), ...listing })) });
    }
    const sr = url.match(/^\/store-reviews\/app\/([^/?]+)$/);
    if (sr && m === 'get') return ok(reviewList(decodeURIComponent(sr[1])));
    const rm = url.match(/^\/miniapps\/releases\/(.+)$/);
    if (rm) { const a = byRel.get(rm[1])!; return ok({ release_id: rm[1], app_id: a.m.id, version: a.m.version, bundle_hash: 'h', manifest: a.m }); }
    const im = url.match(/^\/miniapps\/servers\/([^/]+)\/installs$/);
    if (im && m === 'get') return ok({ installs: (INSTALLED[im[1]] ?? []).map((app_id, i) => ({ install_id: uid(500 + i), channel_id: uid(600 + i), app_id, release_id: rel(app_id), pending_release_id: null, capabilities: [], settings: {}, storage_cap_bytes: null, stored_bytes: 0, created_at: '2026-12-12T00:00:00Z' })) });
    if (im && m === 'post') { await wait(300); return ok({ install_id: uid(700), channel_id: uid(701) }); }
    return ok({});
}) as any;

// ── Bots tab: the apps-ui appsApi stub reads window.__appsHarness ──
const BOTS: [string, string, string[], boolean, boolean, string][] = [
    ['Ticketbot', 'Support tickets for your mods: members open one with /ticket, mods claim and close it.', ['moderation', 'community'], true, false, '1000+'],
    ['Musicbox', 'A shared music queue for calls. Add songs from your library; everyone can vote to skip.', ['music', 'fun'], false, false, '101-1000'],
    ['Warden', 'Spam and raid protection that works with Cipherline\'s own lockdown and join gates.', ['moderation'], true, false, '1000+'],
    ['Trivia Night', 'Hosted trivia rounds with a leaderboard per server. 40 categories, new questions weekly.', ['games', 'fun'], false, false, '101-1000'],
    ['Standup', 'Daily check-ins for teams: asks three questions in the morning and posts a summary.', ['productivity'], true, false, '101-1000'],
    ['Feedreader', 'Posts new items from RSS and Atom feeds you choose. No tracking links added.', ['news', 'utility'], false, false, '11-100'],
    ['Welcome Mat', 'Greets new members with your own card and hands out a starter role after they accept the rules.', ['community'], false, false, '1000+'],
    ['Reminder', 'Set reminders for yourself or the channel in plain words: "tomorrow 9am stretch".', ['utility', 'productivity'], true, false, '1000+'],
];
const dirBots = BOTS.map(([name, summary, categories, verified, adult, band], i) => ({ application_id: uid(200 + i), name, icon: null, summary, categories, verified, adult, server_count_band: band }));
(window as any).__appsHarness = {
    access: { enabled: true, use: true, dm: true, install: q.get('age') !== 'minor' && q.get('age') !== 'unknown', develop: false, webhook: false },
    directory: dirBots,
    // What the preset server already has (Discover marks these "Added").
    installed: [dirBots[0], dirBots[3]],
    reviews: (_kind: string, id: string) => reviewList(id),
    detail: (id: string) => {
        const b = dirBots.find(x => x.application_id === id) ?? dirBots[0];
        return { ...b, bot_user_id: uid(300), listed_at: '2026-12-01T00:00:00Z', banner: null, developer_name: 'Harbor Labs',
            description: `${b.summary}\n\nIt never reads your channels. It only sees what someone sends it through its commands.`,
            languages: ['en'], website_url: 'https://example.org', support_url: null, privacy_policy_url: 'https://example.org/privacy', terms_of_service_url: null,
            commands: [{ name: 'ticket open', description: 'Open a support ticket' }, { name: 'help', description: 'What it can do' }],
            install: { permissions: String((1n << 11n) | (1n << 14n)), scopes: ['bot', 'applications.commands'], cl_scopes: [] } };
    },
};
(window as any).electronAPI = { platform: 'windows', apps: { setEnabled: async () => true, isEnabled: async () => true } };

const access: ServerAccess = { servers: SERVERS, userId: 'me', permissions: PERMS, loadPermissions: () => {} };

function App() {
    const [ready, setReady] = React.useState(!tabsOpen.has('bots'));
    React.useEffect(() => { if (tabsOpen.has('bots')) void client.startApps({ token: 't', userId: 'me', deviceId: 'dev-1' } as any).then(() => setReady(true)); }, []);
    if (!ready) return null;
    const tab = (q.get('tab') ?? 'servers') as any;
    const request = { tab, serverId: q.get('preset') === '1' ? uid(1) : null, nonce: 1 };
    return (
        <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep, #0B0F1E)' }}>
            <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss, #070A15)', borderRight: '1px solid var(--cl-border)' }} />
            <div className="app-pane-solo" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, height: '100%', overflow: 'hidden' }}>
                <DiscoverPane token="t" memberServerIds={new Set([LISTINGS[1].server_id])} onJoinCode={() => {}} onOpenServer={(id, name) => { (window as any).__opened = [id, name]; }}
                    serversVisible={tabsOpen.has('servers')} access={access} request={request} />
            </div>
            {q.get('panel') !== '0' && <div style={{ width: 300, flex: 'none', borderLeft: '1px solid var(--cl-border)', background: 'var(--cl-abyss, #070A15)' }} />}
        </div>
    );
}
void loadPictures().then(() => createRoot(document.getElementById('root')!).render(<App />));
