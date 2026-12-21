/* eslint-disable -- visual harness, not shipped: three concept homes (mockups) built from the app's own parts */
import React from 'react';
import {
    Search, Radio, Gamepad2, Music2, AtSign, Check, Link2, Download, CalendarHeart, Cake, Compass, ArrowRight,
    MonitorUp, Pin, ShieldCheck, Phone, Users, Sparkles,
} from 'lucide-react';
import { EncryptedAvatar } from '../../src/components/EncryptedAvatar';
import { HomeStatusDot } from '../../src/components/HomeStatusDot';
import { ServerIcon } from '../../src/components/server/ServerIcon';
import { Keys } from '../../src/components/mascot/Keys';
import { ListingCard } from '../../src/components/discover/DiscoverParts';
import { FriendsActivityPanel } from '../../src/components/FriendsActivityPanel';
import '../../src/styles/home-deck.css';
import '../../src/styles/discover.css';
import './concepts.css';
import {
    world, FRESH, LISTINGS, NOW, ago, friendById, serverById, nameOf,
    type Call, type Conv, type Server, type Friend,
} from './world';
import { friendStatuses, presence, voiceParticipants, huddleCalls, serverChannels } from './props';
import { useEncryptedAvatar } from './avatar-stub';
import { LiveHome } from './live';

export const TOKEN = 'harness-token';
export const hue = (id: string) => { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
export const rel = (ms: number) => {
    const m = Math.round((NOW - ms) / 60_000);
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
};
export const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export const DATE = new Date(NOW).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const hour = new Date(NOW).getHours();
export const GREETING = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

// ── Small shared parts (all on the app's own classes) ────────────────────────
export const Av: React.FC<{ id: string; img: string | null; size?: number; group?: boolean; dot?: boolean }> = ({ id, img, size = 32, group, dot = true }) => {
    const f = friendById.get(id);
    return (
        <span className="hd-av" style={{ width: size, height: size }}>
            <EncryptedAvatar attachmentId={img} userId={group ? null : id} token={TOKEN} className="w-full h-full" fallbackSize={Math.round(size * 0.45)}
                isGroup={group} disableClickProfile bypassFriendGate />
            {dot && f && f.status !== 'offline' && <HomeStatusDot status={f.status} onMobile={!!f.on_mobile} />}
        </span>
    );
};
export const Face: React.FC<{ id: string; size: number }> = ({ id, size }) => (
    <span className="hx-face" style={{ width: size, height: size }}>
        <EncryptedAvatar attachmentId={friendById.get(id)?.avatar_url ?? null} userId={id} token={TOKEN} className="w-full h-full"
            fallbackSize={Math.round(size * 0.5)} disableClickProfile bypassFriendGate fallbackText={nameOf(id).slice(0, 1)} />
    </span>
);
export const Faces: React.FC<{ ids: string[]; size?: number; max?: number }> = ({ ids, size = 24, max = 4 }) => (
    <span className="hx-faces">
        {ids.slice(0, max).map(id => <Face key={id} id={id} size={size} />)}
        {ids.length > max && <span className="hx-face hx-face--more" style={{ width: size, height: size }}>+{ids.length - max}</span>}
    </span>
);
export const SIcon: React.FC<{ s: Server; className?: string }> = ({ s, className }) => (
    <ServerIcon serverId={s.server_id} name={s.name} attachmentId={s.icon} keyB64={null} nonceB64={null} token={TOKEN} className={className ?? 'hd-chip'} />
);
export const Head: React.FC<{ icon: React.ReactNode; title: string; count?: string; action?: string }> = ({ icon, title, count, action }) => (
    <div className="hd-head">
        <span className="hd-ic">{icon}</span>
        <h2>{title}</h2>
        {count && <span className="hd-count">{count}</span>}
        {action && <button className="hx-link">{action}</button>}
    </div>
);
export const Pill: React.FC<{ n: number; named?: boolean }> = ({ n, named }) => n > 0 ? <span className={`hd-pill${named ? ' hd-pill--named' : ''}`}>{n}</span> : null;
export const Wave = () => <span className="hd-wave" aria-hidden><i /><i /><i /></span>;
export const Greeting: React.FC<{ sub: string; compact?: boolean; mascot?: boolean; right?: React.ReactNode }> = ({ sub, compact, mascot = true, right }) => (
    <div className={`hd-greet${compact ? ' hx-greet--compact' : ''}`}>
        <div style={{ minWidth: 0 }}>
            <span className="hd-eyebrow">{DATE}</span>
            <h1>{GREETING}, Dawson.</h1>
            <p>{sub}</p>
        </div>
        {right}
        {mascot && (
            <div className="hd-mascotbtn hd-mascotslot">
                <Keys fluid interactive={false} waveOnMount={false} lively={false} idleSway={false} signal={world.servers.some(x => x.mentions) || world.convs.some(x => x.mentions) ? 'alert' : world.servers.some(x => x.unread) || world.convs.some(x => x.unread) ? 'pulse' : 'idle'} costume={null} />
            </div>
        )}
    </div>
);
export const callServer = (c: Call) => serverById.get(c.server_id)!;
export const activity = (f: Friend): { icon: React.ReactNode; text: string; accent?: boolean } | null =>
    f.game ? { icon: <Gamepad2 size={12} />, text: f.game, accent: true }
        : f.listening ? { icon: <Music2 size={12} />, text: `${f.listening.track} · ${f.listening.artist}` }
            : f.say ? { icon: <span>{f.say.emoji}</span>, text: f.say.text }
                : null;
export const callOf = (uid: string) => world.calls.find(c => c.people.includes(uid));

/** "Needs you": unread COUNTS only, the same numbers the rail already shows. Never a message preview. */
export const needs = () => {
    const rows: Array<{ key: string; kind: 'conv' | 'server'; conv?: Conv; server?: Server; n: number; named: boolean; at: number; where?: string }> = [];
    for (const c of world.convs) if (c.unread) rows.push({ key: c.conversation_id, kind: 'conv', conv: c, n: c.unread, named: c.mentions > 0, at: c.last });
    for (const s of world.servers) if (s.unread) rows.push({ key: s.server_id, kind: 'server', server: s, n: s.unread, named: s.mentions > 0, at: s.last, where: s.mentions ? ({ 'S-design': '#standup-notes', 'S-neon': '#raid-planning', 'S-synth': '#patch-swap' } as Record<string, string>)[s.server_id] : undefined });
    return rows.sort((a, b) => Number(b.named) - Number(a.named) || b.at - a.at);
};
export const NeedRow: React.FC<{ r: ReturnType<typeof needs>[number] }> = ({ r }) => (
    <button className="hd-row">
        {r.kind === 'conv'
            ? <Av id={r.conv!.other_user_id ?? r.key} img={r.conv!.avatar_url} group={r.conv!.type === 'group'} />
            : <SIcon s={r.server!} />}
        <span className="hd-body">
            <span className="hd-top">
                <span className="hd-name">{r.kind === 'conv' ? r.conv!.title : r.server!.name}</span>
                {r.named && <span className="hd-tag">named you</span>}
                <span className="hd-time">{rel(r.at)}</span>
            </span>
            <span className="hd-sub hd-sub--quiet"><span>{r.where ? `${r.where} · ` : ''}{r.n} new {r.n === 1 ? 'message' : 'messages'}</span></span>
        </span>
        <Pill n={r.n} named={r.named} />
    </button>
);
export const recents = () => [
    ...world.convs.map(c => ({ key: c.conversation_id, at: c.last, conv: c as Conv | undefined, server: undefined as Server | undefined })),
    ...world.servers.map(s => ({ key: s.server_id, at: s.last, conv: undefined as Conv | undefined, server: s as Server | undefined })),
].sort((a, b) => b.at - a.at);
export const RecentCard: React.FC<{ r: ReturnType<typeof recents>[number] }> = ({ r }) => (
    <button className="hd-card" style={{ ['--hd-hue' as string]: String(hue(r.key)) }}>
        {r.conv ? <Av id={r.conv.other_user_id ?? r.key} img={r.conv.avatar_url} group={r.conv.type === 'group'} /> : <SIcon s={r.server!} />}
        <span className="hd-cardbody">
            <span className="hd-cardname">{r.conv?.title ?? r.server!.name}</span>
            <span className="hd-cardsub">{rel(r.at)}</span>
        </span>
        {r.conv ? <Pill n={r.conv.unread} named={r.conv.mentions > 0} /> : r.server!.mentions ? <Pill n={r.server!.mentions} named /> : r.server!.unread ? <span className="hd-pill hd-pill--quiet" /> : null}
    </button>
);
export const Floor = () => (
    <footer className="hd-floor">
        <span className="hd-floor-sec"><i className="hd-floor-dot" aria-hidden />End-to-end encrypted — every message, every call</span>
        <span className="hd-floor-stats"><span>{world.friends.filter(f => f.status !== 'offline').length} of {world.friends.length} friends on</span><i aria-hidden>·</i><span className={FRESH ? "hd-floor-warn" : ""}>{FRESH ? "no backup yet" : "backed up 2h ago"}</span></span>
        <span className="hd-floor-ver">v0.1.12</span>
    </footer>
);

// ── Concept A: "Live" — what's happening now, with the Friends panel beside it ──
export const CallCard: React.FC<{ c: Call }> = ({ c }) => {
    const s = callServer(c);
    const friendsIn = c.people.filter(id => friendById.has(id));
    return (
        <article className="hx-call" style={{ ['--hd-hue' as string]: String(hue(s.server_id)) }}>
            <div className="hx-call-top">
                <SIcon s={s} className="hx-call-icon" />
                <span className="hx-call-where">{s.name}</span>
                <span className="hx-live"><Wave />Live · {c.startedMin}m</span>
            </div>
            <h3 className="hx-call-name">{c.kind === 'huddle' ? <Phone size={15} /> : <Radio size={15} />}{c.name}</h3>
            <div className="hx-call-who">
                <Faces ids={c.people} size={28} />
                <span className="hx-call-names">{friendsIn.length ? `${friendsIn.map(nameOf).join(', ')}${c.people.length > friendsIn.length ? ` +${c.people.length - friendsIn.length}` : ''}` : `${c.people.length} people`}</span>
            </div>
            <div className="hx-call-foot">
                <span className="hx-call-meta">{c.sharing ? <><MonitorUp size={13} /> Sharing a screen</> : `${c.people.length} in call`}</span>
                <button className="hd-btn hd-btn--sm">Join</button>
            </div>
        </article>
    );
};
const ConceptA: React.FC = () => {
    const rows = needs();
    const total = rows.reduce((n, r) => n + r.n, 0);
    const calls = world.calls;
    return (
        <div className="hd-frame">
            <div className="hd-host custom-scrollbar">
                <div className="hd-inner hx-a">
                    <Greeting compact sub={FRESH ? 'Nothing is happening yet. Your people will show up here.' : `${calls.length} calls live · ${total} new messages waiting · 4 friends online`} />
                    {FRESH ? <Starter /> : (<>
                        <section className="hx-sect">
                            <Head icon={<Radio size={13} />} title="Happening now" count={`${calls.length} live`} />
                            <div className="hx-calls">{calls.map(c => <CallCard key={c.id} c={c} />)}
                                <article className="hx-call hx-call--ghost">
                                    <Phone size={18} />
                                    <span>Start a call</span>
                                    <span className="hx-ghost-sub">with a friend or in one of your servers</span>
                                </article>
                            </div>
                        </section>
                        <div className="hx-a-split">
                            <section className="hd-tile hd-a--cyan">
                                <Head icon={<AtSign size={13} />} title="Needs you" count={`${total} new`} action="Mark all read" />
                                <div className="hd-rows">{rows.slice(0, 5).map(r => <NeedRow key={r.key} r={r} />)}</div>
                            </section>
                            <section className="hd-tile hd-a--orange">
                                <Head icon={<Pin size={13} />} title="Jump back in" />
                                <div className="hd-cards hx-cards-2">{recents().slice(0, 8).map(r => <RecentCard key={r.key} r={r} />)}</div>
                            </section>
                        </div>
                        <section className="hx-sect">
                            <Head icon={<Compass size={13} />} title="New on Discover" action="Browse all" />
                            <ul className="dsc-grid hx-dsc-row">{LISTINGS.slice(0, 4).map(l => <ListingCard key={l.slug} listing={l as any} token={TOKEN} member={false} onOpen={() => {}} />)}</ul>
                        </section>
                    </>)}
                    <Floor />
                </div>
            </div>
        </div>
    );
};

// ── Concept B: "Places" — a launcher of everywhere you go, live state on each ──
const PlaceServer: React.FC<{ s: Server; pinned?: boolean }> = ({ s, pinned }) => {
    const call = world.calls.find(c => c.server_id === s.server_id);
    return (
        <button className={`hx-place${call ? ' is-live' : ''}`} style={{ ['--hd-hue' as string]: String(hue(s.server_id)) }}>
            <span className="hx-place-banner"><BannerImg id={s.banner} />
                {call && <span className="hx-place-live"><Wave />{call.name} · {call.people.length}</span>}
                {pinned && <span className="hx-place-pin"><Pin size={11} /></span>}
                <span className="hx-place-badge">{s.mentions ? <Pill n={s.mentions} named /> : s.unread ? <span className="hd-pill">{s.unread}</span> : null}</span>
            </span>
            <span className="hx-place-body">
                <SIcon s={s} className="hx-place-icon" />
                <span className="hx-place-titles">
                    <span className="hx-place-name">{s.name}</span>
                    <span className="hx-place-sub"><i className="hx-dot-ok" />{s.online} of {s.members} online</span>
                </span>
            </span>
            {call && <span className="hx-place-foot"><Faces ids={call.people} size={20} /><span>{call.people.filter(id => friendById.has(id)).map(nameOf).join(', ') || 'People'} in {call.name}</span></span>}
        </button>
    );
};
export const BannerImg: React.FC<{ id: string | null }> = ({ id }) => {
    const url = useEncryptedAvatar(id);
    return url ? <img className="hx-banner-img" src={url} alt="" /> : null;
};
const PlaceChat: React.FC<{ c: Conv; pinned?: boolean }> = ({ c, pinned }) => {
    const f = c.other_user_id ? friendById.get(c.other_user_id) : undefined;
    const act = f ? activity(f) : null;
    const call = f ? callOf(f.user_id) : undefined;
    return (
        <button className="hx-place hx-place--chat" style={{ ['--hd-hue' as string]: String(hue(c.conversation_id)) }}>
            <span className="hx-place-chathead">
                {c.type === 'group'
                    ? <span className="hx-group"><Face id="u-mira" size={30} /><Face id="u-jun" size={30} /><Face id="u-ava" size={30} /></span>
                    : <Av id={c.other_user_id!} img={c.avatar_url} size={44} />}
                <span className="hx-chathead-right">{pinned && <span className="hx-pin-inline"><Pin size={11} /></span>}<Pill n={c.unread} named={c.mentions > 0} /></span>
            </span>
            <span className="hx-place-name">{c.title}</span>
            <span className={`hx-place-sub${act?.accent ? ' is-accent' : ''}`}>
                {call ? <><Radio size={12} /> In {call.name} · {callServer(call).name}</>
                    : act ? <>{act.icon}<span className="hx-ellip">{act.text}</span></>
                        : c.type === 'group' ? <><Users size={12} /> 5 people · {rel(c.last)}</>
                            : <span>{f?.status === 'offline' ? `Offline · ${rel(c.last)}` : rel(c.last)}</span>}
            </span>
        </button>
    );
};
const ConceptB: React.FC = () => {
    const live = world.calls;
    const playing = world.friends.filter(f => (f.game || f.listening) && f.status !== 'offline');
    return (
        <div className="hd-frame">
            <div className="hd-host custom-scrollbar hx-b-host">
                <div className="hd-inner hx-b">
                    <div className="hx-b-top">
                        <div>
                            <span className="hd-eyebrow">{DATE}</span>
                            <h1 className="hx-b-title">{GREETING}, Dawson.</h1>
                        </div>
                        <label className="hx-search"><Search size={15} /><span>Jump to a friend, server or chat</span><kbd>Ctrl K</kbd></label>
                    </div>
                    {!FRESH && (
                        <div className="hx-strip" role="list">
                            {live.map(c => (
                                <span key={c.id} className="hx-chip hx-chip--live" role="listitem">
                                    <Wave /><b>{c.name}</b><span className="hx-chip-dim">{callServer(c).name}</span><Faces ids={c.people} size={18} max={3} /><button className="hd-btn hd-btn--sm">Join</button>
                                </span>
                            ))}
                            {playing.map(f => (
                                <span key={f.user_id} className={`hx-chip${f.game ? ' hx-chip--game' : ''}`} role="listitem">
                                    <Face id={f.user_id} size={18} /><b>{f.display_name}</b>{f.game ? <Gamepad2 size={12} /> : <Music2 size={12} />}<span className="hx-chip-dim hx-ellip">{f.game ?? `${f.listening!.track}`}</span>
                                </span>
                            ))}
                        </div>
                    )}
                    {FRESH ? <Starter /> : (<>
                        <div className="hx-b-filter">
                            <h2 className="hx-h2">Your places</h2>
                            <span className="dsc-chips">
                                {['All', 'Servers', 'Chats', 'Unread'].map((x, i) => <button key={x} className={`dsc-chip${i === 0 ? ' is-on' : ''}`} aria-pressed={i === 0}>{x}</button>)}
                            </span>
                        </div>
                        <div className="hx-places">
                            <PlaceServer s={world.servers[0]} pinned />
                            <PlaceChat c={world.convs[1]} pinned />
                            <PlaceChat c={world.convs[0]} />
                            <PlaceServer s={world.servers[1]} />
                            <PlaceChat c={world.convs[2]} />
                            <PlaceServer s={world.servers[2]} />
                            <PlaceChat c={world.convs[3]} />
                            <PlaceServer s={world.servers[3]} />
                            <PlaceChat c={world.convs[4]} />
                            <PlaceServer s={world.servers[4]} />
                        </div>
                        <section className="hx-sect">
                            <div className="hx-b-filter"><h2 className="hx-h2">Find more places</h2><button className="hx-link">Open Discover <ArrowRight size={13} /></button></div>
                            <ul className="dsc-grid hx-dsc-row">{LISTINGS.map(l => <ListingCard key={l.slug} listing={l as any} token={TOKEN} member={false} onOpen={() => {}} />)}</ul>
                        </section>
                    </>)}
                    <Floor />
                </div>
            </div>
        </div>
    );
};

// ── Concept C: "Today" — a short digest of since-you-left, plus your next steps ──
type Ev = { at: number; icon: React.ReactNode; tone: 'flash' | 'lume' | 'ok' | 'glow' | 'quiet'; who: React.ReactNode; title: React.ReactNode; sub?: string; act?: string };
const digest = (): Ev[] => {
    const c = world.calls;
    const mira = world.convs[0], crew = world.convs[1];
    return [
        { at: ago(4), tone: 'flash', icon: <AtSign size={12} />, who: <Av id="u-mira" img="img-mira" size={28} />, title: <><b>Mira</b> named you</>, sub: `Direct message · ${mira.unread} new`, act: 'Open' },
        { at: ago(c[1].startedMin), tone: 'lume', icon: <Phone size={12} />, who: <SIcon s={serverById.get('S-design')!} />, title: <><b>Standup</b> started in Design Team</>, sub: `${c[1].people.length} in call`, act: 'Join' },
        { at: ago(15), tone: 'flash', icon: <AtSign size={12} />, who: <SIcon s={serverById.get('S-design')!} />, title: <>You were named in <b>#standup-notes</b></>, sub: 'Design Team · 4 new', act: 'Open' },
        { at: ago(26), tone: 'quiet', icon: <Users size={12} />, who: <Av id="c-crew" img="img-crew" size={28} group />, title: <><b>Weekend crew</b> kept talking</>, sub: `${crew.unread} new messages` },
        { at: ago(c[0].startedMin), tone: 'lume', icon: <Radio size={12} />, who: <SIcon s={serverById.get('S-neon')!} />, title: <><b>Lounge</b> went live in Neon Guild</>, sub: 'Mira, Jun +2 · sharing a screen', act: 'Join' },
        { at: ago(52), tone: 'ok', icon: <Gamepad2 size={12} />, who: <Av id="u-priya" img="img-priya" size={28} />, title: <><b>Priya</b> started playing Hollow Knight: Silksong</> },
        { at: ago(130), tone: 'quiet', icon: <Users size={12} />, who: <SIcon s={serverById.get('S-neon')!} />, title: <><b>3 people</b> joined Neon Guild</>, sub: 'Your server · say hi in #welcome' },
    ];
};
const Starter: React.FC<{ inCard?: boolean }> = ({ inCard }) => {
    const steps = FRESH
        ? [{ d: false, t: 'Back up your keys', s: 'So a new device can read your history', b: 'Back up' },
            { d: false, t: 'Add your first friend', s: 'Share your tag: Dawson#4821', b: 'Add friend' },
            { d: false, t: 'Bring your Discord server', s: 'Channels, roles and emoji come across', b: 'Start' },
            { d: false, t: 'Invite people with a link', s: 'They join straight into your server', b: 'Copy link' },
            { d: false, t: 'Find a server on Discover', s: 'Public servers people chose to list', b: 'Browse' }]
        : [{ d: true, t: 'Back up your keys', s: 'Backed up 2h ago' },
            { d: true, t: 'Add a friend', s: '8 friends' },
            { d: true, t: 'Join a server', s: '5 servers' },
            { d: false, t: 'Invite people to Neon Guild', s: 'Your link works for 7 days', b: 'Copy link' },
            { d: false, t: 'Bring your Discord server', s: 'Channels, roles and emoji come across', b: 'Start' }];
    const done = steps.filter(x => x.d).length;
    return (
        <section className={`hd-tile hd-a--lume hx-starter${inCard ? '' : ' hx-starter--wide'}`}>
            <Head icon={<Sparkles size={13} />} title="Bring your people" count={`${done} of ${steps.length}`} />
            <div className="hx-progress"><i style={{ width: `${(done / steps.length) * 100}%` }} /></div>
            <ol className="hx-steps">
                {steps.map(x => (
                    <li key={x.t} className={x.d ? 'is-done' : ''}>
                        <span className="hx-step-mark">{x.d ? <Check size={12} strokeWidth={3} /> : null}</span>
                        <span className="hx-step-body"><b>{x.t}</b><span>{x.s}</span></span>
                        {x.b && <button className={`hd-btn hd-btn--sm${x.b === 'Copy link' ? '' : ' hx-btn-quiet'}`}>{x.b === 'Copy link' ? <Link2 size={12} /> : x.b === 'Start' ? <Download size={12} /> : null}{x.b}</button>}
                    </li>
                ))}
            </ol>
        </section>
    );
};
const ConceptC: React.FC = () => {
    const ev = FRESH ? [] : digest();
    return (
        <div className="hd-frame">
            <div className="hd-host custom-scrollbar">
                <div className="hd-inner hx-c">
                    <Greeting sub={FRESH ? 'Welcome to Cipherline. Here is how to get your people here.' : `Since you left at ${clock(ago(150))}: you were named twice, two calls started, and Priya is playing Silksong.`} />
                    <div className="hx-c-grid">
                        <div className="hx-c-main">
                            {FRESH ? <Starter /> : (
                                <section className="hd-tile hd-a--cyan hx-digest">
                                    <Head icon={<CalendarHeart size={13} />} title="Since you were away" count={`${ev.length} things`} action="Mark all seen" />
                                    <ol className="hx-tl">
                                        {ev.map((e, i) => (
                                            <li key={i} className={`hx-tl-row tone-${e.tone}`}>
                                                <span className="hx-tl-time">{clock(e.at)}</span>
                                                <span className="hx-tl-node">{e.icon}</span>
                                                <span className="hx-tl-who">{e.who}</span>
                                                <span className="hx-tl-body"><span className="hx-tl-title">{e.title}</span>{e.sub && <span className="hx-tl-sub">{e.sub}</span>}</span>
                                                {e.act && <button className={`hd-btn hd-btn--sm${e.act === 'Join' ? '' : ' hx-btn-quiet'}`}>{e.act}</button>}
                                            </li>
                                        ))}
                                    </ol>
                                    <p className="hd-more">Counts only. Message text stays in the chat, decrypted on this device when you open it.</p>
                                </section>
                            )}
                            {!FRESH && (
                                <section className="hd-tile hd-a--orange">
                                    <Head icon={<Pin size={13} />} title="Pick back up" />
                                    <div className="hd-cards">{recents().slice(0, 6).map(r => <RecentCard key={r.key} r={r} />)}</div>
                                </section>
                            )}
                        </div>
                        <aside className="hx-c-side">
                            <section className="hd-tile hd-a--glow">
                                <Head icon={<CalendarHeart size={13} />} title="Coming up" />
                                <div className="hx-up">
                                    <div className="hx-up-row">
                                        <span className="hx-up-date"><b>14</b><span>Dec</span></span>
                                        <span className="hx-up-body"><b>Month One</b><span>Cipherline's first month. Claim your badge on Monday.</span></span>
                                    </div>
                                    {!FRESH && (
                                        <div className="hx-up-row">
                                            <span className="hx-up-date hx-up-date--today"><Cake size={16} /></span>
                                            <span className="hx-up-body"><b>You and Mira</b><span>Friends for one month today</span></span>
                                            <button className="hd-btn hd-btn--sm hx-btn-quiet">Say hi</button>
                                        </div>
                                    )}
                                </div>
                            </section>
                            {!FRESH && <Starter inCard />}
                            <section className="hd-tile hd-a--lavender">
                                <Head icon={<Compass size={13} />} title="Discover for you" action="Browse" />
                                <div className="hd-rows">
                                    {LISTINGS.slice(0, 3).map(l => (
                                        <button key={l.slug} className="hd-row">
                                            <ServerIcon serverId={l.server_id} name={l.name} attachmentId={l.icon.attachment_id} keyB64={null} nonceB64={null} token={TOKEN} className="hd-chip" />
                                            <span className="hd-body"><span className="hd-top"><span className="hd-name">{l.name}</span><span className="hd-time">{l.members_label}</span></span>
                                                <span className="hd-sub"><span>{l.tagline}</span></span></span>
                                        </button>
                                    ))}
                                </div>
                                <p className="hd-more hx-why"><ShieldCheck size={12} /> Picked on this device from the topics you chose. Nothing about you is sent to rank them.</p>
                            </section>
                        </aside>
                    </div>
                    <Floor />
                </div>
            </div>
        </div>
    );
};

// ── Mount: A carries the real Friends activity panel as pane 4 (same as Discover on claude/discover-rail-home-panel) ──
export const ConceptHome: React.FC<{ concept: string }> = ({ concept }) => {
    if (concept.startsWith('live')) return <LiveHome variant={concept as any} />;
    const main = concept === 'a' ? <ConceptA /> : concept === 'b' ? <ConceptB /> : <ConceptC />;
    const W = window.innerWidth;
    const rw = Math.max(240, Math.min(Math.max(500, Math.round(W * 0.35)), 0.2 * W));
    return (
        <>
            <div className="view-enter app-pane-solo" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, height: '100%', overflow: 'hidden' }}>{main}</div>
            {concept === 'a' && (<>
                <div className="app-div1" style={{ width: 10, flexShrink: 0 }}><div className="w-full h-full" /></div>
                <div className="app-pane4" style={{ width: rw, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <aside className="app-pane4-sheet w-full h-full bg-cl-deep flex flex-col rounded-r-2xl relative" style={{ overflowY: 'auto' }}>
                        <FriendsActivityPanel
                            token={TOKEN}
                            friends={world.friends.map(f => ({ user_id: f.user_id, username: f.display_name, avatar_url: f.avatar_url, friends_since: f.friends_since ?? null }))}
                            blockedIds={new Set()} loading={false}
                            friendStatuses={friendStatuses} presence={presence}
                            entries={FRESH ? [] : [
                                { id: 'priya:playing', userId: 'u-priya', kind: 'playing', at: ago(52), title: 'Hollow Knight: Silksong' },
                                { id: 'theo:listening', userId: 'u-theo', kind: 'listening', at: ago(2), title: 'Texas Sun', detail: 'Khruangbin' },
                                { id: 'sam:status', userId: 'u-sam', kind: 'status', at: ago(70), title: 'heads down till 5', emoji: '🎧' },
                                { id: 'ava:online', userId: 'u-ava', kind: 'online', at: ago(95) },
                                { id: 'noor:avatar', userId: 'u-noor', kind: 'avatar', at: ago(180) },
                            ]}
                            voiceParticipants={voiceParticipants} huddleCalls={huddleCalls}
                            channels={Object.values(serverChannels).flat()} servers={world.servers}
                            localCallSession={{ voiceChannelId: null, huddleCallId: null }}
                            onOpenProfile={() => {}} onJoinCall={() => {}} now={NOW}
                        />
                    </aside>
                </div>
            </>)}
        </>
    );
};
void presence;
