// The member list is who can see the open channel. A newcomer waiting at Verification was simply missing from it (owner
// tally 2026-12-24): the list now says that some members are not in it.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('the member list of a channel not everybody can see', () => {
    it('says how many members are not listed', () => {
        const src = readFileSync(join(__dirname, 'ServerContextPanel.tsx'), 'utf8');
        expect(src).toContain('members.length > listMembers.length && (');
        expect(src).toContain('hidden: members.length - listMembers.length');
    });
});
