/**
 * Sticker sends are INSTANT, like plain text (owner 2026-12-05: "stickers can take a good long time to send"). Measured with
 * harness/sticker-send-bench.mjs: the sender-side explicit label that every sticker send awaited BEFORE anything showed costs 0.7-1.3 s cold
 * on WASM / 7-9 s cold on the CPU fallback, then 0.12-0.16 s (WASM) / ~3 s (CPU) per frame, up to 3 frames for an animated sticker, and the
 * POST (up to ~0.9 MB of embedded bytes for a personal sticker) only started after that. Now the row is shown first and the label, the
 * encryption and the POST run behind it in the conversation's ordered delivery lane.
 *
 * Source-scan wiring checks (the repo's *.wiring style; ChatPane is far too large to mount here) plus the warm-up helper's behaviour.
 */
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { warmSendClassifier } from '../../utils/explicitBlur/sharedAssetGate';

const SRC = path.resolve(__dirname, '..', '..');
const chatPane = fs.readFileSync(path.join(SRC, 'components', 'ChatPane.tsx'), 'utf8');
const body = (src: string, start: string, end: string): string => {
    const a = src.indexOf(start);
    expect(a).toBeGreaterThan(-1);
    const b = src.indexOf(end, a);
    expect(b).toBeGreaterThan(a);
    return src.slice(a, b);
};
const sendSticker = body(chatPane, 'const handleSendSticker = async (pick: StickerPick) => {', "     * Send the user's OWN contact verification code");
const enqueue = body(chatPane, 'const enqueueDelivery = (job: DeliveryJob): void => {', 'const retrySend = ');

describe('a sticker send shows the sticker before any slow work', () => {
    it('goes through the instant-send lane, not the awaited sendClientContent path', () => {
        expect(sendSticker).not.toContain('sendClientContent(');
        expect(sendSticker).toMatch(/enqueueDelivery\(activeChannel/);
        expect(sendSticker).toMatch(/serverId: activeChannel\.server_id, content, replyChannelId: crossReply\?\.channelId, finalize \}/);
        expect(sendSticker).toMatch(/\{ kind: 'dm', conversationId: activeChat\.id, content, finalize \}/);
    });

    it('the row is put in the feed marked sending (channel and DM) BEFORE the delivery is queued', () => {
        const shownChannel = sendSticker.indexOf("send_state: 'sending',\n                ...replyChannelField,");
        const shownDm = sendSticker.indexOf("conversation_id: activeChat.id, send_state: 'sending' })");
        const queued = sendSticker.indexOf('enqueueDelivery(');
        expect(shownChannel).toBeGreaterThan(-1);
        expect(shownDm).toBeGreaterThan(-1);
        expect(shownChannel).toBeLessThan(queued);
        expect(shownDm).toBeLessThan(queued);
    });

    it('the explicit label is awaited ONLY inside finalize (behind the shown row), never on the way to showing it', () => {
        const fin = body(sendSticker, 'const finalize = async (): Promise<ClientContent | null> => {', 'if (activeChannel) {');
        expect(fin).toContain("await explicitLabelForKey(`sticker:${ref.source}:${ref.id}`");
        expect(fin).toMatch(/=== 'explicit' && explicitSendBlocked\(\)\) \{[\s\S]*?return null;/);
        const outside = sendSticker.replace(fin, '');
        expect(outside).not.toMatch(/explicitLabelForKey|stickerBytes\(/);
    });

    it('a refused sticker is taken back (local only) and a labelled one patches the shown row', () => {
        expect(enqueue).toMatch(/job\.finalize \? job\.finalize\(\) : Promise\.resolve\(job\.content\)/);
        expect(enqueue).toMatch(/if \(c === null\) \{\s*\/\/[^\n]*\n\s*markCancelled\(clientMsgId\);\s*discardUnsent\(\{ id: clientMsgId, content: job\.content \}\);/);
        expect(enqueue).toMatch(/if \(c !== job\.content\) onPatchSentMessage\?\.\(job\.kind, job\.conversationId, clientMsgId, \{ content: c \}\);/);
        // Both lanes skip the network entirely for a refused one (no recipients claimed, no POST).
        expect((enqueue.match(/if \(contentJson === null\) return null;/g) ?? []).length).toBe(2);
        expect((enqueue.match(/post: async \(prepared\) => \{\s*if \(!prepared\) return;/g) ?? []).length).toBe(2);
    });

    it('opening the sticker picker starts loading the label model', () => {
        expect(chatPane).toMatch(/if \(!stickerAnchorRect\) warmSendClassifier\(\);\s*setStickerAnchorRect\(r => \(r \? null/);
    });
});

describe('warmSendClassifier', () => {
    it('asks the classifier to warm, and never throws (sync throw or rejection)', async () => {
        const warm = vi.fn().mockResolvedValue('wasm');
        warmSendClassifier({ warm });
        expect(warm).toHaveBeenCalledTimes(1);
        expect(() => warmSendClassifier({ warm: () => { throw new Error('boom'); } })).not.toThrow();
        expect(() => warmSendClassifier({ warm: () => Promise.reject(new Error('boom')) })).not.toThrow();
        await new Promise(r => setTimeout(r, 0)); // an unhandled rejection would fail the run
    });
});
