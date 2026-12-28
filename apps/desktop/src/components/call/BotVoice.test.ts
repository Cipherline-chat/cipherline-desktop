import { describe, expect, it, vi } from 'vitest';

const mem = new Map<string, string>();
vi.mock('../../utils/secureLocalStore', () => ({
    default: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } },
}));
vi.mock('../../utils/apps/appsClient', () => ({}));
vi.mock('../../utils/apps/botPeople', () => ({ botOf: () => null, canOfferBotMessage: () => false, messageIfBot: () => false }));
vi.mock('../apps/AppIdentity', () => ({ AppAvatar: () => null, AppTag: () => null }));
vi.mock('../../hooks/useParticipantAudio', () => ({ useParticipantAudio: () => {} }));
vi.mock('./VideoTile', () => ({ usePersistentVolume: () => [1, () => {}], useFastIsSpeaking: () => false }));
vi.mock('./PopoverMenu', () => ({ ActionRow: () => null, CheckRow: () => null }));

import { BotVoiceStore, type BotEntry } from './BotVoice';

const BOT = '11111111-1111-4111-8111-111111111111';
const entry = (name = 'Tunes'): BotEntry => ({ identity: `${BOT}~bot-voice`, botUserId: BOT, appId: '22222222-2222-4222-8222-222222222222', name, participant: {} as never });

describe('BotVoiceStore', () => {
    it('mute for me persists per bot and is restored when the bot comes back', () => {
        const s = new BotVoiceStore();
        s.setBots([entry()]);
        expect(s.isMuted(BOT)).toBe(false);
        s.setMuted(BOT, true);
        expect(mem.get(`cipherline_bot_voice_muted_${BOT}`)).toBe('1');
        const later = new BotVoiceStore();
        later.setBots([entry()]);
        expect(later.isMuted(BOT)).toBe(true);
        later.setMuted(BOT, false);
        expect(mem.has(`cipherline_bot_voice_muted_${BOT}`)).toBe(false);
    });
    it('an unchanged roster does not notify; a changed one does', () => {
        const s = new BotVoiceStore();
        const p = {} as never;
        const e = { ...entry(), participant: p };
        const fn = vi.fn();
        s.subscribe(fn);
        s.setBots([e]);
        s.setBots([{ ...e }]);
        expect(fn).toHaveBeenCalledTimes(1);
        s.setBots([]);
        expect(fn).toHaveBeenCalledTimes(2);
    });
    it('a bot a moderator turned off is listed until it rejoins or is turned on', () => {
        const s = new BotVoiceStore();
        s.markVoiceOff(BOT, 'Tunes', 'a');
        s.markVoiceOff(BOT, 'Tunes', 'a');
        expect(s.getSnapshot().voiceOff).toHaveLength(1);
        s.setBots([entry()]);
        expect(s.getSnapshot().voiceOff).toHaveLength(0);
        s.markVoiceOff(BOT, 'Tunes', 'a');
        s.clearVoiceOff(BOT);
        expect(s.getSnapshot().voiceOff).toHaveLength(0);
    });
});
