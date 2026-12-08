import React, { useCallback, useEffect, useState } from 'react';
import { Tags } from 'lucide-react';
import { useToast } from '../../../contexts/ToastContext';
import { RoleMenuView } from '../community/RoleMenuViews';
import { claimRoleMenuOption, fetchMemberMenus } from '../community/roleMenuClaim';
import type { MemberMenu } from '../community/roleMenuModel';
import type { RoleMenuRow } from '../community/welcomeModel';
import { KitNote } from '../kit/ModKit';
import { Skeleton } from '../safety/parts';
import type { GuideChannel } from './serverGuideModel';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-community.css';
import '../../../styles/mod-build3b.css';
import '../../../styles/server-menu.css';
import * as i18n from '../../../i18n';

type Menu = RoleMenuRow & MemberMenu;
type Phase = { s: 'loading' } | { s: 'ready'; menus: Menu[] } | { s: 'failed' };

/** The menu a welcome card's button named comes first; the rest keep the server's order. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, unit-tested next to the page
export function orderMenus<T extends { id: string }>(menus: readonly T[], firstId: string | null | undefined): T[] {
    if (!firstId) return [...menus];
    const k = firstId.toLowerCase();
    const first = menus.filter(m => m.id.toLowerCase() === k);
    return [...first, ...menus.filter(m => m.id.toLowerCase() !== k)];
}

/**
 * The "Roles" page (UX round 2026-12-02, screens 12 and 13): every role menu of the server in one place, drawn with the same member
 * view as the channel strip and the card dialog (RoleMenuView). A click is the same `POST role-menus/:mid/select` they make, so the
 * menu's mode, picks, limits, required / blocked roles and expiry are decided by the SERVER exactly as there; this page adds no rule
 * of its own and re-reads the menus after every answer so the buttons show what you hold now. A channel that shows menus (like
 * #pick-your-roles) keeps showing them; this page does not replace it.
 */
export const ServerRolesPage: React.FC<{
    serverId: string;
    token: string | null;
    channels: readonly GuideChannel[];
    /** The menu a card's button named: shown first. */
    firstMenuId?: string | null;
}> = ({ serverId, token, channels, firstMenuId }) => {
    const toast = useToast();
    const [phase, setPhase] = useState<Phase>({ s: 'loading' });
    const [busy, setBusy] = useState<string | null>(null);
    const [tick, setTick] = useState(0);

    const load = useCallback(async (live: () => boolean) => {
        if (!token) { if (live()) setPhase({ s: 'failed' }); return; }
        const all = await fetchMemberMenus(serverId, token);
        if (!live()) return;
        setPhase(all === null ? { s: 'failed' } : { s: 'ready', menus: all });
    }, [serverId, token]);

    useEffect(() => {
        let alive = true;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- a retry starts from the loading state
        setPhase(p => (p.s === 'ready' && tick === 0 ? p : { s: 'loading' }));
        void load(() => alive);
        return () => { alive = false; };
    }, [load, tick]);

    const pick = async (menu: Menu, roleId: string) => {
        if (busy || !token) return;
        setBusy(roleId);
        const r = await claimRoleMenuOption(serverId, token, menu, roleId);
        toast.push(r.kind === 'error' ? { kind: 'error', message: r.text } : { kind: r.ok ? 'success' : 'info', message: r.text });
        setBusy(null);
        void load(() => true);
    };

    const channelName = (id: string | null | undefined): string | null => {
        if (!id) return null;
        return channels.find(c => c.channel_id.toLowerCase() === id.toLowerCase())?.name ?? null;
    };

    if (phase.s === 'loading') return <Skeleton rows={4} label={i18n.t('Loading the role menus')} />;
    if (phase.s === 'failed') {
        return (
            <KitNote tone="blocked" action={<button type="button" className="mk-link is-strong" onClick={() => setTick(t => t + 1)}>{i18n.t('Try again')}</button>}>
                <span role="alert" data-testid="roles-page-failed">{i18n.t('The role menus could not be loaded. Check your connection.')}</span>
            </KitNote>
        );
    }
    if (phase.menus.length === 0) {
        return (
            <div className="mcm-state is-slim" data-testid="roles-page-empty">
                <Tags size={18} aria-hidden="true" /><p>{i18n.t('This server has no role menus yet.')}</p><span>{i18n.t('When its moderators add some, you can pick your roles here.')}</span>
            </div>
        );
    }
    const menus = orderMenus(phase.menus, firstMenuId);
    return (
        <div className="spg-roles" data-testid="roles-page">
            <p className="spg-text">{i18n.t('Pick the roles you want. You can change them here any time.')}</p>
            <div className="spg-roles-grid">
                {menus.map(m => {
                    const where = channelName(m.menu.channel_id);
                    return (
                        <div key={m.id} className="spg-role-menu" data-menu-id={m.id}>
                            <RoleMenuView menu={m} busy={busy} onPick={rid => void pick(m, rid)} testId="roles-page-menu" />
                            {where && <span className="spg-role-where">{i18n.t('Also in #{where}', { where })}</span>}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default ServerRolesPage;
