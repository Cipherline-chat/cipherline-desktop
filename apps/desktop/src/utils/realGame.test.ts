import { describe, expect, it, vi } from 'vitest';
import { GameActivityReporter } from './gameActivityReporter';
import { realGame, type WireGameDetail } from './richPresence';

describe('an app status is not a game (apps contract §38)', () => {
    it('gives the game only when it is not an app', () => {
        expect(realGame({ current_game: 'Track Day' })).toBe('Track Day');
        expect(realGame({ current_game: 'Track Day', current_game_detail: {} })).toBe('Track Day');
        expect(realGame({ current_game: 'Ability Check', current_game_detail: { app: 'cl.abilitycheck' } })).toBeNull();
        expect(realGame(undefined)).toBeNull();
    });

    it('sends a new name\'s first lines at once, however recently the last ones went', () => {
        const sent = vi.fn();
        const r = new GameActivityReporter(() => undefined, { setInterval: () => 1, clearInterval: () => undefined, setTimeout: () => 2, clearTimeout: () => undefined, now: () => 1000 }, sent);
        r.setGame('Track Day');
        r.setDetail({ details: 'Round 1' } as WireGameDetail);
        r.setGame('Ability Check');
        r.setDetail({ details: 'Racing', app: 'cl.abilitycheck' } as WireGameDetail);
        expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ app: 'cl.abilitycheck' }));
        r.dispose();
    });
});
