// The starter templates (plan 5.2: the ten, plus the two community templates added 2026-11-28) as data. Each is a `cipherline.blueprint/v1` document owned by this repo (`templates/*.json`); built-in templates need
// NO API (server-lean: the client owns the gallery). Gallery order, copy and the "is it live here?" rule live here so desktop and phones agree.

import type { BlueprintV1 } from './types';
import { requiredFeatures, missingFeatures } from './capabilities';
import { TEMPLATE_DATA } from './templates/data';
import { PROGRAM_EXTENSIONS } from '../programFiles';

export interface TemplateEntry {
    id: string;
    version: string;
    title: string;
    tagline: string;
    description: string;
    blueprint: BlueprintV1;
}

/** Gallery order: the most common first. The two community templates sit right after Friends hangout: the three need no job runner, so where it is off
 *  they are what the gallery shows, in this order (lightest protection first). */
export const TEMPLATE_ORDER = ['gaming', 'friends', 'community', 'private-community', 'study', 'creator', 'open-source', 'business', 'esports', 'book-club', 'support', 'family'] as const;

export const TEMPLATES: readonly TemplateEntry[] = TEMPLATE_ORDER.map((id) => {
    // "Block risky files" blocks the one list of program files; the template files leave it empty.
    const bp = JSON.parse(JSON.stringify(TEMPLATE_DATA[id]), (_key, v) => (v?.id === 'preset.risky_files' && v.params
        ? { ...v, params: { ...v.params, deny_ext: [...PROGRAM_EXTENSIONS] } } : v)) as BlueprintV1;
    return { id, version: bp.meta.template?.version ?? '1.0.0', title: bp.meta.title, tagline: bp.server?.description ?? '', description: bp.meta.description ?? '', blueprint: bp };
});

export const templateById = (id: string): TemplateEntry | undefined => TEMPLATES.find((t) => t.id === id);

/** The tags a template needs, and which of them this app / API cannot do yet. A template with any missing tag is HIDDEN from the gallery (decision 10). */
export function templateAvailability(t: TemplateEntry, live: readonly string[]): { available: boolean; missing: string[] } {
    const missing = missingFeatures(requiredFeatures(t.blueprint as unknown as { meta?: { features?: unknown } }), live);
    return { available: missing.length === 0, missing };
}

/** The templates to SHOW: those every feature of which is live on this app AND this API. */
export const visibleTemplates = (live: readonly string[]): TemplateEntry[] => TEMPLATES.filter((t) => templateAvailability(t, live).available);
