// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Miniapps } from '@cipherline/shared';
import { createAbilities, DESKTOP_ABILITIES } from '../registry';
import { setAbilitiesOff } from '../off';
import { stubAbility } from '../stub';
import type { AbilityDeps, DesktopAbility } from '../types';

const deps = (me: Record<string, unknown> = {}) => ({ view: { installId: 'i1' }, manifest: { capabilities: [] }, me, owner: {}, emit: vi.fn() }) as unknown as AbilityDeps;

/** A stand-in that is switched on, so the wrapping can be seen. */
function working(name: Miniapps.AbilityName, dispose = vi.fn()): DesktopAbility {
    return {
        name, methods: ['x.do'], features: () => [...Miniapps.ABILITIES[name].features],
        handlers: (d) => ({ 'x.do': async () => { d.emit('features.changed'); return { ok: true }; } }),
        onPush: async () => [['account.changed', {}]], dispose,
    };
}

afterEach(() => setAbilitiesOff([]));

describe('the ability registry (§31)', () => {
    it('every ability is there, and a stub announces nothing and answers "not available"', async () => {
        expect(DESKTOP_ABILITIES.map((a) => a.name).sort()).toEqual([...Miniapps.ABILITY_NAMES].sort());
        const f = createAbilities(deps(), Miniapps.ABILITY_NAMES.map((n) => stubAbility(n)));
        expect(f.features()).toEqual([]);
        /** Built ones answer for themselves (their own tests); add an ability here when its stub is replaced. */
        const built: Miniapps.AbilityName[] = ['message', 'scoped', 'status', 'proximity'];
        for (const m of Object.keys(Miniapps.ABILITY_METHODS).filter((x) => !built.includes(Miniapps.abilityOfMethod(x)!))) {
            expect(f.handlers[m], m).toBeTypeOf('function');
            // Built abilities (§35, §36) have their own tests; the rest still answer as stubs.
            if (['identity', 'account'].includes(Miniapps.abilityOfMethod(m) ?? '')) continue;
            await expect((async () => f.handlers[m]({}))()).rejects.toMatchObject({ code: 'MINIAPP_UNSUPPORTED' });
        }
    });

    it('switched off while the app is open: not announced, refuses, no events, lets go; and back on', async () => {
        const dispose = vi.fn();
        const d = deps();
        const f = createAbilities(d, [working('account', dispose)]);
        expect(f.features()).toContain('account.link');
        setAbilitiesOff(['account']);
        expect(f.features()).toEqual([]);
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(() => f.handlers['x.do']({})).toThrow(/switched this off/);
        expect(await f.onPush({ install_id: 'i1', ability: 'account', what: 'changed', data: {} })).toEqual([]);
        setAbilitiesOff([]);
        await expect(f.handlers['x.do']({})).resolves.toEqual({ ok: true });
        expect(f.features()).toContain('account.link');
    });

    it('an older server that says nothing changes nothing', () => {
        setAbilitiesOff(['helper']);
        setAbilitiesOff(undefined);
        const f = createAbilities(deps(), [working('helper')]);
        expect(f.features()).toEqual([]);
    });

    it('what a member under 18 may not use in an app that is not reviewed reads like off, for that frame only', () => {
        const blocked = createAbilities(deps({ abilities_blocked: ['status'] }), [working('status')]);
        expect(blocked.features()).toEqual([]);
        expect(() => blocked.handlers['x.do']({})).toThrow(/x\.do: not available to you in this app/);
        expect(createAbilities(deps(), [working('status')]).features()).toContain('status');
    });
});
