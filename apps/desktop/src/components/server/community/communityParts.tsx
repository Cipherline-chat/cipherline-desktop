import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { ChevronDown } from 'lucide-react';
import { ClMenu, ClMenuItem, ClMenuLabel } from '../../cl';
import { filterOptions, shouldSearch, toggleValue } from '../../cl/menuNav';
import { apiUrl } from '../../../utils/apiPath';
import { namesFrom, type ChannelLite, type Names, type RoleLite } from './automationsModel';
import { t } from '../../../i18n';

/** Small pieces shared by the Welcome & roles and Automations pages. Presentational + one read hook; tokens only. */

export interface ServerRef { server_id: string; name?: string }

/**
 * The server's roles and channels for the pickers (roles exclude nothing here; callers filter with `grantableRoles`).
 * A failed read keeps what was already loaded and reports `error`, so the page can say so inline with a Retry.
 */
// eslint-disable-next-line react-refresh/only-export-components -- a data hook shared by both pages, kept beside the pickers that use it
export function useRolesAndChannels(serverId: string, token: string | null, enabled = true) {
    const [roles, setRoles] = useState<RoleLite[] | null>(null);
    const [channels, setChannels] = useState<ChannelLite[] | null>(null);
    const [error, setError] = useState(false);
    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);
    const load = useCallback(async () => {
        if (!token || !enabled) return;
        const [r, c] = await Promise.allSettled([axios.get(apiUrl`/servers/${serverId}/roles`, auth), axios.get(apiUrl`/servers/${serverId}/channels`, auth)]);
        if (r.status === 'fulfilled' && Array.isArray(r.value.data)) setRoles(r.value.data as RoleLite[]);
        if (c.status === 'fulfilled' && Array.isArray(c.value.data)) setChannels(c.value.data as ChannelLite[]);
        setError(r.status === 'rejected' || c.status === 'rejected');
    }, [serverId, token, auth, enabled]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / server change
    useEffect(() => { void load(); }, [load]);
    const names: Names = useMemo(() => namesFrom(roles ?? [], channels ?? []), [roles, channels]);
    return { roles, channels, error, names, reload: load };
}

/** A pill that opens a checkbox list of roles (several picks). The menu is portaled by ClMenu so no scroll pane clips it. */
export const RolePicker: React.FC<{
    roles: RoleLite[]; value: string[]; onChange: (ids: string[]) => void; label: string; max?: number; disabled?: boolean; emptyHint?: string;
}> = ({ roles, value, onChange, label, max = 10, disabled, emptyHint = 'No roles can be handed out automatically yet.' }) => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const trigger = useRef<HTMLButtonElement>(null);
    const byId = new Map(roles.map(r => [r.role_id.toLowerCase(), r.name]));
    const shown = filterOptions(roles.map(r => ({ value: r.role_id, label: r.name })), query);
    const text = value.length === 0 ? t('No roles') : value.length <= 2 ? value.map(id => byId.get(id.toLowerCase()) ?? 'a deleted role').join(', ') : t('{count} roles', { count: value.length });
    return (
        <>
            <button ref={trigger} type="button" className={`mk-pill${value.length ? ' is-active' : ''}${open ? ' is-open' : ''}`} disabled={disabled}
                aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${text}`} onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-text">{text}</span>
                <ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={trigger} role="dialog" label={label} contentWidth={280}>
                <div className="mk-scroll">
                    <ClMenuLabel>{label}</ClMenuLabel>
                    {shouldSearch(roles.length) && (
                        <div className="mk-search"><input data-mk-item="" value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Find a role')} aria-label={t('Find a role')} /></div>
                    )}
                    {roles.length === 0 && <div className="mk-empty" role="status">{emptyHint}</div>}
                    {roles.length > 0 && shown.length === 0 && <div className="mk-empty" role="status">{t('No role matches.')}</div>}
                    {shown.map(o => (
                        <ClMenuItem key={o.value} role="menuitemcheckbox" check="box" checked={value.includes(o.value)}
                            onSelect={() => { if (value.includes(o.value) || value.length < max) onChange(toggleValue(value, o.value)); }}>{o.label}</ClMenuItem>
                    ))}
                </div>
                <div className="mk-menu-foot"><span className="mcm-foot-note">{t('Powerful roles are never listed.')}</span><button type="button" className="mk-link is-strong" data-mk-item="" onClick={() => setOpen(false)}>{t('Done')}</button></div>
            </ClMenu>
        </>
    );
};
