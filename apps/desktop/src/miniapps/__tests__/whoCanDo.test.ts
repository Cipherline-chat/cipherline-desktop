// "What people can do in <App>" (contract §5.5): the same answers as the resolver behind the Advanced editor.
import { describe, expect, it } from 'vitest';
import { Permissions } from '@cipherline/shared';
import { editorReducer, initialEditorState, memberKey, roleKey, type DraftMap } from '../../components/server/channelPerms/overrideDraft';
import type { PermRole } from '../../components/server/channelPerms/effectivePermissions';
import { APP_MANAGE_BIT, APP_USE_BIT, actionBit, withAppBase } from '../ui/appPermissions';
import { changeFor, whoCanDo, type WhoInput } from '../ui/whoCanDo';
import type { ActionDecl } from '../contract';

const role = (id: string, position: number, permissions: bigint, is_everyone = false): PermRole => ({ role_id: id, name: id, position, permissions, is_everyone });
const roles = withAppBase([
    role('everyone', 0, Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES, true),
    role('mods', 2, Permissions.VIEW_CHANNEL),
    role('helpers', 1, Permissions.VIEW_CHANNEL),
    role('admins', 3, Permissions.ADMINISTRATOR),
]);
const actions: ActionDecl[] = [{ id: 'forms.manage', label: 'Make forms', default: 'managers' }, { id: 'forms.read', label: 'Read answers', default: 'managers' }];
const members = [{ user_id: 'ana', name: 'Ana', role_ids: [] }, { user_id: 'ben', name: 'Ben', role_ids: ['mods'] }, { user_id: 'cy', name: 'Cy', role_ids: ['admins'] }];
const input = (draft: DraftMap): WhoInput => ({ appName: 'Forms', actions, roles, members, ownerUserId: 'owner', draft });
const row = (rows: ReturnType<typeof whoCanDo>, a: string) => rows.find(r => r.action === a)!;
const names = (r: ReturnType<typeof row>) => [...r.roles.map(x => x.role_id), ...r.members.map(m => m.user_id)];

describe('whoCanDo', () => {
    it('rows for Use, Manage and every action, in that order', () => {
        expect(whoCanDo(input({})).map(r => r.action)).toEqual(['@use', '@manage', 'forms.manage', 'forms.read']);
    });
    it('Use comes from the base rules (Send messages here), Manage from Manage Apps; Administrators are never listed', () => {
        const rows = whoCanDo(input({}));
        expect(row(rows, '@use').everyone).toBe(true);
        expect(names(row(rows, '@use'))).toEqual([]);
        expect(row(rows, '@manage').everyone).toBe(false);
        expect(names(row(rows, '@manage'))).toEqual([]); // only the owner and Administrators
    });
    it('a role allowed an action is listed; a member with their own allow is listed', () => {
        const draft: DraftMap = { [roleKey('mods')]: { allow: actionBit(1), deny: 0n }, [memberKey('ana')]: { allow: actionBit(1), deny: 0n } };
        const r = row(whoCanDo(input(draft)), 'forms.read');
        expect(r.everyone).toBe(false);
        expect(names(r)).toEqual(['mods', 'ana']);
    });
    it('a member who holds it through a listed role is not named again', () => {
        const draft: DraftMap = { [roleKey('mods')]: { allow: actionBit(0), deny: 0n }, [memberKey('ben')]: { allow: actionBit(0), deny: 0n } };
        expect(names(row(whoCanDo(input(draft)), 'forms.manage'))).toEqual(['mods']);
    });
    it('with @everyone, the list names who it is taken from', () => {
        const draft: DraftMap = { [roleKey('helpers')]: { allow: 0n, deny: APP_USE_BIT }, [memberKey('ana')]: { allow: 0n, deny: APP_USE_BIT } };
        const r = row(whoCanDo(input(draft)), '@use');
        expect(r.everyone).toBe(true);
        expect(names(r)).toEqual(['helpers', 'ana']);
    });
});

describe('changeFor: edits that go into the same draft as Advanced', () => {
    const apply = (draft: DraftMap, a: ReturnType<typeof changeFor>) => editorReducer({ ...initialEditorState(draft) }, a).draft;
    it('giving sets Allow; taking away an own Allow clears it (no Deny needed)', () => {
        const spec = { bit: actionBit(1), label: 'Read answers' };
        const given = apply({}, changeFor(input({}), spec, { kind: 'role', roleId: 'mods' }, true));
        expect(given[roleKey('mods')]).toEqual({ allow: actionBit(1), deny: 0n });
        expect(names(row(whoCanDo(input(given)), 'forms.read'))).toEqual(['mods']);
        const taken = apply(given, changeFor(input(given), spec, { kind: 'role', roleId: 'mods' }, false));
        expect(taken[roleKey('mods')]).toBeUndefined();
    });
    it('taking Use from @everyone, which holds it through its base, needs a Deny', () => {
        const spec = { bit: APP_USE_BIT, label: 'Use Forms' };
        const a = changeFor(input({}), spec, { kind: 'role', roleId: 'everyone' }, false);
        expect(a).toMatchObject({ type: 'set', key: roleKey('everyone'), tri: 'deny' });
        const d = apply({}, a);
        expect(row(whoCanDo(input(d)), '@use').everyone).toBe(false);
    });
    it('giving Manage to a member works the same way', () => {
        const d = apply({}, changeFor(input({}), { bit: APP_MANAGE_BIT, label: 'Manage Forms' }, { kind: 'member', userId: 'ana' }, true));
        expect(names(row(whoCanDo(input(d)), '@manage'))).toEqual(['ana']);
    });
});
