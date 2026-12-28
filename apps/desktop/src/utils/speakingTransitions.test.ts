import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Call CPU (2026-12-12): the speaking ring flips several times a second while someone talks, so any
// transition on the element that carries speakingShadow() animates for the whole call. See
// speakingShadow in callPersonalizationStyle.ts. This pins the three places that used to fade it.
const read = (f: string) => readFileSync(join(__dirname, '..', 'components', 'call', f), 'utf8');

describe('speaking ring has no fade', () => {
    it('ParticipantCard tile avatar does not transition transform/box-shadow', () => {
        expect(read('ParticipantCard.tsx')).not.toMatch(/transition-\[transform,box-shadow\]/);
    });
    it('FloatingHuddleCard avatar does not transition box-shadow', () => {
        expect(read('FloatingHuddleCard.tsx')).not.toMatch(/transition-\[box-shadow\]/);
    });
    it('the right panel call rows do not fade their ring', () => {
        expect(read('../server/ServerContextPanel.tsx')).not.toMatch(/transition-\[box-shadow\]/);
    });
    it('VideoTile camera-off avatar only transitions its size, not every property', () => {
        const src = read('VideoTile.tsx');
        expect(src).toMatch(/relative rounded-full overflow-hidden transition-\[width,height\]/);
        expect(src).not.toMatch(/relative rounded-full overflow-hidden transition-all/);
    });
});
