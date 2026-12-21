/* eslint-disable -- visual harness, not shipped: round 2 (owner picked "Live", 2026-12-12) — three Live variants, each
   in every state (?state=normal|quiet|busy|fresh|official). Onboarding replaces the deck while the account is new, and
   the server directory sits under it while you have no server, or only Cipherline Official. */
import React from 'react';
import { Radio, Phone, AtSign, Pin, Compass, Sparkles, Check, Link2, Download, UserPlus, Coffee, Search, MonitorUp, Video, ArrowRight, Users, ShieldCheck } from 'lucide-react';
import { ListingCard } from '../../src/components/discover/DiscoverParts';
import { FriendsActivityPanel } from '../../src/components/FriendsActivityPanel';
import {
    TOKEN, hue, rel, Av, Face, Faces, SIcon, Head, Pill, Wave, Greeting, callServer, activity, callOf, needs, NeedRow,
    recents, RecentCard, Floor, CallCard, BannerImg,
} from './concepts';
import { world, STATE, ONBOARDING, LISTINGS, NOW, ago, friendById, nameOf, type Call } from './world';
import { friendStatuses, presence, voiceParticipants, huddleCalls, serverChannels } from './props';
import './live.css';

type Variant = 'live' | 'live-stream' | 'live-spotlight';

const online = () => world.friends.filter(f => f.status !== 'offline');
const needTotal = () => needs().reduce((n, r) => n + r.n, 0);
const mentionTotal = () => needs().filter(r => r.named).length;
/** Calls ranked for you: friends in it first, then size. */
const rankedCalls = () => [...world.calls].sort((a, b) =>
    b.people.filter(id => friendById.has(id)).length - a.people.filter(id => friendById.has(id)).length || b.people.length - a.people.length);

const subline = () => {
    if (STATE === 'fresh') return 'Welcome to Cipherline. Let’s get your people here.';
    if (STATE === 'official') return 'You’re in. Add your people and find a server that fits.';
    const c = world.calls.length, n = needTotal(), m = mentionTotal(), o = online().length;
    if (!c && !n) return `All quiet. Nothing new since you left · ${o} ${o === 1 ? 'friend' : 'friends'} online`;
    return [c && `${c} ${c === 1 ? 'call' : 'calls'} live`, m && `named ${m} ${m === 1 ? 'time' : 'times'}`, n && `${n} new messages`, `${o} friends online`].filter(Boolean).join(' · ');
};

// ── Onboarding: checklist + (no server / only Official) the server directory ─────────
const Onboarding: React.FC = () => {
    const official = STATE === 'official';
    const steps = [
        { d: official, t: 'Back up your keys', s: official ? 'Backed up 1h ago' : 'So a new device can read your history', b: 'Back up' },
        { d: official, t: 'Add a friend', s: official ? 'Mira accepted' : 'Share your tag: Dawson#4821', b: 'Add friend', i: <UserPlus size={12} /> },
        { d: false, t: 'Join or start a server', s: official ? 'Cipherline Official is a start. Find your own below' : 'Browse the directory below, or make your own', b: 'Create' },
        { d: false, t: 'Bring your Discord server', s: 'Channels, roles and emoji come across', b: 'Start', i: <Download size={12} /> },
        { d: false, t: 'Invite people with a link', s: 'They land straight in your server', b: 'Copy link', i: <Link2 size={12} />, primary: true },
    ];
    const done = steps.filter(x => x.d).length;
    return (
        <section className="hd-tile hd-a--lume hx-starter hx-starter--wide">
            <Head icon={<Sparkles size={13} />} title="Bring your people" count={`${done} of ${steps.length}`} />
            <div className="hx-progress"><i style={{ width: `${Math.max(4, (done / steps.length) * 100)}%` }} /></div>
            <ol className="hx-steps">
                {steps.map(x => (
                    <li key={x.t} className={x.d ? 'is-done' : ''}>
                        <span className="hx-step-mark">{x.d ? <Check size={12} strokeWidth={3} /> : null}</span>
                        <span className="hx-step-body"><b>{x.t}</b><span>{x.s}</span></span>
                        {!x.d && <button className={`hd-btn hd-btn--sm${x.primary ? '' : ' hx-btn-quiet'}`}>{x.i}{x.b}</button>}
                    </li>
                ))}
            </ol>
        </section>
    );
};
const CATS = ['All', 'Gaming', 'Technology', 'Music', 'Art', 'Study', 'Sports', 'Film & TV'];
const Directory: React.FC = () => (
    <section className="hx-dir">
        <div className="hx-dir-head">
            <div>
                <h2 className="hx-h2">Find your first server</h2>
                <p className="hx-dir-sub"><ShieldCheck size={13} /> Public servers their owners chose to list. Every one is end-to-end encrypted, and anyone can join.</p>
            </div>
            <label className="hx-search hx-search--sm"><Search size={14} /><span>Search servers</span></label>
        </div>
        <div className="dsc-chips hx-dir-chips">{CATS.map((c, i) => <button key={c} className={`dsc-chip${i === 0 ? ' is-on' : ''}`}>{c}</button>)}</div>
        <ul className="dsc-grid hx-dir-grid">{LISTINGS.map(l => <ListingCard key={l.slug} listing={l as any} token={TOKEN} member={false} onOpen={() => {}} />)}</ul>
        <button className="hx-link hx-dir-more">Open the full directory <ArrowRight size={13} /></button>
    </section>
);

// ── Pieces for the states ────────────────────────────────────────────────
const QuietCalls: React.FC<{ tall?: boolean }> = ({ tall }) => {
    const on = online();
    return (
        <div className={`hx-quiet${tall ? ' hx-quiet--tall' : ''}`}>
            <span className="hx-quiet-ic"><Coffee size={18} /></span>
            <span className="hx-quiet-body"><b>Nobody’s in a call</b><span>{on.length ? `${on.map(f => f.display_name).join(' and ')} ${on.length === 1 ? 'is' : 'are'} around. Start one and they’ll see it here.` : 'Start one and your friends will see it here.'}</span></span>
            {on.length > 0 && <Faces ids={on.map(f => f.user_id)} size={26} />}
            <button className="hd-btn hd-btn--sm"><Phone size={12} />Start a call</button>
        </div>
    );
};
const AllCaught: React.FC = () => (
    <div className="hx-caught">
        <span className="hx-caught-ic"><Check size={16} strokeWidth={3} /></span>
        <span><b>You’re all caught up</b><span>No unread messages or mentions anywhere.</span></span>
    </div>
);
const NeedsTile: React.FC<{ max?: number; className?: string }> = ({ max = 5, className = '' }) => {
    const rows = needs(); const total = needTotal();
    return (
        <section className={`hd-tile hd-a--cyan ${className}`}>
            <Head icon={<AtSign size={13} />} title="Needs you" count={total ? `${total} new` : undefined} action={total ? 'Mark all read' : undefined} />
            {rows.length === 0 ? <AllCaught /> : (<>
                <div className="hd-rows">{rows.slice(0, max).map(r => <NeedRow key={r.key} r={r} />)}</div>
                {rows.length > max && <p className="hd-more">{rows.length - max} more places with new messages</p>}
            </>)}
        </section>
    );
};
const JumpTile: React.FC<{ max?: number; className?: string; two?: boolean }> = ({ max = 8, className = '', two }) => (
    <section className={`hd-tile hd-a--orange ${className}`}>
        <Head icon={<Pin size={13} />} title="Jump back in" />
        <div className={`hd-cards${two ? ' hx-cards-2' : ''}`}>{recents().slice(0, max).map(r => <RecentCard key={r.key} r={r} />)}</div>
    </section>
);
const DiscoverRow: React.FC = () => (
    <section className="hx-sect">
        <Head icon={<Compass size={13} />} title="New on Discover" action="Browse all" />
        <ul className="dsc-grid hx-dsc-row hx-dsc-fit">{LISTINGS.slice(0, 4).map(l => <ListingCard key={l.slug} listing={l as any} token={TOKEN} member={false} onOpen={() => {}} />)}</ul>
    </section>
);
const MoreCalls: React.FC<{ n: number }> = ({ n }) => (
    <article className="hx-call hx-call--more"><b>+{n} more live</b><span>in your servers</span><button className="hx-link" style={{ marginLeft: 0 }}>Show all <ArrowRight size={13} /></button></article>
);

// ── Variant 1: Live · Deck (round-1 A, with states) ───────────────────────────
/** How many 250px call cards fit across the Home pane (with the Friends pane beside it). */
const callCols = (pane: boolean) => {
    const W = window.innerWidth; const rw = Math.max(240, Math.min(Math.max(500, Math.round(W * 0.35)), 0.2 * W));
    const main = W - 72 - (pane ? rw + 10 : 0) - (W >= 1600 ? 112 : W >= 1300 ? 80 : 52) - 12;
    return Math.max(2, Math.floor((main + 12) / 262));
};
const Deck: React.FC = () => {
    const calls = rankedCalls();
    const fit = callCols(true);
    const shown = calls.length > fit ? calls.slice(0, fit - 1) : calls;
    return (<>
        <section className="hx-sect">
            <Head icon={<Radio size={13} />} title="Happening now" count={calls.length ? `${calls.length} live` : undefined} />
            {calls.length === 0 ? <QuietCalls /> : (
                <div className="hx-calls">
                    {shown.map(c => <CallCard key={c.id} c={c} />)}
                    {calls.length > shown.length ? <MoreCalls n={calls.length - shown.length} /> : calls.length < 3 && (
                        <article className="hx-call hx-call--ghost"><Phone size={18} /><span>Start a call</span><span className="hx-ghost-sub">with a friend or in one of your servers</span></article>
                    )}
                </div>
            )}
        </section>
        <div className="hx-a-split">
            <NeedsTile />
            <JumpTile two />
        </div>
        <DiscoverRow />
    </>);
};

// ── Variant 2: Live · Stream (no side pane: a live band, then needs + friends inside Home) ──
const BandCall: React.FC<{ c: Call }> = ({ c }) => {
    const s = callServer(c); const fr = c.people.filter(id => friendById.has(id));
    return (
        <article className="hx-band-call" style={{ ['--hd-hue' as string]: String(hue(s.server_id)) }}>
            <div className="hx-band-top"><SIcon s={s} className="hx-call-icon" /><span className="hx-call-where">{s.name}</span><span className="hx-live"><Wave />{c.startedMin}m</span></div>
            <b className="hx-band-name">{c.name}{c.sharing && <MonitorUp size={13} />}{c.camera && <Video size={13} />}</b>
            <div className="hx-band-foot"><Faces ids={c.people} size={24} max={4} /><span className="hx-band-who">{fr.length ? fr.map(nameOf).join(', ') : `${c.people.length} people`}</span><button className="hd-btn hd-btn--sm">Join</button></div>
        </article>
    );
};
const FriendsTile: React.FC<{ className?: string }> = ({ className = '' }) => {
    const on = online().sort((a, b) => Number(!!callOf(b.user_id) || !!b.game || !!b.listening) - Number(!!callOf(a.user_id) || !!a.game || !!a.listening));
    return (
        <section className={`hd-tile hd-a--ok ${className}`}>
            <Head icon={<Users size={13} />} title="Friends" count={`${on.length} of ${world.friends.length} on`} />
            {on.length === 0 ? <p className="hx-empty-line">Nobody’s around right now.</p> : (
                <div className="hd-rows">
                    {on.slice(0, 7).map(f => {
                        const call = callOf(f.user_id); const act = activity(f);
                        return (
                            <button key={f.user_id} className="hd-row">
                                <Av id={f.user_id} img={f.avatar_url} />
                                <span className="hd-body"><span className="hd-top"><span className="hd-name">{f.display_name}</span></span>
                                    {call ? <span className="hd-sub hd-sub--game"><Radio size={11} /><span>{call.name} · {callServer(call).name}</span></span>
                                        : act ? <span className={`hd-sub${act.accent ? ' hd-sub--game' : ''}`}>{act.icon}<span>{act.text}</span></span>
                                            : <span className="hd-sub hd-sub--quiet"><span>{f.status === 'away' ? 'Idle' : f.on_mobile ? 'On mobile' : 'Online'}</span></span>}
                                </span>
                                {call && <span className="hd-btn hd-btn--sm hx-btn-quiet">Join</span>}
                            </button>
                        );
                    })}
                </div>
            )}
            {on.length > 7 && <p className="hd-more">{on.length - 7} more online</p>}
        </section>
    );
};
const Stream: React.FC = () => {
    const calls = rankedCalls();
    return (<>
        <section className="hx-sect">
            <Head icon={<Radio size={13} />} title="Live now" count={calls.length ? `${calls.length} calls · ${calls.reduce((n, c) => n + c.people.length, 0)} people` : undefined} action={calls.length > 4 ? 'See all' : undefined} />
            {calls.length === 0 ? <QuietCalls /> : (() => {
                const fit = window.innerWidth < 1200 ? 3 : window.innerWidth < 1700 ? 4 : 5;
                const shown = calls.length > fit ? calls.slice(0, fit - 1) : calls;
                return <div className="hx-band" style={{ gridTemplateColumns: `repeat(${fit}, minmax(0, 1fr))` }}>{shown.map(c => <BandCall key={c.id} c={c} />)}{calls.length > shown.length && <MoreCalls n={calls.length - shown.length} />}</div>;
            })()}
        </section>
        <div className="hx-stream-grid">
            <NeedsTile max={6} className="hx-span-2" />
            <FriendsTile />
        </div>
        <JumpTile max={8} className="hx-mt" />
        <DiscoverRow />
    </>);
};

// ── Variant 3: Live · Spotlight (the one call that matters most, then mentions apart from the rest) ──
const Spotlight: React.FC = () => {
    const calls = rankedCalls();
    const top = calls[0]; const rest = calls.slice(1);
    const rows = needs(); const named = rows.filter(r => r.named); const plain = rows.filter(r => !r.named);
    const on = online();
    return (<>
        {top ? (
            <div className="hx-spot">
                <article className="hx-hero" style={{ ['--hd-hue' as string]: String(hue(top.server_id)) }}>
                    <span className="hx-hero-banner"><BannerImg id={callServer(top).banner} /></span>
                    <div className="hx-hero-top"><SIcon s={callServer(top)} className="hx-call-icon" /><span className="hx-call-where">{callServer(top).name}</span><span className="hx-live"><Wave />Live · {top.startedMin}m</span></div>
                    <h3 className="hx-hero-name">{top.name}</h3>
                    <div className="hx-hero-who"><Faces ids={top.people} size={30} max={5} />
                        <span>{(() => { const fr = top.people.filter(id => friendById.has(id)).map(nameOf); return fr.length ? `${fr.join(', ')} ${fr.length === 1 ? 'is' : 'are'} here${top.people.length > fr.length ? ` with ${top.people.length - fr.length} more` : ''}` : `${top.people.length} people`; })()}</span></div>
                    <div className="hx-hero-foot"><span className="hx-call-meta">{top.sharing ? <><MonitorUp size={13} /> Sharing a screen</> : top.camera ? <><Video size={13} /> Cameras on</> : `${top.people.length} in call`}</span><button className="hd-btn">Join call</button></div>
                </article>
                <section className="hd-tile hd-a--lume hx-also">
                    <Head icon={<Radio size={13} />} title="Also live" count={rest.length ? `${rest.length}` : undefined} />
                    {rest.length === 0 ? <p className="hx-empty-line">No other calls right now.</p> : (
                        <div className="hd-rows">{rest.slice(0, 2).map(c => (
                            <button key={c.id} className="hd-row">
                                <SIcon s={callServer(c)} />
                                <span className="hd-body"><span className="hd-top"><span className="hd-name">{c.name}</span><span className="hd-time">{c.startedMin}m</span></span>
                                    <span className="hd-sub hd-sub--quiet"><span>{callServer(c).name} · {c.people.length} in call</span></span></span>
                                <Faces ids={c.people} size={20} max={3} />
                            </button>
                        ))}</div>
                    )}
                    {rest.length > 2 && <p className="hd-more">{rest.length - 2} more calls</p>}
                </section>
            </div>
        ) : (
            <div className="hx-spot hx-spot--quiet">
                <article className="hx-hero hx-hero--quiet">
                    <span className="hx-quiet-ic"><Coffee size={20} /></span>
                    <h3 className="hx-hero-name">Quiet right now</h3>
                    <p className="hx-hero-p">{on.length ? `${on.map(f => f.display_name).join(' and ')} ${on.length === 1 ? 'is' : 'are'} online. Nobody’s in a call.` : 'Nobody’s in a call.'}</p>
                    <div className="hx-hero-foot">{on.length > 0 && <Faces ids={on.map(f => f.user_id)} size={26} />}<button className="hd-btn"><Phone size={13} />Start a call</button></div>
                </article>
                <JumpTile max={4} two className="hx-also" />
            </div>
        )}
        {rows.length === 0 ? <div className="hx-mt"><NeedsTile /></div> : <div className="hx-a-split">
            <section className="hd-tile hd-a--glow">
                <Head icon={<AtSign size={13} />} title="Named you" count={named.length ? `${named.length}` : undefined} />
                {named.length === 0 ? <AllCaught /> : <div className="hd-rows">{named.slice(0, 4).map(r => <NeedRow key={r.key} r={r} />)}</div>}
            </section>
            <section className="hd-tile hd-a--cyan">
                <Head icon={<Radio size={13} />} title="New messages" count={plain.length ? `${plain.reduce((n, r) => n + r.n, 0)}` : undefined} action={plain.length ? 'Mark all read' : undefined} />
                {plain.length === 0 ? <AllCaught /> : (<>
                    <div className="hd-rows">{plain.slice(0, 4).map(r => <NeedRow key={r.key} r={r} />)}</div>
                    {plain.length > 4 && <p className="hd-more">{plain.length - 4} more places</p>}
                </>)}
            </section>
        </div>}
        {top && <JumpTile max={8} className="hx-mt" />}
        <DiscoverRow />
    </>);
};

const feed = () => {
    const out: any[] = [];
    world.friends.forEach((f, i) => {
        if (f.status === 'offline') return;
        if (f.game) out.push({ id: `${f.user_id}:playing`, userId: f.user_id, kind: 'playing', at: ago(8 + i * 9), title: f.game });
        else if (f.listening) out.push({ id: `${f.user_id}:listening`, userId: f.user_id, kind: 'listening', at: ago(2 + i), title: f.listening.track, detail: f.listening.artist });
        else if (f.say) out.push({ id: `${f.user_id}:status`, userId: f.user_id, kind: 'status', at: ago(30 + i * 5), title: f.say.text, emoji: f.say.emoji });
        else if (STATE !== 'quiet') out.push({ id: `${f.user_id}:online`, userId: f.user_id, kind: 'online', at: ago(60 + i * 7) });
    });
    return out;
};

export const LiveHome: React.FC<{ variant: Variant }> = ({ variant }) => {
    const pane = variant !== 'live-stream';
    const W = window.innerWidth;
    const rw = Math.max(240, Math.min(Math.max(500, Math.round(W * 0.35)), 0.2 * W));
    const body = ONBOARDING ? (<><Onboarding />{world.servers.filter(s => s.server_id !== 'S-official').length === 0 && <Directory />}</>)
        : variant === 'live' ? <Deck /> : variant === 'live-stream' ? <Stream /> : <Spotlight />;
    return (<>
        <div className="view-enter app-pane-solo" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, height: '100%', overflow: 'hidden' }}>
            <div className="hd-frame">
                <div className="hd-host custom-scrollbar">
                    <div className={`hd-inner hx-a hx-v-${variant}`}>
                        <Greeting compact sub={subline()} />
                        {body}
                        <Floor />
                    </div>
                </div>
            </div>
        </div>
        {pane && (<>
            <div className="app-div1" style={{ width: 10, flexShrink: 0 }}><div className="w-full h-full" /></div>
            <div className="app-pane4" style={{ width: rw, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                <aside className="app-pane4-sheet w-full h-full bg-cl-deep flex flex-col rounded-r-2xl relative" style={{ overflowY: 'auto' }}>
                    <FriendsActivityPanel
                        token={TOKEN}
                        friends={world.friends.map(f => ({ user_id: f.user_id, username: f.display_name, avatar_url: f.avatar_url, friends_since: f.friends_since ?? null }))}
                        blockedIds={new Set()} loading={false}
                        friendStatuses={friendStatuses} presence={presence} entries={feed()}
                        voiceParticipants={voiceParticipants} huddleCalls={huddleCalls}
                        channels={Object.values(serverChannels).flat()} servers={world.servers}
                        localCallSession={{ voiceChannelId: null, huddleCallId: null }}
                        onOpenProfile={() => {}} onJoinCall={() => {}} now={NOW}
                    />
                </aside>
            </div>
        </>)}
    </>);
};
