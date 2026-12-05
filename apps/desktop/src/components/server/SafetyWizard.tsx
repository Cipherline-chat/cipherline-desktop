import { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { ClModal, ClButton, ClInput, ClSelect } from '../cl';
import { DialogHeader, DialogBody, DialogFooter, DialogError } from '../dialog/DialogFrame';
import { apiUrl } from '../../utils/apiPath';
import {
    LEVEL_COPY, SERVER_KINDS, STARTER_RULES, RULES_MAX, RULE_TITLE_MAX, accountAgeOptions,
    buildSetupBody, joinSummary, type ProtectionLevel, type SafetyRule, type SafetyView, type WizardAnswers,
} from '../../utils/safety';
import {
    STEP_COPY, WIZARD_STEPS, buildModLogChannelBody, buildModLogPut, buildModeratorRoleBody, canAdvance, modLogAudience, stepIndex,
    type ModsChoice, type WizardExtras, type WizardStepId,
} from './safety/safetyLogic';
import { RadioCards } from './safety/parts';
import { errText } from './safety/useSafety';

/**
 * The Safety setup wizard (SPEC 5.11, decision UX-4): radio cards per step with a step rail, "Skip for now" (quiet, left), Back, Next /
 * Finish (primary, right). Steps: kind of server, who can join, rules, WHO ARE YOUR MODS (offer a Moderator role), MAKE A PRIVATE
 * #MOD-LOG, done. Shown right after "Create server" and from Safety -> "Run safety setup" (and, at the mod-log step, from the checklist).
 *
 * Nothing is saved until Finish. Finish runs in order: create the Moderator role (if chosen), create the private #mod-log (if chosen),
 * POST safety/setup, PUT the mod-log channel id. The role and channel ids are remembered, so a failure part-way keeps every choice,
 * says what went wrong inline, and a retry never makes a second role or channel. A Moderator role is never granted Administrator.
 * "Skip for now" records that the wizard was seen and changes nothing else.
 */
interface Props {
    serverId: string;
    serverName: string;
    token: string | null;
    /** The server's current view when known (re-run from Safety). Fetched if absent. */
    initial?: SafetyView | null;
    /** Open on this step (a deep link from the checklist). */
    startAt?: WizardStepId;
    onClose: () => void;
    /** Called after a successful save or skip with the fresh view. */
    onDone?: (view: SafetyView | null) => void;
}

interface RoleRow { role_id: string; name: string; is_everyone?: boolean }

export function SafetyWizard({ serverId, serverName, token, initial, startAt, onClose, onDone }: Props) {
    const [step, setStep] = useState<number>(startAt ? stepIndex(startAt) : 0);
    const [answers, setAnswers] = useState<WizardAnswers>({ kind: null, level: null, requireApproval: null, minAgeHours: null, rules: [] });
    const [extras, setExtras] = useState<WizardExtras>({ mods: null, existingRoleId: null, modlog: null });
    const [presets, setPresets] = useState<SafetyView['presets'] | null>(initial?.presets ?? null);
    const [roles, setRoles] = useState<RoleRow[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [warning, setWarning] = useState<string | null>(null);
    const [draftRule, setDraftRule] = useState('');
    const bodyRef = useRef<HTMLDivElement>(null);
    const created = useRef<{ roleId: string | null; channelId: string | null; setupDone: boolean }>({ roleId: null, channelId: null, setupDone: false });
    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);
    const id: WizardStepId = WIZARD_STEPS[step].id;

    // The presets come from the API so the summary is never a hard-coded guess.
    useEffect(() => {
        if (presets || !token) return;
        let live = true;
        axios.get(apiUrl`/servers/${serverId}/safety`, auth)
            .then(r => { if (live) setPresets((r.data as SafetyView).presets); })
            .catch(() => { /* the wizard still works; the summary falls back to the level wording */ });
        return () => { live = false; };
    }, [presets, serverId, token, auth]);

    const loadRoles = async (): Promise<RoleRow[]> => {
        if (roles) return roles;
        const r = await axios.get(apiUrl`/servers/${serverId}/roles`, auth);
        const rows = (Array.isArray(r.data) ? r.data : []) as RoleRow[];
        setRoles(rows);
        return rows;
    };
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- loadRoles sets state only after the request resolves; this is a read-on-step-open
        if ((id === 'mods' || id === 'modlog') && !roles && token) void loadRoles().catch(() => { /* the picker says so; creating still works */ });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- load once when a role-aware step opens
    }, [id]);

    const kindLevel = SERVER_KINDS.find(k => k.id === answers.kind)?.level;
    const level: ProtectionLevel = answers.level ?? kindLevel ?? initial?.level ?? 'balanced';
    const touched = !!(answers.kind || answers.level || answers.requireApproval !== null || answers.minAgeHours !== null || answers.rules.length);
    const preset = presets?.[level] ?? null;
    const age = answers.minAgeHours ?? preset?.join.min_account_age_hours ?? 0;
    const approval = answers.requireApproval ?? preset?.join.approval === 'always';

    const summary = useMemo(() => {
        if (!preset) return LEVEL_COPY[level].tagline;
        const s = structuredClone(preset);
        s.join.min_account_age_hours = age;
        if (approval) s.join.approval = 'always';
        return `${LEVEL_COPY[level].label}: ${joinSummary(s)}.`;
    }, [preset, level, age, approval]);

    const skip = async () => {
        if (!token || busy) return;
        setBusy(true); setError(null);
        try {
            const res = await axios.post(apiUrl`/servers/${serverId}/safety/setup`, { skipped: true }, auth);
            onDone?.(res.data as SafetyView);
            onClose();
        } catch (e) { setError(errText(e, 'Could not save. Check your connection and retry.')); } finally { setBusy(false); }
    };

    const finish = async () => {
        if (!token || busy) return;
        setBusy(true); setError(null); setWarning(null);
        const c = created.current;
        try {
            // 1. The Moderator role. Remembered, so a retry reuses it.
            let modRoleId: string | null = extras.mods === 'existing' ? extras.existingRoleId : c.roleId;
            if (extras.mods === 'create' && !c.roleId) {
                const r = await axios.post(apiUrl`/servers/${serverId}/roles`, buildModeratorRoleBody(), auth);
                c.roleId = (r.data as { role_id?: string })?.role_id ?? null;
                modRoleId = c.roleId;
            }
            // 2. The private #mod-log, created WITH its permission overrides so it is never visible half-restricted.
            if (extras.modlog === 'create' && !c.channelId) {
                const everyone = (await loadRoles().catch(() => [] as RoleRow[])).find(r => r.is_everyone)?.role_id ?? null;
                const ch = await axios.post(apiUrl`/servers/${serverId}/channels`, buildModLogChannelBody(everyone, modRoleId), auth);
                c.channelId = (ch.data as { channel_id?: string })?.channel_id ?? null;
            }
            // 3. The setup answers (skipped on a deep-link re-run that changed none of them).
            let view: SafetyView | null = null;
            if (!c.setupDone && (touched || !initial?.wizard_completed)) {
                const res = await axios.post(apiUrl`/servers/${serverId}/safety/setup`, buildSetupBody({ ...answers, level: answers.level ?? kindLevel ?? null }), auth);
                view = res.data as SafetyView;
            }
            c.setupDone = true;
            // 4. Point the server's mod log at the new channel and show what the API says about it.
            if (c.channelId) {
                const res = await axios.put(apiUrl`/servers/${serverId}/safety`, buildModLogPut(c.channelId), auth);
                view = res.data as SafetyView;
                const w = view.mod?.warnings ?? [];
                if (w.includes('MOD_LOG_CHANNEL_VISIBLE_TO_ALL')) {
                    setWarning('Every member can see #mod-log, so it is not private. Open the channel’s permissions and remove View for @everyone.');
                    onDone?.(view); setBusy(false); setStep(WIZARD_STEPS.length - 1);
                    return;
                }
            }
            onDone?.(view);
            onClose();
        } catch (e) {
            setError(errText(e, 'Could not save. Check your connection and retry.'));
        } finally { setBusy(false); }
    };

    const next = () => { setError(null); if (step < WIZARD_STEPS.length - 1) setStep(step + 1); };
    const back = () => { setError(null); if (step > 0) setStep(step - 1); };
    const last = step === WIZARD_STEPS.length - 1;

    const onKeyDown = (e: React.KeyboardEvent) => {
        const t = e.target as HTMLElement;
        if (e.key === 'Enter' && !busy && t.tagName !== 'INPUT' && t.tagName !== 'BUTTON' && t.tagName !== 'TEXTAREA') {
            e.preventDefault();
            if (!last && canAdvance(id, extras)) next(); else if (last) void finish();
        }
    };

    const addRule = (r: SafetyRule) => setAnswers(a => (a.rules.length >= RULES_MAX || a.rules.some(x => x.title === r.title) ? a : { ...a, rules: [...a.rules, r] }));
    const copy = STEP_COPY[id];
    const subtitle = id === 'done' ? summary : copy.subtitle;
    const roleOptions = (roles ?? []).filter(r => !r.is_everyone).map(r => ({ value: r.role_id, label: r.name }));

    return (
        <ClModal open onClose={() => { if (!busy) onClose(); }} width={600} label={`Safety setup for ${serverName}`} cardClassName="dlg-card">
            <DialogHeader icon={<ShieldCheck size={18} />} title={copy.title} subtitle={subtitle} />
            <DialogBody>
                <div ref={bodyRef} onKeyDown={onKeyDown} className="space-y-3" data-testid={`safety-wizard-step-${step}`}>
                    <ol className="ms-rail" aria-label={`Step ${step + 1} of ${WIZARD_STEPS.length}`}>
                        {WIZARD_STEPS.map((s, i) => <li key={s.id} className={i === step ? 'is-now' : i < step ? 'is-past' : ''} aria-current={i === step ? 'step' : undefined}><span className="ms-rail-dot" /><span className="ms-rail-label">{s.label}</span></li>)}
                    </ol>

                    {id === 'kind' && (
                        <RadioCards label="What kind of server is this?" columns={3} value={answers.kind}
                            onChange={k => setAnswers(a => ({ ...a, kind: k, level: null, requireApproval: null, minAgeHours: null }))}
                            options={SERVER_KINDS.map(k => ({ value: k.id, title: k.label, body: k.blurb, tag: `Suggests ${LEVEL_COPY[k.level].label}` }))} />
                    )}

                    {id === 'join' && (
                        <div className="space-y-3">
                            <RadioCards label="How do people join?" columns={2} value={approval ? 'approve' : 'link'}
                                onChange={v => setAnswers(a => ({ ...a, requireApproval: v === 'approve' }))}
                                options={[{ value: 'link', title: 'Anyone with an invite link', body: 'Fast and friendly. The checks below still apply.' }, { value: 'approve', title: 'I approve each person', body: 'People wait in the Moderation inbox until you let them in.' }]} />
                            <div className="ms-wiz-row">
                                <div className="ms-wiz-row-text">
                                    <span className="ms-wiz-row-label" id="wiz-age-l">Account age</span>
                                    <span className="ms-wiz-row-hint">How old someone’s Cipherline account must be before they can join. Throwaway accounts made for a raid are usually minutes old.</span>
                                </div>
                                <ClSelect<string> value={String(age)} onChange={v => setAnswers(a => ({ ...a, minAgeHours: Number(v) }))} options={accountAgeOptions(age)} ariaLabel="Account age: how old an account must be to join" style={{ width: 210 }} />
                            </div>
                            <p className="text-xs text-cl-faint">{approval ? 'Everyone waits for you, so a new account just waits like anyone else.' : age > 0 ? (preset?.join.approval === 'failing_gate' ? 'Newer accounts wait in the Moderation inbox for a moderator to let them in.' : 'Newer accounts are turned away with a message that says when they can try again.') : 'Every account can join straight away.'}</p>
                        </div>
                    )}

                    {id === 'rules' && (
                        <div className="space-y-3">
                            <div className="flex flex-wrap gap-2" aria-label="Starter rules">
                                {STARTER_RULES.map(r => {
                                    const on = answers.rules.some(x => x.title === r.title);
                                    return (
                                        <button key={r.title} type="button" aria-pressed={on} className={`ms-pill${on ? ' is-done' : ''}`}
                                            onClick={() => setAnswers(a => ({ ...a, rules: on ? a.rules.filter(x => x.title !== r.title) : [...a.rules, r].slice(0, RULES_MAX) }))}>{r.title}</button>
                                    );
                                })}
                            </div>
                            <div className="flex gap-2">
                                <ClInput aria-label="Write your own rule" placeholder="Write your own rule" value={draftRule} maxLength={RULE_TITLE_MAX} onChange={e => setDraftRule(e.target.value)} style={{ flex: 1 }}
                                    onKeyDown={e => { if (e.key === 'Enter' && draftRule.trim()) { e.preventDefault(); addRule({ title: draftRule.trim() }); setDraftRule(''); } }} />
                                <ClButton size="sm" variant="ghost" disabled={!draftRule.trim()} onClick={() => { addRule({ title: draftRule.trim() }); setDraftRule(''); }}><Plus size={14} /> Add</ClButton>
                            </div>
                            {answers.rules.length > 0 && (
                                <ol className="space-y-1.5" aria-label="Your rules">
                                    {answers.rules.map((r, i) => (
                                        <li key={r.title} className="flex items-center gap-2 text-sm text-cl-text">
                                            <span className="text-cl-faint w-5 text-right">{i + 1}.</span><span className="flex-1 break-words">{r.title}</span>
                                            <ClButton size="sm" variant="ghost" aria-label={`Remove rule: ${r.title}`} onClick={() => setAnswers(a => ({ ...a, rules: a.rules.filter(x => x.title !== r.title) }))}><Trash2 size={13} /></ClButton>
                                        </li>
                                    ))}
                                </ol>
                            )}
                            <p className="text-xs text-cl-faint">Rules are readable by the server, like its name. Don’t put anything private in them.</p>
                        </div>
                    )}

                    {id === 'mods' && (
                        <div className="space-y-3">
                            <RadioCards<ModsChoice> label="Who are your mods?" columns={3} value={extras.mods}
                                onChange={m => setExtras(x => ({ ...x, mods: m, existingRoleId: m === 'existing' ? x.existingRoleId : null }))}
                                options={[
                                    { value: 'create', title: 'Make a Moderator role', body: 'Kick, time out, delete messages, read the audit log, and mute, move or disconnect people in calls. Never Administrator.', tag: 'Recommended' },
                                    { value: 'existing', title: 'I already have one', body: 'Pick it, and the mod-log will be visible to it.' },
                                    { value: 'none', title: 'No mods yet', body: 'Just you for now. Add some any time in Roles.' },
                                ]} />
                            {extras.mods === 'existing' && (
                                <div className="flex items-center justify-between gap-3">
                                    <span className="text-sm text-cl-text">Moderator role</span>
                                    <ClSelect<string> value={extras.existingRoleId ?? ''} ariaLabel="Moderator role" style={{ width: 220 }}
                                        options={[{ value: '', label: roles ? 'Choose a role…' : 'Loading roles…' }, ...roleOptions]} onChange={v => setExtras(x => ({ ...x, existingRoleId: v || null }))} />
                                </div>
                            )}
                            <p className="text-xs text-cl-faint">You give the role to people yourself, in Roles. Nobody is promoted automatically.</p>
                        </div>
                    )}

                    {id === 'modlog' && (
                        <div className="space-y-3">
                            <RadioCards<'create' | 'skip'> label="Make a private #mod-log?" columns={2} value={extras.modlog}
                                onChange={m => setExtras(x => ({ ...x, modlog: m }))}
                                options={[
                                    { value: 'create', title: 'Yes, make #mod-log', body: modLogAudience(extras), tag: 'Recommended' },
                                    { value: 'skip', title: 'Not now', body: 'You can set a mod-log channel up later.' },
                                ]} />
                            <p className="text-xs text-cl-faint">The server writes one line per moderation event (who warned, timed out or banned whom). It never writes message text.</p>
                        </div>
                    )}

                    {id === 'done' && (
                        <div className="space-y-2 text-sm text-cl-text">
                            <p><strong>{LEVEL_COPY[level].label}</strong> protection · {answers.rules.length} rule{answers.rules.length === 1 ? '' : 's'}{extras.mods === 'create' ? ' · a Moderator role' : ''}{extras.modlog === 'create' ? ' · a private #mod-log' : ''}</p>
                            <ul className="list-disc pl-5 text-cl-faint text-xs space-y-1">{LEVEL_COPY[level].bullets.map(b => <li key={b}>{b}</li>)}</ul>
                            <p className="text-xs text-cl-faint">Safety shows what is left to finish. You can change any of this there.</p>
                            {warning && <DialogError>{warning}</DialogError>}
                        </div>
                    )}

                    {error && (
                        <DialogError>
                            {error}{' '}
                            {last && <button type="button" className="underline" onClick={() => void finish()} disabled={busy}>Retry</button>}
                        </DialogError>
                    )}
                </div>
            </DialogBody>
            <DialogFooter hint={warning ? undefined : <button type="button" className="underline text-cl-faint" onClick={() => void skip()} disabled={busy}>Skip for now</button>}>
                {step > 0 && !warning && <ClButton variant="ghost" size="sm" onClick={back} disabled={busy}>Back</ClButton>}
                {warning
                    ? <ClButton size="sm" onClick={onClose}>Done</ClButton>
                    : !last
                        ? <ClButton size="sm" onClick={next} disabled={busy || !canAdvance(id, extras)}>Next</ClButton>
                        : <ClButton size="sm" onClick={() => void finish()} disabled={busy || !token}>{busy ? 'Saving…' : 'Finish'}</ClButton>}
            </DialogFooter>
        </ClModal>
    );
}
