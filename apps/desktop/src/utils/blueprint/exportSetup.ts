/**
 * Export setup / Import setup (docs/plans/mcp-and-templates.md 4.8). The export is the SERVER half (GET servers/:sid/blueprint, described form) made portable
 * (no ids), plus the device-run rules this device can read: their definitions, and only DECLARATIONS of their lists. A blueprint never carries members,
 * messages, keys, invites, bans, logs, secrets, icons or any word list's contents: the dialog lists what is never included. The import side reads a file
 * with the same strict validator the API runs again.
 */
import {
    BLUEPRINT_FEATURES_DESKTOP, appChannelRefs, isUuid, withoutAppChannels, mapRefFields, migrateBlueprint, requiredFeatures, toPortable, validateBlueprint,
    type BlueprintCapabilities, type BlueprintIssue, type BlueprintV1, type RuleListBp,
} from '@cipherline/shared';
import * as i18n from '../../i18n';

const MAX_FILE_BYTES = 1_100_000;

export interface DeviceRules { rules: Array<Record<string, unknown>>; lists: Array<{ id: string; name?: string; kind: string; source: string }> }

export const NEVER_INCLUDED = [
    i18n.msg('Members and their roles'), i18n.msg('Messages, pins and files'), i18n.msg('Encryption keys'), i18n.msg('Invite links'), i18n.msg('Bans, warnings and cases'), i18n.msg('The audit log'),
    i18n.msg('Icons, banners and emoji pictures'), i18n.msg('Word lists (only their names)'), i18n.msg('Anything secret'),
];

export function exportFilename(title: string): string {
    const base = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'server';
    return `${base}.cipherline-server.json`;
}

/** The portable document for `described` (the API export), with this device's rules folded in. Anything pointing at a deleted object is left out with a warning. */
export function buildExport(described: BlueprintV1, deviceRules: DeviceRules | null, appVersion: string, now: Date = new Date()): { doc: BlueprintV1; warnings: string[]; filename: string } {
    const idToRef = new Map<string, string>();
    for (const r of described.structure?.roles ?? []) if (r.id) idToRef.set(r.id.toLowerCase(), r.ref);
    for (const c of described.structure?.channels ?? []) if (c.id) idToRef.set(c.id.toLowerCase(), c.ref);
    const { doc: portable, warnings: w, appChannels } = toPortable(described);
    let doc = portable;
    const warnings = [...w];
    if (appChannels) warnings.push(appChannelsNote());

    if (deviceRules && deviceRules.rules.length) {
        const rules: Array<Record<string, unknown>> = [];
        for (const r of deviceRules.rules) {
            let dangling = false;
            const out = mapRefFields(r, (s) => { if (!isUuid(s)) return s; const ref = idToRef.get(s.toLowerCase()); if (!ref) dangling = true; return ref ?? s; });
            if (dangling) warnings.push(i18n.t('The filter “{string}” points at a channel or role that no longer exists, so it was left out.', { string: String(r.name ?? r.id) }));
            else rules.push(out);
        }
        const lists: RuleListBp[] = [];
        for (const l of deviceRules.lists) {
            const kind = (['keywords', 'domains', 'regex'].includes(l.kind) ? l.kind : 'keywords') as RuleListBp['kind'];
            if (l.id.startsWith('preset.')) lists.push({ id: l.id, ...(l.name ? { name: l.name.slice(0, 60) } : {}), kind, source: 'preset' });
            else if (l.source === 'client_part') lists.push({ id: l.id, ...(l.name ? { name: l.name.slice(0, 60) } : {}), kind, source: 'client_part' });
            else warnings.push(i18n.t('The word list “{count}” is stored inside the signed rules, so it was left out. Word lists are never exported.', { count: l.name ?? l.id }));
        }
        if (rules.length) doc.rules = { rules, lists };
    }
    // This device's filters may name an app channel.
    doc = withoutAppChannels(doc, appChannelRefs(described));
    doc.meta = { ...doc.meta, exported_from: { app_version: appVersion, at: now.toISOString() }, features: requiredFeatures(doc as never) };
    return { doc, warnings, filename: exportFilename(doc.meta.title) };
}

// ------------------------------------------------------------------ import

const appChannelsNote = () => i18n.t('Apps can’t be part of a setup file, so their channels were left out. Add the apps again after applying it.');

export type ParsedSetup = { ok: true; doc: BlueprintV1; notes: string[] } | { ok: false; problems: string[] };

const prettyPath = (p: string): string => {
    if (!p) return 'The file';
    return p
        .replace(/^structure\.roles\[(\d+)\]/, (_m, i) => `Role ${Number(i) + 1}`).replace(/^structure\.categories\[(\d+)\]/, (_m, i) => `Category ${Number(i) + 1}`)
        .replace(/^structure\.channels\[(\d+)\]/, (_m, i) => `Channel ${Number(i) + 1}`).replace(/^automations\[(\d+)\]/, (_m, i) => `Automation ${Number(i) + 1}`)
        .replace(/^role_menus\[(\d+)\]/, (_m, i) => `Role picker ${Number(i) + 1}`).replace(/^info_cards\[(\d+)\]/, (_m, i) => `Info card ${Number(i) + 1}`)
        .replace(/^safety\./, 'Protection: ').replace(/^welcome\./, 'Welcome: ').replace(/^meta\./, 'Details: ');
};
/** "Channel 3: Enter a name." The field is dropped: the message says what is wrong with it. */
export const friendlyIssue = (e: BlueprintIssue): string => `${prettyPath(e.path).replace(/^((?:Role|Category|Channel|Automation|Role picker|Info card) \d+)\..*$/, '$1')}: ${e.message}`;

export function parseSetupFile(text: string, caps: BlueprintCapabilities | null): ParsedSetup {
    if (text.length > MAX_FILE_BYTES) return { ok: false, problems: ['That file is too large to be a Cipherline setup.'] };
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { return { ok: false, problems: ['That isn’t a Cipherline setup file. It couldn’t be read as JSON.'] }; }
    const mig = migrateBlueprint(raw);
    if (!mig.ok) return { ok: false, problems: [mig.message] };
    const live = caps ? caps.live.filter((t) => (BLUEPRINT_FEATURES_DESKTOP as readonly string[]).includes(t)) : [];
    // Files saved before app channels were left out still list them.
    const apps = appChannelRefs(mig.doc).length > 0;
    const doc = withoutAppChannels(mig.doc, appChannelRefs(mig.doc));
    const v = validateBlueprint(doc, { where: 'client', liveFeatures: live });
    if (!v.ok) {
        const lines = v.errors.map(friendlyIssue);
        return { ok: false, problems: lines.length > 8 ? [...lines.slice(0, 8), `…and ${lines.length - 8} more problems.`] : lines };
    }
    return { ok: true, doc: doc as unknown as BlueprintV1, notes: apps ? [appChannelsNote()] : [] };
}
