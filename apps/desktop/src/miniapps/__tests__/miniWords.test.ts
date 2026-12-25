// A room that is not a game is never called one.
import { describe, expect, it } from 'vitest';
import { backWords, joinMineWords, miniLabel } from '../mini/words';

describe('words by what the app is', () => {
    it('names the way back', () => {
        expect(backWords('cl.watchparty', 'Watch Party')).toBe('Back to the video');
        expect(backWords('cl.partynight', 'Party Box')).toBe('Back to the party');
        expect(backWords('cl.boardnight', 'Table Flip')).toBe('Back to the game');
        expect(backWords('cl.wordnight', 'Word Noodle')).toBe('Back to the game');
        expect(backWords('x.other', 'Sketchpad')).toBe('Back to Sketchpad');
    });
    it('says game only about a game, on the small window and on an invite', () => {
        for (const id of ['cl.watchparty', 'cl.partynight', 'x.other']) {
            expect(miniLabel(id, 'Room')).not.toContain('game');
            expect(joinMineWords(id, 'App')).not.toContain('game');
        }
        expect(joinMineWords('cl.boardnight', 'Table Flip')).toBe('Join my game in Table Flip');
    });
});
