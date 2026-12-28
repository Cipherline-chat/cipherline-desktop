import { describe, expect, it } from 'vitest';
import { sessionChoices } from '../ui/sessionChoices';
import type { SessionRow } from '../api';

const row = (session_id: string) => ({ session_id, mode: 'private', players: ['me', 'you'] }) as unknown as SessionRow;
const ids = (only?: string) => sessionChoices([row('old1'), row('old2')], 'i1', 'me', only).map(c => c.id);

describe('the header\'s session list (apps tally N3)', () => {
    it('lists private games of an app without rooms', () => expect(ids()).toEqual(['i1', 'old1', 'old2']));
    it('never lists a table from an older app where the app has rooms', () => {
        expect(ids('i1')).toEqual(['i1']);
        expect(ids('room')).toEqual(['i1']);
    });
    it('names the one a card opened, so there is a way back', () => expect(ids('old2')).toEqual(['i1', 'old2']));
});
