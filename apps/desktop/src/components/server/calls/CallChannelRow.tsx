/**
 * A call channel as one row of the channel list (owner 2026-12-24, design B): the same height as a text channel, with
 * everybody in the call named underneath.
 *
 *   nobody in it   a dim, plain row. Click starts a call.
 *   one call       green icon; click joins it; "+" starts another one. Its people are listed under the row.
 *   my call        outlined, with its running time. A click folds the names; it never leaves or restarts anything.
 *   several calls  one line per call under the row, each with its own name, people and Join.
 *   locked         dim with a lock; a click says why.
 *
 * Legacy voice channels (kind 'voice') are drawn by the same component: one call that is always the same room.
 * State comes from callsListContext: when somebody joins or leaves, this room is redrawn, not the list and not the other rooms.
 */
import '../../../styles/call-rows.css';
import React, { useEffect, useReducer, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown, ChevronRight, Loader2, Lock, Plus, ShieldAlert, Volume2 } from 'lucide-react';
import type { ChannelInfo, HuddleCallInfo } from '../../../hooks/useServers';
import { ChannelIconRenderer } from '../ChannelIconPicker';
import { MutedGlyph } from '../muteMenu';
import { FlatIconBtn } from '../../primitives/HoverActions';
import { CALL_DROP_PREFIX, HUDDLE_DROP_PREFIX } from '../moveDrag';
import { CALL_CARD_ENTER, CALL_CARD_EXIT } from '../../call/presenceVariants';
import { huddleCallMediaKey, voiceChannelMediaKey } from '../../../utils/callMediaPresence';
import { isHuddleAtCallLimit } from '../../../utils/huddleCallLimit';
import { predictSpawnedCallName } from '../../../utils/callNaming';
import { endsWhenNotice } from '../../../utils/endCallOnLeave';
import { START_CALLS_DENIED_MESSAGE } from '../../../utils/startCallsGate';
import { t, tDynamic } from '../../../i18n';
import { useCallsActions, useCallsCooldown, useCallsData, useCallsLive, type CallEncryption, type CallsListData, type MenuAt } from './callsListContext';
import { callsInOrder, countText, isFull, rowAction, runningTime } from './callsListModel';
import { CallPeople, MoveDropZone } from './CallPeople';

const isMenuKey = (e: React.KeyboardEvent) => e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10');
const under = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return { clientX: r.left + 24, clientY: r.bottom }; };

/**
 * Folded names, per channel or per call: key -> the calls that were running when it was folded. A NEW call opens it again
 * (you could not have meant to hide that one); people coming and going do not. Lives outside the component because the row
 * unmounts while its category is folded. Not saved: a restart shows every call open.
 */
const folds = new Map<string, string[]>();
function useFold(key: string, callIds: readonly string[]): [boolean, () => void] {
    const [, bump] = useReducer((n: number) => n + 1, 0);
    const at = folds.get(key);
    const folded = !!at && callIds.length > 0 && callIds.every(id => at.includes(id));
    return [folded, () => { if (folded) folds.delete(key); else folds.set(key, [...callIds]); bump(); }];
}

/** The running time of a call, ticking in this one element. */
const RunningTime: React.FC<{ since: string }> = ({ since }) => {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
    return <span className="cl-callrow-num" data-testid="call-running-time">{runningTime(since, now)}</span>;
};

/** Lock / spinner / warning for MY call only: this device cannot know another call's key state, so it says nothing there. */
const EncryptionMark: React.FC<{ state: CallEncryption }> = ({ state }) => {
    if (state === 'connecting') {
        return <span className="shrink-0 inline-flex" role="img" aria-label={t('Connecting…')} title={t('Connecting…')}><Loader2 size={11} className="animate-spin text-cl-faint" /></span>;
    }
    if (state === 'connected') {
        return <span className="shrink-0 inline-flex" role="img" aria-label={t('End-to-end encrypted')} title={t('End-to-end encrypted')}><Lock size={11} className="text-cl-faint" /></span>;
    }
    // Someone on a build from before call encryption: part of this call is in the clear. Never a padlock of any colour.
    if (state === 'mixed') {
        return (
            <span className="shrink-0 inline-flex" role="img" aria-label={t('Not fully encrypted — someone is on an older version')} title={t('Not fully encrypted — someone in this call is on an older version of Cipherline and their audio and video are not end-to-end encrypted.')}>
                <ShieldAlert size={11} className="text-cl-danger-text" />
            </span>
        );
    }
    return null;
};

/** "12s" where Start / Join would be, while calls are held back after a quick series of them. */
const CooldownMark: React.FC = () => {
    const secs = useCallsCooldown();
    return secs > 0 ? <span className="cl-callrow-num cl-callrow-wait" title={t('Slow down — wait {cooldownSecs}s', { cooldownSecs: secs })}>{t('{cooldownSecs}s', { cooldownSecs: secs })}</span> : null;
};

/** A call's own name, when it says more than the row already does: somebody renamed it, or a shared game took it over. */
function ownTitle(ch: ChannelInfo, call: HuddleCallInfo, title: string, starter: string | undefined): string | null {
    const name = title.trim();
    if (!name || name === ch.name.trim()) return null;
    if (title === call.name && starter && predictSpawnedCallName(ch, starter, []) === title) return null;
    // Started under an older nickname: still the automatic name.
    if (title === call.name && /['’]s Call$/.test(name)) return null;
    return name;
}

const EndsNote: React.FC<{ text: string }> = ({ text }) => (
    <div className="cl-callrow-note" title={text} data-testid="call-ends-when-note">
        <span className="w-1 h-1 rounded-full bg-cl-flash/70 shrink-0" aria-hidden="true" />
        <span className="truncate">{text}</span>
    </div>
);

const starterName = (d: CallsListData, c: HuddleCallInfo) => { const m = d.members.get(c.spawner_user_id); return m?.nickname || m?.username; };
const inCall = (n: number, limit: number | null | undefined, startedByMe: boolean) => (limit != null
    ? (startedByMe ? t('{count}/{memberLimit} in call · you started this', { count: n, memberLimit: limit }) : t('{count}/{memberLimit} in call', { count: n, memberLimit: limit }))
    : (startedByMe ? t('{count} in call · you started this', { count: n }) : t('{count} in call', { count: n })));

/** One of several calls in a room: a slim line with its name, its people under it. */
const SubCall: React.FC<{ ch: ChannelInfo; call: HuddleCallInfo; title: string; data: CallsListData }> = ({ ch, call, title, data }) => {
    const actions = useCallsActions();
    const mine = data.myCallId === call.call_id;
    const [folded, toggle] = useFold(call.call_id, [call.call_id]);
    const n = call.participants.length, full = isFull(n, ch.member_limit);
    const canJoin = !mine && !data.cooling && data.canConnect(ch.channel_id);
    const act = () => { if (mine) toggle(); else if (canJoin) actions?.join(ch, call); };
    const note = endsWhenNotice(call, ch, data.userId, starterName(data, call));
    const info = inCall(n, ch.member_limit, call.spawner_user_id === data.userId);
    return (
        <MoveDropZone id={`${CALL_DROP_PREFIX}${call.call_id}`} eligible={!!data.moving && data.moving.callId !== call.call_id} className={`cl-callrow-sub${mine ? ' is-mine' : ''}${data.landedCallId === call.call_id ? ' cl-move-landed' : ''}`}>
            <div
                role="button" tabIndex={0} data-call-id={call.call_id}
                aria-label={mine ? t('{name}, the call you are in, {info}', { name: title, info }) : canJoin ? t('Join {name}, {info}', { name: title, info }) : `${title}, ${info}`}
                aria-expanded={mine ? !folded : undefined}
                aria-disabled={!mine && !canJoin ? true : undefined}
                title={`${title} · ${info}`}
                className={`cl-callrow-subline${canJoin ? ' can-act' : ''}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => { e.stopPropagation(); act(); }}
                onContextMenu={(e) => { e.stopPropagation(); actions?.callMenu(e, ch, call); }}
                onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); }
                    else if (isMenuKey(e)) { e.preventDefault(); actions?.callMenu(under(e.currentTarget), ch, call); }
                }}
            >
                <span className="truncate flex-1">{title}</span>
                {mine ? (<><EncryptionMark state={data.encryption} /><RunningTime since={call.spawned_at} /></>) : (<>
                    <span className="cl-callrow-rest cl-callrow-num">{countText(n, ch.member_limit)}</span>
                    {canJoin && <span className="cl-callrow-hover"><span className={`cl-callrow-pill${full ? ' is-quiet' : ''}`} data-testid="call-join-hint" aria-hidden="true">{full ? t('Full') : t('Join')}</span></span>}
                </>)}
            </div>
            {!(mine && folded) && <CallPeople ids={call.participants} callId={call.call_id} roomName={call.call_id} mediaKey={huddleCallMediaKey(call.call_id)} inMyCall={mine} />}
            {note && !(mine && folded) && <EndsNote text={note} />}
        </MoveDropZone>
    );
};

export interface CallChannelRowProps {
    ch: ChannelInfo;
    /** The list's own row classes, so a call lines up with every other channel. */
    className: string;
    muted: boolean;
    /** Opens the channel's right-click menu. */
    onMenu: (at: MenuAt) => void;
    /** Drag handle of the row (the list's sortable): the line itself, never the names under it. */
    handleRef?: (el: HTMLElement | null) => void;
    handleProps?: React.HTMLAttributes<HTMLElement>;
}

const NOBODY: string[] = [];
/** Picks this channel's calls out of everybody's, so that a join elsewhere stops here. */
export const CallChannelRow: React.FC<CallChannelRowProps> = (props) => {
    const live = useCallsLive();
    const id = props.ch.channel_id, isVoice = props.ch.kind === 'voice';
    const calls = callsInOrder(isVoice ? undefined : live.calls[id]);
    return <Room {...props} calls={calls} there={isVoice ? live.voice[id] ?? NOBODY : NOBODY} titles={JSON.stringify(calls.map(c => live.titles[c.call_id] ?? c.name))} />;
};

/** `titles`: what each of `calls` is called, as JSON: one value to compare, whichever object the names came from. */
interface RoomProps extends CallChannelRowProps { calls: HuddleCallInfo[]; there: string[]; titles: string }
const Room = React.memo<RoomProps>(({ ch, className, muted, onMenu, handleRef, handleProps, calls, there, titles }) => {
    const data = useCallsData();
    const actions = useCallsActions();
    const isVoice = ch.kind === 'voice';
    const [folded, toggleFold] = useFold(ch.channel_id, isVoice ? [ch.channel_id] : calls.map(c => c.call_id));
    if (!data) return null;

    const myRoom = isVoice ? data.myVoiceChannelId === ch.channel_id : !!data.myCallId && calls.some(c => c.call_id === data.myCallId);
    const titleOf = JSON.parse(titles) as string[];
    // In a voice channel I just joined I am listed at once, before the server's own list says so.
    const voicePeople = isVoice && myRoom && data.userId && !there.includes(data.userId) ? [data.userId, ...there] : there;
    const running = isVoice ? (voicePeople.length > 0 || myRoom ? 1 : 0) : calls.length;
    const only = calls.length === 1 ? calls[0] : null;
    const several = calls.length > 1;
    const mineHere = myRoom && !several; // several calls: only MY one is outlined, not the room
    const people = isVoice ? voicePeople.length : calls.reduce((n, c) => n + c.participants.length, 0);
    const limit = several ? null : ch.member_limit;

    const canConnect = data.canConnect(ch.channel_id);
    const atLimit = !isVoice && isHuddleAtCallLimit(calls.length, ch.max_calls);
    const canStart = !isVoice && canConnect && data.canStart(ch.channel_id) && !atLimit;
    const joinOnly = !isVoice && canConnect && data.isJoinOnly(ch.channel_id);
    const action = rowAction({ calls: running, mine: myRoom, canConnect, canStart: canStart || (isVoice && canConnect), cooling: data.cooling });
    const start = () => actions?.start(ch);
    const act = () => {
        if (action === 'fold') toggleFold();
        else if (action === 'join' || (isVoice && action === 'start')) { if (isVoice) actions?.toggleVoice(ch); else if (only) actions?.join(ch, only); }
        else if (action === 'start') start();
        else if (!canConnect) actions?.explain(t('You don\'t have permission to connect'));
        else if (joinOnly) actions?.explain(tDynamic(START_CALLS_DENIED_MESSAGE));
    };

    const full = isFull(people, limit);
    const title = only ? titleOf[0] : null;
    const extra = only && title ? ownTitle(ch, only, title, starterName(data, only)) : null;
    const info = running ? (several ? t('{count, plural, one {# call} other {# calls}}, {people} in them', { count: calls.length, people }) : inCall(people, limit, !!only && only.spawner_user_id === data.userId)) : t('nobody in it');
    const hint = !canConnect ? t('You don\'t have permission to connect')
        : myRoom ? t('You are in this call')
        : action === 'join' ? (full ? t('This call is full') : t('Click to join'))
        : action === 'start' ? (isVoice ? t('Click to join') : t('Click to start a call'))
        : joinOnly && !running ? tDynamic(START_CALLS_DENIED_MESSAGE)
        : null;
    const label = [ch.name, t('call'), !canConnect ? t('locked') : null, info, hint].filter(Boolean).join(', ');
    const note = only ? endsWhenNotice(only, ch, data.userId, starterName(data, only)) : null;
    const { onKeyDown: dragKey, ...drag } = handleProps ?? {};
    const Chevron = folded ? ChevronRight : ChevronDown;

    const line = (
        <div
            ref={handleRef}
            {...drag}
            role="button"
            tabIndex={0}
            aria-label={label}
            aria-expanded={running ? !folded : undefined}
            aria-disabled={action === 'none' ? true : undefined}
            title={[ch.name, title && title !== ch.name ? title : null, running ? info : null, hint].filter(Boolean).join(' · ')}
            data-call-row={ch.channel_id}
            data-call-action={action}
            data-start-blocked={joinOnly ? 'true' : undefined}
            className={`${className} cl-callrow-line${running ? ' is-live' : ''}${mineHere ? ' is-mine' : ''}${canConnect ? '' : ' is-locked'}${action === 'none' ? '' : ' can-act'}${handleRef ? ' touch-none' : ''}`}
            onClick={act}
            onContextMenu={(e) => onMenu(e)}
            onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return; // the row's own buttons
                if (e.key === 'Enter' || (e.key === ' ' && !dragKey)) { e.preventDefault(); act(); }
                else if (running && ((e.key === 'ArrowLeft' && !folded) || (e.key === 'ArrowRight' && folded))) { e.preventDefault(); toggleFold(); }
                else if (isMenuKey(e)) { e.preventDefault(); onMenu(under(e.currentTarget)); }
                else dragKey?.(e);
            }}
        >
            <span className="cl-callrow-ico">
                {ch.icon_name ? <ChannelIconRenderer name={ch.icon_name} size={16} />
                    : ch.icon_emoji ? <span className="text-[15px] leading-none">{ch.icon_emoji}</span>
                    : <Volume2 size={16} aria-hidden="true" />}
                {running > 0 && (
                    <button type="button" tabIndex={-1} className="cl-callrow-chevron" title={folded ? t('Expand') : t('Collapse')} aria-label={folded ? t('Expand') : t('Collapse')} data-testid="call-row-fold" onClick={(e) => { e.stopPropagation(); toggleFold(); }}>
                        <Chevron size={16} aria-hidden="true" />
                    </button>
                )}
            </span>
            <span className={`truncate flex-1 ${muted ? 'opacity-50' : ''}`}>{ch.name}</span>
            {muted && <MutedGlyph size={12} />}
            {!canConnect ? (<>
                {running > 0 && <span className="cl-callrow-num">{countText(people, limit)}</span>}
                <Lock size={13} className="text-cl-faint shrink-0" aria-hidden="true" />
            </>) : mineHere ? (<>
                {limit != null && <span className="cl-callrow-num cl-callrow-wide">{countText(people, limit)}</span>}
                <EncryptionMark state={data.encryption} />
                {only && <RunningTime since={only.spawned_at} />}
            </>) : data.cooling && !myRoom ? (<>
                {running > 0 && <span className="cl-callrow-num">{countText(people, limit)}</span>}
                <CooldownMark />
            </>) : (<>
                {running > 0 && <span className="cl-callrow-rest cl-callrow-num">{several ? t('{count, plural, one {# call} other {# calls}}', { count: calls.length }) : countText(people, limit)}</span>}
                <span className="cl-callrow-hover">
                    {action === 'join' && <span className={`cl-callrow-pill${full ? ' is-quiet' : ''}`} data-testid="call-join-hint" aria-hidden="true">{full ? t('Full') : t('Join')}</span>}
                    {action === 'start' && <span className="cl-callrow-pill" data-testid="call-start-hint" aria-hidden="true">{isVoice ? t('Join') : t('Start')}</span>}
                    {running > 0 && canStart && (
                        <FlatIconBtn tabIndex={-1} title={t('Start a new call')} aria-label={t('Start a new call')} data-testid="call-start-another" onClick={(e) => { e.stopPropagation(); start(); }}><Plus /></FlatIconBtn>
                    )}
                </span>
            </>)}
        </div>
    );

    const body = folded || !running ? null : several ? (
        <div className="cl-callrow-subs">
            <AnimatePresence initial={false} mode="popLayout">
                {calls.map((c, i) => (
                    // render_key: a call this client started keeps its row when the server's own id arrives (utils/joinView.ts).
                    <motion.div key={c.render_key ?? c.call_id} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0, transition: CALL_CARD_ENTER }} exit={{ opacity: 0, y: -6, transition: CALL_CARD_EXIT }}>
                        <SubCall ch={ch} call={c} title={titleOf[i]} data={data} />
                    </motion.div>
                ))}
            </AnimatePresence>
        </div>
    ) : (
        <div className="cl-callrow-names">
            {extra && <div className="cl-callrow-title" title={extra}>{extra}</div>}
            <CallPeople
                ids={isVoice ? voicePeople : only!.participants} callId={only?.call_id ?? null}
                roomName={isVoice ? ch.active_call_session_id ?? null : only!.call_id}
                mediaKey={isVoice ? voiceChannelMediaKey(ch.channel_id) : huddleCallMediaKey(only!.call_id)} inMyCall={myRoom}
            />
            {note && <EndsNote text={note} />}
        </div>
    );

    // One call: the whole block takes a dragged person. Nobody in it: dropping starts a call there. Several: each its own.
    const dropId = only ? `${CALL_DROP_PREFIX}${only.call_id}` : `${HUDDLE_DROP_PREFIX}${ch.channel_id}`;
    const eligible = !!data.moving && !isVoice && !several && (only ? data.moving.callId !== only.call_id : canStart);
    return (
        <MoveDropZone id={dropId} eligible={eligible} className={`cl-callrow${mineHere ? ' is-mine' : ''}${only && data.landedCallId === only.call_id ? ' cl-move-landed' : ''}`}>
            {/* Target for a clicked #channel link (utils/channelRefs.revealChannelRow) and the list's own measuring. */}
            <div data-channel-id={ch.channel_id}>
                {line}
                {body}
            </div>
        </MoveDropZone>
    );
});
Room.displayName = 'CallChannelRoom';

/** Beside a folded category's name: how many calls run inside it. */
export const FoldedCallsMark: React.FC<{ live: number }> = ({ live }) => (live > 0 ? (
    <span className="cl-callrow-foldmark" role="img" aria-label={t('{count, plural, one {# call live} other {# calls live}}', { count: live })} title={t('{count, plural, one {# call live} other {# calls live}}', { count: live })} data-testid="folded-calls">
        <Volume2 size={12} aria-hidden="true" />{live}
    </span>
) : null);
