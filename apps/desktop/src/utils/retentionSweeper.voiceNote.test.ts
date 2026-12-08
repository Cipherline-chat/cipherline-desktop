import { describe, it, expect } from 'vitest';
import { encodeWaveformB64, isVoiceNoteContent } from '@cipherline/shared';
import { sweepRetention, retentionRuleFor } from './retentionSweeper';
import type { StoragePolicy } from '../hooks/useRetentionPolicy';

/**
 * A voice note is an ATTACHMENT for retention (owner, 2026-12-06: "they can be
 * treated as an attachment for retention policies"). It is an ordinary
 * `type: 'attachment'` row with an extra `voice` field, so it must age with
 * the chat's attachment window (never the message window), hand its
 * attachment id to the server-side delete, and stay forever when the user
 * saved it. These tests pin that the `voice` field changes none of it.
 */

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

const policy = (over: Partial<StoragePolicy> = {}): StoragePolicy => ({
    messageRetention: '1wk',
    attachmentRetention: '1wk',
    savedMessageIds: [],
    unsavedMessageIds: [],
    savedAttachmentIds: [],
    unsavedAttachmentIds: [],
    ...over,
} as StoragePolicy);

const voiceNote = (id: string, ageMs: number) => ({
    id,
    timestamp: NOW - ageMs,
    content: {
        type: 'attachment',
        attachment_id: `att-${id}`,
        mime: 'audio/webm',
        filename: 'voice-message-2026-12-06-120000.webm',
        size: 48_213,
        voice: { duration_ms: 12_480, waveform_b64: encodeWaveformB64(new Uint8Array(64).fill(200)) },
    },
});
const text = (id: string, ageMs: number) => ({ id, timestamp: NOW - ageMs, content: { type: 'text', text: 'hi' } });

describe('sweepRetention: a voice note follows the ATTACHMENT window', () => {
    it('the fixture really is a voice note, and its rule is "attachment"', () => {
        expect(isVoiceNoteContent(voiceNote('v', 0).content)).toBe(true);
        expect(retentionRuleFor(voiceNote('v', 0).content.type)).toBe('attachment');
    });

    it('expires on the attachment window and asks the server to delete the blob', () => {
        const p = policy({ messageRetention: 'never', attachmentRetention: '1wk' });
        const out = sweepRetention({ c1: [voiceNote('old', 8 * DAY), voiceNote('fresh', 2 * DAY), text('t', 8 * DAY)] }, p, NOW);
        expect(out.prunedState.c1.map(m => m.id)).toEqual(['fresh', 't']);
        expect(out.attachmentsToDelete).toEqual(['att-old']);
        expect(out.purgedMessageIds).toEqual({ c1: ['old'] });
    });

    it('ignores the MESSAGE window: text expiring in a week does not take a month-window voice note with it', () => {
        const p = policy({ messageRetention: '1wk', attachmentRetention: '1mo' });
        const out = sweepRetention({ c1: [voiceNote('v', 10 * DAY), text('t', 10 * DAY)] }, p, NOW);
        expect(out.prunedState.c1.map(m => m.id)).toEqual(['v']);
        expect(out.attachmentsToDelete).toEqual([]);
    });

    it('attachments Forever keeps every voice note, however old, even when messages expire', () => {
        const out = sweepRetention({ c1: [voiceNote('v', 400 * DAY)] }, policy({ messageRetention: '1wk', attachmentRetention: 'never' }), NOW);
        expect(out.prunedState.c1.map(m => m.id)).toEqual(['v']);
    });

    it('keeps a voice note the user SAVED, however old', () => {
        const p = policy({ attachmentRetention: '1wk', savedAttachmentIds: ['att-saved'] });
        const out = sweepRetention({ c1: [voiceNote('saved', 60 * DAY), voiceNote('gone', 60 * DAY)] }, p, NOW);
        expect(out.prunedState.c1.map(m => m.id)).toEqual(['saved']);
        expect(out.attachmentsToDelete).toEqual(['att-gone']);
    });

    it('a voice note the user un-saved gets the same 24 h grace as any attachment', () => {
        const p = policy({ unsavedAttachmentIds: ['att-u'], unsavedAttachmentTimestamps: { 'att-u': NOW - 2 * HOUR } });
        const out = sweepRetention({ c1: [voiceNote('u', 30 * DAY)] }, p, NOW);
        expect(out.prunedState.c1.map(m => m.id)).toEqual(['u']);
    });
});
