/**
 * Post-merge wiring (staging round 2026-11-28b): the live raid view is this build's Mod mode, so Dashboard claims
 * lockdownBus's `cipherline:open-mod-mode` (the raid alert card's "Open Moderation") and opens it for that server; it leaves
 * the request unclaimed (so the caller falls back to the Mod inbox) for a server the member cannot moderate. Since the owner's
 * UX round 2026-12-02 the raid view is the Live tab of the one Moderation screen.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dash = readFileSync(join(__dirname, 'Dashboard.tsx'), 'utf8');
const body = (() => {
    const i = dash.indexOf('const onOpenModMode = (ev: Event) => {');
    expect(i).toBeGreaterThan(0);
    return dash.slice(i, dash.indexOf('window.removeEventListener(MOD_MODE_OPEN_EVENT, onOpenModMode)', i));
})();

describe('Dashboard claims openModMode for the live raid view', () => {
    it('listens on the bus event and claims it synchronously', () => {
        expect(dash).toMatch(/import \{ MOD_MODE_OPEN_EVENT,[^}]*type ModModeOpenDetail \} from '\.\/server\/lockdown\/lockdownBus'/);
        expect(body).toMatch(/window\.addEventListener\(MOD_MODE_OPEN_EVENT, onOpenModMode\)/);
        expect(body).toMatch(/d\.handled = true;/);
    });
    it('claims only for a known server the member can moderate (same gate as the Mod inbox / radar button)', () => {
        const gate = body.indexOf('canUseInbox(');
        const claim = body.indexOf('d.handled = true;');
        expect(body.indexOf('servers.find(')).toBeGreaterThan(-1);
        expect(gate).toBeGreaterThan(-1);
        expect(gate).toBeLessThan(claim);
    });
    it('opens that server when it is not on screen, then shows the ONE Moderation screen on its Live tab (owner\'s UX round 2026-12-02)', () => {
        expect(body).toMatch(/openRailServerRef\.current\(srv\)/);
        expect(body).toMatch(/setModerationTabRequest\(\{ tab: 'live', nonce: Date\.now\(\) \}\);\s*setModInboxServerId\(srv\.server_id\);/);
        // The separate raid view (and its second header button) is gone: Inbox and Live are tabs of the same screen.
        expect(dash).not.toContain('setRaidViewServerId');
    });
});
