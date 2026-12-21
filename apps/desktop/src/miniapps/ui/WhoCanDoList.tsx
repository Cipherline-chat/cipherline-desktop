/**
 * "What people can do in <App>" (contract §5.5, owner 2026-12-15: "a clear view of who can do what"). One row each for
 * Use, Manage and every action the app declares, with the roles and members who hold it as chips. Change opens the row
 * for editing: remove a chip, or add a role or member. Every edit goes into the SAME draft as the Advanced editor below
 * (so the same guard refuses what the caller may not change, with the same words) and is saved by the dialog's Save.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Check, Pencil, X } from 'lucide-react';
import { ClButton, ClSelect, type ClSelectOption } from '../../components/cl';
import type { PermRole } from '../../components/server/channelPerms/effectivePermissions';
import type { WhoMember, WhoRow } from './whoCanDo';
import { t } from '../../i18n';

export type WhoSubject = { kind: 'role'; roleId: string } | { kind: 'member'; userId: string };

interface Props {
    rows: readonly WhoRow[];
    /** Roles that may be picked (no Administrator roles: they hold everything anyway). */
    roles: readonly PermRole[];
    everyoneRoleId: string | null;
    members: readonly WhoMember[];
    colors: ReadonlyMap<string, string | null>;
    /** Null = read-only (Overview, or someone who may not change these). */
    onChange: null | ((row: WhoRow, subject: WhoSubject, give: boolean) => void);
    /** Overview: one line per row, no Change buttons. */
    compact?: boolean;
    /** Scroll to this row and open it (`ui.openPermissions { action }`). */
    focusAction?: string | null;
}

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

export const WhoCanDoList: React.FC<Props> = ({ rows, roles, everyoneRoleId, members, colors, onChange, compact, focusAction }) => {
    const [open, setOpen] = useState<string | null>(focusAction ?? null);
    // A new `ui.openPermissions { action }` opens that row (state follows the prop, React's "adjust during render").
    const [seenFocus, setSeenFocus] = useState(focusAction ?? null);
    if ((focusAction ?? null) !== seenFocus) {
        setSeenFocus(focusAction ?? null);
        if (focusAction) setOpen(focusAction);
    }
    const listRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!focusAction) return;
        const el = listRef.current?.querySelector(`[data-action="${CSS.escape(focusAction)}"]`);
        el?.scrollIntoView({ block: 'center' });
    }, [focusAction]);

    return (
        <div className={compact ? 'mapp-who mapp-who--compact' : 'mapp-who'} ref={listRef} data-testid="mapp-who">
            {rows.map(row => (
                <WhoRowView key={row.action} row={row} roles={roles} everyoneRoleId={everyoneRoleId} members={members} colors={colors}
                    compact={!!compact} editing={open === row.action} onToggle={() => setOpen(o => (o === row.action ? null : row.action))}
                    onChange={onChange} />
            ))}
        </div>
    );
};

const WhoRowView: React.FC<{
    row: WhoRow; roles: readonly PermRole[]; everyoneRoleId: string | null; members: readonly WhoMember[];
    colors: ReadonlyMap<string, string | null>; compact: boolean; editing: boolean; onToggle: () => void;
    onChange: Props['onChange'];
}> = ({ row, roles, everyoneRoleId, members, colors, compact, editing, onToggle, onChange }) => {
    const canEdit = !!onChange && !compact;
    const nobody = !row.everyone && row.roles.length === 0 && row.members.length === 0;
    const exceptions = row.everyone && (row.roles.length > 0 || row.members.length > 0);
    const chipRole = (r: PermRole) => {
        const c = colors.get(r.role_id) ?? null;
        return (
            <span key={r.role_id} className={row.everyone ? 'mapp-who-chip is-except' : 'mapp-who-chip'} data-testid="mapp-who-chip">
                <span className="mapp-who-dot" style={c ? { background: c } : undefined} aria-hidden="true" />
                <span className="mapp-who-chip-name">{r.name}</span>
                {canEdit && editing && (
                    <button type="button" className="mapp-who-x" aria-label={row.everyone ? t('Give it back to {name}', { name: r.name }) : t('Remove {name}', { name: r.name })}
                        onClick={() => onChange!(row, { kind: 'role', roleId: r.role_id }, row.everyone)}><X size={11} aria-hidden="true" /></button>
                )}
            </span>
        );
    };
    const chipMember = (m: WhoMember) => (
        <span key={m.user_id} className={row.everyone ? 'mapp-who-chip is-member is-except' : 'mapp-who-chip is-member'} data-testid="mapp-who-chip">
            <span className="mapp-who-chip-name">@{m.name}</span>
            {canEdit && editing && (
                <button type="button" className="mapp-who-x" aria-label={row.everyone ? t('Give it back to {name}', { name: m.name }) : t('Remove {name}', { name: m.name })}
                    onClick={() => onChange!(row, { kind: 'member', userId: m.user_id }, row.everyone)}><X size={11} aria-hidden="true" /></button>
            )}
        </span>
    );

    // What "Add" offers: without @everyone, who does not hold it yet (and @everyone itself); with it, who to take it from.
    const listedRoles = new Set(row.roles.map(r => r.role_id));
    const listedMembers = new Set(row.members.map(m => m.user_id));
    const addOptions: ClSelectOption<string>[] = canEdit && editing ? [
        ...(!row.everyone && everyoneRoleId ? [{ value: `role:${everyoneRoleId}`, label: t('@everyone') }] : []),
        ...roles.filter(r => !r.is_everyone && !listedRoles.has(r.role_id)).map(r => ({ value: `role:${r.role_id}`, label: r.name })),
        ...members.filter(m => !listedMembers.has(m.user_id)).slice(0, 500).map(m => ({ value: `member:${m.user_id}`, label: `@${m.name}` })),
    ] : [];
    const add = (v: string) => {
        if (!onChange || !v) return;
        const [kind, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
        onChange(row, kind === 'role' ? { kind: 'role', roleId: id } : { kind: 'member', userId: id }, !row.everyone);
    };
    const labelOf = (o: ClSelectOption<string>) => (typeof o.label === 'string' ? o.label : '');

    return (
        <div className={editing ? 'mapp-who-row is-open' : 'mapp-who-row'} data-action={row.action}>
            <div className="mapp-who-text">
                <div className="mapp-who-label">{row.label}</div>
                {!compact && row.description && <div className="app-card-sub">{row.description}</div>}
            </div>
            <div className="mapp-who-chips" aria-label={t('Who can: {what}', { what: row.label })}>
                {row.everyone && (
                    <span className="mapp-who-chip is-everyone" data-testid="mapp-who-chip">
                        <span className="mapp-who-chip-name">{t('@everyone')}</span>
                        {canEdit && editing && everyoneRoleId && (
                            <button type="button" className="mapp-who-x" aria-label={t('Remove {name}', { name: t('@everyone') })}
                                onClick={() => onChange!(row, { kind: 'role', roleId: everyoneRoleId }, false)}><X size={11} aria-hidden="true" /></button>
                        )}
                    </span>
                )}
                {exceptions && <span className="mapp-who-except">{t('except')}</span>}
                {row.roles.map(chipRole)}
                {row.members.map(chipMember)}
                {nobody && <span className="mapp-who-none">{t('Only the owner and Administrators')}</span>}
                {canEdit && editing && addOptions.length > 0 && (
                    <span className="mapp-who-add">
                        <ClSelect<string>
                            ariaLabel={row.everyone ? t('Take it from a role or member') : t('Add a role or member')}
                            placeholder={row.everyone ? t('Except…') : t('Add…')}
                            options={addOptions} value={'' as string} onChange={add}
                            search={{ filter: (opts, q) => opts.filter(o => fold(labelOf(o)).includes(fold(q))), placeholder: t('Search roles and members') }}
                        />
                    </span>
                )}
            </div>
            {canEdit && (
                <ClButton size="sm" variant="ghost" onClick={onToggle} className="mapp-who-change" ariaPressed={editing}>
                    {editing ? <><Check size={13} aria-hidden="true" /> {t('Done')}</> : <><Pencil size={12} aria-hidden="true" /> {t('Change')}</>}
                </ClButton>
            )}
        </div>
    );
};
