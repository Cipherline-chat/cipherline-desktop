/**
 * Test identity passes, signed by the preview and the stand-in host so that an app and its own server can run together
 * on one computer. The key pair is public knowledge on purpose: it proves nothing. Its issuer and key id are its own,
 * and Cipherline's public keys never hold it, so a server refuses such a pass unless its developer switches test passes
 * on by name (`testPasses: true` in the bot SDK's checker).
 */
export const TEST_PASS_ISSUER = 'https://test-passes.cipherline.invalid';
export const TEST_PASS_KID = 'cipherline-preview-test';
export const TEST_PASS_JWK = {
    kty: 'OKP', crv: 'Ed25519',
    x: 'Nk1Zsd4z-5MSr14QB5cGpMPjXGdaLAk3NATziWap4ts',
    d: 'C_5U6raS5MDgartzpk0iK7-cUBvBzxi4ZbfGBD47qbw',
} as const;
