import { describe, expect, it } from 'vitest';
import { groupPredecessor } from './messageGrouping';

const msg = (id: string, type = 'text') => ({ id, content: { type } });

describe('groupPredecessor', () => {
    it('groups under the ordinary message directly above', () => {
        const rows = [msg('a'), msg('b')];
        expect(groupPredecessor(rows, 1)).toBe(rows[0]);
    });

    it('a system row (member joined) breaks the run, so the next message shows its header', () => {
        const rows = [msg('a'), msg('join', 'system'), msg('b')];
        expect(groupPredecessor(rows, 2)).toBeNull();
    });

    it('a call bar breaks the run', () => {
        const rows = [msg('a'), msg('call', 'call_key'), msg('b')];
        expect(groupPredecessor(rows, 2)).toBeNull();
    });

    it('the first row has no predecessor', () => {
        expect(groupPredecessor([msg('a')], 0)).toBeNull();
    });

    it('does not look past the row directly above', () => {
        const rows = [msg('a'), msg('sys', 'system'), msg('b'), msg('c')];
        expect(groupPredecessor(rows, 3)).toBe(rows[2]);
    });
});
