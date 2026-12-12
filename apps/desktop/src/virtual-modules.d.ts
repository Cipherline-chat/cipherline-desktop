/**
 * Build-time virtual modules. Ambient on purpose (no top-level import/export):
 * a declaration inside a module file would be an augmentation, not a new module.
 */

/** The release notes parsed from CHANGELOG.md at build time (vite-plugin-whats-new.ts). */
declare module 'virtual:whats-new' {
    const data: import('./utils/changelogParse').WhatsNewData;
    export default data;
}

// vite-plugin-rnnoise-worklet.ts: URL of the in-worklet RNNoise processor built as its own file; null in dev and tests.
declare module 'virtual:rnnoise-inline-worklet-url' {
    const url: string | null;
    export default url;
}
