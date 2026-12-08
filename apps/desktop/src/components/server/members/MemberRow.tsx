import React from 'react';
import { Check, Crown, Minus, MoreHorizontal, Shield, Sparkles } from 'lucide-react';
import { EncryptedAvatar } from '../../EncryptedAvatar';
import { StatusDot } from '../../StatusIcon';
import { useMemberRoleIds } from '../roles/memberRoleMutation';
import { memberRoleChips } from '../roles/memberRoleChips';
import { roleSwatchBackground } from '../../../utils/roleStyle';
import { formatDateTime } from '../../../utils/a11y/timeFormat';
import type { RosterMember, RosterRole } from '../../../utils/serverRosterCache';
import type { UserStatus } from '../../../utils/userStatusModel';
import { displayName, handleOf, joinedAgo, joinedMs, timeLeft, timedOutUntil } from './memberListModel';
import { t } from '../../../i18n';

export interface MemberRowProps {
    m: RosterMember;
    serverId: string;
    roles: readonly RosterRole[] | undefined;
    token: string | null;
    status: UserStatus;
    onMobile: boolean;
    now: number;
    rowId: string;
    selectable: boolean;
    showCheck: boolean;
    selected: boolean;
    focused: boolean;
    isOwnerRow: boolean;
    isSelf: boolean;
    isPro: boolean;
    /** The viewer may open the role picker for this member. */
    canRoles: boolean;
    menuOpen: boolean;
    rolesOpen: boolean;
    onRowClick: (m: RosterMember, e: React.MouseEvent<HTMLDivElement>) => void;
    onCheck: (m: RosterMember, e: React.MouseEvent<HTMLButtonElement>) => void;
    onMenu: (m: RosterMember, el: HTMLButtonElement) => void;
    onRoles: (m: RosterMember, el: HTMLButtonElement) => void;
}

const sinceYear = (since: string | null | undefined): string | null => {
    if (!since) return null;
    const y = since.slice(0, 4);
    return /^\d{4}$/.test(y) ? y : null;
};

/** One member: a fixed 56 px row (the list is virtualized on that height). */
export const MemberRow = React.memo(function MemberRow(p: MemberRowProps) {
    const { m } = p;
    const roleIds = useMemberRoleIds(p.serverId, m.user_id, m.role_ids);
    const { shown, more } = memberRoleChips(p.roles, roleIds, 2);
    const name = displayName(m);
    const joined = joinedMs(m);
    const tUntil = timedOutUntil(m, p.now);
    const since = sinceYear(m.member_since);
    const chips = shown.length > 0 ? (
        <>
            {shown.map(r => {
                const sw = roleSwatchBackground(r);
                return (
                    <span key={r.role_id} className="smp-role" title={r.name}>
                        <span className="smp-role-dot" aria-hidden="true" style={{ background: sw ?? 'var(--cl-faint)' }} />
                        <span className="smp-role-name">{r.name}</span>
                    </span>
                );
            })}
            {more > 0 && <span className="smp-role-more">+{more}</span>}
        </>
    ) : null;

    return (
        <div
            id={p.rowId}
            role="row"
            aria-selected={p.showCheck ? p.selected : undefined}
            data-member-row={m.user_id}
            className={`smp-row${p.selected ? ' is-selected' : ''}${p.focused ? ' is-focused' : ''}`}
            onClick={e => p.onRowClick(m, e)}
        >
            <div className="smp-cell-check" role="gridcell">
                {p.showCheck && (
                    <button
                        type="button"
                        tabIndex={-1}
                        className={`smp-check${p.selected ? ' on' : ''}`}
                        role="checkbox"
                        aria-checked={p.selected}
                        aria-label={t('Select {name}', { name })}
                        disabled={!p.selectable}
                        title={p.selectable ? undefined : p.isSelf ? t('That is you') : t('The owner cannot be moderated')}
                        onClick={e => { e.stopPropagation(); p.onCheck(m, e); }}
                    >
                        {p.selected && <Check size={12} strokeWidth={3.4} />}
                    </button>
                )}
            </div>
            <div className="smp-who" role="gridcell">
                <span className="smp-av">
                    <EncryptedAvatar attachmentId={m.avatar_url} token={p.token} userId={m.user_id} bypassFriendGate disableClickProfile fallbackSize={15} className="w-[34px] h-[34px]" />
                    <span className="smp-av-dot"><StatusDot status={p.status} size={10} onMobile={p.onMobile} /></span>
                </span>
                <span className="smp-names">
                    <span className="smp-line1">
                        <span className="smp-name">{name}</span>
                        {p.isOwnerRow && <span className="smp-tag owner"><Crown size={10} aria-hidden="true" />{t('Owner')}</span>}
                        {p.isSelf && <span className="smp-tag you">{t('You')}</span>}
                        {tUntil !== null && (
                            <span className="smp-tag timeout" title={t('Timed out until {tUntil}', { tUntil: formatDateTime(tUntil, undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) })}>
                                {t('Timed out · {tUntil}', { tUntil: timeLeft(tUntil, p.now) })}
                            </span>
                        )}
                        {p.isPro && <span className="smp-tag pro"><Sparkles size={10} aria-hidden="true" />Pro</span>}
                    </span>
                    <span className="smp-line2">
                        <span className="smp-handle">{m.nickname ? handleOf(m) : `@${handleOf(m)}`}</span>
                        {since && <><span className="smp-sep" aria-hidden="true">·</span><span className="smp-tag imported" title={t('Kept their Discord join date ({member_since}) when this server was imported', { member_since: m.member_since })}>{t('On Discord since {since}', { since })}</span></>}
                        {chips && <span className="smp-name-roles">{chips}</span>}
                    </span>
                </span>
            </div>
            <div className="smp-cell-roles" role="gridcell">
                {chips ?? <span className="smp-none">{t('No roles')}</span>}
            </div>
            <div className="smp-cell-joined" role="gridcell" title={joined ? t('Joined {joined}', { joined: formatDateTime(joined, undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }) : undefined}>
                {joinedAgo(joined, p.now)}
            </div>
            <div className="smp-cell-act" role="gridcell">
                {p.canRoles && (
                    <button type="button" tabIndex={-1} className={`smp-icobtn is-quiet${p.rolesOpen ? ' is-open' : ''}`} aria-label={t('Roles for {name}', { name })} title={t('Add or remove roles')}
                        onClick={e => { e.stopPropagation(); p.onRoles(m, e.currentTarget); }}>
                        <Shield size={16} />
                    </button>
                )}
                <button type="button" tabIndex={-1} className={`smp-icobtn${p.menuOpen ? ' is-open' : ''}`} aria-label={t('More for {name}', { name })} aria-haspopup="menu" aria-expanded={p.menuOpen} title={t('Profile, nickname, moderation')}
                    onClick={e => { e.stopPropagation(); p.onMenu(m, e.currentTarget); }}>
                    <MoreHorizontal size={17} />
                </button>
            </div>
        </div>
    );
});

/** The header checkbox: off, some (a dash) or all. */
export const HeaderCheck: React.FC<{ state: 'none' | 'some' | 'all'; disabled?: boolean; onToggle: () => void; label: string }> = ({ state, disabled, onToggle, label }) => (
    <button
        type="button"
        className={`smp-check${state === 'all' ? ' on' : state === 'some' ? ' mixed' : ''}`}
        role="checkbox"
        aria-checked={state === 'all' ? true : state === 'some' ? 'mixed' : false}
        aria-label={label}
        disabled={disabled}
        onClick={onToggle}
    >
        {state === 'all' && <Check size={12} strokeWidth={3.4} />}
        {state === 'some' && <Minus size={12} strokeWidth={3.4} />}
    </button>
);
