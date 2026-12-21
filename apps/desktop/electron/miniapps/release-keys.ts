/**
 * Public half of the Cipherline apps release key (Ed25519, raw 32 bytes, base64).
 * An array so the key can rotate: a release verifies if ANY entry matches.
 *
 * EMPTY until owner decision D3 is made and the key exists: with no key, no release
 * verifies and no app runs (fails closed). Dev builds only may add one test key through
 * MINIAPPS_DEV_PUBKEY (never read from the environment in a packaged build).
 */
// STAGING TEST key (2026-12-13, owner decision D3 still open for the real key). Its private half lives only on the dev box
// (~/.cipherline-keys), never in the repo. Replace or add the real key before apps go to anyone but testers.
export const MINIAPPS_RELEASE_PUBKEYS: readonly string[] = ['p77s/RoWaG3HotocN+9fI7dLAqrW8KIxMB1Wsmig/qg='];

export function releasePubkeys(isPackaged: boolean, env: NodeJS.ProcessEnv = process.env): string[] {
    const keys = [...MINIAPPS_RELEASE_PUBKEYS];
    if (!isPackaged && env.MINIAPPS_DEV_PUBKEY) keys.push(env.MINIAPPS_DEV_PUBKEY);
    return keys;
}

/**
 * Public half of the offline ROOT key (Ed25519, raw 32 bytes, base64); array so it can rotate. Set on 2026-12-13 after the owner's key ceremony
 * (scripts/apps-keys/ceremony.mjs). While empty, only the legacy keys above verify. After the ceremony: paste the root here AND in
 * desktop-host/src/miniapps/release.rs (`release_roots_match_electron` fails if they differ), then empty MINIAPPS_RELEASE_PUBKEYS.
 */
export const MINIAPPS_ROOT_PUBKEYS: readonly string[] = ['s264qS+rE0pkrbaeS7+4v/ugjCeDm4mpE7cRFxgsqqM='];
