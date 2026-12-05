/**
 * Signing a server rule set with this device's identity key (moderation Phase 3b).
 *
 * The renderer builds the document and asks the engine for the exact bytes to sign (`signing_bytes`: the domain prefix
 * below + canonical JSON of the document without its signature). This is the ONLY thing the bridge will sign for it:
 *   - the bytes must start with the rule-set domain prefix, which no other protocol message in this app uses
 *     (device registration / approval / recovery messages are `cipherline-device-...:` text), so a compromised renderer
 *     cannot turn this channel into a signing oracle for those, and a rule-set signature cannot be replayed as one;
 *   - they must be valid UTF-8 JSON-ish text of bounded size (the document cap is 1 MiB).
 * Only the signature and the PUBLIC identity key leave the main process.
 */
export const RULESET_SIGN_PREFIX = 'cipherline.ruleset.sig.v1\0';
export const RULESET_SIGN_MAX_BYTES = 1024 * 1024 + 256;

export interface RuleSetSignerDeps {
    getIdentityPub: () => string | null;
    /** Ed25519 over the UTF-8 bytes of `message`, base64; null if the identity is not available. */
    signMessage: (message: string) => string | null;
}

export type RuleSetSignResult = { ok: true; identityPub: string; sig: string } | { ok: false; reason: 'bad_input' | 'no_identity' };

export function signRuleSetBytes(bytesB64: unknown, deps: RuleSetSignerDeps): RuleSetSignResult {
    if (typeof bytesB64 !== 'string' || bytesB64.length === 0 || bytesB64.length > Math.ceil(RULESET_SIGN_MAX_BYTES * 4 / 3) + 8) return { ok: false, reason: 'bad_input' };
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(bytesB64)) return { ok: false, reason: 'bad_input' };
    const bytes = Buffer.from(bytesB64, 'base64');
    if (bytes.length === 0 || bytes.length > RULESET_SIGN_MAX_BYTES) return { ok: false, reason: 'bad_input' };
    const text = bytes.toString('utf8');
    // Round-trip: refuse anything that is not exactly the UTF-8 encoding of a string (so signing the string signs these bytes).
    if (!Buffer.from(text, 'utf8').equals(bytes)) return { ok: false, reason: 'bad_input' };
    if (!text.startsWith(RULESET_SIGN_PREFIX)) return { ok: false, reason: 'bad_input' };
    const body = text.slice(RULESET_SIGN_PREFIX.length);
    if (!body.startsWith('{') || !body.endsWith('}')) return { ok: false, reason: 'bad_input' };
    const identityPub = deps.getIdentityPub();
    if (!identityPub) return { ok: false, reason: 'no_identity' };
    const sig = deps.signMessage(text);
    return sig ? { ok: true, identityPub, sig } : { ok: false, reason: 'no_identity' };
}
