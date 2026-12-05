import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Check, Flag, Trophy } from 'lucide-react';
import { ClConfirm, ClToggle } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { KitNote, SettingRow } from '../kit/ModKit';
import { Skeleton } from '../safety/parts';
import { useRolesAndChannels, type ServerRef } from './communityParts';
import {
    BOARD_NOT_COUNTED, BOARD_NOTHING_YET, BOARD_PRIVATE, MEMBER_PRIVACY, boardWithoutMe, leaderRows, mapLeaderboardError, mapPrefError, memberPrefBody, milestoneEffect, milestoneRows, nextLevelWords,
    normaliseLeaderboard, normaliseLevels, normaliseMe, ownEmptyRow, progressOf, totalWords,
    type ActivityMe, type LeaderboardEntry, type LevelsView,
} from './activityModel';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-community.css';
import '../../../styles/mod-activity.css';

/**
 * What a member sees about activity on a server (counts only): their own "Count my activity" choice, how far along they are, what
 * each milestone gives, and the leaderboard when the server shows one. It is the "Leaderboard & my activity" page of the server menu
 * (UX round 2026-12-02; it used to be a lone tab inside Server settings). Every call here is a member route:
 * `GET/PUT activity/me`, `GET activity/levels`, `GET leaderboard` (404 = the server keeps it off).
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

interface MemberLite { user_id: string; username?: string; nickname?: string | null }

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
    const [board, setBoard] = useState<LeaderboardEntry[]>([]);
    const [boardPhase, setBoardPhase] = useState<BoardPhase>('idle');
    const [boardErr, setBoardErr] = useState<string | null>(null);
    const [members, setMembers] = useState<Map<string, string>>(new Map());
    const membersLoaded = useRef(false);

    const loadBoard = useCallback(async () => {
        if (!token) return;
        setBoardPhase(p => (p === 'ready' ? p : 'loading')); setBoardErr(null);
        try {
            const r = await axios.get(apiUrl`/servers/${serverId}/leaderboard`, { headers });
            setBoard(normaliseLeaderboard(r.data));
            setBoardPhase('ready');
            if (!membersLoaded.current) {
                membersLoaded.current = true;
                axios.get<MemberLite[]>(apiUrl`/servers/${serverId}/members`, { headers }).then(m => {
                    if (!Array.isArray(m.data)) return;
                    setMembers(new Map(m.data.map(x => [x.user_id.toLowerCase(), (x.nickname || x.username || '').trim()]).filter(([, n]) => n) as Array<[string, string]>));
                }).catch(() => { /* names fall back to "Member" */ });
            }
        } catch (e) {
            const m = mapLeaderboardError(e);
            if (m.kind === 'disabled') setBoardPhase('disabled');
            // A server that still refuses an opted-out member the board: say they are not counted, never "did not load".
            else if (optedOutRef.current) setBoardPhase('refused_not_counted');
            else { setBoardPhase('error'); setBoardErr(m.message); }
        }
    }, [token, serverId, headers]);

    const setCounting = async (counting: boolean) => {
        if (prefBusy || !me) return;
        const before = me;
        setPrefBusy(true); setPrefErr(null);
        optedOutRef.current = !counting;
        setMe({ ...me, opted_out: !counting, ...(counting ? {} : { counted_messages: 0, voice_seconds: 0, active_days: 0 }) }); // optimistic; opting out deletes the totals
        try {
            await axios.put(apiUrl`/servers/${serverId}/activity/me`, memberPrefBody(counting), { headers });
            toast.push({ kind: 'success', message: counting ? 'Your activity counts here again, starting from zero.' : 'Your activity is no longer counted here. Your totals were deleted.' });
            // The board changed with you: off it when you stop, back on (from zero) when you start again.
            void loadBoard();
        } catch (e) {
            optedOutRef.current = before.opted_out;
            setMe(before);
            setPrefErr(mapPrefError(e).message);
        } finally { setPrefBusy(false); }
    };

    const counting = phase === 'ready' && !!me?.counting;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once counting is known to be on
    useEffect(() => { if (counting) void loadBoard(); else setBoardPhase('idle'); }, [counting, loadBoard]);

    const optedOut = !!me?.opted_out;
    const progress = me && counting && !optedOut ? progressOf(me, levels.levels) : [];
    const miles = milestoneRows(levels.levels, me);
    const rows = leaderRows(boardWithoutMe(board, userId, optedOut), id => members.get(id.toLowerCase()) ?? null, userId);
    const myName = members.get((userId ?? '').toLowerCase()) ?? 'You';
    // A member not counted yet has no row on the server's board: show their own, with zeros (never rows for other zero members).
    const ownRow = ownEmptyRow(rows, userId, myName, optedOut);
    const notCountedLine = <p className="mca-hint" data-testid="mca-b-optedout">{BOARD_NOT_COUNTED}</p>;

    return (
        <div className="mca" data-testid="mca-member">
            {phase === 'loading' && <Skeleton rows={3} label="Loading your activity" />}
            {phase === 'error' && <KitNote tone="blocked" action={<button type="button" className="mk-link is-strong" onClick={() => void load()}>Retry</button>}><span role="alert" data-testid="mca-m-error">Your activity did not load.</span></KitNote>}
            {phase === 'pending' && <KitNote tone="info"><span data-testid="mca-m-pending">Activity isn't switched on for this server yet.</span></KitNote>}

            {phase === 'ready' && me && !me.counting && (
                <div className="mcm-state is-slim" data-testid="mca-m-off"><Trophy size={18} aria-hidden="true" /><p>This server does not count activity.</p><span>If that changes, you will find your progress here.</span></div>
            )}

            {phase === 'ready' && me && me.counting && (
                <>
                    <section className="mca-card" aria-label="My activity" data-testid="mca-m-card">
                        <h3 className="mca-card-title">Your activity here</h3>
                        <SettingRow label="Count my activity" hint="When this is off, nothing about you is counted and your totals here are deleted.">
                            <ClToggle checked={!optedOut} disabled={prefBusy} aria-label="Count my activity" onChange={v => { if (v) void setCounting(true); else setConfirmOff(true); }} />
                        </SettingRow>
                        {prefErr && <p className="mca-err" role="alert" data-testid="mca-m-pref-error">{prefErr}</p>}
                        <p className="mca-hint">{MEMBER_PRIVACY}</p>

                        {optedOut ? (
                            <p className="mca-live" data-testid="mca-m-optedout">You are not being counted, so there is no progress to show.</p>
                        ) : (
                            <>
                                <p className="mca-live" data-testid="mca-m-totals">
                                    So far: {totalWords('messages', me.counted_messages)}, {totalWords('voice_hours', me.voice_seconds / 3600)} and {totalWords('active_days', me.active_days)}.
                                </p>
                                {progress.length > 0 && (
                                    <ul className="mca-prog" aria-label="Level progress" data-testid="mca-m-progress">
                                        {progress.map(p => (
                                            <li key={p.metric} className="mca-prog-item" data-testid="mca-m-prog">
                                                <div className="mca-prog-head">
                                                    <span className="mca-prog-total">{totalWords(p.metric, p.value)}</span>
                                                    {p.reached.length > 0 && <span className="mca-reached">{p.reached.map(t => <span key={`${t.metric}-${t.at}`} className="mk-tag is-on">{names.role(t.role_id)}</span>)}</span>}
                                                </div>
                                                <div className="mca-bar" role="progressbar" aria-label={`Progress to the next level for ${p.metric.replace('_', ' ')}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.pct}>
                                                    <div className="mca-bar-fill" style={{ width: `${p.pct}%` }} />
                                                </div>
                                                <div className="mca-prog-words">{nextLevelWords(p, names.role)}</div>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </>
                        )}
                    </section>

                    {/* What each milestone gives: only what the server's member read says (a role), never a promise it cannot back. */}
                    <h4 className="mca-sub">Milestones</h4>
                    {miles.length === 0 ? (
                        <p className="mca-hint" data-testid="mca-m-nolevels">This server has no milestones yet.</p>
                    ) : (
                        <ul className="mca-miles" aria-label="Milestones" data-testid="mca-miles">
                            {miles.map(m => (
                                <li key={m.key} className={`mca-mile${m.reached ? ' is-reached' : ''}`} data-testid="mca-mile" data-reached={m.reached === null ? undefined : String(m.reached)}>
                                    <span className="mca-mile-ico" aria-hidden="true">{m.reached ? <Check size={14} /> : <Flag size={14} />}</span>
                                    <span className="mca-mile-at">At {m.amount}:</span>{' '}
                                    <span className="mca-mile-what">{milestoneEffect(names.role(m.role_id))}</span>
                                    {m.reached && <>{' '}<span className="mk-tag is-on">Reached</span></>}
                                </li>
                            ))}
                        </ul>
                    )}

                    <h4 className="mca-sub">Leaderboard</h4>
                    {boardPhase === 'loading' && <Skeleton rows={4} label="Loading the leaderboard" />}
                    {boardPhase === 'disabled' && <p className="mca-hint" data-testid="mca-b-disabled">{BOARD_PRIVATE}</p>}
                    {boardPhase === 'refused_not_counted' && notCountedLine}
                    {boardPhase === 'error' && <KitNote tone="blocked" action={<button type="button" className="mk-link is-strong" onClick={() => void loadBoard()}>Retry</button>}><span role="alert" data-testid="mca-b-error">{boardErr ?? 'The leaderboard did not load.'}</span></KitNote>}
                    {boardPhase === 'ready' && optedOut && notCountedLine}
                    {boardPhase === 'ready' && rows.length === 0 && !ownRow && <div className="mcm-state is-slim" data-testid="mca-b-empty"><Trophy size={18} aria-hidden="true" /><p>Nobody is on the leaderboard yet.</p><span>It fills in as people chat and join voice.</span></div>}
                    {boardPhase === 'ready' && (rows.length > 0 || ownRow) && (
                        <ol className="mca-board" aria-label="Leaderboard" data-testid="mca-board">
                            {rows.map(r => (
                                <li key={r.user_id} className={`mca-board-row${r.mine ? ' is-me' : ''}`} data-testid="mca-b-row" aria-current={r.mine ? 'true' : undefined}>
                                    <span className="mca-rank">{r.rank}</span>
                                    <span className="mca-who">{r.name}{r.mine ? ' (you)' : ''}</span>
                                    <span className="mca-nums"><span>{r.messages}</span><span>{r.voice}</span><span>{r.days}</span></span>
                                </li>
                            ))}
                            {ownRow && (
                                <li className="mca-board-row is-me" data-testid="mca-b-own-empty" aria-current="true">
                                    <span className="mca-rank" aria-hidden="true">-</span>
                                    <span className="mca-who">{ownRow.name} (you)<span className="mca-hint"> {BOARD_NOTHING_YET}</span></span>
                                    <span className="mca-nums"><span>{ownRow.messages}</span><span>{ownRow.voice}</span><span>{ownRow.days}</span></span>
                                </li>
                            )}
                        </ol>
                    )}
                </>
            )}

            <ClConfirm
                open={confirmOff} danger loading={prefBusy} onClose={() => setConfirmOff(false)}
                onConfirm={() => { void setCounting(false).then(() => setConfirmOff(false)); }}
                title="Stop counting your activity here?" confirmLabel="Stop counting"
                message="Your totals on this server are deleted and you leave the leaderboard. If you turn it back on later, you start from zero."
            />
        </div>
    );
};

export default MemberActivityCard;
