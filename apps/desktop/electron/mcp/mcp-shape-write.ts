/**
 * Shapers for the Phase 5c reads (templates, blueprint validation, the blueprint dry run). Same rule as mcp-shape.ts: every shaper PICKS named
 * fields from what the renderer returned (an allow-list), caps sizes, wraps anything derived from a server as `untrusted`, and passes `scrub()`.
 * Pure, no `electron` import.
 */
import { scrub, untrusted } from './mcp-redact';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 200): string | null => (typeof v === 'string' ? v.slice(0, max) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strs = (v: unknown, max = 40, each = 64): string[] => arr(v).filter((x): x is string => typeof x === 'string').slice(0, max).map((x) => x.slice(0, each));

/** `list_templates`: the shared registry joined with what this app AND this API can apply right now (the capabilities endpoint). Not static. */
export function shapeTemplates(raw: unknown): Rec {
    const o = isRec(raw) ? raw : {};
    const templates = arr(o.templates).flatMap((t): Rec[] => {
        if (!isRec(t)) return [];
        const id = str(t.id, 40);
        if (!id || !/^[a-z0-9-]+$/.test(id)) return [];
        const counts = isRec(t.counts) ? t.counts : {};
        return [{
            template_id: id, version: str(t.version, 16), name: str(t.title, 100), purpose: str(t.tagline, 200), description: str(t.description, 400),
            protection_level: str(t.level, 16), counts: { channels: num(counts.channels) ?? 0, roles: num(counts.roles) ?? 0, categories: num(counts.categories) ?? 0 },
            features: strs(t.features), available: t.available === true, ...(t.available === true ? {} : { missing_features: strs(t.missing) }),
        }];
    }).slice(0, 40);
    return scrub({
        static: false, source: 'capabilities', capabilities_available: o.capabilities_available === true,
        live_features: strs(o.live, 40), not_live: arr(o.not_live).flatMap((n) => (isRec(n) ? [{ tag: str(n.tag, 40), reason: str(n.reason, 32) }] : [])).slice(0, 40),
        templates,
        note: o.capabilities_available === true ? 'Only templates with available: true can be applied.' : 'Cipherline could not read what this server supports, so no template is offered as available.',
    }).value;
}

/** `get_template`: one of OUR shipped templates (public text we wrote, not server-derived). */
export function shapeTemplate(raw: unknown): Rec | null {
    const o = isRec(raw) ? raw : null;
    if (!o || !isRec(o.blueprint)) return null;
    return scrub({
        template: { template_id: str(o.id, 40), version: str(o.version, 16), name: str(o.title, 100), available: o.available === true, missing_features: strs(o.missing) },
        blueprint: o.blueprint,
    }).value;
}

/** `validate_blueprint`: local validation, every problem with its path. The messages are about the assistant's own document. */
export function shapeValidation(raw: unknown): Rec {
    const o = isRec(raw) ? raw : {};
    const issue = (x: unknown): Rec | null => (isRec(x) ? { path: str(x.path, 200), code: str(x.code, 64), message: str(x.message, 300) } : null);
    const errors = arr(o.errors).map(issue).filter((x): x is Rec => !!x).slice(0, 100);
    const warnings = arr(o.warnings).map((w) => (typeof w === 'string' ? { message: w.slice(0, 300) } : issue(w))).filter((x): x is Rec => !!x).slice(0, 50);
    return { ok: o.ok === true && errors.length === 0, errors, warnings };
}

/** `plan_blueprint`: the dry run in words. Lines name server objects, so they are wrapped as untrusted. */
export function shapePlan(raw: unknown): Rec {
    const o = isRec(raw) ? raw : {};
    const counts = isRec(o.counts) ? Object.fromEntries(Object.entries(o.counts).flatMap(([k, v]) => (/^[a-z_]{1,32}$/.test(k) && typeof v === 'number' && Number.isFinite(v) ? [[k, v]] : []))) : {};
    return scrub({
        target: o.new_server === true ? 'new_server' : 'existing_server',
        can_apply: o.can_apply === true,
        counts,
        lines: arr(o.lines).filter((l): l is string => typeof l === 'string').slice(0, 200).map((l) => untrusted(l, 240)),
        blocked: arr(o.blocked).filter((l): l is string => typeof l === 'string').slice(0, 50).map((l) => untrusted(l, 300)),
        warnings: arr(o.warnings).filter((l): l is string => typeof l === 'string').slice(0, 50).map((l) => untrusted(l, 300)),
        left_alone: num(o.left_alone) ?? 0,
        note: 'This is a dry run: nothing was changed. Nothing applies until the user approves a change set in Cipherline.',
    }).value;
}
