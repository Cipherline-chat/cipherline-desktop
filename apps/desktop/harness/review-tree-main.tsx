/* eslint-disable -- visual harness, not shipped */
// The AI "Review changes" window over a realistic change set: a new category with channels, a new role, a permission change, a rename, a move,
// a reorder, deleted channels / category / role, a ban, and two "Keep yours / Use the assistant's" decisions.
//   PORT=5391 npx vite --config harness/ai-review.vite.config.ts    then open /harness/review-tree.html?theme=dark|light[&chosen=1]
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { AiChangeReview } from '../src/components/mcp/AiChangeReview';
import type { McpReview } from '../src/utils/mcpAssistant/types';
import { reviewModel, type ConflictRow } from '../src/utils/blueprint/templateApplyModel';
import { decisionsFor, rememberConflicts } from '../src/utils/blueprint/changeTree';

const q = new URLSearchParams(location.search);
engine.applyTheme(themes.resolveTheme(q.get('theme') ?? 'dark'));

const K = { start: 'a0000000-0000-4000-8000-000000000001', community: 'a0000000-0000-4000-8000-000000000002', gaming: 'a0000000-0000-4000-8000-000000000003', archive: 'a0000000-0000-4000-8000-000000000004' };
const ch = (n: number) => `c0000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ro = (n: number) => `r0000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`.replace(/^r/, 'b');
const current = {
    categories: [
        { id: K.start, ref: 'k:start', name: '✦ START HERE ✦', kind: 'text', position: 0, parent: null, style: 'header', color: '#e0b84f' },
        { id: K.community, ref: 'k:community', name: 'Community', kind: 'text', position: 1, parent: null },
        { id: K.gaming, ref: 'k:gaming', name: 'Gaming', kind: 'text', position: 2, parent: null },
        { id: K.archive, ref: 'k:archive', name: 'Archive', kind: 'text', position: 3, parent: null },
        // sub-categories (one level), mixed with channels and dividers by position
        { id: 'a0000000-0000-4000-8000-000000000005', ref: 'k:minecraft', name: 'Minecraft', kind: 'text', position: 20, parent: 'k:gaming', icon: 'Gamepad2' },
        { id: 'a0000000-0000-4000-8000-000000000006', ref: 'k:valorant', name: 'Valorant', kind: 'text', position: 30, parent: 'k:gaming' },
    ],
    channels: [
        ['welcome', 'k:start'], ['rules', 'k:start'], ['announcements', 'k:start'],
        ['general', 'k:community'], ['memes', 'k:community'], ['old-memes', 'k:community'], ['clips', 'k:community'],
        ['lfg', 'k:gaming'], ['mc-chat', 'k:minecraft'], ['val-chat', 'k:valorant'], ['Squad Voice', 'k:gaming', 'huddle'],
        ['2023-events', 'k:archive'], ['old-announcements', 'k:archive'],
    ].map(([name, cat, kind], i) => ({ id: ch(i + 1), ref: `c:${name.toLowerCase().replace(/ /g, '-')}`, name, kind: kind ?? 'text', category: cat, position: name === 'Squad Voice' ? 50 : i })),
    dividers: [
        { id: 'd0000000-0000-4000-8000-000000000001', ref: 'd:1', category: null, style: 'label', label: 'COMMUNITY', color: '#7aa2ff', position: 1_000_000_000 + 0.5 },
        { id: 'd0000000-0000-4000-8000-000000000002', ref: 'd:2', category: 'k:community', style: 'dots', label: null, color: null, position: 4.5 },
        { id: 'd0000000-0000-4000-8000-000000000003', ref: 'd:3', category: 'k:gaming', style: 'pill', label: 'Voice', color: '#5fd3a5', position: 40 },
        { id: 'd0000000-0000-4000-8000-000000000004', ref: 'd:4', category: 'k:archive', style: 'line', label: null, color: null, position: 12.5 },
    ],
    roles: [['Admin', 5], ['Moderators', 4], ['Event Team', 3], ['Members', 2], ['Muted', 1]].map(([name, p], i) => ({ id: ro(i + 1), ref: `r:${String(name).toLowerCase().replace(/ /g, '-')}`, name, position: p })),
};
const desired = {
    categories: [
        { id: null, ref: 'k:events', name: 'Events', kind: 'text', position: 4, parent: null },
        { id: null, ref: 'k:tournaments', name: 'Tournaments', kind: 'text', position: 3, parent: 'k:events', icon: 'Trophy' },
    ],
    dividers: [{ id: null, ref: 'd:schedule', category: 'k:events', style: 'header', label: 'Schedule', color: '#e0b84f', position: null, before: 'c:event-chat' }],
    channels: [
        { id: null, ref: 'c:event-announcements', name: 'event-announcements', kind: 'text', category: 'k:events', position: 0 },
        { id: null, ref: 'c:event-chat', name: 'event-chat', kind: 'text', category: 'k:events', position: 1 },
        { id: null, ref: 'c:tournament-voice', name: 'Tournament Voice', kind: 'huddle', category: 'k:events', position: 2 },
    ],
    roles: [{ id: null, ref: 'r:event-host', name: 'Event Host', position: 3 }],
};
const initialChoices: Record<string, 'keep_mine' | 'use_template'> = q.get('chosen') === '1' ? { 'moderation.spam': 'use_template' } : {};
const planFor = (choices: Record<string, 'keep_mine' | 'use_template'>, assist: string[] = []) => {
    const use = (ref: string) => choices[ref] === 'use_template';
    const modSections = ['ladder', ...(use('moderation.spam') ? ['spam'] : []), ...(use('moderation.mod_settings') ? ['mod_settings'] : [])];
    return {
        ops: [
            { op: 'create_category', ref: 'k:events', name: 'Events', kind: 'text' },
            { op: 'create_category', ref: 'k:tournaments', name: 'Tournaments', kind: 'text' },
            { op: 'create_divider', ref: 'd:schedule', name: 'Schedule', category: 'k:events', style: 'header' },
            { op: 'create_channel', ref: 'c:event-announcements', name: 'event-announcements', kind: 'text', category: 'k:events' },
            { op: 'create_channel', ref: 'c:event-chat', name: 'event-chat', kind: 'text', category: 'k:events' },
            { op: 'create_channel', ref: 'c:tournament-voice', name: 'Tournament Voice', kind: 'huddle', category: 'k:events' },
            { op: 'create_role', ref: 'r:event-host', name: 'Event Host' },
            { op: 'update_role', ref: 'r:moderators', id: ro(2), name: 'Moderators', fields: [{ field: 'permissions', from: ['SEND_MESSAGES', 'MUTE_MEMBERS'], to: ['SEND_MESSAGES', 'MUTE_MEMBERS', 'KICK_MEMBERS', 'BAN_MEMBERS'] }] },
            { op: 'set_overrides', target: 'channel', ref: 'c:rules', id: ch(2), name: 'rules', add: [{ subject: 'r:everyone', allow: [], deny: ['SEND_MESSAGES'] }], change: [], applied_change: true },
            { op: 'set_safety', level: { from: 'balanced', to: assist.includes('safety') ? 'balanced' : 'relaxed', applied: assist.includes('safety') ? 'balanced' : 'relaxed' }, changes: [], rules_text: false, rules_gate: null },
            { op: 'set_moderation', sections: modSections },
            ...(use('moderation.spam') ? [] : [{ op: 'conflict', kind: 'moderation', ref: 'moderation.spam', name: 'spam', message: 'Your spam settings are already set up differently.', fields: [], resolution: 'keep_mine' }]),
            ...(use('moderation.mod_settings') ? [] : [{ op: 'conflict', kind: 'moderation', ref: 'moderation.mod_settings', name: 'mod_settings', message: 'Your mod settings settings are already set up differently.', fields: [], resolution: 'keep_mine' }]),
            ...(use('welcome') ? [{ op: 'set_welcome', channel: 'c:welcome', starting_roles: ['r:members'], after: 'join', notice: true }] : [{ op: 'conflict', kind: 'welcome', ref: 'welcome', name: 'welcome', message: 'Your welcome is already set up differently.', fields: [], resolution: 'keep_mine' }]),
            { op: 'set_sticky_roles', enabled: true },
            { op: 'set_activity', enabled: true },
            { op: 'create_automation', ref: 'a:event-reminder', name: 'Event reminder' },
            { op: 'create_automation', ref: 'a:welcome-dm', name: 'Welcome DM for new members' },
            { op: 'create_role_menu', ref: 'm:event-pings', name: 'Event pings' },
        ],
        left_alone: [], matched: { roles: { 'r:moderators': ro(2) }, categories: {}, channels: { 'c:rules': ch(2) }, menus: {}, automations: {} },
        counts: { new_roles: 1, new_categories: 1, new_channels: 3, new_automations: 2, new_role_menus: 1, changed: 5, conflicts: 3, blocked: 0 }, warnings: [],
    };
};
const direct = [
    { key: 'e1', kind: 'edit', text: 'Change #general', lines: ['Name: “general” → “lobby”'], red: false, target: { kind: 'channel', id: ch(4), name: 'general', rename: 'lobby' } },
    { key: 'e2', kind: 'edit', text: 'Change #clips', lines: ['Moved into the category “Gaming”'], red: false, target: { kind: 'channel', id: ch(7), name: 'clips', moveTo: { id: K.gaming, name: 'Gaming' } } },
    { key: 'e3', kind: 'edit', text: 'Change #lfg', lines: ['Position: 7 → 0'], red: false, target: { kind: 'channel', id: ch(8), name: 'lfg', position: -1 } },
    { key: 'e4', kind: 'edit', text: 'Change the role “Event Team”', lines: ['Name: “Event Team” → “Event Crew”', 'Colour: none → #f5a623'], red: false, target: { kind: 'role', id: ro(3), name: 'Event Team', rename: 'Event Crew' } },
    { key: 'd1', kind: 'delete', text: 'Delete the channel #old-memes and all its messages', lines: [], red: true, target: { kind: 'channel', id: ch(6), name: 'old-memes' } },
    { key: 'd2', kind: 'delete', text: 'Delete the category “Archive” AND everything in it (2 channels) with all their messages', lines: [], red: true, target: { kind: 'category', id: K.archive, name: 'Archive', withContents: { channels: 2, subcategories: 0, dividers: 0 } } },
    { key: 'd3', kind: 'delete', text: 'Delete the role “Muted” (3 members have it)', lines: [], red: true, target: { kind: 'role', id: ro(5), name: 'Muted', holders: 3 } },
    { key: 'm1', kind: 'member', text: 'Ban spambot_9000 for 1 week. Reason: posting invite links in every channel', lines: [], red: true },
];
const NOASSIST = q.get('noassist') === '1';
const below = NOASSIST ? {} : {
    safety: ['Protection level Relaxed. Cipherline recommends at least Balanced.'],
    moderation: ['Join checks only alert moderators. A flagged account still gets in.', 'The moderator log leaves out automatic actions.'],
    filters: ['Switches off “Block invite links”.', '“Block slurs” only tests, it doesn’t block.'],
};
const filtersFor = (assist: string[]) => NOASSIST ? [] : assist.includes('filters')
    ? [{ text: 'Turn on “Block slurs”', kind: 'add', red: false }]
    : [{ text: 'Turn on “Block slurs” (test only, nothing is blocked)', kind: 'add', red: false }, { text: 'Turn off “Block invite links”', kind: 'remove', red: true }];
const dangerousFor = (assist: string[]) => ['The role Moderators would gain: kick members, ban members.', ...direct.filter((d) => d.red).map((d) => d.text), ...(NOASSIST || assist.includes('filters') ? [] : ['Turn off “Block invite links”'])];
const groupsFor = (assist: string[]) => ['structure', ...direct.filter((d) => d.red).map(() => 'direct'), ...(NOASSIST || assist.includes('filters') ? [] : ['filters'])];
const reviewFor = (choices: Record<string, 'keep_mine' | 'use_template'>, seq: number, answeredFrom?: string, assist: string[] = []): McpReview => ({
    change_set_id: '3f2a9c10-7d4e-4b1a-9c3e-5a6b7c8d9e0f', session_id: 0, client: 'Claude (web)', code: '3F2A', server_id: 's', new_server: false, note: 'Setting up an Events area and cleaning up old channels, as you asked.',
    payload: {
        can_apply: true, problems: [], plan_fingerprint: 'p', title: 'Changes proposed by an AI assistant', server_name: 'Night Owls', plan: planFor(choices, assist), warnings: [], filters: filtersFor(assist), words: null, lockdown: null, direct, dangerous: dangerousFor(assist),
        dangerous_groups: groupsFor(assist), changes: 23, current_structure: current, desired_structure: desired, below_recommended: below, assist,
    },
    fingerprint: `f${seq}`, requested_at: Date.now(), expires_at: Date.now() + 23 * 3600_000, seq, replanned: false, item_count: 23, ...(answeredFrom ? { answered_from: answeredFrom } : {}),
});

// The host's side (components/mcp/CloudReviewHost.tsx): remembered decisions, a re-plan per answer that keeps the window (answered_from).
const Page: React.FC = () => {
    const [state, setState] = useState(() => ({ choices: initialChoices, assist: [] as string[], review: reviewFor(initialChoices, 1), seen: new Map<string, ConflictRow>() }));
    const [assistPending, setAssistPending] = useState(false);
    const onAssist = (groups: string[]) => {
        setAssistPending(true);
        setTimeout(() => {
            setState((s) => ({ ...s, assist: groups, review: reviewFor(s.choices, s.review.seq + 1, s.review.fingerprint, groups) }));
            setAssistPending(false);
            (window as unknown as { __assists: string[][] }).__assists = [...((window as unknown as { __assists?: string[][] }).__assists ?? []), groups];
        }, 400);
    };
    const impactMode = q.get('impact') ?? 'known';
    const loadDeleteImpact = async () => {
        await new Promise((r) => setTimeout(r, 300));
        if (impactMode === 'unknown') return null;
        return { messages: 10_412, channels: [{ channel_id: ch(6), messages: 8_230 }, { channel_id: ch(12), messages: 1_544 }, { channel_id: ch(13), messages: 638 }] };
    };
    const [pending, setPending] = useState<string | null>(null);
    const conflicts = reviewModel(state.review.payload.plan as never, 'x').conflicts;
    const seen = rememberConflicts(state.seen, conflicts);
    const first = rememberConflicts(new Map(), reviewModel(planFor({}) as never, 'x').conflicts);
    const decisions = decisionsFor(new Map([...first, ...seen]), conflicts, state.choices);
    const onChoose = (ref: string, r: 'keep_mine' | 'use_template') => {
        setPending(ref);
        setTimeout(() => {
            setState((s) => { const choices = { ...s.choices, [ref]: r }; return { choices, assist: s.assist, seen, review: reviewFor(choices, s.review.seq + 1, s.review.fingerprint, s.assist) }; });
            setPending(null);
            (window as unknown as { __replans: number }).__replans = ((window as unknown as { __replans?: number }).__replans ?? 0) + 1;
        }, 500);
    };
    return (
        <div style={{ minHeight: '100vh' }}>
            <AiChangeReview key={state.review.change_set_id} review={state.review} onDecide={async (d) => { (window as unknown as { __decided: string }).__decided = d; return { ok: true }; }} onHide={() => undefined} onChoose={onChoose} decisions={decisions} pendingRef={pending}
                onAssist={onAssist as never} assistPending={assistPending} loadDeleteImpact={loadDeleteImpact} />
        </div>
    );
};
createRoot(document.getElementById('root')!).render(<Page />);
