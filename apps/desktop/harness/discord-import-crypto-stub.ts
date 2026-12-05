/* eslint-disable -- visual harness, not shipped. The main-process snapshot code runs in the page here; it only needs createHash('sha256'). */
import { sha256 } from '@noble/hashes/sha2.js';
export function createHash(_alg: string) {
    let data = new Uint8Array(0);
    return {
        update(s: string) { data = new TextEncoder().encode(s); return this; },
        digest(_enc: string) { return Array.from(sha256(data)).map(b => b.toString(16).padStart(2, '0')).join(''); },
    };
}
export default { createHash };
