/**
 * Detail-panel logic (SPEC 4.5): the before/after table, which entries can be safely undone (and by whom),
 * and the linked case / report numbers. Pure and unit-tested; nothing here touches the network.
 */
import { Permissions, hasPermission } from '@cipherline/shared';
import { humanizeAction, safetyKnobLabel } from '../auditLog';
import type { AuditRow } from './auditModel';
import { t } from '../../../i18n';

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

// ── What changed ─────────────────────────────────────────────────────────────

export interface DiffRow { label: string; before: string; after: string }

export function formatDiffValue(v: unknown): string {
    if (v === null || v === undefined || v === '') return t('None');
    if (typeof v === 'boolean') return v ? t('On') : t('Off');
    if (typeof v === 'number') return String(v);
    if (typeof v === 'string') return v.length > 80 ? `${v.slice(0, 79)}…` : v;
    if (Array.isArray(v)) return v.length ? v.map(formatDiffValue).join(', ') : t('None');
    return t('Changed');
}

const labelOf = (key: string): string => {
    if (key.includes('.')) return safetyKnobLabel(key);
    const plain = key.replace(/_/g, ' ');
    return plain.charAt(0).toUpperCase() + plain.slice(1);
};

/** Setting / Before / After rows for any entry that records a change. Capped; empty when it records none. */
export function diffRows(e: AuditRow): DiffRow[] {
    const d = obj(e.data_jsonb);
    const rows: DiffRow[] = [];
    const before = obj(d.before);
    const after = obj(d.after);
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    for (const k of keys) {
        if (JSON.stringify(before[k] ?? null) === JSON.stringify(after[k] ?? null)) continue;
        rows.push({ label: labelOf(k), before: formatDiffValue(before[k]), after: formatDiffValue(after[k]) });
    }
    const from = str(d.level_from), to = str(d.level_to);
    if (from && to && from !== to) rows.unshift({ label: t('Protection level'), before: humanizeAction(from), after: humanizeAction(to) });
    for (const k of strs(d.changed)) rows.push({ label: safetyKnobLabel(k), before: 'Earlier value', after: 'New value' });
    // Permission changes: role edits and channel overrides.
    const perms = obj(d.permissions);
    const added = strs(d.permissions_added).concat(strs(perms.added));
    const removed = strs(d.permissions_removed).concat(strs(perms.removed));
    if (added.length || removed.length) rows.push({ label: t('Permissions'), before: removed.length ? `Removed: ${removed.join(', ')}` : 'None', after: added.length ? `Added: ${added.join(', ')}` : 'None' });
    const bAllow = strs(d.before_allow_names), aAllow = strs(d.allow_names);
    if (aAllow.length || bAllow.length) rows.push({ label: t('Allowed'), before: formatDiffValue(bAllow), after: formatDiffValue(aAllow) });
    const bDeny = strs(d.before_deny_names), aDeny = strs(d.deny_names);
    if (aDeny.length || bDeny.length) rows.push({ label: t('Denied'), before: formatDiffValue(bDeny), after: formatDiffValue(aDeny) });
    return rows.slice(0, 40);
}

// ── Linked ───────────────────────────────────────────────────────────────────

export interface LinkedRef { kind: 'case' | 'report'; label: string; q: string; /** kind 'case': the case number, so the UI can open the case itself. */ n?: number }

/** Case and report numbers the entry mentions, as pivots ("everything about case #58"). */
export function linkedRefs(e: AuditRow): LinkedRef[] {
    const d = obj(e.data_jsonb);
    const out: LinkedRef[] = [];
    const c = typeof d.case_number === 'number' ? d.case_number : null;
    if (c !== null) out.push({ kind: 'case', label: t('Case #{c}', { c }), q: String(c), n: c });
    const r = str(d.report_id) ?? (typeof d.report_number === 'number' ? String(d.report_number) : null);
    if (r) out.push({ kind: 'report', label: t('Report {value}', { value: r.length > 12 ? r.slice(0, 8) : r }), q: r });
    return out;
}

// ── Undo ─────────────────────────────────────────────────────────────────────

export type UndoKind = 'unban' | 'untimeout' | 'restore_channel' | 'safety_level';
export interface UndoOffer {
    kind: UndoKind;
    /** The button: "Unban Sam". */
    label: string;
    /** The confirm button after the dialog explains it. */
    confirmLabel: string;
    userId?: string;
    channelId?: string;
    channelName?: string;
    level?: string;
}

const DAY = 86_400_000;
export const CHANNEL_RESTORE_DAYS = 7;

/**
 * Which entries can be safely undone by THIS viewer (SPEC 4.5). Undo is only ever offered for: unban (from a
 * ban or temp ban), end a timeout, restore a channel deleted in the last 7 days, and go back to the previous
 * protection level, and only when the viewer holds the permission for the inverse action. Never for a kick,
 * a purge, message deletes, a bulk ban as a whole or an ownership transfer. Undoing writes its own entry.
 */
export function undoOffer(e: AuditRow, perms: bigint, isOwner: boolean, now: Date = new Date()): UndoOffer | null {
    const can = (bit: bigint) => isOwner || hasPermission(perms, Permissions.ADMINISTRATOR) || hasPermission(perms, bit);
    const d = obj(e.data_jsonb);
    const target = e.target_username ?? 'them';
    switch (e.action) {
        case 'member.ban':
        case 'member.temp_ban':
            if (!e.target_user_id || d.bulk === true || !can(Permissions.BAN_MEMBERS)) return null;
            return { kind: 'unban', label: `Unban ${target}`, confirmLabel: `Unban ${target}`, userId: e.target_user_id };
        case 'member.mute': {
            const until = str(d.until);
            if (!e.target_user_id || !until || Date.parse(until) <= now.getTime() || !can(Permissions.MUTE_MEMBERS)) return null;
            return { kind: 'untimeout', label: 'Remove timeout', confirmLabel: `End ${target}'s timeout`, userId: e.target_user_id };
        }
        case 'channel.delete': {
            if (now.getTime() - new Date(e.created_at).getTime() > CHANNEL_RESTORE_DAYS * DAY || !can(Permissions.MANAGE_SERVER)) return null;
            const name = e.target_channel_name ?? str(d.name);
            if (!name) return null;
            return { kind: 'restore_channel', label: `Restore #${name}`, confirmLabel: `Restore #${name}`, channelId: e.target_channel_id ?? undefined, channelName: name };
        }
        case 'safety.update': {
            const from = str(d.level_from), to = str(d.level_to);
            if (!from || !to || from === to || !can(Permissions.MANAGE_SERVER)) return null;
            const word = humanizeAction(from);
            return { kind: 'safety_level', label: `Go back to ${word}`, confirmLabel: `Go back to ${word}`, level: from };
        }
        default: return null;
    }
}

/** What the undo dialog tells the person before they confirm. */
export function undoExplanation(o: UndoOffer): string {
    switch (o.kind) {
        case 'unban': return 'They can join again with an invite link. Undoing writes its own entry, so the history stays complete.';
        case 'untimeout': return 'They can talk again right away. Undoing writes its own entry, so the history stays complete.';
        case 'restore_channel': return 'The channel comes back with its permissions, and its messages if they were kept. Undoing writes its own entry.';
        case 'safety_level': return 'The protection level changes back. Any settings you changed by hand stay as they are. Undoing writes its own entry.';
    }
}
