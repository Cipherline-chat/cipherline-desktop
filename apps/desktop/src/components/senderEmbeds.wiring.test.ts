/**
 * ChatPane is too large to mount in a unit test; these pin the phase-3 wiring
 * the behaviour suites (useComposerEmbeds, prepare, SenderEmbed,
 * linkEmbedBackupTransfer) rely on, so a refactor cannot silently drop it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const src = readFileSync(join(__dirname, 'ChatPane.tsx'), 'utf8');
const dash = readFileSync(join(__dirname, 'Dashboard.tsx'), 'utf8');

describe('ChatPane: sender-built link previews', () => {
    it('builds previews only while the setting allows it and links may be sent here', () => {
        // A link the channel's filters would stop gets no preview either (owner's UX round 2026-12-02, screen 17).
        expect(src).toMatch(/useComposerEmbeds\(\s*inputText,\s*hasUrlInInput && !blockedByEmbed && !blockedByLinkRule && linkPreviewsEnabled\(\)/);
        expect(src).toContain('<ComposerEmbedPreviews embeds={linkPreviews} />');
    });

    it('both text sends (channel and DM) carry the embeds; an edit always states them', () => {
        expect(src).toMatch(/const linkEmbeds = holdForPreview \? \[\] : await outgoingLinkEmbeds\(wireText, editingId, \(u\) => \{ lateUrls = u; \}\);/);
        const textBuilders = src.match(/type: 'text', text: wireText,[^\n]*/g) ?? [];
        expect(textBuilders.length).toBe(2);
        for (const b of textBuilders) expect(b).toContain('...embedsField');
        expect(src).toMatch(/type: 'edit', target_id: editingId, text: wireText,[^\n]*embeds: linkEmbeds \}\)/);
    });

    it('the send never waits past the deadline', () => {
        expect(src).toMatch(/takeAndFinalize\(wireText, linkPreviews\.take, upload, deadlineMs, editTargetId \? undefined : onLate\)/);
    });

    it('plain text is shown at once and delivered with its preview (both DM and channel)', () => {
        expect(src).toMatch(/outgoingLinkEmbeds\(wireText, null, \(u\) => \{ lateUrls = u; \}, HELD_SEND_DEADLINE_MS\)/);
        expect(src).toContain('finalize: heldPreview(msgContent) });');
        expect(src).toContain('finalize: heldPreview(content) });');
        // The previews are taken before the × dismissals are forgotten.
        expect(src.indexOf('HELD_SEND_DEADLINE_MS) : null;')).toBeLessThan(src.indexOf('linkPreviews.reset();', src.indexOf('const holdForPreview')));
    });

    it('renders only validated sender embeds, against the links in the text; others keep the local embed', () => {
        expect(src).toMatch(/const sent = senderEmbedsFor\(text, msg\.content\.embeds, allUrls\);/);
        expect(src).toContain('<SenderEmbed');
        expect(src).toContain('<MessageEmbed key={i} url={u} />');
    });

    it('Remove embed is offered on own, delivered messages only', () => {
        expect(src).toMatch(/onRemove=\{isMe && !undelivered \? \(\) => removeLinkEmbed\(msg, u\) : undefined\}/);
        expect(src).toMatch(/removeLinkEmbed,\s*\n?\s*saveMessage: retention\.saveMessage/);
    });

    it('a DM edit applies the edit\'s embeds (withEditEmbeds)', () => {
        expect(dash).toMatch(/withEditEmbeds\(withEditCardStyle\(withEditFont\(/);
    });
});
