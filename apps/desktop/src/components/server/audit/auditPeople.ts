import { useEffect, useMemo } from 'react';
import { AUDIT_CATEGORIES, auditCategoryOf, AUDIT_FORMER_MODERATOR_PREFIX } from '@cipherline/shared';
import { useServerRoster } from '../../../hooks/useServerRoster';
import { refreshRoster } from '../../../utils/serverRosterCache';
import { getTopColoredRole, roleColorHexFromInt } from '../../../utils/roleColor';
import type { AuditRow } from './auditModel';
import { t } from '../../../i18n';

/** People known to this server (from the cached roster): avatar and role-colour for names in the log. */
export interface Person { id: string; name: string; avatar: string | null; color: string | null; roleName: string | null }

export function useAuditPeople(serverId: string, token: string | null) {
    const roster = useServerRoster(serverId);
    useEffect(() => { refreshRoster(serverId, token ?? null).catch(() => { /* names still come from the log itself */ }); }, [serverId, token]);
    return useMemo(() => {
        const byId = new Map<string, Person>();
        for (const m of roster?.members ?? []) {
            const top = getTopColoredRole(m.role_ids ?? [], roster?.roles ?? []);
            byId.set(m.user_id, {
                id: m.user_id, name: m.nickname || m.username, avatar: m.avatar_url,
                color: top ? roleColorHexFromInt(top.color) : null, roleName: top?.name ?? null,
            });
        }
        return byId;
    }, [roster]);
}


export const categoryLabel = (action: string) => AUDIT_CATEGORIES.find(c => c.id === auditCategoryOf(action))?.label ?? t('Server settings');

export const isFormerModerator = (e: AuditRow): boolean => !!e.actor_label && e.actor_label.startsWith(AUDIT_FORMER_MODERATOR_PREFIX);
export const actorName = (e: AuditRow): string => e.actor_username || e.actor_label || t('Someone');

