/**
 * Before a call moves to another category: who would gain or lose it.
 *
 * Reads what the server holds (roles, and the overrides of the two places and of the channel itself) and says it in a line
 * or two (channelPerms/moveAccess). Null = the move changes nothing for anybody. When it cannot be read, the question says
 * that instead of staying silent.
 */
import axios from 'axios';
import type { CategoryInfo, ChannelInfo } from '../../hooks/useServers';
import { apiUrl } from '../../utils/apiPath';
import { overrideFromWire, roleFromWire, type PermOverride } from './channelPerms/effectivePermissions';
import { accessShiftLines, accessShifts } from './channelPerms/moveAccess';
import { t } from '../../i18n';

/** The containers whose permissions apply to something in `categoryId`, outermost first. */
export function permissionChain(categoryId: string | null, categories: readonly CategoryInfo[]): string[] {
    const cat = categoryId ? categories.find(c => c.category_id === categoryId) : undefined;
    if (!cat) return [];
    const parent = cat.parent_category_id ? categories.find(c => c.category_id === cat.parent_category_id) : undefined;
    return parent ? [parent.category_id, cat.category_id] : [cat.category_id];
}

export async function callMoveQuestion(o: {
    serverId: string; token: string; ch: ChannelInfo; to: string | null; categories: readonly CategoryInfo[];
}): Promise<{ title: string; lines: string[] } | null> {
    const from = permissionChain(o.ch.parent_category_id ?? null, o.categories), to = permissionChain(o.to, o.categories);
    if (from.join() === to.join()) return null;
    const auth = { headers: { Authorization: `Bearer ${o.token}` } };
    const overrides = async (url: string): Promise<PermOverride[]> => ((await axios.get(url, auth)).data ?? []).map(overrideFromWire);
    const dest = o.to ? o.categories.find(c => c.category_id === o.to)?.name ?? null : null;
    const title = dest ? t('Move {name} to ‘{category}’?', { name: o.ch.name, category: dest }) : t('Move {name} out of its category?', { name: o.ch.name });
    try {
        const ids = [...new Set([...from, ...to])];
        const [roles, own, ...cats] = await Promise.all([
            axios.get(apiUrl`/servers/${o.serverId}/roles`, auth).then(r => ((r.data ?? []) as Parameters<typeof roleFromWire>[0][]).map(roleFromWire)),
            overrides(apiUrl`/servers/${o.serverId}/channels/${o.ch.channel_id}/overrides`),
            ...ids.map(id => overrides(apiUrl`/servers/${o.serverId}/categories/${id}/overrides`)),
        ]);
        const of = new Map(ids.map((id, i) => [id, cats[i]]));
        // People are only looked up when an override names one: the member list can be long.
        const people = cats.some(c => c.some(x => x.target_kind === 'member'))
            ? new Map(((await axios.get(apiUrl`/servers/${o.serverId}/members`, auth)).data as Array<{ user_id: string; nickname?: string | null; username?: string | null; role_ids?: string[] | null }>).map(m => [m.user_id, m]))
            : null;
        const lines = accessShiftLines(accessShifts({
            roles, own, voice: o.ch.kind === 'voice',
            from: from.map(id => of.get(id)!), to: to.map(id => of.get(id)!),
            memberName: id => { const m = people?.get(id); return m ? m.nickname || m.username || null : null; },
            memberRoles: id => people?.get(id)?.role_ids ?? [],
        }));
        if (lines.length === 0) return null;
        return { title, lines: [t('A call follows the permissions of the place it is in.'), ...lines] };
    } catch {
        return { title, lines: [t('It will follow the permissions of its new place, so other people may be able to see or join it. We couldn\'t check who that is right now.')] };
    }
}
