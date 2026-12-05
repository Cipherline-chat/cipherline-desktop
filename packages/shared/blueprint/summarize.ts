// "What's set up for you", in plain language (plan 5.3): one summariser the template preview, the import review and the MCP all use, so the words never
// drift between surfaces. It only describes; nothing here knows about React, the network or keys.

import { Permissions } from '../permissions';
import type { BlueprintV1 } from './types';
import { EVERYONE_REF } from './refs';
import { permBits } from './validate';

export interface SummaryChannel { name: string; kind: 'text' | 'huddle'; private: boolean; note?: string }
export interface SummaryGroup { name: string | null; kind: 'text' | 'huddle'; private: boolean; channels: SummaryChannel[] }
export interface SummaryRole { name: string; color: string | null; plain: string }
export interface SummaryFilter { label: string; sentence: string; testOnly: boolean; alertOnly: boolean }
export interface SummaryStep { label: string; runsOn: 'server' | 'devices' }
export interface BlueprintSummary {
    chips: string[];
    protection: { level: string; label: string; sentence: string; extras: string[] };
    groups: SummaryGroup[];
    roles: SummaryRole[];
    rules: string[];
    filters: SummaryFilter[];
    steps: SummaryStep[];
    counts: { channels: number; roles: number; categories: number };
    notes: string[];
}

export const LEVEL_COPY: Record<string, { label: string; sentence: string }> = {
    off: { label: 'No extra protection', sentence: 'Nothing extra is switched on. You can add protection any time.' },
    relaxed: { label: 'Light protection', sentence: 'Friendly and open. You get an alert if lots of people join at once.' },
    balanced: { label: 'Balanced protection', sentence: 'Brand-new or unverified accounts can’t join right away, a sudden wave of joins locks the server for a while, and a rogue admin can’t wipe it out.' },
    strict: { label: 'Strict protection', sentence: 'Only established accounts get in, newcomers wait for a moderator, invites stay with moderators, and the server defends itself against a raid or a takeover.' },
};

export const FILTER_COPY: Record<string, { label: string; sentence: string }> = {
    'preset.invite_links': { label: 'Invite links to other servers', sentence: 'Blocks invite links to other servers and groups.' },
    'preset.scam_links': { label: 'Scam and phishing links', sentence: 'Blocks links to sites known for stealing accounts.' },
    'preset.mention_spam': { label: 'Mention spam', sentence: 'Stops messages that mention more than 5 people or roles.' },
    'preset.caps_spam': { label: 'Shouting', sentence: 'Stops long messages that are mostly capital letters.' },
    'preset.emoji_spam': { label: 'Emoji spam', sentence: 'Stops messages with more than 10 emoji.' },
    'preset.repeat_spam': { label: 'Repeated messages', sentence: 'Stops the same message sent 3 times in a minute.' },
    'preset.risky_files': { label: 'Risky files', sentence: 'Blocks files that run programs or install apps, like .exe, .bat or .apk.' },
    'preset.slurs': { label: 'Slurs', sentence: 'Blocks common English slurs, including look-alike tricks.' },
    'preset.custom_words': { label: 'Your own word list', sentence: 'Blocks the words on a list that stays encrypted, even from Cipherline.' },
    'links.new_members': { label: 'Links from brand-new members', sentence: 'Links from people who joined under a week ago are held back.' },
};

/** What a role can do, in a phrase a person would say. */
export function roleSummary(permissions: readonly string[]): string {
    const b = permBits(permissions);
    const has = (x: bigint) => (b & x) === x;
    if (has(Permissions.MANAGE_SERVER) || has(Permissions.MANAGE_ROLES) || has(Permissions.MANAGE_CHANNELS)) return 'Helps run the server: channels, roles and moderation.';
    if (has(Permissions.KICK_MEMBERS) || has(Permissions.BAN_MEMBERS)) return 'Moderates: removes members and keeps chat tidy.';
    if (has(Permissions.MANAGE_MESSAGES) || has(Permissions.MUTE_MEMBERS)) return 'Keeps chat tidy: deletes messages and mutes people.';
    if (has(Permissions.PRIORITY_SPEAKER)) return 'Can speak with priority in calls.';
    if (has(Permissions.MENTION_EVERYONE)) return 'Can ping everyone.';
    if (permissions.length === 0) return 'A badge or a group: no special powers.';
    return 'Adds a few abilities.';
}

const everyoneSees = (overrides: Array<{ subject: string; allow: string[]; deny: string[] }> | undefined): boolean =>
    !(overrides ?? []).some((o) => o.subject === EVERYONE_REF && o.deny.includes('VIEW_CHANNEL'));

export function summarizeBlueprint(bp: BlueprintV1): BlueprintSummary {
    const s = bp.structure;
    const notes: string[] = [];
    const catBy = new Map((s?.categories ?? []).map((c) => [c.ref, c]));
    const groups: SummaryGroup[] = [];
    const order = [...(s?.categories ?? [])].sort((a, b) => a.position - b.position);
    for (const k of order) {
        const priv = !everyoneSees(k.overrides);
        const chans = (s?.channels ?? []).filter((c) => c.category === k.ref).sort((a, b) => a.position - b.position).map((c): SummaryChannel => {
            const bits: string[] = [];
            if (c.slowmode_seconds) bits.push(`slow mode ${c.slowmode_seconds >= 60 ? `${c.slowmode_seconds / 60} min` : `${c.slowmode_seconds}s`}`);
            if (c.member_limit) bits.push(`up to ${c.member_limit}`);
            const readOnly = c.overrides.some((o) => o.subject === EVERYONE_REF && o.deny.includes('SEND_MESSAGES'));
            if (readOnly) bits.push('read-only');
            return { name: c.name, kind: c.kind as 'text' | 'huddle', private: priv || !everyoneSees(c.overrides), ...(bits.length ? { note: bits.join(', ') } : {}) };
        });
        groups.push({ name: k.name, kind: k.kind, private: priv, channels: chans });
    }
    const loose = (s?.channels ?? []).filter((c) => !c.category || !catBy.has(c.category)).sort((a, b) => a.position - b.position);
    if (loose.length) groups.unshift({ name: null, kind: 'text', private: false, channels: loose.map((c) => ({ name: c.name, kind: c.kind as 'text' | 'huddle', private: !everyoneSees(c.overrides) })) });

    const roles: SummaryRole[] = [...(s?.roles ?? [])].sort((a, b) => b.position - a.position).map((r) => ({ name: r.name, color: r.color, plain: roleSummary(r.permissions) }));

    const level = bp.safety?.level ?? 'relaxed';
    const lc = LEVEL_COPY[level] ?? LEVEL_COPY.relaxed;
    const extras: string[] = [];
    const ov = (bp.safety?.overrides ?? {}) as Record<string, Record<string, unknown>>;
    if (ov.join?.approval === 'always') extras.push('Every new member waits for a moderator to say yes.');
    if ((ov as unknown as Record<string, unknown>).invites === 'mods_only') extras.push('Only moderators can create invites.');
    if (ov.dm?.friend_request_min_days) extras.push(`Members can send each other friend requests only after ${String(ov.dm.friend_request_min_days)} days.`);
    if (ov.join?.pow_difficulty) extras.push('A short puzzle on joining slows down bots.');
    if (bp.safety?.rules_gate) extras.push('Members read and accept the rules before they can see any channel.');
    const mod = bp.moderation as {
        ladder?: { enabled?: boolean };
        join_checks?: { generated_name?: { enabled?: boolean }; on_hit?: string };
        spam?: { flood?: { enabled?: boolean }; reaction_spam?: { enabled?: boolean } };
        mod_settings?: { appeals?: boolean };
    } | undefined;
    if (mod?.ladder?.enabled) extras.push('Repeated warnings escalate on their own: a timeout first, then a longer one, then a ban.');
    if (mod?.join_checks?.generated_name?.enabled) {
        const hit = mod.join_checks.on_hit ?? 'refuse';
        extras.push(hit === 'queue' ? 'Accounts with machine-made-looking names wait for a moderator before they get in.'
            : hit === 'alert' ? 'Moderators are told when an account with a machine-made-looking name joins.'
                : 'Accounts with machine-made-looking names are turned away.');
    }
    if (mod?.spam?.flood?.enabled || mod?.spam?.reaction_spam?.enabled) extras.push('The server spots message floods and reaction spam (it counts how often, never what) and tells the moderators.');
    if (mod?.mod_settings?.appeals) extras.push('Members who are banned or timed out can appeal privately to the moderators.');

    const filters: SummaryFilter[] = ((bp.rules?.rules ?? []) as Array<{ id: string; mode?: string; actions?: Array<{ type: string }>; name?: string; explanation?: string }>).map((r) => {
        const acts = (r.actions ?? []).map((a) => a.type);
        const alertOnly = acts.length > 0 && !acts.includes('block') && !acts.includes('hide');
        let c = FILTER_COPY[r.id] ?? { label: r.name ?? r.id, sentence: r.explanation ?? 'A message filter.' };
        if (r.id === 'preset.custom_words') {
            const list = ((bp.rules?.lists ?? []) as Array<{ id: string; name?: string }>).find((l) => l.id === 'custom.words');
            c = { label: `${list?.name ?? 'Your own word list'}${alertOnly ? ' (alert only)' : ''}`, sentence: alertOnly ? 'Moderators are alerted when these words come up. Nothing is blocked, and the list stays encrypted.' : c.sentence };
        }
        return { label: c.label, sentence: c.sentence, testOnly: r.mode === 'test', alertOnly };
    });

    const steps: SummaryStep[] = [];
    if (bp.welcome?.channel || bp.welcome?.card_text) steps.push({ label: 'A welcome message for newcomers', runsOn: 'server' });
    if ((bp.welcome?.starting_roles ?? []).length) steps.push({ label: 'New members get their starting role automatically', runsOn: 'server' });
    if ((bp.welcome?.onboarding as { enabled?: boolean } | undefined)?.enabled) steps.push({ label: 'A question when people join, to give them the right role', runsOn: 'server' });
    for (const m of bp.role_menus ?? []) steps.push({ label: `A role picker: ${String((m.menu as { name?: string }).name ?? 'roles')}`, runsOn: 'server' });
    for (const a of bp.automations ?? []) steps.push({ label: String((a.doc as { name?: string }).name ?? 'An automation'), runsOn: 'server' });
    if (filters.length) steps.push({ label: `${filters.length} message filter${filters.length === 1 ? '' : 's'}, checked on members’ devices`, runsOn: 'devices' });
    if ((bp.info_cards ?? []).length) steps.push({ label: `${(bp.info_cards ?? []).length} pinned info card${(bp.info_cards ?? []).length === 1 ? '' : 's'}`, runsOn: 'devices' });

    const nCh = (s?.channels ?? []).length;
    const chips = [lc.label, `${nCh} channel${nCh === 1 ? '' : 's'}`];
    if ((bp.role_menus ?? []).length) chips.push('Role picker');
    else if ((s?.roles ?? []).length) chips.push(`${(s?.roles ?? []).length} role${(s?.roles ?? []).length === 1 ? '' : 's'}`);

    if (filters.some((f) => f.testOnly)) notes.push('Some filters start in test mode: they count what they would catch but block nothing, so you can check them first.');
    notes.push('Icons and emojis aren’t included. Everything can be changed afterwards.');
    if ((s?.channels ?? []).some((c) => c.kind === 'huddle')) notes.push('Calls are audio for everyone. Video and screen sharing follow each member’s own plan.');

    return { chips, protection: { level, label: lc.label, sentence: lc.sentence, extras }, groups, roles, rules: (bp.safety?.rules ?? []).map((r) => r.title), filters, steps, counts: { channels: nCh, roles: (s?.roles ?? []).length, categories: (s?.categories ?? []).length }, notes };
}
