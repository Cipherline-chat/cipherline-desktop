/* eslint-disable -- visual harness, not shipped */
// ?scene=picker | preview | review | settings   &theme=dark|light     (&template=<id> for preview/review; picker: &runner=off &guild=1)
// The REAL components over a fake API: nothing here reaches a server.
import { createRoot } from 'react-dom/client';
import React from 'react';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import '../src/styles/settings-descent.css';
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { ToastProvider } from '../src/contexts/ToastContext';
import { BLUEPRINT_FEATURE_TAGS, RUNNER_BACKED_FEATURES, TEMPLATES, diffBlueprint, type BlueprintV1 } from '@cipherline/shared';
import { CreateServerModal } from '../src/components/server/CreateServerModal';
import { ApplyTemplateDialog } from '../src/components/server/templates/ApplyTemplateDialog';
import { TemplatesBackupCard } from '../src/components/server/templates/TemplatesBackupCard';
import type { ApplyResult, BlueprintApi, PlanView } from '../src/utils/blueprint/blueprintApi';

loadWebFonts();
const q = new URLSearchParams(location.search);
engine.applyTheme(themes.resolveTheme(q.get('theme') ?? 'dark'));
const scene = q.get('scene') ?? 'picker';
const tid = q.get('template') ?? 'gaming';
const entry = TEMPLATES.find((t) => t.id === tid)!;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

// &runner=off: an API without the job runner (what the owner's environment reports), so only the templates that need no runner are offered.
const runnerOff = q.get('runner') === 'off';
const caps = { schema: 'cipherline.blueprint/v1' as const, live: BLUEPRINT_FEATURE_TAGS.filter((t) => !runnerOff || !(RUNNER_BACKED_FEATURES as readonly string[]).includes(t)), not_live: [], limits: { max_new_channels: 50, max_new_roles: 25, max_bytes: 1_100_000 } };
// &guild=1: the desktop bridge is present, so the "Import from Discord" tile shows too (the full set of starts the desktop app offers).
const withGuild = q.get('guild') === '1';
if (withGuild) (window as unknown as { electronAPI: unknown }).electronAPI = { discordImport: { status: async () => ({ ok: true, hasToken: false, bot: null, storageReady: true }) } };

/** An existing server in the API's described form: a #general, a "Mods" role with fewer powers, and a Strict protection setting (so the review has a decision and a red row). */
function existing(): BlueprintV1 {
    return {
        schema: 'cipherline.blueprint/v1', meta: { title: 'Night Owls', features: ['structure@1', 'safety@1'] },
        structure: {
            everyone_permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES', 'READ_MESSAGE_HISTORY', 'CONNECT', 'SPEAK'],
            roles: [
                { ref: 'r:everyone', id: 'e', name: '@everyone', color: null, hoisted: false, mentionable: false, permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES', 'READ_MESSAGE_HISTORY', 'CONNECT', 'SPEAK'], position: 0 },
                { ref: 'r:mods', id: 'm1', name: 'Mods', color: null, hoisted: false, mentionable: false, permissions: ['KICK_MEMBERS'], position: 500 },
            ],
            categories: [{ ref: 'k:channels', id: 'k1', name: 'Channels', kind: 'text', position: 1000, overrides: [] }, { ref: 'k:calls', id: 'k2', name: 'Calls', kind: 'huddle', position: 2000, overrides: [] }],
            channels: [
                { ref: 'c:general', id: 'c1', name: 'general', kind: 'text', category: 'k:channels', position: 1000, overrides: [] },
                { ref: 'c:memes', id: 'c2', name: 'memes', kind: 'text', category: 'k:channels', position: 2000, overrides: [] },
                { ref: 'c:general-2', id: 'c3', name: 'General', kind: 'huddle', category: 'k:calls', position: 1000, overrides: [] },
            ],
        },
        safety: { level: 'strict', overrides: {}, rules: [] },
        // a warning ladder of its own, different from the template's (the "Keep yours / Use the template's" the owner tested)
        moderation: { ladder: { enabled: true, warn_expiry_days: 30, steps: [{ count: 2, within_days: 7, action: 'timeout', duration_s: 600 }] } },
    };
}
const resolveSafety = (level: string) => (level === 'strict'
    ? { join: { min_account_age_hours: 168, require_verified_email: true, approval: 'failing_gate' }, raid: { mode: 'lockdown', joins_per_minute: 8 }, antinuke: { mode: 'strip' }, invites: 'mods_only', dm: { friend_request_min_days: 3 } }
    : { join: { min_account_age_hours: 24, require_verified_email: true, approval: 'lockdown_only' }, raid: { mode: 'lockdown', joins_per_minute: 15 }, antinuke: { mode: 'freeze' }, invites: 'as_set', dm: { friend_request_min_days: 0 } });

function planView(merge: 'keep_stronger' | 'use_template', choices: Record<string, 'keep_mine' | 'use_template'>): PlanView {
    const plan = diffBlueprint(existing(), entry.blueprint, { resolveSafety, merge: { safety: merge }, choices });
    return { ok: true, fingerprint: 'fp-demo', can_apply: true, plan, blocked: [], warnings: ['Members will be asked to accept the rules before they can chat.'], title: entry.title, template: { id: entry.id, version: '1.0.0' } };
}

const applyResult = (): ApplyResult => ({
    ok: true, apply_id: 'ap1', replayed: false, title: entry.title, snapshot_id: 's1', undo_until: new Date(Date.now() + 7 * 864e5).toISOString(), ref_map: {}, counts: planView('keep_stronger', {}).plan.counts, warnings: [],
    client_steps: { rules_to_publish: { rules: [], lists: [], rule_ids: ['preset.invite_links'] }, info_cards: [], welcome_text: null },
});

const api: BlueprintApi = {
    capabilities: async () => caps,
    create: async () => { await new Promise((r) => setTimeout(r, 600)); return { ...applyResult(), server_id: 'new', server: { server_id: 'new', name: 'Demo' } } as never; },
    plan: async (_sid, body) => planView(body.merge?.safety ?? 'keep_stronger', body.choices ?? {}),
    apply: async () => { await new Promise((r) => setTimeout(r, 500)); return applyResult(); },
    undo: async () => ({ ok: true, removed: {}, kept: { channels: 0, categories: 0 } }),
    applies: async () => [{ id: 'ap0', kind: 'apply', title: 'Study group', source: 'study@1.0.0', snapshot_id: 's0', created_at: new Date(Date.now() - 36e5).toISOString(), undone_at: null, undo_until: new Date(Date.now() + 6 * 864e5).toISOString(), can_undo: true }],
    exportDescribed: async () => existing(),
    // the live channel list: "Channels" drawn as a divider category, and a divider between #general and #memes
    channelLayout: async () => ({ categories: [{ category_id: 'k1', header_style: 'label', header_color: '#7aa2ff' }], dividers: [{ divider_id: 'dv1', parent_category_id: 'k1', position: 1500, style: 'dots', label: null, color: null }] }),
    pinCard: async () => undefined,
};
const server = { server_id: 'srv', name: 'Night Owls' };
const runSteps = async () => ({ rules: 'done' as const, cards: [], pending: null });

const Page: React.FC = () => (
    <ToastProvider>
        <div style={{ minHeight: '100vh', background: 'rgb(var(--cl-deep-rgb, 11 15 30))' }}>
            {scene === 'picker' && <CreateServerModal token={withGuild ? 'harness' : null} onClose={() => {}} onCreateServer={async () => {}} onPreviewTemplate={async () => { throw new Error('harness'); }} onImportTemplate={async () => {}} blueprintApi={api} onCreatedFromTemplate={async () => null}
                {...(withGuild ? { onPreviewGuild: async () => { throw new Error('harness'); }, onImportGuild: async () => { throw new Error('harness'); } } : {})} />}
            {scene === 'preview' && <CreateServerModal token={null} onClose={() => {}} onCreateServer={async () => {}} blueprintApi={api} onCreatedFromTemplate={async () => ({ rules: 'done', cards: [], pending: null })} initialTemplateId={tid} />}
            {scene === 'review' && <ApplyTemplateDialog server={server} api={api} capabilities={caps} runClientSteps={runSteps} onClose={() => {}} onOpenBackups={() => {}} initialSource={{ kind: 'template', id: entry.id, title: entry.title, blueprint: clone(entry.blueprint) }} initialStep="review" initialPlan={planView(q.get('merge') === 'template' ? 'use_template' : 'keep_stronger', q.get('merge') === 'template' ? { 'r:mods': 'use_template' } : {})} />}
            {scene === 'pick' && <ApplyTemplateDialog server={server} api={api} capabilities={caps} runClientSteps={runSteps} onClose={() => {}} />}
            {scene === 'settings' && (
                <div className="cl-kit" style={{ maxWidth: 760, margin: '0 auto', padding: 24 }}>
                    <TemplatesBackupCard server={server} api={api} capabilities={caps} canUndo runSteps={runSteps} loadDeviceRules={async () => null} pending={q.get('pending') ? { rules_to_publish: { rules: [], lists: [], rule_ids: ['preset.invite_links'] }, info_cards: [], welcome_text: null } : null} onOpenBackups={() => {}} />
                </div>
            )}
        </div>
    </ToastProvider>
);

createRoot(document.getElementById('root')!).render(<Page />);
