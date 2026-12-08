import React, { useMemo, useState } from 'react';
import {
    Clock,
    Trash2, ChevronDown, ChevronRight,
    BarChart2, Archive, X,
} from 'lucide-react';
import {
    type AttachmentRetention,
    type MessageRetention,
    type RetentionHook,
    type ConvType,
    ATTACHMENT_RETENTION_LABELS,
    MESSAGE_RETENTION_LABELS,
    attachmentRetentionMs,
    messageRetentionMs,
    getEffectiveMessageRetention,
    getEffectiveAttachmentRetention,
} from '../hooks/useRetentionPolicy';
import { rankByStorage, findOrphanedConversations } from '../utils/storageCalc';
import { PurgeDropdown, PurgeConfirmModal, countMessagesToPurge } from './PurgeControls';
import { ClButton, ClSelect } from './cl';
import type { ClSelectOption } from './cl';
import { StorageRow } from './StorageRow';
import { StorageConvAvatar } from './StorageConvAvatar';
import { ServerStorageSection, type ServerStorageData } from './ServerStorageSection';
import { formatBytes } from '../utils/formatBytes';
import { SettingsDisclosure } from './settings/SettingsDisclosure';
import * as i18n from '../i18n';

const ATTACHMENT_OPTIONS: AttachmentRetention[] = ['never', '1y', '6mo', '3mo', '1mo', '1wk', '24h'];
const MESSAGE_OPTIONS: MessageRetention[]       = ['never', '1y', '6mo', '3mo', '1mo', '1wk'];

const MSG_SELECT_OPTIONS: ClSelectOption<MessageRetention>[] = MESSAGE_OPTIONS.map(v => ({
    value: v, label: MESSAGE_RETENTION_LABELS[v],
}));
const ATT_SELECT_OPTIONS: ClSelectOption<AttachmentRetention>[] = ATTACHMENT_OPTIONS.map(v => ({
    value: v, label: ATTACHMENT_RETENTION_LABELS[v],
}));

interface StorageSettingsProps {
    retention: RetentionHook;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    messagesState: Record<string, any[]>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    conversations: any[];
    onClearAllMessages: () => void;
    onPurgeConversation: (convId: string, olderThanMs: number) => void;
    onPurgeTypeNow: (type: ConvType) => void;
    /**
     * Dry-run: how many messages / files the cleanup would remove if `type`'s
     * default became `newVal`. Supplied by Dashboard, which owns BOTH message
     * stores and the pin / server-save sets; without it the (DM-store-only)
     * local estimate below is used, which cannot see server channels.
     */
    countExpiringForType?: (type: ConvType, kind: 'msg' | 'att', newVal: MessageRetention | AttachmentRetention) => number;
    /**
     * Server channel history, for the "Server storage" section. Optional so a
     * caller that has no server state simply gets no section; Dashboard owns
     * the channel cache and supplies it.
     */
    serverStorage?: ServerStorageData;
}

export const StorageSettings: React.FC<StorageSettingsProps> = ({
    retention,
    messagesState,
    conversations,
    onClearAllMessages,
    onPurgeConversation,
    onPurgeTypeNow,
    countExpiringForType,
    serverStorage,
}) => {
    const [orphanOpen, setOrphanOpen] = useState(false);

    const countMsgsForType = (type: ConvType, windowMs: number): number => {
        if (type === 'server') {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
            const convIdSet = new Set(conversations.map((c: any) => c.conversation_id as string));
            return Object.entries(messagesState).reduce((acc, [id, msgs]) => {
                if (convIdSet.has(id) || !Array.isArray(msgs)) return acc;
                return acc + countMessagesToPurge(msgs, windowMs);
            }, 0);
        }
        return conversations
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
            .filter((c: any) => c.type === type)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
            .reduce((acc: number, c: any) => {
                return acc + countMessagesToPurge(messagesState[c.conversation_id], windowMs);
            }, 0);
    };

    const countAttsForType = (type: ConvType, windowMs: number): number => {
        const now = Date.now();
        const matchKeys = (id: string): boolean => {
            if (type === 'server') {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
                const convIdSet = new Set(conversations.map((c: any) => c.conversation_id as string));
                return !convIdSet.has(id);
            }
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
            return conversations.some((c: any) => c.type === type && c.conversation_id === id);
        };
        return Object.entries(messagesState).reduce((acc, [id, msgs]) => {
            if (!matchKeys(id) || !Array.isArray(msgs)) return acc;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
            return acc + msgs.filter((m: any) => {
                if (m?._pending || m?.content?.type !== 'attachment') return false;
                const t = m?.timestamp ?? m?.sent_at ?? m?.created_at ?? m?.received_at ?? null;
                let ts = typeof t === 'number' ? t : (t ? Date.parse(t) : now);
                if (!Number.isFinite(ts)) ts = now;
                return (now - ts) >= windowMs;
            }).length;
        }, 0);
    };

    const TYPE_LABELS: Record<ConvType, string> = {
        dm:     'Direct Messages',
        group:  'Group Chats',
        server: 'Server Channels',
    };

    const [pendingChange, setPendingChange] = useState<{
        type: ConvType;
        kind: 'msg' | 'att';
        label: string;
        count: number;
        noun: string;
        apply: () => void;
    } | null>(null);

    const handleTypeMsgChange = (type: ConvType, newVal: MessageRetention) => {
        const oldVal = getEffectiveMessageRetention(retention.policy, type);
        const oldIdx = MESSAGE_OPTIONS.indexOf(oldVal);
        const newIdx = MESSAGE_OPTIONS.indexOf(newVal);
        const setter =
            type === 'dm'     ? retention.setDmMessageRetention :
            type === 'group'  ? retention.setGroupMessageRetention :
                                retention.setServerMessageRetention;
        if (newIdx > oldIdx) {
            const windowMs = messageRetentionMs(newVal);
            setPendingChange({
                type, kind: 'msg',
                label: MESSAGE_RETENTION_LABELS[newVal],
                count: countExpiringForType ? countExpiringForType(type, 'msg', newVal) : countMsgsForType(type, windowMs),
                noun: 'messages',
                apply: () => setter(newVal),
            });
        } else {
            setter(newVal);
        }
    };

    const handleTypeAttChange = (type: ConvType, newVal: AttachmentRetention) => {
        const oldVal = getEffectiveAttachmentRetention(retention.policy, type);
        const oldIdx = ATTACHMENT_OPTIONS.indexOf(oldVal);
        const newIdx = ATTACHMENT_OPTIONS.indexOf(newVal);
        const setter =
            type === 'dm'     ? retention.setDmAttachmentRetention :
            type === 'group'  ? retention.setGroupAttachmentRetention :
                                retention.setServerAttachmentRetention;
        if (newIdx > oldIdx) {
            const windowMs = attachmentRetentionMs(newVal);
            setPendingChange({
                type, kind: 'att',
                label: ATTACHMENT_RETENTION_LABELS[newVal],
                count: countExpiringForType ? countExpiringForType(type, 'att', newVal) : countAttsForType(type, windowMs),
                noun: 'files',
                apply: () => setter(newVal),
            });
        } else {
            setter(newVal);
        }
    };

    const [pendingPurge, setPendingPurge] = useState<{
        count: number;
        label: string;
        convTitle?: string;
        commit: () => void;
    } | null>(null);

    const convTitleMap = useMemo(() => {
        const m: Record<string, string> = {};
        for (const c of conversations) {
            m[c.conversation_id] = c.title || c.other_user_id || 'Unknown Chat';
        }
        return m;
    }, [conversations]);

    // id -> row, for the avatar beside each storage row (same fields the sidebar reads).
    const convById = useMemo(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
        const m = new Map<string, any>();
        for (const c of conversations) m.set(c.conversation_id as string, c);
        return m;
    }, [conversations]);
    const avatarToken = serverStorage?.token ?? null;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    const knownIds = useMemo(() => new Set(conversations.map((c: any) => c.conversation_id as string)), [conversations]);

    const top10 = useMemo(() => rankByStorage(messagesState, 10), [messagesState]);
    const maxBytes = top10[0]?.totalBytes || 1;

    const totalStats = useMemo(() => {
        let totalBytes = 0;
        let messageCount = 0;
        for (const msgs of Object.values(messagesState)) {
            if (!Array.isArray(msgs)) continue;
            messageCount += msgs.length;
            for (const m of msgs) {
                if (m?.content?.type === 'attachment') totalBytes += m.content.byte_size || 0;
            }
        }
        try { totalBytes = Math.max(totalBytes, JSON.stringify(messagesState).length); } catch { /* best-effort; failure is non-fatal and intentionally ignored */ }
        return { totalBytes, messageCount };
    }, [messagesState]);

    const orphaned = useMemo(() => findOrphanedConversations(messagesState, knownIds), [messagesState, knownIds]);

    // Descent sd-card shell (settings-descent.css) — matches every other pane.
    const sectionStyle = {};
    const sectionCls = 'sd-card';

    return (
        <div className="flex flex-col gap-5">
            {/* Section A — Default Retention */}
            <div className={sectionCls} style={sectionStyle}>
                <div className="flex items-center gap-3 mb-2">
                    <Clock className="w-5 h-5" style={{ color: 'var(--cl-lume-text)' }} />
                    <h3 className="text-base" style={{ color: 'var(--cl-text)', fontFamily: 'var(--cl-font-display)', fontWeight: 500, margin: 0 }}>{i18n.t('Default retention')}</h3>
                </div>
                <p className="text-xs mb-5" style={{ color: 'var(--cl-faint)' }}>
                    {i18n.t('How long messages and attachments are kept on this device, by chat type. Individual conversations can override these from their info panel. These settings apply to this device only — they don’t sync to your other devices and aren’t included in backups.')}</p>

                {(() => {
                    const rows: { type: ConvType; label: string }[] = [
                        { type: 'dm',     label: i18n.t('Direct Messages') },
                        { type: 'group',  label: i18n.t('Group Chats')     },
                        { type: 'server', label: i18n.t('Server Channels') },
                    ];

                    return (
                        <div className="flex flex-col gap-2">
                            <div className="grid grid-cols-[1fr_140px_140px] gap-3 items-center px-1 mb-0.5">
                                <span />
                                <span className="min-w-0 break-words text-[10px] font-bold uppercase tracking-widest text-center" style={{ color: 'var(--cl-faint)' }}>{i18n.t('Messages')}</span>
                                <span className="min-w-0 break-words text-[10px] font-bold uppercase tracking-widest text-center" style={{ color: 'var(--cl-faint)' }}>{i18n.t('Attachments')}</span>
                            </div>

                            {rows.map(({ type, label }) => {
                                const effMsg = getEffectiveMessageRetention(retention.policy, type);
                                const effAtt = getEffectiveAttachmentRetention(retention.policy, type);
                                const isPending = pendingChange?.type === type;
                                return (
                                    <div key={type} className={`grid grid-cols-[1fr_140px_140px] gap-3 items-center px-1 py-2 rounded-xl transition-colors ${isPending ? 'bg-[color:rgb(var(--cl-lume-rgb)_/_0.04)]' : 'hover:bg-white/[0.02]'}`}>
                                        <span className="text-sm font-medium" style={{ color: 'var(--cl-muted)' }}>{label}</span>
                                        <ClSelect<MessageRetention>
                                            value={effMsg}
                                            onChange={v => handleTypeMsgChange(type, v)}
                                            options={MSG_SELECT_OPTIONS}
                                            style={{ width: 140 }}
                                        />
                                        <ClSelect<AttachmentRetention>
                                            value={effAtt}
                                            onChange={v => handleTypeAttChange(type, v)}
                                            options={ATT_SELECT_OPTIONS}
                                            style={{ width: 140 }}
                                        />
                                    </div>
                                );
                            })}

                            {pendingChange && (
                                <div className="mt-1 rounded-xl p-4" style={{ border: '1px solid var(--cl-border)', background: 'var(--cl-surface)' }}>
                                    <div className="flex items-start gap-3 mb-3.5">
                                        <div className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5" style={{ background: 'rgb(var(--cl-lume-rgb) / .1)', border: '1px solid rgb(var(--cl-lume-rgb) / .2)' }}>
                                            <Clock className="w-3.5 h-3.5" style={{ color: 'var(--cl-lume-text)' }} />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <p className="text-[13px] font-semibold leading-snug" style={{ color: 'var(--cl-text)' }}>
                                                {i18n.t('Shortening {TYPE_LABELS} to {pendingChangeLabel}', { TYPE_LABELS: TYPE_LABELS[pendingChange.type], pendingChangeLabel: pendingChange.label })}
                                            </p>
                                            <p className="text-[12px] mt-0.5 leading-snug" style={{ color: 'var(--cl-muted)' }}>
                                                {(pendingChange.count > 0 ? i18n.t('{count} {noun} are outside this window right now. The automatic cleanup will remove them within a few minutes; or remove them immediately.', { count: pendingChange.count.toLocaleString(), noun: pendingChange.noun }) : i18n.t('No existing {noun} fall outside this window yet.', { noun: pendingChange.noun }))}
                                            </p>
                                        </div>
                                        <ClButton
                                            icon
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => setPendingChange(null)}
                                            tooltip={i18n.t('Dismiss')}
                                        >
                                            <X size={13} />
                                        </ClButton>
                                    </div>
                                    <div className="flex gap-2">
                                        <ClButton
                                            size="sm"
                                            variant="ghost"
                                            fullWidth
                                            onClick={() => { pendingChange.apply(); setPendingChange(null); }}
                                        >
                                            {(pendingChange.count > 0 ? i18n.t('Let Cleanup Handle It') : i18n.t('Apply'))}
                                        </ClButton>
                                        {pendingChange.count > 0 && (
                                            <ClButton
                                                size="sm"
                                                variant="danger"
                                                fullWidth
                                                onClick={() => { pendingChange.apply(); onPurgeTypeNow(pendingChange.type); setPendingChange(null); }}
                                            >
                                                {i18n.t('Remove {count} Now', { count: pendingChange.count.toLocaleString() })}</ClButton>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })()}
            </div>

            {/* Sections D + D2 fold into one card: the per-chat and per-server
                breakdowns are for the occasional clean-up, not every visit. */}
            <SettingsDisclosure
                id="storage.breakdown"
                variant="card"
                title={i18n.t('Space used on this device')}
                summary={i18n.t('See which chats and servers take the most room, and clear old history.')}
                icon={<BarChart2 size={15} />}
                badge={formatBytes(totalStats.totalBytes)}
                labels={['Clear history', 'Server storage', 'Conversation storage']}
            >
                {/* Section D — Conversation Storage Breakdown */}
                <div className={sectionCls} style={sectionStyle}>
                    <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-3">
                            <BarChart2 className="w-5 h-5" style={{ color: 'var(--cl-lume-text)' }} />
                            <h3 className="text-base" style={{ color: 'var(--cl-text)', fontFamily: 'var(--cl-font-display)', fontWeight: 500, margin: 0 }}>{i18n.t('Conversation storage')}</h3>
                        </div>
                        <span className="text-[11px]" style={{ color: 'var(--cl-faint)' }}>
                            {i18n.t('{totalBytes} · {messageCount} msgs', { totalBytes: formatBytes(totalStats.totalBytes), messageCount: totalStats.messageCount.toLocaleString() })}</span>
                    </div>

                    {top10.length === 0 ? (
                        <div className="text-xs italic py-4 text-center rounded-lg" style={{ color: 'var(--cl-faint)', background: 'rgb(var(--cl-shade-rgb) / .2)', border: '1px solid var(--cl-border)' }}>
                            {i18n.t('No messages stored locally yet.')}</div>
                    ) : (
                        <div className="flex flex-col gap-3">
                            {top10.map(stats => {
                                const title = convTitleMap[stats.conversationId] || i18n.t('Unknown Chat');
                                const isOrphaned = !knownIds.has(stats.conversationId);
                                const barPct = maxBytes > 0 ? Math.round((stats.totalBytes / maxBytes) * 100) : 0;
                                return (
                                    <StorageRow
                                        key={stats.conversationId}
                                        title={title}
                                        lead={<StorageConvAvatar conv={convById.get(stats.conversationId)} token={avatarToken} />}
                                        badge={isOrphaned ? 'deleted' : undefined}
                                        sizeLabel={formatBytes(stats.totalBytes)}
                                        barPct={barPct}
                                        countLabel={`${stats.messageCount.toLocaleString()} msgs`}
                                        attachmentCount={stats.attachmentCount}
                                        purge={
                                            <PurgeDropdown
                                                messages={messagesState[stats.conversationId]}
                                                onSelect={(ms, label) => {
                                                    const count = countMessagesToPurge(messagesState[stats.conversationId], ms);
                                                    setPendingPurge({
                                                        count, label,
                                                        convTitle: title,
                                                        commit: () => onPurgeConversation(stats.conversationId, ms),
                                                    });
                                                }}
                                            />
                                        }
                                    />
                                );
                            })}
                        </div>
                    )}

                    <div className="mt-4">
                        <ClButton
                            variant="danger"
                            fullWidth
                            onClick={() => {
                                setPendingPurge({
                                    count: totalStats.messageCount,
                                    label: i18n.t('Everything'),
                                    commit: onClearAllMessages,
                                });
                            }}
                        >
                            <Trash2 className="w-4 h-4" />
                            {i18n.t('Clear All Local Messages')}</ClButton>
                    </div>
                </div>

                {/* Section D2 — Server Storage (same rows, same purge menu as above) */}
                {serverStorage && <ServerStorageSection data={serverStorage} />}
            </SettingsDisclosure>

            {/* Section E — Orphaned Chats */}
            {orphaned.length > 0 && (
                <div className={sectionCls} style={sectionStyle}>
                    <ClButton
                        variant="ghost"
                        fullWidth
                        onClick={() => setOrphanOpen(v => !v)}
                    >
                        <div className="flex items-center gap-3">
                            <Archive className="w-5 h-5" style={{ color: 'var(--cl-glow-text)' }} />
                            <h3 className="text-base" style={{ color: 'var(--cl-text)', fontFamily: 'var(--cl-font-display)', fontWeight: 500, margin: 0 }}>{i18n.t('Orphaned chats')}</h3>
                            <span className="text-[11px] font-bold rounded-full px-2 py-0.5" style={{ color: 'var(--cl-glow-text)', background: 'rgba(245,158,11,.1)', border: '1px solid rgba(245,158,11,.3)' }}>{orphaned.length}</span>
                        </div>
                        {orphanOpen
                            ? <ChevronDown className="w-4 h-4" style={{ color: 'var(--cl-faint)' }} />
                            : <ChevronRight className="w-4 h-4" style={{ color: 'var(--cl-faint)' }} />
                        }
                    </ClButton>

                    {orphanOpen && (
                        <div className="mt-4">
                            <p className="text-xs mb-3" style={{ color: 'var(--cl-faint)' }}>
                                {i18n.t('These are conversations from unfriended contacts or deleted DMs that still have local message history stored on your device.')}</p>
                            <div className="flex flex-col gap-2">
                                {orphaned.map(stats => (
                                    <div key={stats.conversationId} className="flex items-center gap-3 px-3 py-2.5 rounded-xl" style={{ background: 'rgb(var(--cl-shade-rgb) / .2)', border: '1px solid var(--cl-border)' }}>
                                        <div className="flex-1 min-w-0">
                                            <div className="text-sm font-medium truncate" style={{ color: 'var(--cl-muted)' }}>{i18n.t('Unknown Chat')}</div>
                                            <div className="text-[11px]" style={{ color: 'var(--cl-faint)' }}>{i18n.t('{totalBytes} · {messageCount} messages', { totalBytes: formatBytes(stats.totalBytes), messageCount: stats.messageCount })}</div>
                                        </div>
                                        <ClButton
                                            size="sm"
                                            variant="danger"
                                            onClick={() => {
                                                setPendingPurge({
                                                    count: stats.messageCount,
                                                    label: i18n.t('Everything'),
                                                    convTitle: 'this orphaned chat',
                                                    commit: () => onPurgeConversation(stats.conversationId, 0),
                                                });
                                            }}
                                        >
                                            {i18n.t('Delete History')}</ClButton>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {pendingPurge && (
                <PurgeConfirmModal
                    count={pendingPurge.count}
                    label={pendingPurge.label}
                    convTitle={pendingPurge.convTitle}
                    onCancel={() => setPendingPurge(null)}
                    onConfirm={() => {
                        pendingPurge.commit();
                        setPendingPurge(null);
                    }}
                />
            )}
        </div>
    );
};
