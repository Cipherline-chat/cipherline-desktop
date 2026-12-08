import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useToast } from '../../../contexts/ToastContext';
import { RoleMenuView } from './RoleMenuViews';
import { menusForChannel, type MemberMenu } from './roleMenuModel';
import { claimRoleMenuOption, fetchMemberMenus } from './roleMenuClaim';
import '../../../styles/mod-build3b.css';
import { t } from '../../../i18n';

const collapsed = new Set<string>();

/**
 * The role menus a moderator placed in this channel, shown above the messages for every member who can see the channel. A click asks the server to
 * toggle that role by the menu's mode (the server decides, and says why when it refuses); the answer is read back so the buttons show what you hold now.
 * Renders nothing when the channel has no menu or the server has not switched menus on. Reads are the cheap member read; a failed read says nothing.
 */
export const ChannelRoleMenus: React.FC<{ serverId: string; channelId: string; token: string | null; roleName?: (roleId: string) => string | undefined }> = ({ serverId, channelId, token, roleName }) => {
    const toast = useToast();
    const [menus, setMenus] = useState<MemberMenu[]>([]);
    const [busy, setBusy] = useState<string | null>(null);
    const [open, setOpen] = useState(() => !collapsed.has(channelId));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the open state is per channel and remembered for the session
    useEffect(() => { setOpen(!collapsed.has(channelId)); }, [channelId]);

    const load = useCallback(async (live: () => boolean = () => true) => {
        if (!token) return;
        const all = await fetchMemberMenus(serverId, token);
        if (!live()) return;
        setMenus(all ? menusForChannel(all, channelId) as MemberMenu[] : []);
    }, [serverId, channelId, token]);
    useEffect(() => {
        let alive = true;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- a new channel starts from nothing
        setMenus([]);
        void load(() => alive);
        return () => { alive = false; };
    }, [load]);

    const pick = async (menu: MemberMenu, roleId: string) => {
        if (busy || !token) return;
        setBusy(roleId);
        const r = await claimRoleMenuOption(serverId, token, menu, roleId, roleName);
        toast.push(r.kind === 'error' ? { kind: 'error', message: r.text } : { kind: r.ok ? 'success' : 'info', message: r.text });
        setBusy(null);
        void load();
    };

    if (menus.length === 0) return null;
    const toggle = () => { setOpen(o => { if (o) collapsed.add(channelId); else collapsed.delete(channelId); return !o; }); };
    return (
        <section className="mcm-chanmenus" aria-label={t('Role menus')} data-testid="channel-role-menus">
            <button type="button" className="mk-link mcm-chanmenus-toggle" aria-expanded={open} onClick={toggle}>
                <ChevronDown size={14} aria-hidden="true" style={{ transform: open ? undefined : 'rotate(-90deg)' }} /> {' '}{t('Pick your roles ({count})', { count: menus.length })}</button>
            {open && (
                <div className="mcm-chanmenus-body">
                    {menus.map(m => <RoleMenuView key={m.id} menu={m} busy={busy} onPick={rid => void pick(m, rid)} testId="channel-role-menu" />)}
                </div>
            )}
        </section>
    );
};

export default ChannelRoleMenus;
