// Reference implementation of contract §7.3 / §3 / §11.6 on node:crypto. NOT shipped: it generates and checks the
// golden vectors. Both desktop hosts must reproduce every value in crypto-v1.json byte for byte.
import {
    createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, hkdfSync, sign, verify,
} from 'node:crypto';

export const hex = (b) => Buffer.from(b).toString('hex');
export const unhex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
export const b64 = (b) => Buffer.from(b).toString('base64');
export const sha256 = (b) => createHash('sha256').update(b).digest();

export function canonicalJson(v) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
    switch (typeof v) {
        case 'string': case 'boolean': return JSON.stringify(v);
        case 'number':
            if (!Number.isFinite(v)) throw new Error('non-finite');
            return JSON.stringify(v);
        case 'object':
            return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
        default: throw new Error('unsupported');
    }
}
const enc = (s) => new TextEncoder().encode(s);

export function bundleHash(files) {
    const lines = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((f) => `${f.path} ${f.sha256}`);
    return hex(sha256(enc(lines.join('\n'))));
}

export function deriveKapp(channelKey, channelId, installId) {
    return new Uint8Array(hkdfSync('sha256', channelKey, enc(channelId), enc(`cipherline/miniapp/v1|${installId}`), 32));
}

export function buildAad(c) {
    return enc(canonicalJson({
        d: 'miniapp-event/v1', c: c.channel_id, e: c.epoch, i: c.install_id, s: c.session_id,
        k: c.kind, u: c.author_user_id, dv: c.author_device_id, x: c.client_event_id,
    }));
}

export function gcmSeal(key, nonce, plaintext, aad) {
    const c = createCipheriv('aes-256-gcm', key, nonce);
    c.setAAD(aad);
    const ct = Buffer.concat([c.update(plaintext), c.final()]);
    return new Uint8Array(Buffer.concat([ct, c.getAuthTag()]));
}
export function gcmOpen(key, nonce, ctAndTag, aad) {
    try {
        const d = createDecipheriv('aes-256-gcm', key, nonce);
        d.setAAD(aad);
        d.setAuthTag(Buffer.from(ctAndTag.slice(ctAndTag.length - 16)));
        return new Uint8Array(Buffer.concat([d.update(ctAndTag.slice(0, ctAndTag.length - 16)), d.final()]));
    } catch { return null; }
}

const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
export function edKeypair(seed) {
    const priv = createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed)]), format: 'der', type: 'pkcs8' });
    const pub = createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
    return { priv, pub: new Uint8Array(pub) };
}
export const edSign = (priv, msg) => new Uint8Array(sign(null, msg, priv));
export function edVerify(pub, msg, sig) {
    try {
        const k = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pub)]), format: 'der', type: 'spki' });
        return verify(null, msg, k, sig);
    } catch { return false; }
}

export function signingDigest(aad, nonce, ct) {
    return new Uint8Array(sha256(Buffer.concat([aad, nonce, ct])));
}

export function sealRecord({ channelKey, ctx, type, body, h, nonce, devicePriv }) {
    const kapp = deriveKapp(channelKey, ctx.channel_id, ctx.install_id);
    const aad = buildAad(ctx);
    const plaintext = enc(canonicalJson(h ? { type, body, h } : { type, body }));
    const ct = gcmSeal(kapp, nonce, plaintext, aad);
    const digest = signingDigest(aad, nonce, ct);
    const sig = edSign(devicePriv, digest);
    return { kapp, aad, plaintext, ct, digest, sig };
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
export function base32Lower(bytes) {
    let bits = 0, acc = 0, out = '';
    for (const b of bytes) {
        acc = (acc << 8) | b; bits += 8;
        while (bits >= 5) { out += B32[(acc >>> (bits - 5)) & 31]; bits -= 5; }
        acc &= (1 << bits) - 1;
    }
    if (bits > 0) out += B32[(acc << (5 - bits)) & 31];
    return out;
}
export function appUserId(secret, appId, serverId, userId) {
    const mac = createHmac('sha256', secret).update(Buffer.concat([enc(appId), Buffer.from([0]), enc(serverId), Buffer.from([0]), enc(userId)])).digest();
    return base32Lower(mac).slice(0, 26);
}
