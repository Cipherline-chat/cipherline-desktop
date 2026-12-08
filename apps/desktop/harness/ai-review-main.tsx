import React from 'react';
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import { AiChangeReview } from '../src/components/mcp/AiChangeReview';
import type { McpReview } from '../src/utils/mcpAssistant/types';

const long = 'very-long-channel-name-'.repeat(7);
const broken = new URLSearchParams(location.search).has('broken');
const direct = [
    { key: 'e1', kind: 'edit', text: 'Change #general', lines: ['Name: “general” → “chat”', `Topic: “${long}” → “New topic for the whole community”`, 'Slow mode: off → 30 seconds'], red: false },
    { key: 'e2', kind: 'edit', text: 'Change the role “Moderators and other very helpful people”', lines: ['Gains: kick members, ban members', 'Needs your OK: the role would be able to kick members, ban members.'], red: true },
    { key: 'd1', kind: 'delete', text: `Delete the channel #${long} and all its messages`, lines: [], red: true },
    { key: 'd2', kind: 'delete', text: `Delete the category “${long}” AND everything in it (12 channels, 2 sub-categories) with all their messages`, lines: [], red: true },
    { key: 'd3', kind: 'delete', text: 'Delete the role “Mods” (12 members have it)', lines: [], red: true },
    { key: 'm1', kind: 'member', text: `Ban ${'Alexandria-Octavia-Montgomery '.repeat(3)}(@alexandria) for 1 week. Reason: ${'spamming links in every channel '.repeat(4)}`, lines: [], red: true },
    { key: 'm2', kind: 'member', text: 'Time out bob for 1 hour. Reason: heated argument', lines: [], red: true },
    ...(broken ? [{ key: 'x', kind: 'edit', text: 'x'.repeat(3000), lines: [], red: false }] : []),
];
const plan = { ops: [{ op: 'create_channel', ref: 'c:a', name: 'announcements', kind: 'text', category: null }], left_alone: [], matched: { roles: {}, categories: {}, channels: {}, menus: {}, automations: {} }, counts: {}, warnings: [] };
const dangerous = direct.filter((d) => d.red).map((d) => d.text);
const review: McpReview = {
    change_set_id: '22222222-2222-4222-8222-222222222222', session_id: 1, client: 'Claude on the web', code: 'K7Q2', server_id: 's', new_server: false, note: 'Cleaning up the server as you asked.',
    payload: { can_apply: true, problems: [], plan_fingerprint: 'p', title: 'T', server_name: `Raid Night ${long}`, plan, warnings: [], filters: [], words: null, lockdown: null, direct, dangerous, dangerous_groups: dangerous.map(() => 'direct'), changes: 8 },
    fingerprint: 'f', requested_at: Date.now(), expires_at: Date.now() + 9 * 60000, seq: 1, replanned: false, item_count: 8,
};
if (broken) {
    // the deliberately broken case: a row that refuses to wrap (what the check must catch)
    const st = document.createElement('style');
    st.textContent = '.tpl-row-text{overflow-wrap:normal !important;white-space:nowrap !important}';
    document.head.appendChild(st);
}
createRoot(document.getElementById('root')!).render(<AiChangeReview review={review} onDecide={async () => ({ ok: true })} onHide={() => undefined} />);
