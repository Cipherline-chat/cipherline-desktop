import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { shouldLeaveActiveChannel } from './activeChannelAccess';

describe('shouldLeaveActiveChannel', () => {
    it('stays when the channel is still visible', () => {
        expect(shouldLeaveActiveChannel('a', ['a', 'b'], false, true)).toBe(false);
        expect(shouldLeaveActiveChannel('a', new Set(['a']), false, true)).toBe(false);
    });
    it('leaves when a channel that was listed is gone from the loaded list', () => {
        expect(shouldLeaveActiveChannel('a', ['b'], false, true)).toBe(true);
        expect(shouldLeaveActiveChannel('a', new Set(['b']), false, true)).toBe(true);
        expect(shouldLeaveActiveChannel('a', [], false, true)).toBe(true); // lost every channel
    });
    it('stays in a channel opened ahead of the list (just created with its own permissions, list not re-fetched yet)', () => {
        expect(shouldLeaveActiveChannel('new', ['a', 'b'], false, false)).toBe(false);
    });
    it('never leaves before the list has loaded', () => {
        expect(shouldLeaveActiveChannel('a', null, false, true)).toBe(false);
        expect(shouldLeaveActiveChannel('a', undefined, false, true)).toBe(false);
    });
    it('never leaves while the list is being re-fetched', () => {
        expect(shouldLeaveActiveChannel('a', ['b'], true, true)).toBe(false);
    });
    it('nothing open means nothing to leave', () => {
        expect(shouldLeaveActiveChannel(null, ['b'], false, true)).toBe(false);
        expect(shouldLeaveActiveChannel(undefined, ['b'], false, true)).toBe(false);
    });
});

describe('Dashboard wiring', () => {
    const dash = readFileSync(join(__dirname, '../components/Dashboard.tsx'), 'utf8');
    it('drops the open channel and re-arms the normal server-open default pick', () => {
        const i = dash.indexOf('if (!shouldLeaveActiveChannel(');
        expect(i).toBeGreaterThan(0);
        const block = dash.slice(i, i + 400);
        expect(block).toContain('setActiveChannel(null)');
        expect(block).toContain('setPendingChannelSelect(activeChannel.server_id)');
        expect(dash).toContain("from '../utils/activeChannelAccess'");
        // Only a channel seen in its server's list can be left (one opened ahead of the list stays).
        expect(dash).toMatch(/const wasListed = activeListedRef\.current === activeChannel\.channel_id;/);
    });
});
