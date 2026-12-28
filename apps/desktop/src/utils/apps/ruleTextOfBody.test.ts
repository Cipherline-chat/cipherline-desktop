import { describe, expect, it } from 'vitest';
import { buildRenderBody, ruleTextOfBody } from './appMessageModel';

describe('ruleTextOfBody', () => {
    it('carries the words of the text, the card and the buttons to the server rules', () => {
        const body = buildRenderBody({
            content: 'plain words',
            embeds: [{ title: 'card title', description: 'card body', fields: [{ name: 'field name', value: 'field value' }], footer: { text: 'foot' } }],
            components: [{ type: 1, components: [{ type: 2, style: 5, label: 'press here', url: 'https://example.com/x' }] }],
        }, { renderCardStyle: false })!;
        const text = ruleTextOfBody(body);
        for (const w of ['plain words', 'card title', 'card body', 'field name', 'field value', 'foot', 'press here', 'https://example.com/x']) expect(text).toContain(w);
    });
});
