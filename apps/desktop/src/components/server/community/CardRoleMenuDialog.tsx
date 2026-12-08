import React, { useCallback, useEffect, useState } from 'react';
import { Tags } from 'lucide-react';
import { ClButton, ClModal } from '../../cl';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from '../../dialog/DialogFrame';
import { useToast } from '../../../contexts/ToastContext';
import { RoleMenuView } from './RoleMenuViews';
import { claimRoleMenuOption, fetchMemberMenus } from './roleMenuClaim';
import { viewMenu, type MemberMenu } from './roleMenuModel';
import '../../../styles/mod-build3b.css';
import * as i18n from '../../../i18n';

type Phase =
    | { s: 'loading' }
    | { s: 'ready'; menu: MemberMenu }
    /** The card names a menu this server no longer has (deleted), or menus are not switched on. */
    | { s: 'gone' }
    | { s: 'failed' };

/**
 * What a role-menu BUTTON on a card opens: that one menu, as the asking member sees it, in a dialog. A click on an option is the same call
 * the channel's menu strip makes (`claimRoleMenuOption`), so the menu's mode, picks, limits, required / blocked roles and expiry are decided by the
 * SERVER exactly as there; this dialog adds no rule of its own and re-reads the menu after every answer so the buttons show what you hold now.
 * The id comes from the card, which is sender-controlled: it can only ever select among THIS server's own menus (the read is the server's list).
 */
export const CardRoleMenuDialog: React.FC<{
    serverId: string; menuId: string; token: string | null; onClose: () => void; roleName?: (roleId: string) => string | undefined;
}> = ({ serverId, menuId, token, onClose, roleName }) => {
    const toast = useToast();
    const [phase, setPhase] = useState<Phase>({ s: 'loading' });
    const [busy, setBusy] = useState<string | null>(null);
    const [tick, setTick] = useState(0);

    const load = useCallback(async (live: () => boolean) => {
        if (!token) { if (live()) setPhase({ s: 'failed' }); return; }
        const all = await fetchMemberMenus(serverId, token);
        if (!live()) return;
        if (all === null) { setPhase({ s: 'failed' }); return; }
        const menu = all.find(m => m.id.toLowerCase() === menuId.toLowerCase());
        setPhase(menu ? { s: 'ready', menu } : { s: 'gone' });
    }, [serverId, menuId, token]);

    useEffect(() => {
        let alive = true;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- a retry starts from the loading state
        setPhase({ s: 'loading' });
        void load(() => alive);
        return () => { alive = false; };
    }, [load, tick]);

    const pick = async (menu: MemberMenu, roleId: string) => {
        if (busy || !token) return;
        setBusy(roleId);
        const r = await claimRoleMenuOption(serverId, token, menu, roleId, roleName);
        toast.push(r.kind === 'error' ? { kind: 'error', message: r.text } : { kind: r.ok ? 'success' : 'info', message: r.text });
        setBusy(null);
        void load(() => true);
    };

    const view = phase.s === 'ready' ? viewMenu(phase.menu, null) : null;
    return (
        <ClModal open onClose={onClose} width={440} label={phase.s === 'ready' ? (phase.menu.menu.name || i18n.t('Role menu')) : i18n.t('Role menu')} cardClassName="dlg-card">
            <div className="dlg-form" data-testid="card-role-menu">
                <DialogHeader icon={<Tags size={18} />}
                    title={phase.s === 'ready' ? (phase.menu.menu.name || i18n.t('Untitled menu')) : i18n.t('Role menu')}
                    subtitle={phase.s === 'ready' && !view?.locked ? view?.hint : undefined} />
                <DialogBody>
                    {phase.s === 'loading' && <div className="crmd-skel" role="status" aria-label={i18n.t('Loading the role menu')} data-testid="crmd-loading" />}
                    {phase.s === 'ready' && <RoleMenuView bare menu={phase.menu} busy={busy} onPick={rid => void pick(phase.menu, rid)} testId="card-role-menu-view" />}
                    {phase.s === 'gone' && <DialogText><span role="status" data-testid="crmd-gone">{i18n.t('This role menu no longer exists. Ask a moderator for the new one.')}</span></DialogText>}
                    {phase.s === 'failed' && (
                        <DialogText>
                            <span role="status" data-testid="crmd-failed">
                                {i18n.t('The role menu could not be loaded. Check your connection and')}{' '}
                                <button type="button" className="mk-link" onClick={() => setTick(t => t + 1)}>{i18n.t('try again')}</button>.
                            </span>
                        </DialogText>
                    )}
                </DialogBody>
                <DialogFooter>
                    <ClButton size="sm" onClick={onClose}>{i18n.t('Close')}</ClButton>
                </DialogFooter>
            </div>
        </ClModal>
    );
};

export default CardRoleMenuDialog;
