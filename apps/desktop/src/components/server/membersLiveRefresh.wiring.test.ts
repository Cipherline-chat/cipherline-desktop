import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');

describe('Settings > Members refreshes live on joins and removals', () => {
    it('the realtime hook broadcasts the roster event for member_joined and members_changed', () => {
        const rt = src('../../hooks/useRealtime.ts');
        const joined = rt.slice(rt.indexOf("msg.event === 'server:member_joined'"));
        expect(joined.slice(0, 700)).toContain('SERVER_ROSTER_EVENT');
        const changed = rt.slice(rt.indexOf("msg.event === 'server:members_changed'"));
        expect(changed.slice(0, 500)).toContain('SERVER_ROSTER_EVENT');
    });
    it('the Members page refetches on it for its own server, debounced, forced past the cache, and cleans up', () => {
        const m = src('./members/ServerMembersPage.tsx');
        expect(m).toContain('window.addEventListener(SERVER_ROSTER_EVENT, poke)');
        expect(m).toContain('window.removeEventListener(SERVER_ROSTER_EVENT, poke)');
        expect(m).toContain('detail?.server_id !== sid) return;');
        expect(m).toContain('REFRESH_DEBOUNCE_MS');
        expect(m).toMatch(/setTimeout\(\(\) => \{ t = null; void load\(true\); \}, REFRESH_DEBOUNCE_MS\)/);
    });
    it('Server Settings mounts that page for the Members tab and no longer keeps its own copy', () => {
        const s = src('./ServerSettingsModal.tsx');
        expect(s).toContain('<ServerMembersPage ');
        expect(s).not.toContain('function MembersTab(');
        expect(s).not.toContain('SERVER_ROSTER_EVENT');
    });
});
