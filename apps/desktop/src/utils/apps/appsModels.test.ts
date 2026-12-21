import { describe, expect, it } from 'vitest';
import { Bots } from '@cipherline/shared';
import { buildRenderBody, isEmptyBody, safeAppName } from './appMessageModel';
import {
    buildAutocompleteData, buildCommandData, checkAll, checkOption, commandQuery, filterEntries, flattenCommands, parseChoices,
    parsePalette, usedCommandLabel,
} from './commandModel';
import { parseModal, modalSubmitData, fieldError } from './modalModel';
import { parseInstallLink } from './installLink';

const T = Bots.ApplicationCommandOptionType;
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('buildRenderBody', () => {
    const pic = (over: Record<string, unknown> = {}) => ({
        id: '77777777-7777-4777-8777-777777777777', filename: 'cat.png', content_type: 'image/png', size: 10, width: 4, height: 3,
        cl_blob_id: '77777777-7777-4777-8777-777777777777', cl_file_key_b64: 'a2V5', cl_file_nonce_b64: 'bm9uY2U=', ...over,
    });
    it("a bot's picture carries the sender's adult-content label to the viewer, like a member's picture", () => {
        const b = buildRenderBody({ attachments: [pic({ cl_explicit: 'explicit' }), pic({ filename: 'b.png', cl_explicit: 'suggestive' }), pic({ filename: 'c.png' }), pic({ filename: 'd.png', cl_explicit: 'clean-trust-me' })] }, { renderCardStyle: false })!;
        expect(b.images.map((i) => [i.filename, i.explicit])).toEqual([['cat.png', 'explicit'], ['b.png', 'suggestive'], ['c.png', null], ['d.png', null]]);
        expect(b.files).toEqual([]);
        const e = buildRenderBody({ embeds: [{ image: { url: 'attachment://cat.png' } }], attachments: [pic({ cl_explicit: 'explicit' })] }, { renderCardStyle: false })!;
        expect(e.embeds[0]!.image?.explicit).toBe('explicit');
        expect(e.images).toEqual([]);
    });
    it('a non-picture attachment stays a file row', () => {
        const b = buildRenderBody({ attachments: [pic({ content_type: 'application/pdf', filename: 'a.pdf' })] }, { renderCardStyle: false })!;
        expect(b.images).toEqual([]);
        expect(b.files.map((f) => f.filename)).toEqual(['a.pdf']);
    });

    it('keeps content and a rich embed, drops a non-https link', () => {
        const b = buildRenderBody({
            content: 'hello',
            embeds: [{ title: 'T', url: 'javascript:alert(1)', description: 'd', color: 0xff0000, fields: [{ name: 'a', value: 'b', inline: true }] }],
        }, { renderCardStyle: false })!;
        expect(b.content).toBe('hello');
        expect(b.embeds).toHaveLength(1);
        expect(b.embeds[0].url).toBeNull();
        expect(b.embeds[0].color).toBe('#ff0000');
        expect(b.embeds[0].fields[0]).toEqual({ name: 'a', value: 'b', inline: true });
    });

    it('caps a row at 5 buttons and collects custom ids', () => {
        const buttons = Array.from({ length: 7 }, (_, i) => ({ type: 2, style: 1, label: `b${i}`, custom_id: `id${i}` }));
        const b = buildRenderBody({ components: [{ type: 1, components: buttons }] }, { renderCardStyle: false })!;
        const row = b.components[0] as { kind: 'row'; children: unknown[] };
        expect(row.kind).toBe('row');
        expect(row.children.length).toBeLessThanOrEqual(5);
        expect(b.customIds.has('id0')).toBe(true);
    });

    it('ignores V2-only components without the V2 flag', () => {
        const b = buildRenderBody({ components: [{ type: 10, content: 'v2 text' }] }, { renderCardStyle: false })!;
        expect(b.v2).toBe(false);
        expect(b.components.find((c) => c.kind === 'text')).toBeUndefined();
    });

    it('renders V2 text with the flag, and hides content then', () => {
        const b = buildRenderBody({ flags: Bots.MessageFlags.IsComponentsV2, content: 'x', components: [{ type: 10, content: 'v2 text' }] }, { renderCardStyle: false })!;
        expect(b.v2).toBe(true);
        expect(b.content).toBe('');
        expect(b.components[0]).toEqual({ kind: 'text', content: 'v2 text' });
    });

    it('passes card_style only when main said it may render', () => {
        const raw = { content: 'x', cl_card_style: { v: 1 } };
        expect(buildRenderBody(raw, { renderCardStyle: false })!.cardStyle).toBeNull();
        expect(buildRenderBody(raw, { renderCardStyle: true })!.cardStyle).toEqual({ v: 1 });
    });

    it('never draws an image that is not an encrypted attachment', () => {
        const b = buildRenderBody({ embeds: [{ title: 't', image: { url: 'https://evil.example/pixel.png' } }] }, { renderCardStyle: false })!;
        expect(b.embeds[0].image).toBeNull();
    });

    it('is null for a non-object and empty for nothing visible', () => {
        expect(buildRenderBody('nope', { renderCardStyle: false })).toBeNull();
        expect(isEmptyBody(buildRenderBody({}, { renderCardStyle: false })!)).toBe(true);
    });
});

describe('safeAppName', () => {
    it('refuses names that pass as Cipherline or staff', () => {
        expect(safeAppName('Cipherline Staff', 'App')).toBe('App');
        expect(safeAppName('  System ', 'App')).toBe('App');
        expect(safeAppName('C i p h e r l i n e', 'App')).toBe('App');
        expect(safeAppName('Ticket Bot', 'App')).toBe('Ticket Bot');
    });
    it('strips invisible and direction characters', () => {
        expect(safeAppName('Bad‮Bot​', 'App')).toBe('BadBot');
        expect(safeAppName('​', 'App')).toBe('App');
    });
});

const palette = {
    applications: [{
        id: UUID(1), name: 'Ticketbot', avatar: null, verified: true, bot_user_id: UUID(2),
        commands: [
            { id: UUID(10), name: 'ping', description: 'Pong', type: 1 },
            {
                id: UUID(11), name: 'ticket', description: 'Tickets', type: 1, options: [
                    { type: T.SubCommand, name: 'open', description: 'Open one', options: [{ type: T.String, name: 'topic', description: 'What', required: true, max_length: 10 }, { type: T.Integer, name: 'priority', description: 'P', min_value: 1, max_value: 3 }] },
                    { type: T.SubCommandGroup, name: 'admin', description: 'A', options: [{ type: T.SubCommand, name: 'close', description: 'Close', options: [{ type: T.User, name: 'who', description: 'W', required: true }] }] },
                ],
            },
            { id: 'not-a-name', name: 'Bad Name!', description: 'x', type: 1 },
        ],
    }],
};

describe('command model', () => {
    const apps = parsePalette(palette);
    const entries = flattenCommands(apps);

    it('parses the palette and flattens sub-commands', () => {
        expect(apps).toHaveLength(1);
        expect(entries.map((e) => e.fullName).sort()).toEqual(['ping', 'ticket admin close', 'ticket open']);
    });

    it('reads the query and filters by prefix first', () => {
        expect(commandQuery('/ti')).toBe('ti');
        expect(commandQuery('hello')).toBeNull();
        expect(filterEntries(entries, 'op')[0].fullName).toBe('ticket open');
        expect(filterEntries(entries, 'pi')[0].fullName).toBe('ping');
    });

    it('validates options with member-facing messages', () => {
        const open = entries.find((e) => e.fullName === 'ticket open')!;
        expect(checkOption(open.options[0], { raw: 'x'.repeat(11) }).ok).toBe(false);
        expect(checkOption(open.options[1], { raw: '4' })).toEqual({ ok: false, error: 'The largest allowed is 3.' });
        expect(checkOption(open.options[1], { raw: '2' })).toEqual({ ok: true, value: 2 });
        expect(checkAll(open, {}).missing).toEqual(['topic']);
    });

    it('nests the data like Discord', () => {
        const close = entries.find((e) => e.fullName === 'ticket admin close')!;
        const { filled } = checkAll(close, { who: { raw: UUID(5) } });
        const data = buildCommandData(close, filled);
        expect(data).toMatchObject({ name: 'ticket', options: [{ name: 'admin', type: T.SubCommandGroup, options: [{ name: 'close', type: T.SubCommand, options: [{ name: 'who', value: UUID(5) }] }] }] });
        expect(usedCommandLabel(data)).toBe('/ticket admin close');
        const ac = buildAutocompleteData(entries.find((e) => e.fullName === 'ticket open')!, { topic: { raw: 'he' } }, 'topic');
        expect(JSON.stringify(ac)).toContain('"focused":true');
    });

    it('reads autocomplete choices defensively', () => {
        expect(parseChoices({ choices: [{ name: 'a', value: 'b' }, { name: '', value: 1 }, { name: 'n', value: {} }] })).toEqual([{ name: 'a', value: 'b' }]);
        expect(parseChoices(null)).toEqual([]);
    });
});

describe('modals', () => {
    const raw = { custom_id: 'm', title: 'Report', components: [
        { type: 1, components: [{ type: 4, custom_id: 'why', label: 'Why', style: 2, min_length: 5, max_length: 100 }] },
        { type: 18, label: 'Name', component: { type: 4, custom_id: 'name', style: 1, required: false } },
    ] };
    it('parses text inputs (bare and in a Label)', () => {
        const m = parseModal(raw)!;
        expect(m.fields.map((f) => [f.customId, f.paragraph, f.required])).toEqual([['why', true, true], ['name', false, false]]);
        expect(modalSubmitData(m, { why: 'because', name: '' })).toEqual({ custom_id: 'm', components: [
            { type: 1, components: [{ type: 4, custom_id: 'why', value: 'because' }] },
            { type: 1, components: [{ type: 4, custom_id: 'name', value: '' }] },
        ] });
        expect(fieldError(m.fields[0], 'abc')).toMatch(/at least 5/);
        expect(fieldError(m.fields[1], '')).toBeNull();
    });
    it('refuses a form it can not show whole', () => {
        expect(parseModal({ ...raw, components: [{ type: 1, components: [{ type: 3, custom_id: 's' }] }] })).toBeNull();
        expect(parseModal({ title: 'x', components: [] })).toBeNull();
    });
});

describe('install links', () => {
    it('reads an https install link or a bare id', () => {
        expect(parseInstallLink(`https://cipherline.chat/oauth2/authorize?client_id=${UUID(1)}&scope=bot+applications.commands&permissions=8`))
            .toEqual({ client_id: UUID(1), scope: 'bot applications.commands', permissions: '8' });
        expect(parseInstallLink(UUID(1).toUpperCase())).toEqual({ client_id: UUID(1) });
        expect(parseInstallLink(`http://cipherline.chat/oauth2/authorize?client_id=${UUID(1)}`)).toBeNull();
        expect(parseInstallLink('nonsense')).toBeNull();
    });
});
