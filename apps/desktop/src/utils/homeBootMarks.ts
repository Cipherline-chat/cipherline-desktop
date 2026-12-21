/**
 * User Timing marks for the signed-in boot (home-interactive, 2026-12-18): `home:dashboard-effects` (the Dashboard's
 * first effects ran, i.e. its first build is committed), `home:cache-settled` (last session's lists are in),
 * `home:ready` (the loading gate opened), `home:copy-released` (the painted Home copy is taken down; clicks reach the
 * live app from the next frame). Once each per window; visible in a DevTools / Performance trace and read by
 * harness/home-boot-bench.mjs. Nothing is stored or sent.
 */
const seen = new Set<string>();

export function markHomeBoot(what: 'dashboard-effects' | 'cache-settled' | 'ready' | 'copy-released' | `settled-${string}`): void {
    if (seen.has(what)) return;
    seen.add(what);
    try { performance.mark(`home:${what}`); } catch { /* no User Timing: nothing to mark */ }
}
