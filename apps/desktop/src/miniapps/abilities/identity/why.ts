/**
 * Why this member gets no identity pass from an app (§35), for Cipherline's OWN screens only. The app is told nothing
 * more than before (`identity.token` is just not there), so it cannot learn a member's age. UX only: the server decides.
 */
import { Miniapps } from '@cipherline/shared';

export type IdentityState =
    | 'ok'
    /** Off by Cipherline's switch, or the server has no signing key: nothing the member or an admin can do. */
    | 'switched_off'
    /** The server's admin did not give this app the right. */
    | 'not_granted'
    /** None of the app's websites are approved in this server. */
    | 'no_site'
    | 'age_unknown'
    | 'age_minor'
    /** The member gave their age after the app was read: read it again. */
    | 'stale';

export interface IdentityMe {
    capabilities: readonly string[];
    abilities_off?: readonly string[];
    abilities_blocked?: readonly string[];
    abilities_unconfigured?: readonly string[];
    trust?: { tier: string; viewer_adult?: boolean; approved_domains: readonly string[] } | null;
}
export interface IdentityManifest { kind: string; capabilities: readonly string[]; domains?: readonly string[] }

export type MemberAge = 'adult' | 'minor' | 'unknown';

/** null: this app never asks for a pass. */
export function identityBlock(me: IdentityMe, manifest: IdentityManifest, age: MemberAge | undefined): IdentityState | null {
    if (manifest.kind !== 'connected' || !manifest.capabilities.includes('identity')) return null;
    // A server that says nothing about abilities has none of them.
    if (!me.abilities_off || me.abilities_off.includes('identity') || me.abilities_unconfigured?.includes('identity')) return 'switched_off';
    if (!me.capabilities.includes('identity')) return 'not_granted';
    if (me.abilities_blocked?.includes('identity')) {
        // Blocked for an adult, or in a reviewed app, is not about age: the server cannot make passes.
        if (me.trust?.tier !== 'unreviewed' || me.trust.viewer_adult === true) return 'switched_off';
        if (age === 'minor') return 'age_minor';
        return age === 'adult' ? 'stale' : 'age_unknown';
    }
    if (me.trust?.tier === 'unreviewed' && me.trust.approved_domains.length === 0) return 'no_site';
    return 'ok';
}

/** A website a test pass can be made for: the app's own, and approved in this server. */
export function identityTestHost(me: IdentityMe, manifest: IdentityManifest): string | null {
    const approved = me.trust?.approved_domains;
    for (const d of manifest.domains ?? []) {
        const host = d.startsWith('*.') ? `www.${d.slice(2)}` : d;
        if (!approved || approved.some((a) => Miniapps.appDomainMatches(host, a))) return host;
    }
    return null;
}
