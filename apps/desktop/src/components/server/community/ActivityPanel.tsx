import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { ChevronDown, Trophy } from 'lucide-react';
import { ClButton, ClConfirm, ClMenu, ClMenuItem, ClMenuLabel, ClSelect, ClToggle } from '../../cl';
import { filterOptions, shouldSearch } from '../../cl/menuNav';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { KitNote, SettingRow } from '../kit/ModKit';
import { RowCard, Skeleton } from '../safety/parts';
import { namesFrom, simulateBody, simulateWords, grantableRoles, type AutomationListView, type ChannelLite, type RoleLite, type SimulateResult } from './automationsModel';
import { deviceZone, listTimeZones } from './scheduleModel';
import { ACTIVITY_PRIVACY, activityBody, activitySummary, sectionProblem, type ActivitySettings } from './welcomeModel';
import {
    AT_MAX, AT_MIN, BACKFILL_NOTE, EXCLUDED_MAX, LEVEL_STATUS_WORD, METRIC_OPTIONS, activityLiveWords, createLevelBody, excludedWords, levelDoc, levelModeBody, levelProblem,
    levelSentence, levelStateWords, levelsFromRows, mapActivitySaveError, mapLevelError, metricAmount, parseAt, pruneExcluded, stopCountingMessage, switchOnPatch, toggleExcluded, tzProblem, updateLevelBody,
    type ActivityMetric, type LevelRow,
} from './activityModel';
import type { ServerRef } from './communityParts';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-community.css';
import '../../../styles/mod-activity.css';

/**
 * Activity counters and LEVEL ROLES, for managers (mounted in Welcome & roles). Owns its own saves:
 * `PUT automation-settings/activity` for the counters, and the automations API for the levels (an `activity_threshold`
 * automation that hands out one role). The server keeps counts only; the privacy sentence says exactly that.
 */
export interface ActivityPanelProps {
    server: ServerRef;
    token: string | null;
    roles: RoleLite[];
    channels: ChannelLite[];
    view: ActivitySettings;
    canEdit: boolean;
    /** Called after a save lands, so the page can re-read the settings it holds. */
    onChanged: () => void;
}

type LevelsPhase = 'idle' | 'loading' | 'ready' | 'error' | 'pending';

/** A pill that opens a checkbox list of channels (several picks, searchable). */
const ChannelPicker: React.FC<{ channels: ChannelLite[]; value: string[]; onChange: (ids: string[]) => void; disabled?: boolean }> = ({ channels, value, onChange, disabled }) => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const trigger = useRef<HTMLButtonElement>(null);
    const byId = new Map(channels.map(c => [c.channel_id.toLowerCase(), c.name]));
    const shown = filterOptions(channels.map(c => ({ value: c.channel_id, label: `#${c.name}` })), query);
    const text = value.length === 0 ? 'No channels' : value.length <= 2 ? value.map(id => `#${byId.get(id.toLowerCase()) ?? 'deleted'}`).join(', ') : `${value.length} channels`;
    return (
        <>
            <button ref={trigger} type="button" className={`mk-pill${value.length ? ' is-active' : ''}${open ? ' is-open' : ''}`} disabled={disabled}
                aria-haspopup="dialog" aria-expanded={open} aria-label={`Channels that do not count: ${text}`} data-testid="mca-excluded" onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-text">{text}</span>
                <ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={trigger} role="dialog" label="Channels that do not count" contentWidth={280}>
                <div className="mk-scroll">
                    <ClMenuLabel>Channels that do not count</ClMenuLabel>
                    {shouldSearch(channels.length) && (
                        <div className="mk-search"><input data-mk-item="" value={query} onChange={e => setQuery(e.target.value)} placeholder="Find a channel" aria-label="Find a channel" /></div>
                    )}
                    {channels.length === 0 && <div className="mca-pick-empty" role="status">This server has no text channels yet.</div>}
                    {channels.length > 0 && shown.length === 0 && <div className="mca-pick-empty" role="status">No channel matches.</div>}
                    {shown.map(o => (
                        <ClMenuItem key={o.value} role="menuitemcheckbox" check="box" checked={value.includes(o.value)} onSelect={() => onChange(toggleExcluded(value, o.value))}>{o.label}</ClMenuItem>
                    ))}
                </div>
                <div className="mk-menu-foot"><span className="mcm-foot-note">Up to {EXCLUDED_MAX}.</span><button type="button" className="mk-link is-strong" data-mk-item="" onClick={() => setOpen(false)}>Done</button></div>
            </ClMenu>
        </>
    );
};

interface Draft { metric: ActivityMetric; atText: string; role_id: string }
const BLANK: Draft = { metric: 'messages', atText: '', role_id: '' };

export const ActivityPanel: React.FC<ActivityPanelProps> = ({ server, token, roles, channels, view, canEdit, onChanged }) => {
    const toast = useToast();
    const serverId = server.server_id;
    const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
    const names = useMemo(() => namesFrom(roles, channels), [roles, channels]);
    const pickable = useMemo(() => grantableRoles(roles), [roles]);
    const textChannels = useMemo(() => channels.filter(c => c.kind === 'text'), [channels]);
    const zones = useMemo(() => listTimeZones(view.tz), [view.tz]);

    const [local, setLocal] = useState<ActivitySettings>(view);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keep the editor in step with what the page holds
    useEffect(() => { setLocal(view); }, [view]);
    const [saving, setSaving] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const [confirmOn, setConfirmOn] = useState(false);
    // Switching counting OFF deletes every member's totals for good: ask first, and say how many members that is (null = still counting them).
    const [confirmOff, setConfirmOff] = useState<{ members: number | null } | null>(null);
    const askStop = () => {
        setConfirmOff({ members: null });
        if (!token) return;
        void axios.get<{ members_with_totals?: number }>(apiUrl`/servers/${serverId}/activity/totals`, { headers })
            .then(r => setConfirmOff(cur => (cur ? { members: typeof r.data?.members_with_totals === 'number' ? r.data.members_with_totals : null } : cur)))
            .catch(() => undefined); // the sentence then says "every member's totals"
    };

    const save = async (patch: Partial<ActivitySettings>, confirmDeleteTotals = false): Promise<boolean> => {
        if (saving || !canEdit) return false;
        const body = { ...activityBody(local, patch), ...(confirmDeleteTotals ? { confirm_delete_totals: true } : {}) };
        const problem = sectionProblem('activity', body.value);
        if (problem) { setErr(problem); return false; }
        setSaving(true); setErr(null);
        try {
            const r = await axios.put<{ activity?: ActivitySettings }>(apiUrl`/servers/${serverId}/automation-settings/activity`, body, { headers });
            const next = { ...body.value, ...(r.data?.activity ?? {}) };
            setLocal(next);
            toast.push({ kind: 'success', message: `Activity saved. ${activitySummary(next)}` });
            onChanged();
            return true;
        } catch (e) {
            setErr(mapActivitySaveError(e).message);
            onChanged(); // show what the server really holds
            return false;
        } finally { setSaving(false); }
    };

    // ── Levels ──────────────────────────────────────────────────────────────────────────────────────
    const [phase, setPhase] = useState<LevelsPhase>('idle');
    const [levels, setLevels] = useState<LevelRow[]>([]);
    const [atCap, setAtCap] = useState(false);
    const loadLevels = useCallback(async () => {
        if (!token || !canEdit || !local.enabled) return;
        setPhase(p => (p === 'ready' ? p : 'loading'));
        try {
            const r = await axios.get<AutomationListView>(apiUrl`/servers/${serverId}/automations`, { headers });
            if (r.data?.pending_migration) { setPhase('pending'); return; }
            const rows = Array.isArray(r.data?.automations) ? r.data.automations : [];
            setLevels(levelsFromRows(rows));
            setAtCap(!!r.data?.limits && !!r.data?.used && r.data.used.total >= r.data.limits.automations);
            setPhase('ready');
        } catch { setPhase('error'); }
    }, [token, canEdit, local.enabled, serverId, headers]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read when counting is on / server changes
    useEffect(() => { void loadLevels(); }, [loadLevels]);

    const [draft, setDraft] = useState<Draft | null>(null);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [touched, setTouched] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    const [levelErr, setLevelErr] = useState<string | null>(null);
    const [sim, setSim] = useState<{ ok: boolean; lines: string[] } | null>(null);
    const [simBusy, setSimBusy] = useState(false);
    const [delLevel, setDelLevel] = useState<LevelRow | null>(null);

    const parsedAt = draft ? parseAt(draft.atText) : null;
    const draftProblem = draft
        ? (parsedAt === null ? `Enter a whole number from ${AT_MIN} to ${AT_MAX.toLocaleString('en-US')}.` : levelProblem({ metric: draft.metric, at: parsedAt, role_id: draft.role_id }, { roles, existing: levels, ignoreId: editingId ?? undefined, atCap }))
        : null;

    const openNew = () => { setDraft(BLANK); setEditingId(null); setTouched(false); setSim(null); setLevelErr(null); };
    const openEdit = (l: LevelRow) => { setDraft({ metric: l.metric, atText: String(l.at), role_id: l.role_id }); setEditingId(l.id); setTouched(false); setSim(null); setLevelErr(null); };
    const closeForm = () => { setDraft(null); setEditingId(null); setSim(null); setLevelErr(null); };

    const submitLevel = async () => {
        if (!draft || busy) return;
        setTouched(true);
        if (draftProblem || parsedAt === null) return;
        const d = { metric: draft.metric, at: parsedAt, role_id: draft.role_id };
        setBusy('form'); setLevelErr(null);
        try {
            if (editingId) {
                const row = levels.find(l => l.id === editingId);
                if (!row) { closeForm(); return; }
                await axios.put(apiUrl`/servers/${serverId}/automations/${editingId}`, updateLevelBody(row, d), { headers });
                toast.push({ kind: 'success', message: `Saved the level at ${metricAmount(d.metric, d.at)}.` });
            } else {
                await axios.post(apiUrl`/servers/${serverId}/automations`, createLevelBody(d), { headers });
                toast.push({ kind: 'success', message: `Added a level at ${metricAmount(d.metric, d.at)} as Test only. Turn it on when you are ready.` });
            }
            closeForm();
            await loadLevels();
        } catch (e) {
            const m = mapLevelError(e);
            setLevelErr(m.message);
            if (m.kind === 'stale' || m.kind === 'not_found') await loadLevels();
        } finally { setBusy(null); }
    };

    const checkWho = async () => {
        if (!draft || simBusy || parsedAt === null || draftProblem) { setTouched(true); return; }
        setSimBusy(true); setSim(null);
        try {
            const r = await axios.post<SimulateResult>(apiUrl`/servers/${serverId}/automations/simulate`, simulateBody(levelDoc({ metric: draft.metric, at: parsedAt, role_id: draft.role_id })), { headers });
            setSim(simulateWords(r.data ?? {}));
        } catch (e) { setSim({ ok: false, lines: [mapLevelError(e).message] }); }
        finally { setSimBusy(false); }
    };

    const setMode = async (l: LevelRow, mode: 'on' | 'test') => {
        if (busy) return;
        setBusy(l.id); setLevelErr(null);
        try {
            await axios.put(apiUrl`/servers/${serverId}/automations/${l.id}`, levelModeBody(l, mode), { headers });
            toast.push({ kind: 'success', message: mode === 'on' ? `The level at ${metricAmount(l.metric, l.at)} is on. Members who already have enough get ${names.role(l.role_id)} within a few minutes.` : `The level at ${metricAmount(l.metric, l.at)} is back to Test only.` });
            await loadLevels();
        } catch (e) { setLevelErr(mapLevelError(e).message); await loadLevels(); }
        finally { setBusy(null); }
    };

    const removeLevel = async () => {
        const l = delLevel;
        if (!l || busy) return;
        setBusy(l.id); setLevelErr(null);
        try {
            await axios.delete(apiUrl`/servers/${serverId}/automations/${l.id}`, { headers });
            toast.push({ kind: 'success', message: `Deleted the level at ${metricAmount(l.metric, l.at)}. Roles members already got stay as they are.` });
            setDelLevel(null);
            await loadLevels();
        } catch (e) { setLevelErr(mapLevelError(e).message); setDelLevel(null); await loadLevels(); }
        finally { setBusy(null); }
    };

    const roleOptions = [{ value: '', label: 'Pick a role' }, ...pickable.map(r => ({ value: r.role_id, label: r.name }))];
    const tzOptions = zones.map(z => ({ value: z, label: z }));
    const tzErr = tzProblem(local.tz, zones);
    const channelIds = textChannels.map(c => c.channel_id);
    const excluded = pruneExcluded(local.excluded_channel_ids, channelIds);

    return (
        <div className="mca" data-testid="mca-panel">
            <RowCard testId="mca-settings" hint={activityLiveWords(local, levels)}>
                <SettingRow label="Count activity" hint="Totals per member that you can use, for example, to give a role." changed={local.enabled}>
                    <ClToggle checked={local.enabled} disabled={!canEdit || saving} aria-label="Count activity"
                        onChange={v => { if (v) setConfirmOn(true); else askStop(); }} />
                </SettingRow>
                {local.enabled && (
                    <>
                        <SettingRow label="Leaderboard" hint="Members can open a leaderboard of the most active people. Off by default." changed={local.leaderboard}>
                            <ClToggle checked={local.leaderboard} disabled={!canEdit || saving} aria-label="Leaderboard" onChange={v => void save({ leaderboard: v })} />
                        </SettingRow>
                        <SettingRow label="Time zone for an active day" hint="A day counts as active between midnight and midnight here." wide>
                            <ClSelect<string> ariaLabel="Time zone for an active day" value={local.tz} options={tzOptions} disabled={!canEdit || saving}
                                search={{ filter: (opts, q) => opts.filter(o => o.value.toLowerCase().includes(q.trim().toLowerCase())), placeholder: 'Find a time zone', ariaLabel: 'Find a time zone' }}
                                onChange={v => { if (v !== local.tz) void save({ tz: v }); }} />
                            {tzErr && <p className="mca-err" role="alert">{tzErr}</p>}
                        </SettingRow>
                        <SettingRow label="Channels that do not count" hint={excludedWords(excluded, names.channel)} wide changed={excluded.length > 0}>
                            <ChannelPicker channels={textChannels} value={excluded} disabled={!canEdit || saving} onChange={ids => void save({ excluded_channel_ids: ids })} />
                        </SettingRow>
                    </>
                )}
                {err && <p className="mca-err" role="alert" data-testid="mca-error">{err}</p>}
            </RowCard>
            <KitNote tone="info"><span data-testid="mca-privacy">{ACTIVITY_PRIVACY}</span></KitNote>

            {local.enabled && canEdit && (
                <>
                    <h4 className="mca-sub">Level roles</h4>
                    <p className="mca-hint">Give a role when someone reaches a number. {BACKFILL_NOTE}</p>
                    {phase === 'loading' && <Skeleton rows={2} label="Loading levels" />}
                    {phase === 'error' && <KitNote tone="blocked" action={<button type="button" className="mk-link is-strong" onClick={() => void loadLevels()}>Retry</button>}><span role="alert" data-testid="mca-levels-error">Level roles did not load.</span></KitNote>}
                    {phase === 'pending' && <p className="mca-hint" data-testid="mca-levels-pending">Automations aren't switched on for this server yet, so level roles can't be set up.</p>}
                    {phase === 'ready' && levels.length === 0 && !draft && (
                        <div className="mcm-state is-slim" data-testid="mca-levels-empty"><Trophy size={18} aria-hidden="true" /><p>No level roles yet.</p><span>For example: at 200 messages, give the Regular role.</span></div>
                    )}
                    {phase === 'ready' && levels.length > 0 && (
                        <ul className="mca-levels" aria-label="Level roles" data-testid="mca-levels">
                            {levels.map(l => (
                                <li key={l.id} className="mca-level" data-testid="mca-level">
                                    <div className="mca-level-main">
                                        <div className="mca-level-top">
                                            <strong className="mca-level-name">{levelSentence(l, names.role)}</strong>
                                            <span className={`mk-tag ${l.status === 'live' ? 'is-on' : l.status === 'test' || l.status === 'paused' ? 'is-test' : 'is-off'}`}>{LEVEL_STATUS_WORD[l.status]}</span>
                                        </div>
                                        <div className="mca-level-state">{levelStateWords(l)}</div>
                                    </div>
                                    <div className="mca-level-ctl">
                                        {l.status === 'test' && <ClButton size="sm" variant="primary" loading={busy === l.id} disabled={busy !== null} onClick={() => void setMode(l, 'on')}>Turn on</ClButton>}
                                        {l.status === 'live' && <button type="button" className="mk-link" disabled={busy !== null} onClick={() => void setMode(l, 'test')}>Back to test only</button>}
                                        <button type="button" className="mk-link" disabled={busy !== null} aria-label={`Change the level at ${metricAmount(l.metric, l.at)}`} onClick={() => openEdit(l)}>Change</button>
                                        <button type="button" className="mk-link" disabled={busy !== null} aria-label={`Delete the level at ${metricAmount(l.metric, l.at)}`} onClick={() => setDelLevel(l)}>Delete</button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                    {levelErr && !draft && <p className="mca-err" role="alert" data-testid="mca-level-error">{levelErr}</p>}

                    {phase === 'ready' && !draft && <div><ClButton size="sm" variant="ghost" onClick={openNew} disabled={busy !== null}>Add a level</ClButton></div>}
                    {phase === 'ready' && draft && (
                        <form className="mca-form" data-testid="mca-form" aria-label={editingId ? 'Change a level' : 'Add a level'} onSubmit={e => { e.preventDefault(); void submitLevel(); }}>
                            <div className="mca-form-line">
                                {/* Each word stays with its control: "At" with the number and what it counts, "give" with the role, so a narrow pane breaks between the two halves, never between a word and its box. */}
                                <span className="mca-pair">
                                    <span className="mca-word">At</span>
                                    <input className="mca-at" inputMode="numeric" aria-label="How many" aria-invalid={touched && !!draftProblem && parsedAt === null} value={draft.atText} placeholder="200" autoFocus
                                        onChange={e => { setDraft({ ...draft, atText: e.target.value }); setSim(null); }} />
                                    <ClSelect<ActivityMetric> ariaLabel="What to count" value={draft.metric} options={METRIC_OPTIONS.map(o => ({ value: o.value, label: o.label }))} onChange={m => { setDraft({ ...draft, metric: m }); setSim(null); }} />
                                </span>
                                <span className="mca-pair">
                                    <span className="mca-word">give</span>
                                    <ClSelect<string> ariaLabel="Role to give" value={draft.role_id} options={roleOptions} onChange={r => { setDraft({ ...draft, role_id: r }); setSim(null); }} />
                                </span>
                            </div>
                            <p className="mca-hint">New levels start as Test only: they record who would get the role and change nothing until you turn them on. Powerful roles are never offered.</p>
                            {sim && <p className={`mca-sim${sim.ok ? '' : ' is-bad'}`} role="status" data-testid="mca-sim">{sim.lines.join(' ')}</p>}
                            <div className="mca-form-foot">
                                {(touched && draftProblem) ? <span className="mca-err" role="alert" data-testid="mca-form-error">{draftProblem}</span> : levelErr ? <span className="mca-err" role="alert" data-testid="mca-form-error">{levelErr}</span> : null}
                                <button type="button" className="mk-link" onClick={closeForm}>Cancel</button>
                                {!editingId && <ClButton size="sm" variant="ghost" type="button" loading={simBusy} disabled={busy !== null} onClick={() => void checkWho()}>See who would get it</ClButton>}
                                <ClButton size="sm" variant="primary" type="submit" loading={busy === 'form'} disabled={busy !== null}>{editingId ? 'Save level' : 'Add level'}</ClButton>
                            </div>
                        </form>
                    )}
                </>
            )}

            <ClConfirm
                open={confirmOn} loading={saving} onClose={() => setConfirmOn(false)}
                onConfirm={() => { void save(switchOnPatch(local, deviceZone())).then(() => setConfirmOn(false)); }}
                title="Start counting activity?" confirmLabel="Start counting"
                message={`Members get a one-time notice. ${ACTIVITY_PRIVACY}`}
            />
            <ClConfirm
                open={confirmOff !== null} danger loading={saving} onClose={() => setConfirmOff(null)}
                onConfirm={() => { void save({ enabled: false }, true).then(() => setConfirmOff(null)); }}
                title="Stop counting activity?" confirmLabel="Delete totals and stop" cancelLabel="Keep counting"
                message={stopCountingMessage(confirmOff?.members ?? null)}
            />
            <ClConfirm
                open={delLevel !== null} danger loading={busy !== null && busy === delLevel?.id} onClose={() => setDelLevel(null)} onConfirm={() => void removeLevel()}
                title={delLevel ? `Delete the level at ${metricAmount(delLevel.metric, delLevel.at)}?` : 'Delete this level?'} confirmLabel="Delete level"
                message="Nobody new gets the role from it. Roles members already got stay as they are."
            />
        </div>
    );
};

export default ActivityPanel;
