/**
 * The translation layer's public surface: `import { t } from '<rel>/i18n'`.
 * Kept free of storage / catalog imports (see core.ts) — the website build
 * pulls this in through the shared `cl/` primitives.
 */
export { t, tx, tDynamic, msg, useLocale, getLocale, intlLocale, PSEUDO_LOCALE } from './core';
export type { TValues, TxValues, TagFn } from './core';
