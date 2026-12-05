import { describe, expect, it } from 'vitest';
import { automodPut, automodSettingsOf, bypassOptions, durationLabel, saveError, statusLine, timeoutOptions } from './automodCardModel';

describe('automod card model', () => {
    it('reads the settings, falling back to the API defaults for anything unknown or out of range', () => {
        expect(automodSettingsOf(undefined)).toEqual({ allow_kick_ban: false, bypass_action: 'delete_timeout', bypass_timeout_s: 3600 });
        expect(automodSettingsOf({ allow_kick_ban: 'yes', bypass_action: 'nuke', bypass_timeout_s: 5 })).toEqual({ allow_kick_ban: false, bypass_action: 'delete_timeout', bypass_timeout_s: 3600 });
        expect(automodSettingsOf({ allow_kick_ban: true, bypass_action: 'delete_ban', bypass_timeout_s: 600 })).toEqual({ allow_kick_ban: true, bypass_action: 'delete_ban', bypass_timeout_s: 600 });
        expect(automodSettingsOf({ bypass_timeout_s: 28 * 86_400 + 1 }).bypass_timeout_s).toBe(3600);
        expect(automodSettingsOf({ bypass_timeout_s: 28 * 86_400 }).bypass_timeout_s).toBe(28 * 86_400);
    });

    it('kick and ban say they only time out until the owner allows them', () => {
        const off = bypassOptions(false);
        expect(off.map(o => o.value)).toEqual(['delete', 'delete_timeout', 'delete_kick', 'delete_ban']);
        expect(off.find(o => o.value === 'delete_ban')!.label).toMatch(/times out until kick and ban are on/);
        expect(bypassOptions(true).find(o => o.value === 'delete_ban')!.label).toBe('Delete it and ban them');
    });

    it('timeout choices keep a stored value that is not one of them, in order', () => {
        expect(timeoutOptions(3600).map(o => o.value)).toEqual(['600', '3600', '21600', '86400', '604800']);
        expect(timeoutOptions(1800).map(o => o.label)).toEqual(['10 minutes', '30 minutes', '1 hour', '6 hours', '1 day', '1 week']);
        expect(durationLabel(90)).toBe('90 seconds');
        expect(durationLabel(1_209_600)).toBe('2 weeks');
    });

    it('the status sentence says who runs automod and what waits', () => {
        expect(statusLine({ available: true, enabled_here: false, my_devices: 0, verifier_devices: 0, waiting: 0 }))
            .toBe('No moderator’s device is running automod right now, so flagged messages wait in the Mod inbox.');
        expect(statusLine({ available: true, enabled_here: false, my_devices: 0, verifier_devices: 0, waiting: 1 }))
            .toMatch(/1 flagged message is waiting for it\.$/);
        expect(statusLine({ available: true, enabled_here: true, my_devices: 1, verifier_devices: 2, waiting: 3 }))
            .toBe('2 moderator devices are running automod. This device is one of them. 3 flagged messages are waiting for it.');
    });

    it('saves through PUT safety { mod: { automod } } and words the refusals', () => {
        expect(automodPut({ bypass_action: 'delete' })).toEqual({ mod: { automod: { bypass_action: 'delete' } } });
        expect(saveError({ response: { status: 403, data: { code: 'OWNER_ONLY' } } })).toBe('Only the server owner can change that.');
        expect(saveError({ response: { status: 403, data: {} } })).toMatch(/permission/);
        expect(saveError(new Error('net'))).toMatch(/connection/);
    });
});
