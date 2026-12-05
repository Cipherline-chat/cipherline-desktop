import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Zap, ShieldAlert, Plus } from 'lucide-react';
import { fromApiDoc, isAutomationV2, storedForm, type AnyAutomationDoc, type AutomationDoc, type AutomationDocV2 } from '@cipherline/shared';
import { ClButton, ClConfirm, ClModal, ClSegment } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { AUTOMATION_PAUSED_EVENT, MOD_INBOX_EVENT } from '../../../utils/modEvents';
import { KitNote, PageHeader } from '../kit/ModKit';
import { HelpButton } from '../safety/parts';
import { useRolesAndChannels, type ServerRef } from './communityParts';
import {
    VIEW_ONLY_NOTE, canManageAutomationsClient, canViewAutomationsClient, createBody, grantableRoles, mapAutomationError, setEnabledBody, setModeBody, simulateBody, statusOf, tryBody,
    type AutomationListView, type AutomationRowView, type SimulateResult, type TryInput,
} from './automationsModel';
import { duplicateDoc, newDoc, problemsFromError } from './automationBuilderModel';
import type { Recipe } from './automationRecipes';
import { AutomationBuilder } from './automationBuilder/AutomationBuilder';
import { RecipeGallery } from './automationBuilder/RecipeGallery';
import { RunLog } from './automationBuilder/RunLog';
import { YoursList, type RowActions } from './automationBuilder/YoursList';
import type { BuilderCtx, SaveResult } from './automationBuilder/types';
import { MessagesPanel } from './messages/MessagesPanel';
import { hasCardDraft } from './messages/cardHandoff';
import { useUnsavedGuardAction } from '../../../hooks/useUnsavedChangesGuard';
import { CardBuilder } from './messages/CardBuilder';
import { draftsKey, parseSaved, serializeSaved, upsertSaved } from './messages/messagesModel';
import { formatInZone, deviceZone, scheduledChoiceLabel, toItems } from './scheduleModel';
import { defaultSourceStore, listScheduled, parseSource, sourceKey, type SourceStore } from '../../../utils/scheduledMessages';
import { loadServerTemplate, saveServerTemplate } from '../../../utils/serverTemplatesIo';
import { secureLocalStore } from '../../../utils/secureLocalStore';
import { blankCard } from '../../messageCard/infoCardModel';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-community.css';
import '../../../styles/mod-automations-builder.css';

export interface AutomationsTabProps {
    server: ServerRef;
    token: string | null;
    userId: string | null;
    myPermissions: bigint;
    /** Opens the audit log (settings history lives there). No link without it. */
    onOpenAudit?: () => void;
    /** Shows the "raw document" fold in the builder. A developer aid: the page never sets it, tests do. */
    showRawDocument?: boolean;
}

type Tab = 'recipes' | 'yours' | 'messages' | 'activity';
const TABS: Array<{ value: Tab; label: string }> = [{ value: 'recipes', label: 'Recipes' }, { value: 'yours', label: 'Yours' }, { value: 'messages', label: 'Messages' }, { value: 'activity', label: 'Run log' }];
type Phase = 'loading' | 'ready' | 'error' | 'forbidden' | 'pending';
interface Editing { row: AutomationRowView | null; doc: AnyAutomationDoc }

const HELP = {
    title: 'How automations work',
    lines: [
        "Automations run on Cipherline's servers and only look at facts like joins, roles, warnings and reports. They never read messages.",
        'A recipe is ready to turn on. Anything you build yourself starts as Test only for 24 hours: it records what it would do and changes nothing. Look at the Run log, then turn it on.',
        'Roles that carry powerful permissions can never be handed out automatically.',
        'If the person who last edited an automation loses the power it needs, it pauses by itself.',
        'The run log is kept for 30 days.',
    ],
};

const Skel: React.FC<{ rows?: number }> = ({ rows = 3 }) => (
    <ul className="mcm-skel" aria-hidden="true" data-testid="mcm-skeleton">{Array.from({ length: rows }, (_, i) => <li key={i}><span className="mcm-skel-a" /><span className="mcm-skel-b" /></li>)}</ul>
);

const StateBox: React.FC<{ icon: React.ReactNode; title: string; body?: string; action?: React.ReactNode; testId?: string; role?: 'alert' | 'status' }> = ({ icon, title, body, action, testId, role = 'status' }) => (
    <div className="mcm-state" role={role} data-testid={testId}>{icon}<p>{title}</p>{body && <span>{body}</span>}{action}</div>
);

/**
 * Server Settings -> Automations (SPEC 5.14). Recipes | Yours | Messages | Run log. Recipes are the front door (one click to turn on); "Advanced: build
 * your own" opens the When / If / Then builder; Yours is where you turn on, pause, edit, duplicate and delete; Messages is the encrypted message editor;
 * Run log is the tab that shows what ran. Enforcement is the API's (roles, hierarchy, caps); this page only shows its answers in words.
 * Contract: docs/plans/mod-automations-api.md section 3.
 */
export const AutomationsTab: React.FC<AutomationsTabProps> = ({ server, token, userId, myPermissions, onOpenAudit, showRawDocument }) => {
    const toast = useToast();
    const serverId = server.server_id;
    const canManage = canManageAutomationsClient(myPermissions);
    // Moderators look, managers change (owner decision, gallery problem 14). The server's `can_edit` wins over our own reading of the bits.
    const canView = canViewAutomationsClient(myPermissions);
    const [serverCanEdit, setServerCanEdit] = useState<boolean | null>(null);
    const readOnly = !canManage || serverCanEdit === false;
    const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
    const { roles, channels, names, error: lookupError, reload: reloadLookup } = useRolesAndChannels(serverId, token, canView);
    // "Write a new one" from the builder's scheduled-message step: the card builder in a dialog; resolves with the new message id.
    const [newSched, setNewSched] = useState<{ resolve: (id: string | null) => void } | null>(null);
    const ctx: BuilderCtx = useMemo(() => {
        const all = roles ?? [];
        const chName = (id: string) => { const c = (channels ?? []).find(x => x.channel_id === id); return c ? `#${c.name}` : 'a deleted channel'; };
        return {
            serverName: server.name, names, grantable: grantableRoles(all), anyRole: all.filter(r => !r.is_everyone).sort((a, b) => b.position - a.position), allRoles: all, channels: channels ?? [],
            templates: { save: (kind, text) => saveServerTemplate(serverId, kind, text), load: (id, kind) => loadServerTemplate(serverId, id, kind) },
            scheduled: token ? {
                list: async () => {
                    const once = toItems(await listScheduled(serverId, token)).filter(i => i.kind === 'once' && !i.released && !i.failed);
                    // The title is the card's own name, kept on the device that wrote it (the server never reads message text).
                    let st: SourceStore | null = null;
                    try { st = await defaultSourceStore(); } catch { st = null; }
                    return once.map(i => {
                        let card: { title?: string; body?: string } | null = null;
                        if (st && userId) { try { card = parseSource(st.get(sourceKey(userId, i.id)))?.card ?? null; } catch { card = null; } }
                        return { id: i.id, label: scheduledChoiceLabel(card, chName(i.channel_id), i.next ? formatInZone(i.next, deviceZone()) : 'no time set') };
                    });
                },
                create: () => new Promise<string | null>(resolve => setNewSched({ resolve })),
            } : undefined,
            // "Try it on a member": the member list, read only when that panel opens.
            members: token ? {
                list: async () => {
                    const r = await axios.get<Array<{ user_id: string; username?: string | null; nickname?: string | null }>>(apiUrl`/servers/${serverId}/members`, { headers: { Authorization: `Bearer ${token}` } });
                    return (Array.isArray(r.data) ? r.data : []).map(m => ({ user_id: m.user_id, label: m.nickname || m.username || 'A member' }));
                },
            } : undefined,
        };
    }, [roles, channels, names, serverId, server.name, token, userId]);
    const closeNewSched = (id: string | null) => { newSched?.resolve(id); setNewSched(null); };

    // "Post the rules as a card" (Rules & filters) lands straight in Messages with the card builder open.
    const [tab, setTab] = useState<Tab>(() => (!canManage ? 'yours' : hasCardDraft(server.server_id) ? 'messages' : 'recipes'));
    const [phase, setPhase] = useState<Phase>(canView ? 'loading' : 'forbidden');
    // A view-only page has two tabs: Yours and Run log. Recipes and Messages are for adding and writing.
    const tabs = readOnly ? TABS.filter(t => t.value === 'yours' || t.value === 'activity') : TABS;
    const view: Tab = readOnly && (tab === 'recipes' || tab === 'messages') ? 'yours' : tab;
    const [rows, setRows] = useState<AutomationRowView[]>([]);
    const [used, setUsed] = useState<{ total: number; limit: number } | null>(null);
    const [busy, setBusy] = useState<Set<string>>(new Set());
    const [rowErr, setRowErr] = useState<Record<string, string>>({});
    const [confirmDel, setConfirmDel] = useState<AutomationRowView | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [editing, setEditing] = useState<Editing | null>(null);
    const [presetAutomation, setPresetAutomation] = useState<string | null>(null);
    const [runsKey, setRunsKey] = useState(0);
    const seq = useRef(0);

    const mark = (id: string, on: boolean) => setBusy(b => { const n = new Set(b); if (on) n.add(id); else n.delete(id); return n; });
    // Switching tabs unmounts an open builder or card: an unsaved one asks first (the shell's shared guard).
    const leaveGuard = useUnsavedGuardAction();
    const go = (t: Tab) => { if (t === view) return; leaveGuard(() => { setTab(t); setPresetAutomation(null); }); };

    const loadList = useCallback(async (silent: boolean): Promise<AutomationRowView[] | null> => {
        if (!token || !canView) return null;
        const mine = ++seq.current;
        if (!silent) setPhase('loading');
        try {
            const r = await axios.get<AutomationListView>(apiUrl`/servers/${serverId}/automations`, { headers });
            if (mine !== seq.current) return null;
            if (r.data?.pending_migration) { setRows([]); setPhase('pending'); return []; }
            // A v2 document comes back with a v1 view added for older clients; strip it so what is edited is exactly what was stored.
            const list = (Array.isArray(r.data?.automations) ? r.data.automations : []).map(row => ({ ...row, automation: fromApiDoc(row.automation) }));
            setRows(list);
            setServerCanEdit(typeof r.data?.can_edit === 'boolean' ? r.data.can_edit : null);
            setUsed(r.data?.used && r.data?.limits ? { total: r.data.used.total, limit: r.data.limits.automations } : null);
            setPhase('ready');
            return list;
        } catch (e) {
            if (mine !== seq.current) return null;
            const err = mapAutomationError(e);
            setPhase(err.kind === 'forbidden' ? 'forbidden' : err.kind === 'pending' ? 'pending' : 'error');
            return null;
        }
    }, [token, canView, serverId, headers]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / server change
    useEffect(() => { void loadList(false); }, [loadList]);

    // An automation's "Tell mods" pokes `server:mod_inbox`, and a pause pokes `server:automation_paused`: refetch what is open (never poll).
    useEffect(() => {
        const h = (ev: Event) => {
            const d = (ev as CustomEvent<{ server_id?: string }>).detail;
            if (d?.server_id !== serverId) return;
            void loadList(true);
            setRunsKey(k => k + 1);
        };
        window.addEventListener(MOD_INBOX_EVENT, h);
        window.addEventListener(AUTOMATION_PAUSED_EVENT, h);
        return () => { window.removeEventListener(MOD_INBOX_EVENT, h); window.removeEventListener(AUTOMATION_PAUSED_EVENT, h); };
    }, [serverId, loadList]);

    const atCap = used !== null && used.total >= used.limit;

    // ── Calls ──
    const simulate = useCallback(async (doc: AnyAutomationDoc, expand = false): Promise<SimulateResult> => {
        const res = await axios.post<SimulateResult>(apiUrl`/servers/${serverId}/automations/simulate`, simulateBody(doc), expand ? { headers, params: { expand: true } } : { headers });
        return res.data ?? {};
    }, [serverId, headers]);
    /** "Try it on a member": Simulate with `try`; the builder reads an older API's refusal of `try` as "not available yet". */
    const tryOn = useCallback(async (doc: AutomationDocV2, t: TryInput): Promise<SimulateResult> => {
        const res = await axios.post<SimulateResult>(apiUrl`/servers/${serverId}/automations/simulate`, tryBody(storedForm(doc), t), { headers });
        return res.data ?? {};
    }, [serverId, headers]);

    /**
     * Create (no row) or edit (PUT against the version we saw). What is sent is the stored form (v1 when the automation is simple, so an older
     * API takes it), except over an automation already stored as v2: the API refuses a v1 body there (409 AUTOMATION_NEWER_FORMAT, its guard
     * against older clients) and stores the simple form itself. A stale version reloads the list, keeps the draft, and says so.
     */
    const saveDoc = useCallback(async (doc: AutomationDocV2, row: AutomationRowView | null): Promise<SaveResult> => {
        const body: AnyAutomationDoc = row && isAutomationV2(row.automation) ? doc : storedForm(doc);
        try {
            if (row) await axios.put(apiUrl`/servers/${serverId}/automations/${row.id}`, { automation: body, expected_version: row.version }, { headers });
            else await axios.post(apiUrl`/servers/${serverId}/automations`, createBody(body), { headers });
            toast.push({ kind: 'success', message: row ? `Saved ${doc.name}.` : `Added ${doc.name}.${doc.mode === 'test' ? ' It is in Test only, so it changes nothing yet.' : ''}` });
            await loadList(true);
            setEditing(null); setTab('yours');
            return { ok: true };
        } catch (e) {
            const err = mapAutomationError(e);
            if (err.kind === 'stale' || err.kind === 'not_found') {
                const fresh = await loadList(true);
                const again = row ? fresh?.find(r => r.id === row.id) ?? null : null;
                if (row && again) { setEditing(cur => (cur ? { ...cur, row: again } : cur)); return { ok: false, message: 'Another moderator changed this first. The list has been refreshed and your changes are still here. Check them, then save again.', problems: [] }; }
                if (row) { setEditing(null); toast.push({ kind: 'error', message: 'That automation no longer exists. The list has been refreshed.' }); return { ok: false, message: err.message, problems: [] }; }
            }
            return { ok: false, message: err.message, problems: problemsFromError(e, doc) };
        }
    }, [serverId, headers, loadList, toast]);

    const addRecipe = useCallback(async (doc: AutomationDoc, recipe: Recipe, mode: 'on' | 'test'): Promise<SaveResult> => {
        try {
            await axios.post(apiUrl`/servers/${serverId}/automations`, createBody(doc), { headers });
            toast.push({ kind: 'success', message: mode === 'on' ? `${recipe.title} is on.` : `Added ${recipe.title.toLowerCase()} as Test only. It changes nothing until you turn it on.` });
            await loadList(true);
            return { ok: true };
        } catch (e) {
            const err = mapAutomationError(e);
            if (err.kind === 'stale') void loadList(true);
            return { ok: false, message: err.message, problems: [] };
        }
    }, [serverId, headers, loadList, toast]);

    // ── Row actions ──
    const fail = (id: string, e: unknown) => {
        const err = mapAutomationError(e);
        setRowErr(m => ({ ...m, [id]: err.message }));
        if (err.kind === 'stale' || err.kind === 'not_found') void loadList(true);
        return err;
    };
    const clearErr = (id: string) => setRowErr(m => { if (!(id in m)) return m; const n = { ...m }; delete n[id]; return n; });
    const run = async (row: AutomationRowView, call: () => Promise<unknown>, done: string) => {
        if (busy.has(row.id)) return;
        mark(row.id, true); clearErr(row.id);
        try { await call(); toast.push({ kind: 'success', message: done }); await loadList(true); }
        catch (e) { fail(row.id, e); }
        finally { mark(row.id, false); }
    };
    const url = (r: AutomationRowView) => apiUrl`/servers/${serverId}/automations/${r.id}`;
    const urlPause = (r: AutomationRowView) => apiUrl`/servers/${serverId}/automations/${r.id}/pause`;
    const urlResume = (r: AutomationRowView) => apiUrl`/servers/${serverId}/automations/${r.id}/resume`;

    const actions: RowActions = {
        onToggle: (row, next) => void run(row, () => (!next ? axios.post(urlPause(row), {}, { headers }) : row.paused_reason ? axios.post(urlResume(row), {}, { headers }) : axios.put(url(row), setEnabledBody(row, true), { headers })), next ? `${row.name} is on.` : `${row.name} is paused.`),
        onTurnOn: row => void run(row, () => axios.put(url(row), setModeBody(row, 'on'), { headers }), `${row.name} is on. It now makes real changes.`),
        onBackToTest: row => void run(row, () => axios.put(url(row), setModeBody(row, 'test'), { headers }), `${row.name} is back to Test only. It changes nothing.`),
        onEdit: row => { setEditing({ row, doc: row.automation }); setTab('yours'); },
        onDuplicate: row => void run(row, () => axios.post(apiUrl`/servers/${serverId}/automations`, createBody(duplicateDoc(row.automation)), { headers }), `Copied ${row.name}. The copy starts as Test only.`),
        onDelete: row => setConfirmDel(row),
        onSeeActivity: row => { setPresetAutomation(row.id); setTab('activity'); },
    };

    const remove = async () => {
        const row = confirmDel;
        if (!row || deleting) return;
        setDeleting(true);
        try {
            await axios.delete(url(row), { headers });
            toast.push({ kind: 'success', message: `Deleted ${row.name}.` });
            setConfirmDel(null);
            await loadList(true);
        } catch (e) { fail(row.id, e); setConfirmDel(null); }
        finally { setDeleting(false); }
    };

    // ── Render ──
    const testing = rows.filter(r => statusOf(r) === 'test').length;
    const ready = phase === 'ready';
    const startBuilder = () => { setEditing({ row: null, doc: newDoc() }); setTab('yours'); };
    const showBuilder = ready && editing !== null && (view === 'recipes' || view === 'yours');
    const noop = async (): Promise<never> => { throw new Error('view only'); };

    return (
        <div className="mcm" data-testid="mcm-automations">
            <PageHeader title="Automations" subtitle={readOnly && canView ? 'What runs this server for you, and what it did.' : 'Recipes that run your server for you. Pick one, answer a question or two, done.'} actions={<HelpButton title={HELP.title} lines={HELP.lines} />} />
            <ClSegment<Tab> options={tabs} value={view} onChange={go} />

            {phase === 'forbidden' && <StateBox role="alert" testId="mcm-forbidden" icon={<ShieldAlert size={20} aria-hidden="true" />} title="Automations are for people who manage or moderate this server." body="Ask an owner or an administrator if you need to see them." />}
            {ready && readOnly && !showBuilder && <KitNote tone="info"><span data-testid="mcm-viewonly">{VIEW_ONLY_NOTE}</span></KitNote>}
            {phase === 'pending' && view !== 'messages' && <StateBox testId="mcm-pending" icon={<Zap size={20} aria-hidden="true" />} title="Automations aren't switched on for this server yet." body="Nothing here can be saved until the server is updated. Everything else keeps working." />}
            {phase === 'error' && view !== 'messages' && <StateBox role="alert" testId="mcm-error" icon={<ShieldAlert size={20} aria-hidden="true" />} title="Automations did not load." action={<ClButton size="sm" variant="ghost" onClick={() => void loadList(false)}>Try again</ClButton>} />}
            {phase === 'loading' && view !== 'messages' && <Skel />}

            {ready && lookupError && <KitNote tone="caution" action={<button type="button" className="mk-link is-strong" onClick={() => void reloadLookup()}>Retry</button>}>Roles and channels did not load, so names may show as "a deleted role".</KitNote>}

            {showBuilder && editing && (
                readOnly
                    ? <AutomationBuilder readOnly showRawDocument={showRawDocument} key={`view:${editing.row?.id ?? 'new'}`} initial={editing.doc} isNew={false} ctx={ctx} onClose={() => setEditing(null)} onSave={noop} onSimulate={noop} onTry={noop} />
                    : <AutomationBuilder showRawDocument={showRawDocument} key={editing.row?.id ?? 'new'} initial={editing.doc} isNew={editing.row === null} ctx={ctx} onClose={() => setEditing(null)} onSave={doc => saveDoc(doc, editing.row)} onSimulate={simulate} onTry={tryOn} />
            )}

            {ready && view === 'recipes' && !showBuilder && (
                <>
                    <KitNote tone="info">Pick a recipe and turn it on. Want to see it first? Choose <strong>Check first</strong>, or add it as <strong>Test only</strong> and look at the Run log.</KitNote>
                    <RecipeGallery rows={rows} ctx={ctx} atCap={atCap} onAdd={addRecipe} onSimulate={doc => simulate(doc)} onSeeYours={() => go('yours')} onBuild={startBuilder} />
                    {atCap && <p className="mcm-count">This server has the most automations it can have. Delete one to add another.</p>}
                </>
            )}

            {ready && view === 'yours' && !showBuilder && readOnly && (
                <>
                    {rows.length === 0 && <StateBox testId="mcm-yours-empty" icon={<Zap size={20} aria-hidden="true" />} title="No automations yet." body="When someone who manages the server adds one, it shows up here." />}
                    {rows.length > 0 && testing > 0 && <KitNote tone="info">{testing === 1 ? 'One is in Test only, so it changes nothing yet.' : `${testing} are in Test only, so they change nothing yet.`}</KitNote>}
                    {rows.length > 0 && <YoursList readOnly rows={rows} names={names} busy={busy} rowErr={rowErr} a={actions} />}
                </>
            )}

            {ready && view === 'yours' && !showBuilder && !readOnly && (
                <>
                    {rows.length === 0 && (
                        <StateBox testId="mcm-yours-empty" icon={<Zap size={20} aria-hidden="true" />} title="No automations yet." body="Turn on a recipe and it shows up here."
                            action={<span className="mab-empty-actions"><ClButton size="sm" variant="ghost" onClick={() => go('recipes')}>See the recipes</ClButton><ClButton size="sm" variant="ghost" onClick={startBuilder}>Build your own</ClButton></span>} />
                    )}
                    {rows.length > 0 && testing > 0 && <KitNote tone="caution">{testing} {testing === 1 ? 'is' : 'are'} in Test only. Check the Run log, then choose Turn on.</KitNote>}
                    {rows.length > 0 && <div className="mab-listhead"><span className="mcm-count">{used ? `${used.total} of ${used.limit} automations used.` : ''}</span><ClButton size="sm" variant="ghost" disabled={atCap} onClick={startBuilder}><Plus size={13} aria-hidden="true" /> Build your own</ClButton></div>}
                    {rows.length > 0 && <YoursList rows={rows} names={names} busy={busy} rowErr={rowErr} a={actions} />}
                </>
            )}

            {view === 'messages' && canManage && !readOnly && phase !== 'forbidden' && (
                <MessagesPanel server={server} token={token} userId={userId} myPermissions={myPermissions} roles={roles ?? []} channels={channels ?? []} />
            )}

            {ready && view === 'activity' && (
                <RunLog key={presetAutomation ?? 'all'} serverId={serverId} token={token} rows={rows} presetAutomation={presetAutomation} refreshKey={runsKey} onOpenAudit={onOpenAudit} />
            )}

            {newSched && (
                <ClModal open onClose={() => closeNewSched(null)} width={980} label="Write a message to schedule">
                    <div className="mab-newsched" data-testid="mab-new-scheduled">
                        <CardBuilder server={server} token={token} userId={userId} channels={channels ?? []} initial={null} startDraft={blankCard()}
                            onSave={card => {
                                if (!userId) return false;
                                try {
                                    const r = upsertSaved(parseSaved(secureLocalStore.getItem(draftsKey(userId))), card);
                                    if (r.full) return false;
                                    secureLocalStore.setItem(draftsKey(userId), serializeSaved(r.list));
                                    return true;
                                } catch { return false; }
                            }}
                            onClose={() => closeNewSched(null)} onScheduled={id => closeNewSched(id ?? null)} />
                    </div>
                </ClModal>
            )}

            <ClConfirm
                open={confirmDel !== null} danger loading={deleting} onClose={() => setConfirmDel(null)} onConfirm={() => void remove()}
                title={`Delete ${confirmDel?.name ?? 'this automation'}?`} message="It stops running right away. Past runs stay in the run log until they expire." confirmLabel="Delete automation"
            />
        </div>
    );
};

export default AutomationsTab;
