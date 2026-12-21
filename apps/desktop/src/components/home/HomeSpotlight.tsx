/**
 * The "Live Spotlight" Home (owner pick, 2026-12-12; mockups in
 * harness/home-concepts). The pieces HomePanel lays out:
 *
 *   - SpotlightCalls: the call that matters most as one card (yours, else the
 *     one with the most of your friends), the next two in "Also live", the rest
 *     behind "N more calls". With no call it says so plainly, and before the
 *     first call snapshot has arrived it claims nothing (no "quiet" that turns
 *     out to be wrong a second later).
 *   - NeedsSplit: "Named you" apart from "New messages". Counts only, never a
 *     message preview: Home is drawn from badges, not content.
 *   - HomeOnboarding: "Bring your people" while the account is new.
 *   - HomeDiscover: "New on Discover" cards, or the full directory with
 *     categories while you have no server of your own (or only the official one).
 *
 * Shared by Cipherline (Electron) and Cipherline Next: one renderer.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, AtSign, Check, Compass, Download, Link2, MessageSquare, Phone, Radio, Search, ShieldCheck, Sparkles, UserPlus, Coffee } from 'lucide-react';
import { EncryptedAvatar } from '../EncryptedAvatar';
import { ServerIcon } from '../server/ServerIcon';
import { CallMediaSummary } from '../CallMediaSummary';
import { ListingCard } from '../discover/DiscoverParts';
import { browse, getMeta, type Option, type PublicListing } from '../discover/discoveryApi';
import type { HomeCallEntry } from '../HomeCallsTile';
import { isLocalCallRow, type LocalCallSession } from '../../utils/homeActiveCalls';
import { huddleCallMediaKey, voiceChannelMediaKey } from '../../utils/callMediaPresence';
import { canJoinVoice } from '../../utils/voiceJoinGate';
import { applyCallOrder, nextCallOrder, stackParticipants, type CallOrder } from '../../utils/homeCallsList';
import { ALSO_LIVE_ROWS, minutesLive, readHomeDiscover, spotlightSplit, writeHomeDiscover, type OnboardingView } from '../../utils/homeSpotlight';
import { t } from '../../i18n';
import '../../styles/discover.css';

// ── Small parts ──────────────────────────────────────────────────────────────

export const HomeHead: React.FC<{ icon: React.ReactNode; title: string; count?: string | null; action?: { label: string; onClick: () => void } | null }> = ({ icon, title, count, action }) => (
    <div className="hd-head">
        <span className="hd-ic">{icon}</span>
        <h2>{title}</h2>
        {count && <span className="hd-count">{count}</span>}
        {action && <button type="button" className="hd-linkbtn" onClick={action.onClick}>{action.label}</button>}
    </div>
);

const Faces: React.FC<{ ids: readonly string[]; size: number; max: number; avatarOf: (uid: string) => string | null; token: string | null }> = ({ ids, size, max, avatarOf, token }) => {
    const shown = ids.slice(0, max);
    const extra = ids.length - shown.length;
    return (
        <span className="hd-faces" aria-hidden="true">
            {shown.map(uid => (
                <span key={uid} className="hd-face" style={{ width: size, height: size }}>
                    <EncryptedAvatar userId={uid} token={token} attachmentId={avatarOf(uid)} className="w-full h-full"
                        fallbackSize={Math.round(size * 0.42)} disableClickProfile bypassFriendGate />
                </span>
            ))}
            {extra > 0 && <span className="hd-face hd-face--more" style={{ width: size, height: size }}>+{extra}</span>}
        </span>
    );
};

const Wave = () => <span className="hd-wave" aria-hidden="true"><i /><i /><i /></span>;

// ── Calls ────────────────────────────────────────────────────────────────────

export interface SpotlightCallsProps {
    calls: HomeCallEntry[];
    /** The first call snapshot (GET /voice-participants) has landed. Until it
     *  has, "nobody's in a call" would be a guess, so the card says nothing. */
    callsKnown: boolean;
    localCallSession?: LocalCallSession | null;
    friendIds: ReadonlySet<string>;
    token: string | null;
    /** Picture for anyone in a call: server roster, then the seed, then friends. */
    avatarOf: (serverId: string, uid: string) => string | null;
    /** Display name of a FRIEND, or null for anyone else. */
    friendName: (uid: string) => string | null;
    voiceUserNames?: Record<string, string>;
    onSelectServer?: (serverId: string) => void;
    /** Online friends, for the quiet card's faces and line. */
    onlineFriends: ReadonlyArray<{ user_id: string; name: string; avatar_url: string | null }>;
    onOpenFriends?: () => void;
    /** What sits beside the quiet card (Jump back in). */
    quietAside: React.ReactNode;
    now: number;
}

export const SpotlightCalls: React.FC<SpotlightCallsProps> = ({
    calls, callsKnown, localCallSession, friendIds, token, avatarOf, friendName, voiceUserNames,
    onSelectServer, onlineFriends, onOpenFriends, quietAside, now,
}) => {
    // Rank only on a membership change, as the old list did (utils/homeCallsList),
    // so the big card never swaps because someone's mic blipped.
    const mineKey = calls.find(c => isLocalCallRow(c.row, localCallSession))?.key ?? null;
    const ctx = { mineKey, friendIds };
    const [kept, setKept] = useState<CallOrder>(() => nextCallOrder(null, calls, ctx));
    const order = nextCallOrder(kept, calls, ctx);
    if (order !== kept) setKept(order);
    const { hero, rest } = spotlightSplit(applyCallOrder(calls, order));
    const [showAll, setShowAll] = useState(false);

    if (!hero) {
        const on = onlineFriends;
        const line = !callsKnown
            ? (on.length ? t('{count, plural, one {# friend online} other {# friends online}}', { count: on.length }) : t('Calls in your servers show up here.'))
            : on.length === 0 ? t('Nobody’s in a call.')
            : on.length === 1 ? t('{name} is online. Nobody’s in a call.', { name: on[0].name })
            : on.length === 2 ? t('{a} and {b} are online. Nobody’s in a call.', { a: on[0].name, b: on[1].name })
            : t('{a}, {b} and {count, plural, one {# other} other {# others}} are online. Nobody’s in a call.', { a: on[0].name, b: on[1].name, count: on.length - 2 });
        return (
            <div className="hd-spot">
                <article className="hd-hero hd-hero--quiet" data-testid="home-spot-quiet" aria-busy={!callsKnown || undefined}>
                    <span className="hd-quiet-ic" aria-hidden="true"><Coffee size={17} /></span>
                    <h3 className="hd-hero-name">{callsKnown ? t('Quiet right now') : t('Live calls')}</h3>
                    <p className="hd-hero-p">{line}</p>
                    <div className="hd-hero-foot">
                        {on.length > 0
                            ? <Faces ids={on.map(f => f.user_id)} size={26} max={5} avatarOf={uid => on.find(f => f.user_id === uid)?.avatar_url ?? null} token={token} />
                            : <span />}
                        {onOpenFriends && callsKnown && (
                            <button type="button" className="hd-btn" onClick={onOpenFriends}><Phone size={13} aria-hidden="true" />{t('Call a friend')}</button>
                        )}
                    </div>
                </article>
                {quietAside}
            </div>
        );
    }

    const srv = hero.server;
    const mine = hero.key === mineKey;
    const mins = minutesLive(hero.startedAt, now);
    const friendsHere = hero.participantIds.map(friendName).filter((n): n is string => !!n);
    const others = hero.participantIds.length - friendsHere.length;
    const who = friendsHere.length === 0
        ? t('{count, plural, one {# person in the call} other {# people in the call}}', { count: hero.participantIds.length })
        : others > 0
            ? t('{names} {count, plural, one {is} other {are}} here with {others} more', { names: friendsHere.slice(0, 3).join(', '), count: friendsHere.length, others: others + Math.max(0, friendsHere.length - 3) })
            : t('{names} {count, plural, one {is} other {are}} here', { names: friendsHere.join(', '), count: friendsHere.length });
    const hasBanner = !!(srv.banner_attachment && srv.banner_key_b64 && srv.banner_nonce_b64);
    const shownRest = showAll ? rest : rest.slice(0, ALSO_LIVE_ROWS);
    const mediaKey = hero.row.kind === 'voice' ? voiceChannelMediaKey(hero.row.channelId) : huddleCallMediaKey(hero.row.callId);

    return (
        <div className="hd-spot">
            <article className="hd-hero" data-testid="home-spot-hero" data-mine={mine ? 'true' : undefined}
                style={{ ['--hd-hue' as string]: String(hueOf(srv.server_id)) }}>
                {hasBanner && (
                    <span className="hd-hero-banner" aria-hidden="true">
                        <ServerIcon serverId={srv.server_id} name={srv.name} attachmentId={srv.banner_attachment}
                            keyB64={srv.banner_key_b64} nonceB64={srv.banner_nonce_b64} token={token} banner className="w-full h-full object-cover" />
                    </span>
                )}
                <button type="button" className="hd-hero-top" onClick={() => onSelectServer?.(srv.server_id)} disabled={!onSelectServer}>
                    <ServerIcon serverId={srv.server_id} name={srv.name} attachmentId={srv.icon_attachment}
                        keyB64={srv.icon_key_b64} nonceB64={srv.icon_nonce_b64} token={token} className="hd-hero-icon" />
                    <span className="hd-hero-where">{srv.name}</span>
                    <span className="hd-live"><Wave />{mins !== null ? t('Live · {mins}m', { mins }) : t('Live')}</span>
                </button>
                <h3 className="hd-hero-name">{hero.name}</h3>
                <div className="hd-hero-who">
                    <Faces ids={stackParticipants(hero.participantIds, friendIds, 5)} size={30} max={5}
                        avatarOf={uid => avatarOf(srv.server_id, uid)} token={token} />
                    {hero.participantIds.length > 5 && <span className="hd-face-extra">+{hero.participantIds.length - 5}</span>}
                    <span className="hd-hero-whotext">{who}</span>
                </div>
                <div className="hd-hero-foot">
                    <span className="hd-hero-media"><CallMediaSummary mediaKey={mediaKey} participantIds={hero.participantIds} names={voiceUserNames} /></span>
                    {mine
                        ? <span className="hd-call-here"><i aria-hidden="true" />{t('In call')}</span>
                        : canJoinVoice(hero.channel) && (
                            <button type="button" className="hd-btn" onClick={hero.onJoin} aria-label={t('Join {callName}', { callName: hero.name })}>{t('Join call')}</button>
                        )}
                </div>
            </article>
            <section className="hd-tile hd-a--lume hd-also" data-testid="home-also-live">
                <HomeHead icon={<Radio size={13} />} title={t('Also live')} count={rest.length ? String(rest.length) : null} />
                {rest.length === 0 ? (
                    <p className="hd-empty-line">{t('No other calls right now.')}</p>
                ) : (
                    <div className="hd-rows">
                        {shownRest.map(c => {
                            const cMine = c.key === mineKey;
                            return (
                                <div key={c.key} className="hd-row hd-row--call">
                                    <button type="button" className="hd-row-open" onClick={() => onSelectServer?.(c.server.server_id)} disabled={!onSelectServer}
                                        title={`${c.name} · ${c.server.name}`}>
                                        <ServerIcon serverId={c.server.server_id} name={c.server.name} attachmentId={c.server.icon_attachment}
                                            keyB64={c.server.icon_key_b64} nonceB64={c.server.icon_nonce_b64} token={token} className="hd-chip" />
                                        <span className="hd-body">
                                            <span className="hd-top"><span className="hd-name">{c.name}</span>
                                                {minutesLive(c.startedAt, now) !== null && <span className="hd-time">{t('{mins}m', { mins: minutesLive(c.startedAt, now) })}</span>}</span>
                                            <span className="hd-sub hd-sub--quiet"><span>{t('{server} · {count} in call', { server: c.server.name, count: c.participantIds.length })}</span></span>
                                        </span>
                                        <Faces ids={stackParticipants(c.participantIds, friendIds, 3)} size={20} max={3} avatarOf={uid => avatarOf(c.server.server_id, uid)} token={token} />
                                    </button>
                                    {cMine
                                        ? <span className="hd-call-here"><i aria-hidden="true" />{t('In call')}</span>
                                        : canJoinVoice(c.channel) && <button type="button" className="hd-btn hd-btn--sm hd-btn--quiet" onClick={c.onJoin} aria-label={t('Join {callName}', { callName: c.name })}>{t('Join')}</button>}
                                </div>
                            );
                        })}
                    </div>
                )}
                {rest.length > ALSO_LIVE_ROWS && (
                    <button type="button" className="hd-more hd-more--btn" aria-expanded={showAll} onClick={() => setShowAll(v => !v)}>
                        {showAll ? t('Show less') : t('{count, plural, one {# more call} other {# more calls}}', { count: rest.length - ALSO_LIVE_ROWS })}
                    </button>
                )}
            </section>
        </div>
    );
};

function hueOf(id: string): number {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return h % 360;
}

// ── Named you / New messages ─────────────────────────────────────────────────

export interface NeedRow {
    key: string;
    name: string;
    /** Avatar or server icon. */
    visual: React.ReactNode;
    unread: number;
    named: boolean;
    time: string;
    pill: React.ReactNode;
    onOpen: () => void;
}

const NeedRowView: React.FC<{ r: NeedRow }> = ({ r }) => (
    <button type="button" className="hd-row" onClick={r.onOpen}>
        {r.visual}
        <span className="hd-body">
            <span className="hd-top">
                <span className="hd-name">{r.name}</span>
                {r.named && <span className="hd-tag">{t('named you')}</span>}
                {r.time && <span className="hd-time">{r.time}</span>}
            </span>
            <span className="hd-sub hd-sub--quiet">
                <span>{r.unread > 0 ? t('{unread, plural, one {# new message} other {# new messages}}', { unread: r.unread }) : t('You were mentioned')}</span>
            </span>
        </span>
        {r.pill}
    </button>
);

const CaughtUp: React.FC<{ sub: string }> = ({ sub }) => (
    <div className="hd-caught">
        <span className="hd-caught-ic" aria-hidden="true"><Check size={15} strokeWidth={3} /></span>
        <span className="hd-caught-txt"><b>{t('You’re all caught up')}</b><span>{sub}</span></span>
    </div>
);

const NEED_ROWS = 4;

export const NeedsSplit: React.FC<{ rows: NeedRow[]; onMarkAllRead?: () => void }> = ({ rows, onMarkAllRead }) => {
    const named = rows.filter(r => r.named);
    const plain = rows.filter(r => !r.named);
    if (rows.length === 0) {
        return (
            <section className="hd-tile hd-a--cyan hd-needs-empty" data-testid="home-needs">
                <HomeHead icon={<AtSign size={13} />} title={t('Needs you')} />
                <CaughtUp sub={t('No unread messages or mentions anywhere.')} />
            </section>
        );
    }
    const plainTotal = plain.reduce((n, r) => n + r.unread, 0);
    return (
        <div className="hd-split" data-testid="home-needs">
            <section className="hd-tile hd-a--glow">
                <HomeHead icon={<AtSign size={13} />} title={t('Named you')} count={named.length ? String(named.length) : null} />
                {named.length === 0 ? <CaughtUp sub={t('Nobody mentioned you.')} /> : (<>
                    <div className="hd-rows">{named.slice(0, NEED_ROWS).map(r => <NeedRowView key={r.key} r={r} />)}</div>
                    {named.length > NEED_ROWS && <p className="hd-more">{t('{count, plural, one {# more place} other {# more places}}', { count: named.length - NEED_ROWS })}</p>}
                </>)}
            </section>
            <section className="hd-tile hd-a--cyan">
                <HomeHead icon={<MessageSquare size={13} />} title={t('New messages')} count={plainTotal ? String(plainTotal) : null}
                    action={plain.length && onMarkAllRead ? { label: t('Mark all read'), onClick: onMarkAllRead } : null} />
                {plain.length === 0 ? <CaughtUp sub={t('Nothing else is waiting.')} /> : (<>
                    <div className="hd-rows">{plain.slice(0, NEED_ROWS).map(r => <NeedRowView key={r.key} r={r} />)}</div>
                    {plain.length > NEED_ROWS && <p className="hd-more">{t('{count, plural, one {# more place} other {# more places}}', { count: plain.length - NEED_ROWS })}</p>}
                </>)}
            </section>
        </div>
    );
};

// ── Bring your people ────────────────────────────────────────────────────────

export const HomeOnboarding: React.FC<{
    view: OnboardingView;
    onAddFriend: () => void;
    onCreateServer: () => void;
    onCopyInvite: () => Promise<boolean>;
    onHide: () => void;
}> = ({ view, onAddFriend, onCreateServer, onCopyInvite, onHide }) => {
    const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');
    const steps = [
        { id: 'friend', done: view.hasFriend, title: t('Add a friend'), sub: t('Find them by their tag, or send your link'), btn: t('Add friend'), icon: <UserPlus size={12} aria-hidden="true" />, run: onAddFriend },
        { id: 'server', done: view.hasRealServer, title: t('Join or start a server'), sub: view.hasRealServer ? t('You’re in') : t('Pick one from the directory below, or make your own'), btn: t('Create'), icon: null, run: onCreateServer },
        { id: 'discord', done: view.hasOwnServer, title: t('Bring your Discord server'), sub: t('Channels, roles and emoji come across'), btn: t('Start'), icon: <Download size={12} aria-hidden="true" />, run: onCreateServer },
        { id: 'invite', done: copied === 'ok', title: t('Invite people with your link'), sub: copied === 'fail' ? t('Couldn’t copy the link. Try again.') : t('You both get 7 days of Pro when they join'), btn: copied === 'ok' ? t('Copied') : t('Copy link'), icon: <Link2 size={12} aria-hidden="true" />, primary: true,
          run: () => { void onCopyInvite().then(ok => setCopied(ok ? 'ok' : 'fail')); } },
    ];
    const done = steps.filter(s => s.done).length;
    return (
        <section className="hd-tile hd-a--lume hd-onb" data-testid="home-onboarding">
            <HomeHead icon={<Sparkles size={13} />} title={t('Bring your people')} count={t('{done} of {total}', { done, total: steps.length })}
                action={{ label: t('Hide'), onClick: onHide }} />
            <div className="hd-progress" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
                <i style={{ width: `${Math.max(4, (done / steps.length) * 100)}%` }} />
            </div>
            <ol className="hd-steps">
                {steps.map(s => (
                    <li key={s.id} className={s.done ? 'is-done' : ''}>
                        <span className="hd-step-mark" aria-hidden="true">{s.done ? <Check size={12} strokeWidth={3} /> : null}</span>
                        <span className="hd-step-body"><b>{s.title}</b><span>{s.sub}</span></span>
                        {!s.done && <button type="button" className={`hd-btn hd-btn--sm${s.primary ? '' : ' hd-btn--quiet'}`} onClick={s.run}>{s.icon}{s.btn}</button>}
                    </li>
                ))}
            </ol>
        </section>
    );
};

// ── Discover ─────────────────────────────────────────────────────────────────

/**
 * Discover on Home. `mode="row"`: up to four "New on Discover" cards (servers
 * you're not in). `mode="directory"`: the directory with categories, for an
 * account with no server of its own yet. Painted from the last copy at once,
 * then refreshed. Renders nothing when Discover is not open to this account
 * (`visible` = useDiscoveryVisible: testers only until it goes public).
 */
export const HomeDiscover: React.FC<{
    mode: 'row' | 'directory';
    visible: boolean;
    userId: string;
    token: string | null;
    memberServerIds: ReadonlySet<string>;
    onOpenListing: (slug: string) => void;
    onOpenDiscover: () => void;
}> = ({ mode, visible, userId, token, memberServerIds, onOpenListing, onOpenDiscover }) => {
    const [items, setItems] = useState<PublicListing[] | null>(() => readHomeDiscover(userId));
    const [cats, setCats] = useState<Option[]>([]);
    const [cat, setCat] = useState<string | null>(null);
    // Keyed by category, so switching chips never shows the last category's cards.
    const [catResult, setCatResult] = useState<{ cat: string; items: PublicListing[] } | null>(null);
    const catItems = cat && catResult?.cat === cat ? catResult.items : null;

    useEffect(() => {
        if (!visible || !token) return;
        let live = true;
        browse(token, { limit: 12 }).then(r => {
            if (!live) return;
            // A malformed reply keeps the cached cards rather than throwing.
            const featured = Array.isArray(r?.featured) ? r.featured : [];
            const all = Array.isArray(r?.items) ? r.items : [];
            if (featured.length + all.length === 0 && !Array.isArray(r?.items)) return;
            const list = [...featured, ...all.filter(i => !featured.some(f => f.slug === i.slug))];
            setItems(list);
            writeHomeDiscover(userId, list);
        }, () => { /* keep the cached cards */ });
        return () => { live = false; };
    }, [visible, token, userId]);

    useEffect(() => {
        if (!visible || !token || mode !== 'directory') return;
        let live = true;
        getMeta(token).then(m => { if (live) setCats(Array.isArray(m?.categories) ? m.categories : []); }, () => {});
        return () => { live = false; };
    }, [visible, token, mode]);

    useEffect(() => {
        if (!cat || !token) return;
        let live = true;
        browse(token, { category: cat, limit: 12 }).then(
            r => { if (live) setCatResult({ cat, items: Array.isArray(r?.items) ? r.items : [] }); },
            () => { if (live) setCatResult({ cat, items: [] }); },
        );
        return () => { live = false; };
    }, [cat, token]);

    const notMine = useMemo(() => (items ?? []).filter(l => !memberServerIds.has(l.server_id)), [items, memberServerIds]);
    if (!visible) return null;

    if (mode === 'row') {
        if (notMine.length === 0) return null;
        return (
            <section className="hd-sect" data-testid="home-discover-row">
                <HomeHead icon={<Compass size={13} />} title={t('New on Discover')} action={{ label: t('Browse all'), onClick: onOpenDiscover }} />
                <ul className="dsc-grid hd-dsc-row">
                    {notMine.slice(0, 4).map(l => <ListingCard key={l.slug} listing={l} token={token} member={false} onOpen={x => onOpenListing(x.slug)} />)}
                </ul>
            </section>
        );
    }

    const shown = cat ? (catItems ?? []) : notMine;
    return (
        <section className="hd-dir" data-testid="home-directory">
            <div className="hd-dir-head">
                <div className="hd-dir-titles">
                    <h2 className="hd-h2">{t('Find your first server')}</h2>
                    <p className="hd-dir-sub"><ShieldCheck size={13} aria-hidden="true" />{t('Public servers their owners chose to list. Every one is end-to-end encrypted, and anyone can join.')}</p>
                </div>
                <button type="button" className="hd-search" onClick={onOpenDiscover}><Search size={14} aria-hidden="true" /><span>{t('Search servers')}</span></button>
            </div>
            {cats.length > 0 && (
                <div className="dsc-chips hd-dir-chips" role="group" aria-label={t('Categories')}>
                    <button type="button" className={`dsc-chip${cat === null ? ' is-on' : ''}`} aria-pressed={cat === null} onClick={() => setCat(null)}>{t('All')}</button>
                    {cats.slice(0, 8).map(c => (
                        <button type="button" key={c.id} className={`dsc-chip${cat === c.id ? ' is-on' : ''}`} aria-pressed={cat === c.id} onClick={() => setCat(c.id)}>{c.label}</button>
                    ))}
                </div>
            )}
            {shown.length === 0 ? (
                <p className="hd-empty-line">{cat && catItems === null ? t('Loading…') : t('No servers listed here yet.')}</p>
            ) : (
                <ul className="dsc-grid hd-dir-grid">
                    {shown.slice(0, 8).map(l => <ListingCard key={l.slug} listing={l} token={token} member={memberServerIds.has(l.server_id)} onOpen={x => onOpenListing(x.slug)} />)}
                </ul>
            )}
            <button type="button" className="hd-linkbtn hd-dir-more" onClick={onOpenDiscover}>{t('Open the full directory')}<ArrowRight size={13} aria-hidden="true" /></button>
        </section>
    );
};

