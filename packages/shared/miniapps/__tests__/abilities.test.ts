import { describe, expect, it } from 'vitest';
import {
    ABILITIES, ABILITY_CAPABILITIES, ABILITY_METHODS, ABILITY_NAMES, BRIDGE_METHODS, CAPABILITIES, abilityOfCapability,
    abilityOfMethod, featuresWithout, parseAbilitiesOff, parseRequest, validateManifest,
} from '../index';

const base = () => ({
    manifest_version: 1, id: 'cl.example', name: 'Example', version: '1.0.0', description: 'An example app', icon: 'icon.png',
    age_rating: '0+', kind: 'connected', domains: ['app.example.org'], bridge: 1, entry: 'index.html', platforms: ['desktop'],
    sessions: { shared: true }, layouts: ['center'], capabilities: [] as string[],
    actions: [{ id: 'things.add', label: 'Add things', default: 'everyone' }],
}) as Record<string, any>;

/** The extra block a capability asks for. */
const block: Record<string, Record<string, unknown>> = {
    helper: { helper: { calls: [{ name: 'start_race', label: 'Start a race', action: 'things.add' }] } },
    'message.pick': { message_actions: [{ id: 'save', label: 'Save to Example' }] },
    'access.scoped': { rules: { manage_action: 'things.add' } },
};

describe('abilities (§31)', () => {
    it('one contract per name, every capability and method in exactly one, all collected into the bridge', () => {
        expect(Object.keys(ABILITIES).sort()).toEqual([...ABILITY_NAMES].sort());
        for (const c of ABILITY_CAPABILITIES) {
            expect(CAPABILITIES).toContain(c);
            expect(abilityOfCapability(c)).toBeDefined();
        }
        for (const m of Object.keys(ABILITY_METHODS)) {
            expect(BRIDGE_METHODS[m]).toBe(ABILITY_METHODS[m]);
            expect(abilityOfMethod(m)).toBeDefined();
        }
    });

    it.each([...ABILITY_CAPABILITIES])('accepts a manifest that asks for %s', (cap) => {
        expect(validateManifest({ ...base(), capabilities: [cap], ...block[cap] })).toMatchObject({ ok: true });
    });

    it.each(Object.keys(block))('%s without its block, and its block without it, are refused', (cap) => {
        expect(validateManifest({ ...base(), capabilities: [cap] }).ok).toBe(false);
        expect(validateManifest({ ...base(), ...block[cap] }).ok).toBe(false);
    });

    it('an app can declare 128 helper calls with the longest names and labels, not 129', () => {
        const calls = (n: number) => Array.from({ length: n }, (_, i) => ({
            name: `home-assistant.${String(i).padStart(3, '0')}${'x'.repeat(20)}`, label: 'L'.repeat(48), action: 'things.add', risky: true,
        }));
        const withCalls = (n: number) => validateManifest({ ...base(), capabilities: ['helper'], helper: { calls: calls(n) } });
        expect(withCalls(128)).toMatchObject({ ok: true });
        expect(withCalls(129).ok).toBe(false);
    });

    it('unknown capabilities, fields and methods are refused', () => {
        expect(validateManifest({ ...base(), capabilities: ['run.anything'] }).ok).toBe(false);
        expect(validateManifest({ ...base(), programs: [] }).ok).toBe(false);
        expect(validateManifest({ ...base(), capabilities: ['helper'], helper: { calls: [], exec: 'x' } }).ok).toBe(false);
        expect(parseRequest({ v: 1, id: '1', m: 'helper.exec', p: {} }).ok).toBe(false);
    });

    it('net.transfer and identity are for connected apps', () => {
        const local = { ...base(), kind: 'on_device', domains: undefined };
        delete (local as Record<string, unknown>).domains;
        expect(validateManifest({ ...local, capabilities: ['net.transfer'] }).ok).toBe(false);
        expect(validateManifest({ ...local, capabilities: ['identity'] }).ok).toBe(false);
    });

    it('an app written before this stays valid', () => {
        expect(validateManifest(base())).toMatchObject({ ok: true });
        const { domains: _domains, ...rest } = base();
        expect(validateManifest({ ...rest, kind: 'on_device' })).toMatchObject({ ok: true });
    });

    it('a switched-off ability takes all its words out of features; junk in the list is ignored', () => {
        const all = ABILITY_NAMES.flatMap((n) => ABILITIES[n].features);
        expect(featuresWithout([...all, 'members'], [...ABILITY_NAMES])).toEqual(['members']);
        expect(parseAbilitiesOff(['helper', 'nope', 7, null])).toEqual(['helper']);
        expect(parseAbilitiesOff('helper')).toEqual([]);
    });
});
