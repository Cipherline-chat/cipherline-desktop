/**
 * ServerHappeningNow — "Happening now" at the top of a server's channel list.
 *
 * Owner 2026-12-13: it shows ONLY what is live in the server you have open
 * (a call in another server never shows here), and it reads as part of the
 * channel list: a category-style heading and one channel-height row per live
 * call (speaker, the call's name, up to three faces, the count, and a small
 * Join / Return / Full pill). No card, no big button. Hidden when nothing is
 * live in this server.
 *
 * Rows: utils/happeningNow (pure, tested). Order: utils/homeCallsList, ranked
 * only when the SET of calls changes, so people joining and leaving update a
 * count without moving rows (the Home tile's rule).
 */
import React, { useMemo, useState } from 'react';
import { Volume2 } from 'lucide-react';
import type { ChannelInfo, HuddleCallInfo, ServerInfo } from '../../hooks/useServers';
import type { LocalCallSession } from '../../utils/homeActiveCalls';
import { buildHappeningNow, type HappeningNowCall } from '../../utils/happeningNow';
import type { CallTitleOf } from '../../utils/callNaming';
import { applyCallOrder, nextCallOrder, stackParticipants, type CallOrder } from '../../utils/homeCallsList';
import { EncryptedAvatar } from '../EncryptedAvatar';
import { CATEGORY_LABEL_CLASS, CATEGORY_LABEL_STYLE } from './categoryHeadingStyle';
import { t } from '../../i18n';

interface Props {
    /** The open server: only its calls are listed. */
    serverId: string;
    voiceParticipants: Record<string, string[]>;
    huddleCalls: Record<string, HuddleCallInfo[]>;
    callTitle?: CallTitleOf;
    /** Every server channel the client knows (filtered to `serverId` here). */
    channels: readonly ChannelInfo[];
    servers: readonly ServerInfo[];
    localCallSession: LocalCallSession | null;
    friendIds: ReadonlySet<string>;
    token: string | null;
    serverMemberAvatarMaps?: Record<string, Record<string, string | null>>;
    voiceUserAvatarIds?: Record<string, string>;
    onJoinVoice: (channel: ChannelInfo) => void;
    onJoinHuddleCall: (callId: string, name: string) => void;
    /** Row click and Return: show the call's row in the Calls block / right panel. Never joins. */
    onOpenCall: (serverId: string, channelId: string) => void;
}

/** The small pill on the right of a row: one height, three looks. */
const PILL = 'shrink-0 h-[22px] px-2 rounded-md text-[11px] font-semibold leading-none transition-colors outline-none focus-visible:ring-1 focus-visible:ring-cl-lume/60';
const JOIN_STYLE: React.CSSProperties = { color: 'var(--cl-ok)', background: 'rgb(var(--cl-ok-rgb) / 0.14)' };

export const ServerHappeningNow: React.FC<Props> = ({
    serverId, voiceParticipants, huddleCalls, channels, servers, localCallSession, friendIds, token,
    serverMemberAvatarMaps, voiceUserAvatarIds, onJoinVoice, onJoinHuddleCall, onOpenCall, callTitle,
}) => {
    const calls = useMemo(
        () => buildHappeningNow({ voiceParticipants, huddleCalls, channels, servers, session: localCallSession, serverId, callTitle }),
        [voiceParticipants, huddleCalls, channels, servers, localCallSession, serverId, callTitle],
    );
    const mineKey = calls.find(c => c.action === 'return')?.key ?? null;
    const ctx = { mineKey, friendIds };
    // "Store information from previous renders" (as HomeCallsTile does).
    const [kept, setKept] = useState<CallOrder>(() => nextCallOrder(null, calls, ctx));
    const order = nextCallOrder(kept, calls, ctx);
    if (order !== kept) setKept(order);
    const ordered = applyCallOrder(calls, order);

    if (ordered.length === 0) return null;

    const join = (c: HappeningNowCall) => {
        if (c.row.kind === 'voice') onJoinVoice(c.channel);
        else onJoinHuddleCall(c.row.callId, c.storedName);
    };

    return (
        <section className="pt-3 pb-2 mb-1 border-b border-cl-border/40" aria-label={t('Happening now')} data-testid="happening-now">
            {/* Same line as a category heading: a live dot where the chevron sits. */}
            <div className="flex items-center gap-1 px-1 mb-1 min-h-[18px]">
                <span aria-hidden="true" className="shrink-0 w-4 h-4 flex items-center justify-center">
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--cl-ok)' }} />
                </span>
                <h3 className={CATEGORY_LABEL_CLASS} style={CATEGORY_LABEL_STYLE}>{t('Happening now')}</h3>
            </div>
            <ul className="space-y-0.5" aria-label={t('Live calls')}>
                {ordered.map(c => {
                    const n = c.participantIds.length;
                    const faces = stackParticipants(c.participantIds, friendIds, 3);
                    const count = t('{n} in call', { n });
                    const mine = c.action === 'return';
                    return (
                        <li
                            key={c.key}
                            className={`cl-hn-row group flex items-center gap-1.5 pl-2 pr-1 min-h-[32px] rounded-[9px] transition-colors ${
                                mine ? 'bg-cl-lume/10' : 'hover:bg-cl-lume/[0.06]'
                            }`}
                            data-testid="happening-now-row"
                            data-mine={mine ? 'true' : undefined}
                        >
                            <button
                                type="button"
                                className="flex-1 min-w-0 self-stretch flex items-center gap-2 text-left outline-none rounded-md focus-visible:ring-1 focus-visible:ring-cl-lume/60"
                                onClick={() => onOpenCall(c.serverId, c.channel.channel_id)}
                                title={`${c.name} · ${count}`}
                                aria-label={`${c.name}, ${count}`}
                            >
                                <Volume2 size={16} aria-hidden="true" className="shrink-0" style={{ color: 'var(--cl-ok)' }} />
                                <span className={`flex-1 min-w-0 truncate text-sm ${mine ? 'text-cl-lume-text font-semibold' : 'text-cl-text font-medium'}`}>{c.name}</span>
                                {/* Faces give way first in a narrow list (index.css .cl-hn-faces); the count stays. */}
                                <span aria-hidden="true" className="cl-hn-faces flex shrink-0 -space-x-1">
                                    {faces.map(uid => (
                                        <span key={uid} className="w-4 h-4 rounded-full overflow-hidden ring-[1.5px] ring-[color:var(--cl-deep)]">
                                            <EncryptedAvatar
                                                userId={uid}
                                                token={token}
                                                attachmentId={serverMemberAvatarMaps?.[c.serverId]?.[uid] ?? voiceUserAvatarIds?.[uid] ?? null}
                                                className="w-full h-full"
                                                fallbackSize={8}
                                                disableClickProfile
                                                bypassFriendGate
                                            />
                                        </span>
                                    ))}
                                </span>
                                <span aria-hidden="true" className="shrink-0 text-[11px] tabular-nums text-cl-faint">{n}</span>
                            </button>
                            {mine ? (
                                <button type="button" className={`${PILL} text-cl-lume-text hover:bg-cl-lume/15`}
                                    onClick={() => onOpenCall(c.serverId, c.channel.channel_id)}
                                    aria-label={t('Return to {callName}', { callName: c.name })}>
                                    {t('Return')}
                                </button>
                            ) : c.action === 'join' ? (
                                <button type="button" className={`${PILL} hover:brightness-125`} style={JOIN_STYLE}
                                    onClick={() => join(c)}
                                    aria-label={t('Join {callName}', { callName: c.name })}>
                                    {t('Join')}
                                </button>
                            ) : c.action === 'full' ? (
                                <span className={`${PILL} inline-flex items-center text-cl-faint`} title={t('This call is full')}
                                    aria-label={t('{callName} is full', { callName: c.name })}>
                                    {t('Full')}
                                </span>
                            ) : null}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
};

export default ServerHappeningNow;
