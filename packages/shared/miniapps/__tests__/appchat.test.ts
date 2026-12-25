import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_CHAT_KINDS, APP_CHAT_OPTIONS, appChatErrors, appChatKindOf, appChatOf, appChatOffSentence } from '../appchat';

const v = JSON.parse(readFileSync(join(__dirname, '..', 'vectors', 'app-chat-v1.json'), 'utf8'));

describe('an app\'s own chat (vectors/app-chat-v1.json)', () => {
    it('answers every vector', () => {
        expect(v.options).toEqual([...APP_CHAT_OPTIONS]);
        for (const c of v.chats) expect(appChatOf(c.manifest), c.name).toEqual(c.expect);
        for (const m of v.messages) expect(appChatKindOf(m.content), m.name).toBe(m.kind);
        for (const w of v.validation) expect(appChatErrors(w.chat), JSON.stringify(w.chat)).toEqual(w.errors);
    });
    it('gives every kind of message a message box knows exactly one place', () => {
        const content = readFileSync(join(__dirname, '..', '..', 'content.ts'), 'utf8');
        const union = content.slice(content.indexOf('export type ClientContent ='));
        const types = [...union.slice(0, union.search(/\n(?:export |\/\*\*\n \*)/) >>> 0).matchAll(/type: '([a-z_]+)'/g)].map((x) => x[1]);
        expect(types.length).toBeGreaterThan(15);
        for (const t of types) expect(Object.keys(APP_CHAT_KINDS), t).toContain(t);
    });
});

describe('the sentence about what a chat leaves out', () => {
    it('reads as a sentence for one, two and three kinds', () => {
        expect(appChatOffSentence([])).toBe('');
        expect(appChatOffSentence(['files'])).toBe("This app's chat doesn't allow files.");
        expect(appChatOffSentence(['files', 'gifs'])).toBe("This app's chat doesn't allow files or GIFs.");
        expect(appChatOffSentence(['files', 'gifs', 'voice'])).toBe("This app's chat doesn't allow files, GIFs or voice messages.");
    });
});
