import { describe, it, expect } from 'vitest';
import { botDmDirectory } from './pickerDirectory';
import { pickEntries } from './selectModel';

const groups = { members: 'Members', roles: 'Roles', noCategory: 'No category' };
const values = (selectType: number) => pickEntries({ selectType } as never, botDmDirectory('dm1', { id: 'me', name: 'Sam' }, { id: 'bot', name: 'Helper' }), groups).map((e) => e.value).sort();

describe('botDmDirectory (tester B28)', () => {
    it('offers the member and the bot, no roles, no channels, nothing loading', () => {
        expect(values(5)).toEqual(['bot', 'me']);
        expect(values(7)).toEqual(['bot', 'me']);
        expect(values(6)).toEqual([]);
        expect(values(8)).toEqual([]);
        expect(botDmDirectory('dm1', null, { id: null, name: 'x' }).loading).toBe(false);
    });
});
