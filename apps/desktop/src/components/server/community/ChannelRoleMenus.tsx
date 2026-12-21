import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Tag } from 'lucide-react';
import { useToast } from '../../../contexts/ToastContext';
import { RoleMenuView } from './RoleMenuViews';
import { menusForChannel, type MemberMenu } from './roleMenuModel';
import { claimRoleMenuOption, fetchMemberMenus } from './roleMenuClaim';
import '../../../styles/mod-build3b.css';
import { t } from '../../../i18n';

/** What the member chose per channel this session (true = open). Absent = nobody chose yet: the strip opens while any menu in it has nothing picked, and tucks itself away once every menu has one. */
const chosen = new Map<string, boolean>();
const MAX_CHIPS = 3;

/** The labels of the roles this member holds through these menus, in menu order. */
const heldLabels = (menus: MemberMenu[]): string[] => menus.flatMap(m => m.menu.options
    .filter(o => !!m.options?.find(x => x.role_id.toLowerCase() === o.role_id.toLowerCase())?.held_by_me)
    .map(o => o.label || t('Unnamed')));

/**
 * The role menus a moderator placed in this channel, shown above the messages for every member who can see the channel. A click asks the server to
 * toggle that role by the menu's mode (the server decides, and says why when it refuses); the answer is read back so the buttons show what you hold now.
 * Renders nothing when the channel has no menu or the server has not switched menus on. Reads are the cheap member read; a failed read says nothing.
 */
export const ChannelRoleMenus: React.FC<{ serverId: string; channelId: string; token: string | null; roleName?: (roleId: string) => string | undefined }> = ({ serverId, channelId, token, roleName }) => {
    const toast = useToast();
    const [menus, setMenus] = useState<MemberMenu[]>([]);
    const [busy, setBusy] = useState<string | null>(null);
    const [open, setOpen] = useState(() => chosen.get(channelId) ?? false);
    // The first read of a channel decides the starting state (open to choose, closed once chosen); a later read after a click never moves it.
    const decided = useRef<string | null>(null);
    const bodyId = useId();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the open state is per channel and remembered for the session
    useEffect(() => { decided.current = null; setOpen(chosen.get(channelId) ?? false); }, [channelId]);

    const load = useCallback(async (live: () => boolean = () => true) => {
        if (!token) return;
        const all = await fetchMemberMenus(serverId, token);
        if (!live()) return;
        const here = all ? menusForChannel(all, channelId) as MemberMenu[] : [];
        setMenus(here);
        if (decided.current !== channelId) {
            decided.current = channelId;
            // Open while ANY menu here has nothing picked: a role from one menu (often handed out by the join questions) used to tuck the whole
            // strip away, so a newcomer sent to "choose your pings" landed on a channel that looked empty.
            if (!chosen.has(channelId)) setOpen(here.some(m => heldLabels([m]).length === 0));
        }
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
    const toggle = () => { setOpen(o => { chosen.set(channelId, !o); return !o; }); };
    const held = heldLabels(menus);
    return (
        <section className={`mcm-chanmenus${open ? ' is-open' : ''}`} aria-label={t('Role menus')} data-testid="channel-role-menus">
            <button type="button" className="mcm-chanmenus-toggle" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
                <Tag size={14} aria-hidden="true" className="mcm-chanmenus-icon" />
                <span className="mcm-chanmenus-title">{t('Your roles')}</span>
                {held.length > 0 ? (
                    <>
                        <span className="mcm-chanmenus-badge" aria-label={t('{count} picked', { count: held.length })}>{held.length}</span>
                        <span className="mcm-chanmenus-chips" aria-hidden="true">
                            {held.slice(0, MAX_CHIPS).map((l, i) => <span key={i} className="mcm-chanmenus-chip">{l}</span>)}
                            {held.length > MAX_CHIPS && <span className="mcm-chanmenus-more">+{held.length - MAX_CHIPS}</span>}
                        </span>
                    </>
                ) : <span className="mcm-chanmenus-hint">{t('Pick yours')}</span>}
                <ChevronDown size={16} aria-hidden="true" className="mcm-chanmenus-chev" style={{ transform: open ? 'rotate(180deg)' : undefined }} />
            </button>
            {open && (
                <div className="mcm-chanmenus-body" id={bodyId}>
                    {menus.map(m => <RoleMenuView key={m.id} menu={m} busy={busy} onPick={rid => void pick(m, rid)} testId="channel-role-menu" flat />)}
                </div>
            )}
        </section>
    );
};

export default ChannelRoleMenus;
