/**
 * The pure model behind "Apply a template": which parts a setup has, how the API's plan reads in plain language (adds, changes, conflicts, red rows,
 * what this device will do afterwards, what is left as it is), and when the dialog asks you to TYPE to confirm (the moderation UX spec's rule for large
 * changes). No React, no network: the dialog is a layout over this.
 */
import type { BlueprintPart, BlueprintV1, FieldChange, Op, Plan, Resolution, SafetyChange } from '@cipherline/shared';
import { describeOp } from '@cipherline/shared';

export const PART_COPY: Record<BlueprintPart, { label: string; hint: string }> = {
    structure: { label: 'Channels and roles', hint: 'Adds channels, categories and roles. Nothing you have is deleted or renamed.' },
    safety: { label: 'Protection and server rules', hint: 'Keeps whichever protection is stronger, and fills in rules you don’t have yet.' },
    rules: { label: 'Message filters', hint: 'Turns on filters that every member’s app checks. This device signs them.' },
    moderation: { label: 'Moderation settings', hint: 'The warning ladder, protected roles and the moderator log.' },
    welcome: { label: 'Welcome and info cards', hint: 'A welcome, starting roles, join questions and pinned cards.' },
    automations: { label: 'Automations and role pickers', hint: 'Things that happen on their own, and menus where members pick roles.' },
};

/** The parts this document actually has something for (the checkboxes shown). */
export function availableParts(bp: BlueprintV1): BlueprintPart[] {
    const has: Record<BlueprintPart, boolean> = {
        structure: !!bp.structure && (bp.structure.roles.length + bp.structure.categories.length + bp.structure.channels.length > 0),
        safety: !!bp.safety,
        rules: !!bp.rules && (bp.rules.rules.length > 0 || bp.rules.lists.length > 0),
        moderation: !!bp.moderation || !!bp.logs,
        welcome: !!bp.welcome || (bp.info_cards ?? []).length > 0,
        automations: (bp.automations ?? []).length > 0 || (bp.role_menus ?? []).length > 0 || !!bp.sticky_roles || !!bp.activity,
    };
    return (Object.keys(has) as BlueprintPart[]).filter((p) => has[p]);
}

const KNOB_COPY: Record<string, string> = {
    'join.min_account_age_hours': 'Minimum account age to join', 'join.require_verified_email': 'Verified email to join', 'join.pow_difficulty': 'Join puzzle',
    'join.approval': 'Who needs approval to join', 'raid.mode': 'What happens in a raid', 'raid.joins_per_minute': 'Joins per minute that count as a raid', 'raid.lockdown_minutes': 'How long a raid lockdown lasts',
    'antinuke.mode': 'Protection against a rogue admin', invites: 'Who can invite', 'dm.friend_request_min_days': 'Days before members can send each other friend requests',
    'dm.pause_in_lockdown': 'Pause friend requests during a lockdown', 'lockdown.join_mode': 'New joins during a lockdown', 'lockdown.quarantine_recent': 'Make recent joiners read-only in a lockdown', 'lockdown.slowmode_seconds': 'Slow mode during a lockdown',
};
const VALUE_COPY: Record<string, string> = {
    off: 'off', lockdown_only: 'only during a lockdown', failing_gate: 'if they fail a check', always: 'everyone', alert: 'alert moderators', lockdown: 'lock the server', freeze: 'freeze the admin', strip: 'remove their powers',
    as_set: 'anyone with permission', mods_only: 'moderators only', paused: 'paused', queue: 'wait for approval', pause: 'paused',
};
const valueText = (v: unknown): string => (typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'string' ? (VALUE_COPY[v] ?? v) : String(v));

export const safetyChangeText = (c: SafetyChange): string => {
    const name = KNOB_COPY[c.knob] ?? (c.knob.startsWith('antinuke.budgets.') ? `Limit on ${c.knob.split('.').pop()!.replace(/_/g, ' ')}` : c.knob);
    return `${name}: ${valueText(c.from)} → ${valueText(c.to)}`;
};

const permText = (f: FieldChange): string => {
    const from = new Set(f.from as string[]), to = new Set(f.to as string[]);
    const added = [...to].filter((x) => !from.has(x)), removed = [...from].filter((x) => !to.has(x));
    const nice = (s: string) => s.toLowerCase().replace(/_/g, ' ');
    return [added.length ? `gains ${added.map(nice).join(', ')}` : '', removed.length ? `loses ${removed.map(nice).join(', ')}` : ''].filter(Boolean).join('; ');
};
export function fieldText(f: FieldChange): string {
    if (f.field === 'permissions') return `Permissions: ${permText(f)}`;
    const label: Record<string, string> = { color: 'Colour', hoisted: 'Shown separately', mentionable: 'Anyone can mention', icon_emoji: 'Emoji', topic: 'Topic', slowmode_seconds: 'Slow mode (seconds)', age_restricted: 'Age-restricted', member_limit: 'Member limit' };
    return `${label[f.field] ?? f.field}: ${f.from === null || f.from === '' ? 'none' : valueText(f.from)} → ${f.to === null || f.to === '' ? 'none' : valueText(f.to)}`;
}

export interface ReviewRow { key: string; text: string; detail?: string; red?: boolean }
export interface ConflictRow { ref: string; name: string; message: string; lines: string[]; resolution: Resolution; ambiguous: boolean }
export interface ReviewModel {
    adds: ReviewRow[]; changes: ReviewRow[]; red: ReviewRow[]; conflicts: ConflictRow[]; device: ReviewRow[]; blocked: ReviewRow[];
    left: Array<{ kind: string; name: string }>; nothingToDo: boolean;
}

export function reviewModel(plan: Plan, tplTitle: string): ReviewModel {
    const adds: ReviewRow[] = [], changes: ReviewRow[] = [], red: ReviewRow[] = [], device: ReviewRow[] = [], blocked: ReviewRow[] = [];
    const conflicts: ConflictRow[] = [];
    plan.ops.forEach((o: Op, i: number) => {
        const key = `${o.op}-${i}`;
        switch (o.op) {
            case 'create_role': case 'create_category': case 'create_channel': case 'create_automation': case 'create_role_menu':
                adds.push({ key, text: describeOp(o) }); break;
            case 'update_role': case 'update_channel':
                changes.push({ key, text: describeOp(o), detail: o.fields.map(fieldText).join(' · ') }); break;
            case 'set_everyone_permissions': {
                const list = (xs: string[]) => xs.map((x) => x.toLowerCase().replace(/_/g, ' ')).join(', ');
                const detail = [o.add.length ? `everyone would gain ${list(o.add)}` : '', o.remove.length ? `and lose ${list(o.remove)}` : ''].filter(Boolean).join(' ');
                changes.push(o.applied ? { key, text: describeOp(o), detail } : { key, text: 'Kept yours: what everyone can do', detail: `${detail.charAt(0).toUpperCase()}${detail.slice(1)}. Yours stays as it is.` });
                break;
            }
            case 'set_overrides': changes.push({ key, text: describeOp(o) }); break;
            case 'set_safety': {
                changes.push({ key, text: describeOp(o), detail: o.level.applied !== o.level.to ? `Your protection is already stronger than “${o.level.to}”, so it stays as it is.` : undefined });
                for (const c of o.changes) {
                    if (c.kind === 'weaker' && c.applied) red.push({ key: `${key}-${c.knob}`, text: safetyChangeText(c), detail: 'This makes your server less protected than it is now.', red: true });
                    else if (c.kind === 'weaker') changes.push({ key: `${key}-${c.knob}`, text: `Kept yours: ${safetyChangeText(c)}`, detail: 'The template’s value is weaker, so your stronger setting stays.' });
                }
                break;
            }
            case 'set_moderation': case 'set_welcome': case 'set_onboarding': case 'set_logs': case 'set_sticky_roles': case 'set_activity':
                changes.push({ key, text: describeOp(o) }); break;
            case 'publish_rules': device.push({ key, text: describeOp(o) }); break;
            case 'post_info_card': device.push({ key, text: describeOp(o) }); break;
            case 'conflict':
                conflicts.push({ ref: o.ref, name: o.name, message: o.message, lines: o.fields.map(fieldText), resolution: o.resolution, ambiguous: o.kind === 'ambiguous' });
                break;
            case 'blocked': blocked.push({ key, text: o.reason, red: true }); break;
        }
    });
    void tplTitle;
    return { adds, changes, red, conflicts, device, blocked, left: plan.left_alone.map((l) => ({ kind: l.kind, name: l.name })), nothingToDo: adds.length + changes.length + red.length + device.length === 0 };
}

/** Why the dialog asks for the template's name to be typed before it applies, or null when a plain confirm is enough. */
export function typeToConfirmReason(plan: Plan): string | null {
    const c = plan.counts;
    const weaker = plan.ops.some((o) => o.op === 'set_safety' && o.changes.some((x) => x.kind === 'weaker' && x.applied));
    if (weaker) return 'This makes your server less protected.';
    const chosen = plan.ops.filter((o) => o.op === 'update_role' || o.op === 'update_channel').length;
    if (chosen > 0) return `This changes ${chosen} thing${chosen === 1 ? '' : 's'} you already set up.`;
    const adds = c.new_roles + c.new_channels + c.new_categories;
    if (adds >= 20) return `This adds ${adds} channels, categories and roles at once.`;
    return null;
}
export const confirmMatches = (typed: string, title: string): boolean => typed.trim().toLowerCase() === title.trim().toLowerCase() && title.trim().length > 0;

/** The summary line under the review title. */
export function reviewSummary(m: ReviewModel): string {
    const bits: string[] = [];
    if (m.adds.length) bits.push(`${m.adds.length} to add`);
    if (m.changes.length) bits.push(`${m.changes.length} to change`);
    if (m.conflicts.length) bits.push(`${m.conflicts.length} to decide`);
    if (m.device.length) bits.push(`${m.device.length} this device does next`);
    return bits.length ? bits.join(' · ') : 'Nothing to change';
}
