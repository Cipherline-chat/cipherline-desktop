import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Check, Crown, Lock, MessageSquare, Mic, CalendarDays, Trophy } from 'lucide-react';
import { ClConfirm, ClSegment, ClToggle } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { EncryptedAvatar } from '../../EncryptedAvatar';
import { initials } from '../../modinbox/modInboxModel';
import { KitNote } from '../kit/ModKit';
import { Skeleton } from '../safety/parts';
import { useRolesAndChannels, type ServerRef } from './communityParts';
import {
    BOARD_NOT_COUNTED, BOARD_NOTHING_YET, BOARD_PRIVATE, BOARD_TABS, MEMBER_PRIVACY, bigNumber, boardBy, boardWithoutMe, chaseWords, mapLeaderboardError, mapPrefError,
    memberPrefBody, metricAmount, milestoneEffect, milestoneRows, nextLevelWords, normaliseLeaderboard, normaliseLevels, normaliseMe, ordinal, ownEmptyRow, progressOf, rankBoard,
    totalWords, voiceHours,
    type ActivityMe, type ActivityMetric, type BoardRow, type LeaderboardEntry, type LevelsView,
} from './activityModel';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-community.css';
import '../../../styles/mod-activity.css';
import '../../../styles/leaderboard.css';
import * as i18n from '../../../i18n';

/**
 * The member's "Leaderboard" page of the server menu (redone 2026-12-06; owner: "completely redone"). Two views behind one switch:
 *   - Leaderboard: rank by messages, voice or active days; a podium for the top three, the rest as rows with a bar against the leader,
 *     and the member's own row pinned at the foot with how far it is to the next person up.
 *   - My progress: the member's three totals, each measure's milestones as a ladder (what is reached, what is next and the role it
 *     gives), and their own "Count my activity" choice with the privacy sentence.
 * Every call here is a member route: `GET/PUT activity/me`, `GET activity/levels`, `GET leaderboard?by=` (404 = the server keeps it
 * off), `GET members` (names and avatars, read once). The page opens on the board when the server shows one, else on My progress.
 *
 * Opting out never hides the leaderboard: it shows, just without you, with one quiet line saying you are not counted. The server
 * leaves opted-out members off the board; if a server still refuses an opted-out member the board, that same quiet line stands in
 * for it instead of an error.
 */
export interface MemberActivityCardProps {
    server: ServerRef;
    token: string | null;
    userId: string | null;
}

type Phase = 'loading' | 'ready' | 'error' | 'pending';
type BoardPhase = 'idle' | 'loading' | 'ready' | 'error' | 'disabled' | 'refused_not_counted';
type View = 'board' | 'me';

interface MemberLite { user_id: string; username?: string; nickname?: string | null; avatar_url?: string | null }
interface Person { name: string; avatar: string | null }

const METRIC_ICON: Record<ActivityMetric, React.ReactNode> = {
    messages: <MessageSquare size={15} aria-hidden="true" />,
    voice_hours: <Mic size={15} aria-hidden="true" />,
    active_days: <CalendarDays size={15} aria-hidden="true" />,
};
const METRIC_TITLE: Record<ActivityMetric, string> = { get messages() { return i18n.t('Messages'); }, get voice_hours() { return i18n.t('Voice'); }, get active_days() { return i18n.t('Active days'); } };

const Avatar: React.FC<{ id: string; person: Person | undefined; token: string | null; size: number; className?: string }> = ({ id, person, token, size, className }) => (
    <span className={`lbp-av${className ? ` ${className}` : ''}`} style={{ width: size, height: size }} aria-hidden="true">
        {/* Everyone on the board is a co-member, so no friend gate (same rule as the member list). */}
        <EncryptedAvatar attachmentId={person?.avatar ?? undefined} userId={id} token={token} className="w-full h-full" fallbackSize={Math.round(size * 0.5)} fallbackText={person ? initials(person.name) : undefined} bypassFriendGate disableClickProfile />
    </span>
);

/** One board row: rank, avatar, name with a bar against the leader, and the number. */
const RowItem: React.FC<{ r: BoardRow; testId: string; person: Person | undefined; token: string | null; extra?: React.ReactNode; liRef?: React.Ref<HTMLLIElement> }> = ({ r, testId, person, token, extra, liRef }) => (
    <li ref={liRef} className={`lbp-row${r.mine ? ' is-me' : ''}`} data-testid={testId} aria-current={r.mine ? 'true' : undefined} title={r.detail}
        aria-label={(r.rank ? (r.mine ? i18n.t('{rank}, {rName} (you): {big} {unit}', { rank: ordinal(r.rank), rName: r.name, big: r.big, unit: r.unit }) : i18n.t('{rank}, {rName}: {big} {unit}', { rank: ordinal(r.rank), rName: r.name, big: r.big, unit: r.unit })) : (r.mine ? i18n.t('{rName} (you): {big} {unit}', { rName: r.name, big: r.big, unit: r.unit }) : i18n.t('{rName}: {big} {unit}', { rName: r.name, big: r.big, unit: r.unit })))}>
        <span className="lbp-rank mca-rank" aria-hidden="true">{r.rank || '-'}</span>
        <Avatar id={r.user_id} person={person} token={token} size={30} />
        <span className="lbp-who">
            <span className="lbp-name">{(r.mine ? i18n.t('{rName} (you)', { rName: r.name }) : i18n.t('{rName}', { rName: r.name }))}</span>
            {extra}
            <span className="lbp-bar" aria-hidden="true"><span style={{ width: `${r.pct}%` }} /></span>
        </span>
        <span className="lbp-num"><b>{r.big}</b> <span>{r.unit}</span></span>
    </li>
);

export const MemberActivityCard: React.FC<MemberActivityCardProps> = ({ server, token, userId }) => {
    const toast = useToast();
    const serverId = server.server_id;
    const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
    const { names } = useRolesAndChannels(serverId, token, true);

    const [phase, setPhase] = useState<Phase>('loading');
    const [me, setMe] = useState<ActivityMe | null>(null);
    const [levels, setLevels] = useState<LevelsView>({ counting: false, levels: [] });
    const [prefErr, setPrefErr] = useState<string | null>(null);
    const [prefBusy, setPrefBusy] = useState(false);
    const [confirmOff, setConfirmOff] = useState(false);
    const [view, setView] = useState<View | null>(null);
    const [metric, setMetric] = useState<ActivityMetric>('messages');
    /** Read by the leaderboard loader, which must not re-run (and refetch) every time the choice flips. */
    const optedOutRef = useRef(false);
    useEffect(() => { optedOutRef.current = !!me?.opted_out; }, [me?.opted_out]);

    const load = useCallback(async () => {
        if (!token) return;
        setPhase(p => (p === 'ready' ? p : 'loading'));
        try {
            const [a, l] = await Promise.all([
                axios.get(apiUrl`/servers/${serverId}/activity/me`, { headers }),
                axios.get(apiUrl`/servers/${serverId}/activity/levels`, { headers }).catch(() => ({ data: null })),
            ]);
            const mine = normaliseMe(a.data);
            if (mine.pending_migration) { setPhase('pending'); return; }
            optedOutRef.current = mine.opted_out;
            setMe(mine);
            setLevels(normaliseLevels(l.data));
            setPhase('ready');
        } catch { setPhase('error'); }
    }, [token, serverId, headers]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / server change
    useEffect(() => { void load(); }, [load]);

    // ── Leaderboard (only once we know counting is on; a 404 means the server keeps it off) ─────────
    /** One answer per measure for as long as the page is open: switching back is instant and costs no request (the route is throttled). */
    const [boards, setBoards] = useState<Partial<Record<ActivityMetric, LeaderboardEntry[]>>>({});
    const [boardPhase, setBoardPhase] = useState<BoardPhase>('idle');
    const [boardErr, setBoardErr] = useState<string | null>(null);
    const [people, setPeople] = useState<Map<string, Person>>(new Map());
    const membersLoaded = useRef(false);

    const loadBoard = useCallback(async (m: ActivityMetric) => {
        if (!token) return;
        setBoardPhase('loading'); setBoardErr(null);
        try {
            const r = await axios.get(apiUrl`/servers/${serverId}/leaderboard`, { headers, params: { by: boardBy(m) } });
            setBoards(b => ({ ...b, [m]: normaliseLeaderboard(r.data) }));
            setBoardPhase('ready');
            if (!membersLoaded.current) {
                membersLoaded.current = true;
                axios.get<MemberLite[]>(apiUrl`/servers/${serverId}/members`, { headers }).then(res => {
                    if (!Array.isArray(res.data)) return;
                    const map = new Map<string, Person>();
                    for (const x of res.data) {
                        const name = (x.nickname || x.username || '').trim();
                        if (name) map.set(x.user_id.toLowerCase(), { name, avatar: x.avatar_url ?? null });
                    }
                    setPeople(map);
                }).catch(() => { membersLoaded.current = false; /* names fall back to "Member"; the next board load asks again */ });
            }
        } catch (e) {
            const err = mapLeaderboardError(e);
            if (err.kind === 'disabled') setBoardPhase('disabled');
            // A server that still refuses an opted-out member the board: say they are not counted, never "did not load".
            else if (optedOutRef.current) setBoardPhase('refused_not_counted');
            else { setBoardPhase('error'); setBoardErr(err.message); }
        }
    }, [token, serverId, headers]);

    const counting = phase === 'ready' && !!me?.counting;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once counting is known to be on
    useEffect(() => { if (counting) void loadBoard('messages'); else setBoardPhase('idle'); }, [counting, loadBoard]);
    // Open on the board when the server shows one; on My progress when it keeps it private. Decided once, so a later re-read never moves you.
    useEffect(() => {
        if (view !== null || !counting) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- the first answer picks the opening view
        if (boardPhase === 'disabled') setView('me');
        else if (boardPhase === 'ready' || boardPhase === 'error' || boardPhase === 'refused_not_counted') setView('board');
    }, [view, counting, boardPhase]);

    const pickMetric = (m: ActivityMetric) => {
        setMetric(m);
        if (boards[m]) { setBoardPhase('ready'); setBoardErr(null); } else void loadBoard(m);
    };

    const setCounting = async (on: boolean) => {
        if (prefBusy || !me) return;
        const before = me;
        setPrefBusy(true); setPrefErr(null);
        optedOutRef.current = !on;
        setMe({ ...me, opted_out: !on, ...(on ? {} : { counted_messages: 0, voice_seconds: 0, active_days: 0 }) }); // optimistic; opting out deletes the totals
        try {
            await axios.put(apiUrl`/servers/${serverId}/activity/me`, memberPrefBody(on), { headers });
            toast.push({ kind: 'success', message: on ? i18n.t('Your activity counts here again, starting from zero.') : i18n.t('Your activity is no longer counted here. Your totals were deleted.') });
            // The board changed with you: off it when you stop, back on (from zero) when you start again. Every measure is stale now.
            setBoards({});
            void loadBoard(metric);
        } catch (e) {
            optedOutRef.current = before.opted_out;
            setMe(before);
            setPrefErr(mapPrefError(e).message);
        } finally { setPrefBusy(false); }
    };

    const optedOut = !!me?.opted_out;
    const entries = boards[metric] ?? [];
    const personOf = (id: string) => people.get(id.toLowerCase());
    const rows = rankBoard(boardWithoutMe(entries, userId, optedOut), metric, id => personOf(id)?.name ?? null, userId);
    const myName = personOf(userId ?? '')?.name ?? 'You';
    // A member not counted yet has no row on the server's board: show their own, with zeros (never rows for other zero members).
    const ownRow = ownEmptyRow(rows, metric, userId, myName, optedOut);
    const myRow = rows.find(r => r.mine) ?? ownRow;
    const chase = chaseWords(rows, metric);
    const podium = rows.slice(0, 3);
    const rest = rows.slice(3);
    const notCountedLine = <p className="lbp-quiet" data-testid="mca-b-optedout"><Lock size={13} aria-hidden="true" />{i18n.tDynamic(BOARD_NOT_COUNTED)}</p>;

    const progress = me && counting && !optedOut ? progressOf(me, levels.levels) : [];
    const miles = milestoneRows(levels.levels, me);

    // My pinned row shows only while my row in the board is out of view (it would just repeat it otherwise).
    const [mineInView, setMineInView] = useState(false);
    const mineObs = useRef<IntersectionObserver | null>(null);
    const trackMine = useCallback((el: HTMLLIElement | null) => {
        mineObs.current?.disconnect(); mineObs.current = null;
        if (!el || typeof IntersectionObserver === 'undefined') { setMineInView(false); return; }
        const root = el.closest('.spg-body') ?? null;
        const io = new IntersectionObserver(([e]) => setMineInView(e.isIntersecting && e.intersectionRatio > 0.6), { root, threshold: [0, 0.6, 1] });
        io.observe(el); mineObs.current = io;
    }, []);
    useEffect(() => () => mineObs.current?.disconnect(), []);

    return (
        <div className="lbp mca" data-testid="mca-member">
            {phase === 'loading' && <Skeleton rows={3} label={i18n.t('Loading the leaderboard')} />}
            {phase === 'error' && <KitNote tone="blocked" action={<button type="button" className="mk-link is-strong" onClick={() => void load()}>{i18n.t('Retry')}</button>}><span role="alert" data-testid="mca-m-error">{i18n.t('Your activity did not load.')}</span></KitNote>}
            {phase === 'pending' && <KitNote tone="info"><span data-testid="mca-m-pending">{i18n.t('Activity isn\'t switched on for this server yet.')}</span></KitNote>}

            {phase === 'ready' && me && !me.counting && (
                <div className="lbp-empty" data-testid="mca-m-off">
                    <span className="lbp-empty-ico"><Trophy size={22} aria-hidden="true" /></span>
                    <p>{i18n.t('This server does not count activity.')}</p>
                    <span>{i18n.t('If that changes, the leaderboard and your progress will be here.')}</span>
                </div>
            )}

            {phase === 'ready' && me && me.counting && (
                <>
                    <ClSegment<View>
                        className="lbp-views"
                        value={view ?? 'board'}
                        onChange={setView}
                        options={[{ value: 'board', label: i18n.t('Leaderboard') }, { value: 'me', label: i18n.t('My progress') }]}
                    />

                    {(view ?? 'board') === 'board' && (
                        <section className="lbp-board" aria-label={i18n.t('Leaderboard')} data-testid="mca-board-view">
                            {boardPhase !== 'disabled' && (
                                <div className="lbp-toolbar">
                                    <div className="lbp-metrics" role="radiogroup" aria-label={i18n.t('Rank by')}>
                                        {BOARD_TABS.map(t => (
                                            <button key={t.value} type="button" role="radio" aria-checked={metric === t.value} className={`lbp-metric${metric === t.value ? ' is-on' : ''}`}
                                                data-testid={`mca-by-${t.by}`} onClick={() => pickMetric(t.value)}>
                                                {METRIC_ICON[t.value]}<span>{t.label}</span>
                                            </button>
                                        ))}
                                    </div>
                                    <span className="lbp-cap">{i18n.t('Top 25')}</span>
                                </div>
                            )}

                            {boardPhase === 'loading' && <Skeleton rows={5} label={i18n.t('Loading the leaderboard')} />}
                            {boardPhase === 'disabled' && (
                                <div className="lbp-empty" data-testid="mca-b-disabled-wrap">
                                    <span className="lbp-empty-ico"><Lock size={20} aria-hidden="true" /></span>
                                    <p data-testid="mca-b-disabled">{i18n.tDynamic(BOARD_PRIVATE)}</p>
                                    <span>{i18n.t('You can still see your own progress.')}</span>
                                    <button type="button" className="mk-link is-strong" onClick={() => setView('me')}>{i18n.t('See my progress')}</button>
                                </div>
                            )}
                            {boardPhase === 'refused_not_counted' && notCountedLine}
                            {boardPhase === 'error' && <KitNote tone="blocked" action={<button type="button" className="mk-link is-strong" onClick={() => void loadBoard(metric)}>{i18n.t('Retry')}</button>}><span role="alert" data-testid="mca-b-error">{boardErr ?? i18n.t('The leaderboard did not load.')}</span></KitNote>}

                            {boardPhase === 'ready' && optedOut && notCountedLine}
                            {boardPhase === 'ready' && rows.length === 0 && !ownRow && (
                                <div className="lbp-empty" data-testid="mca-b-empty">
                                    <span className="lbp-empty-ico"><Trophy size={22} aria-hidden="true" /></span>
                                    <p>{i18n.t('Nobody is on the leaderboard yet.')}</p>
                                    <span>{i18n.t('It fills in as people chat and join voice.')}</span>
                                </div>
                            )}

                            {boardPhase === 'ready' && podium.length > 0 && (
                                <ol className={`lbp-podium is-${podium.length}`} aria-label={i18n.t('Top three')} data-testid="mca-podium">
                                    {podium.map((r, i) => (
                                        <li key={r.user_id} ref={r.mine ? trackMine : undefined} className={`lbp-step is-p${i + 1}${r.mine ? ' is-me' : ''}`} data-testid="mca-b-row" aria-current={r.mine ? 'true' : undefined} title={r.detail}
                                            aria-label={(r.mine ? i18n.t('{rank}, {rName} (you): {big} {unit}', { rank: ordinal(r.rank), rName: r.name, big: r.big, unit: r.unit }) : i18n.t('{rank}, {rName}: {big} {unit}', { rank: ordinal(r.rank), rName: r.name, big: r.big, unit: r.unit }))}>
                                            <span className="lbp-medal mca-rank" aria-hidden="true">{r.rank === 1 ? <Crown size={14} /> : null}{r.rank}</span>
                                            <Avatar id={r.user_id} person={personOf(r.user_id)} token={token} size={i === 0 ? 64 : 52} className="lbp-step-av" />
                                            <span className="lbp-step-name">{(r.mine ? i18n.t('{rName} (you)', { rName: r.name }) : i18n.t('{rName}', { rName: r.name }))}</span>
                                            <span className="lbp-step-num"><b>{r.big}</b> <span>{r.unit}</span></span>
                                        </li>
                                    ))}
                                </ol>
                            )}
                            {boardPhase === 'ready' && rest.length > 0 && (
                                <ol className="lbp-list" aria-label={i18n.t('Everyone else on the board')} start={4} data-testid="mca-board">
                                    {rest.map(r => <RowItem key={r.user_id} r={r} testId="mca-b-row" person={personOf(r.user_id)} token={token} liRef={r.mine ? trackMine : undefined} extra={r.mine && chase ? <span className="lbp-sub">{chase}</span> : null} />)}
                                </ol>
                            )}

                            {/* My own row, pinned at the foot while the board scrolls: where I stand and how far to the next person up. */}
                            {boardPhase === 'ready' && myRow && !(mineInView && !ownRow) && (
                                <div className="lbp-mine" data-testid={ownRow ? 'mca-b-own-empty' : 'mca-b-mine'}>
                                    <ol className="lbp-list is-pinned" aria-label={i18n.t('Your place')}>
                                        <RowItem r={myRow} testId="mca-b-mine-row" person={personOf(myRow.user_id)} token={token} extra={ownRow
                                            ? <span className="lbp-sub">{i18n.tDynamic(BOARD_NOTHING_YET)}</span>
                                            : chase ? <span className="lbp-sub" data-testid="mca-b-chase">{chase}</span> : null} />
                                    </ol>
                                </div>
                            )}
                        </section>
                    )}

                    {view === 'me' && (
                        <section className="lbp-me" aria-label={i18n.t('My progress')} data-testid="mca-m-card">
                            {optedOut ? (
                                <div className="lbp-empty" data-testid="mca-m-optedout">
                                    <span className="lbp-empty-ico"><Lock size={20} aria-hidden="true" /></span>
                                    <p>{i18n.t('You are not being counted, so there is no progress to show.')}</p>
                                    <span>{i18n.t('Turn on "Count my activity" below to start again from zero.')}</span>
                                </div>
                            ) : (
                                <ul className="lbp-stats" aria-label={i18n.t('Your totals')} data-testid="mca-m-totals">
                                    {(['messages', 'voice_hours', 'active_days'] as const).map(m => {
                                        const v = m === 'messages' ? me.counted_messages : m === 'voice_hours' ? voiceHours(me.voice_seconds) : me.active_days;
                                        const { big, unit } = bigNumber(m, v);
                                        return (
                                            <li key={m} className="lbp-stat">
                                                <span className="lbp-stat-k" aria-hidden="true">{METRIC_ICON[m]}{METRIC_TITLE[m]}</span>
                                                <span className="lbp-stat-v" aria-hidden="true"><b>{big}</b> <span>{unit}</span></span>
                                                <span className="sr-only">{totalWords(m, v)}</span>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}

                            <h3 className="lbp-h">{i18n.t('Milestones')}</h3>
                            {miles.length === 0 ? (
                                <p className="lbp-quiet" data-testid="mca-m-nolevels">{i18n.t('This server has no milestones yet.')}</p>
                            ) : (
                                <div className="lbp-ladders">
                                    {(['messages', 'voice_hours', 'active_days'] as const).filter(m => miles.some(x => x.metric === m)).map(m => {
                                        const p = progress.find(x => x.metric === m);
                                        return (
                                            <div key={m} className="lbp-ladder" data-testid="mca-m-prog">
                                                <div className="lbp-ladder-head">
                                                    <span className="lbp-ladder-k">{METRIC_ICON[m]}{METRIC_TITLE[m]}</span>
                                                    {p && <span className="lbp-ladder-next">{nextLevelWords(p, names.role)}</span>}
                                                </div>
                                                {p && (
                                                    <div className="mca-bar lbp-ladder-bar" role="progressbar" aria-label={i18n.t('Progress to the next level for {METRIC_TITLE}', { METRIC_TITLE: METRIC_TITLE[m].toLowerCase() })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.pct}>
                                                        <div className="mca-bar-fill" style={{ width: `${p.pct}%` }} />
                                                    </div>
                                                )}
                                                <ul className="lbp-miles" aria-label={i18n.t('{METRIC_TITLE} milestones', { METRIC_TITLE: METRIC_TITLE[m] })}>
                                                    {miles.filter(x => x.metric === m).map(x => (
                                                        <li key={x.key} className={`lbp-mile${x.reached ? ' is-reached' : ''}`} data-testid="mca-mile" data-reached={x.reached === null ? undefined : String(x.reached)}>
                                                            <span className="lbp-mile-ico" aria-hidden="true">{x.reached ? <Check size={13} /> : null}</span>
                                                            {i18n.tx('<span>At {metric}:</span> <span2>{milestoneEffect}</span2>', { metric: metricAmount(x.metric, x.at), milestoneEffect: milestoneEffect(names.role(x.role_id)) }, { span: (chunks) => <span className="lbp-mile-at">{chunks}</span>, span2: (chunks) => <span className="lbp-mile-what">{chunks}</span> })}
                                                            {x.reached && <>{' '}{i18n.tx('<span>Reached</span>', undefined, { span: (chunks) => <span className="mk-tag is-on">{chunks}</span> })}</>}
                                                        </li>
                                                    ))}
                                                </ul>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            <div className="lbp-privacy">
                                <div className="lbp-privacy-main">
                                    <span className="lbp-privacy-title"><Lock size={14} aria-hidden="true" />{i18n.t('Count my activity')}</span>
                                    <span className="lbp-privacy-hint">{i18n.tDynamic(MEMBER_PRIVACY)}</span>
                                </div>
                                <ClToggle checked={!optedOut} disabled={prefBusy} aria-label={i18n.t('Count my activity')} onChange={v => { if (v) void setCounting(true); else setConfirmOff(true); }} />
                            </div>
                            {prefErr && <p className="mca-err" role="alert" data-testid="mca-m-pref-error">{prefErr}</p>}
                        </section>
                    )}
                </>
            )}

            <ClConfirm
                open={confirmOff} danger loading={prefBusy} onClose={() => setConfirmOff(false)}
                onConfirm={() => { void setCounting(false).then(() => setConfirmOff(false)); }}
                title={i18n.t('Stop counting your activity here?')} confirmLabel={i18n.t('Stop counting')}
                message={i18n.t('Your totals on this server are deleted and you leave the leaderboard. If you turn it back on later, you start from zero.')}
            />
        </div>
    );
};

export default MemberActivityCard;
