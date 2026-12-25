import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Play } from 'lucide-react';
import { AUTOMATION_LIMITS, conditionLeaves, isAppTriggerKind, storedForm, type AnyAutomationDoc, type AutomationCategory, type AutomationDocV2 } from '@cipherline/shared';
import { ClButton, ClConfirm, ClInput, ClSegment, ClSelect, ClToggle } from '../../../cl';
import { KitNote } from '../../kit/ModKit';
import {
    CATEGORY_OPTIONS, CONTENT_TRIGGER_NOTE, browserZone, checkDoc, estimateSections, isDirty, isLiveCode, localNextRuns, newTrigger, optionLabel, setField,
    triggerKindChoices, triggerOptionsFor, triggerPhrase, TEST_ONLY_NOTE_VIEW_ONLY, type Problem,
} from '../automationBuilderModel';
import { VIEW_ONLY_NOTE, capFirst, formatRunTime, mapAutomationError } from '../automationsModel';
import {
    addTrigger, anchorsOf, builderDoc, canAddTrigger, checkTriggerFirst, distinctKinds, ifPaths, liveMap, placeProblems, removeTrigger, replaceTrigger, setAt, wrapInIf,
} from '../automationTree';
import { ProblemLine, StepBlock } from './StepBlock';
import { ConditionGroup, StepList, type Kit } from './BuilderTree';
import { TryPanel } from './TryPanel';
import { useUnsavedReport } from '../../../../hooks/useUnsavedChangesGuard';
import { SimulatePanel } from './SimulatePanel';
import type { BuilderCtx, BuilderHandlers, SimState } from './types';
import * as i18n from '../../../../i18n';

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
    /** The word on the way out, when the builder is not the Settings page (the sheet an app opens). */
    backLabel?: string;
}> = ({ showRawDocument = false, initial, isNew, ctx, onClose, onSave, onSimulate, onTry, readOnly = false, backLabel }) => {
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
    const ifLabel = (path: string) => i18n.t('If {count}', { count: ifs.indexOf(path) + 1 });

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
    useUnsavedReport(dirty, { label: i18n.t('This automation'), save });
    const simulate = async () => {
        setShowProblems(true);
        if (problems.length > 0) { setSim({ phase: 'idle' }); return; }
        setSim({ phase: 'busy' });
        try { setSim({ phase: 'done', result: await onSimulate(storedForm(doc), false) }); }
        catch (e) { setSim({ phase: 'error', message: mapAutomationError(e, i18n.t('Checking did not work. Try again.')).message }); }
    };
    const leave = () => { if (dirty) setConfirmLeave(true); else onClose(); };
    const onKey = (e: React.KeyboardEvent) => { if (!readOnly && (e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void save(); } };

    const categories = CATEGORY_OPTIONS.some(c => c.value === doc.category) ? CATEGORY_OPTIONS : [...CATEGORY_OPTIONS, { value: doc.category, label: i18n.t('Auto-replies') }];
    const canTrig = canAddTrigger(doc);
    const addTrigOptions = triggerOptionsFor(doc, -1);
    const schedule = doc.triggers.find(t => t.kind === 'schedule');
    // What starts an app automation is chosen inside the app (which form, which check), so here it is shown and not changed.
    const fromApp = doc.triggers.some(t => isAppTriggerKind(t.kind));
    const sections = sim.phase === 'done' ? estimateSections(doc, sim.result, ctx.names) : null;
    const problemsOf = (key: string) => (placed.get(key) ?? []).map(p => <ProblemLine key={`${p.path}:${p.code}`} p={p} onFix={fix} />);

    return (
        <div className={`mab${readOnly ? ' is-readonly' : ''}`} data-testid="mab" onKeyDown={onKey} ref={rootRef}>
            <div className="mab-top">
                <button type="button" className="mk-link" onClick={leave}><ArrowLeft size={13} aria-hidden="true" /> {' '}{backLabel ?? i18n.t('Back to automations')}</button>
                <h3 className="mab-title">{readOnly ? (initial.name || i18n.t('Automation')) : isNew ? i18n.t('Build your own') : i18n.t('Edit {count}', { count: initial.name || 'automation' })}{readOnly && <span className="mk-tag is-off mab-viewonly">{i18n.t('View only')}</span>}</h3>
            </div>
            {readOnly && <KitNote tone="info">{i18n.tDynamic(VIEW_ONLY_NOTE)}</KitNote>}

            {/* One disabled fieldset is the whole read-only switch for the editable body: every native control inside is disabled, and stays in the
                accessibility tree with its value (unlike `inert`). `display: contents` keeps the page's own gaps. */}
            <fieldset className="mab-body" disabled={readOnly} aria-label={readOnly ? i18n.t('This automation (view only)') : undefined}>

            <div className="mab-namerow">
                <div className="mab-field">
                    <span className="mab-flabel">{i18n.t('Name')}</span>
                    <ClInput className="mab-text" aria-label={i18n.t('Name')} maxLength={AUTOMATION_LIMITS.nameChars} value={doc.name} error={(placed.get('name') ?? []).length > 0} placeholder={i18n.t('For example: Welcome role')} onChange={e => { const v = e.target.value; change(d => ({ ...d, name: v })); }} />
                    {problemsOf('name')}
                </div>
                <div className="mab-field">
                    <span className="mab-flabel">{i18n.t('Automation group')}</span>
                    <ClSelect<string> ariaLabel={i18n.t('Automation group')} className="mab-sel" value={doc.category} options={categories} onChange={v => change(d => ({ ...d, category: v as AutomationCategory }))} />
                    <p className="mcm-hint">{i18n.t('Where it is listed. It changes nothing about what the automation does.')}</p>
                    {problemsOf('category')}
                </div>
            </div>

            <p className="mab-sentence" data-testid="mab-sentence" aria-live="polite"><span className="mab-sentence-k">{i18n.t('In words')}</span>{check.summary}</p>

            <section className="mab-sec" aria-label={i18n.t('When')}>
                <h4 className="mab-sec-h">{(several ? i18n.tx('When <span>any of these happens</span>', undefined, { span: (chunks) => <span className="mab-opt">{chunks}</span> }) : i18n.tx('When <span>this happens</span>', undefined, { span: (chunks) => <span className="mab-opt">{chunks}</span> }))}</h4>
                {doc.triggers.map((t, i) => {
                    const label = several ? i18n.t('When {count}', { count: i + 1 }) : i18n.t('When');
                    const runs = t.kind === 'schedule' ? localNextRuns(t.cron, t.tz, 3) : [];
                    if (isAppTriggerKind(t.kind)) {
                        return (
                            <div key={`${i}:${rev}`} className="mab-step mab-when-fixed" role="group" aria-label={label} data-fk={`triggers[${i}]`} data-testid="mab-app-when">
                                <p>{capFirst(triggerPhrase(t, ctx.names))}</p>
                                <p className="mcm-hint">{i18n.t('This comes from an app, so it is chosen there. To start on something else, delete this automation and set up a new one.')}</p>
                                {t.kind === 'app_submission_approved' && <p className="mcm-hint">{i18n.t('Nobody gets a role for approving their own form, unless they could have given it to themselves anyway.')}</p>}
                                {(placed.get(`triggers[${i}]`) ?? []).map(p => <ProblemLine key={`${p.path}:${p.code}`} p={p} />)}
                            </div>
                        );
                    }
                    return (
                        <React.Fragment key={`${i}:${rev}`}>
                            {i > 0 && <span className="mab-or" aria-hidden="true">{i18n.t('or')}</span>}
                            <StepBlock label={label} fk={`triggers[${i}]`} stepKey={`t${i}:${t.kind}:${rev}`} options={triggerOptionsFor(doc, i)} currentId={t.kind} step={t} ctx={ctx}
                                problems={placed.get(`triggers[${i}]`) ?? []} onFix={fix}
                                onPick={id => change(d => replaceTrigger(d, i, newTrigger(id, tz)))}
                                onField={(k, v) => change(d => setAt(d, `triggers[${i}]`, setField(d.triggers[i], k, v)))}
                                removeLabel={`Remove trigger ${i + 1}`}
                                onRemove={several ? () => change(d => removeTrigger(d, i), { structural: true, focus: `triggers[${Math.max(0, i - 1)}]` }) : undefined} />
                            {t.kind === 'warn_count_reached' && ctx.ladder && <p className="mcm-hint mab-ladder-overlap" role="note" data-testid="mab-ladder-overlap">{i18n.t('Careful: the warning ladder already acts on warnings. {ladder} This automation would add a second punishment for the same warnings. To change what happens after warnings, use Safety → Who moderates → Warnings & timeouts.', { ladder: ctx.ladder })}</p>}
                            {runs.length > 0 && <p className="mcm-hint" data-testid="mab-when-runs">{i18n.t('Next: {map}', { map: runs.map(r => formatRunTime(r, undefined, t.kind === 'schedule' ? t.tz : undefined)).join('; ') })}</p>}
                        </React.Fragment>
                    );
                })}
                {problemsOf('triggers')}
                {!fromApp && <div className="mab-addrow" data-fk="triggers:add">
                    <ClSelect<string> ariaLabel={i18n.t('Add another trigger')} className="mab-add" placeholder={i18n.t('+ Add another trigger')} value="" disabled={!canTrig.ok}
                        options={addTrigOptions.map(o => ({ value: o.id, label: optionLabel(o), triggerLabel: '+ Add another trigger' }))}
                        onChange={id => {
                            const o = addTrigOptions.find(x => x.id === id);
                            if (!o) return;
                            if (!o.available) { setAddTrigBlocked(o.blockedReason); return; }
                            setAddTrigBlocked(null);
                            change(addTrigger(doc, newTrigger(id, tz)), { focus: `triggers[${doc.triggers.length}]` });
                        }} />
                    {!canTrig.ok && <span className="mcm-hint mab-limit" data-testid="mab-limit">{canTrig.reason}</span>}
                </div>}
                {addTrigBlocked && <p className="mcm-hint mab-blocked" role="status">{addTrigBlocked}</p>}
                <p className="mcm-hint">{i18n.tDynamic(CONTENT_TRIGGER_NOTE)}</p>
            </section>

            <section className="mab-sec" aria-label={i18n.t('Only if')}>
                <h4 className="mab-sec-h">{i18n.tx('Only if <span>optional. Leave it empty to run every time.</span>', undefined, { span: (chunks) => <span className="mab-opt">{chunks}</span> })}</h4>
                <ConditionGroup k={kit} path="when" ariaLabel={i18n.t('Only if: conditions')} name={i18n.t('Only if')} prefix={i18n.t('Condition')} groupPrefix="Group" addLabel="Add a condition"
                    removeItemLabel={n => `Remove condition ${n}`} />
            </section>

            <section className="mab-sec" aria-label={i18n.t('Then')}>
                <h4 className="mab-sec-h">{i18n.tx('Then <span>one after another. An If does different things in different cases.</span>', undefined, { span: (chunks) => <span className="mab-opt">{chunks}</span> })}</h4>
                <StepList k={kit} path="steps" labelFor={i => `Then ${i + 1}`} addLabel="Add a step" scope="" />
            </section>

            <section className="mab-sec" aria-label={i18n.t('Run mode')}>
                <h4 className="mab-sec-h">{i18n.t('How it runs')}</h4>
                <div className="mab-moderow">
                    <ClSegment<'test' | 'on'> options={[{ value: 'test', label: isNew ? i18n.t('Test only for 24 hours') : i18n.t('Test only') }, { value: 'on', label: i18n.t('On') }]} value={doc.mode} onChange={m => change(d => ({ ...d, mode: m }))} />
                    <span className="mab-enabled"><span className="mab-flabel">{i18n.t('Enabled')}</span><ClToggle checked={doc.enabled} aria-label={i18n.t('Enabled')} onChange={v => change(d => ({ ...d, enabled: v }))} /></span>
                </div>
                {check.testNote && <KitNote tone="info">{readOnly ? i18n.tDynamic(TEST_ONLY_NOTE_VIEW_ONLY) : check.testNote}</KitNote>}
                {check.carefulNote && <KitNote tone="caution">{check.carefulNote}</KitNote>}
                <p className="mcm-hint">{i18n.t('Runs on Cipherline\'s servers. It only looks at facts like joins, roles, warnings and reports, never at messages.')}</p>
            </section>
            </fieldset>

            {problemsOf('other')}
            {!readOnly && showProblems && problems.length > 0 && <p className="mcm-err" role="alert" data-testid="mab-count">{i18n.t('{count, plural, one {One thing needs fixing before this can run.} other {# things need fixing before this can run.}}', { count: problems.length })}</p>}
            {!readOnly && <SimulatePanel state={sim} fallbackTz={schedule?.kind === 'schedule' ? schedule.tz : undefined} sections={sections} hasRoleConditions={conditionLeaves(doc).some(x => x.leaf.type === 'has_role' || x.leaf.type === 'lacks_role')} />}
            {!readOnly && <TryPanel doc={doc} ctx={ctx} onTry={onTry} ifLabel={ifLabel} blocked={problems.length} onBlocked={() => setShowProblems(true)} />}
            {saveErr && <p className="mcm-err" role="alert" data-testid="mab-save-err">{saveErr}</p>}

            <div className="mcm-editor-foot">
                {showRawDocument && <button type="button" className="mk-link" aria-expanded={rawOpen} onClick={() => setRawOpen(o => !o)}>{(rawOpen ? i18n.t('Hide the raw document') : i18n.t('Show the raw document'))}</button>}
                {readOnly
                    ? <ClButton size="sm" variant="ghost" onClick={onClose}>{backLabel ?? i18n.t('Back to automations')}</ClButton>
                    : <>
                        <ClButton size="sm" variant="ghost" disabled={saving || sim.phase === 'busy'} onClick={() => void simulate()}><Play size={12} aria-hidden="true" /> {' '}{i18n.t('Simulate')}</ClButton>
                        <ClButton size="sm" variant="primary" loading={saving} onClick={() => void save()}>{(isNew ? i18n.t('Save automation') : i18n.t('Save changes'))}</ClButton>
                    </>}
            </div>
            {showRawDocument && rawOpen && <pre className="mab-raw" tabIndex={0} aria-label={i18n.t('The automation as stored (read only)')} data-testid="mab-raw">{JSON.stringify(storedForm(doc), null, 2)}</pre>}

            <ClConfirm open={confirmLeave} onClose={() => setConfirmLeave(false)} onConfirm={() => { setConfirmLeave(false); onClose(); }} danger
                title={i18n.t('Leave without saving?')} message={i18n.t('Your changes to this automation will be lost.')} confirmLabel={i18n.t('Discard changes')} />
            <ClConfirm open={confirm !== null} onClose={() => setConfirm(null)} onConfirm={() => { const c = confirm; setConfirm(null); c?.run(); }} danger
                title={confirm?.title ?? ''} message={confirm?.message ?? ''} confirmLabel={confirm?.confirmLabel ?? i18n.t('Remove')} />
        </div>
    );
};
