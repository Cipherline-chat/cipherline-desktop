/**
 * Words for the Discord import's "issues found" state (owner 2026-11-22): the report's file summary.
 * The title-bar pill's words are components/server/discordImport/importPillModel.ts. Pure, unit-tested.
 */
import type { FileSkipCode } from './history/runner';
import { t } from '../../i18n';

const FILE_REASON_WORDS: Record<FileSkipCode, string> = {
    get too_large() { return t('too large to copy'); }, get expired() { return t('gone from Discord'); }, get download_failed() { return t('download failed'); }, get unsupported() { return t('address not supported'); },
    get refused() { return t('upload refused'); }, get upload_failed() { return t('upload failed'); }, get other() { return t('other problems'); },
};

/** "12 files couldn’t be copied (8 too large to copy, 4 download failed)". */
export function filesSkippedSummary(skips: Array<{ code?: FileSkipCode }>): string {
    const by = new Map<FileSkipCode, number>();
    for (const f of skips) by.set(f.code ?? 'other', (by.get(f.code ?? 'other') ?? 0) + 1);
    const parts = [...by].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${n.toLocaleString()} ${FILE_REASON_WORDS[c]}`);
    return t('{count2, plural, one {{count} file couldn’t be copied ({parts})} other {{count} files couldn’t be copied ({parts})}}', { count: skips.length.toLocaleString(), parts: parts.join(', '), count2: skips.length });
}
