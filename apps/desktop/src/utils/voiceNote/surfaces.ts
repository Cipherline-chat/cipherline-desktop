/**
 * Voice notes everywhere a message is shown as a line of text: the
 * conversation list, notifications, reply quotes, pins, the shared-files list,
 * search, moderation copies, reports. They say "Voice message (0:12)"
 * (`voiceNoteLabel`, packages/shared/voice-note.ts) instead of the .webm
 * filename. Only a content that passes `parseVoiceNote` counts; anything else
 * stays the ordinary attachment it is.
 */
import { parseVoiceNote, voiceNoteLabel, type ParsedVoiceNote } from '@cipherline/shared';

/** The validated voice note in a decrypted message content, or null. */
export function voiceNoteOf(content: unknown): ParsedVoiceNote | null {
    const c = content as { type?: unknown; mime?: unknown; voice?: unknown } | null | undefined;
    if (!c || typeof c !== 'object' || c.type !== 'attachment') return null;
    return parseVoiceNote(c);
}

/** "Voice message (0:12)" for a voice note, else null. */
export function voicePreviewText(content: unknown): string | null {
    const v = voiceNoteOf(content);
    return v ? voiceNoteLabel(v.durationMs) : null;
}

/** Text-only surfaces (OS notifications, reaction toasts) cannot draw an icon: an emoji stands in. */
export const VOICE_NOTE_EMOJI = '🎤';

/** "🎤 Voice message (0:12)" for a voice note, else null. */
export function voiceNotifText(content: unknown): string | null {
    const t = voicePreviewText(content);
    return t ? `${VOICE_NOTE_EMOJI} ${t}` : null;
}
