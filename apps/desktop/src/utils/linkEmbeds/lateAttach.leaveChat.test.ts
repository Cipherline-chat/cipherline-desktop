/**
 * Send a link, then leave the chat before its preview is ready (2026-12-07).
 * The chat pane unmounts on a switch, so the late attach must read the row
 * from the app's store and carry on.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { LinkEmbed } from '@cipherline/shared';
import { runLateAttach, sentRowIn, type EmbedsOnlyEdit } from './lateAttach';
import type { PreparedEmbed } from './prepare';

const URL1 = 'https://example.com/page';
const text = `look ${URL1}`;
const minimal: LinkEmbed = { url: URL1, kind: 'card', site: 'example.com' };
const full: LinkEmbed = { url: URL1, kind: 'card', site: 'example.com', title: 'A page' };
type Row = { id: string; content: unknown; send_state?: string };
const row = (id: string, send_state?: string): Row => ({ id, send_state, content: { type: 'text', text, client_msg_id: 'c1', embeds: [minimal] } });

function run(store: Row[], onSleep: (t: number) => void = () => {}) {
    const sent: EmbedsOnlyEdit[] = [];
    let t = 0;
    const outcome = runLateAttach({ text, sent: [minimal], late: [URL1], startedAt: 0, upload: null }, {
        awaitFinal: async (): Promise<PreparedEmbed> => ({ url: URL1, embed: full }),
        finalize: async () => [full],
        findRow: () => sentRowIn(store, 'c1'),
        send: async (e) => { sent.push(e); },
        sleep: async (ms) => { t += ms; onSleep(t); },
        now: () => t,
    });
    return { outcome, sent };
}

describe('late preview of a message whose chat was left', () => {
    it('waits for a row the store does not have yet, and for its delivery', async () => {
        const store: Row[] = [];
        const x = run(store, (t) => {
            if (t === 250) store.push(row('c1', 'sending'));
            if (t === 750) store[0] = row('server-1');
        });
        expect(await x.outcome).toBe('attached');
        expect(x.sent).toEqual([{ type: 'edit', target_id: 'server-1', text, embeds: [full], embeds_only: true }]);
    });

    it('still gives up on a message that never shows (deleted before the preview came)', async () => {
        const x = run([]);
        expect(await x.outcome).toBe('moved-on');
        expect(x.sent).toEqual([]);
    });

    const chatPane = readFileSync(join(__dirname, '../../components/ChatPane.tsx'), 'utf8');
    const dashboard = readFileSync(join(__dirname, '../../components/Dashboard.tsx'), 'utf8');

    it('ChatPane looks the row up in the app store, never in its own (frozen on unmount) list', () => {
        expect(chatPane).toMatch(/findRow: \(\) => sentRowIn\(readThread\(/);
    });

    it('both chat panes get the store reader, which reads the live refs', () => {
        expect(dashboard.match(/readThread=\{readThread\}/g)).toHaveLength(2);
        expect(dashboard).toMatch(/kind === 'channel' \? channelMessagesRef\.current : messagesStateRef\.current/);
    });

    it('a send that finishes after the pane is gone clears the saved draft of what it sent', () => {
        expect(chatPane).toMatch(/composerDrafts\.get\(draftUserId, draftConvKey\) === inputText\) \{\s*composerDrafts\.clear\(draftUserId, draftConvKey\)/);
    });
});
