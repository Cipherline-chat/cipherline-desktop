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
import React from 'react';
import axios from 'axios';
import { DiscoverPane } from '../src/components/discover/DiscoverPane';
import { ServerSettingsModal } from '../src/components/server/ServerSettingsModal';

/**
 * Server discovery phase 1 QA harness: the REAL Discover page and the REAL Server settings → Discovery tab, network stubbed.
 *   ?d=pane     &s=default|empty|none|error|unavailable|loading|long   &open=<slug>  &report=1
 *   ?d=settings &s=notready|ready|pending|changes|listed|hidden|delisted|manager
 *   &theme=dark|light
 */
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'pane';
const s = q.get('s') ?? (d === 'pane' ? 'default' : 'notready');
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const never = () => new Promise<never>(() => {});
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LONG = s === 'long';

const RAW: Array<[string, string, string, string[], number, number | null, boolean?]> = [
    // name, category, tagline, tags, members, hue (null = no images), featured
    ['Retro Game Night', 'gaming', 'Weekly retro game nights, speedrun tips and a very patient #help channel.', ['retro', 'speedrun', 'snes'], 1240, 210, true],
    ['Pixel Painters', 'art', 'Share pixel art, get kind critique, join the monthly palette challenge.', ['pixelart', 'aseprite'], 860, 320, true],
    ['Rust Learners', 'tech', 'Ask anything about Rust. Beginners welcome, no question too small.', ['rust', 'programming', 'beginners'], 15400, 25, true],
    ['Quiet Study Hall', 'study', 'Camera-off study sessions with a timer bot and lo-fi in the voice room.', ['pomodoro', 'focus'], 312, 160],
    ['Synth Workshop', 'music', 'Patch notes, modular rigs and a Friday listening party.', ['synth', 'modular', 'production'], 98, 280],
    ['Español Café', 'languages', 'Practice Spanish with native speakers. Every level, every accent.', ['spanish', 'practice'], 2210, 40],
    ['Trail Runners', 'sports', 'Routes, gear talk and Sunday long-run check-ins.', ['running', 'outdoors'], 57, null],
    ['Indie Devs', 'creators', 'Devlogs, playtests and launch-day support for small studios.', ['gamedev', 'indie'], 4400, 190],
    [LONG ? 'The Extraordinarily Long-Named Society for Collaborative Worldbuilding and Tabletop Storytelling' : 'Worldbuilders', 'other',
        LONG ? 'Supercalifragilisticexpialidociousworldbuildingwithoutanyspacesatallsothewrapgetstested and then a normal sentence that keeps going past two lines for sure.' : 'Maps, lore bibles and a weekly one-shot.',
        LONG ? ['worldbuilding-and-lore', 'tabletop-roleplaying', 'cartography-nerds'] : ['ttrpg', 'lore'], 640, 250],
];
const LISTINGS = RAW.map(([name, category, tagline, tags, members, hue, featured], i) => ({
    server_id: uid(100 + i), slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32).replace(/-$/, ''),
    name, category, tagline, tags, language: category === 'languages' ? 'es' : 'en', featured: !!featured, members,
    members_label: members >= 1000 ? `${(members / 1000).toFixed(1).replace(/\.0$/, '')}K` : String(members),
    icon: hue == null ? null : { attachment_id: `dicon-${hue}`, key_b64: 'k', nonce_b64: 'n' },
    banner: hue == null ? null : { attachment_id: `dbanner-${hue}`, key_b64: 'k', nonce_b64: 'n' },
}));
const META = {
    available: true,
    categories: ['gaming', 'tech', 'music', 'art', 'study', 'creators', 'languages', 'sports', 'social', 'anime', 'movies', 'books', 'business', 'other'].map(id => ({ id, label: id[0].toUpperCase() + id.slice(1) })),
    languages: [{ id: 'en', label: 'English' }, { id: 'es', label: 'Español' }, { id: 'de', label: 'Deutsch' }, { id: 'pt', label: 'Português' }],
    limits: { slug_min: 3, slug_max: 32, tagline_min: 10, tagline_max: 120, description_min: 10, description_max: 1000, tags_max: 5, tag_max_chars: 24 },
};

// ── Settings fixtures ── (Safety: copied from mod-ux-safety-main.tsx, the Relaxed level a not-ready server would have)
const sets = (o: any = {}) => ({
    join: { min_account_age_hours: 24, require_verified_email: true, pow_difficulty: 0, approval: 'lockdown_only', ...o.join },
    raid: { mode: 'lockdown', joins_per_minute: 15, lockdown_minutes: 30, ...o.raid },
    antinuke: { mode: 'freeze', budgets: { channel_delete: 3, role_delete: 3, kick: 10, ban: 10, purge: 5, permission_grant: 5 }, ...o.antinuke },
    invites: 'as_set',
    dm: { friend_request_min_days: 0, pause_in_lockdown: true, ...o.dm },
    lockdown: { join_mode: 'queue', quarantine_recent: true, slowmode_seconds: 30 },
    ...o.top,
});
const PRESETS: any = {
    off: sets({ join: { min_account_age_hours: 0, require_verified_email: false, approval: 'off' }, raid: { mode: 'off' }, antinuke: { mode: 'alert' } }),
    relaxed: sets({ join: { min_account_age_hours: 0, require_verified_email: false, approval: 'off' }, raid: { mode: 'alert', joins_per_minute: 25 }, antinuke: { mode: 'alert' } }),
    balanced: sets(),
    strict: sets({ join: { min_account_age_hours: 168, pow_difficulty: 14, approval: 'failing_gate' }, raid: { joins_per_minute: 8, lockdown_minutes: 60 }, antinuke: { mode: 'strip' }, dm: { friend_request_min_days: 3 }, top: { invites: 'mods_only' } }),
    lockdown: sets(),
};
const SAFETY: any = {
    pending_migration: false, configured: true, level: 'relaxed', custom: false, overrides: {},
    settings: PRESETS.relaxed, presets: PRESETS,
    limits: { MIN_JOINS_PER_MINUTE: 3, MAX_JOINS_PER_MINUTE: 1000, MAX_LOCKDOWN_MINUTES: 1440, MAX_SLOWMODE_SECONDS: 21600, MAX_BUDGET: 200, MAX_FRIEND_REQUEST_DAYS: 30 },
    server_kind: 'community', rules: [{ title: 'Be kind and respectful' }], wizard_completed: true, owner_user_id: 'me', trusted_admins: [],
    lockdown: { active: false, until: null, auto: false, started_by: null, started_at: null, opts: {} },
    raid: { joins_last_minute: 2, threshold: 15, member_count: 340 }, pending_join_requests: 0,
    mod: { pending_migration: false, config: {
        join_checks: { created_within_hours: 0, created_between: null, name_patterns: [], generated_name: { enabled: false, checks: [] }, on_hit: 'queue' },
        honeypot: { channel_id: null, action: 'quarantine', duration_s: 86400, cleanup_window_s: 3600 },
        logs: { mod_log_channel_id: null, categories: { moderation: true, invites: false, safety: true }, include_automated: true },
    }, suggested_ladder: [], warnings: [] },
};

const SID = uid(1);
const R = (id: string, met: boolean, label: string, detail: string | null, target: string | null, extra: any = {}) => ({ id, met, label, detail: met ? null : detail, target: met ? null : target, unlock_at: null, ...extra });
const readiness = (allMet: boolean) => [
    R('owner_two_step', allMet, 'Two-step sign-in is on for your account', 'Turn it on in Settings, Devices & security.', 'account_security'),
    R('owner_account', true, 'Your account is at least 30 days old', null, null),
    R('owner_standing', true, 'Your account is in good standing', null, null),
    R('server_age', allMet, 'The server is at least 14 days old', 'Your server is 9 days old.', null, allMet ? {} : { unlock_at: '2026-12-16T00:00:00Z', detail: 'You can apply on Dec 16.' }),
    R('members', true, 'At least 25 members whose accounts are 7+ days old', null, null),
    R('moderators', allMet, 'At least 2 moderators besides you, each with two-step sign-in', 'You have 1 moderator besides you. Give a role that can kick, ban or manage messages to at least 2 people.', 'roles'),
    R('rules_screen', allMet, 'Members accept the rules before chatting', 'Turn on “Members accept the rules before chatting”.', 'rules_gate'),
    R('server_guide', allMet, 'The server guide is on', 'New members get a short tour of your server.', 'server_guide'),
    R('protection_level', true, 'Protection level is Balanced or Strict', null, null),
    R('raid_protection', true, 'Raid protection is on', null, null),
    R('explicit_filter', allMet, 'Explicit images are blurred or blocked', 'Turn on the explicit image filter.', 'rules_media'),
    R('no_adult_channels', allMet, 'No age-restricted channels', '2 channels are marked age-restricted.', 'channels', allMet ? {} : { target_ids: [uid(33), uid(34)] }),
];
const LISTING = (status: string, extra: any = {}) => ({
    slug: 'retro-game-night', status, hidden: false, tagline: 'Weekly retro game nights, speedrun tips and a very patient #help channel.', description: 'Weekly retro game nights, speedrun tips and a very patient #help channel.', category: 'gaming',
    tags: ['retro', 'speedrun', 'snes'], language: 'en', featured: false, review_note: null, reviewed_at: null,
    submitted_at: '2026-12-10T10:00:00Z', listed_at: null, delisted_until: null, ...extra,
});
function ownerView() {
    const ready = s !== 'notready';
    const base = { available: true, is_owner: s !== 'manager', members: 1240, members_label: '1.2K', ready, readiness: readiness(ready), suggested_slug: 'retro-game-night', listing: null as any, public_url: null as any };
    if (s === 'soon') base.available = false;
    if (s === 'pending') base.listing = LISTING('pending');
    if (s === 'changes') base.listing = LISTING('changes_requested', { review_note: 'Your tagline says “18+ memes”. Discover is open to everyone 13 and up, so please change it and send it again.' });
    if (s === 'listed' || s === 'manager') { base.listing = LISTING('listed', { listed_at: '2026-12-10T12:00:00Z' }); base.public_url = 'https://cipherline.chat/s/retro-game-night'; }
    if (s === 'hidden') { base.listing = LISTING('listed', { hidden: true }); base.ready = false; base.readiness = readiness(false); }
    if (s === 'delisted') base.listing = LISTING('delisted', { review_note: 'Removed from Discover by Cipherline staff for breaking the Discover guidelines.', delisted_until: '2027-01-10T00:00:00Z' });
    return base;
}

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '').replace(/^https?:\/\/[^/]+/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url, config.data ?? null, config.params ?? null]);
    await wait(30);
    if (url === '/discovery/meta') return ok(META);
    if (url === '/discovery/servers') {
        if (s === 'loading') return never();
        if (s === 'error') throw rej(500);
        if (s === 'unavailable') return ok({ available: false, items: [], featured: [], total: 0 });
        const p = config.params ?? {};
        let items = s === 'empty' ? [] : LISTINGS;
        if (s === 'none' || p.q === 'zzz') items = [];
        if (p.category) items = items.filter(l => l.category === p.category);
        if (p.q) items = items.filter(l => (l.name + l.tagline + l.tags.join(' ')).toLowerCase().includes(String(p.q).toLowerCase()));
        const featured = (p.q || p.category || p.language || s === 'empty' || s === 'none') ? [] : LISTINGS.filter(l => l.featured);
        return ok({ available: true, items: items.slice(p.offset ?? 0, (p.offset ?? 0) + (p.limit ?? 24)), featured, total: items.length });
    }
    let mm = /^\/discovery\/servers\/([^/]+)$/.exec(url);
    if (mm) {
        const l = LISTINGS.find(x => x.slug === mm![1]);
        if (!l) throw rej(404, { code: 'NOT_LISTED' });
        await wait(250);
        return ok({ ...l, description: 'We meet every Friday at 8 PM Central for a different retro game. Bring a controller, or just come and watch.\n\nNew here? Say hi in #welcome and pick your favourite consoles in #roles.',
            rules: ['Be kind. No harassment, slurs or dogpiling.', 'No NSFW anywhere. Discover is for everyone 13+.', 'Spoilers go in spoiler tags.', 'No piracy links or ROM requests.', 'Self-promotion only in #showcase.', 'Use English in the main channels.', 'Listen to the mods.', 'Have fun.'],
            channels: [['welcome', 'text'], ['rules', 'text'], ['general', 'text'], ['speedruns', 'text'], ['showcase', 'text'], ['help', 'text'], ['Lounge', 'huddle'], ['Game night', 'voice'], ['off-topic', 'text'], ['memes', 'text']].map(([name, kind]) => ({ name, kind })) });
    }
    if (/^\/discovery\/servers\/[^/]+\/join$/.test(url)) return ok({ invite_code: 'harnessCode1' });
    if (url === '/discovery/reports') return ok({ ok: true });
    if (url === `/servers/${SID}/discovery`) {
        if (m === 'get') return ok(ownerView());
        return ok(ownerView());
    }
    if (/\/servers\/[^/]+\/discovery\/(submit|withdraw)$/.test(url)) return ok(ownerView());
    if (/\/servers\/[^/]+\/channels$/.test(url)) return ok([{ channel_id: uid(31), name: 'general', kind: 'text' }, { channel_id: uid(33), name: 'after-dark', kind: 'text' }, { channel_id: uid(34), name: 'spicy-memes', kind: 'text' }]);
    if (/\/safety\/status$/.test(url)) return ok({ lockdown: SAFETY.lockdown, pending_migration: false });
    if (/\/safety$/.test(url)) return ok(SAFETY);
    if (/\/safety\/(snapshots|deleted-channels|antinuke-events)$/.test(url)) return ok([]);
    if (/\/needs-attention$/.test(url)) return ok({ total: 0, pending_join_requests: 0, open_reports: 0, lockdown_active: false, paused_automations: [], runner_error_streaks: [], schedules_running_low: [] });
    if (/\/(roles|emojis|invites|members|bans)$/.test(url)) return ok([]);
    return ok({});
};

const SERVER: any = {
    server_id: SID, name: 'Retro Game Night', description: 'Weekly retro games.', icon_attachment: 'dicon-210', icon_key_b64: 'k', icon_nonce_b64: 'n',
    banner_attachment: 'dbanner-210', banner_key_b64: 'k', banner_nonce_b64: 'n', owner_user_id: s === 'manager' ? 'someone-else' : 'me', created_at: new Date().toISOString(), default_notification_level: 'all', system_channel_id: null,
    guide_enabled: s !== 'notready',
};

const Rail = () => <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss, #070A15)', borderRight: '1px solid var(--cl-border)' }} />;

const PaneApp = () => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep, #0B0F1E)' }}>
        <Rail />
        <div className="app-pane-solo" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, height: '100%', overflow: 'hidden' }}>
            <DiscoverPane token="t" memberServerIds={new Set([LISTINGS[1].server_id])} onJoinCode={c => { (window as any).__joined = c; }} onOpenServer={() => {}}
                openSlug={q.get('open') ? { slug: q.get('open')!, nonce: 1 } : null}
                serversVisible access={{ servers: [], userId: 'me', permissions: {}, loadPermissions: () => {} }} />
        </div>
    </div>
);

const SettingsApp = () => (
    <>
        <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep, #0B0F1E)' }}>
            <Rail /><div style={{ width: 268, borderRight: '1px solid var(--cl-border)', padding: '16px 14px', fontSize: 14 }}># general</div><div style={{ flex: 1 }} />
        </div>
        <ServerSettingsModal server={SERVER} token="t" userId="me" myPermissions={s === 'manager' ? (1n << 1n) : (1n << 40n) - 1n} onClose={() => {}} onServerUpdated={() => {}} tabRequest={{ tab: 'discovery' as any, nonce: 1 }} />
    </>
);

createRoot(document.getElementById('root')!).render(d === 'settings' ? <SettingsApp /> : <PaneApp />);
