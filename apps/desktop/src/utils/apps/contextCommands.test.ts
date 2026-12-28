import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Bots } from '@cipherline/shared';

const store = new Map<string, string>();
vi.mock('../secureLocalStore', () => ({ default: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } }));
const invoke = vi.fn(async (_a: unknown) => ({ ok: true, id: 'i1', stripped: 0 }));
vi.mock('./appsClient', () => ({ invoke: (a: unknown) => invoke(a), recordFailure: vi.fn() }));

import { contextCommands, currentShare, runMessageCommand, runUserCommand, sharedMessage, userCommandData, SHARED_MAX_BYTES, type ContextCommand } from './contextCommands';
import { parsePalette } from './commandModel';
import { publishPickerDirectory } from './pickerDirectory';

const apps = parsePalette({
    applications: [{
        id: 'app1', name: 'Helper', bot_user_id: 'b1', commands: [
            { id: 'c1', name: 'ping', type: 1 },
            { id: 'c2', name: 'Who is this?', type: 2 },
            { id: 'c3', name: 'Save for later', type: 3 },
            { id: 'c4', name: 'bad‮name', type: 3 },
            { id: 'c5', name: 'no spaces here', type: 1 },
        ],
    }],
});
const only = (type: Bots.ApplicationCommandType): ContextCommand => contextCommands(apps, type)[0];
const target = { serverId: 's1', channelId: 'ch1' };

beforeEach(() => { store.clear(); invoke.mockClear(); publishPickerDirectory('s1', null); });

describe('context commands', () => {
    it('keeps user and message names with spaces, and drops bidi tricks and spaced chat names', () => {
        expect(apps[0].commands.map((c) => c.name)).toEqual(['ping', 'Who is this?', 'Save for later']);
        expect(contextCommands(apps, Bots.ApplicationCommandType.User).map((c) => c.command.name)).toEqual(['Who is this?']);
    });

    it('builds Discord\'s user data with the member the app already shows', () => {
        publishPickerDirectory('s1', { serverId: 's1', loading: false, roles: [], channels: [], members: [{ id: 'u1', username: 'sam', nick: 'Sammy', roleIds: ['r1'] }] });
        expect(userCommandData(only(Bots.ApplicationCommandType.User).command, 's1', 'u1', 'Sammy')).toEqual({
            id: 'c2', name: 'Who is this?', type: 2, target_id: 'u1',
            resolved: { users: { u1: { id: 'u1', username: 'sam' } }, members: { u1: { nick: 'Sammy', roles: ['r1'] } } },
        });
    });

    it('runs a user command in the channel on screen', async () => {
        await runUserCommand(target, only(Bots.ApplicationCommandType.User), 'u1', 'Sam');
        expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ type: Bots.InteractionType.ApplicationCommand, channelId: 'ch1', commandId: 'c2', sharedMessage: undefined }));
    });

    it('asks once per bot before handing over a message, and sends nothing on cancel', () => {
        const cmd = only(Bots.ApplicationCommandType.Message);
        const shared = sharedMessage('m1', 'u2', 'bring cones')!;
        runMessageCommand('me', target, cmd, shared);
        expect(invoke).not.toHaveBeenCalled();
        currentShare()!.cancel();
        expect(currentShare()).toBeNull();
        expect(invoke).not.toHaveBeenCalled();
        runMessageCommand('me', target, cmd, shared);
        currentShare()!.confirm();
        expect(invoke).toHaveBeenCalledTimes(1);
        expect(invoke).toHaveBeenLastCalledWith(expect.objectContaining({
            data: { id: 'c3', name: 'Save for later', type: 3, target_id: 'm1' },
            sharedMessage: { id: 'm1', author_id: 'u2', body: { content: 'bring cones' } },
        }));
        runMessageCommand('me', target, cmd, shared);
        expect(currentShare()).toBeNull();
        expect(invoke).toHaveBeenCalledTimes(2);
    });

    it('keeps a shared message small enough to seal, without splitting a character', () => {
        const s = sharedMessage('m1', 'u2', '😀'.repeat(5000), Array.from({ length: 10 }, () => ({ title: 'x', description: 'é'.repeat(1000) })))!;
        expect(new TextEncoder().encode(JSON.stringify(s.body)).length).toBeLessThanOrEqual(SHARED_MAX_BYTES);
        expect(/[\uD800-\uDBFF]$/.test(s.body.content)).toBe(false);
        expect(s.body.content.length).toBeGreaterThan(1000);
    });

    it('has nothing to share without text or an author', () => {
        expect(sharedMessage('m1', 'u2', '')).toBeNull();
        expect(sharedMessage('m1', null, 'hi')).toBeNull();
    });
});
