/**
 * What a developer reads when the bridge says no. Both hosts (the real one and the SDK's fake host) take their words
 * from here, so an app sees the same sentence in a test as on a server. Each names the field, what was given (never
 * the text of a message or a file), what is allowed and what to do, and stays under the 200 characters an error carries.
 *
 * Published apps look for "needs a click", "capability" and "timed out" in messages: keep those words.
 */
import { BRIDGE_EVENTS, BRIDGE_METHODS, eventAllowed, validateParams } from './bridge';
import { ACTION_ID_RE, APP_USER_ID_RE, CLIENT_EVENT_ID_RE, EVENT_TYPE_RE, OPAQUE_ID_RE, SETTING_ID_RE, UUID_RE, YOUTUBE_ID_RE } from './ids';
import { MiniappLimits } from './limits';
import { CAPABILITIES, type Capability } from './manifest';
import { byteLength, validateIssues, jsonSize, type Issue, type Schema } from './schema';
import { plainEmojiText } from './emojitext';
import { EnvelopeWords } from './envelope-words';
import { HELPER_NAME_RE } from './abilities/helper';
import { LINK_URL_RE } from './abilities/links';
import type { MiniappErrorCode } from './errors';

export interface Explained { code: MiniappErrorCode; message: string }

/** Fields whose value is an identifier or a choice, so saying it back helps and leaks nothing. */
const SAY_BACK = new Set(['name', 'id', 'action', 'provider', 'method', 'mime', 'for', 'helper', 'h', 'kind', 'mode', 'state', 'type', 'seq', 'room', 'cap', 'transfer']);

const PATTERNS: Array<[RegExp, string]> = [
    [OPAQUE_ID_RE, 'an id (8-64 letters, digits, -)'],
    [APP_USER_ID_RE, 'a member id from members or ctx.me.id'],
    [ACTION_ID_RE, 'an action id (a-z, 0-9, _ .)'],
    [SETTING_ID_RE, 'a setting id (a-z, 0-9, _)'],
    [EVENT_TYPE_RE, 'a type like "move.made" (a-z, 0-9, _ .)'],
    [CLIENT_EVENT_ID_RE, '8-64 letters, digits, - or _'],
    [UUID_RE, 'a UUID'],
    [YOUTUBE_ID_RE, 'an 11 character video id'],
    [HELPER_NAME_RE, 'a name like "plugin.call" (a-z first, 0-9 _ . -, up to 48)'],
    [LINK_URL_RE, 'an https:// address or a game link, without spaces'],
];
const patternWords = (re: RegExp): string => {
    const known = PATTERNS.find(([r]) => r.source === re.source);
    if (known) return known[1];
    if (re.source.startsWith('^https:')) return 'an https:// address without spaces';
    if (re.source === '^[^\\r\\n\\t]*$') return 'one line of text (no line breaks or tabs)';
    return `text matching /${re.source.slice(0, 50)}/`;
};

/** What an allowed value looks like. */
export function allowedWords(sc: Schema): string {
    switch (sc.t) {
        case 'str': return sc.oneOf ? sc.oneOf.map((x) => `"${x}"`).join(' or ') : sc.re ? patternWords(sc.re) : sc.max ? `text up to ${sc.max} characters` : 'text';
        case 'num': return `a ${sc.int ? 'whole ' : ''}number${sc.min !== undefined && sc.max !== undefined ? ` from ${sc.min} to ${sc.max}` : sc.min !== undefined ? `, at least ${sc.min}` : sc.max !== undefined ? `, at most ${sc.max}` : ''}`;
        case 'bool': return 'true or false';
        case 'null': return 'null';
        case 'lit': return JSON.stringify(sc.v);
        case 'arr': return 'a list';
        case 'obj': return `an object {${Object.keys(sc.f).join(', ')}}`.slice(0, 80);
        case 'rec': return 'an object';
        case 'json': return 'plain JSON';
        case 'bytes': return 'an ArrayBuffer';
        case 'any': return sc.of.map(allowedWords).join(' or ').slice(0, 90);
    }
}

/** The value that was given, short, and never the content of a text field. */
export function givenWords(value: unknown, field: string): string {
    if (value === null || value === undefined) return String(value);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'string') {
        if (field === 'url' || field === 'link') return `an address starting "${/^[a-z0-9.+-]{0,30}:?/i.exec(value)?.[0] ?? ''}"`;
        return SAY_BACK.has(field) && value.length <= 40 ? JSON.stringify(value) : `text of ${value.length} characters`;
    }
    if (Array.isArray(value)) return `a list of ${value.length}`;
    const bytes = byteLength(value);
    if (bytes >= 0) return `${bytes} bytes`;
    return typeof value === 'object' ? (Object.getPrototypeOf(value) === Object.prototype ? 'an object' : `a ${value.constructor?.name ?? 'class instance'}`) : `a ${typeof value}`;
}

/** One sentence for one issue. `what` is the method or event. */
export function explainIssue(what: string, i: Issue): string {
    const path = i.path.replace(/^\$\.?/, '');
    const field = /[A-Za-z0-9_]+(?=(\[\d+\])*$)/.exec(path)?.[0] ?? '';
    const name = path ? `"${path.slice(0, 40)}"` : 'the parameters';
    const sc = i.schema;
    let say: string;
    if (i.rule === 'missing' && sc.t === 'obj') {
        const k = i.field!;
        say = `field "${path ? `${path}.` : ''}${k}" is missing. Add it: ${allowedWords(sc.f[k])}.`;
    } else if (i.rule === 'unknown' && sc.t === 'obj') {
        const known = Object.keys(sc.f);
        say = `unknown field "${i.field!.slice(0, 30)}"${path ? ` in "${path}"` : ''}. ${known.length ? `Remove it; fields: ${known.join(', ')}` : 'This takes no fields'}.`;
    } else if (i.rule === 'key') {
        say = `${name} has the key "${i.field!.slice(0, 30)}", which is not allowed. Keys must be ${sc.t === 'rec' && sc.keyRe ? patternWords(sc.keyRe) : 'plain'}.`;
    } else if (i.rule === 'size') {
        const got = byteLength(i.value) >= 0 ? byteLength(i.value) : jsonSize(i.value);
        const max = sc.t === 'bytes' ? sc.max : sc.t === 'json' ? sc.maxBytes : 0;
        say = `${name} is ${got} bytes, larger than the ${max} allowed. Send less, or in several pieces.`;
    } else if ((i.rule === 'max' || i.rule === 'min') && (sc.t === 'str' || sc.t === 'arr' || sc.t === 'rec')) {
        // Text that may hold server emojis counts what a person sees, unless even the raw text is too long.
        const seen = sc.t === 'str' && sc.shown !== undefined && typeof i.value === 'string' && i.value.length <= (sc.max ?? Infinity) ? plainEmojiText(i.value).length : undefined;
        const n = seen ?? (typeof i.value === 'string' || Array.isArray(i.value) ? i.value.length : Object.keys(i.value as object).length);
        const most = seen !== undefined && sc.t === 'str' ? sc.shown : sc.max;
        const unit = sc.t === 'str' ? 'characters' : 'entries';
        say = i.rule === 'max' ? `${name} has ${n} ${unit}; at most ${most}. Shorten it.` : `${name} has ${n} ${unit}; at least ${(sc as { min?: number }).min}.`;
    } else if (sc.t === 'json' && i.rule === 'type') {
        say = sc.sv && jsonSize(i.value) >= 0 ? `${name} must be an object with a whole number "sv" (1 or more), your own format version.` : `${name} must be plain JSON: no class instances, functions, NaN or nesting over 16.`;
    } else {
        say = `${name} must be ${allowedWords(sc)}; got ${givenWords(i.value, field)}.`;
    }
    return `${what}: ${say}`.slice(0, 200);
}

/** null when the parameters are fine. */
export function explainParams(method: string, p: unknown): Explained | null {
    if (!validateParams(method, p).length) return null;
    const issues = validateIssues(BRIDGE_METHODS[method].params, p === undefined ? {} : p);
    // Over a size limit is TOO_LARGE (contract §4.4, §6.5), not a malformed request.
    const size = issues.find((i) => i.rule === 'size');
    return { code: size ? 'MINIAPP_TOO_LARGE' : 'MINIAPP_BAD_REQUEST', message: explainIssue(method, size ?? issues[0]) };
}

/** The capability an event belongs to; undefined for events every app gets. */
export const eventCapability = (ev: string): Capability | undefined =>
    eventAllowed(ev, []) ? undefined : CAPABILITIES.find((c) => eventAllowed(ev, [c]));

/**
 * The sentence an app gets when the refusal comes from Cipherline's server (or the desktop's file transfer). The desktop and
 * the developer's stand-in both read them here, so an app that shows or matches one sees the same in the preview.
 */
export const ServerWords = {
    siteNotApproved: 'That is not one of this app\'s approved websites',
    ruleLimit: 'This app already has as many rules as it can',
    storageFull: 'This server is out of storage',
    snapshotNeeded: 'A snapshot is needed before more events',
    helperOffline: 'The helper is not connected right now.',
    transferFailed: 'this transfer cannot go on',
} as const;

export const BridgeWords = {
    ...EnvelopeWords,
    missingCapability: (m: string, cap: string) => `${m}: capability "${cap}" is not granted. Add it to "capabilities" in manifest.json; the server's admin approves it.`,
    unsupported: (m: string, cap?: string) => `${m} is not available: this Cipherline does not have ${cap ? `"${cap}"` : 'it'} here. Check ctx.features (client.has) before calling.`,
    switchedOff: (m: string) => `${m}: Cipherline has switched this off for now. client.has() is false while it is off; wait for "features.changed".`,
    notForYou: (m: string) => `${m}: not available to you in this app (a server admin can change that).`,
    needsClick: (m: string, windowMs: number) => `${m} needs a click: call it straight from a click or key press in your app (within ${Math.round(windowMs / 1000)} s).`,
    cardTooSoon: (m: string) => `${m}: one card per ${MiniappLimits.CARD_MIN_INTERVAL_MS / 1000} seconds. Wait before posting the next.`,
    tooManyRequests: () => `too many requests: at most ${MiniappLimits.BRIDGE_REQUESTS_PER_SECOND} a second. Wait a moment, and do not call in a tight loop.`,
    resultTooLarge: (m: string) => `${m}: the reply is too large to hand over. Ask for less at a time.`,
    badEvent: (ev: string, p: unknown) => explainIssue(`event "${ev}"`, validateIssues(BRIDGE_EVENTS[ev], p === undefined ? {} : p)[0]),
    eventNotDeclared: (ev: string) => `event "${ev}" is not sent to this app: its manifest lacks the capability "${eventCapability(ev) ?? '?'}".`,
    unknownEvent: (ev: string) => `there is no event "${ev.slice(0, 40)}". Events: ${Object.keys(BRIDGE_EVENTS).join(', ')}`,
};

