/**
 * ServerMemberOptionsModal — per-member server preferences, one page at a time.
 *
 * Available to every member (no special permissions required). Each page is its
 * own row of the server menu (the server name; UX round 2026-12-02, which retired
 * the sliders button and its three tabs):
 *   • Notifications    — All / Mentions Only / Off for this server
 *   • My profile here  — set or clear a server-scoped display name (was "Identity")
 *   • Storage          — retention on this device + how much local space this server uses
 */

import secureLocalStore from '../../utils/secureLocalStore';
import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { X, Bell, BellOff, BellDot, HardDrive, Clock, Check, Database } from 'lucide-react';
import { formatBytes } from '@cipherline/shared';
import { apiUrl } from '../../utils/apiPath';
import type { ServerInfo } from '../../hooks/useServers';
import type { AttachmentRetention, MessageRetention } from '../../hooks/useRetentionPolicy';
import { ATTACHMENT_RETENTION_LABELS, MESSAGE_RETENTION_LABELS } from '../../hooks/useRetentionPolicy';
import { ClButton, ClInput, ClSelect } from '../cl';
import { ServerPageShell } from './menu/ServerPageShell';
import { EncryptedAvatar } from '../EncryptedAvatar';
import { useAuth } from '../../contexts/AuthContext';
import { useModalExit } from '../../hooks/useModalExit';
import { formatHourMinute } from '../../utils/messageTimeFormat';
import { t } from '../../i18n';

// ── Types ─────────────────────────────────────────────────────────────────────

type NotifMode = 'all' | 'mentions' | 'none';

const MSG_ORDER: MessageRetention[]    = ['never', '1y', '6mo', '3mo', '1mo', '1wk'];
const ATT_ORDER: AttachmentRetention[] = ['never', '1y', '6mo', '3mo', '1mo', '1wk', '24h'];

export interface ServerLocalStats {
    totalBytes: number;
    messageCount: number;
    attachmentCount: number;
    attachmentBytes: number;
}

interface PerServerRetention {
    messageRetention: MessageRetention;
    attachmentRetention: AttachmentRetention;
}

function retentionStorageKey(userId: string, serverId: string) {
    return `cipherline_server_retention_${userId}_${serverId}`;
}

function loadRetention(userId: string, serverId: string, fallback: PerServerRetention): PerServerRetention {
    try {
        const raw = secureLocalStore.getItem(retentionStorageKey(userId, serverId));
        if (!raw) return fallback;
        return { ...fallback, ...JSON.parse(raw) };
    } catch {
        return fallback;
    }
}

// ── Component ─────────────────────────────────────────────────────────────────

interface Props {
    server: ServerInfo;
    /** Which page of your settings for this server to show (one per server-menu row). */
    page: MemberOptionsTab;
    userId: string;
    token: string | null;
    notifMode: NotifMode;
    onSetNotif: (mode: NotifMode) => void;
    localStats: ServerLocalStats;
    defaultMessageRetention: MessageRetention;
    defaultAttachmentRetention: AttachmentRetention;
    onNicknameSaved?: () => void;
    onRetentionChanged?: () => void;
    onPurgeRequest?: (
        serverId: string,
        newMessageRetention: MessageRetention,
        newAttachmentRetention: AttachmentRetention,
    ) => void;
    onClose: () => void;
}

const NOTIF_OPTIONS: { mode: NotifMode; icon: React.ReactNode; label: string; sub: string }[] = [
    {
        mode: 'all',
        icon: <Bell size={14} />,
        get label() { return t('All Notifications'); },
        get sub() { return t('Every message in this server pings you'); },
    },
    {
        mode: 'mentions',
        icon: <BellDot size={14} />,
        get label() { return t('Mentions Only'); },
        get sub() { return t('@mentions and direct replies still come through'); },
    },
    {
        mode: 'none',
        icon: <BellOff size={14} />,
        get label() { return t('Muted'); },
        get sub() { return t('No pings — @mention badges still show'); },
    },
];

/**
 * NOTE: use <div>, never <p>, for text inside this modal. The kit styles
 * `.mcard p { font-size:14px; margin:0 0 22px }` at specificity (0,1,1), which
 * outranks every Tailwind utility (0,1,0) — so a <p> silently renders at 14px
 * with a 22px bottom margin no matter what classes it carries.
 */
const sectionLabel = 'text-[10px] font-mono font-semibold uppercase tracking-widest text-cl-faint mb-2';

export type MemberOptionsTab = 'notifications' | 'identity' | 'storage';

/** The page titles, worded like the server menu rows that open them. */
// eslint-disable-next-line react-refresh/only-export-components -- co-located constant; splitting the file would only affect dev Fast Refresh
export const MEMBER_OPTIONS_TITLE: Record<MemberOptionsTab, string> = {
    get notifications() { return t('Notifications'); },
    get identity() { return t('My profile here'); },
    get storage() { return t('Storage'); },
};

/** Shared card chrome for the retention / usage rows. */
const cardCls = 'rounded-xl bg-white/[0.03] border border-cl-border/30';

export const ServerMemberOptionsModal: React.FC<Props> = ({
    server,
    page,
    userId,
    token,
    notifMode,
    onSetNotif,
    localStats,
    defaultMessageRetention,
    defaultAttachmentRetention,
    onNicknameSaved,
    onRetentionChanged,
    onPurgeRequest,
    onClose,
}) => {
    const { closing, handleClose } = useModalExit(onClose, 260);
    const { user } = useAuth();

    const tab = page;

    // ── Nickname ──────────────────────────────────────────────────────────────
    const [nickname, setNickname] = useState('');
    const [nicknameLoading, setNicknameLoading] = useState(true);
    const [nicknameSaving, setNicknameSaving] = useState(false);
    const [nicknameError, setNicknameError] = useState<string | null>(null);
    const [nicknameSaved, setNicknameSaved] = useState(false);
    const nickSavedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // ── Retention ─────────────────────────────────────────────────────────────
    const [retention, setRetention] = useState<PerServerRetention>(() =>
        loadRetention(userId, server.server_id, {
            messageRetention: defaultMessageRetention,
            attachmentRetention: defaultAttachmentRetention,
        }),
    );

    // A per-server override must exist only because THIS USER chose one. The
    // persist effect below used to write `retention` on mount - and `retention`
    // starts as the Server Channels type default - so merely opening this panel
    // (most people open it for notifications) froze the then-current default
    // into a per-server override, after which changing the default in Settings
    // -> Storage silently stopped applying to that server.
    const retentionDirtyRef = useRef(false);
    const commitRetention = (next: PerServerRetention) => {
        retentionDirtyRef.current = true;
        setRetention(next);
    };

    const [purgeConfirm, setPurgeConfirm] = useState<{
        proposed: PerServerRetention;
        label: string;
    } | null>(null);

    useEffect(() => {
        if (!token) { setNicknameLoading(false); return; }
        setNicknameLoading(true);
        axios.get(apiUrl`/servers/${server.server_id}/me`, {
            headers: { Authorization: `Bearer ${token}` },
        }).then(res => {
            setNickname(res.data?.nickname ?? '');
        }).catch(() => {
            // non-fatal
        }).finally(() => {
            setNicknameLoading(false);
        });
    }, [server.server_id, userId, token]);

    useEffect(() => {
        if (!retentionDirtyRef.current) return;   // only a user's choice becomes an override
        try {
            secureLocalStore.setItem(
                retentionStorageKey(userId, server.server_id),
                JSON.stringify(retention),
            );
            onRetentionChanged?.();
        } catch { /* non-fatal */ }
    }, [retention, userId, server.server_id]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Retention change handlers ─────────────────────────────────────────────

    const handleMsgRetentionChange = (newVal: MessageRetention) => {
        const oldIdx = MSG_ORDER.indexOf(retention.messageRetention);
        const newIdx = MSG_ORDER.indexOf(newVal);
        const proposed: PerServerRetention = { ...retention, messageRetention: newVal };
        if (newIdx > oldIdx) {
            setPurgeConfirm({ proposed, label: MESSAGE_RETENTION_LABELS[newVal] });
        } else {
            commitRetention(proposed);
        }
    };

    const handleAttRetentionChange = (newVal: AttachmentRetention) => {
        const oldIdx = ATT_ORDER.indexOf(retention.attachmentRetention);
        const newIdx = ATT_ORDER.indexOf(newVal);
        const proposed: PerServerRetention = { ...retention, attachmentRetention: newVal };
        if (newIdx > oldIdx) {
            setPurgeConfirm({ proposed, label: ATTACHMENT_RETENTION_LABELS[newVal] });
        } else {
            commitRetention(proposed);
        }
    };

    const applyPurge = () => {
        if (!purgeConfirm) return;
        commitRetention(purgeConfirm.proposed);
        onPurgeRequest?.(
            server.server_id,
            purgeConfirm.proposed.messageRetention,
            purgeConfirm.proposed.attachmentRetention,
        );
        setPurgeConfirm(null);
    };

    const saveNickname = async () => {
        if (!token) return;
        setNicknameSaving(true);
        setNicknameError(null);
        try {
            await axios.patch(
                apiUrl`/servers/${server.server_id}/members/${userId}/nickname`,
                { nickname: nickname.trim() || null },
                { headers: { Authorization: `Bearer ${token}` } },
            );
            setNicknameSaved(true);
            if (nickSavedTimer.current) clearTimeout(nickSavedTimer.current);
            nickSavedTimer.current = setTimeout(() => setNicknameSaved(false), 2000);
            onNicknameSaved?.();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            setNicknameError(e?.response?.data?.message ?? t('Failed to save nickname'));
        } finally {
            setNicknameSaving(false);
        }
    };

    // totalBytes is cached message JSON; attachmentBytes is the size of the
    // attachment files themselves. They're separate quantities — attachments
    // are NOT a subset of totalBytes — so the footprint is their sum, and the
    // bar shows how that sum splits rather than progress toward a cap (a cap
    // bar sat permanently empty, since message JSON is kilobytes).
    const combinedBytes = localStats.totalBytes + localStats.attachmentBytes;
    const msgSharePct = combinedBytes > 0 ? (localStats.totalBytes / combinedBytes) * 100 : 0;

    // Preview identity — mirrors ChatPane's own resolution order for your
    // messages: server nickname if set, else your account username.
    const previewName = nickname.trim() || user?.username || 'You';
    // ChatPane's smartTimestamp for a message sent just now.
    const previewTimestamp = `Today at ${formatHourMinute(new Date())}`;

    const msgRetentionOptions = (Object.entries(MESSAGE_RETENTION_LABELS) as [MessageRetention, string][]).map(
        ([val, label]) => ({ value: val, label }),
    );
    const attRetentionOptions = (Object.entries(ATTACHMENT_RETENTION_LABELS) as [AttachmentRetention, string][]).map(
        ([val, label]) => ({ value: val, label }),
    );

    return (
        <ServerPageShell
            open={!closing}
            server={server}
            token={token}
            title={MEMBER_OPTIONS_TITLE[tab]}
            pageKey={tab}
            onClose={handleClose}
            testId={`server-page-${tab}`}
            subtitle={t('{serverName} · only you see this', { serverName: server.name })}
        >
            {/* The same pop-up as Server guide / Roles / Leaderboard (ServerPageShell): frame, header, size. One page per
                server-menu row, so no section needs scrolling and there is no tab strip to learn. */}
            <div>

                {/* ── Notifications ──────────────────────────────────────────── */}
                {tab === 'notifications' && (
                    <div className="space-y-2 fade-enter">
                        {NOTIF_OPTIONS.map(opt => {
                            const active = notifMode === opt.mode;
                            return (
                                <button
                                    key={opt.mode}
                                    type="button"
                                    onClick={() => onSetNotif(opt.mode)}
                                    aria-pressed={active}
                                    className={`w-full text-left flex items-center gap-3 pl-3 pr-3 py-2.5 rounded-xl border transition-all duration-200 ${
                                        active
                                            ? 'bg-cl-lume/[0.09] border-cl-lume/35'
                                            : 'bg-white/[0.02] border-cl-border/30 hover:bg-white/[0.05] hover:border-cl-border/60'
                                    }`}
                                >
                                    <span
                                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors duration-200 ${
                                            active
                                                ? 'bg-cl-lume/20 text-cl-lume-text'
                                                : 'bg-white/[0.04] text-cl-faint'
                                        }`}
                                    >
                                        {opt.icon}
                                    </span>
                                    <span className="flex-1 min-w-0">
                                        <span className={`block text-[13px] font-semibold leading-tight ${active ? 'text-cl-text' : 'text-cl-muted'}`}>
                                            {opt.label}
                                        </span>
                                        <span className="block text-[11px] text-cl-faint leading-snug mt-0.5">
                                            {opt.sub}
                                        </span>
                                    </span>
                                    <span
                                        className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-all duration-200 ${
                                            active
                                                ? 'bg-cl-lume text-cl-deep scale-100'
                                                : 'bg-transparent border border-cl-border/60 scale-90'
                                        }`}
                                    >
                                        {active && <Check size={12} strokeWidth={3} />}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}

                {/* ── My profile here (was "Identity") ───────────────────────── */}
                {tab === 'identity' && (
                    <div className="fade-enter">
                        {/* Live preview — a real message row, not an approximation of
                            one. Avatar / name / timestamp / body markup are copied
                            verbatim from ChatPane's renderer (same classes, same
                            15px body, same "Today at HH:MM" format) so what you see
                            here is what the channel actually renders. */}
                        <div className={`${cardCls} py-2.5 mb-3 overflow-hidden`}>
                            {/* Row keeps ChatPane's own pl-3/pr-2 insets so the
                                avatar-to-text rhythm matches the channel exactly. */}
                            <div className="flex gap-3 py-0.5 pr-2 pl-3">
                                <EncryptedAvatar
                                    attachmentId={user?.avatar_url || undefined}
                                    userId={userId}
                                    token={token}
                                    className="w-10 h-10 shrink-0 mt-0.5 ring-1 ring-white/5 shadow-sm"
                                    fallbackSize={24}
                                    disableClickProfile
                                />
                                <div className="relative flex flex-col min-w-0 flex-1">
                                    <div className="flex items-baseline gap-2 mb-0.5">
                                        <span
                                            className="text-[14px] font-semibold leading-tight truncate"
                                            style={{ color: 'white' }}
                                        >
                                            {previewName}
                                        </span>
                                        <span className="text-[11px] text-cl-faint leading-tight shrink-0">
                                            {previewTimestamp}
                                        </span>
                                    </div>
                                    <div
                                        className="text-white/90 break-words whitespace-pre-wrap overflow-hidden"
                                        style={{ fontSize: '15px', lineHeight: 'normal', wordBreak: 'break-word' }}
                                    >
                                        {t('Hey everyone 👋')}</div>
                                </div>
                            </div>
                        </div>

                        <div className="flex items-center justify-between mb-1.5">
                            <div className={`${sectionLabel} mb-0`}>{t('Nickname')}</div>
                            <span className="text-[10px] font-mono text-cl-faint tabular-nums">
                                {nickname.length}/32
                            </span>
                        </div>
                        <ClInput
                            value={nickname}
                            onChange={e => {
                                setNickname(e.target.value.slice(0, 32));
                                setNicknameError(null);
                                setNicknameSaved(false);
                            }}
                            placeholder={nicknameLoading ? t('Loading…') : (user?.username || t('Your username'))}
                            disabled={nicknameLoading}
                            maxLength={32}
                            onKeyDown={(e: React.KeyboardEvent) => { if (e.key === 'Enter') saveNickname(); }}
                        />
                        <div className="text-[11px] text-cl-faint mt-1.5 leading-snug">
                            {t('Leave empty to go back to your username. Only applies to this server.')}</div>

                        <div className="flex items-center gap-2 mt-3">
                            <ClButton
                                variant={nicknameSaved ? 'ok' : 'primary'}
                                size="sm"
                                onClick={saveNickname}
                                disabled={nicknameSaving || nicknameLoading}
                                loading={nicknameSaving}
                            >
                                {nicknameSaved ? <><Check size={12} /> {' '}{t('Saved')}</> : t('Save')}
                            </ClButton>
                            {nickname.length > 0 && (
                                <ClButton
                                    variant="ghost"
                                    size="sm"
                                    disabled={nicknameSaving || nicknameLoading}
                                    onClick={() => { setNickname(''); saveNickname(); }}
                                >
                                    {t('Reset')}</ClButton>
                            )}
                        </div>

                        {nicknameError && (
                            <div className="text-[11px] text-cl-flash-text mt-2">{nicknameError}</div>
                        )}
                    </div>
                )}

                {/* ── Storage — retention and usage are one concern, not two ──── */}
                {tab === 'storage' && (
                    <div className="fade-enter">
                        <div className={sectionLabel}>{t('Retention')}</div>
                        <div className="text-[11px] text-cl-faint mb-2.5 leading-relaxed">
                            {t('How long this server\'s messages and attachments stay cached on this device. Server-saved messages are unaffected. This setting applies to this device only and doesn’t sync.')}</div>

                        {/* Same card shape as the Notifications options — icon
                            chip, label, trailing control — so the tabs read as
                            one panel rather than three unrelated screens. */}
                        <div className="space-y-2">
                            <div className={`flex items-center gap-3 pl-3 pr-2.5 py-2.5 ${cardCls}`}>
                                <span className="w-8 h-8 rounded-lg bg-white/[0.04] text-cl-faint flex items-center justify-center shrink-0">
                                    <Clock size={15} />
                                </span>
                                <div className="text-[13px] font-semibold text-cl-muted flex-1 min-w-0">{t('Messages')}</div>
                                <ClSelect
                                    options={msgRetentionOptions}
                                    value={retention.messageRetention}
                                    onChange={(v) => handleMsgRetentionChange(v as MessageRetention)}
                                    style={{ width: 132 }}
                                />
                            </div>

                            <div className={`flex items-center gap-3 pl-3 pr-2.5 py-2.5 ${cardCls}`}>
                                <span className="w-8 h-8 rounded-lg bg-white/[0.04] text-cl-faint flex items-center justify-center shrink-0">
                                    <HardDrive size={15} />
                                </span>
                                <div className="text-[13px] font-semibold text-cl-muted flex-1 min-w-0">{t('Attachments')}</div>
                                <ClSelect
                                    options={attRetentionOptions}
                                    value={retention.attachmentRetention}
                                    onChange={(v) => handleAttRetentionChange(v as AttachmentRetention)}
                                    style={{ width: 132 }}
                                />
                            </div>
                        </div>

                        {/* ── Retention change confirmation ─────────────────── */}
                        {purgeConfirm && (
                            <div className="mt-3 rounded-xl border border-cl-lume/25 bg-cl-lume/[0.05] p-3 fade-drop-enter">
                                <div className="flex items-start gap-2.5 mb-3">
                                    <div className="w-6 h-6 rounded-md bg-cl-lume/15 border border-cl-lume/25 flex items-center justify-center shrink-0 mt-0.5">
                                        <Clock size={11} className="text-cl-lume-text" />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="text-[12px] text-cl-text font-semibold leading-snug">
                                            {t('Shortening to {purgeConfirmLabel}', { purgeConfirmLabel: purgeConfirm.label })}
                                        </div>
                                        <div className="text-[11px] text-cl-faint mt-0.5">
                                            {t('Older messages will be removed from this server\'s local cache.')}</div>
                                    </div>
                                    <ClButton icon onClick={() => setPurgeConfirm(null)} variant="ghost" size="sm" tooltip={t('Dismiss')}>
                                        <X size={11} />
                                    </ClButton>
                                </div>
                                <div className="flex gap-1.5">
                                    <ClButton
                                        variant="ghost"
                                        size="sm"
                                        fullWidth
                                        onClick={() => { commitRetention(purgeConfirm.proposed); setPurgeConfirm(null); }}
                                    >
                                        {t('Going Forward')}</ClButton>
                                    <ClButton
                                        variant="danger"
                                        size="sm"
                                        fullWidth
                                        onClick={applyPurge}
                                    >
                                        {t('Purge Now')}</ClButton>
                                </div>
                            </div>
                        )}

                        {/* ── Usage ─────────────────────────────────────────── */}
                        <div className={`${sectionLabel} mt-5`}>{t('Usage')}</div>

                        {combinedBytes === 0 ? (
                            <div className={`${cardCls} px-3 py-4 flex items-center gap-2.5`}>
                                <Database size={14} className="text-cl-faint shrink-0" />
                                <div className="text-[13px] text-cl-faint">{t('Nothing cached from this server yet.')}</div>
                            </div>
                        ) : (
                            <div className={`${cardCls} px-3 py-3`}>
                                <div className="flex items-baseline justify-between mb-2.5">
                                    <span className="font-mono tabular-nums text-[18px] text-cl-text font-semibold leading-none">
                                        {formatBytes(combinedBytes)}
                                    </span>
                                    <span className="text-[11px] text-cl-faint">{t('on this device')}</span>
                                </div>

                                {/* Split bar — the two segments are the two rows below. */}
                                <div className="h-1.5 w-full bg-white/[0.06] rounded-full overflow-hidden flex">
                                    <div
                                        className="h-full bg-cl-lume/70 transition-all duration-300"
                                        style={{ width: `${msgSharePct}%` }}
                                    />
                                    <div
                                        className="h-full bg-white/25 transition-all duration-300"
                                        style={{ width: `${100 - msgSharePct}%` }}
                                    />
                                </div>

                                <div className="mt-3 space-y-2">
                                    <div className="flex items-center gap-2 text-[13px]">
                                        <i className="w-2 h-2 rounded-sm bg-cl-lume/70 shrink-0" />
                                        <span className="text-cl-muted flex-1 min-w-0">{t('Messages')}</span>
                                        <span className="text-[11px] text-cl-faint tabular-nums">
                                            {t('{messageCount} cached', { messageCount: localStats.messageCount })}</span>
                                        <span className="font-mono tabular-nums text-cl-muted w-16 text-right">
                                            {formatBytes(localStats.totalBytes)}
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-2 text-[13px]">
                                        <i className="w-2 h-2 rounded-sm bg-white/25 shrink-0" />
                                        <span className="text-cl-muted flex-1 min-w-0">{t('Attachments')}</span>
                                        <span className="text-[11px] text-cl-faint tabular-nums">
                                            {t('{attachmentCount, plural, one {# file} other {# files}}', { attachmentCount: localStats.attachmentCount })}
                                        </span>
                                        <span className="font-mono tabular-nums text-cl-muted w-16 text-right">
                                            {formatBytes(localStats.attachmentBytes)}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </ServerPageShell>
    );
};

// ── Utility: compute per-server local stats ────────────────────────────────────

/**
 * Aggregate local cache stats across all channels of a server.
 * Pass `channelMessages` from Dashboard and the list of channel IDs for the server.
 */
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export function computeServerLocalStats(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    channelMessages: Record<string, any[]>,
    channelIds: string[],
): ServerLocalStats {
    let totalBytes = 0;
    let messageCount = 0;
    let attachmentCount = 0;
    let attachmentBytes = 0;

    for (const cid of channelIds) {
        const msgs = channelMessages[cid];
        if (!Array.isArray(msgs)) continue;
        for (const m of msgs) {
            messageCount++;
            try {
                const sz = JSON.stringify(m).length;
                totalBytes += sz;
                if (m?.content?.type === 'attachment') {
                    attachmentCount++;
                    attachmentBytes += (m.content.byte_size as number) || 0;
                }
            } catch { /* ignore */ }
        }
    }

    return { totalBytes, messageCount, attachmentCount, attachmentBytes };
}
