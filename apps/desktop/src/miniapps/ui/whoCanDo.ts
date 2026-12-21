/**
 * App Settings → Permissions, "What people can do in <App>" (contract §5.5, owner 2026-12-15): Use, Manage and every
 * action the app declares, each with the roles and members who hold it. Worked out with the same resolver as the
 * channel-style editor below it (appPermissions.ts pseudo bits), so the list and the Advanced editor never disagree.
 *
 * The server owner and Administrators always hold everything and are not listed (the dialog says so in one fixed
 * line). A row that @everyone holds says "@everyone" and lists only the exceptions (roles or members it is taken from).
 *
 * `access.get` (runtime/accessView.ts) builds its answer from the same rows, from what is SAVED on the server.
 */
import { isAdministrator } from '@cipherline/shared';
import type { ActionDecl } from '../contract';
import { resolveEffective, type PermRole, type PermTier } from '../../components/server/channelPerms/effectivePermissions';
import { memberKey, parseKey, roleKey, type DraftMap, type EditorAction, type OverrideBits, type Tri } from '../../components/server/channelPerms/overrideDraft';
import { tierFromDraft } from '../../components/server/channelPerms/accessSummary';
import { APP_MANAGE_BIT, APP_USE_BIT, actionBit } from './appPermissions';
import { t } from '../../i18n';

export interface WhoMember { user_id: string; name: string; role_ids: readonly string[] }
export interface WhoRow {
    /** `@use`, `@manage` or a declared action id (the bridge's `action`). */
    action: string;
    label: string;
    description?: string;
    bit: bigint;
    everyone: boolean;
    /** With `everyone`: the roles it is taken from. Without: the roles that hold it. Never Administrator roles. */
    roles: PermRole[];
    members: WhoMember[];
}

export interface WhoInput {
    appName: string;
    actions: readonly ActionDecl[];
    /** Roles with the app's base bits (`withAppBase`). */
    roles: readonly PermRole[];
    members: readonly WhoMember[];
    ownerUserId: string | null;
    /** The app channel's draft or saved rows (pseudo bits are what matter here). */
    draft: DraftMap;
    /** Category tiers; they hold real bits only, so they never change these rows, but the resolver takes them. */
    inheritedTiers?: readonly PermTier[];
}

export function whoRowsSpec(appName: string, actions: readonly ActionDecl[]): Array<Pick<WhoRow, 'action' | 'label' | 'description' | 'bit'>> {
    return [
        { action: '@use', label: t('Use {app}', { app: appName }), description: t('Open it and take part.'), bit: APP_USE_BIT },
        { action: '@manage', label: t('Manage {app}', { app: appName }), description: t('Open these settings and change them.'), bit: APP_MANAGE_BIT },
        ...actions.map((a, i) => ({ action: a.id, label: a.label, ...(a.description ? { description: a.description } : {}), bit: actionBit(i) })),
    ];
}

export function whoCanDo(input: WhoInput): WhoRow[] {
    const tiers = [...(input.inheritedTiers ?? []), tierFromDraft('channel', t('this app'), input.draft)];
    const ctx = { roles: input.roles, ownerUserId: input.ownerUserId, tiers };
    const everyoneRole = input.roles.find(r => r.is_everyone) ?? null;
    const plainRoles = input.roles.filter(r => !r.is_everyone && !isAdministrator(r.permissions));
    const roleRes = new Map(plainRoles.map(r => [r.role_id, resolveEffective(ctx, { kind: 'role', roleId: r.role_id })]));
    const everyoneRes = everyoneRole ? resolveEffective(ctx, { kind: 'role', roleId: everyoneRole.role_id }) : null;
    // Only members with a row of their own can differ from their roles; nobody else needs a name in the list.
    const withRow = input.members.filter(m => input.draft[memberKey(m.user_id)] && m.user_id !== input.ownerUserId);
    const memberRes = new Map(withRow.map(m => [m.user_id, resolveEffective(ctx, { kind: 'member', userId: m.user_id, roleIds: m.role_ids })]));

    return whoRowsSpec(input.appName, input.actions).map(spec => {
        const everyone = !!everyoneRes?.has(spec.bit);
        const roles = plainRoles.filter(r => roleRes.get(r.role_id)!.has(spec.bit) !== everyone);
        const listed = new Set(roles.map(r => r.role_id));
        // A member is named when their own row makes them differ from what the row says about their roles:
        // without @everyone, an extra holder; with @everyone, someone it is taken from.
        const members = withRow.filter(m => {
            if (m.role_ids.some(id => isAdministratorRole(input.roles, id))) return false;
            const implied = everyone ? !m.role_ids.some(id => listed.has(id)) : m.role_ids.some(id => listed.has(id));
            const own = memberRes.get(m.user_id)!.has(spec.bit);
            return everyone ? implied && !own : own && !implied;
        });
        return { ...spec, everyone, roles, members };
    });
}

const isAdministratorRole = (roles: readonly PermRole[], id: string) => roles.some(r => r.role_id === id && isAdministrator(r.permissions));

/**
 * The edits that make `subject` hold (`give`) or stop holding `bit`, as editor actions over the same draft the Advanced
 * editor shows (the guard there refuses what the caller may not change, with its own notice). Giving sets Allow;
 * taking first clears the subject's own Allow and only adds a Deny when it would still hold the bit through its base.
 */
export function changeFor(input: WhoInput, row: Pick<WhoRow, 'bit' | 'label'>, subject: { kind: 'role'; roleId: string } | { kind: 'member'; userId: string }, give: boolean): EditorAction {
    const key = subject.kind === 'role' ? roleKey(subject.roleId) : memberKey(subject.userId);
    const label = give ? t('Allow {perm}', { perm: row.label }) : t('Remove {perm}', { perm: row.label });
    if (give) return { type: 'set', key, mask: row.bit, tri: 'allow', label };
    const cleared: Record<string, OverrideBits> = { ...input.draft };
    const cur = cleared[key];
    if (cur) cleared[key] = { allow: cur.allow & ~row.bit, deny: cur.deny & ~row.bit };
    const tiers = [...(input.inheritedTiers ?? []), tierFromDraft('channel', t('this app'), cleared)];
    const m = subject.kind === 'member' ? input.members.find(x => x.user_id === subject.userId) : null;
    const still = resolveEffective({ roles: input.roles, ownerUserId: input.ownerUserId, tiers },
        subject.kind === 'role' ? subject : { kind: 'member', userId: subject.userId, roleIds: m?.role_ids ?? [] }).has(row.bit);
    const tri: Tri = still ? 'deny' : 'inherit';
    return { type: 'set', key, mask: row.bit, tri, label };
}

/** Role id or member id of a draft key, for tests and the chips' keys. */
export const subjectOfKey = (key: string) => parseKey(key);
