/** The `scoped` ability on this host (contract §41): rules made in Cipherline's window, and what the member meets. */
import type { RuleRow } from '../../api';
import { MiniappError } from '../../contract';
import type { AbilityDeps, DesktopAbility } from '../types';
import { askRule, dropRuleSheet } from './sheetState';

const watching = new Map<object, () => void>();

/** A role taken from or given to the member changes what they meet: tell the app to ask again. */
function watchRoles(d: AbilityDeps): void {
    if (watching.has(d.owner)) return;
    let stop: (() => void) | null = null;
    let over = false;
    watching.set(d.owner, () => { over = true; stop?.(); });
    // Loaded when first needed: the roster needs a window, the ability list does not.
    void Promise.all([import('../../../utils/serverRosterCache'), import('../../runtime/records')]).then(([roster, records]) => {
        if (over) return;
        let was: string | undefined;
        stop = roster.subscribeRoster(() => {
            const now = roster.peekRoster(d.view.serverId)?.members.find((m) => m.user_id === records.miniappsIdentity()?.userId)?.role_ids.join();
            if (now === undefined) return;
            if (was !== undefined && now !== was) d.emit('access.changed', {});
            was = now;
        });
    }).catch(() => undefined);
}

const answer = (r: RuleRow) => ({ rule_id: r.id, summary: { roles: r.roles, people: r.people } });

export const scopedAbility: DesktopAbility = {
    name: 'scoped',
    methods: ['access.pick', 'access.mine', 'access.rules', 'access.remove'],
    features: (d) => (d.manifest.capabilities.includes('access.scoped') ? ['access.scoped'] : []),
    handlers: (d) => {
        if (d.manifest.capabilities.includes('access.scoped')) watchRoles(d);
        return handlersOf(d);
    },
    onPush: async (p) => (p.what === 'changed' ? [['access.changed', {}]] : []),
    dispose: (owner) => {
        watching.get(owner)?.();
        watching.delete(owner);
        dropRuleSheet(owner);
    },
};

function handlersOf(d: AbilityDeps): ReturnType<DesktopAbility['handlers']> {
    const installId = d.view.installId;
    const rules = async () => (await d.api.rules(d.token, installId)).rules;
    const mayManage = () => {
        const action = d.manifest.rules?.manage_action;
        if (!action || !d.me.actions.includes(action)) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'you may not change who can do this', 'no_action');
    };
    return {
        'access.pick': async (p) => {
            mayManage();
            const id = p.id as string | undefined;
            const had = id === undefined ? undefined : (await rules()).find((r) => r.id === id);
            if (id !== undefined && !had) throw new MiniappError('MINIAPP_NOT_FOUND', 'no such rule');
            const picked = await askRule({
                app: d.manifest.name, title: p.title as string, serverId: d.view.serverId,
                roleIds: had?.role_ids ?? [], userIds: had?.user_ids ?? [], isNew: !had,
            }, d.owner);
            if (!picked) return null;
            const body = { role_ids: picked.roleIds, user_ids: picked.userIds };
            return answer(had ? await d.api.updateRule(d.token, installId, had.id, body) : await d.api.createRule(d.token, installId, body));
        },
        'access.mine': async (p) => {
            const ids = p.ids as string[];
            if (!ids.length) return { ids: [] };
            const mine = new Set((await rules()).filter((r) => r.mine).map((r) => r.id));
            return { ids: ids.filter((i) => mine.has(i)) };
        },
        'access.rules': async () => ({ rules: (await rules()).map(answer) }),
        'access.remove': async (p) => {
            mayManage();
            await d.api.removeRule(d.token, installId, p.id as string);
        },
    };
}
