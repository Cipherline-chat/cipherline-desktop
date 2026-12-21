import { describe, expect, it } from 'vitest';
import {
    ALL_CHANNELS, addChannelException, allChannelsOn, changedTargets, draftFromView, isDirty, pickCandidates,
    permsErrorText, removeEntry, setAllChannels, sortEntries, summarise, upsert, validate, type Overwrite, type PermsDraft,
} from './commandPermsModel';

/** Item 11: the Command permissions editor's logic (what is saved, what the switches do, what the list says). */
const S = '5e000000-0000-4000-8000-000000000001';
const APP = '0b0a0000-0000-4000-8000-00000000a001';
const C1 = 'c0de0000-0000-4000-8000-000000000c01';
const C2 = 'c0de0000-0000-4000-8000-000000000c02';
const R1 = 'a0000000-0000-4000-8000-000000000001';
const R2 = 'a0000000-0000-4000-8000-000000000002';
const U1 = '0a000000-0000-4000-8000-000000000001';
const CH1 = 'c4a10000-0000-4000-8000-000000000001';
const CH2 = 'c4a10000-0000-4000-8000-000000000002';

const role = (id: string, permission = true): Overwrite => ({ id, type: 1, permission });
const user = (id: string, permission = true): Overwrite => ({ id, type: 2, permission });
const chan = (id: string, permission: boolean): Overwrite => ({ id, type: 3, permission });
const cmd = (id: string, name: string) => ({ id, name, type: 1, application_id: APP, description: '', default_member_permissions: null, nsfw: false as const, version: 'v' });

const view = (permissions: { id: string; permissions: Overwrite[] }[] = []) => ({
    application_id: APP, guild_id: S,
    commands: [cmd(C1, 'ticket'), cmd(C2, 'ban')],
    permissions: permissions.map((p) => ({ ...p, application_id: APP, guild_id: S })),
});

describe('draftFromView', () => {
    it('commands without a row use the defaults (null); rows are kept, sorted', () => {
        const d = draftFromView(view([{ id: APP, permissions: [user(U1), role(S, false)] }, { id: C2, permissions: [chan(CH1, false)] }]));
        expect(d.app).toEqual([role(S, false), user(U1)]);
        expect(d.commands).toEqual({ [C1]: null, [C2]: [chan(CH1, false)] });
    });
    it('an empty stored row reads as "uses defaults"', () => {
        expect(draftFromView(view([{ id: C1, permissions: [] }])).commands[C1]).toBeNull();
    });
});

describe('changedTargets / isDirty', () => {
    const saved: PermsDraft = { app: [role(R1)], commands: { [C1]: null, [C2]: [user(U1, false)] } };
    it('nothing changed: nothing to send; order does not matter', () => {
        const d: PermsDraft = { app: [role(R1)], commands: { [C1]: null, [C2]: [user(U1, false)] } };
        expect(changedTargets(saved, d, APP, S)).toEqual([]);
        expect(isDirty(saved, d, APP, S)).toBe(false);
        const reordered: PermsDraft = { ...saved, app: [role(R2), role(R1)] };
        const back: PermsDraft = { ...saved, app: [role(R1), role(R2)] };
        expect(changedTargets(reordered, back, APP, S)).toEqual([]);
    });
    it('the bot-wide row is sent under the application id', () => {
        expect(changedTargets(saved, { ...saved, app: [role(R1, false)] }, APP, S)).toEqual([[APP, [role(R1, false)]]]);
    });
    it('a command that goes back to the defaults sends []', () => {
        expect(changedTargets(saved, { ...saved, commands: { ...saved.commands, [C2]: null } }, APP, S)).toEqual([[C2, []]]);
    });
    it('a command given its own (copied) rules is sent; an own list emptied equals the defaults', () => {
        expect(changedTargets(saved, { ...saved, commands: { ...saved.commands, [C1]: [role(R1)] } }, APP, S)).toEqual([[C1, [role(R1)]]]);
        expect(changedTargets(saved, { ...saved, commands: { ...saved.commands, [C1]: [] } }, APP, S)).toEqual([]);
    });
    it('a flipped allow/deny is a change', () => {
        expect(isDirty(saved, { ...saved, commands: { ...saved.commands, [C2]: [user(U1, true)] } }, APP, S)).toBe(true);
    });
});

describe('entries', () => {
    it('upsert replaces the same id+type, keeps others, sorts @everyone, roles, members, channels', () => {
        let l: Overwrite[] = [];
        l = upsert(l, chan(CH1, false), S);
        l = upsert(l, user(U1), S);
        l = upsert(l, role(R1), S);
        l = upsert(l, role(S, false), S);
        l = upsert(l, role(R1, false), S);
        expect(l).toEqual([role(S, false), role(R1, false), user(U1), chan(CH1, false)]);
        expect(removeEntry(l, R1, 1)).toEqual([role(S, false), user(U1), chan(CH1, false)]);
    });
    it('sortEntries puts All channels before single channels', () => {
        expect(sortEntries([chan(CH1, true), chan(ALL_CHANNELS, false)], S)).toEqual([chan(ALL_CHANNELS, false), chan(CH1, true)]);
    });
});

describe('channels switch', () => {
    it('All channels is on by default; turning it off adds the deny entry', () => {
        expect(allChannelsOn([])).toBe(true);
        const off = setAllChannels([], false, S);
        expect(off).toEqual([chan(ALL_CHANNELS, false)]);
        expect(allChannelsOn(off)).toBe(false);
    });
    it('an exception is the opposite of the switch', () => {
        expect(addChannelException([], CH1, S)).toEqual([chan(CH1, false)]);
        expect(addChannelException([chan(ALL_CHANNELS, false)], CH1, S)).toEqual([chan(ALL_CHANNELS, false), chan(CH1, true)]);
    });
    it('flipping the switch drops exceptions that now say the same thing', () => {
        const l = [chan(ALL_CHANNELS, false), chan(CH1, true), chan(CH2, false)];
        expect(setAllChannels(l, true, S)).toEqual([chan(CH2, false)]);
        expect(setAllChannels([chan(CH1, false), chan(CH2, true)], false, S)).toEqual([chan(ALL_CHANNELS, false), chan(CH2, true)]);
    });
});

describe('summary, picker, limits, errors', () => {
    it('summarise counts roles, members and channels; @everyone separately', () => {
        expect(summarise([role(S, false), role(R1), user(U1), chan(ALL_CHANNELS, false), chan(CH1, true)], S))
            .toEqual({ roles: 1, members: 1, channelsOff: 0, channelsOn: 1, allOff: true, everyone: false });
    });
    it('pickCandidates hides what is listed and filters by name or hint', () => {
        const all = [
            { id: S, type: 1 as const, name: '@everyone' },
            { id: R1, type: 1 as const, name: 'Moderator', hint: 'Role' },
            { id: U1, type: 2 as const, name: 'Dawn', hint: 'dawn_k' },
        ];
        expect(pickCandidates(all, [role(R1)], '').map((p) => p.name)).toEqual(['@everyone', 'Dawn']);
        expect(pickCandidates(all, [], 'MOD').map((p) => p.name)).toEqual(['Moderator']);
        expect(pickCandidates(all, [], 'dawn_').map((p) => p.name)).toEqual(['Dawn']);
        expect(pickCandidates(all, [], '', 1)).toHaveLength(1);
    });
    it('validate: 100 ok, 101 too many', () => {
        const mk = (n: number) => Array.from({ length: n }, (_, i) => role(`a0000000-0000-4000-8000-${String(i).padStart(12, '0')}`));
        expect(validate(mk(100))).toBeNull();
        expect(validate(mk(101))).toBe('TOO_MANY');
    });
    it('error text never says "app" and never mentions the review threshold', () => {
        const id = (s: string) => s;
        for (const c of ['AGE_ADULT_REQUIRED', 'APP_STAFF_PREVIEW', 'RATE_LIMITED', 'FORBIDDEN', 'MIGRATION_PENDING', 'OFFLINE', 'ERROR', null]) {
            const s = permsErrorText(c, id);
            expect(s).not.toMatch(/\bapps?\b/i);
            expect(s).not.toMatch(/review|threshold|10 servers/i);
        }
    });
});
