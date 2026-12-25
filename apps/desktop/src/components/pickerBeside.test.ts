import { describe, expect, it } from 'vitest';
import { besideSide, rightInside } from './pickerBeside';

describe('an emoji picker with no room above or below its button', () => {
    // The Kiosk's settings at 1280x720: the button near the left of the page, the dialog from 232 to 1048.
    const button = { left: 340, right: 380 };
    it('goes to the side that stays inside the dialog', () => {
        expect(besideSide(button, 316, 1280, 8, { left: 232, right: 1048 })).toBe('after');
    });
    it('goes left of a button at the right of the dialog', () => {
        expect(besideSide({ left: 990, right: 1030 }, 316, 1280, 8, { left: 232, right: 1048 })).toBe('before');
    });
    it('falls back to the screen when the dialog is too narrow for either side, and to nothing when the screen is', () => {
        expect(besideSide(button, 316, 1280, 8, { left: 320, right: 500 })).toBe('before');
        expect(besideSide({ left: 200, right: 240 }, 316, 500, 8)).toBeNull();
    });
});

describe('a picker above or below its button', () => {
    const frame = { left: 551, right: 1368 };
    it('moves into what the button belongs to, when it fits there', () => {
        // Right-aligned to a button near the left edge of a settings page it would start at 347.
        expect(rightInside(1920 - 699, 352, 1920, frame)).toBe(1920 - 551 - 352);
        expect(rightInside(1920 - 1500, 352, 1920, frame)).toBe(1920 - 1368);
        expect(rightInside(800, 352, 1920, frame)).toBe(800);
    });
    it('stays at its button when what it belongs to is too narrow', () => {
        expect(rightInside(1221, 352, 1920, { left: 600, right: 900 })).toBe(1221);
    });
});
