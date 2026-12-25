/**
 * App settings → Permissions: ONE override editor (the channel one, ChannelPermissionEditor) over TWO server stores.
 *
 *   - See the app, and its chat, are the app CHANNEL's ordinary overrides (VIEW_CHANNEL, SEND_MESSAGES, ...), saved with
 *     the channel override routes and enforced by the channel resolver.
 *   - Use the app, Manage the app, and each of the app's own actions (manifest `actions`) are the app's own rows
 *     (`GET|PUT /miniapps/installs/:id/access`), enforced by the miniapps API (access-rules.ts).
 *
 * Both follow the same order (@everyone → the member's roles as one union → the member; deny then allow), so the editor
 * can hold them in one draft: the app's rows ride on PSEUDO bits above every real permission bit (Use = bit 56,
 * Manage = bit 57, action i = bit 64 + i; bigint has no width limit). The resolver preview then explains them exactly
 * like real bits. On save the draft is split back: real bits → channel overrides, pseudo bits → app rows.
 *
 * Pseudo bits never leave this module: the channel save masks them off, and the app save turns them into ids.
 */
import { Permissions, canManageApplications, canUseApplications, type Miniapps } from '@cipherline/shared';
import type { ActionDecl } from '../contract';
import type { AppAccessRow } from '../api';
import type { PermRole } from '../../components/server/channelPerms/effectivePermissions';
import { memberKey, parseKey, roleKey, type DraftMap, type OverrideBits } from '../../components/server/channelPerms/overrideDraft';
import { t } from '../../i18n';

export const APP_USE_BIT = 1n << 56n;
export const APP_MANAGE_BIT = 1n << 57n;
export const actionBit = (i: number): bigint => 1n << (64n + BigInt(i));
/** Every real permission bit (all below 56). */
export const REAL_MASK = (1n << 56n) - 1n;

export const appPseudoMask = (actions: readonly ActionDecl[]): bigint =>
    actions.reduce((m, _a, i) => m | actionBit(i), APP_USE_BIT | APP_MANAGE_BIT);

export interface AppPermRow { key: string; bit: bigint; label: string; description?: string; off?: string }
export interface AppPermSection { section: string; title: string; permissions: AppPermRow[] }

/** The editor's sections for an app: Access, In the app (its actions), Chat, Manage. */
export function appPermissionSections(appName: string, actions: readonly ActionDecl[], chat: Miniapps.AppChat | null): AppPermSection[] {
    // The app's maker decides what its chat has (contract §2.1): permissions can only take more away.
    const off = t('Switched off by the app.');
    const out: AppPermSection[] = [
        {
            section: 'access', title: t('Access'), permissions: [
                { key: 'VIEW_CHANNEL', bit: Permissions.VIEW_CHANNEL, label: t('See the app'), description: t('Find {app} in the channel list.', { app: appName }) },
                { key: 'APP_USE', bit: APP_USE_BIT, label: t('Use the app'), description: t('Open {app} and take part. Without it, they can see it but not open it.', { app: appName }) },
            ],
        },
    ];
    if (actions.length) {
        out.push({
            section: 'actions', title: t('In the app'),
            permissions: actions.map((a, i) => ({
                key: `APP_ACTION:${a.id}`, bit: actionBit(i),
                label: a.risky ? t('{label} (high risk)', { label: a.label }) : a.label,
                description: a.description,
            })),
        });
    }
    if (chat) {
        out.push({
            section: 'chat', title: t('App chat'), permissions: [
                { key: 'SEND_MESSAGES', bit: Permissions.SEND_MESSAGES, label: t('Send messages'), description: t('Post in the app\'s chat and share its cards.') },
                { key: 'READ_MESSAGE_HISTORY', bit: Permissions.READ_MESSAGE_HISTORY, label: t('Read message history'), description: t('Read what was posted before they opened it.') },
                { key: 'ADD_REACTIONS', bit: Permissions.ADD_REACTIONS, label: t('Add reactions'), ...(chat.reactions ? {} : { off }) },
                { key: 'ATTACH_FILES', bit: Permissions.ATTACH_FILES, label: t('Attach files'), ...(chat.pictures || chat.files || chat.voice ? {} : { off }) },
                { key: 'EMBED_LINKS', bit: Permissions.EMBED_LINKS, label: t('Embed links'), ...(chat.link_previews ? {} : { off }) },
            ],
        });
    }
    out.push(
        {
            section: 'manage', title: t('Manage'), permissions: [
                { key: 'APP_MANAGE', bit: APP_MANAGE_BIT, label: t('Manage the app'), description: t('Open these settings: permissions, the app\'s own settings, storage and clearing its data. Adding and removing apps stays with Manage Apps.') },
                ...(chat ? [{ key: 'MANAGE_MESSAGES', bit: Permissions.MANAGE_MESSAGES, label: t('Manage messages'), description: t('Delete or pin others\' messages in the app\'s chat.') }] : []),
            ],
        },
    );
    return out;
}

export const sectionsMask = (sections: readonly AppPermSection[]): bigint =>
    sections.reduce((m, s) => s.permissions.reduce((mm, p) => mm | p.bit, m), 0n);

/** Bits of one app row as pseudo bits. A role's action ALLOWS are its grants, as the API returns them. */
export function pseudoFromRow(row: AppAccessRow, actions: readonly ActionDecl[]): OverrideBits {
    let allow = 0n; let deny = 0n;
    if (row.allow_bits & 1) allow |= APP_USE_BIT;
    if (row.allow_bits & 2) allow |= APP_MANAGE_BIT;
    if (row.deny_bits & 1) deny |= APP_USE_BIT;
    if (row.deny_bits & 2) deny |= APP_MANAGE_BIT;
    actions.forEach((a, i) => {
        if (row.allow_actions.includes(a.id)) allow |= actionBit(i);
        else if (row.deny_actions.includes(a.id)) deny |= actionBit(i);
    });
    return { allow, deny };
}

/** The app row a draft entry's pseudo bits stand for. */
export function rowFromPseudo(key: string, b: OverrideBits | undefined, actions: readonly ActionDecl[]): AppAccessRow {
    const { target_kind, target_id } = parseKey(key);
    const allow = b?.allow ?? 0n; const deny = b?.deny ?? 0n;
    const has = (x: bigint, bit: bigint) => (x & bit) === bit;
    return {
        target_kind, target_id,
        allow_bits: (has(allow, APP_USE_BIT) ? 1 : 0) | (has(allow, APP_MANAGE_BIT) ? 2 : 0),
        deny_bits: (has(deny, APP_USE_BIT) && !has(allow, APP_USE_BIT) ? 1 : 0) | (has(deny, APP_MANAGE_BIT) && !has(allow, APP_MANAGE_BIT) ? 2 : 0),
        allow_actions: actions.filter((_a, i) => has(allow, actionBit(i))).map(a => a.id),
        deny_actions: actions.filter((_a, i) => has(deny, actionBit(i)) && !has(allow, actionBit(i))).map(a => a.id),
    };
}

/** One draft from the channel's saved overrides and the app's saved rows. */
export function combinedDraft(
    channelRows: ReadonlyArray<{ target_kind: string; target_id: string; allow_bits: string; deny_bits: string }>,
    appRows: readonly AppAccessRow[],
    actions: readonly ActionDecl[],
): DraftMap {
    const out: Record<string, OverrideBits> = {};
    const keyOf = (k: string, id: string) => (k === 'member' ? memberKey(id) : roleKey(id));
    const big = (s: string) => { try { return BigInt(s); } catch { return 0n; } };
    for (const r of channelRows) {
        const k = keyOf(r.target_kind, r.target_id);
        out[k] = { allow: big(r.allow_bits) & REAL_MASK, deny: big(r.deny_bits) & REAL_MASK };
    }
    for (const r of appRows) {
        const k = keyOf(r.target_kind, r.target_id);
        const p = pseudoFromRow(r, actions);
        const cur = out[k] ?? { allow: 0n, deny: 0n };
        out[k] = { allow: cur.allow | p.allow, deny: cur.deny | p.deny };
    }
    for (const [k, v] of Object.entries(out)) if (v.allow === 0n && v.deny === 0n) delete out[k];
    return out;
}

/** The channel half of a draft (real bits only; empty entries dropped). */
export function channelPart(d: DraftMap): DraftMap {
    const out: Record<string, OverrideBits> = {};
    for (const [k, v] of Object.entries(d)) {
        const b = { allow: v.allow & REAL_MASK, deny: v.deny & REAL_MASK };
        if (b.allow !== 0n || b.deny !== 0n) out[k] = b;
    }
    return out;
}

/** The app rows that differ between two drafts (an all-empty row removes it on the server). */
export function changedAppRows(baseline: DraftMap, draft: DraftMap, actions: readonly ActionDecl[]): AppAccessRow[] {
    const mask = appPseudoMask(actions);
    const keys = new Set([...Object.keys(baseline), ...Object.keys(draft)]);
    const out: AppAccessRow[] = [];
    for (const k of keys) {
        const a = baseline[k]; const b = draft[k];
        if (((a?.allow ?? 0n) & mask) === ((b?.allow ?? 0n) & mask) && ((a?.deny ?? 0n) & mask) === ((b?.deny ?? 0n) & mask)) continue;
        out.push(rowFromPseudo(k, b, actions));
    }
    // @everyone and roles first, members last: the same order the channel save uses.
    return out.sort((x, y) => (x.target_kind === y.target_kind ? 0 : x.target_kind === 'role' ? -1 : 1));
}

/**
 * Roles as the preview resolver sees them: each role's own bits plus the app's base bits it gives. Use and Manage
 * start from the same interim rules the server applies (Use: Use apps, or Send messages; Manage: Manage Apps or Manage
 * Server); no role holds an action by itself, a role's action allow is its override row.
 */
export function withAppBase(roles: readonly PermRole[]): PermRole[] {
    return roles.map(r => ({
        ...r,
        permissions: r.permissions
            | (canUseApplications(r.permissions) ? APP_USE_BIT : 0n)
            | (canManageApplications(r.permissions) ? APP_MANAGE_BIT : 0n),
    }));
}

/** What the caller may change among the pseudo bits: what they hold in this app. */
export function heldPseudo(me: { use: boolean; manage: boolean; actions: readonly string[] }, actions: readonly ActionDecl[]): bigint {
    let m = (me.use ? APP_USE_BIT : 0n) | (me.manage ? APP_MANAGE_BIT : 0n);
    actions.forEach((a, i) => { if (me.actions.includes(a.id)) m |= actionBit(i); });
    return m;
}

/**
 * The editor's guard for an app: the channel guard's verdict on the CHANNEL bits (Manage Channels here, hierarchy),
 * plus the app bits the caller holds in this app (the server's diff rule for `PUT /installs/:id/access`). The
 * hierarchy locks are the same on both stores, so they carry over as they are.
 */
export function appGuard<G extends { privileged: boolean; canManageHere: boolean; editable: bigint }>(
    base: G,
    me: { use: boolean; manage: boolean; actions: readonly string[] } | null,
    actions: readonly ActionDecl[],
): G {
    if (base.privileged) return base;
    const channelBits = base.canManageHere ? base.editable & REAL_MASK : 0n;
    return { ...base, editable: channelBits | (me ? heldPseudo(me, actions) : 0n) };
}

/**
 * An app's actions with the words the manifest gives them. `GET installs/:id/access` answered ids only until 2026-12-23, so every app
 * permission was a row without a name and the app's own "Who can do what" failed: take the words from the verified manifest, always.
 */
export function namedActions(actions: readonly ActionDecl[], declared: readonly ActionDecl[]): ActionDecl[] {
    const by = new Map(declared.map(a => [a.id, a]));
    return actions.map(a => {
        const d = by.get(a.id);
        return { ...a, label: d?.label || a.label || a.id, ...(d?.description || a.description ? { description: d?.description || a.description } : {}) };
    });
}
