/**
 * A slider is a role=slider div, so the browser's focus outline drew a rectangle around the whole
 * row (running off the card). Every slider gets no outline and a ring on its thumb for keyboard
 * focus; both the scoped and the global-fallback copies of the kit stylesheet must carry it, and
 * the Notification sounds block must not clip the value bubble that sits above the track.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

describe('slider focus ring', () => {
    const ext = read('../../styles/cl-kit-ext.css');
    it('removes the outline and rings the thumb, in the scoped block and the fallback', () => {
        expect(ext.match(/\.cls:focus-visible\{outline:none\}/g)?.length).toBe(2);
        expect(ext.match(/\.cls:focus-visible \.sth\{box-shadow:0 0 0 3px [^}]*0 0 0 5px/g)?.length).toBe(2);
    });
    it('Notification sounds volume block does not clip the bubble', () => {
        const src = read('../NotificationsTab.tsx');
        expect(src).toContain('revealUnclipped');
        expect(src).not.toMatch(/<motion\.div \{\.\.\.reveal\} className="overflow-hidden">\s*<div className="px-4 pb-3 pt-0\.5">\s*<div className="flex items-center gap-3 rounded-xl px-3\.5 py-3"/);
    });
});
