import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Play } from 'lucide-react';
import { AUTOMATION_LIMITS, conditionLeaves, storedForm, type AnyAutomationDoc, type AutomationCategory, type AutomationDocV2 } from '@cipherline/shared';
import { ClButton, ClConfirm, ClInput, ClSegment, ClSelect, ClToggle } from '../../../cl';
import { KitNote } from '../../kit/ModKit';
import {
    CATEGORY_OPTIONS, CONTENT_TRIGGER_NOTE, browserZone, checkDoc, estimateSections, isDirty, isLiveCode, localNextRuns, newTrigger, optionLabel, setField,
    triggerKindChoices, triggerOptionsFor, TEST_ONLY_NOTE_VIEW_ONLY, type Problem,
} from '../automationBuilderModel';
import { VIEW_ONLY_NOTE, formatRunTime, mapAutomationError } from '../automationsModel';
import {
    addTrigger, anchorsOf, builderDoc, canAddTrigger, checkTriggerFirst, distinctKinds, ifPaths, liveMap, placeProblems, removeTrigger, replaceTrigger, setAt, wrapInIf,
} from '../automationTree';
import { ProblemLine, StepBlock } from './StepBlock';
import { ConditionGroup, StepList, type Kit } from './BuilderTree';
import { TryPanel } from './TryPanel';
import { useUnsavedReport } from '../../../../hooks/useUnsavedChangesGuard';
import { SimulatePanel } from './SimulatePanel';
import type { BuilderCtx, BuilderHandlers, SimState } from './types';

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex="0"]';
type Confirm = { title: string; message: string; confirmLabel: string; run: () => void };

/**
 * "Build your own" (SPEC 5.14), v2 (2026-12-03): When (any of up to five triggers) / Only if (All or Any, "doesn't", one level of groups) /
 * Then (steps, and Ifs with an Otherwise, one If inside another at most). A new one starts as Test only; the sentence at the top says what it
 * does in words; problems about a choice just made show at once and the rest wait for Save or Simulate; Simulate and "Try it on a member"
 * write nothing; the raw document is a read-only fold at the bottom. What is sent is `storedForm`: v1 when the automation is simple, so an
 * older API and the phones still read it. The page owns saving (create vs edit, stale versions).
 */
export const AutomationBuilder: React.FC<BuilderHandlers & {
    initial: AnyAutomationDoc; isNew: boolean; ctx: BuilderCtx; onClose: () => void;
    /** A developer aid: the stored JSON as a read-only fold. Off for owners (nobody needs it to build one). */
    showRawDocument?: boolean;
    /**
     * A moderator's view (owner decision, gallery problem 14): the same page, every control disabled by one `<fieldset disabled>`, the
     * add / move / remove / fix controls hidden, and no Simulate, Try or Save. The server refuses their writes regardless.
     */
    readOnly?: boolean;
}> = ({ showRawDocument = false, initial, isNew, ctx, onClose, onSave, onSimulate, onTry, readOnly = false }) => {
    const base = useMemo(() => builderDoc(initial), [initial]);
    const [doc, setDoc] = useState<AutomationDocV2>(base);
    const [rev, setRev] = useState(0);
    const [serverProblems, setServerProblems] = useState<Problem[]>([]);
    const [showProblems, setShowProblems] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveErr, setSaveErr] = useState<string | null>(null);
    const [sim, setSim] = useState<SimState>({ phase: 'idle' });
    const [rawOpen, setRawOpen] = useState(false);
    const [confirmLeave, setConfirmLeave] = useState(false);
    const [confirm, setConfirm] = useState<Confirm | null>(null);
    const [addTrigBlocked, setAddTrigBlocked] = useState<string | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const pendingFocus = useRef<{ fk: string; sel?: string } | null>(null);

    const check = useMemo(() => checkDoc(doc, ctx.names, ctx.allRoles), [doc, ctx.names, ctx.allRoles]);
    const problems = useMemo(() => {
        const seen = new Set<string>();
        return [...check.problems, ...serverProblems].filter(p => { const k = `${p.path}:${p.code}`; if (seen.has(k)) return false; seen.add(k); return true; });
    }, [check.problems, serverProblems]);
    const shown = useMemo(() => (showProblems ? problems : problems.filter(p => isLiveCode(p.code))), [showProblems, problems]);
    const placed = useMemo(() => placeProblems(shown, [...anchorsOf(doc), 'category']), [shown, doc]);
    const live = useMemo(() => liveMap(doc), [doc]);
    const dirty = !readOnly && isDirty(doc, base);
    const ifs = useMemo(() => ifPaths(doc), [doc]);
    const ifLabel = (path: string) => `If ${ifs.indexOf(path) + 1}`;

    // After an add / remove / move, focus lands somewhere sensible: the new block, the moved block's same button, or the list's add control.
    useEffect(() => {
        const want = pendingFocus.current;
        if (!want) return;
        const t = window.setTimeout(() => {
            pendingFocus.current = null;
            const block = rootRef.current?.querySelector<HTMLElement>(`[data-fk="${want.fk}"]`);
            if (!block) return;
            const preferred = want.sel ? block.querySelector<HTMLElement>(want.sel) : null;
            const target = preferred && !(preferred as HTMLButtonElement).disabled ? preferred : block.querySelector<HTMLElement>(FOCUSABLE);
            target?.focus();
        }, 0);
        return () => window.clearTimeout(t);
    }, [doc, rev]);

    const change: Kit['change'] = (next, opts = {}) => {
        if (opts.focus) pendingFocus.current = { fk: opts.focus, sel: opts.sel };
        if (opts.structural) setRev(r => r + 1);
        setDoc(next); setServerProblems([]); setSaveErr(null); setSim({ phase: 'idle' });
    };
    const fix = (p: Problem) => {
        if (!p.fix) return;
        if (p.fix.kind === 'wrap_if') { const r = wrapInIf(doc, p.fix.at, p.fix.kinds); change(r.doc, { structural: true, focus: r.path }); }
        else change(checkTriggerFirst(doc, p.fix.at, p.fix.kinds), { structural: true, focus: p.fix.at });
    };
    const several = doc.triggers.length > 1;
    const tz = useMemo(() => browserZone(), []);
    const kit: Kit = {
        doc, ctx, live, docKinds: new Set(distinctKinds(doc)), placed, several, kindChoices: triggerKindChoices(doc, ctx.names), tz, rev, change, onFix: fix, ifLabel,
        confirm: c => setConfirm(c),
    };

    const save = async (): Promise<boolean> => {
        if (readOnly) return false;
        setShowProblems(true);
        if (saving || problems.length > 0) return false;
        setSaving(true); setSaveErr(null);
        const r = await onSave(doc);
        setSaving(false);
        if (!r.ok) { setSaveErr(r.message); setServerProblems(r.problems); return false; }
        return true;
    };
    // An edited automation makes Server Settings ask before closing or switching tabs; Save from that prompt is this button.
    useUnsavedReport(dirty, { label: 'This automation', save });
    const simulate = async () => {
        setShowProblems(true);
        if (problems.length > 0) { setSim({ phase: 'idle' }); return; }
        setSim({ phase: 'busy' });
        try { setSim({ phase: 'done', result: await onSimulate(storedForm(doc), false) }); }
        catch (e) { setSim({ phase: 'error', message: mapAutomationError(e, 'Checking did not work. Try again.').message }); }
    };
    const leave = () => { if (dirty) setConfirmLeave(true); else onClose(); };
    const onKey = (e: React.KeyboardEvent) => { if (!readOnly && (e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void save(); } };

    const categories = CATEGORY_OPTIONS.some(c => c.value === doc.category) ? CATEGORY_OPTIONS : [...CATEGORY_OPTIONS, { value: doc.category, label: 'Auto-replies' }];
    const canTrig = canAddTrigger(doc);
    const addTrigOptions = triggerOptionsFor(doc, -1);
    const schedule = doc.triggers.find(t => t.kind === 'schedule');
    const sections = sim.phase === 'done' ? estimateSections(doc, sim.result, ctx.names) : null;
    const problemsOf = (key: string) => (placed.get(key) ?? []).map(p => <ProblemLine key={`${p.path}:${p.code}`} p={p} onFix={fix} />);

    return (
        <div className={`mab${readOnly ? ' is-readonly' : ''}`} data-testid="mab" onKeyDown={onKey} ref={rootRef}>
            <div className="mab-top">
                <button type="button" className="mk-link" onClick={leave}><ArrowLeft size={13} aria-hidden="true" /> Back to automations</button>
                <h3 className="mab-title">{readOnly ? (initial.name || 'Automation') : isNew ? 'Build your own' : `Edit ${initial.name || 'automation'}`}{readOnly && <span className="mk-tag is-off mab-viewonly">View only</span>}</h3>
            </div>
            {readOnly && <KitNote tone="info">{VIEW_ONLY_NOTE}</KitNote>}

            {/* One disabled fieldset is the whole read-only switch for the editable body: every native control inside is disabled, and stays in the
                accessibility tree with its value (unlike `inert`). `display: contents` keeps the page's own gaps. */}
            <fieldset className="mab-body" disabled={readOnly} aria-label={readOnly ? 'This automation (view only)' : undefined}>

            <div className="mab-namerow">
                <div className="mab-field">
                    <span className="mab-flabel">Name</span>
                    <ClInput className="mab-text" aria-label="Name" maxLength={AUTOMATION_LIMITS.nameChars} value={doc.name} error={(placed.get('name') ?? []).length > 0} placeholder="For example: Welcome role" onChange={e => { const v = e.target.value; change(d => ({ ...d, name: v })); }} />
                    {problemsOf('name')}
                </div>
                <div className="mab-field">
                    <span className="mab-flabel">Group</span>
                    <ClSelect<string> ariaLabel="Group" className="mab-sel" value={doc.category} options={categories} onChange={v => change(d => ({ ...d, category: v as AutomationCategory }))} />
                    {problemsOf('category')}
                </div>
            </div>

            <p className="mab-sentence" data-testid="mab-sentence" aria-live="polite"><span className="mab-sentence-k">In words</span>{check.summary}</p>

            <section className="mab-sec" aria-label="When">
                <h4 className="mab-sec-h">When <span className="mab-opt">{several ? 'any of these happens' : 'this happens'}</span></h4>
                {doc.triggers.map((t, i) => {
                    const label = several ? `When ${i + 1}` : 'When';
                    const runs = t.kind === 'schedule' ? localNextRuns(t.cron, t.tz, 3) : [];
                    return (
                        <React.Fragment key={`${i}:${rev}`}>
                            {i > 0 && <span className="mab-or" aria-hidden="true">or</span>}
                            <StepBlock label={label} fk={`triggers[${i}]`} stepKey={`t${i}:${t.kind}:${rev}`} options={triggerOptionsFor(doc, i)} currentId={t.kind} step={t} ctx={ctx}
                                problems={placed.get(`triggers[${i}]`) ?? []} onFix={fix}
                                onPick={id => change(d => replaceTrigger(d, i, newTrigger(id, tz)))}
                                onField={(k, v) => change(d => setAt(d, `triggers[${i}]`, setField(d.triggers[i], k, v)))}
                                removeLabel={`Remove trigger ${i + 1}`}
                                onRemove={several ? () => change(d => removeTrigger(d, i), { structural: true, focus: `triggers[${Math.max(0, i - 1)}]` }) : undefined} />
                            {runs.length > 0 && <p className="mcm-hint" data-testid="mab-when-runs">Next: {runs.map(r => formatRunTime(r, undefined, t.kind === 'schedule' ? t.tz : undefined)).join('; ')}</p>}
                        </React.Fragment>
                    );
                })}
                {problemsOf('triggers')}
                <div className="mab-addrow" data-fk="triggers:add">
                    <ClSelect<string> ariaLabel="Add another trigger" className="mab-add" placeholder="+ Add another trigger" value="" disabled={!canTrig.ok}
                        options={addTrigOptions.map(o => ({ value: o.id, label: optionLabel(o), triggerLabel: '+ Add another trigger' }))}
                        onChange={id => {
                            const o = addTrigOptions.find(x => x.id === id);
                            if (!o) return;
                            if (!o.available) { setAddTrigBlocked(o.blockedReason); return; }
                            setAddTrigBlocked(null);
                            change(addTrigger(doc, newTrigger(id, tz)), { focus: `triggers[${doc.triggers.length}]` });
                        }} />
                    {!canTrig.ok && <span className="mcm-hint mab-limit" data-testid="mab-limit">{canTrig.reason}</span>}
                </div>
                {addTrigBlocked && <p className="mcm-hint mab-blocked" role="status">{addTrigBlocked}</p>}
                <p className="mcm-hint">{CONTENT_TRIGGER_NOTE}</p>
            </section>

            <section className="mab-sec" aria-label="Only if">
                <h4 className="mab-sec-h">Only if <span className="mab-opt">optional. Leave it empty to run every time.</span></h4>
                <ConditionGroup k={kit} path="when" ariaLabel="Only if: conditions" name="Only if" prefix="Condition" groupPrefix="Group" addLabel="Add a condition"
                    removeItemLabel={n => `Remove condition ${n}`} />
            </section>

            <section className="mab-sec" aria-label="Then">
                <h4 className="mab-sec-h">Then <span className="mab-opt">one after another. An If does different things in different cases.</span></h4>
                <StepList k={kit} path="steps" labelFor={i => `Then ${i + 1}`} addLabel="Add a step" scope="" />
            </section>

            <section className="mab-sec" aria-label="Run mode">
                <h4 className="mab-sec-h">How it runs</h4>
                <div className="mab-moderow">
                    <ClSegment<'test' | 'on'> options={[{ value: 'test', label: isNew ? 'Test only for 24 hours' : 'Test only' }, { value: 'on', label: 'On' }]} value={doc.mode} onChange={m => change(d => ({ ...d, mode: m }))} />
                    <span className="mab-enabled"><span className="mab-flabel">Enabled</span><ClToggle checked={doc.enabled} aria-label="Enabled" onChange={v => change(d => ({ ...d, enabled: v }))} /></span>
                </div>
                {check.testNote && <KitNote tone="info">{readOnly ? TEST_ONLY_NOTE_VIEW_ONLY : check.testNote}</KitNote>}
                {check.carefulNote && <KitNote tone="caution">{check.carefulNote}</KitNote>}
                <p className="mcm-hint">Runs on Cipherline's servers. It only looks at facts like joins, roles, warnings and reports, never at messages.</p>
            </section>
            </fieldset>

            {problemsOf('other')}
            {!readOnly && showProblems && problems.length > 0 && <p className="mcm-err" role="alert" data-testid="mab-count">{problems.length === 1 ? 'One thing needs fixing before this can run.' : `${problems.length} things need fixing before this can run.`}</p>}
            {!readOnly && <SimulatePanel state={sim} fallbackTz={schedule?.kind === 'schedule' ? schedule.tz : undefined} sections={sections} hasRoleConditions={conditionLeaves(doc).some(x => x.leaf.type === 'has_role' || x.leaf.type === 'lacks_role')} />}
            {!readOnly && <TryPanel doc={doc} ctx={ctx} onTry={onTry} ifLabel={ifLabel} blocked={problems.length} onBlocked={() => setShowProblems(true)} />}
            {saveErr && <p className="mcm-err" role="alert" data-testid="mab-save-err">{saveErr}</p>}

            <div className="mcm-editor-foot">
                {showRawDocument && <button type="button" className="mk-link" aria-expanded={rawOpen} onClick={() => setRawOpen(o => !o)}>{rawOpen ? 'Hide' : 'Show'} the raw document</button>}
                {readOnly
                    ? <ClButton size="sm" variant="ghost" onClick={onClose}>Back to automations</ClButton>
                    : <>
                        <ClButton size="sm" variant="ghost" disabled={saving || sim.phase === 'busy'} onClick={() => void simulate()}><Play size={12} aria-hidden="true" /> Simulate</ClButton>
                        <ClButton size="sm" variant="primary" loading={saving} onClick={() => void save()}>{isNew ? 'Save automation' : 'Save changes'}</ClButton>
                    </>}
            </div>
            {showRawDocument && rawOpen && <pre className="mab-raw" tabIndex={0} aria-label="The automation as stored (read only)" data-testid="mab-raw">{JSON.stringify(storedForm(doc), null, 2)}</pre>}

            <ClConfirm open={confirmLeave} onClose={() => setConfirmLeave(false)} onConfirm={() => { setConfirmLeave(false); onClose(); }} danger
                title="Leave without saving?" message="Your changes to this automation will be lost." confirmLabel="Discard changes" />
            <ClConfirm open={confirm !== null} onClose={() => setConfirm(null)} onConfirm={() => { const c = confirm; setConfirm(null); c?.run(); }} danger
                title={confirm?.title ?? ''} message={confirm?.message ?? ''} confirmLabel={confirm?.confirmLabel ?? 'Remove'} />
        </div>
    );
};
