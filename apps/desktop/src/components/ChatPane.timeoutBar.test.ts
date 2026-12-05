/**
 * Source scan (ChatPane has no component harness; same technique as ChatPane.saveButtonWording.test.ts).
 * Live-e2e regression 2026-11-28: in a timeout the hover action bar still showed Edit (decision D6 says a timed-out member may delete but
 * not edit) and showed Delete twice (the timeout-specific one plus the generic one).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ChatPane.tsx'), 'utf8');

describe('hover action bar during a timeout (D6)', () => {
    it('the Edit button is not rendered while modPause (timeout) is in force', () => {
        const i = src.indexOf('label="Edit" onClick={() => startEdit(msg)}');
        expect(i).toBeGreaterThan(0);
        const cond = src.slice(src.lastIndexOf('{isMe', i), i);
        expect(cond).toContain('!modPause');
    });
    it('the generic Delete is not rendered for your own message while modPause, so the timeout Delete is the only one', () => {
        const i = src.indexOf("label={(isMe || isClaimantRow) ? 'Delete — Shift to skip prompt'");
        expect(i).toBeGreaterThan(0);
        const cond = src.slice(src.lastIndexOf('{(isMe || isClaimantRow', i), i);
        // The claimant of an imported row counts as its author here too (claude/discord-import-own-delete-2026-12-03).
        expect(cond).toContain('!(modPause && (isMe || isClaimantRow))');
    });
});
