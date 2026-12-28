import { describe, expect, it } from 'vitest';
import { BLUEPRINT_FEATURE_TAGS, TEMPLATES, validateBlueprint, type BlueprintCapabilities, type BlueprintV1 } from '@cipherline/shared';
import { buildExport, exportFilename, friendlyIssue, NEVER_INCLUDED, parseSetupFile } from './exportSetup';

const caps = (live: readonly string[] = BLUEPRINT_FEATURE_TAGS): BlueprintCapabilities => ({ schema: 'cipherline.blueprint/v1', live: [...live], not_live: [], limits: { max_new_channels: 50, max_new_roles: 25, max_bytes: 1_100_000 } });
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/** A template turned into the API's DESCRIBED form: ids on every object, @everyone listed, ids inside the documents. */
function described(bp: BlueprintV1): BlueprintV1 {
    const d = clone(bp);
    let n = 0;
    const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    const roleId = new Map<string, string>(), chId = new Map<string, string>();
    d.structure!.roles = [{ ref: 'r:everyone', id: id(), name: '@everyone', color: null, hoisted: false, mentionable: false, permissions: d.structure!.everyone_permissions!, position: 0 }, ...d.structure!.roles.map((r) => ({ ...r, id: id() }))];
    for (const r of d.structure!.roles) roleId.set(r.ref, r.id!);
    d.structure!.categories = d.structure!.categories.map((c) => ({ ...c, id: id() }));
    d.structure!.channels = d.structure!.channels.map((c) => ({ ...c, id: id() }));
    for (const c of d.structure!.channels) chId.set(c.ref, c.id!);
    const swap = (s: string) => roleId.get(s) ?? chId.get(s) ?? s;
    const walk = (v: unknown, key?: string): unknown => Array.isArray(v) ? v.map((x) => (typeof x === 'string' && /role|channel/.test(key ?? '') ? swap(x) : walk(x, key))) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' && /role_id|channel_id/.test(k) ? swap(x) : walk(x, k)])) : v;
    if (d.automations) d.automations = d.automations.map((a) => ({ ...a, doc: walk(a.doc) as never, id: id() }));
    if (d.role_menus) d.role_menus = d.role_menus.map((m) => ({ ...m, menu: walk(m.menu) as never, id: id() }));
    return d;
}

describe('Export setup', () => {
    it('is a valid, portable blueprint that names no server, role, channel or user id', () => {
        for (const t of TEMPLATES) {
            const { doc } = buildExport(described(t.blueprint), null, '1.2.3', new Date('2026-11-27T00:00:00Z'));
            expect(validateBlueprint(doc, { where: 'client' }).errors).toEqual([]);
            expect(JSON.stringify(doc)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}/);
            expect(doc.meta.exported_from).toEqual({ app_version: '1.2.3', at: '2026-11-27T00:00:00.000Z' });
        }
    });

    it('carries this device’s rules as definitions, with channel and role ids turned back into refs, and only DECLARATIONS of lists (never a word)', () => {
        const d = described(TEMPLATES.find((t) => t.id === 'support')!.blueprint);
        const chan = d.structure!.channels.find((c) => c.name === 'rules')!.id!;
        const role = d.structure!.roles.find((r) => r.name === 'Member')!.id!;
        const out = buildExport(d, {
            rules: [
                { id: 'preset.invite_links', kind: 'links', name: 'Block invite links', scope: { channels: 'include', channel_ids: [chan] }, exempt_roles: [role], actions: [{ type: 'block' }] },
                { id: 'preset.slurs', kind: 'keywords', name: 'gone', exempt_roles: ['ffffffff-ffff-4fff-8fff-ffffffffffff'] },
            ],
            lists: [
                { id: 'preset.scam_domains', name: 'Known scam sites', kind: 'domains', source: 'inline' },
                { id: 'custom.words', name: 'Crisis words', kind: 'keywords', source: 'client_part' },
                { id: 'mine.inline', name: 'Hidden', kind: 'keywords', source: 'inline' },
            ],
        }, '1.0.0');
        const rule = (out.doc.rules!.rules as Array<Record<string, unknown>>)[0] as { scope: { channel_ids: string[] }; exempt_roles: string[] };
        expect(rule.scope.channel_ids).toEqual(['c:rules']);
        expect(rule.exempt_roles).toEqual(['r:member']);
        expect(out.doc.rules!.rules).toHaveLength(1); // the filter that points at a deleted role was left out, with a warning
        expect(out.warnings.join(' ')).toMatch(/points at a channel or role that no longer exists/);
        expect(out.doc.rules!.lists).toEqual([
            { id: 'preset.scam_domains', name: 'Known scam sites', kind: 'domains', source: 'preset' },
            { id: 'custom.words', name: 'Crisis words', kind: 'keywords', source: 'client_part' },
        ]);
        expect(out.warnings.join(' ')).toMatch(/Word lists are never exported/);
        expect(validateBlueprint(out.doc, { where: 'client' }).errors).toEqual([]);
    });

    it('lists what is never included, and names the file sensibly', () => {
        expect(NEVER_INCLUDED).toEqual(expect.arrayContaining(['Members and their roles', 'Messages, pins and files', 'Encryption keys', 'Word lists (only their names)']));
        expect(exportFilename('My Gaming Server!')).toBe('my-gaming-server.cipherline-server.json');
        expect(exportFilename('')).toBe('server.cipherline-server.json');
    });
});

describe('a server’s moderation settings survive Save setup → Import', () => {
    const moderation = (channelId: string) => ({
        landing: { channel_id: channelId },
        automod: { allow_kick_ban: true, bypass_action: 'delete_ban', bypass_timeout_s: 7200 },
        spam: { flood: { enabled: true, messages: 8, window_s: 20, action: 'timeout', timeout_s: 120, test_only: false } },
    });

    it('the saved file takes the welcome channel as a ref and is accepted unchanged', () => {
        const d = described(TEMPLATES[0].blueprint);
        const chan = d.structure!.channels.find((c) => c.kind === 'text')!;
        const { doc, warnings } = buildExport({ ...d, moderation: moderation(chan.id!) as never }, null, '1.0.0');
        expect(warnings).toEqual([]);
        expect(doc.moderation).toEqual(moderation(chan.ref));
        const parsed = parseSetupFile(JSON.stringify(doc), caps());
        expect(parsed.ok ? [] : parsed.problems).toEqual([]);
    });
});

describe('Import setup: validate before anything is planned', () => {
    const file = (v: unknown) => JSON.stringify(v);
    it('accepts a template-shaped file', () => {
        const r = parseSetupFile(file(TEMPLATES[0].blueprint), caps());
        expect(r.ok).toBe(true);
    });

    it('says plainly when it is not JSON, not a Cipherline file, or from a newer Cipherline', () => {
        expect(parseSetupFile('not json', caps())).toEqual({ ok: false, problems: [expect.stringMatching(/couldn’t be read as JSON/)] });
        expect(parseSetupFile(file({ hello: 1 }), caps())).toEqual({ ok: false, problems: ['This is not a Cipherline setup file.'] });
        expect(parseSetupFile(file({ schema: 'cipherline.blueprint/v2' }), caps())).toEqual({ ok: false, problems: [expect.stringMatching(/newer Cipherline/)] });
    });

    it('lists the problems with a friendly place, capped at eight', () => {
        const bad = clone(TEMPLATES[0].blueprint);
        bad.structure!.channels = bad.structure!.channels.map((c) => ({ ...c, name: '' }));
        const r = parseSetupFile(file(bad), caps());
        expect(r.ok).toBe(false);
        if (!r.ok) { expect(r.problems.length).toBe(9); expect(r.problems[0]).toMatch(/^Channel 1: /); expect(r.problems[8]).toMatch(/more problems/); }
    });

    it('refuses a setup that needs features this server does not have yet (the same gate as the API)', () => {
        const r = parseSetupFile(file(TEMPLATES[0].blueprint), caps(BLUEPRINT_FEATURE_TAGS.filter((t) => t !== 'automations@1')));
        expect(r.ok).toBe(false);
        expect(parseSetupFile(file(TEMPLATES[0].blueprint), null).ok).toBe(false); // capabilities unknown: fail closed
    });

    it('refuses word-list contents, ids and a file that is far too large', () => {
        const withWords = clone(TEMPLATES.find((t) => t.id === 'support')!.blueprint);
        (withWords.rules!.lists[1] as Record<string, unknown>).entries = ['secret'];
        const r = parseSetupFile(file(withWords), caps());
        expect(r.ok).toBe(false);
        expect(parseSetupFile('x'.repeat(1_200_000), caps())).toEqual({ ok: false, problems: ['That file is too large to be a Cipherline setup.'] });
        expect(friendlyIssue({ path: 'structure.roles[2].name', code: 'NAME', message: 'bad' })).toBe('Role 3: bad');
    });
});

describe('a server with apps can save its setup and import it (app channels are left out)', () => {
    const NOTE = 'Apps can’t be part of a setup file, so their channels were left out. Add the apps again after applying it.';
    /** A template with an app in a category of its own, one loose in a shared category, and things that point at them. */
    function withApps(): BlueprintV1 {
        const d = clone(TEMPLATES.find((t) => t.id === 'gaming')!.blueprint);
        const s = d.structure!;
        const text = s.channels.find((c) => c.kind === 'text' && c.category)!;
        s.categories.push({ ref: 'k:apps', name: 'Apps only', kind: 'text', position: 90000, overrides: [] } as never);
        s.channels.push(
            { ref: 'c:board', name: 'Board', kind: 'app', category: 'k:apps', position: 1000, overrides: [] },
            { ref: 'c:flip', name: 'Table Flip', kind: 'app', category: text.category, position: text.position - 1, overrides: [] },
        );
        s.dividers = [...(s.dividers ?? []), { ref: 'd:x', category: text.category, style: 'line', before: 'c:flip' } as never];
        d.activity = { enabled: true, leaderboard: true, excluded_channels: ['c:board', text.ref], tz: 'UTC' } as never;
        return d;
    }
    const channelNames = (d: BlueprintV1) => d.structure!.channels.map((c) => c.name);

    it('Save setup leaves them out, says so, and keeps the category that held only apps', () => {
        const out = buildExport(described(withApps()), null, '1.0.0');
        expect(channelNames(out.doc)).not.toEqual(expect.arrayContaining(['Board']));
        expect(channelNames(out.doc)).not.toContain('Table Flip');
        expect(out.doc.structure!.categories.map((c) => c.name)).toContain('Apps only');
        expect(out.warnings).toContain(NOTE);
        expect(validateBlueprint(out.doc, { where: 'client' }).errors).toEqual([]);
        const back = parseSetupFile(JSON.stringify(out.doc), caps());
        expect(back).toMatchObject({ ok: true, notes: [] });
    });

    it('a file saved before this is read without them, with the same note, never refused', () => {
        const old = withApps();
        const text = old.structure!.channels.find((c) => c.kind === 'text')!.ref;
        old.rules = { rules: [{ id: 'preset.invite_links', kind: 'links', name: 'Block invite links', scope: { channels: 'exclude', channel_ids: ['c:board', text] }, exempt_roles: [], actions: [{ type: 'block' }] }], lists: [] };
        old.meta.features = [...old.meta.features, 'rules@1'].filter((v, i, a) => a.indexOf(v) === i);
        const back = parseSetupFile(JSON.stringify(old), caps());
        expect(back.ok ? [] : back.problems).toEqual([]);
        if (!back.ok) return;
        expect(back.notes).toEqual([NOTE]);
        expect(channelNames(back.doc)).not.toContain('Board');
        expect(back.doc.structure!.categories.map((c) => c.name)).toContain('Apps only');
        expect(JSON.stringify(back.doc)).not.toMatch(/"c:(board|flip)"/);
    });
});
