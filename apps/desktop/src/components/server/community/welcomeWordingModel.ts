/**
 * The welcome message wording (docs/plans/moderation-suite.md 6.1): the words are written here, encrypted on this device (utils/serverTemplates.ts) and
 * the server keeps only the template id(s). Up to four wordings; a member sees one of them, the same one every time. Pure (no React, no I/O).
 */
import { DEFAULT_TEMPLATE_TEXT, TEMPLATE_MAX_CHARS, previewTemplate, templateProblem, type SaveTemplateResult } from '../../../utils/serverTemplates';

export const MAX_WORDINGS = 4;

/** `id` is the stored template id (null = new), `loaded` the decrypted text it had when the editor opened (null = could not be read). */
export interface WordingDraft { key: string; id: string | null; loaded: string | null; text: string }

export const wordingsFrom = (templateId: string | null, variantIds: readonly string[]): WordingDraft[] =>
    [...new Set([...(templateId ? [templateId] : []), ...variantIds])].slice(0, MAX_WORDINGS).map((id, i) => ({ key: `w${i}`, id, loaded: null, text: '' }));

export const withLoaded = (d: WordingDraft, loaded: string | null): WordingDraft => ({ ...d, loaded, text: loaded ?? d.text });
export const addWording = (ws: readonly WordingDraft[]): WordingDraft[] =>
    (ws.length >= MAX_WORDINGS ? [...ws] : [...ws, { key: `w${Date.now().toString(36)}${ws.length}`, id: null, loaded: null, text: '' }]);
export const removeWording = (ws: readonly WordingDraft[], key: string): WordingDraft[] => ws.filter(w => w.key !== key);
export const setWordingText = (ws: readonly WordingDraft[], key: string, text: string): WordingDraft[] => ws.map(w => (w.key === key ? { ...w, text } : w));

export const defaultWelcomeText = (): string => DEFAULT_TEMPLATE_TEXT.welcome;
/** The preview uses the real server name when given (sample names for the member and channel only). */
export const previewWording = (text: string, serverName?: string | null): string => previewTemplate(text || DEFAULT_TEMPLATE_TEXT.welcome, serverName);

/** A draft whose stored message could not be read and which the person has not touched keeps its id as it is. */
const untouchedUnreadable = (w: WordingDraft): boolean => w.id !== null && w.loaded === null && w.text === '';
const changed = (w: WordingDraft): boolean => w.id === null || (w.loaded ?? '').trim() !== w.text.trim();

export function wordingProblems(ws: readonly WordingDraft[]): string[] {
    const out: string[] = [];
    ws.forEach((w, i) => {
        if (untouchedUnreadable(w) || !w.text.trim()) return;
        const p = templateProblem(w.text);
        if (p) out.push(ws.length > 1 ? `Wording ${i + 1}: ${p}` : p);
    });
    return out;
}

export type PersistResult = { ok: true; template_id: string | null; variant_template_ids: string[] } | { ok: false; message: string };

/**
 * Save what changed (one new immutable template per changed wording), keep the ids of what did not, and answer the ids for the welcome setting. Blank
 * wordings are dropped; all blank means no template (members then see the plain default). Stops at the first failure and saves NOTHING to the setting.
 */
export async function persistWordings(ws: readonly WordingDraft[], save: (text: string) => Promise<SaveTemplateResult>): Promise<PersistResult> {
    const ids: string[] = [];
    for (const w of ws) {
        if (untouchedUnreadable(w)) { ids.push(w.id as string); continue; }
        if (!w.text.trim()) continue;
        if (!changed(w) && w.id) { ids.push(w.id); continue; }
        const r = await save(w.text.trim());
        if (!r.ok) return { ok: false, message: r.message };
        ids.push(r.id);
    }
    const unique = [...new Set(ids)];
    return { ok: true, template_id: unique[0] ?? null, variant_template_ids: unique.slice(1) };
}

export const WORDING_LIMIT = TEMPLATE_MAX_CHARS;

/** True when saving would change anything: a new or edited wording, a typed-over unreadable one, or a stored one removed. */
export function wordingsDirty(ws: readonly WordingDraft[], storedCount: number): boolean {
    const kept = ws.filter(w => w.id !== null).length;
    if (kept !== storedCount) return true;
    return ws.some(w => (w.id === null ? !!w.text.trim() : w.loaded === null ? w.text !== '' : w.loaded.trim() !== w.text.trim()));
}
