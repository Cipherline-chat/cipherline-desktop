/**
 * ServerStoragePanel — replaces the old `StorageMeter`.
 *
 * Shows:
 *  1. Overall quota bar (used / limit, tier label, warning at ≥90 %).
 *  2. Per-channel breakdown of server saves: channel name, save count,
 *     total bytes, message vs. attachment split.
 *     Each channel row is expandable (future: list individual saves and
 *     allow bulk-unsave directly from settings).
 *
 * Refreshes whenever `refreshKey` is bumped from the parent (happens
 * after every server-save / unsave).
 */

import React, { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useEscape } from '../../hooks/useEscape';
import axios from 'axios';
import { Archive, Hash, ChevronDown, ChevronRight, AlertTriangle, Check, Info } from 'lucide-react';
import { formatBytes, STORAGE_TIERS } from '@cipherline/shared';
import { apiUrl } from '../../utils/apiPath';
import { ClButton } from '../cl';
import { AppStorageList } from './AppStorageList';
import { isFlatStoragePlan, nearLimitMessage, overLimitMessage } from '../../utils/serverStorageCopy';
import { t, tx } from '../../i18n';

interface Props {
    serverId: string;
    token: string | null;
    /** Refresh trigger — bump when a server-save / unsave lands. */
    refreshKey?: number;
    /** Whether the current user can manage messages (unsave from settings). */
    canManage?: boolean;
}

interface QuotaInfo {
    used_bytes: number;
    limit_bytes: number;
    member_count: number;
    tier_label: string;
    /** 'flat25' = the server owner is on the Free plan (flat 100 MB);
     *  'ladder' = owner has Pro/trial (grows with members). Absent on an older
     *  API, which reads as the ladder. */
    storage_plan?: 'flat25' | 'ladder';
    /** The split of used_bytes (absent on an API older than 2026-10-05):
     *  server saves vs custom emojis, which share the one quota. */
    saves_bytes?: number;
    emoji_bytes?: number;
    emoji_count?: number;
    /** What in-chat apps hold; part of used_bytes (absent on an API without apps). */
    apps_bytes?: number;
}

interface ChannelStorageRow {
    channel_id: string;
    channel_name: string;
    kind: string;
    save_count: number;
    total_bytes: number;
    attachment_bytes: number;
    attachment_count: number;
}

export const ServerStoragePanel: React.FC<Props> = ({
    serverId,
    token,
    refreshKey = 0,
    canManage = false,
}) => {
    const [quota, setQuota] = useState<QuotaInfo | null>(null);
    const [channels, setChannels] = useState<ChannelStorageRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [expandedChannels, setExpandedChannels] = useState<Set<string>>(new Set());
    const [showTierPopover, setShowTierPopover] = useState(false);
    const tierBtnRef = useRef<HTMLSpanElement>(null);
    const tierPopoverRef = useRef<HTMLDivElement>(null);

    // Where the tier popover sits. It is portaled to <body> with fixed
    // positioning: inside the settings pane it was clipped by the scrolling
    // panel and painted under the pane's sticky header.
    const [tierPos, setTierPos] = useState<React.CSSProperties | null>(null);
    const placeTierPopover = useCallback(() => {
        const btn = tierBtnRef.current;
        if (!btn) return;
        const r = btn.getBoundingClientRect();
        const gap = 8, margin = 8, width = 288;
        const h = tierPopoverRef.current?.offsetHeight ?? 320;
        const left = Math.max(margin, Math.min(r.left, window.innerWidth - width - margin));
        // Prefer above the button (as before); flip below when there is no room.
        const above = r.top - gap - h >= margin;
        setTierPos(above
            ? { position: 'fixed', left, bottom: window.innerHeight - r.top + gap, width }
            : { position: 'fixed', left, top: Math.min(r.bottom + gap, window.innerHeight - h - margin), width });
    }, []);
    useLayoutEffect(() => {
        if (!showTierPopover) return;
        placeTierPopover();
        // Measure again once the popover has rendered at its real height.
        const raf = requestAnimationFrame(placeTierPopover);
        window.addEventListener('resize', placeTierPopover);
        window.addEventListener('scroll', placeTierPopover, true);
        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener('resize', placeTierPopover);
            window.removeEventListener('scroll', placeTierPopover, true);
        };
    }, [showTierPopover, placeTierPopover]);

    // Dismiss tier popover on outside click
    useEffect(() => {
        if (!showTierPopover) return;
        const handler = (e: MouseEvent) => {
            if (
                tierBtnRef.current && !tierBtnRef.current.contains(e.target as Node) &&
                tierPopoverRef.current && !tierPopoverRef.current.contains(e.target as Node)
            ) {
                setShowTierPopover(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [showTierPopover]);
    // Escape closes only the popover (top of the shared Escape stack), not the
    // settings window behind it.
    useEscape(() => setShowTierPopover(false), showTierPopover);

    const load = useCallback(async () => {
        if (!token || !serverId) return;
        setLoading(true);
        setError(null);
        try {
            const [quotaRes, channelsRes] = await Promise.all([
                axios.get(apiUrl`/servers/${serverId}/storage`, {
                    headers: { Authorization: `Bearer ${token}` },
                }),
                axios.get(apiUrl`/servers/${serverId}/storage/channels`, {
                    headers: { Authorization: `Bearer ${token}` },
                }),
            ]);
            setQuota(quotaRes.data);
            setChannels(channelsRes.data?.channels ?? []);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            setError(e?.response?.data?.message ?? t('Failed to load storage'));
        } finally {
            setLoading(false);
        }
    }, [serverId, token]);

    useEffect(() => { load(); }, [load, refreshKey]);

    const toggleChannel = (id: string) => {
        setExpandedChannels(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    if (loading && !quota) {
        return (
            <div className="space-y-3">
                <div className="h-3 w-40 bg-white/[0.06] rounded-full animate-pulse" />
                <div className="h-1.5 w-full bg-white/[0.06] rounded-full animate-pulse" />
            </div>
        );
    }

    if (error || !quota) {
        return <div className="text-[11px] text-red-400/70">{error ?? t('Storage unavailable')}</div>;
    }

    const pct = quota.limit_bytes > 0
        ? Math.min(100, (quota.used_bytes / quota.limit_bytes) * 100)
        : 0;
    const isFlat = isFlatStoragePlan(quota.storage_plan);
    const isNearLimit = pct >= 90;
    // Over (not just near) the limit: what happens next depends on the owner's
    // plan — a free owner's server is on the 60-day path to a trim.
    const isOverLimit = quota.limit_bytes > 0 && quota.used_bytes > quota.limit_bytes;
    const isOverHalf  = pct >= 50;

    const fillColor = isNearLimit
        ? 'bg-red-500'
        : isOverHalf
            ? 'bg-amber-400'
            : 'bg-cl-lume';

    return (
        <div className="space-y-4">
            {/* ── Overall quota bar ────────────────────────────────────────── */}
            <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                        <Archive size={11} className="text-amber-400/70" />
                        <span className="text-[10px] font-mono font-semibold uppercase tracking-widest text-cl-faint">
                            {t('Server Storage')}</span>
                    </div>
                    <span className="text-[11px] text-cl-muted font-mono tabular-nums">
                        {formatBytes(quota.used_bytes)} / {formatBytes(quota.limit_bytes)}
                    </span>
                </div>

                {/* Bar */}
                <div className="h-1.5 w-full bg-white/[0.06] rounded-full overflow-hidden">
                    <div
                        className={`h-full ${fillColor} transition-all duration-500`}
                        style={{ width: `${pct}%` }}
                    />
                </div>

                <div className="flex items-center justify-between text-[10px] text-cl-faint">
                    {/* Tier label — click to see the full tier ladder */}
                    <span className="relative">
                        <span ref={tierBtnRef}>
                        <ClButton
                            variant="ghost"
                            size="sm"
                            onClick={() => setShowTierPopover(p => !p)}
                            tooltip={t('Click to view all tiers')}
                        >
                            {tx('Tier: <span>{tier_label}</span>', { tier_label: quota.tier_label }, { span: (chunks) => <span className={`${showTierPopover ? 'text-cl-lume-text' : 'text-cl-muted'} transition-colors`}>{chunks}</span> })}
                            <Info size={10} className={`${showTierPopover ? 'text-cl-lume-text' : 'text-cl-faint'} transition-colors`} />
                        </ClButton>
                        </span>

                        {/* Tier ladder popover */}
                        {showTierPopover && createPortal(
                            <div
                                ref={tierPopoverRef}
                                role="dialog"
                                aria-label={t('Storage tiers')}
                                className="cl-tier-popover z-[1100] rounded-xl bg-cl-deep border border-cl-border/50 shadow-2xl overflow-hidden"
                                style={tierPos ?? { position: 'fixed', visibility: 'hidden', left: 0, top: 0, width: 288 }}
                            >
                                {/* Header */}
                                <div className="px-4 pt-3 pb-2 border-b border-cl-border/30">
                                    <p className="text-[11px] font-semibold text-cl-muted">{t('Storage Tiers')}</p>
                                    <p className="text-[10px] text-cl-faint mt-0.5">
                                        {(isFlat ? t('The server owner is on the Free plan, so this server has a flat 100 MB of saved storage. With Cipherline Ultra or Pro the owner\'s limit grows as the server gains members:') : t('Quota grows automatically as your server gains members.'))}
                                    </p>
                                </div>

                                {/* Tier rows */}
                                <div className="py-1">
                                    {STORAGE_TIERS.map((tier, i) => {
                                        // On the flat free quota no ladder tier applies.
                                        const isCurrent = !isFlat &&
                                            quota.member_count >= tier.minMembers &&
                                            quota.member_count <= tier.maxMembers;
                                        const isUnlocked = !isFlat && quota.member_count >= tier.minMembers;

                                        return (
                                            <div
                                                key={i}
                                                className={`flex items-center gap-3 px-4 py-2 ${
                                                    isCurrent
                                                        ? 'bg-cl-lume/10'
                                                        : ''
                                                }`}
                                            >
                                                {/* Check / dot */}
                                                <div className="w-4 shrink-0 flex justify-center">
                                                    {isCurrent ? (
                                                        <Check size={12} className="text-cl-lume-text" />
                                                    ) : (
                                                        <span className={`w-1.5 h-1.5 rounded-full ${isUnlocked ? 'bg-white/30' : 'bg-white/10'}`} />
                                                    )}
                                                </div>

                                                {/* Member range */}
                                                <span className={`flex-1 text-[11px] ${
                                                    isCurrent
                                                        ? 'text-white/80 font-medium'
                                                        : isUnlocked
                                                            ? 'text-cl-faint'
                                                            : 'text-cl-faint'
                                                }`}>
                                                    {tier.label}
                                                </span>

                                                {/* Quota */}
                                                <span className={`text-[11px] font-mono tabular-nums ${
                                                    isCurrent
                                                        ? 'text-cl-lume-text font-semibold'
                                                        : isUnlocked
                                                            ? 'text-cl-faint'
                                                            : 'text-cl-faint'
                                                }`}>
                                                    {formatBytes(tier.bytes)}
                                                </span>
                                            </div>
                                        );
                                    })}
                                </div>

                                {/* Footer: current member count */}
                                <div className="px-4 py-2.5 border-t border-cl-border/30 bg-white/[0.02]">
                                    <p className="text-[10px] text-cl-faint">
                                        {tx('{member_count2, plural, one {Your server has <span>{member_count}</span> member.} other {Your server has <span>{member_count}</span> members.}}', { member_count: quota.member_count.toLocaleString(), member_count2: quota.member_count }, { span: (chunks) => <span className="text-cl-muted font-semibold">{chunks}</span> })}</p>
                                </div>
                            </div>,
                            document.body,
                        )}
                    </span>
                    <span>{t('{pct}% used', { pct: Math.round(pct) })}</span>
                </div>

                {typeof quota.emoji_bytes === 'number' && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-cl-faint">
                        <span>
                            {tx('Saved messages <span>{bytes}</span>', { bytes: formatBytes(quota.saves_bytes ?? Math.max(0, quota.used_bytes - quota.emoji_bytes)) }, { span: (chunks) => <span className="text-cl-muted font-mono tabular-nums">{chunks}</span> })}
                        </span>
                        <span>
                            {tx('Custom emojis <span>{emoji_bytes}</span>', { emoji_bytes: formatBytes(quota.emoji_bytes) }, { span: (chunks) => <span className="text-cl-muted font-mono tabular-nums">{chunks}</span> })}
                            {typeof quota.emoji_count === 'number' && <> ({quota.emoji_count})</>}
                        </span>
                        {(quota.apps_bytes ?? 0) > 0 && (
                            <span>
                                {tx('Apps <span>{bytes}</span>', { bytes: formatBytes(quota.apps_bytes ?? 0) }, { span: (chunks) => <span className="text-cl-muted font-mono tabular-nums">{chunks}</span> })}
                            </span>
                        )}
                    </div>
                )}

                {isNearLimit && (
                    <div className="flex items-start gap-1.5 text-[11px] text-amber-400/80 leading-snug">
                        <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                        <span>{isOverLimit ? overLimitMessage(quota.storage_plan) : nearLimitMessage(quota.storage_plan)}</span>
                    </div>
                )}
            </div>

            {/* ── Per-app breakdown ─────────────────────────────────────────── */}
            {token && (quota.apps_bytes ?? 0) > 0 && (
                <AppStorageList serverId={serverId} token={token} refreshKey={refreshKey} />
            )}

            {/* ── Per-channel breakdown ─────────────────────────────────────── */}
            {channels.length > 0 && (
                <div className="space-y-1">
                    <p className="text-[10px] font-mono font-semibold uppercase tracking-widest text-cl-faint pb-1">
                        {t('By Channel')}</p>

                    {channels.map(ch => {
                        const expanded  = expandedChannels.has(ch.channel_id);
                        const chPct     = quota.limit_bytes > 0
                            ? Math.min(100, (ch.total_bytes / quota.limit_bytes) * 100)
                            : 0;
                        const msgBytes  = ch.total_bytes - ch.attachment_bytes;

                        return (
                            <div
                                key={ch.channel_id}
                                className="rounded-lg bg-white/[0.03] border border-cl-border/30 overflow-hidden"
                            >
                                {/* Row header */}
                                <ClButton
                                    variant="ghost"
                                    fullWidth
                                    onClick={() => toggleChannel(ch.channel_id)}
                                >
                                    {/* Channel icon */}
                                    <Hash size={13} className="text-cl-faint shrink-0" />

                                    {/* Name */}
                                    <span className="flex-1 text-[13px] text-white/80 font-medium truncate min-w-0 text-left">
                                        {ch.channel_name}
                                    </span>

                                    {/* Save count badge */}
                                    <span className="text-[10px] text-cl-faint tabular-nums shrink-0">
                                        {t('{save_count, plural, one {# save} other {# saves}}', { save_count: ch.save_count })}
                                    </span>

                                    {/* Byte total */}
                                    <span className="text-[11px] text-cl-muted font-mono tabular-nums shrink-0 w-16 text-right">
                                        {formatBytes(ch.total_bytes)}
                                    </span>

                                    {/* Expand chevron */}
                                    {expanded
                                        ? <ChevronDown size={13} className="text-cl-faint shrink-0" />
                                        : <ChevronRight size={13} className="text-cl-faint shrink-0" />
                                    }
                                </ClButton>

                                {/* Expanded detail */}
                                {expanded && (
                                    <div className="px-3 pb-3 pt-0 space-y-2 border-t border-cl-border/30">
                                        {/* Mini bar showing this channel's share of total quota */}
                                        <div className="h-1 w-full bg-white/[0.06] rounded-full overflow-hidden mt-2">
                                            <div
                                                className="h-full bg-amber-400/60 transition-all duration-300"
                                                style={{ width: `${chPct}%` }}
                                            />
                                        </div>

                                        {/* Message vs. attachment split */}
                                        <div className="grid grid-cols-2 gap-2">
                                            <div className="rounded-md bg-white/[0.03] px-2.5 py-2">
                                                <p className="text-[10px] text-cl-faint uppercase tracking-widest font-semibold">
                                                    {t('Messages')}</p>
                                                <p className="text-[13px] text-cl-muted font-mono tabular-nums mt-0.5">
                                                    {formatBytes(msgBytes)}
                                                </p>
                                                <p className="text-[10px] text-cl-faint mt-0.5">
                                                    {ch.save_count - ch.attachment_count} {' '}{t('text saves')}</p>
                                            </div>
                                            <div className="rounded-md bg-white/[0.03] px-2.5 py-2">
                                                <p className="text-[10px] text-cl-faint uppercase tracking-widest font-semibold">
                                                    {t('Attachments')}</p>
                                                <p className="text-[13px] text-cl-muted font-mono tabular-nums mt-0.5">
                                                    {formatBytes(ch.attachment_bytes)}
                                                </p>
                                                <p className="text-[10px] text-cl-faint mt-0.5">
                                                    {t('{attachment_count, plural, one {# file} other {# files}}', { attachment_count: ch.attachment_count })}
                                                </p>
                                            </div>
                                        </div>

                                        {canManage && (
                                            <p className="text-[10px] text-cl-faint leading-snug">
                                                {t('To free space, open the channel and right-click messages to remove server saves individually.')}</p>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            {channels.length === 0 && quota.used_bytes === 0 && (
                <div className="text-center py-4 text-[12px] text-cl-faint">
                    {t('No server saves yet. Right-click a channel message and choose "Server Save" to keep it permanently.')}</div>
            )}
        </div>
    );
};
