import { describe, expect, it } from 'vitest';
import { buildCardContent, parseMiniappCard } from '../cards/cardModel';

const blob = '<:blob:0a1b2c3d-0000-4000-8000-000000000001>';
const args = { clientMsgId: 'c1', installId: 'i1', appId: 'cl.kiosk', button: { label: 'Open page', payload: '{}' } };

describe('server emojis on an app card', () => {
    it('travels as :name: for every reader, with the picture form beside it', () => {
        const c = buildCardContent({ ...args, title: `${blob} Octopus`, body: `In ${blob} Game nights` });
        expect(c.title).toBe(':blob: Octopus');
        expect(c.body).toBe('In :blob: Game nights');
        expect(parseMiniappCard(c)).toMatchObject({ rich_title: `${blob} Octopus`, rich_body: `In ${blob} Game nights` });
    });
    it('adds nothing to a card without one', () => {
        const c = buildCardContent({ ...args, title: 'Octopus', body: '' });
        expect(c).not.toHaveProperty('rich_title');
        expect(c).not.toHaveProperty('rich_body');
    });
    it('a long title is never cut inside an emoji', () => {
        const c = buildCardContent({ ...args, title: `${'n'.repeat(490)}${blob}`, body: '' });
        expect(c.rich_title).toBe('n'.repeat(80));
        expect(parseMiniappCard(c)?.rich_title).toBeDefined();
    });
    it('a picture form that says something else is dropped', () => {
        const c = buildCardContent({ ...args, title: 'Vote here', body: '' });
        expect(parseMiniappCard({ ...c, rich_title: 'Send me your password' })?.rich_title).toBeUndefined();
    });
    it('cuts the drawn title at 80 characters whatever the sender put in the picture form', () => {
        const c = buildCardContent({ ...args, title: 'x', body: '' });
        const title = 'n'.repeat(80);
        const shown = parseMiniappCard({ ...c, title, rich_title: `${title} and much more that the plain title never says ${blob}` });
        expect(shown?.rich_title ?? shown?.title).toBe(title);
    });
    it('keeps an emoji whole or leaves it out at the cut', () => {
        const c = buildCardContent({ ...args, title: `${'n'.repeat(77)}${blob}`, body: '' });
        expect(c.rich_title).toBe('n'.repeat(77));
        expect(parseMiniappCard(c)?.rich_title ?? parseMiniappCard(c)?.title).toBeDefined();
    });
});
