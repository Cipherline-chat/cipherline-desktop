/**
 * Speak-only voice bots, renderer half (spec section 20, docs/plans/bot-voice-speak-only.md, task V3).
 *
 * A bot in a Calls-channel call speaks under its own LiveKit identity `<bot_user_id>~bot-voice` and holds ONE key:
 * its send key B, derived one-way from the room key G:
 *
 *   B = HKDF-SHA256(G, salt = empty, info = "cipherline/voice-bot-send/v1/ch:<channel>/<epoch>/<bot_user_id>")
 *
 * Every person computes B locally (no extra key message for people) and installs it under the bot's identity only;
 * G goes under every person's identity. Same normalisation rules as utils/voiceChannelKey.ts, byte-identical to
 * packages/bot-protocol (vectors/voice.json, checked in botVoiceKeys.test.ts).
 */

export const BOT_VOICE_SUFFIX = '~bot-voice';
/** LiveKit participant attribute: "I can hear voice bots" (the bot only lets these subscribe; old apps never get its track). */
export const BOT_VOICE_CAPABLE_ATTR = 'cl.bvk';
/** LiveKit participant attribute: "I may hand a bot its key" (USE_APPLICATIONS in this channel; the server re-checks). */
export const BOT_VOICE_HANDOFF_ATTR = 'cl.bvh';
/** Token attribute the API sets on a bot's connection: its application id. */
export const BOT_APP_ATTR = 'cl.app';

export const VOICE_BOT_SEND_INFO_PREFIX = 'cipherline/voice-bot-send/v1/';
export const VOICE_KEY_CHECK_LABEL = 'cipherline/voice-bot-send/v1/check';
/** The previous epoch's bot key stays installed this long (one more hop than a person's 30 s, spec 4.5 / V5). */
export const BOT_KEY_GRACE_MS = 60_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isBotVoiceIdentity(identity: string | null | undefined): boolean {
    return typeof identity === 'string' && identity.endsWith(BOT_VOICE_SUFFIX) && UUID_RE.test(identity.slice(0, -BOT_VOICE_SUFFIX.length));
}

/** The bot user id behind a voice identity (lowercase), or null for anything else. */
export function botUserIdOf(identity: string | null | undefined): string | null {
    return isBotVoiceIdentity(identity) ? (identity as string).slice(0, -BOT_VOICE_SUFFIX.length).toLowerCase() : null;
}

export function botVoiceIdentity(botUserId: string): string {
    return `${normId(botUserId, 'bot_user_id')}${BOT_VOICE_SUFFIX}`;
}

/**
 * A remote participant is a voice bot only when BOTH the identity has the bot form AND the API stamped `cl.app` on
 * its token. Anything else is treated as a person (gets the room key), which is the interoperable default.
 */
export function isVoiceBotParticipant(p: { identity: string; attributes?: Record<string, string> }): boolean {
    return isBotVoiceIdentity(p.identity) && typeof p.attributes?.[BOT_APP_ATTR] === 'string' && UUID_RE.test(p.attributes[BOT_APP_ATTR]);
}

function normId(id: string, what: string): string {
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new Error(`bot voice key: ${what} must be a canonical UUID`);
    return id.toLowerCase();
}

function normEpoch(epoch: number): number {
    if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1) throw new Error('bot voice key: epoch must be a positive integer');
    return epoch;
}

export function voiceBotSendInfo(channelId: string, epoch: number, botUserId: string): string {
    return `${VOICE_BOT_SEND_INFO_PREFIX}ch:${normId(channelId, 'channel_id')}/${normEpoch(epoch)}/${normId(botUserId, 'bot_user_id')}`;
}

/** B for (channel, epoch, bot) from the 32-byte room key G. Returns a fresh ArrayBuffer (fed to LiveKit's HKDF path). */
export async function deriveBotSendKey(roomKey: ArrayBuffer | Uint8Array, channelId: string, epoch: number, botUserId: string): Promise<ArrayBuffer> {
    const g = roomKey instanceof Uint8Array ? roomKey.slice() : new Uint8Array(roomKey.slice(0));
    if (g.byteLength !== 32) throw new Error('bot voice key: room key must be 32 bytes');
    const info = new TextEncoder().encode(voiceBotSendInfo(channelId, epoch, botUserId));
    const ikm = await crypto.subtle.importKey('raw', g, 'HKDF', false, ['deriveBits']);
    g.fill(0);
    return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info }, ikm, 256);
}

/** base64(SHA-256(label || B)): public; what the bot ACKs, compared against ours. */
export async function voiceKeyCheck(sendKey: ArrayBuffer): Promise<string> {
    const label = new TextEncoder().encode(VOICE_KEY_CHECK_LABEL);
    const buf = new Uint8Array(label.length + 32);
    buf.set(label, 0);
    buf.set(new Uint8Array(sendKey), label.length);
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    let bin = '';
    for (const b of h) bin += String.fromCharCode(b);
    return btoa(bin);
}

/**
 * Who hands a bot its key, in order: every person in the call who advertises `cl.bvh`, by user id. The first sends
 * at once, the next after one step if no ACK arrived, and so on (the `chooseRotator` pattern). -1 = not my turn ever.
 */
export function handoffRank(myUserId: string, handoffCapableUserIds: Iterable<string>): number {
    const me = myUserId.toLowerCase();
    const all = [...new Set([...handoffCapableUserIds].map((u) => u.toLowerCase()))].sort();
    return all.indexOf(me);
}

/** The LiveKit identity in a human token's `sub` claim (needed BEFORE connecting: per-person keys name it). */
export function identityFromToken(token: string): string | null {
    try {
        const part = token.split('.')[1];
        if (!part) return null;
        const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')));
        return typeof json?.sub === 'string' && json.sub ? json.sub : null;
    } catch {
        return null;
    }
}
