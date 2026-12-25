/**
 * The shape every app ability has (contract §31). One file per ability beside this one; `index.ts` collects them.
 * These files may import `ids` and `schema` only (and types): `bridge`, `manifest`, `limits` and `errors` import them.
 */
import type { MethodSpec } from '../bridge';
import type { Schema } from '../schema';

/** One name per ability: the off switch, the desktop, SDK and API folders, and the words people read. */
export const ABILITY_NAMES = [
    'files', 'links', 'live', 'identity', 'account', 'helper', 'status', 'proximity', 'message', 'scoped', 'small',
] as const;
export type AbilityName = typeof ABILITY_NAMES[number];
export const isAbilityName = (v: unknown): v is AbilityName => typeof v === 'string' && (ABILITY_NAMES as readonly string[]).includes(v);

/** What a manifest may ask for. `live` and `small` ask for nothing: they are only announced. */
export const ABILITY_CAPABILITIES = [
    'files.pick', 'net.transfer', 'links', 'identity', 'account.link', 'helper', 'status', 'call.proximity', 'message.pick', 'access.scoped',
] as const;
export type AbilityCapability = typeof ABILITY_CAPABILITIES[number];

export interface AbilityManifestCtx {
    manifest: Record<string, unknown>;
    caps: readonly unknown[];
    actionIds: ReadonlySet<string>;
    errs: string[];
}

export interface AbilityContract {
    name: AbilityName;
    capabilities: readonly AbilityCapability[];
    methods: Record<string, MethodSpec>;
    events: Record<string, Schema>;
    /** Which capability an event needs; an event not named here goes to any app that holds one of the ability's capabilities. */
    eventNeeds?: Record<string, AbilityCapability>;
    /** Methods that must arrive within a press by the member. */
    press: readonly string[];
    /** Methods that may wait for a person in a window of Cipherline's: the SDK waits much longer for them. */
    person: readonly string[];
    /** Every word a host may put in `AppContext.features` for this ability. All of them disappear when it is switched off. */
    features: readonly string[];
    /** Manifest fields this ability adds, and their check. It runs for every manifest, so it also refuses a capability without its block. */
    manifestFields?: readonly string[];
    checkManifest?: (ctx: AbilityManifestCtx) => void;
}

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

export function refuseUnknownFields(o: Record<string, unknown>, allowed: readonly string[], where: string, errs: string[]): void {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) errs.push(`${where}: unknown field "${k}"`);
}
