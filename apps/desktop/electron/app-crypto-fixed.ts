/**
 * Fixed randomness and clock for the bot-protocol golden vectors ONLY (the mirror of
 * `packages/bot-protocol/src/testing.ts`, review L8). Nothing outside the vector tests may import this:
 * reusing an ephemeral secret or a nonce under the same key breaks confidentiality. `app-crypto-ipc.ts`
 * never imports it, and `app-crypto.invariants.test.ts` fails the build if any non-test file other than
 * `app-crypto.ts` does.
 */
export interface TestOnlyFixed {
    ephemeralSecret?: Uint8Array;
    nonce?: Uint8Array;
    jti?: Uint8Array;
    iatMs?: number;
    kf?: Uint8Array;
}

let current: TestOnlyFixed | undefined;

export function withFixedRandomness<T>(fixed: TestOnlyFixed, fn: () => T): T {
    const prev = current;
    current = fixed;
    try {
        return fn();
    } finally {
        current = prev;
    }
}

/** @internal read by app-crypto.ts only. */
export function fixedRandomness(): TestOnlyFixed | undefined {
    return current;
}
