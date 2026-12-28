/**
 * Wiring for the moderator copy of removed messages (D4): ChatPane copies ONLY after a delete that really went through, only for someone
 * else's message, shows the chip from the server's answer, and nothing else in the app can capture a member's own edits or deletes.
 * Source-level on purpose: ChatPane is far too large to mount; the rules themselves are tested in utils/modLogCopy.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const src = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
const chat = src('ChatPane.tsx');

describe('ChatPane: the copy step', () => {
    const start = chat.indexOf('const performDelete = async');
    const end = chat.indexOf('const requestDelete =', start);
    const body = chat.slice(start, end);

    it('dispatchAction reports whether the action reached the server, and tells "already gone" apart from "failed"', () => {
        expect(chat).toMatch(/const dispatchAction = async \(content: ClientContent\): Promise<'sent' \| 'already-gone' \| 'failed' \| 'failed-told'>/);
    });
    it('performDelete copies only AFTER the delete succeeded, and decides with the pure rules (own message, covered status, permission, server channel)', () => {
        expect(start).toBeGreaterThan(0);
        expect(body).toMatch(/const outcome = await dispatchAction\(\{ type: 'delete', target_id: msgId \}\)/);
        expect(body).toMatch(/if \(outcome === 'sent' && target && activeChannel && token && deviceId\)/);
        expect(body.indexOf('await dispatchAction')).toBeLessThan(body.indexOf('copyRemovedMessageDetailed('));
        expect(body).toMatch(/isOwnMessage: isOwnRow\(target\)/);
        expect(body).toMatch(/status: modCopy, isServerChannel, canManageMessages/);
        expect(body).toMatch(/isRealMessage: !\(target as \{ system_event\?: unknown \}\)\.system_event/);
    });
    it('a failed copy is said out loud (the message is gone, the copy is not), never swallowed', () => {
        expect(body).toMatch(/copy\.outcome === 'failed'\) toast\.push/);
    });
    it('the failure notice is persistent and names the reason (describeCopyFailure), not a transient generic toast', () => {
        expect(body).toMatch(/message: describeCopyFailure\(copy\.reason\), durationMs: 0/);
    });
    it('the moderator\'s device ensures the mod-log channel key (mint or request) before the copy is encrypted', () => {
        expect(body).toMatch(/ensureChannelKey: \(modLogChannelId\) => ensureHiddenChannelKey\(activeChannel\.server_id, modLogChannelId\)/);
        expect(body).toMatch(/copyRemovedMessageDetailed\(/);
    });
    it('the local-only (client join/leave line) delete returns before the copy step', () => {
        expect(body.indexOf("=== 'local'")).toBeLessThan(body.indexOf('copyRemovedMessageDetailed('));
        expect(body).toMatch(/return;\s*\}\s*const outcome/);
    });
    it('the status comes from the server per channel, and the chip is drawn from the same value', () => {
        expect(chat).toMatch(/const modCopy = useModCopyStatus\(activeChannel\?\.channel_id \?\? null, token, isServerChannel\)/);
        expect(chat).toMatch(/<ModCopyChip status=\{modCopy\} \/>/);
    });
    it('the confirm dialog tells a moderator about the copy only for someone else\'s message', () => {
        expect(chat).toMatch(/keepsCopyDays: !isOwnMessage && modCopy\.covered && modCopy\.copy_to_channel_id && canManageMessages \? modCopy\.retention_days : null/);
    });
});

describe('what is NOT built (option 3)', () => {
    const walk = (dir: string, out: string[] = []): string[] => {
        for (const n of readdirSync(dir)) {
            const p = join(dir, n);
            if (statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p, out); } else if (/\.(ts|tsx)$/.test(n) && !/\.test\./.test(n)) out.push(p);
        }
        return out;
    };
    it('only ChatPane.performDelete calls copyRemovedMessage(Detailed): no edit hook, no own-delete hook, no inbox delete, no background capture', () => {
        const callers = walk(join(__dirname, '..')).filter(f => /copyRemovedMessage(?:Detailed)?\(/.test(readFileSync(f, 'utf8')) && !/utils[\\/]modLogCopy\.ts$/.test(f));
        expect(callers.map(f => f.replace(/.*src[\\/]/, '').replace(/\\/g, '/'))).toEqual(['components/ChatPane.tsx']);
    });
    it('the mod-inbox delete (a surface that never holds the message text) does not copy anything', () => {
        expect(src('modinbox/deleteChannelMessage.ts')).not.toMatch(/mod_log_copy|copyRemovedMessage|modLogCopy/);
    });
    it('nothing keeps a buffer of decrypted messages for the copy: the module has no store of any kind', () => {
        const mod = readFileSync(join(__dirname, '..', 'utils', 'modLogCopy.ts'), 'utf8');
        expect(mod).not.toMatch(/secureLocalStore|localStorage|sessionStorage|indexedDB/);
    });
});
