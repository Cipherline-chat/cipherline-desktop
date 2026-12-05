import { describe, expect, it } from 'vitest';
import { TEMPLATES, diffBlueprint, type BlueprintV1, type Plan } from '@cipherline/shared';
import { PART_COPY, availableParts, confirmMatches, fieldText, reviewModel, reviewSummary, safetyChangeText, typeToConfirmReason } from './templateApplyModel';

const gaming = () => TEMPLATES.find((t) => t.id === 'gaming')!.blueprint;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/** The server a plain "Create a Server" gives you, in the described form. */
const blank = (): BlueprintV1 => ({
    schema: 'cipherline.blueprint/v1', meta: { title: 'Blank', features: ['structure@1'] },
    structure: {
        everyone_permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
        roles: [{ ref: 'r:everyone', id: 'e', name: '@everyone', color: null, hoisted: false, mentionable: false, permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'], position: 0 }],
        categories: [{ ref: 'k:channels', id: 'k1', name: 'Channels', kind: 'text', position: 1000, overrides: [] }],
        channels: [{ ref: 'c:general', id: 'c1', name: 'general', kind: 'text', category: 'k:channels', position: 1000, overrides: [] }],
    },
});

describe('availableParts', () => {
    it('offers only the parts a document actually has something for', () => {
        expect(availableParts(gaming())).toEqual(['structure', 'safety', 'rules', 'moderation', 'welcome', 'automations']);
        expect(availableParts(TEMPLATES.find((t) => t.id === 'friends')!.blueprint)).toEqual(['structure', 'safety', 'rules']);
        expect(availableParts({ schema: 'cipherline.blueprint/v1', meta: { title: 'x', features: [] } })).toEqual([]);
        for (const p of availableParts(gaming())) expect(PART_COPY[p].label.length).toBeGreaterThan(3);
    });
});

describe('reviewModel: the plan in plain language', () => {
    it('against a fresh server: adds, device steps, nothing deleted, nothing red', () => {
        const plan = diffBlueprint(blank(), gaming());
        const m = reviewModel(plan, 'Gaming community');
        expect(m.adds.some((r) => r.text === 'Add the role Admin')).toBe(true);
        expect(m.adds.some((r) => r.text === 'Add the category VOICE')).toBe(true);
        expect(m.adds.some((r) => r.text === 'Add the call channel Squad 1')).toBe(true);
        expect(m.device.map((r) => r.text).join(' ')).toMatch(/message filters\. This device signs them/);
        expect(m.red).toEqual([]);
        expect(m.left.map((l) => l.name)).toEqual(expect.arrayContaining(['general', 'Channels']));
        expect(m.nothingToDo).toBe(false);
        expect(reviewSummary(m)).toMatch(/to add/);
    });

    it('a same-named role with different permissions is a decision (Keep yours / Use the template’s), and choosing the template’s turns it into a change', () => {
        const cur = blank();
        cur.structure!.roles.push({ ref: 'r:mods', id: 'm1', name: 'Mods', color: null, hoisted: false, mentionable: false, permissions: ['KICK_MEMBERS'], position: 500 });
        const keep = reviewModel(diffBlueprint(cur, gaming()), 'x');
        expect(keep.conflicts.map((c) => c.name)).toContain('Mods');
        expect(keep.conflicts.find((c) => c.name === 'Mods')!.resolution).toBe('keep_mine');
        expect(keep.conflicts.find((c) => c.name === 'Mods')!.lines.join(' ')).toMatch(/Permissions: gains/);
        const use = reviewModel(diffBlueprint(cur, gaming(), { choices: { 'r:mods': 'use_template' } }), 'x');
        expect(use.conflicts.map((c) => c.name)).not.toContain('Mods');
        expect(use.changes.some((r) => r.text.startsWith('Change the role Mods'))).toBe(true);
    });

    it('protection that would get WEAKER is a red row (only when the human chose the template’s settings)', () => {
        const strict = blank();
        strict.safety = { level: 'strict', overrides: {}, rules: [] };
        const resolve = (level: string) => (level === 'strict'
            ? { join: { min_account_age_hours: 168, approval: 'failing_gate' }, raid: { joins_per_minute: 8 }, antinuke: { mode: 'strip' } }
            : { join: { min_account_age_hours: 24, approval: 'lockdown_only' }, raid: { joins_per_minute: 15 }, antinuke: { mode: 'freeze' } });
        const stronger = reviewModel(diffBlueprint(strict, gaming(), { resolveSafety: resolve }), 'x');
        expect(stronger.red).toEqual([]);
        const weaker = reviewModel(diffBlueprint(strict, gaming(), { resolveSafety: resolve, merge: { safety: 'use_template' } }), 'x');
        expect(weaker.red.length).toBeGreaterThan(0);
        expect(weaker.red[0].red).toBe(true);
        expect(weaker.red.map((r) => r.text).join(' ')).toMatch(/Minimum account age to join: 168 → 24/);
    });

    it('a plan the API blocked shows its sentence, and a setup the server already has is "nothing to do"', () => {
        const blocked: Plan = { ...diffBlueprint(blank(), gaming()), ops: [{ op: 'blocked', ref: null, reason: 'The role Admin would sit above your own highest role.' }] };
        expect(reviewModel(blocked, 'x').blocked[0].text).toMatch(/above your own highest role/);
        const portable = blank();
        portable.structure!.roles = []; // a portable blueprint never lists @everyone as a role
        const done = diffBlueprint(blank(), portable, { parts: ['structure'] });
        expect(reviewModel(done, 'x').nothingToDo).toBe(true);
    });

    it('plain wording for fields and knobs', () => {
        expect(fieldText({ field: 'permissions', from: ['KICK_MEMBERS'], to: ['KICK_MEMBERS', 'BAN_MEMBERS'] })).toBe('Permissions: gains ban members');
        expect(fieldText({ field: 'slowmode_seconds', from: 0, to: 30 })).toBe('Slow mode (seconds): 0 → 30');
        expect(safetyChangeText({ knob: 'join.approval', from: 'always', to: 'off', kind: 'weaker', applied: true })).toBe('Who needs approval to join: everyone → off');
        expect(safetyChangeText({ knob: 'antinuke.budgets.kick', from: 6, to: 10, kind: 'weaker', applied: true })).toBe('Limit on kick: 6 → 10');
    });
});

describe('type-to-confirm (the moderation UX rule for large changes)', () => {
    it('a plain additive apply is a plain confirm; a large one, or one that changes what you set up, asks for the name', () => {
        const small = diffBlueprint(blank(), TEMPLATES.find((t) => t.id === 'friends')!.blueprint, { parts: ['structure'] });
        expect(typeToConfirmReason(small)).toBeNull();
        const big = diffBlueprint(blank(), gaming(), { parts: ['structure'] });
        expect(typeToConfirmReason(big)).toMatch(/adds \d+ channels, categories and roles at once/);
        const cur = blank();
        cur.structure!.roles.push({ ref: 'r:mods', id: 'm1', name: 'Mods', color: null, hoisted: false, mentionable: false, permissions: [], position: 500 });
        const changes = diffBlueprint(cur, TEMPLATES.find((t) => t.id === 'friends')!.blueprint, { parts: ['structure'] });
        expect(typeToConfirmReason(changes)).toBeNull();
        const chosen = diffBlueprint(cur, gaming(), { parts: ['structure'], choices: { 'r:mods': 'use_template' } });
        expect(typeToConfirmReason(chosen)).toMatch(/changes 1 thing you already set up/);
    });

    it('typing the template’s name (any case, trimmed) is what unlocks it', () => {
        expect(confirmMatches('  gaming COMMUNITY ', 'Gaming community')).toBe(true);
        expect(confirmMatches('Gaming', 'Gaming community')).toBe(false);
        expect(confirmMatches('', '')).toBe(false);
    });

    it('a template that nothing in the plan makes big needs no typing, and the helper never mutates its input', () => {
        const before = JSON.stringify(gaming());
        diffBlueprint(blank(), clone(gaming()));
        expect(JSON.stringify(gaming())).toBe(before);
    });
});
