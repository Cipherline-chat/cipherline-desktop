// Feature tags and the "is it live?" map (plan 4.6, decision 10): the gallery HIDES a template whose features are not live on this app AND this API,
// rather than greying it out or offering it with parts missing.

/** Every tag a reader of `cipherline.blueprint/v1` understands. An unknown tag is an error ("needs a newer Cipherline"), never dropped. */
export const BLUEPRINT_FEATURE_TAGS = [
    'structure@1', 'safety@1', 'mod@1', 'rules@1', 'role_menus@1', 'welcome@1', 'onboarding@1', 'automations@1', 'activity@1', 'sticky@1', 'logs@1', 'info_cards@1',
] as const;
export type BlueprintFeatureTag = (typeof BLUEPRINT_FEATURE_TAGS)[number];

/** Which top-level section needs which tag. A section with no entry here is free (`server`, `meta`). */
export const SECTION_FEATURE: Record<string, BlueprintFeatureTag> = {
    structure: 'structure@1', safety: 'safety@1', moderation: 'mod@1', rules: 'rules@1', automations: 'automations@1', role_menus: 'role_menus@1',
    welcome: 'welcome@1', logs: 'logs@1', info_cards: 'info_cards@1', sticky_roles: 'sticky@1', activity: 'activity@1',
};

/** What the DESKTOP build in this repo can apply (it signs and publishes rules, posts cards). Phones add theirs as they gain parity. */
export const BLUEPRINT_FEATURES_DESKTOP: readonly BlueprintFeatureTag[] = [...BLUEPRINT_FEATURE_TAGS];

/**
 * Tags that only WORK where the server's job runner executes (a role given on join, a welcome row after approval, an expiring role). Where the
 * runner is off these would apply cleanly and then silently do nothing, so the API reports them not live and the gallery hides those templates.
 */
export const RUNNER_BACKED_FEATURES: readonly BlueprintFeatureTag[] = ['automations@1', 'welcome@1', 'sticky@1', 'activity@1'];

/** The tags a document actually needs: the union of its declared `meta.features` and what its sections imply. */
export function requiredFeatures(doc: { meta?: { features?: unknown }; [k: string]: unknown }): string[] {
    const need = new Set<string>();
    const declared = doc.meta && Array.isArray(doc.meta.features) ? doc.meta.features : [];
    for (const t of declared) if (typeof t === 'string') need.add(t);
    for (const [section, tag] of Object.entries(SECTION_FEATURE)) {
        const v = doc[section];
        if (v === undefined || v === null) continue;
        if (Array.isArray(v) && v.length === 0) continue;
        need.add(tag);
    }
    const w = doc.welcome as { onboarding?: { enabled?: boolean } } | undefined;
    if (w?.onboarding?.enabled) need.add('onboarding@1');
    return [...need];
}

/** The tags in `needed` that are NOT in `live`. Empty = the document can be applied here. */
export const missingFeatures = (needed: readonly string[], live: readonly string[]): string[] => needed.filter((t) => !live.includes(t));

/** What the API reports on `GET v1/server-blueprints/capabilities`. */
export interface BlueprintCapabilities {
    schema: 'cipherline.blueprint/v1';
    /** Tags this API can apply right now (tables present, runner on for runner-backed tags). */
    live: string[];
    /** Tags the API understands but cannot apply yet, each with the plain reason. */
    not_live: Array<{ tag: string; reason: 'migration_pending' | 'runner_off' }>;
    limits: { max_new_channels: number; max_new_roles: number; max_bytes: number };
}
