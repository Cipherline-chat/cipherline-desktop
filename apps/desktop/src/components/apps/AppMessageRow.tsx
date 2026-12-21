/**
 * Bot platform T8: one bot or webhook post in a channel (a `kind = 'app'` row), and the in-memory rows under the
 * conversation that only this member sees (private replies, "is thinking", "did not respond").
 *
 * The row is opened and verified in main (appsClient.openRow → apps.openPost: signer, epoch, franking, declared);
 * this file only draws the result. The name, avatar, APP / WEBHOOK tag and time are the app's own chrome ABOVE the
 * card, so a card_style box (MessageCard, contained) can never cover or fake them.
 */
import React, { useCallback, useState } from 'react';
import { CornerDownRight, EyeOff, Flag, Loader2, AlertTriangle, X, ShieldAlert, SmilePlus, Trash2 } from 'lucide-react';
import { normalizeCardStyle } from '@cipherline/shared';
import { MessageCard } from '../messageCard/MessageCard';
import { ChromeText } from '../primitives/ChromeText';
import { cardModeFor, resolveCard, type CardRenderContext } from '../../utils/cardStyle/cardStyleReact';
import { appRow, dismissEphemeral, dismissPending, listEphemerals, listPending, type EphemeralMessage } from '../../utils/apps/appsClient';
import { safeAppName } from '../../utils/apps/appMessageModel';
import { appDmsUsable, requestOpenAppDm } from '../../utils/apps/appDms';
import { AppAvatar, AppTag, KnownAppAvatar } from './AppIdentity';
import { appIconSource } from './useAppImage';
import { AppProfilePopover } from './AppProfilePopover';
import { WebhookAvatar } from '../server/webhooks/WebhookAvatar';
import { AppMessageBody } from './AppMessageBody';
import type { AppTextNames } from './AppText';
import { chooseOptions, failureText, pressButton, type RowCtx } from './appActions';
import { useAppsVersion, usePickerDirectory } from './useApps';
import { formatHourMinute } from '../../utils/messageTimeFormat';
import { t } from '../../i18n';
import './apps.css';

export interface AppRowProps {
    channelId: string;
    rowId: string;
    serverId: string | null;
    cardCtx: CardRenderContext;
    names?: AppTextNames;
    /** Shown time, formatted like the rest of the chat. */
    timeLabel: (ms: number) => string;
    /** Report this post (opens the standard report dialog). */
    onReport?: (r: { botUserId: string | null; appName: string; snippet: string; messageId: string }) => void;
    /** The reaction chips under the post (drawn by the chat, like any message's). */
    reactions?: React.ReactNode;
    /** Open the reaction picker (absent when this member may not react here). */
    onReact?: (anchor: HTMLElement) => void;
    /** Bot gap 12: a moderator (MANAGE_MESSAGES here) removes this post for everyone. `shiftKey` skips the confirm. */
    onDelete?: (activation: { keyboard: boolean; shiftKey: boolean }) => void;
    /** Bot gap 12: clicking a BOT's name opens its profile (where Report User, Block and the member actions live). */
    onOpenProfile?: (botUserId: string) => void;
}

function snippetOf(content: string, embedsText: string): string {
    return (content || embedsText).replace(/\s+/g, ' ').trim().slice(0, 300);
}

export const AppMessageRow: React.FC<AppRowProps> = ({ channelId, rowId, serverId, cardCtx, names, timeLabel, onReport, reactions, onReact, onDelete, onOpenProfile }) => {
    useAppsVersion();
    const view = appRow(channelId, rowId);
    const directory = usePickerDirectory(serverId);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [plain, setPlain] = useState(false);
    const [profileAnchor, setProfileAnchor] = useState<HTMLElement | null>(null);
    const closeProfile = useCallback(() => setProfileAnchor(null), []);
    // A bot's reaction marker shows on its target message, never as a row of its own.
    if (!view || view.reaction) return null;
    const { raw, body } = view;
    const isWebhook = !raw.app;
    const appName = raw.app ? safeAppName(raw.app.name, t('Bot')) : safeAppName(body?.authorName ?? raw.webhook?.name, t('Webhook'));
    const avatarId = raw.app?.id ?? raw.webhook_id ?? raw.message_id;
    const createdMs = Date.parse(raw.created_at);
    const editedMs = raw.edited_at ? Date.parse(raw.edited_at) : NaN;
    const ctx: RowCtx | null = raw.app ? { serverId, channelId, appId: raw.app.id, appName, messageId: raw.message_id } : null;
    const invoker = raw.invoker_user_id ? (names?.user?.(raw.invoker_user_id) ?? t('Someone')) : null;
    const card = body?.cardStyle ? resolveCard(normalizeCardStyle(body.cardStyle), cardModeFor(cardCtx, plain)) : null;

    const run = async (id: string | null, f: () => Promise<void>) => {
        setBusyId(id);
        try { await f(); } finally { setBusyId(null); }
    };

    return (
        <div id={`msg-${raw.message_id}`} className="cl-msg-row cl-msg-row--head app-msg group relative flex gap-3 py-0.5 pr-2 pl-3 hover:bg-white/[0.015]" data-app-row="">
            <div className="app-msg-gutter">
                {invoker && <span className="app-used-spine" aria-hidden="true" />}
                {raw.app ? (
                    <button type="button" className="app-who mt-0.5" aria-label={t('Open {app} profile', { app: appName })} aria-haspopup="dialog" aria-expanded={!!profileAnchor}
                        onClick={(e) => setProfileAnchor(profileAnchor ? null : e.currentTarget)}>
                        <AppAvatar id={avatarId} name={appName} image={raw.app.icon} source={appIconSource(raw.app.id)} />
                    </button>
                ) : raw.webhook
                    ? <WebhookAvatar hook={{ ...raw.webhook, id: avatarId, name: appName }} serverId={serverId} className="mt-0.5" />
                    : <AppAvatar id={avatarId} name={appName} className="mt-0.5" />}
            </div>
            <div className="app-msg-main">
                {invoker && (
                    <div className="app-used">
                        <CornerDownRight size={12} aria-hidden="true" />
                        <span className="app-used-who">{invoker}</span>
                        <span>{t('used a command')}</span>
                    </div>
                )}
                <div className="cl-msg-head app-msg-head">
                    {raw.app && appDmsUsable() ? (
                        <button type="button" className="app-msg-name app-msg-name--link" title={t('Message {bot}', { bot: appName })} onClick={() => requestOpenAppDm(raw.app!.id, appName)}>{appName}</button>
                    ) : onOpenProfile && raw.app?.bot_user_id
                        ? <button type="button" className="app-msg-name app-msg-name--link" onClick={() => onOpenProfile(raw.app!.bot_user_id!)}>{appName}</button>
                    : raw.app
                        ? <span className="app-msg-name"><button type="button" className="app-name-btn" aria-haspopup="dialog" onClick={(e) => setProfileAnchor(profileAnchor ? null : e.currentTarget)}>{appName}</button></span>
                        : <span className="app-msg-name">{appName}</span>}
                    <AppTag kind={isWebhook ? 'webhook' : 'app'} verified={raw.app?.verified} />
                    {Number.isFinite(createdMs) && <span className="app-msg-time">{timeLabel(createdMs)}</span>}
                    {raw.edited_at && (
                        // Same marker as a member's edit (ChromeText: never copied with the text), plus the edit time on hover.
                        <span className="app-msg-edited" title={Number.isFinite(editedMs) ? t('Edited {time}', { time: timeLabel(editedMs) }) : undefined}>
                            <ChromeText className="text-[10px] text-cl-faint italic" text={t('(edited)')} label={t('edited')} />
                        </span>
                    )}
                </div>
                {raw.webhook?.cl_delivered_through_cipherline && (
                    <div className="app-delivered">{t('Delivered through Cipherline: this webhook\'s server could read the message before it was encrypted.')}</div>
                )}
                {view.state === 'opening' && !body && (
                    <div className="app-opening"><Loader2 size={14} className="app-spin" aria-hidden="true" />{t('Opening this message…')}</div>
                )}
                {view.state === 'failed' && !body && (
                    <div className="app-failed"><ShieldAlert size={14} aria-hidden="true" />{view.error === 'ROOT_CHANGED'
                        ? t('{app} changed its security key, so this message is not shown until you check it.', { app: appName })
                        : t('This message could not be checked, so it is not shown.')}</div>
                )}
                {body && (
                    <MessageCard resolved={card}>
                        <AppMessageBody
                            body={body}
                            names={names}
                            handlers={{
                                busyId,
                                directory,
                                disabledReason: !ctx ? t('Webhook messages can not be clicked.') : null,
                                onButton: ctx ? (b) => void run(b.customId, () => pressButton(ctx, b)) : undefined,
                                onSelect: ctx ? (s, v) => void run(s.customId, () => chooseOptions(ctx, s, v, directory)) : undefined,
                            }}
                        />
                    </MessageCard>
                )}
                {card && <button type="button" className="app-plain-toggle" onClick={() => setPlain((p) => !p)}>{plain ? t('Show style') : t('Show plain')}</button>}
                {body && view.error && <div className="app-note">{t('The newest edit could not be checked, so the earlier version is shown.')}</div>}
                {view.frankingMismatch &&<div className="app-note">{t('This message can not be reported with proof.')}</div>}
                {reactions && <div className="app-reactions" data-app-reactions="">{reactions}</div>}
                {reactions && raw.app && <div className="app-note app-reactions-note">{t('Reactions here are shared with {bot}.', { bot: appName })}</div>}
            </div>
            {((onReport && body) || (onReact && body) || onDelete) && (
                <div className="app-msg-actions opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                    {onReact && body && (
                        <button
                            type="button"
                            className="app-icon-btn"
                            aria-label={t('Add reaction')}
                            title={raw.app ? t('Add reaction (shared with {bot})', { bot: appName }) : t('Add reaction')}
                            onClick={(e) => onReact(e.currentTarget)}
                        >
                            <SmilePlus size={15} />
                        </button>
                    )}
                    {onReport && body && (
                    <button
                        type="button"
                        className="app-icon-btn"
                        aria-label={t('Report message')}
                        title={t('Report message')}
                        onClick={() => onReport({
                            botUserId: raw.app?.bot_user_id ?? null,
                            appName,
                            snippet: snippetOf(body.content, body.embeds.map((e) => [e.title, e.description].filter(Boolean).join(' ')).join(' ')),
                            messageId: raw.message_id,
                        })}
                    >
                        <Flag size={15} />
                    </button>
                    )}
                    {onDelete && (
                        <button
                            type="button"
                            className="app-icon-btn app-icon-btn--danger"
                            aria-label={t('Delete (moderator)')}
                            title={t('Delete (moderator)')}
                            onClick={(e) => onDelete({ keyboard: e.detail === 0, shiftKey: e.shiftKey })}
                        >
                            <Trash2 size={15} />
                        </button>
                    )}
                </div>
            )}
            {profileAnchor && raw.app && (
                <AppProfilePopover appId={raw.app.id} name={appName} verified={raw.app.verified} icon={raw.app.icon} anchor={profileAnchor} onClose={closeProfile} />
            )}
        </div>
    );
};

const UUIDISH = /^[0-9a-f-]{36}$/i;

/**
 * One private reply (only this member sees it). Its buttons and menus work like a public row's (contract 9.5.d): a
 * click names this private message, the bot may change it in place; busy and failure states are the public row's.
 */
const EphemeralRow: React.FC<{ e: EphemeralMessage; channelId: string; serverId: string | null; names?: AppTextNames }> = ({ e, channelId, serverId, names }) => {
    const [busyId, setBusyId] = useState<string | null>(null);
    const directory = usePickerDirectory(e.guildId ?? serverId);
    // Only a private message with a server id can be clicked (an API from before 9.5.d sends none).
    const ctx: RowCtx | null = UUIDISH.test(e.id)
        ? { serverId: e.guildId ?? serverId, channelId, appId: e.appId, appName: e.appName, messageId: e.id, messageEphemeral: true }
        : null;
    const reason = e.expired
        ? t('This private reply is too old to use. Run the command again.')
        : !ctx ? t('Buttons on this private reply can not be used.') : null;
    const run = async (id: string | null, f: () => Promise<void>) => {
        setBusyId(id);
        try { await f(); } finally { setBusyId(null); }
    };
    return (
        <div className="app-msg app-ephemeral cl-msg-row flex gap-3 py-1 pr-2 pl-3" data-eph-id={e.id}>
            <div className="app-msg-gutter"><KnownAppAvatar appId={e.appId} name={e.appName} className="mt-0.5" /></div>
            <div className="app-msg-main">
                <div className="cl-msg-head app-msg-head">
                    <span className="app-msg-name">{e.appName}</span>
                    <AppTag kind="app" />
                    <span className="app-msg-time">{formatHourMinute(new Date(e.at))}</span>
                </div>
                {e.body
                    ? (
                        <AppMessageBody
                            body={e.body}
                            names={names}
                            handlers={{
                                busyId,
                                directory,
                                disabledReason: reason,
                                onButton: ctx ? (b) => void run(b.customId, () => pressButton(ctx, b)) : undefined,
                                onSelect: ctx ? (s, v) => void run(s.customId, () => chooseOptions(ctx, s, v, directory)) : undefined,
                            }}
                        />
                    )
                    : <div className="app-failed"><ShieldAlert size={14} aria-hidden="true" />{t('This reply could not be opened.')}</div>}
                <div className="app-eph-foot">
                    <EyeOff size={12} aria-hidden="true" />
                    <span>{t('Only you can see this')}</span>
                    <span aria-hidden="true">·</span>
                    <button type="button" className="app-eph-dismiss" onClick={() => dismissEphemeral(e.id)}>{t('Dismiss message')}</button>
                </div>
            </div>
        </div>
    );
};

/** The rows only this member sees, at the bottom of the open channel. */
export const AppChannelTail: React.FC<{ channelId: string; serverId?: string | null; names?: AppTextNames }> = ({ channelId, serverId = null, names }) => {
    useAppsVersion();
    const pend = listPending(channelId);
    const eph = listEphemerals(channelId);
    if (!pend.length && !eph.length) return null;
    return (
        <div className="app-tail" aria-live="polite">
            {pend.map((p) => (
                <div key={p.id} className={`app-pending app-pending--${p.status}`}>
                    <KnownAppAvatar appId={p.appId} name={p.appName} size={24} />
                    {p.status === 'waiting' || p.status === 'thinking' ? (
                        <span className="app-thinking">
                            <span className="app-pending-name">{p.appName}</span>
                            {p.status === 'thinking' ? t('is thinking') : t('is working on it')}
                            <span className="app-dots" aria-hidden="true"><i /><i /><i /></span>
                        </span>
                    ) : (
                        <span className="app-pending-err">
                            <AlertTriangle size={14} aria-hidden="true" />
                            {failureText(p.status === 'no_response' ? 'no_response' : p.error, p.appName)}
                        </span>
                    )}
                    {(p.status === 'no_response' || p.status === 'failed') && (
                        <button type="button" className="app-icon-btn app-pending-x" aria-label={t('Dismiss')} title={t('Dismiss')} onClick={() => dismissPending(p.id)}><X size={14} /></button>
                    )}
                </div>
            ))}
            {eph.map((e) => <EphemeralRow key={e.id} e={e} channelId={channelId} serverId={serverId} names={names} />)}
        </div>
    );
};
