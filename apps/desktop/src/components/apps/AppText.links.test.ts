/**
 * Owner 2026-12-26: "when a bot mentions a channel like #help, I can't click it to go to the channel. Same with
 * @mentions too." Both forms a bot can write (the `<#id>` / `<@id>` token and plain `#name` / `@name`) are links.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppText, type AppTextNames } from './AppText';

const HELP = '11111111-1111-4111-8111-111111111111';
const HIDDEN = '22222222-2222-4222-8222-222222222222';
const SAM = '33333333-3333-4333-8333-333333333333';

const names: AppTextNames = {
    user: (id) => (id === SAM ? 'sam' : null),
    channel: (id) => (id === HELP ? 'help' : id === HIDDEN ? 'staff-only' : null),
    userId: (n) => (n.toLowerCase() === 'sam' ? SAM : null),
    onUser: () => undefined,
    channels: [{ channel_id: HELP, server_id: 's', kind: 'text', name: 'help', topic: null, position: 0, parent_category_id: null }],
    onChannel: () => undefined,
};
const html = (text: string, n: AppTextNames = names) => renderToStaticMarkup(React.createElement(AppText, { text, names: n }));
const links = (h: string) => (h.match(/data-channel-ref="link"/g) ?? []).length;
const people = (h: string) => (h.match(/data-app-user=/g) ?? []).length;

describe('channels and people in a bot message', () => {
    it('links a channel token and a plain #name', () => {
        expect(links(html(`ask in <#${HELP}>`))).toBe(1);
        expect(links(html('ask in #help.'))).toBe(1);
        expect(links(html('**read #help** first'))).toBe(1);
    });

    it('never names or links a channel the reader cannot see', () => {
        const h = html(`see <#${HIDDEN}> and #staff-only`);
        expect(links(h)).toBe(0);
        expect(h).toContain('unknown-channel');
        expect(h).not.toContain('>staff-only<');
    });

    it('links a member token and a plain @name', () => {
        expect(people(html(`hi <@${SAM}>`))).toBe(1);
        expect(people(html('thanks @Sam.'))).toBe(1);
    });

    it('leaves code, addresses, strangers and e-mail addresses alone', () => {
        for (const text of ['`#help @sam`', 'https://example.com/@sam', 'mail@sam.example', '@nobody #nowhere', '@everyone']) {
            const h = html(text);
            expect(links(h) + people(h), text).toBe(0);
        }
    });

    it('without a server (a DM with the bot) stays plain', () => {
        const h = html(`#help <#${HELP}> @sam`, {});
        expect(links(h) + people(h)).toBe(0);
    });
});
