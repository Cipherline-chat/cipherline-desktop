import * as i18n from '../i18n';
/**
 * The words on a member join / leave row ("welcome rows", owner 2026-12-04:
 * "make them look more like a welcome ... some random welcome every time with a
 * large lot to choose from").
 *
 * RANDOM, BUT STABLE. The line is picked from the pool by the ROW ID (the
 * server's message id, or the deterministic id of an ephemeral legacy line), so
 * the same row reads the same on every re-render, after a reload and on every
 * device - desktop, iPhone and Android pick the same line for the same row.
 *
 * PARITY CONTRACT (the phone port in cipherline-native mirrors this file):
 *   - the pools are the exact strings below, in this order;
 *   - seed = FNV-1a 32-bit over the UTF-8 bytes of the row id;
 *   - index = seed % pool length;
 *   - every line has exactly one `{name}`.
 * `welcomeLines.test.ts` pins sample ids to their picks; the phone tests pin the
 * same ids, so the two cannot drift silently. Adding or reordering lines
 * changes which line an existing row shows (everywhere at once, which is fine),
 * so do it in BOTH repos in one go.
 *
 * VOICE. Warm, light, safe for anyone to read: no pronouns that assume a gender
 * (a name, "them" or "you" only), no in-jokes that need context, nothing about
 * age, looks, food or drink. Leaves are kinder and quieter than joins - someone
 * leaving is not news to celebrate, and they might come back.
 */

export const NAME_TOKEN = '{name}';

/** 64 join lines. */
export const JOIN_LINES: readonly string[] = Object.freeze([
    'Welcome aboard, {name}!',
    '{name} just joined. Say hi!',
    'Everyone, give {name} a warm welcome.',
    '{name} is here. Make some room!',
    'Hey {name}, so glad you made it!',
    '{name} just walked in. Pull up a chair!',
    "Look who's here: it's {name}!",
    '{name} has entered the chat.',
    'Welcome in, {name}. Make yourself at home.',
    '{name} just arrived. The more the merrier!',
    'A big hello to {name}!',
    '{name} found their way here. Welcome!',
    'Say hello to {name}, everyone!',
    '{name} joined the crew.',
    'Good to have you here, {name}!',
    '{name} just dropped in. Welcome!',
    'Room for one more? Welcome, {name}!',
    '{name} surfaced from the deep. Hi!',
    'A new light in the deep: welcome, {name}!',
    '{name} is in the house!',
    'Welcome, {name}! We saved you a seat.',
    '{name} just joined the conversation.',
    'So glad you came, {name}.',
    '{name} made it! Let the hellos begin.',
    'Hello, {name}! Pull up a seat and stay a while.',
    'Everybody wave at {name}!',
    "{name} is here. Now it's a party!",
    '{name} just swam in. Welcome!',
    'Welcome to the server, {name}!',
    '{name} has arrived. Grab a seat anywhere!',
    'Fresh face alert: welcome, {name}!',
    '{name} just tuned in. Hi there!',
    'Ahoy, {name}! Glad to have you.',
    '{name} rolled in. Welcome!',
    'The door just opened for {name}. Welcome in!',
    '{name} joined us. Hello and welcome!',
    'Please welcome {name} to the server!',
    '{name} is here! Everyone say hi.',
    'Welcome, {name}. Your seat is ready.',
    '{name} just popped in. Welcome!',
    'Hi {name}! Happy to have you here.',
    '{name} wandered in. Make yourself comfy!',
    'Our circle just got bigger: welcome, {name}!',
    '{name} joined. The conversation just got better.',
    "Welcome, {name}! Jump in whenever you're ready.",
    '{name} is officially here. Welcome!',
    '{name} lit up the room. Welcome!',
    'Look alive, everyone: {name} just joined!',
    '{name} just pulled up. Welcome!',
    'A warm welcome to {name}!',
    '{name} came aboard. Hello!',
    'Welcome to the neighborhood, {name}!',
    '{name} is here to hang out. Welcome!',
    'Sending a glowing hello to {name}!',
    '{name} just made it in. Welcome!',
    "Hello and welcome, {name}! Say hi when you're ready.",
    '{name} joined. Someone show them around!',
    'Welcome, {name}! Good things happen here.',
    '{name} just stepped in. Hi!',
    'Everyone, meet {name}!',
    '{name} has joined the fun!',
    'Here comes {name}! Welcome!',
    "Welcome, {name}! It's nice to meet you.",
    '{name} drifted in on the current. Welcome!',
]);

/** 32 leave lines: kinder and quieter. */
export const LEAVE_LINES: readonly string[] = Object.freeze([
    '{name} headed out. Take care!',
    '{name} left the server. Safe travels!',
    'See you around, {name}!',
    '{name} moved on. Best of luck!',
    '{name} said goodbye for now.',
    'So long, {name}. Thanks for stopping by!',
    "{name} has left. The door's always open.",
    'Farewell, {name}. Take care out there!',
    '{name} stepped out. Wishing them well.',
    'Until next time, {name}!',
    '{name} drifted off. Safe waters!',
    '{name} left. Thanks for being here!',
    'Bye for now, {name}!',
    '{name} is off to new adventures.',
    '{name} waved goodbye.',
    "Take care, {name}. You're welcome back anytime.",
    '{name} checked out. All the best!',
    '{name} headed for the exit. Be well!',
    'Goodbye, {name}. It was nice having you.',
    '{name} has moved on. Fair winds!',
    '{name} left the server. Hope to see you again!',
    '{name} swam off. Take care!',
    'Catch you later, {name}!',
    '{name} signed off. Good luck out there!',
    '{name} left. Thanks for the good times!',
    '{name} took their leave. Be well!',
    '{name} slipped out. Take care!',
    'Wishing you well, {name}!',
    "{name} has gone. The light's on if you come back.",
    '{name} left. See you on the next current!',
    '{name} said farewell. All the best!',
    '{name} is heading out. Bye for now!',
]);

const encoder = new TextEncoder();

/** FNV-1a 32-bit over the UTF-8 bytes of `id` (the parity contract above). */
export function welcomeSeed(id: string): number {
    let h = 0x811c9dc5;
    for (const b of encoder.encode(id)) {
        h ^= b;
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

export type WelcomeKind = 'join' | 'leave';

/**
 * A deleted account's row reads plainly, not as a cheery welcome ("Deleted
 * user is here! Everyone say hi." greets nobody). Part of the parity contract.
 */
export const GONE_JOIN_LINE = i18n.msg('{name} joined the server.');
export const GONE_LEAVE_LINE = i18n.msg('{name} left the server.');

/** The pool index for a row (exported for the parity tests). */
export function welcomeLineIndex(rowId: string, kind: WelcomeKind): number {
    const pool = kind === 'join' ? JOIN_LINES : LEAVE_LINES;
    return welcomeSeed(rowId) % pool.length;
}

/**
 * The template for a row: one of the pool lines, the same one for the same id
 * everywhere - or the plain line when the account was deleted (`accountGone`).
 */
export function welcomeTemplate(rowId: string, kind: WelcomeKind, accountGone = false): string {
    if (accountGone) return kind === 'join' ? i18n.tDynamic(GONE_JOIN_LINE) : i18n.tDynamic(GONE_LEAVE_LINE);
    const pool = kind === 'join' ? JOIN_LINES : LEAVE_LINES;
    return pool[welcomeLineIndex(rowId, kind)];
}

/** A template split around `{name}`, so the name can be styled (and clicked) on its own. */
export interface WelcomeLineParts {
    before: string;
    after: string;
}

export function welcomeLineParts(rowId: string, kind: WelcomeKind, accountGone = false): WelcomeLineParts {
    const t = welcomeTemplate(rowId, kind, accountGone);
    const at = t.indexOf(NAME_TOKEN);
    return { before: t.slice(0, at), after: t.slice(at + NAME_TOKEN.length) };
}

/** The whole line as plain text (accessibility label, copy, notification-free contexts). */
export function welcomeLineText(rowId: string, kind: WelcomeKind, name: string, accountGone = false): string {
    const { before, after } = welcomeLineParts(rowId, kind, accountGone);
    return `${before}${name}${after}`;
}
