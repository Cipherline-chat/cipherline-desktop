/**
 * Home -> "From your servers" (SPEC section 9.3): the durable home for every moderation notice, kept 30 days on the server so a member
 * who was offline, or who was removed and can no longer open the server, still gets the explanation. Fed by `GET /v1/me/mod-notices`
 * (MemberStateHost loads it and refreshes it after every live event).
 *
 * Renders nothing when there is nothing to say. "Got it" acknowledges (= deletes) one row on the server; "Clear all" acknowledges every
 * row. A ban or timeout row carries "Appeal…" when the server says the case is appealable: it opens the appeal sheet, which works for a
 * member who was removed too (nothing there needs the server to be visible).
 */
import { useEffect, useState } from 'react';
import { AlertCircle, Ban, Check, Clock, DoorOpen, Hourglass, LifeBuoy, ShieldAlert } from 'lucide-react';
import { useMemberState } from '../../hooks/useMemberState';
import { markNoticesSeenNow as markNoticesSeen, memberStateStore, removeNotice, setNotices } from '../../utils/modState/memberStateStore';
import { ackAllModNotices, ackModNotice } from '../../utils/modState/api';
import { formatWhen, formatDate } from '../../utils/modState/formatUntil';
import { formatDateTime } from '../../utils/a11y/timeFormat';
import * as copy from '../../utils/modState/copy';
import { noticeAppealStillApplies, type ModNotice, type NoticeKind } from '../../utils/modState/memberState';
import { AppealButton, AppealDecisionButton } from './MemberStateViews';
import { ModStateButton } from './ModState';
import { serverAbbreviation } from '../../utils/serverAbbreviation';

const KIND_ICON: Record<NoticeKind, React.ReactNode> = {
    ban: <Ban size={11} />, kick: <DoorOpen size={11} />, warn: <AlertCircle size={11} />, timeout: <Clock size={11} />,
    hold: <Hourglass size={11} />, unban: <Check size={11} />, appeal_ok: <Check size={11} />, appeal_no: <LifeBuoy size={11} />,
};
/** Wait for pauses and warnings, Info for good news, Closed for a door that shut. Never red. */
const KIND_TONE: Record<NoticeKind, 'wait' | 'info' | 'closed'> = { ban: 'closed', kick: 'closed', warn: 'wait', timeout: 'wait', hold: 'wait', unban: 'info', appeal_ok: 'info', appeal_no: 'closed' };

export function FromYourServers({ token, now: nowProp }: { token: string | null; now?: number }) {
    const { notices, seen } = useMemberState();
    const [now] = useState(() => nowProp ?? Date.now());
    useEffect(() => { if (notices.length) markNoticesSeenAfterAWhile(notices); }, [notices]);
    if (!notices.length) return null;

    const ack = async (id: string) => {
        memberStateStore.update(s => removeNotice(s, id)); // optimistic: the outcome is predictable
        if (token) await ackModNotice(token, id);
    };
    const clearAll = async () => {
        memberStateStore.update(s => setNotices(s, []));
        if (token) await ackAllModNotices(token);
    };

    return (
        <section className="ms-fys" aria-label={copy.HOME_TITLE} data-testid="from-your-servers" style={{ margin: '0 0 16px' }}>
            <div className="ms-fys__h">
                <ShieldAlert size={16} aria-hidden="true" style={{ color: 'var(--cl-muted)' }} />
                <h2>{copy.HOME_TITLE}</h2>
                <span className="ms-fys__sub">{copy.HOME_SUB}</span>
                <span style={{ flex: 1 }} />
                <ModStateButton onClick={() => void clearAll()}>{copy.NOTICE_CLEAR_ALL}</ModStateButton>
            </div>
            {notices.map(n => <NoticeRow key={n.id} n={n} all={notices} unread={!seen.includes(n.id)} now={now} onAck={() => void ack(n.id)} />)}
        </section>
    );
}

function NoticeRow({ n, all, unread, now, onAck }: { n: ModNotice; all: readonly ModNotice[]; unread: boolean; now: number; onAck: () => void }) {
    const { title, sub } = copy.noticeRow(n, now);
    const tone = KIND_TONE[n.kind];
    return (
        <div className="ms-fyi" data-unread={unread ? '' : undefined} data-testid="notice-row" data-kind={n.kind}>
            <span className="ms ms-mini" data-tone={tone === 'wait' ? '' : tone} aria-hidden="true">
                {serverAbbreviation(n.serverName)}
                <span className="ms ms-pip" data-tone={tone === 'wait' ? '' : tone}
                    style={tone === 'wait' ? undefined : { background: tone === 'info' ? 'var(--cl-lume)' : 'var(--cl-raise)', color: tone === 'info' ? 'var(--cl-on-lume)' : 'var(--cl-muted)', borderColor: 'var(--cl-deep)' }}>
                    {KIND_ICON[n.kind]}
                </span>
            </span>
            <div>
                <div className="ms-fyi__t"><b>{title}</b></div>
                <div className="ms-fyi__s">{sub}</div>
                <div className="ms-fyi__a">
                    <AppealButton appealable={noticeAppealStillApplies(n, all, now)}serverId={n.serverId} serverName={n.serverName} caseNumber={n.caseNumber} />
                    {(n.kind === 'appeal_ok' || n.kind === 'appeal_no') && <AppealDecisionButton serverId={n.serverId} serverName={n.serverName} caseNumber={n.caseNumber} />}
                    <ModStateButton onClick={onAck}>{copy.NOTICE_GOT_IT}</ModStateButton>
                </div>
            </div>
            <span className="ms-fyi__when">{whenLabel(n.createdAt, now)}</span>
        </div>
    );
}

function whenLabel(at: number, now: number): string {
    const d = now - at;
    if (d < 24 * 3_600_000 && new Date(at).toDateString() === new Date(now).toDateString()) return formatWhen(at, now);
    if (d < 7 * 86_400_000) return formatDateTime(at, undefined, { weekday: 'short' });
    return formatDate(at);
}

let seenTimer: ReturnType<typeof setTimeout> | undefined;
/** A row counts as seen once it has been on screen for a couple of seconds (so the dot clears without a click). */
function markNoticesSeenAfterAWhile(notices: readonly ModNotice[]): void {
    if (seenTimer) clearTimeout(seenTimer);
    seenTimer = setTimeout(() => markNoticesSeen(notices.map(n => n.id)), 2500);
}
