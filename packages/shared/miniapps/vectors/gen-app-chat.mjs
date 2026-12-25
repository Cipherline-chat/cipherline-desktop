// node miniapps/vectors/gen-app-chat.mjs  (after `tsc`): writes app-chat-v1.json from the built rule.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const M = createRequire(import.meta.url)('../../dist/miniapps/appchat.js');
const chats = [
    ['left out', {}], ['false', { chat: false }], ['true', { chat: true }], ['empty options', { chat: {} }],
    ['files and GIFs off', { chat: { files: false, gifs: false } }],
    ['everything off', { chat: Object.fromEntries(M.APP_CHAT_OPTIONS.map((k) => [k, false])) }],
    ['not a chat', { chat: 'yes' }], ['a list', { chat: [] }], ['null', { chat: null }],
    ['unchecked: a value that is not true or false', { chat: { files: 'no' } }],
    ['unchecked: an unknown key', { chat: { hats: false } }],
];
const messages = [
    ['text', { type: 'text' }], ['sticker', { type: 'text', sticker: { id: 's' } }], ['photo', { type: 'attachment', mime: 'image/png' }],
    ['video', { type: 'attachment', mime: 'video/mp4' }], ['document', { type: 'attachment', mime: 'application/pdf' }],
    ['sound file', { type: 'attachment', mime: 'audio/mpeg' }], ['voice message', { type: 'attachment', mime: 'audio/webm', voice: { duration_ms: 1000 } }],
    ['GIF', { type: 'klipy_gif' }], ['reaction', { type: 'reaction' }], ['card', { type: 'card', card: {} }],
    ['card with a picture', { type: 'card', card: { image: {} } }], ['app card', { type: 'miniapp_card' }], ['edit', { type: 'edit' }],
    ['delete', { type: 'delete' }], ['call event', { type: 'call_event' }], ['unknown', { type: 'hologram' }],
];
const wrong = [true, false, {}, { files: false }, 'yes', 1, [], null, { hats: true }, { files: 'no' }];
writeFileSync(new URL('./app-chat-v1.json', import.meta.url), `${JSON.stringify({
    options: M.APP_CHAT_OPTIONS,
    chats: chats.map(([name, manifest]) => ({ name, manifest, expect: M.appChatOf(manifest) })),
    messages: messages.map(([name, content]) => ({ name, content, kind: M.appChatKindOf(content) })),
    validation: wrong.map((chat) => ({ chat, errors: M.appChatErrors(chat) })),
}, null, 1)}\n`);
