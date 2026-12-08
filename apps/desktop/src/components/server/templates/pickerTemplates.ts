import { visibleTemplates, type TemplateEntry } from '@cipherline/shared';

/**
 * The templates the pickers OFFER (Create a Server, and Server Settings > Apply a template), in this order. Owner 2026-12-05: "too many templates".
 *
 * This is a picker choice only. All twelve built-in templates stay in @cipherline/shared (TEMPLATES / templateById): the assistant can still build from
 * any of them, and a server made from a template that is no longer offered here is a normal server (a template is copied in once at creation; nothing
 * links back to it). The three that need no job runner (Friends hangout and the two community templates) are always in the list, so where the runner
 * is off the picker still has the same three, and the count stays even (2-column grid, no orphan card) with or without the runner.
 *
 * Cut from the pickers: Creator community and Open source project (Large public community covers them), Esports team (Gaming community covers it),
 * Book club (Friends hangout plus one channel), Support community and Family (Private community: approval-only), Study group (Small business or team
 * has the same sections + approved roster shape).
 */
export const PICKER_TEMPLATE_IDS = ['friends', 'gaming', 'community', 'private-community', 'business'] as const;

/** The templates to show in a picker: on the short list, and every feature live here (the hide-don't-grey rule). */
export function pickerTemplates(live: readonly string[]): TemplateEntry[] {
    const shown = visibleTemplates(live);
    return PICKER_TEMPLATE_IDS.map((id) => shown.find((t) => t.id === id)).filter((t): t is TemplateEntry => !!t);
}
