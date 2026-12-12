/* eslint-disable -- visual harness, not shipped */
// A viewport-sized mock of the app: the sidebar friends list and the member list draw friends'
// "Listening to ..." lines (REAL StatusLine), and with ?leave=1 a profile popover is open
// (REAL ProfilePopoutCard, at ProfileModal's own z-[10000]/z-[10001] layers) and the REAL
// "You're leaving Cipherline" dialog is raised from it, as when a song in the profile is clicked.
// Imports nothing that only exists after the change, so it also shoots the "before".
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/settings-descent.css';
import '../src/styles/layout-drift.css';
import '../src/styles/profile-v3.css';
import '../src/utils/clPhysics';
import { loadWebFonts } from '../src/utils/webFonts';
import React from 'react';
import { StatusLine } from '../src/components/StatusLine';
import { ProfilePopoutCard } from '../src/components/profile/ProfilePopoutCard';
import { buildProfileCardData } from '../src/components/profile/buildProfileCardData';
import { ProfilePresence, ProfileAvatarBadge } from '../src/components/profile/ProfilePresence';
import LeavingCipherlineHost from '../src/components/LeavingCipherlineDialog';
import { requestLeave } from '../src/utils/externalLinks/leaveGate';
import { describeExternalLink } from '../src/utils/externalLinks/describeLink';
import { listeningStore, type Listening } from '../src/utils/integrations/listening';
import secureLocalStore from '../src/utils/secureLocalStore';

loadWebFonts();
const q = new URLSearchParams(location.search);
const LEAVE = q.get('leave') === '1';

const IDS = { a: '11111111-1111-4111-8111-1111111111aa', b: '11111111-1111-4111-8111-1111111111bb', c: '11111111-1111-4111-8111-1111111111cc', d: '11111111-1111-4111-8111-1111111111dd' };
const names: Record<string, string> = { [IDS.a]: 'mira', [IDS.b]: 'beethoven_fan_99', [IDS.c]: 'nightowl', [IDS.d]: 'jules' };
const now = Date.now();
const rec = (o: Partial<Listening>): Listening => ({ kind: 'listening', source: 'spotify', track: 'Teardrop', artist: 'Massive Attack', album: 'Mezzanine', startedAt: now - 60_000, durationMs: 330_000, endsAt: now + 3600_000, ...o });
listeningStore.set(IDS.a, rec({}));
listeningStore.set(IDS.b, rec({ track: 'Symphony No. 9 in D Minor, Op. 125 "Choral": IV. Presto - Allegro assai', artist: 'Royal Concertgebouw Orchestra, Berliner Philharmoniker & Wiener Singverein', album: 'The Complete Symphonies' }));
listeningStore.set(IDS.c, rec({ source: 'soundcloud', track: 'late night drive (unreleased mix)', artist: 'Tycho', album: null }));
listeningStore.set(IDS.d, rec({ kind: 'watching', source: 'youtube', track: 'How the Moon Formed', artist: 'Kurzgesagt', album: null }));
const st = () => ({ status: 'online', custom_status_text: null, custom_status_emoji: null, custom_status_expires_at: null, current_game: null, on_mobile: false });
const statuses: any = Object.fromEntries(Object.values(IDS).map((id) => [id, st()]));

const Row: React.FC<{ id: string; member?: boolean }> = ({ id, member }) => (
    <div className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg">
        <div className="w-8 h-8 rounded-full shrink-0" style={{ background: '#243056' }} />
        <div className="flex-1 min-w-0 pr-2">
            <p className="font-semibold text-[13px] text-white truncate leading-tight">{names[id]}</p>
            {member
                ? <StatusLine entry={statuses[id]} userId={id} renderGame={(g) => g} className="text-[12px] text-white/45 leading-tight mt-0.5" />
                : <p className="text-[11px] truncate leading-tight" style={{ color: 'var(--cl-faint)' }}><StatusLine entry={statuses[id]} userId={id} renderGame={(g) => g} fallback="Online" /></p>}
        </div>
    </div>
);

const Popover = () => {
    const id = IDS.a;
    const p = { user_id: id, username: names[id], discriminator: 7, avatar_url: null, banner_url: null, last_seen_at: null, status: 'online', custom_status_text: null, custom_status_emoji: null, bio: null, level: 3, badges: [], showcase: { blocks: [] }, links: [] } as any;
    const data = buildProfileCardData(p, { isOwn: false, anniversary: 0, myInterests: [], mostPlayed: [], verified: false });
    const act = { kind: 'listening', title: 'Teardrop', detail: 'by Massive Attack on Spotify', source: 'spotify', progress: { startedAt: now - 60_000, durationMs: 330_000 }, url: 'https://open.spotify.com/track/67Hna13dNDkZvBpTXRIaOJ', linkLabel: 'Open Teardrop on Spotify' };
    return (
        <>
            {/* ProfileModal's z-[10000] / z-[10001], inline: tailwind does not scan harness/ */}
            <div className="fixed inset-0" style={{ background: 'transparent', zIndex: 10000 }} />
            <div className="custom-scrollbar fixed ppo-pop" style={{ right: 260, top: 80, width: 300, zIndex: 10001 }} data-testid="profile-popover">
                <ProfilePopoutCard userId={id} token="" isSelf={false} className="ppo--float" label="profile" enter={false} data={data}
                    avatarId={null} bannerId={null} avatarSrc={null} bannerSrc={null}
                    presence={<ProfilePresence entry={statuses[id]} userId={id} onMobile={false} lastSeen={null} />}
                    activities={[act as any]} avatarBadge={<ProfileAvatarBadge entry={statuses[id]} onMobile={false} />} mutuals={null} onOpenFull={() => {}} brief />
            </div>
        </>
    );
};

const App = () => (
    // Like Dashboard's root (w-screen h-screen relative): NOT position:fixed, which would make a stacking
    // context and trap the popover's z-index inside it (an early version of this harness did, and hid the bug).
    <div style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden', display: 'flex', background: 'var(--cl-abyss, #0B1022)', fontFamily: 'Nunito, sans-serif', color: '#F4F7FF' }}>
        <aside data-scene="sidebar" style={{ width: 240, flex: 'none', background: 'var(--cl-deep, #131A30)', padding: 8 }}>
            <div style={{ font: '700 11px/1.4 Nunito', color: '#A7B3D4', margin: '4px 8px 8px' }}>FRIENDS</div>
            {Object.values(IDS).map((id) => <Row key={id} id={id} />)}
        </aside>
        <main style={{ flex: 1, minWidth: 0, padding: 20, color: '#A7B3D4', font: '600 13px Nunito' }}>chat pane</main>
        <aside data-scene="members" style={{ width: 240, flex: 'none', background: 'var(--cl-deep, #131A30)', padding: 8 }}>
            <div style={{ font: '700 11px/1.4 Nunito', color: '#A7B3D4', margin: '4px 8px 8px' }}>ONLINE — 4</div>
            {Object.values(IDS).map((id) => <Row key={id} id={id} member />)}
        </aside>
        {LEAVE && <Popover />}
        <LeavingCipherlineHost />
    </div>
);

await secureLocalStore.hydrate().catch(() => {});
createRoot(document.getElementById('root')!).render(<App />);
if (LEAVE) setTimeout(() => {
    // A real click carries a user gesture; the harness raises the dialog the way openExternalLink does after one.
    requestLeave(describeExternalLink(new URL('https://open.spotify.com/track/67Hna13dNDkZvBpTXRIaOJ')));
}, 400);
