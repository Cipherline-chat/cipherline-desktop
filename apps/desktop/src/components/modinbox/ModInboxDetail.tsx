import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Hand, Trash2, Check, X, Undo2 } from 'lucide-react';
import { ClMenu, ClMenuItem, ClMenuSeparator, ClConfirm } from '../cl';
import { ageLabel } from '../../utils/modReports';
import { useModHistory } from '../server/moderate/useModHistory';
import { ACTION_LABEL } from '../server/moderate/moderateModel';
import { ItemAvatar } from './ModInboxParts';
import { actionsFor, automationLabel, automodStateCopy, automodStateOf, canDecideJoins, canViewAudit, type DetailAction, type InboxItem, type Names, type Viewer } from './modInboxModel';
import { trashHint } from './modInboxRows';
import type { JoinRequestRow } from '../../utils/safety';
import { AppealPane } from './AppealPane';

const JOIN_REASON: Record<string, string> = {
    approval_required: 'The server asks every new member to be approved',
    lockdown: 'The server is in lockdown',
    gate_age: 'Account is newer than the server allows',
    gate_email: 'Email address not verified',
    join_check: 'A join check held them',
};

export interface DetailProps {
    item: InboxItem;
    viewer: Viewer;
    serverId: string;
    token: string | null;
    userId: string | null;
    narrow: boolean;
    busy: boolean;
    caseTick: number;
    avatarOf: (id: string | null) => string | null;
    onAct: (a: DetailAction) => void;
    onReopen: () => void;
    onResolve: () => void;
    onJump?: () => void;
    onOpenHistory?: (memberId: string) => void;
    onDecide: (id: string, d: 'approve' | 'deny') => void;
    onDecideAll: (d: 'approve' | 'deny') => Promise<void>;
    /** Appeals: who may lift what is decided by the API; these only decide which buttons to offer. */
    myPermissions?: bigint;
    isOwner?: boolean;
    onAppealDecided?: () => void;
    /** Names for the alert body (which automation sent it), and the way to open the report that started it. */
    names?: Names;
    onOpenReport?: (reportId: string) => void;
}

function headerOf(item: InboxItem): { title: string; meta: React.ReactNode } {
    const when = ageLabel(new Date(item.at).toISOString());
    switch (item.src.kind) {
        case 'report':
            return { title: item.sub.split(' · ')[0], meta: <><strong>{item.memberName ?? 'A member'}</strong>{item.channelName ? <> in #{item.channelName}</> : null} · {when}{item.count > 1 ? ` · ${item.count} reports` : ''}</> };
        case 'automod':
            return { title: 'A server rule hid a message', meta: <>{item.channelName ? <>in #{item.channelName} · </> : null}{when}</> };
        case 'join':
            return { title: item.title, meta: <>Waiting since {ageLabel(new Date(Math.min(...item.src.requests.map(r => Date.parse(r.created_at) || item.at))).toISOString())}</> };
        case 'appeal':
            return { title: item.title, meta: <>{item.sub} · {when}</> };
        default:
            return { title: item.title, meta: <>{item.sub} · {when}</> };
    }
}

/** The member's recent moderation history (cases API, or the audit log): warnings, case links. */
const MemberCard: React.FC<{ item: InboxItem; serverId: string; token: string | null; viewer: Viewer; caseTick: number; avatarOf: (id: string | null) => string | null; onOpenHistory?: (id: string) => void }> = ({ item, serverId, token, viewer, caseTick, avatarOf, onOpenHistory }) => {
    const memberId = item.memberId as string;
    const hist = useModHistory(serverId, memberId, token, canViewAudit(viewer));
    // A case poke (`server:case`) means the list may have changed: refetch once per tick.
    const last = useRef(caseTick);
    const { retry } = hist;
    useEffect(() => { if (last.current !== caseTick) { last.current = caseTick; retry(); } }, [caseTick, retry]);
    const cases = hist.items.filter(i => i.caseNumber !== null).slice(0, 5);
    const warns = hist.items.filter(i => /warn/i.test(i.label)).length;
    return (
        <section className="mi-card" aria-label="About this member">
            <div className="mi-prof">
                <ItemAvatar item={item} token={token} avatarOf={avatarOf} large />
                <div>
                    <div className="mi-prof-name">{item.memberName ?? 'This member'}</div>
                    <div className="mi-prof-sub">
                        {hist.phase === 'loading' ? 'Loading their history…' : hist.phase === 'error' ? 'Could not load their history.' : hist.phase === 'unavailable' ? 'History is not available to you.' : hist.items.length ? `${hist.items.length} past moderation ${hist.items.length === 1 ? 'entry' : 'entries'}` : 'No moderation history here.'}
                    </div>
                </div>
            </div>
            {hist.phase === 'error' && <button type="button" className="mi-link" onClick={hist.retry}>Try again</button>}
            {hist.phase === 'ready' && hist.items.length > 0 && (
                <>
                    <div className="mi-chips">
                        {warns > 0 && <span className="mi-chip is-warn">{warns} {warns === 1 ? 'warning' : 'warnings'}</span>}
                        {cases.map(c => <span key={c.id} className="mi-chip"><span className="mi-case">Case #{c.caseNumber}</span></span>)}
                    </div>
                    <ul className="mi-hist">
                        {hist.items.slice(0, 4).map(h => <li key={h.id}><strong>{h.label}</strong><span>{h.by ?? 'A moderator'}</span></li>)}
                    </ul>
                </>
            )}
            {onOpenHistory && <button type="button" className="mi-link" onClick={() => onOpenHistory(memberId)}>Full history <ChevronRight size={13} aria-hidden="true" /></button>}
        </section>
    );
};

const JoinPane: React.FC<{ requests: JoinRequestRow[]; canDecide: boolean; busy: boolean; onDecide: DetailProps['onDecide']; onDecideAll: DetailProps['onDecideAll'] }> = ({ requests, canDecide, busy, onDecide, onDecideAll }) => {
    const [bulk, setBulk] = useState<'approve' | 'deny' | null>(null);
    const [bulkBusy, setBulkBusy] = useState(false);
    return (
        <section className="mi-card" aria-label="People waiting to join">
            <p className="mi-card-k">Waiting to join</p>
            <p className="is-muted">They are not members yet and can see nothing in the server. You see their name and how old their account is, nothing more.</p>
            {canDecide && requests.length > 1 && (
                <div className="mi-bulk">
                    <button type="button" className="mi-btn is-primary is-sm" disabled={busy} onClick={() => setBulk('approve')}><Check size={14} aria-hidden="true" /> Let all {requests.length} in</button>
                    <button type="button" className="mi-btn is-quiet is-sm" disabled={busy} onClick={() => setBulk('deny')}>Turn all down</button>
                </div>
            )}
            <ul className="mi-people">
                {requests.map(r => (
                    <li key={r.id} className="mi-person" data-testid="join-request-row">
                        <div className="mi-person-text">
                            <div className="mi-person-name">{r.username ?? 'Someone'}{r.discriminator ? <span className="mi-prof-sub"> #{String(r.discriminator).padStart(4, '0')}</span> : null}</div>
                            <div className="mi-person-why">
                                {JOIN_REASON[r.reason] ?? 'Waiting for approval'} · account made {ageLabel(r.account_created_at)}{r.email_verified ? '' : ' · email not verified'}
                            </div>
                        </div>
                        {canDecide && (
                            <div className="mi-person-actions">
                                <button type="button" className="mi-btn is-primary is-sm" disabled={busy} onClick={() => onDecide(r.id, 'approve')}><Check size={14} aria-hidden="true" /> Let in</button>
                                <button type="button" className="mi-btn is-sm" disabled={busy} onClick={() => onDecide(r.id, 'deny')}><X size={14} aria-hidden="true" /> Turn down</button>
                            </div>
                        )}
                    </li>
                ))}
            </ul>
            <ClConfirm
                open={bulk !== null}
                onClose={() => { if (!bulkBusy) setBulk(null); }}
                onConfirm={() => { if (!bulk) return; setBulkBusy(true); void onDecideAll(bulk).finally(() => { setBulkBusy(false); setBulk(null); }); }}
                danger={bulk === 'deny'}
                loading={bulkBusy}
                title={bulk === 'approve' ? `Let all ${requests.length} in?` : `Turn all ${requests.length} down?`}
                message={bulk === 'approve' ? 'Everyone in this list joins the server now.' : 'None of them will be let in. They can ask again with a new invite.'}
                confirmLabel={bulk === 'approve' ? 'Let all in' : 'Turn all down'}
            />
        </section>
    );
};

const BODY_COPY: Record<string, string> = {
    honeypot_trip: 'Someone posted in the trap channel. The automatic action you set up already ran; this is here so you can review it.',
    join_check: 'A join check held this person for review before they could join. They are waiting in Join requests.',
    raid_detected: 'Lots of accounts joined within a minute. If this looks like a raid, lock the server down from the left.',
    antinuke: 'A moderator went over one of the limits on risky actions. Protection responded as you configured it.',
    automation_alert: 'An automation asked to tell moderators about this.',
    lockdown_started: 'The server went into lockdown. Joins and chat are restricted as you set up. End it or extend it from Safety.',
    flood: 'A member sent more messages in a short time than your flood rule allows. The server counts how often, never what was written.',
    reaction_spam: 'A member reacted more often in a short time than your reaction rule allows. The server counts how often, never which reaction.',
};

const NO_NAMES: Names = { channel: () => null, member: () => null };

export const ModInboxDetail: React.FC<DetailProps> = (p) => {
    const { item, viewer } = p;
    const moreRef = useRef<HTMLSpanElement>(null);
    const [moreOpen, setMoreOpen] = useState(false);
    const { title, meta } = headerOf(item);
    const acts = actionsFor(item, viewer);
    const has = (a: DetailAction) => acts.includes(a);
    const rep = item.src.kind === 'report' ? item.src.report : null;
    const mine = !!rep && !!p.userId && rep.claimed_by === p.userId;
    const moreHasMod = has('kick') || has('ban') || has('case') || (item.kind === 'report' && !item.done);

    return (
        <div className="mi-detail" aria-label="Details">
            <header className="mi-d-head">
                <ItemAvatar item={item} token={p.token} avatarOf={p.avatarOf} large />
                <div className="mi-d-head-text">
                    <h3 className="mi-d-title">{title}</h3>
                    <p className="mi-d-meta">{meta}</p>
                </div>
                {rep && !item.done && has('claim') && (
                    mine
                        ? <button type="button" className="mi-btn is-sm" disabled={p.busy} onClick={() => p.onAct('claim')}><Undo2 size={14} aria-hidden="true" /> Release</button>
                        : <button type="button" className="mi-btn is-sm" disabled={p.busy} onClick={() => p.onAct('claim')} title="Tell other moderators you are handling this"><Hand size={14} aria-hidden="true" /> {rep.claimed_by ? 'Take over' : "I'm on it"}</button>
                )}
                {rep && item.done && <button type="button" className="mi-btn is-sm" disabled={p.busy} onClick={p.onReopen}>Reopen</button>}
            </header>

            <div className="mi-d-scroll">
                <div className="mi-d-inner">
                    {item.src.kind === 'report' && (
                        <section className="mi-card" aria-label="The report">
                            <p className="mi-card-k">What was reported</p>
                            <p>{item.sub.split(' · ')[0]}{item.count > 1 ? `, reported by ${item.count} people.` : '.'}</p>
                            {item.messageId
                                ? <p className="is-muted">You see which message and why, never who reported it. The message text is not stored on Cipherline&apos;s servers: read it in the channel.</p>
                                : <p className="is-muted">A report about this member, not one message. You see who and why, never who reported it.</p>}
                            {p.onJump && item.channelId && <button type="button" className="mi-link" onClick={p.onJump}>Open #{item.channelName ?? 'the channel'} <ChevronRight size={13} aria-hidden="true" /></button>}
                        </section>
                    )}
                    {item.src.kind === 'automod' && (
                        <section className="mi-card" aria-label="The filter alert">
                            <p className="mi-card-k">Hidden by a server rule</p>
                            <p>{item.src.alert.flags > 1 ? `${item.src.alert.flags} members' apps hid a message in this channel under one of your rules.` : "A member's app hid a message in this channel under one of your rules."}</p>
                            {automodStateOf(item.src.alert) && <p data-automod-state={automodStateOf(item.src.alert)!}>{automodStateCopy(automodStateOf(item.src.alert)!).line}</p>}
                            <p className="is-muted">Rules run on members&apos; devices, so Cipherline never sees the rule or the text. Read the message in the channel before you act.</p>
                            {p.onJump && item.channelId && <button type="button" className="mi-link" onClick={p.onJump}>Open #{item.channelName ?? 'the channel'} <ChevronRight size={13} aria-hidden="true" /></button>}
                        </section>
                    )}
                    {item.src.kind === 'safety' && (
                        <section className="mi-card" aria-label="The alert">
                            <p className="mi-card-k">Safety alert</p>
                            <p>{item.src.alert.kind === 'automation_alert'
                                ? `${automationLabel(item.src.alert, p.names ?? NO_NAMES)} asked to tell moderators about this${item.src.alert.reportId ? ', after a report was filed.' : '.'}`
                                : BODY_COPY[item.src.alert.kind] ?? 'Something needs a look.'}</p>
                            {item.src.alert.kind === 'automation_alert' && item.src.alert.reportId && p.onOpenReport && (
                                <button type="button" className="mi-link" onClick={() => p.onOpenReport?.((item.src as { alert: { reportId: string } }).alert.reportId)}>Open that report <ChevronRight size={13} aria-hidden="true" /></button>
                            )}
                            <p className="is-muted">Safety alerts are kept for 30 days, so they are still here after a restart. Mark one done when you have dealt with it.</p>
                        </section>
                    )}
                    {item.src.kind === 'appeal' && (
                        <AppealPane row={item.src.appeal} serverId={p.serverId} token={p.token} perms={p.myPermissions ?? 0n} isOwner={p.isOwner === true} onDecided={() => p.onAppealDecided?.()} />
                    )}
                    {item.src.kind === 'join' && <JoinPane requests={item.src.requests} canDecide={canDecideJoins(viewer)} busy={p.busy} onDecide={p.onDecide} onDecideAll={p.onDecideAll} />}
                    {item.memberId && <MemberCard item={item} serverId={p.serverId} token={p.token} viewer={viewer} caseTick={p.caseTick} avatarOf={p.avatarOf} onOpenHistory={p.onOpenHistory} />}
                </div>
            </div>

            {item.kind !== 'join' && !item.done && acts.length > 0 && (
                <div className="mi-bar" role="toolbar" aria-label="Actions">
                    {has('dismiss') && <button type="button" className="mi-btn is-quiet" disabled={p.busy} onClick={() => p.onAct('dismiss')} title={`Dismiss: ${trashHint(item).toLowerCase()} (E)`}>Dismiss</button>}
                    {/* The REPORTED MESSAGE, for every member, behind a confirm. Worded so it cannot be mistaken for the row's Delete (= Done). */}
                    {has('delete') && <button type="button" className="mi-btn is-danger" disabled={p.busy} onClick={() => p.onAct('delete')} title="Delete the reported message for every member (D)"><Trash2 size={14} aria-hidden="true" /> Delete message for everyone</button>}
                    <span className="mi-bar-spacer" />
                    {!p.narrow && has('warn') && <button type="button" className="mi-btn" disabled={p.busy} onClick={() => p.onAct('warn')} title="Warn (W)">Warn</button>}
                    {!p.narrow && has('timeout') && <button type="button" className="mi-btn" disabled={p.busy} onClick={() => p.onAct('timeout')} title="Time out (T)">Time out</button>}
                    {moreHasMod || (p.narrow && (has('warn') || has('timeout'))) ? (
                        <span ref={moreRef} style={{ display: 'inline-flex' }}>
                            <button type="button" className="mi-btn" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen(o => !o)}>
                                {p.narrow ? 'Moderate' : 'More'} <ChevronDown size={14} aria-hidden="true" />
                            </button>
                        </span>
                    ) : null}
                    <ClMenu open={moreOpen} onClose={() => setMoreOpen(false)} anchorRef={moreRef} align="end" label="More actions" focusFirst contentWidth={236}>
                        {p.narrow && has('warn') && <ClMenuItem trailing="W" onSelect={() => { setMoreOpen(false); p.onAct('warn'); }}>Warn…</ClMenuItem>}
                        {p.narrow && has('timeout') && <ClMenuItem trailing="T" onSelect={() => { setMoreOpen(false); p.onAct('timeout'); }}>Time out…</ClMenuItem>}
                        {has('kick') && <ClMenuItem danger onSelect={() => { setMoreOpen(false); p.onAct('kick'); }}>{ACTION_LABEL.kick} {item.memberName ?? 'member'}…</ClMenuItem>}
                        {has('ban') && <ClMenuItem danger trailing="B" onSelect={() => { setMoreOpen(false); p.onAct('ban'); }}>{ACTION_LABEL.ban} {item.memberName ?? 'member'}…</ClMenuItem>}
                        {(has('kick') || has('ban') || (p.narrow && (has('warn') || has('timeout')))) && (has('case') || (item.kind === 'report' && !item.done)) && <ClMenuSeparator />}
                        {item.kind === 'report' && !item.done && <ClMenuItem onSelect={() => { setMoreOpen(false); p.onResolve(); }}>Mark resolved</ClMenuItem>}
                        {has('case') && p.onOpenHistory && <ClMenuItem trailing="C" onSelect={() => { setMoreOpen(false); p.onAct('case'); }}>Open their history</ClMenuItem>}
                    </ClMenu>
                </div>
            )}
        </div>
    );
};
