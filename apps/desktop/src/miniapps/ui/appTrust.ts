/** Who stands behind an app (apps-store plan §2.3). Install rows carry `trust.tier` (S5); catalog rows may carry
 *  `trust_tier` (S4). Anything unknown reads as Cipherline: a row without trust data comes from an API that can only
 *  install Cipherline's own apps. */
export type AppTrustTier = 'cipherline' | 'reviewed' | 'unreviewed';

export function trustTierOf(x: { trust_tier?: unknown; trust?: { tier?: unknown } | null }): AppTrustTier {
    const t = x.trust?.tier ?? x.trust_tier;
    return t === 'reviewed' || t === 'unreviewed' ? t : 'cipherline';
}
