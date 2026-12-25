import { Miniapps } from '@cipherline/shared';
import { describe, expect, it } from 'vitest';
import { Permissions } from '@cipherline/shared';
import type { ActionDecl } from '../contract';
import {
    APP_MANAGE_BIT, APP_USE_BIT, REAL_MASK, actionBit, appGuard, appPermissionSections, changedAppRows, channelPart,
    combinedDraft, heldPseudo, namedActions, rowFromPseudo, sectionsMask, withAppBase,
} from './appPermissions';
import { memberKey, roleKey } from '../../components/server/channelPerms/overrideDraft';
import { resolveEffective } from '../../components/server/channelPerms/effectivePermissions';
import { tierFromDraft } from '../../components/server/channelPerms/accessSummary';

const ACTIONS: ActionDecl[] = [
    { id: 'play', label: 'Play sounds', default: 'everyone' },
    { id: 'upload', label: 'Upload sounds', default: 'managers', risky: true },
];
const EV = 'ev'; const MOD = 'mod'; const U = 'u1';

describe('namedActions', () => {
    it('an API that answers ids only still gives every row its name', () => {
        const wire = [{ id: 'play', default: 'everyone' }, { id: 'upload', default: 'managers', risky: true }, { id: 'later', default: 'nobody' }] as unknown as ActionDecl[];
        expect(namedActions(wire, ACTIONS).map(a => a.label)).toEqual(['Play sounds', 'Upload sounds', 'later']);
        expect(namedActions(wire, ACTIONS)[1].risky).toBe(true);
    });
});

describe('app permissions: one draft over two stores', () => {
    it('pseudo bits sit above every real permission bit', () => {
        expect(APP_USE_BIT & REAL_MASK).toBe(0n);
        expect(APP_MANAGE_BIT & REAL_MASK).toBe(0n);
        expect(actionBit(0) & (REAL_MASK | APP_USE_BIT | APP_MANAGE_BIT)).toBe(0n);
        for (const v of Object.values(Permissions)) if (typeof v === 'bigint') expect(v & ~REAL_MASK).toBe(0n);
    });

    it('sections: Access, In the app, App chat, Manage; risky actions say so', () => {
        const s = appPermissionSections('Soundboard', ACTIONS, Miniapps.appChatOf({ chat: true }));
        expect(s.map(x => x.section)).toEqual(['access', 'actions', 'chat', 'manage']);
        expect(s[1].permissions.map(p => p.bit)).toEqual([actionBit(0), actionBit(1)]);
        expect(s[1].permissions[1].label).toMatch(/high risk/);
        expect(sectionsMask(s) & APP_USE_BIT).toBe(APP_USE_BIT);
        expect(appPermissionSections('X', [], Miniapps.appChatOf({ chat: true })).map(x => x.section)).toEqual(['access', 'chat', 'manage']);
    });

    it('shows no chat rows without a chat, and what the maker switched off as switched off', () => {
        const none = appPermissionSections('X', [], null);
        expect(none.map(x => x.section)).toEqual(['access', 'manage']);
        expect(none.flatMap(x => x.permissions.map(p => p.key))).not.toContain('MANAGE_MESSAGES');
        const rows = appPermissionSections('X', [], Miniapps.appChatOf({ chat: { files: false, pictures: false, voice: false, reactions: false } })).find(x => x.section === 'chat')!.permissions;
        expect(rows.filter(p => p.off).map(p => p.key)).toEqual(['ADD_REACTIONS', 'ATTACH_FILES']);
    });

    it('combines channel overrides and app rows, and splits them back unchanged', () => {
        const d = combinedDraft(
            [{ target_kind: 'role', target_id: EV, allow_bits: String(Permissions.SEND_MESSAGES), deny_bits: '0' }],
            [
                { target_kind: 'role', target_id: EV, allow_bits: 0, deny_bits: 1, allow_actions: [], deny_actions: ['upload'] },
                { target_kind: 'member', target_id: U, allow_bits: 1, deny_bits: 0, allow_actions: ['upload'], deny_actions: [] },
            ],
            ACTIONS,
        );
        expect(d[roleKey(EV)]).toEqual({ allow: Permissions.SEND_MESSAGES, deny: APP_USE_BIT | actionBit(1) });
        expect(d[memberKey(U)]).toEqual({ allow: APP_USE_BIT | actionBit(1), deny: 0n });
        expect(channelPart(d)).toEqual({ [roleKey(EV)]: { allow: Permissions.SEND_MESSAGES, deny: 0n } });
        expect(rowFromPseudo(roleKey(EV), d[roleKey(EV)], ACTIONS)).toEqual({
            target_kind: 'role', target_id: EV, allow_bits: 0, deny_bits: 1, allow_actions: [], deny_actions: ['upload'],
        });
    });

    it('only changed app rows are sent; a cleared row is sent empty (the server deletes it)', () => {
        const base = { [roleKey(EV)]: { allow: Permissions.SEND_MESSAGES, deny: APP_USE_BIT }, [roleKey(MOD)]: { allow: APP_MANAGE_BIT, deny: 0n } };
        const draft = { [roleKey(EV)]: { allow: Permissions.SEND_MESSAGES | Permissions.ATTACH_FILES, deny: APP_USE_BIT }, [memberKey(U)]: { allow: actionBit(0), deny: 0n } };
        const rows = changedAppRows(base, draft, ACTIONS);
        // @everyone changed only a CHANNEL bit: no app row for it.
        expect(rows.map(r => r.target_id)).toEqual([MOD, U]);
        expect(rows[0]).toMatchObject({ allow_bits: 0, deny_bits: 0, allow_actions: [], deny_actions: [] });
        expect(rows[1]).toMatchObject({ target_kind: 'member', allow_actions: ['play'] });
    });

    it('roles get Use from Send messages and Manage from Manage Apps, like the server', () => {
        const [r] = withAppBase([{ role_id: EV, name: '@everyone', position: 0, is_everyone: true, permissions: Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES }]);
        expect(r.permissions & APP_USE_BIT).toBe(APP_USE_BIT);
        expect(r.permissions & APP_MANAGE_BIT).toBe(0n);
    });

    it('the preview explains an app deny the same way a channel deny is explained', () => {
        const roles = withAppBase([{ role_id: EV, name: '@everyone', position: 0, is_everyone: true, permissions: Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES }]);
        const tier = tierFromDraft('channel', 'this app', { [roleKey(EV)]: { allow: 0n, deny: APP_USE_BIT } });
        const r = resolveEffective({ roles, ownerUserId: null, tiers: [tier] }, { kind: 'role', roleId: EV });
        expect(r.has(Permissions.VIEW_CHANNEL)).toBe(true);
        expect(r.has(APP_USE_BIT)).toBe(false);
    });

    it('guard: channel bits need Manage Channels here; app bits need holding them in the app', () => {
        const me = { use: true, manage: true, actions: ['play'] };
        expect(heldPseudo(me, ACTIONS)).toBe(APP_USE_BIT | APP_MANAGE_BIT | actionBit(0));
        const noChannel = appGuard({ privileged: false, canManageHere: false, editable: 0n }, me, ACTIONS);
        expect(noChannel.editable).toBe(APP_USE_BIT | APP_MANAGE_BIT | actionBit(0));
        const both = appGuard({ privileged: false, canManageHere: true, editable: Permissions.SEND_MESSAGES | APP_USE_BIT | actionBit(1) }, null, ACTIONS);
        expect(both.editable).toBe(Permissions.SEND_MESSAGES);
        const owner = appGuard({ privileged: true, canManageHere: true, editable: ~0n }, null, ACTIONS);
        expect(owner.editable).toBe(~0n);
    });
});
