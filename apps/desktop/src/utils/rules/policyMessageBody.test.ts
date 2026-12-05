import { describe, expect, it } from 'vitest';
import { policyMessageBody } from './policyLists';

describe('policyMessageBody', () => {
    it('sends only the fields POST /channels/:id/messages accepts (the lists hash must not leak into the body)', () => {
        // encryptLists() returns the hash alongside the ciphertext; the API 400s on any extra property.
        const enc = { epoch: 3, nonce_b64: 'bm9uY2U=', ciphertext_b64: 'Y3Q=', signature_b64: 'c2ln', hash: 'f'.repeat(64) };
        const body = policyMessageBody('dev-1', enc);
        expect(Object.keys(body).sort()).toEqual(['ciphertext_b64', 'epoch', 'nonce_b64', 'sender_device_id', 'signature_b64']);
        expect(body).not.toHaveProperty('hash');
        expect(body).toMatchObject({ sender_device_id: 'dev-1', epoch: 3, ciphertext_b64: 'Y3Q=' });
    });
});
