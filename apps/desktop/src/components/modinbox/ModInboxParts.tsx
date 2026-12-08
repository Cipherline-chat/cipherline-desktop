import React from 'react';
import { Inbox, Flag, Filter, UserPlus, Radar, Check, Settings, AlertTriangle, LifeBuoy, Mail, MailOpen, Trash2, Hand, Undo2, CheckCheck, X } from 'lucide-react';
import { EncryptedAvatar } from '../EncryptedAvatar';
import { FILTERS, initials, shortAge, type InboxCounts, type InboxFilter, type InboxItem } from './modInboxModel';
import { LEGEND, bulkTrashHint, type BulkPlan, type RowAction, type RowActionId } from './modInboxRows';
import { t } from '../../i18n';

const FILTER_ICON: Record<InboxFilter, React.ReactNode> = {
    all: <Inbox size={16} />, report: <Flag size={16} />, automod: <Filter size={16} />, join: <UserPlus size={16} />, safety: <Radar size={16} />, appeal: <LifeBuoy size={16} />, done: <Check size={16} />,
};

/**
 * The Inbox tab's filter rail. The title, the close button and Lock down live in the Moderation screen's header now (one of each for
 * both tabs), so the rail is the filters, Safety settings and the keyboard legend.
 */
export const FilterRail: React.FC<{
    filter: InboxFilter; counts: InboxCounts; onFilter: (f: InboxFilter) => void;
    showJoin: boolean; showAppeals?: boolean; onSafetySettings?: () => void;
}> = ({ filter, counts, onFilter, showJoin, showAppeals = false, onSafetySettings }) => (
    <nav className="mi-rail" aria-label={t('Inbox filters')}>
        {FILTERS.filter(f => (f.id !== 'join' || showJoin) && (f.id !== 'appeal' || showAppeals)).map(f => (
            <button
                key={f.id} type="button" className={`mi-f${filter === f.id ? ' is-on' : ''}`} aria-current={filter === f.id ? 'true' : undefined}
                onClick={() => onFilter(f.id)} title={f.label} aria-label={`${f.label}, ${counts[f.id]}`}
            >
                <span className="mi-f-ico" aria-hidden="true">{FILTER_ICON[f.id]}</span>
                <span className="mi-f-label">{f.label}</span>
                <span className="mi-f-n" data-zero={counts[f.id] === 0 ? '1' : undefined} aria-hidden="true">{counts[f.id]}</span>
            </button>
        ))}
        {onSafetySettings && <div className="mi-rail-sep" />}
        {onSafetySettings && (
            <button type="button" className="mi-f" onClick={onSafetySettings} title={t('Safety settings')}>
                <span className="mi-f-ico" aria-hidden="true"><Settings size={16} /></span><span className="mi-f-label">{t('Safety settings')}</span>
            </button>
        )}
        <div className="mi-legend" aria-label={t('Keyboard shortcuts')}>
            {LEGEND.map(l => (
                <span key={l.label}>{l.keys.map(k => <kbd key={k}>{k}</kbd>)} {l.label}</span>
            ))}
        </div>
    </nav>
);

/** A member's avatar when we know them, else their initials / a kind icon. */
export const ItemAvatar: React.FC<{ item: InboxItem; token: string | null; avatarOf: (id: string | null) => string | null; large?: boolean }> = ({ item, token, avatarOf, large }) => {
    const cls = `mi-av${large ? ' is-lg' : ''}`;
    if (item.memberId) {
        return (
            <span className={cls} aria-hidden="true">
                <EncryptedAvatar attachmentId={avatarOf(item.memberId)} token={token} userId={item.memberId} disableClickProfile bypassFriendGate className="w-full h-full object-cover" fallbackSize={large ? 22 : 18} />
            </span>
        );
    }
    return (
        <span className={cls} aria-hidden="true">
            {item.kind === 'join' ? <UserPlus size={large ? 20 : 16} /> : item.kind === 'safety' ? <AlertTriangle size={large ? 20 : 16} /> : item.kind === 'automod' ? <Filter size={large ? 20 : 16} /> : <span>{initials(item.memberName)}</span>}
        </span>
    );
};

/** The kit checkbox's tick (components/cl/ClCheckbox), and a dash for "some are checked". */
const CHK = 'M2.5 7.5 L5.5 10.5 L11.5 3.5';
const DASH = 'M3.5 7 L10.5 7';

/**
 * The kit checkbox (`.cl-kit .clc`, the same markup and look as ClCheckbox) with what a list row needs and ClCheckbox does not take:
 * an accessible name, its own tab stop, a mixed state. Kept here rather than editing the kit (the website builds from components/cl).
 */
export const RowCheck: React.FC<{ checked: boolean | 'mixed'; label: string; onToggle: (range: boolean) => void; className?: string; tabIndex?: number; title?: string }> = ({ checked, label, onToggle, className, tabIndex = -1, title }) => (
    <span className="cl-kit" style={{ display: 'contents' }}>
        <button
            type="button" role="checkbox" aria-checked={checked} aria-label={label} tabIndex={tabIndex} title={title}
            className={['clc', checked ? 'on' : '', className ?? ''].filter(Boolean).join(' ')}
            onClick={(e) => { e.stopPropagation(); onToggle(e.shiftKey); }}
        >
            <span className="cwrap"><span className="csh" /><span className="cbox"><svg width="13" height="13" viewBox="0 0 14 14"><path className="chk" d={checked === 'mixed' ? DASH : CHK} /></svg></span></span>
        </button>
    </span>
);

const ACT_ICON: Record<RowActionId, React.ReactNode> = {
    read: <MailOpen aria-hidden="true" />, unread: <Mail aria-hidden="true" />, claim: <Hand aria-hidden="true" />, trash: <Trash2 aria-hidden="true" />, reopen: <Undo2 aria-hidden="true" />,
};
const ACT_KEY: Partial<Record<RowActionId, string>> = { read: 'Shift+I', unread: 'Shift+U', trash: '#' };
/** "Delete: moves it to Done (#)". */
const actTitle = (a: RowAction): string =>
    `${a.label}${a.hint ? `: ${a.hint.charAt(0).toLowerCase()}${a.hint.slice(1)}` : ''}${ACT_KEY[a.id] ? ` (${ACT_KEY[a.id]})` : ''}`;

/**
 * One inbox row, email style (INBOX-EMAIL-SPEC rules 1, 4, 5). Calm at rest: avatar, title, age, a line, the kind tag; an unread
 * item adds a bold title and an aqua dot in the margin. On hover or keyboard focus the avatar turns into a checkbox and a small
 * toolbar shows on the right (read / unread, claim, Delete); while anything is checked every row shows its checkbox.
 *
 * The row itself stays ONE button (the list's roving tab stop, SPEC 2.8); the checkbox and the toolbar are its siblings, never
 * nested in it. Only the selected row's toolbar is in the Tab order; checkboxes are reached with X.
 */
export const ListRow: React.FC<{
    item: InboxItem; selected: boolean; unread: boolean; checked: boolean; selectable: boolean; token: string | null;
    avatarOf: (id: string | null) => string | null; now: number; actions: readonly RowAction[]; busy?: boolean;
    onSelect: () => void; onCheck: (range: boolean) => void; onAction: (a: RowActionId) => void;
    rowRef?: (el: HTMLButtonElement | null) => void;
}> = ({ item, selected, unread, checked, selectable, token, avatarOf, now, actions, busy, onSelect, onCheck, onAction, rowRef }) => (
    <li className={`mi-item${selected ? ' is-selected' : ''}${unread ? ' is-unread' : ''}${checked ? ' is-checked' : ''}${selectable ? ' is-selectable' : ''}`} data-key={item.key}>
        <button
            type="button" aria-current={selected ? 'true' : undefined} tabIndex={selected ? 0 : -1} ref={rowRef}
            className={`mi-row${selected ? ' is-selected' : ''}`} onClick={onSelect} data-key={item.key}
        >
            <ItemAvatar item={item} token={token} avatarOf={avatarOf} />
            <span className="mi-row-body">
                <span className="mi-row-top">
                    <span className="mi-row-title">{unread && <span className="mi-sr">{t('Unread:')}{' '}</span>}{item.title}</span>
                    <span className="mi-row-age">{shortAge(item.at, now)}</span>
                </span>
                <span className="mi-row-sub">{item.sub}</span>
                <span className="mi-row-tags">
                    <span className={`mi-tag is-${item.tag.tone}`}>{item.tag.label}</span>
                    {item.claimedBy && <span className="mi-tag is-claim">{t('{claimedBy} is on it', { claimedBy: item.claimedBy })}</span>}
                    {item.done && <span className="mi-tag is-done">{(item.src.kind === 'report' && item.src.report.status === 'resolved' ? t('Resolved') : t('Dismissed'))}</span>}
                </span>
            </span>
        </button>
        {unread && <span className="mi-dot" aria-hidden="true" />}
        {selectable && <RowCheck checked={checked} label={t('Select {itemTitle}', { itemTitle: item.title })} onToggle={onCheck} className="mi-check" title={t('Select (X)')} />}
        {actions.length > 0 && (
            <span className="mi-acts" role="group" aria-label={t('Actions for {itemTitle}', { itemTitle: item.title })}>
                {actions.map(a => (
                    <button
                        key={a.id} type="button" tabIndex={selected ? 0 : -1} aria-label={a.label} title={actTitle(a)}
                        className={`msgbar-btn mi-act${a.danger ? ' danger' : ''}${a.pressed ? ' on' : ''}`}
                        disabled={busy && (a.id === 'claim' || a.id === 'reopen')} onClick={(e) => { e.stopPropagation(); onAction(a.id); }}
                    >
                        {ACT_ICON[a.id]}
                    </button>
                ))}
            </span>
        )}
    </li>
);

/**
 * Above the list: "3 unread" and Mark all read at rest; the bulk bar while anything is checked (rule 5); progress while a big
 * Delete is being paced. Not shown in Done (nothing there is read or unread).
 */
export const ListHead: React.FC<{
    unread: number; total: number; checkedCount: number; plan: BulkPlan | null; progress: { done: number; total: number } | null;
    onMarkAllRead: () => void; onCheckAll: () => void; onClearChecks: () => void;
    onBulkRead: () => void; onBulkUnread: () => void; onBulkTrash: () => void;
}> = ({ unread, total, checkedCount, plan, progress, onMarkAllRead, onCheckAll, onClearChecks, onBulkRead, onBulkUnread, onBulkTrash }) => {
    if (progress) {
        return (
            <div className="mi-lhead" role="status">
                <span className="mi-lhead-n">{t('Marking done… {done} of {total}', { done: progress.done, total: progress.total })}</span>
            </div>
        );
    }
    if (checkedCount > 0 && plan) {
        const all = checkedCount >= total;
        return (
            <div className="mi-lhead is-bulk" role="toolbar" aria-label={t('Selected items')}>
                <RowCheck
                    checked={all ? true : 'mixed'} label={all ? t('Clear selection') : t('Select all')} title={all ? t('Clear selection') : t('Select all')}
                    onToggle={() => (all ? onClearChecks() : onCheckAll())} className="mi-check-all" tabIndex={0}
                />
                <span className="mi-lhead-n" aria-live="polite">{t('{checkedCount} selected', { checkedCount })}</span>
                <span className="mi-lhead-spacer" />
                <button type="button" className="msgbar-btn" aria-label={t('Mark as read')} title={t('Mark as read (Shift+I)')} disabled={!plan.anyUnread} onClick={onBulkRead}><MailOpen aria-hidden="true" /></button>
                <button type="button" className="msgbar-btn" aria-label={t('Mark as unread')} title={t('Mark as unread (Shift+U)')} disabled={!plan.anyRead} onClick={onBulkUnread}><Mail aria-hidden="true" /></button>
                {plan.trash.length > 0 && (
                    <button type="button" className="msgbar-btn danger" aria-label={t('Delete {count}', { count: plan.trash.length })} title={`${bulkTrashHint(plan)} (#)`} onClick={onBulkTrash}><Trash2 aria-hidden="true" /></button>
                )}
                <span className="mi-lhead-sep" aria-hidden="true" />
                <button type="button" className="msgbar-btn" aria-label={t('Clear selection')} title={t('Clear selection (Esc)')} onClick={onClearChecks}><X aria-hidden="true" /></button>
            </div>
        );
    }
    return (
        <div className="mi-lhead">
            <span className={`mi-lhead-n${unread ? '' : ' is-zero'}`}>{(unread ? t('{unread} unread', { unread }) : t('All read'))}</span>
            <span className="mi-lhead-spacer" />
            {unread > 0 && (
                <button type="button" className="mi-btn is-sm is-quiet mi-lhead-btn" onClick={onMarkAllRead} title={t('Mark everything in this list as read')}>
                    <CheckCheck size={14} aria-hidden="true" /> {' '}{t('Mark all read')}</button>
            )}
        </div>
    );
};

export const SkeletonRows: React.FC = () => (
    <ul className="mi-skel" role="status" aria-label={t('Loading the inbox')}>
        {[0, 1, 2, 3, 4].map(i => (
            <li key={i}><span className="mi-skel-av" /><span className="mi-skel-lines"><span /><span /></span></li>
        ))}
    </ul>
);
