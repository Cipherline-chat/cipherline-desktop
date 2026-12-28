/**
 * What deleting a message does when the server refuses it. The two real functions (ChatPane's `dispatchAction` and `performDelete`)
 * are cut out of the source, transpiled and RUN with a fake network: ChatPane is far too large to mount, and a pattern match on
 * the source cannot tell whether the file survives a failed delete.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { attachmentToDeleteWithMessage } from '../utils/attachmentOnDelete';
import { isDeleteTargetAlreadyGone } from '../utils/deleteAlreadyGone';
import { apiUrl } from '../utils/apiPath';

const chat = readFileSync(join(__dirname, 'ChatPane.tsx'), 'utf8');

/** The source of one `const <name> = async ...` arrow function, up to the declaration (or its doc comment) that follows it. */
function cut(name: string): string {
    const start = chat.indexOf(`    const ${name} = async (`);
    expect(start, `${name} not found in ChatPane.tsx`).toBeGreaterThan(-1);
    const end = chat.indexOf('\n    };\n', start);
    expect(end).toBeGreaterThan(start);
    return chat.slice(start, end + '\n    };\n'.length);
}

const KEY_TOAST = 'Not sent';
const DELETE_TOAST = 'Message not deleted';

const http = (status: number, message?: string) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { message } } });

const send = vi.fn();
const deleteFile = vi.fn();
const pushToast = vi.fn();
const copyRemoved = vi.fn();
const dropLocal = vi.fn();
const keyMissing = vi.fn();

const FILE_MESSAGE = { id: 'm1', sender_user_id: 'someone-else', timestamp: '2026-12-28T10:00:00.000Z', content: { type: 'attachment', attachment_id: 'file-1' } };
const CHANNEL = { server_id: 's1', channel_id: 'c1', name: 'general' };

function load(over: Record<string, unknown> = {}) {
    const scope: Record<string, unknown> = {
        // under test
        sendClientContent: send,
        axios: { delete: deleteFile },
        toast: { push: pushToast },
        copyRemovedMessageDetailed: copyRemoved,
        onChannelMessageSent: dropLocal,
        onChannelKeyMissing: keyMissing,
        messages: [FILE_MESSAGE],
        activeChannel: CHANNEL,
        botDm: null,
        bundleReady: true,
        // the real rules
        attachmentToDeleteWithMessage, isDeleteTargetAlreadyGone, apiUrl,
        isStaleEpochError: (e: { response?: { data?: { message?: string } } }) => e?.response?.data?.message === 'STALE_EPOCH',
        // surroundings
        i18n: { t: (s: string) => s },
        console: { error: () => {}, warn: () => {} },
        reportStaleEpochRefused: () => {},
        systemRowDeleteMode: () => 'server',
        isAppRowContent: () => false,
        isOwnRow: () => false,
        senderDisplayName: () => 'Someone',
        realCopyDeps: (d: unknown) => d,
        describeCopyFailure: () => 'reason',
        token: 'tok', deviceId: 'dev', user: { user_id: 'me', username: 'me' }, myUserId: 'me', myDeviceIds: new Set(['dev']),
        canManageMessages: true, isServerChannel: true, modCopy: { covered: true },
        serverMemberNicknames: {}, userIdToUsername: {}, deviceToUsername: {},
        ...over,
    };
    const js = ts.transpileModule(`${cut('dispatchAction')}\n${cut('performDelete')}\nreturn { dispatchAction, performDelete };`, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    return new Function(...Object.keys(scope), js)(...Object.values(scope)) as {
        dispatchAction: (c: unknown) => Promise<unknown>;
        performDelete: (id: string) => Promise<void>;
    };
}

const titles = () => pushToast.mock.calls.map(([t]) => t.title);

beforeEach(() => {
    vi.resetAllMocks();
    send.mockResolvedValue(undefined);
    deleteFile.mockResolvedValue(undefined);
    copyRemoved.mockResolvedValue({ outcome: 'copied' });
});

describe('a delete the server did not carry out', () => {
    it.each([
        ['a server error', http(500)],
        ['no permission', http(403, 'Missing permission')],
        ['too many requests', http(429)],
        ['the channel is gone (a different 404)', http(404, 'Channel not found')],
        ['no connection', new Error('Network Error')],
    ])('%s: keeps the file, posts no moderator copy, shows one toast', async (_name, err) => {
        send.mockRejectedValue(err);
        await load().performDelete('m1');
        expect(deleteFile).not.toHaveBeenCalled();
        expect(copyRemoved).not.toHaveBeenCalled();
        expect(dropLocal).not.toHaveBeenCalled();
        expect(titles()).toEqual([DELETE_TOAST]);
        expect(pushToast.mock.calls[0][0].kind).toBe('error');
    });

    it('keys still syncing (nothing was sent): keeps the file, shows one toast', async () => {
        await load({ bundleReady: false }).performDelete('m1');
        expect(send).not.toHaveBeenCalled();
        expect(deleteFile).not.toHaveBeenCalled();
        expect(titles()).toEqual([DELETE_TOAST]);
    });

    it('in a DM: a 404 is a failure too (there is no stored row to be "already gone")', async () => {
        send.mockRejectedValue(http(404, 'Not found'));
        await load({ activeChannel: null, isServerChannel: false }).performDelete('m1');
        expect(deleteFile).not.toHaveBeenCalled();
        expect(titles()).toEqual([DELETE_TOAST]);
    });

    it.each([
        ['the key is behind the channel', http(409, 'STALE_EPOCH')],
        ['the key never arrived', new Error('No channel key for c1')],
    ])('%s: only the key toast, never a second one, and the file stays', async (_name, err) => {
        send.mockRejectedValue(err);
        await load().performDelete('m1');
        expect(titles()).toEqual([KEY_TOAST]);
        expect(keyMissing).toHaveBeenCalledWith('s1', 'c1');
        expect(deleteFile).not.toHaveBeenCalled();
        expect(copyRemoved).not.toHaveBeenCalled();
    });

    it('several failures in a row replace one toast instead of stacking', async () => {
        send.mockRejectedValue(http(500));
        const pane = load();
        await pane.performDelete('m1');
        await pane.performDelete('m1');
        const keys = pushToast.mock.calls.map(([t]) => t.key);
        expect(keys[0]).toBeTruthy();
        expect(new Set(keys).size).toBe(1);
    });
});

describe('a message the server no longer has', () => {
    it('is dropped here without a word, its file is removed, and no moderator copy is posted', async () => {
        send.mockRejectedValue(http(404, 'Target message not found in this channel'));
        await load().performDelete('m1');
        expect(dropLocal).toHaveBeenCalledTimes(1);
        expect(dropLocal.mock.calls[0][0].content).toMatchObject({ type: 'delete', target_id: 'm1' });
        expect(deleteFile).toHaveBeenCalledTimes(1);
        expect(deleteFile.mock.calls[0][0]).toMatch(/\/attachments\/file-1$/);
        expect(pushToast).not.toHaveBeenCalled();
        expect(copyRemoved).not.toHaveBeenCalled();
    });
});

describe('a delete that went through', () => {
    it('posts the moderator copy, then removes the file, with no toast', async () => {
        await load().performDelete('m1');
        expect(send).toHaveBeenCalledWith({ type: 'delete', target_id: 'm1' });
        expect(copyRemoved).toHaveBeenCalledTimes(1);
        expect(deleteFile).toHaveBeenCalledTimes(1);
        expect(copyRemoved.mock.invocationCallOrder[0]).toBeLessThan(deleteFile.mock.invocationCallOrder[0]);
        expect(pushToast).not.toHaveBeenCalled();
    });

    it('a message without a file asks for no file delete', async () => {
        await load({ messages: [{ ...FILE_MESSAGE, content: { type: 'text', text: 'hi' } }] }).performDelete('m1');
        expect(deleteFile).not.toHaveBeenCalled();
        expect(pushToast).not.toHaveBeenCalled();
    });

    it('a failed moderator copy still removes the file (the message IS gone) and says so once', async () => {
        copyRemoved.mockResolvedValue({ outcome: 'failed', reason: 'x' });
        await load().performDelete('m1');
        expect(titles()).toEqual(['Removed, but not logged']);
        expect(deleteFile).toHaveBeenCalledTimes(1);
    });
});

describe('the other actions that use dispatchAction', () => {
    it('a failed edit never shows the delete toast', async () => {
        send.mockRejectedValue(http(500));
        await load().dispatchAction({ type: 'edit', target_id: 'm1', text: 'x' });
        expect(titles()).not.toContain(DELETE_TOAST);
    });
});
