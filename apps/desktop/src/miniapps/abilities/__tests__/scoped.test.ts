import { describe, expect, it, vi } from 'vitest';
import type { AbilityDeps } from '../types';
import { scopedAbility } from '../scoped';
import { currentRuleAsk } from '../scoped/sheetState';

const row = { id: 'rule-aaaa', roles: 1, people: 2, mine: true, role_ids: ['r1'], user_ids: ['u1', 'u2'] };
const deps = (actions: string[] = ['manage']) => {
    const api = {
        rules: vi.fn(async () => ({ rules: [row, { id: 'rule-bbbb', roles: 0, people: 0, mine: false }] })),
        createRule: vi.fn(async () => ({ ...row, id: 'rule-cccc' })), updateRule: vi.fn(async () => row), removeRule: vi.fn(async () => undefined),
    };
    const d = { view: { installId: 'i1', serverId: 's1' }, manifest: { name: 'Boards', capabilities: ['access.scoped'], rules: { manage_action: 'manage' } }, me: { actions }, owner: {}, emit: vi.fn(), token: 't', api } as unknown as AbilityDeps;
    return { d, api, h: scopedAbility.handlers(d) };
};
const call = async (h: ReturnType<typeof deps>['h'], m: string, p: unknown = {}) => h[m](p as never);

describe('scoped: rules per item (§41)', () => {
    it('the app gets ids and counts, never who', async () => {
        const { h, d } = deps([]);
        expect(await call(h, 'access.rules')).toEqual({ rules: [{ rule_id: 'rule-aaaa', summary: { roles: 1, people: 2 } }, { rule_id: 'rule-bbbb', summary: { roles: 0, people: 0 } }] });
        expect(await call(h, 'access.mine', { ids: ['rule-aaaa', 'rule-bbbb', 'rule-none'] })).toEqual({ ids: ['rule-aaaa'] });
        scopedAbility.dispose(d.owner);
    });

    it('without the manage action: no window, no removal', async () => {
        const { h, api, d } = deps([]);
        await expect(call(h, 'access.pick', { title: 'Gear' })).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        await expect(call(h, 'access.remove', { id: 'rule-aaaa' })).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        expect(currentRuleAsk()).toBeNull();
        expect(api.removeRule).not.toHaveBeenCalled();
        scopedAbility.dispose(d.owner);
    });

    it('the window opens with what is saved; closed without saving saves nothing', async () => {
        const { h, api, d } = deps();
        const p = call(h, 'access.pick', { id: 'rule-aaaa', title: 'Gear' });
        await vi.waitFor(() => expect(currentRuleAsk()).not.toBeNull());
        expect(currentRuleAsk()!.ask).toMatchObject({ app: 'Boards', title: 'Gear', roleIds: ['r1'], userIds: ['u1', 'u2'], isNew: false });
        await expect(call(h, 'access.pick', { title: 'Other' })).rejects.toMatchObject({ code: 'MINIAPP_RATE_LIMITED' });
        currentRuleAsk()!.answer(null);
        expect(await p).toBeNull();
        expect(api.updateRule).not.toHaveBeenCalled();
        scopedAbility.dispose(d.owner);
    });

    it('saving a new rule answers its id and counts; closing the app closes its window', async () => {
        const { h, api, d } = deps();
        const p = call(h, 'access.pick', { title: 'Gear' });
        await vi.waitFor(() => expect(currentRuleAsk()).not.toBeNull());
        currentRuleAsk()!.answer({ roleIds: ['r9'], userIds: [] });
        expect(await p).toEqual({ rule_id: 'rule-cccc', summary: { roles: 1, people: 2 } });
        expect(api.createRule).toHaveBeenCalledWith('t', 'i1', { role_ids: ['r9'], user_ids: [] });
        const q = call(h, 'access.pick', { title: 'Gear' });
        await vi.waitFor(() => expect(currentRuleAsk()).not.toBeNull());
        scopedAbility.dispose(d.owner);
        expect(await q).toBeNull();
        expect(currentRuleAsk()).toBeNull();
    });

    it('a rule that is not there is not found, and a change on the server is told to the app', async () => {
        const { h, d } = deps();
        await expect(call(h, 'access.pick', { id: 'rule-none', title: 'x' })).rejects.toMatchObject({ code: 'MINIAPP_NOT_FOUND' });
        expect(await scopedAbility.onPush!({ install_id: 'i1', ability: 'scoped', what: 'changed', data: {} }, d)).toEqual([['access.changed', {}]]);
        scopedAbility.dispose(d.owner);
    });
});
