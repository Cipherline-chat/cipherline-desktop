import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Voice notes are built from small tested modules; this pins that they are
 * actually WIRED into the app (a module that is tested alone but never
 * registered is the bug class this guards against). The big components
 * (ChatPane, Dashboard) cannot be rendered in a unit test, so it reads them.
 */
const SRC = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');
const count = (s: string, needle: string) => s.split(needle).length - 1;

describe('voice-note wiring', () => {
    const chat = read('components/ChatPane.tsx');

    it('both attachment paths (DM/group and channel) take the voice field and put it in the encrypted content', () => {
        expect(chat).toMatch(/const uploadFile = async \(file: File, devices: [^)]*extra\?: \{ voice\?: VoiceNoteMeta \}\)/);
        expect(chat).toMatch(/const uploadFileToChannel = async \(file: File, channelId: string, extra\?: \{ voice\?: VoiceNoteMeta \}\)/);
        expect(count(chat, '...(extra?.voice ? { voice: extra.voice } : {}),')).toBe(2);
    });

    it('a recorded take is sent through those same paths, with the contract filename and meta', () => {
        expect(chat).toContain('const file = voiceTakeFile(take);');
        expect(chat).toContain('const voice = voiceMetaOf(take);');
        expect(chat).toContain('uploadFileToChannel(file, activeChannel.channel_id, { voice })');
        expect(chat).toContain('uploadFile(file, recipients, { voice })');
    });

    it('the composer has the mic button and the recording bar', () => {
        expect(chat).toContain('data-testid="composer-mic"');
        expect(chat).toContain('<VoiceRecorderBar');
        // In-call gate: the registry is subscribed, not read once.
        expect(chat).toContain('useSyncExternalStore(subscribeActiveCall, getHasActiveCall)');
    });

    it('the feed hands voice notes to FileViewer, which renders the player', () => {
        expect(count(chat, 'voice={voiceNoteOf(msg.content)}')).toBeGreaterThanOrEqual(2);
        expect(chat).toContain('voiceNextKey={nextVoiceKey[msg.id] ?? null}');
        const fv = read('components/FileViewer.tsx');
        expect(fv).toContain('<VoiceNotePlayer');
        expect(fv).toMatch(/if \(voice && isAudio && !mediaError\)/);
    });

    it('notifications and the conversation list say "Voice message (m:ss)"', () => {
        const dash = read('components/Dashboard.tsx');
        expect(dash).toMatch(/voiceNotifText\(m\.content\) \?\? (?:i18n\.t\()?'📎 Attachment'/);
        expect(dash).toMatch(/notifyBody = [^\n]*voiceNotifText\(content\)/);
        expect(dash).toContain('<VoiceNoteLabel durationMs={voiceNoteOf(lastMsg.content)!.durationMs}');
    });

    it('pins, shared files and the report preview know voice notes', () => {
        expect(read('components/PinnedMessagesPanel.tsx')).toContain('<VoiceNotePlayer');
        const shared = read('components/SharedContentModal.tsx');
        expect(shared).toContain('voiceNoteLabel(item.voiceMs)');
        expect(shared).toContain('voiceMs: voiceNoteOf(c)?.durationMs ?? null');
        expect(read('components/ReportModal.tsx')).toMatch(/voice/i);
    });
});
