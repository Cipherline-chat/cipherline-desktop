/**
 * Bot platform T8: the model behind a bot's form (components/apps/AppModal.tsx). Pure, unit-tested. Text inputs (bare
 * in an action row, or in a Label) and, since contract 9.5.d, select menus in a Label (string, user, role,
 * mentionable, channel). Anything else makes the whole form unshowable.
 */
import { Bots } from '@cipherline/shared';
import { t } from '../../i18n';
import { parseSelectComponent, type RenderSelect } from './appMessageModel';
import type { PickerDirectory } from './pickerDirectory';
import { buildResolved, mergeResolved, type Resolved } from './selectModel';

export interface ModalField { customId: string; label: string; description: string | null; paragraph: boolean; min: number; max: number; required: boolean; value: string; placeholder: string | null }
/** A select menu in the form (always inside a Label). */
export interface ModalSelectField { customId: string; label: string; description: string | null; required: boolean; select: RenderSelect }
export interface ParsedModal {
    customId: string;
    title: string;
    /** Text inputs. */
    fields: ModalField[];
    /** Select menus (contract 9.5.d). */
    selects: ModalSelectField[];
    /** Every field in the bot's order. */
    order: { kind: 'text' | 'select'; customId: string }[];
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const s = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length ? v.slice(0, max) : null);
const n = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isInteger(v) ? Math.min(hi, Math.max(lo, v)) : d);

function parseInput(c: Record<string, unknown>, label: string | null, description: string | null): ModalField | null {
    if (c.type !== Bots.ComponentType.TextInput) return null;
    const customId = s(c.custom_id, 100);
    const lab = label ?? s(c.label, 45);
    if (!customId || !lab) return null;
    const max = n(c.max_length, 1, 4000, 4000);
    return {
        customId, label: lab, description, paragraph: c.style === 2,
        min: n(c.min_length, 0, max, 0), max, required: c.required !== false,
        value: s(c.value, max) ?? '', placeholder: s(c.placeholder, 100),
    };
}

const SELECT_IN_FORM = new Set([3, 5, 6, 7, 8]);

/** The bot's modal JSON → fields, or null when any part of it cannot be shown. */
export function parseModal(raw: unknown): ParsedModal | null {
    const r = rec(raw);
    const data = rec(r?.data) ?? r;
    const customId = s(data?.custom_id, 100);
    const title = s(data?.title, 45);
    const comps = Array.isArray(data?.components) ? data!.components : null;
    if (!customId || !title || !comps || comps.length < 1 || comps.length > 5) return null;
    const fields: ModalField[] = [];
    const selects: ModalSelectField[] = [];
    const order: ParsedModal['order'] = [];
    const taken = (id: string) => order.some((o) => o.customId === id);
    for (const c of comps) {
        const cr = rec(c);
        if (!cr) return null;
        if (cr.type === Bots.ComponentType.TextDisplay) continue;
        const inner = cr.type === Bots.ComponentType.Label ? rec(cr.component) : null;
        if (inner && SELECT_IN_FORM.has(inner.type as number)) {
            // ── Select menus in forms (contract 9.5.d) ──
            const sel = parseSelectComponent(inner);
            const label = s(cr.label, 45);
            if (!sel || !label || taken(sel.customId)) return null;
            const required = inner.required !== false;
            selects.push({ customId: sel.customId, label, description: s(cr.description, 100), required, select: required ? sel : { ...sel, min: 0 } });
            order.push({ kind: 'select', customId: sel.customId });
            continue;
        }
        let f: ModalField | null = null;
        if (cr.type === Bots.ComponentType.ActionRow && Array.isArray(cr.components) && cr.components.length === 1) f = parseInput(rec(cr.components[0]) ?? {}, null, null);
        else if (inner) f = parseInput(inner, s(cr.label, 45), s(cr.description, 100));
        if (!f || taken(f.customId)) return null;
        fields.push(f);
        order.push({ kind: 'text', customId: f.customId });
    }
    return order.length ? { customId, title, fields, selects, order } : null;
}

/**
 * Discord's ModalSubmit data. Text inputs as action rows (as before); select menus as Labels with their `values`, and
 * one `resolved` object for every user / role / mentionable / channel pick, built from what the member's app shows.
 */
export function modalSubmitData(m: ParsedModal, values: Record<string, string>, picks: Record<string, string[]> = {}, dir: PickerDirectory | null = null): Record<string, unknown> {
    const resolvedParts: Resolved[] = [];
    const components = m.order.map((o) => {
        if (o.kind === 'text') return { type: Bots.ComponentType.ActionRow, components: [{ type: Bots.ComponentType.TextInput, custom_id: o.customId, value: values[o.customId] ?? '' }] };
        const f = m.selects.find((x) => x.customId === o.customId)!;
        const v = picks[o.customId] ?? [];
        if (f.select.selectType !== 3) resolvedParts.push(buildResolved(f.select.selectType, v, dir));
        return { type: Bots.ComponentType.Label, component: { type: f.select.selectType, custom_id: o.customId, values: v } };
    });
    const out: Record<string, unknown> = { custom_id: m.customId, components };
    const resolved = mergeResolved(resolvedParts);
    if (Object.keys(resolved).length) out.resolved = resolved;
    return out;
}

export function fieldError(f: ModalField, v: string): string | null {
    if (!v.trim()) return f.required ? t('This is required.') : null;
    if (v.length < f.min) return t('Needs at least {n} characters.', { n: f.min });
    if (v.length > f.max) return t('Keep it to {n} characters.', { n: f.max });
    return null;
}

/** A select menu in a form: required, and the bot's min / max. */
export function selectFieldError(f: ModalSelectField, picks: readonly string[]): string | null {
    if (!picks.length) return f.required ? t('Choose at least one.') : null;
    if (picks.length < f.select.min) return t('Choose at least {n}.', { n: f.select.min });
    if (picks.length > f.select.max) return t('Choose at most {n}.', { n: f.select.max });
    return null;
}
