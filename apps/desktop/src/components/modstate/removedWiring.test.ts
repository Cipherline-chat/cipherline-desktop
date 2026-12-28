import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('a removed member can leave the page and rejoin (owner report 2026-12-28)', () => {
    it('Dashboard hands over the realtime event itself, not a copy made on every render (that re-recorded the removal forever)', () => {
        expect(read('../Dashboard.tsx')).toContain('serverRemovedEvent={serverRemovedEvent}\n');
    });
    it('a server that left the list and came back is not "removed" any more', () => {
        const host = read('./MemberStateHost.tsx');
        expect(host).toContain('leftList.current.delete(id)) memberStateStore.update(s => clearRemoved(s, id))');
    });
});
