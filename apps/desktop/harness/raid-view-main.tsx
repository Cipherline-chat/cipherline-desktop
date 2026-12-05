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
import React from 'react';
import axios from 'axios';
import { RaidView } from '../src/components/modmode/RaidView';
import { tapRaidMessage, tapRaidJoin } from '../src/components/modmode/raidTap';
import { __resetRosterCache } from '../src/utils/serverRosterCache';

/**
 * Live raid view harness. The REAL RaidView over an app-like backdrop (server rail + the list/chat group it covers, as in
 * Dashboard), network stubbed, and a raid simulated through the real tap.
 *   &s=raid|calm|limited     scenario
 *   &theme=dark|light
 *   &live=1                  keep the raid going (a message every 400 ms) instead of a fixed snapshot
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const s = q.get('s') ?? 'raid';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };
try { __resetRosterCache(); } catch {}

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1);
const ME = uid(2);
const OWNER = uid(3);
const MOD2 = uid(4);
const CH = { general: uid(101), lfg: uid(102), memes: uid(103), intro: uid(104), announcements: uid(105), voiceA: uid(201), voiceB: uid(202), calls: uid(203) };
const CHANNELS = [
    { channel_id: CH.announcements, name: 'announcements', kind: 'text' },
    { channel_id: CH.general, name: 'general', kind: 'text' },
    { channel_id: CH.lfg, name: 'looking-for-group', kind: 'text' },
    { channel_id: CH.memes, name: 'memes-and-clips', kind: 'text' },
    { channel_id: CH.intro, name: 'introductions', kind: 'text' },
    { channel_id: CH.voiceA, name: 'Squad voice', kind: 'voice', active_call_session_id: uid(301) },
    { channel_id: CH.voiceB, name: 'Chill lounge', kind: 'voice', active_call_session_id: uid(302) },
    { channel_id: CH.calls, name: 'Calls', kind: 'huddle' },
];
const REG_NAMES = ['wren', 'leo', 'mira', 'kenji', 'priya', 'sol', 'ada', 'theo', 'juno', 'nico', 'ines', 'omar', 'yuki', 'bram', 'lena', 'ravi', 'zoe', 'finn', 'ivy', 'kai'];
const REGULARS = REG_NAMES.map((n, i) => ({ id: uid(1000 + i), name: n }));
const RAID = s === 'calm' ? [] : Array.from({ length: 26 }, (_, i) => ({ id: uid(2000 + i), name: `${['nitro', 'gift', 'free', 'claim'][i % 4]}_drop${(i * 37) % 97}` }));
const now0 = Date.now();
const ago = (ms: number) => new Date(now0 - ms).toISOString();
const ageOf = (i: number) => (i % 9 === 8 ? 'lt30d' : i % 5 === 4 ? 'lt1d' : 'lt1h');

const ROSTER = () => ({
    generated_at: new Date().toISOString(), window_min: 60, member_count: 1840,
    age_counts: { lt1h: RAID.filter((_, i) => ageOf(i) === 'lt1h').length, lt1d: 4, lt30d: 31, older: 1780 },
    owner_id: OWNER, moderator_ids: [OWNER, ME, MOD2], moderators_truncated: false,
    rows: [
        ...RAID.map((r, i) => ({ user_id: r.id, username: r.name, discriminator: i, avatar_url: null, nickname: null, joined_at: ago(170_000 - i * 5_500), account_age: ageOf(i), left: i === 25, banned: false, kicks_24h: i === 3 ? 2 : i === 11 ? 1 : 0 })),
        { user_id: uid(1500), username: 'newcomer_sam', discriminator: 1, avatar_url: null, nickname: null, joined_at: ago(7 * 60_000), account_age: 'older', left: false, banned: false, kicks_24h: 0 },
    ],
});
const MEMBERS = [
    ...REGULARS.map(r => ({ user_id: r.id, username: r.name, discriminator: 1, nickname: null, avatar_url: null, status: 'online', joined_at: ago(400 * 86400_000), muted_until: null, role_ids: [] })),
    { user_id: ME, username: 'Dawson', discriminator: 1, nickname: null, avatar_url: null, status: 'online', joined_at: ago(900 * 86400_000), muted_until: null, role_ids: [] },
    { user_id: OWNER, username: 'Kenji (owner)', discriminator: 1, nickname: null, avatar_url: null, status: 'online', joined_at: ago(900 * 86400_000), muted_until: null, role_ids: [] },
    { user_id: MOD2, username: 'Priya (mod)', discriminator: 1, nickname: null, avatar_url: null, status: 'online', joined_at: ago(700 * 86400_000), muted_until: null, role_ids: [] },
];

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url, config.data ?? null]);
    await new Promise(r => setTimeout(r, 20));
    if (/\/mod-mode\/roster$/.test(url)) {
        if (s === 'limited') throw Object.assign(new Error('403'), { isAxiosError: true, response: { status: 403, data: {}, headers: {} } });
        return ok(ROSTER());
    }
    if (/\/members\/[^/]+\/cases$/.test(url)) return ok({ pending_migration: false, open_warns: 1, next_before: null, cases: [
        { case_number: 58, action: 'kick', status: 'closed', reason: 'Spam links', duration_s: null, expires_at: null, created_at: ago(40 * 60_000), ended_at: null, actor_username: 'Priya', actor_kind: 'user', automatic: false },
        { case_number: 51, action: 'warn', status: 'open', reason: 'Invite links in #general', duration_s: null, expires_at: null, created_at: ago(5 * 3600_000), ended_at: null, actor_username: 'Kenji', actor_kind: 'user', automatic: false },
    ] });
    if (/\/bans\/bulk$/.test(url)) { const ids = JSON.parse(config.data).user_ids; return ok({ ok: true, banned: ids.length, results: ids.map((user_id: string) => ({ user_id, status: 'banned' })) }); }
    if (/\/servers\/[^/]+\/members$/.test(url)) return ok(MEMBERS);
    if (/\/servers\/[^/]+\/roles$/.test(url)) return ok([]);
    if (/\/voice-moderation$/.test(url)) return ok([{ user_id: REGULARS[4].id, muted_until: new Date(now0 + 3600_000).toISOString(), deafened_until: null }]);
    return ok({});
};

let mid = 0;
const say = (userId: string, channelId: string, text: string, agoMs: number, extra: Record<string, unknown> = {}) => {
    const id = uid(900000 + ++mid);
    tapRaidMessage({ server_id: SID, channel_id: channelId, message_id: id, sender_user_id: userId, created_at: new Date(Date.now() - agoMs).toISOString() }, { type: 'text', text, client_msg_id: `c${id}`, ...extra });
    return id;
};
const del = (userId: string, channelId: string, target: string, agoMs: number) =>
    tapRaidMessage({ server_id: SID, channel_id: channelId, message_id: uid(950000 + ++mid), sender_user_id: userId, created_at: new Date(Date.now() - agoMs).toISOString() }, { type: 'delete', target_id: target });

const CHAT = ['anyone up for ranked later?', 'that patch notes thread is wild', 'lol same', 'gg everyone', 'who is hosting game night', 'I can run the lobby at 9', 'did the update break audio for anyone else', 'brb dinner', 'new clip in memes', 'welcome back!'];
const SPAM = ['FREE NITRO 👉 discord-gift.example/claim', 'free nitro!!! 👉👉 discord-gift.example/claim', 'FREE  NITRO 👉 discord-gift.example/claim', 'Fr​ee nitro 👉 discord-gift.example/claim'];

function simulate() {
    // Regulars, over the last 8 minutes, spread across channels.
    for (let i = 0; i < 70; i++) {
        const r = REGULARS[(i * 7) % REGULARS.length];
        const ch = [CH.general, CH.lfg, CH.memes, CH.general, CH.intro][i % 5];
        say(r.id, ch, CHAT[i % CHAT.length], 480_000 - i * 6_500);
    }
    say(MOD2, CH.general, 'heads up, a wave of new accounts is coming in. Do not click the gift links.', 50_000);
    if (s === 'calm') return;
    // The raid: copy-paste spam in #general, a burst in the last 2 minutes.
    RAID.forEach((r, i) => {
        if (i === 25) return;
        const n = 1 + (i % 4);
        for (let k = 0; k < n; k++) say(r.id, i % 6 === 5 ? CH.memes : CH.general, SPAM[(i + k) % SPAM.length], 110_000 - i * 3_000 - k * 900);
    });
    // Ghost pings: mention, deleted by the author 2 s later.
    for (const i of [2, 7, 13]) {
        const t = 30_000 + i * 1000;
        const id = say(RAID[i].id, CH.general, `<@u:${REGULARS[i].id}:${REGULARS[i].name}> check your DMs`, t, { mentions: [{ type: 'user', id: REGULARS[i].id }] });
        del(RAID[i].id, CH.general, id, t - 2000);
    }
    // One deleted by a moderator.
    const bad = say(RAID[5].id, CH.lfg, 'selling accounts cheap, dm me', 25_000);
    del(MOD2, CH.lfg, bad, 20_000);
    tapRaidMessage({ server_id: SID, channel_id: CH.memes, message_id: uid(990001), sender_user_id: RAID[10].id, created_at: new Date(Date.now() - 12_000).toISOString() }, { type: 'attachment', filename: 'totally-not-a-virus.exe' });
    // Two live joins right now (the chart's last bar).
    tapRaidJoin(SID, uid(2100));
    tapRaidJoin(SID, uid(2101));
}

const Backdrop = () => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2, 3].map(i => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div style={{ flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: '268px 1fr', position: 'relative', overflow: 'hidden' }}>
            <div style={{ borderRight: '1px solid var(--cl-border)', padding: '16px 14px', fontSize: 14 }}># general<br /># announcements</div>
            <div style={{ padding: 24, fontSize: 14, opacity: .7 }}>chat underneath</div>
            <RaidView
                serverId={SID} serverName="Game night collective" token="t" userId={ME} deviceId="dev-1"
                myPermissions={s === 'limited' ? 1n << 11n : (1n << 40n) - 1n} isOwner={false}
                channels={CHANNELS}
                voiceParticipants={{ [CH.voiceA]: [REGULARS[0].id, REGULARS[1].id, RAID[4]?.id ?? REGULARS[2].id, REGULARS[4].id], [CH.voiceB]: [REGULARS[6].id] }}
                huddleCalls={{ [CH.calls]: [{ call_id: uid(401), name: 'Ranked grind', participants: [REGULARS[8].id, REGULARS[9].id] }] }}
                onClose={() => ((window as any).__closed = true)}
                onOpenHistory={() => ((window as any).__history = true)}
            />
        </div>
    </div>
);

createRoot(document.getElementById('root')!).render(<Backdrop />);
setTimeout(() => {
    simulate();
    (window as any).__ready = true;
    if (q.get('live') === '1') {
        let i = 0;
        setInterval(() => { const r = RAID[i % RAID.length]; say(r.id, CH.general, SPAM[i % SPAM.length], 0); i++; }, 400);
    }
}, 300);
