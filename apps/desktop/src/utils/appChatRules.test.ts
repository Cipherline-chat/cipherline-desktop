import { describe, expect, it } from 'vitest';
import { Miniapps } from '@cipherline/shared';
import { appChatFiles, appChatOffText, appChatOfChannel , channelLabel } from './appChatRules';
import { pausedTitle, removedMany, slowmodeHint, updateLead } from './modState/copy';

const chat = (chat: unknown) => Miniapps.appChatOf({ chat });
const file = (type: string) => ({ type });

describe('what an app\'s chat leaves out', () => {
    it('takes everything outside an app channel', () => {
        expect(appChatOfChannel({ kind: 'text', miniapp_chat: chat(true)! })).toBeNull();
        expect(appChatFiles([file('text/plain')], null)).toEqual({ ok: [file('text/plain')], why: null });
    });
    it('keeps the allowed files and says which kind was left out', () => {
        const both = [file('image/png'), file('text/plain')];
        expect(appChatFiles(both, chat({ files: false }))).toEqual({ ok: [file('image/png')], why: "This app's chat doesn't allow files." });
        expect(appChatFiles(both, chat({ files: false, pictures: false }))).toEqual({ ok: [], why: "This app's chat doesn't allow pictures or files." });
    });
    it('reads as a sentence', () => {
        expect(appChatOffText(['files', 'gifs', 'voice'])).toBe("This app's chat doesn't allow files, GIFs or voice messages.");
    });
});

describe('an app\'s chat is named, never numbered', () => {
    it('has no "#" for an app channel, and one for a text channel', () => {
        expect(channelLabel({ name: 'Table Flip', kind: 'app' })).toBe('Table Flip chat');
        expect(channelLabel({ name: 'general', kind: 'text' })).toBe('#general');
        for (const line of [slowmodeHint('Table Flip', '12 s', true).lead, pausedTitle('Table Flip', true), updateLead('Table Flip', true), removedMany(2, 'Table Flip', 0, 0, true)]) {
            expect(line).toContain('Table Flip chat');
            expect(line).not.toContain('#');
        }
    });
});
