import { describe, it, expect, beforeEach, vi } from 'vitest';

// In-memory stand-in for the encrypted store: the same Map survives a
// "restart" (module state is reset, the Map is not), which is what the real
// IndexedDB-backed store gives us.
const mem = new Map<string, string>();
vi.mock('./secureLocalStore', () => ({
    secureLocalStore: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => { mem.set(k, v); },
        keysWithPrefix: (p: string) => [...mem.keys()].filter(k => k.startsWith(p)),
    },
}));

const kv = await import('./keyVerification');
const hold = await import('./newDeviceHold');

const ME = 'me';
const PEER = 'peer';
const DM = 'conv-dm';
const GROUP = 'conv-group';
const dev = (device_id: string, pub: string, user_id = PEER) => ({ device_id, user_id, identity_pub_b64: pub, spk_pub_b64: 's' });

beforeEach(() => {
    mem.clear();
    hold._reset();
    hold.registerDm(DM, PEER);
});

describe('C-01 new-device warning (DM, verified contact) — warn only, never blocks a send', () => {
    it('does nothing for an unverified contact', () => {
        kv.recordFirstSeen(ME, PEER, 'A', 'dA');
        expect(hold.guardDmRecipients(ME, DM, [dev('dA', 'A'), dev('dB', 'B')])).toEqual([]);
    });

    it('does nothing when every listed device is verified', () => {
        kv.markVerified(ME, PEER, 'A', 'dA');
        expect(hold.guardDmRecipients(ME, DM, [dev('dA', 'A')])).toEqual([]);
    });

    it('WARNS (never holds) when a verified contact lists a device whose key was never verified, and raises the banner', () => {
        kv.markVerified(ME, PEER, 'A', 'dA');
        const raised: string[] = [];
        hold.setHoldListener(p => raised.push(p));
        // Warn only (owner rule 2026-11-30): never throws, so the send goes out.
        let warned: string[] = [];
        expect(() => { warned = hold.guardDmRecipients(ME, DM, [dev('dA', 'A'), dev('dB', 'B')]); }).not.toThrow();
        expect(warned).toEqual(['B']);
        expect(raised).toEqual([PEER]);
    });

    it('the warning is cleared by re-verifying the new device', () => {
        kv.markVerified(ME, PEER, 'A', 'dA');
        const devices = [dev('dA', 'A'), dev('dB', 'B')];
        expect(hold.guardDmRecipients(ME, DM, devices)).not.toEqual([]);
        kv.markVerified(ME, PEER, 'B', 'dB');
        expect(hold.guardDmRecipients(ME, DM, devices)).toEqual([]);
    });

    it('Dismiss clears exactly that key; a third device warns again', () => {
        kv.markVerified(ME, PEER, 'A', 'dA');
        expect(hold.guardDmRecipients(ME, DM, [dev('dA', 'A'), dev('dB', 'B')])).not.toEqual([]);
        hold.dismissHeld(ME, PEER);
        expect(hold.guardDmRecipients(ME, DM, [dev('dA', 'A'), dev('dB', 'B')])).toEqual([]);
        // third device: a new key, a new question
        expect(hold.guardDmRecipients(ME, DM, [dev('dA', 'A'), dev('dB', 'B'), dev('dC', 'C')])).toEqual(['C']);
    });

    it('never warns for a group or an unregistered conversation, even with the same roster', () => {
        kv.markVerified(ME, PEER, 'A', 'dA');
        const roster = [dev('dA', 'A'), dev('dB', 'B')];
        expect(hold.guardDmRecipients(ME, GROUP, roster)).toEqual([]);
        hold.registerDm(GROUP, undefined); // a group has no dm peer
        expect(hold.guardDmRecipients(ME, GROUP, roster)).toEqual([]);
    });

    it('ignores other users\' devices in the roster (own devices, other members)', () => {
        kv.markVerified(ME, PEER, 'A', 'dA');
        expect(hold.guardDmRecipients(ME, DM, [dev('dA', 'A'), dev('mine2', 'M', ME)])).toEqual([]);
    });

    it('survives a restart: the verified set and the Dismiss answer both come back from the encrypted store', () => {
        kv.markVerified(ME, PEER, 'A', 'dA');
        const roster = [dev('dA', 'A'), dev('dB', 'B')];
        expect(hold.guardDmRecipients(ME, DM, roster)).not.toEqual([]);
        hold.dismissHeld(ME, PEER);
        // "restart": all module/session state is gone, only the store remains
        hold._reset();
        hold.registerDm(DM, PEER);
        expect(hold.guardDmRecipients(ME, DM, roster)).toEqual([]); // answer persisted
        expect(hold.guardDmRecipients(ME, DM, [...roster, dev('dC', 'C')])).not.toEqual([]); // verified set persisted, C unanswered
    });

    it('a restart without a Dismiss still warns (nothing was answered)', () => {
        kv.markVerified(ME, PEER, 'A', 'dA');
        const roster = [dev('dA', 'A'), dev('dB', 'B')];
        hold._reset();
        hold.registerDm(DM, PEER);
        expect(hold.guardDmRecipients(ME, DM, roster)).not.toEqual([]);
    });
});

describe('owner rule 2026-11-30: a verified-contact check never stops a send', () => {
    it('guardDmRecipients never throws for any combination of verified / unverified / dismissed devices', () => {
        kv.markVerified(ME, PEER, 'A', 'dA');
        const rosters = [[dev('dA', 'A')], [dev('dA', 'A'), dev('dB', 'B')], [dev('dB', 'B')], [dev('dX', 'X'), dev('dY', 'Y')]];
        for (const r of rosters) {
            expect(() => hold.guardDmRecipients(ME, DM, r)).not.toThrow();
            hold.dismissHeld(ME, PEER);
            expect(() => hold.guardDmRecipients(ME, DM, [...r, dev('dZ', 'Z')])).not.toThrow();
        }
    });
});

describe('a DM is only ever encrypted to its two accounts', () => {
    const attack = () => [dev('dA', 'A'), dev('dMine', 'M', ME), dev('dGhost', 'G', 'someone-else'), { device_id: 'dNoUser', identity_pub_b64: 'N' }] as { device_id: string; user_id?: string }[];
    const run = async (url: string) => {
        let onOk: (r: unknown) => unknown = r => r;
        hold.installDmRosterFilter({ interceptors: { response: { use: (f: (r: unknown) => unknown) => { onOk = f; return 1; }, eject: () => {} } } });
        return (onOk({ config: { url }, data: attack() }) as { data: { device_id: string }[] }).data.map(d => d.device_id);
    };

    it('drops a device listed under a third account (or none) from the DM list, and raises the banner', async () => {
        hold.registerDm(DM, PEER, ME);
        const raised: string[] = [];
        hold.setHoldListener(p => raised.push(p));
        expect(await run(`https://api/v1/conversations/${DM}/devices?claim_otp=1`)).toEqual(['dA', 'dMine']);
        expect(await run(`https://api/v1/conversations/${DM}/devices`)).toEqual(['dA', 'dMine']);
        expect(raised).toEqual([PEER, PEER]);
    });

    it('keeps your own devices in "message yourself"', async () => {
        hold.registerDm('self', ME, ME);
        expect(await run('https://api/v1/conversations/self/devices')).toEqual(['dMine']);
    });

    it('leaves groups and other listings alone', async () => {
        hold.registerDm(DM, PEER, ME);
        expect(await run(`https://api/v1/conversations/${GROUP}/devices`)).toHaveLength(4);
        expect(await run('https://api/v1/servers/s/channels/c/recipient-devices')).toHaveLength(4);
    });
});
