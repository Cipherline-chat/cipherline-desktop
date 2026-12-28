import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Layers, Loader2, Undo2, Upload } from 'lucide-react';
import { BLUEPRINT_FEATURES_DESKTOP, type BlueprintCapabilities, type BlueprintPart, type BlueprintV1, type Resolution, type TemplateEntry } from '@cipherline/shared';
import { ClButton, ClCheckbox, ClInput, ClModal } from '../../cl';
import { DialogHeader, DialogBody, DialogFooter, DialogError } from '../../dialog/DialogFrame';
import { useModalExit } from '../../../hooks/useModalExit';
import { useToast } from '../../../contexts/ToastContext';
import {
    describeFailure, newIdempotencyKey, type ApplyResult, type BlueprintApi, type BlueprintFailure, type PlanView,
} from '../../../utils/blueprint/blueprintApi';
import { describeOutcome, type ClientStepsOutcome } from '../../../utils/blueprint/clientSteps';
import { parseSetupFile } from '../../../utils/blueprint/exportSetup';
import { PART_COPY, availableParts, confirmMatches, reviewModel, typeToConfirmReason } from '../../../utils/blueprint/templateApplyModel';
import { TemplateGallery, templateIcon, type GalleryChoice } from './TemplateGallery';
import { pickerTemplates } from './pickerTemplates';
import { CompactChangeReview } from './CompactChangeReview';
import { buildChangeTree, compactStructure, decisionsFor, rememberConflicts, withLiveLayout, type TreeStructure } from '../../../utils/blueprint/changeTree';
import type { ConflictRow } from '../../../utils/blueprint/templateApplyModel';
import '../../../styles/dialog-server.css';
import '../../../styles/templates.css';
import * as i18n from '../../../i18n';

type Step = 'pick' | 'parts' | 'review' | 'applying' | 'done';
const STEP_LABEL: Record<'pick' | 'parts' | 'review' | 'done', string> = { get pick() { return i18n.t('Choose'); }, get parts() { return i18n.t('Parts'); }, get review() { return i18n.t('Review'); }, get done() { return i18n.t('Done'); } };

interface Source { kind: 'template' | 'file'; id?: string; title: string; blueprint: BlueprintV1; notes?: string[] }

/**
 * Server Settings -> Overview -> Templates and backup -> "Apply a template" and "Import setup" (plan 5.4). Pick a template or a file, choose the parts, review
 * the diff (the API's validated dry run: it writes nothing), apply, and finish on this device (sign and publish the filters, post the cards). After the apply:
 * an Undo toast (7 days, the API removes what it created and puts back what it changed) and a link to the backup taken first.
 * A server that changed while you were reviewing answers 409 with a fresh plan, which replaces the sheet instead of applying a stale one.
 */
export const ApplyTemplateDialog: React.FC<{
    server: { server_id: string; name: string };
    api: BlueprintApi;
    capabilities: BlueprintCapabilities | null;
    /** The device half: sign + publish the filters, post and pin the cards. */
    runClientSteps: (steps: ApplyResult['client_steps']) => Promise<ClientStepsOutcome>;
    onClose: () => void;
    onOpenBackups?: () => void;
    onApplied?: (r: ApplyResult) => void;
    /** Open straight onto a source (tests, harness, "Import setup" opening a file picker first). */
    initialSource?: Source | null;
    /** Harness / tests: start on this step with this plan. */
    initialPlan?: PlanView | null;
    initialStep?: Step;
    /** "Import setup": open the file picker as soon as the dialog opens. */
    openFilePicker?: boolean;
}> = ({ server, api, capabilities, runClientSteps, onClose, onOpenBackups, onApplied, initialSource = null, initialPlan = null, initialStep, openFilePicker }) => {
    const { closing, handleClose } = useModalExit(onClose, 260);
    const toast = useToast();
    const fileRef = useRef<HTMLInputElement>(null);
    const [step, setStep] = useState<Step>(initialStep ?? (initialSource ? 'parts' : 'pick'));
    const [source, setSource] = useState<Source | null>(initialSource);
    const [parts, setParts] = useState<Set<BlueprintPart>>(() => new Set(initialSource ? availableParts(initialSource.blueprint) : []));
    const [merge, setMerge] = useState<'keep_stronger' | 'use_template'>('keep_stronger');
    const [choices, setChoices] = useState<Record<string, Resolution>>({});
    const [plan, setPlan] = useState<PlanView | null>(initialPlan);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<BlueprintFailure | null>(null);
    const [problems, setProblems] = useState<string[]>([]);
    const [notice, setNotice] = useState<string | null>(null);
    const [typed, setTyped] = useState('');
    const [result, setResult] = useState<{ apply: ApplyResult; outcome: ClientStepsOutcome | null } | null>(null);
    // The server as it is now (one read when the review opens), so the review can draw it as a tree. Null: drawn without the unchanged context.
    const [serverNow, setServerNow] = useState<TreeStructure | null>(null);
    // Every decision this review has shown: one settled with "Use the template's" leaves the next plan, and its card must not vanish under the click.
    const [seen, setSeen] = useState<Map<string, ConflictRow>>(new Map());
    const [pendingRef, setPendingRef] = useState<string | null>(null);
    const askedNow = useRef(false);
    useEffect(() => {
        if (step !== 'review' || askedNow.current) return;
        askedNow.current = true;
        // The described server, plus what it leaves out of the channel list (dividers, divider categories), so the preview looks like the list.
        Promise.all([api.exportDescribed(server.server_id), api.channelLayout?.(server.server_id).catch(() => null) ?? Promise.resolve(null)])
            .then(([bp, live]) => setServerNow(withLiveLayout(compactStructure(bp), live))).catch(() => undefined);
    }, [step, api, server.server_id]);
    const idem = useRef(newIdempotencyKey());
    useEffect(() => { if (openFilePicker) fileRef.current?.click(); }, [openFilePicker]);

    const live = useMemo(() => (capabilities ? capabilities.live.filter((t) => (BLUEPRINT_FEATURES_DESKTOP as readonly string[]).includes(t)) : []), [capabilities]);
    const templates = useMemo<TemplateEntry[]>(() => pickerTemplates(live), [live]);

    const body = useCallback((p: Set<BlueprintPart>, m: typeof merge, c: typeof choices, s: Source) => ({
        bundle: s.blueprint, parts: [...p], merge: { safety: m }, choices: c, source: s.kind === 'template' ? { kind: 'template' as const, template_id: s.id } : { kind: 'file' as const },
    }), []);

    const refresh = useCallback(async (p: Set<BlueprintPart>, m: typeof merge, c: typeof choices, s: Source): Promise<boolean> => {
        setBusy(true);
        setFailure(null);
        try {
            const view = await api.plan(server.server_id, body(p, m, c, s));
            setPlan(view);
            idem.current = newIdempotencyKey(); // a different plan is a different request: never replay an older answer
            return true;
        } catch (e) { setFailure(describeFailure(e)); return false; } finally { setBusy(false); }
    }, [api, server.server_id, body]);

    // ---------------------------------------------------------------- step 1: choose

    const choose = (g: GalleryChoice) => {
        if (g.kind === 'file') { fileRef.current?.click(); return; }
        if (g.kind !== 'template') return;
        const t = templates.find((x) => x.id === g.id);
        if (!t) return;
        const s: Source = { kind: 'template', id: t.id, title: t.title, blueprint: t.blueprint };
        setSource(s); setParts(new Set(availableParts(t.blueprint))); setChoices({}); setProblems([]); setStep('parts');
    };
    const onFile = async (file: File | undefined) => {
        if (!file) return;
        const parsed = parseSetupFile(await file.text(), capabilities);
        if (!parsed.ok) { setProblems(parsed.problems); setStep('pick'); return; }
        const s: Source = { kind: 'file', title: parsed.doc.meta.title, blueprint: parsed.doc, notes: parsed.notes };
        setSource(s); setParts(new Set(availableParts(parsed.doc))); setChoices({}); setProblems([]); setStep('parts');
    };

    // ---------------------------------------------------------------- step 2 -> 3

    const toReview = async () => {
        if (!source) return;
        setSeen(new Map());
        if (await refresh(parts, merge, choices, source)) {
            setTyped(''); setNotice(null); setStep('review');
        }
    };
    const onChoose = async (ref: string, r: Resolution) => {
        if (!source || busy) return;
        const prev = choices;
        const next = { ...choices, [ref]: r };
        setChoices(next); setPendingRef(ref);
        try { if (!(await refresh(parts, merge, next, source))) setChoices(prev); } finally { setPendingRef(null); }
    };
    const onMerge = async (m: typeof merge) => { if (!source) return; setMerge(m); await refresh(parts, m, choices, source); };

    // ---------------------------------------------------------------- step 4: apply

    const model = useMemo(() => (plan ? reviewModel(plan.plan, source?.title ?? '') : null), [plan, source]);
    // Remember every conflict a plan has shown (adjusting state while rendering, React's pattern for "derive from a changed value").
    const [seenModel, setSeenModel] = useState<typeof model>(null);
    if (seenModel !== model) { setSeenModel(model); if (model?.conflicts.length) setSeen((cur) => rememberConflicts(cur, model.conflicts)); }
    const decisions = useMemo(() => (model ? decisionsFor(seen, model.conflicts, choices) : []), [model, seen, choices]);
    const tree = useMemo(() => (plan && model ? buildChangeTree({
        plan: plan.plan, current: serverNow, desired: compactStructure(source?.blueprint),
        weaker: model.red.map((r) => r.text),
        keptYours: new Set(Object.entries(choices).filter(([, v]) => v === 'keep_mine').map(([k]) => k)),
    }) : null), [plan, model, serverNow, source, choices]);
    const confirmReason = plan ? typeToConfirmReason(plan.plan) : null;
    const hasSafetyChange = !!plan?.plan.ops.some((o) => o.op === 'set_safety');
    const canApply = !!plan && plan.can_apply && !busy && !!model && !model.nothingToDo && (!confirmReason || confirmMatches(typed, source?.title ?? ''));

    const undoNow = useCallback(async (applyId: string, title: string) => {
        try { await api.undo(server.server_id, applyId); toast.push({ kind: 'success', message: i18n.t('Undone: {title}. What it added is removed and what it changed is back.', { title }) }); }
        catch (e) { toast.push({ kind: 'error', message: describeFailure(e).message }); }
    }, [api, server.server_id, toast]);

    const apply = async () => {
        if (!source || !plan || !canApply) return;
        setBusy(true); setFailure(null); setStep('applying');
        try {
            const res = await api.apply(server.server_id, { ...body(parts, merge, choices, source), base_fingerprint: plan.fingerprint }, idem.current);
            let outcome: ClientStepsOutcome | null = null;
            try { outcome = await runClientSteps(res.client_steps); } catch { outcome = null; }
            setResult({ apply: res, outcome });
            setStep('done');
            onApplied?.(res);
            toast.push({ kind: 'success', message: i18n.t('Template applied: {resTitle}', { resTitle: res.title }), durationMs: 10_000, action: { label: i18n.t('Undo'), onClick: () => { void undoNow(res.apply_id, res.title); } } });
        } catch (e) {
            const f = describeFailure(e);
            if (f.code === 'BLUEPRINT_CONFLICT' && f.fresh) { setPlan(f.fresh); idem.current = newIdempotencyKey(); setNotice(f.message); setTyped(''); }
            else setFailure(f);
            setStep('review');
        } finally { setBusy(false); }
    };

    // ---------------------------------------------------------------- layout

    const crumbs: Array<keyof typeof STEP_LABEL> = ['pick', 'parts', 'review', 'done'];
    const current: keyof typeof STEP_LABEL = step === 'applying' ? 'review' : step;
    const err = failure ? (failure.blocked?.length ? failure.blocked.map((b) => b.reason).join(' ') : failure.errors?.length ? `${failure.message} ${failure.errors.slice(0, 2).map((x) => x.message).join(' ')}` : failure.message) : null;

    return (
        <ClModal open={!closing} onClose={handleClose} width={step === 'pick' ? 760 : step === 'review' ? 720 : 640} label={i18n.t('Apply a template')} cardClassName="dlg-card dlg-card--srv dlg-card--tpl">
            <DialogHeader icon={<Layers size={18} strokeWidth={2.2} />} title={step === 'done' ? i18n.t('Template applied') : i18n.t('Apply a template')} subtitle={i18n.t('{serverName}. Nothing is deleted, and you can undo it.', { serverName: server.name })} />
            <DialogBody>
                <ol className="tpl-apply-steps" aria-label={i18n.t('Steps')}>{crumbs.map((c) => <li key={c} aria-current={c === current ? 'step' : undefined}>{STEP_LABEL[c]}</li>)}</ol>

                {step === 'pick' && (
                    <>
                        <TemplateGallery templates={templates} mode="apply" onChoose={choose} emptyNote={capabilities ? 'No templates are available on this server’s version of Cipherline yet. You can still import a setup file.' : 'Couldn’t check which templates are available. You can still import a setup file.'} />
                        <input ref={fileRef} type="file" accept=".json,application/json" hidden data-testid="tpl-file-input" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
                        {problems.length > 0 && (
                            <div role="alert" style={{ marginTop: 12 }}>
                                <div className="tpl-group-title"><Upload size={12} aria-hidden="true" /> {' '}{i18n.t('That file can’t be used')}</div>
                                <ul className="tpl-problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
                            </div>
                        )}
                    </>
                )}

                {step === 'parts' && source && (
                    <>
                        <div className="tpl-group-title">{i18n.tx('What should be applied from <b>{sourceTitle}</b>?', { sourceTitle: source.title }, { b: (chunks) => <b>{chunks}</b> })}</div>
                        <div className="tpl-parts" role="group" aria-label={i18n.t('Parts')}>
                            {availableParts(source.blueprint).map((p) => (
                                <button key={p} type="button" role="checkbox" aria-checked={parts.has(p)} className="tpl-part" onClick={() => setParts((cur) => { const n = new Set(cur); if (n.has(p)) n.delete(p); else n.add(p); return n; })}>
                                    <ClCheckbox checked={parts.has(p)} onChange={() => undefined} className="tpl-part-box" />
                                    <span className="tpl-part-text"><span className="tpl-part-label">{PART_COPY[p].label}</span><span className="tpl-part-hint">{PART_COPY[p].hint}</span></span>
                                </button>
                            ))}
                        </div>
                    </>
                )}

                {step === 'review' && plan && model && (
                    <>
                        {tree && <CompactChangeReview
                            tree={tree} decisions={decisions} theirs="template" onChoose={(r, c) => void onChoose(r, c)} pendingRef={pendingRef} busy={busy}
                            blocked={model.blocked.map((b) => b.text)} warnings={[...(source?.notes ?? []), ...plan.warnings]} notice={notice} nothingToDo={model.nothingToDo}
                            note={i18n.t('Nothing is deleted, and you can undo this for 7 days.')}
                            leftAlone={serverNow ? undefined : model.left.map((l) => `${l.kind === 'channel' ? '#' : ''}${l.name}`)}
                            afterDecisions={hasSafetyChange ? (
                                <div className="ccr-blocked" role="group" aria-label={i18n.t('How to merge protection')}>
                                    <div className="ccr-h">{i18n.t('Protection')}</div>
                                    <div className="tpl-choice">
                                        <button type="button" aria-pressed={merge === 'keep_stronger'} disabled={busy} onClick={() => void onMerge('keep_stronger')}>{i18n.t('Keep whichever is stronger')}</button>
                                        <button type="button" aria-pressed={merge === 'use_template'} disabled={busy} onClick={() => void onMerge('use_template')}>{i18n.t('Use the template’s settings')}</button>
                                    </div>
                                    <div className="tpl-note">{(merge === 'keep_stronger' ? i18n.t('Applying a template never makes your server less protected.') : i18n.t('Anything weaker than today is marked in red below.'))}</div>
                                </div>
                            ) : undefined}
                        />}
                        {confirmReason && plan.can_apply && !model.nothingToDo && (
                            <div className="tpl-confirm" data-testid="tpl-type-confirm">
                                <div className="tpl-confirm-msg">{i18n.tx('{confirmReason} To apply it, type <b>{sourceTitle}</b> below.', { confirmReason, sourceTitle: source?.title }, { b: (chunks) => <b>{chunks}</b> })}</div>
                                <ClInput value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" aria-label={i18n.t('Type {sourceTitle} to confirm', { sourceTitle: source?.title })} placeholder={source?.title} data-testid="tpl-type-input" />
                            </div>
                        )}
                    </>
                )}

                {step === 'applying' && (
                    <ol className="tpl-steps" aria-live="polite" data-testid="tpl-applying">
                        <li className="tpl-step" data-state="run"><span className="tpl-step-dot"><Loader2 size={13} className="tpl-spin" /></span><span>{i18n.t('Applying to your server (a backup is taken first)')}</span></li>
                        {plan?.plan.ops.some((o) => o.op === 'publish_rules') && <li className="tpl-step" data-state="wait"><span className="tpl-step-dot" /><span>{i18n.t('Signing your filters on this device')}</span></li>}
                    </ol>
                )}

                {step === 'done' && result && (
                    <div data-testid="tpl-done">
                        <ol className="tpl-steps">
                            <li className="tpl-step" data-state="done"><span className="tpl-step-dot"><Check size={13} /></span><span>{summaryLine(result.apply)}</span></li>
                            {result.outcome && describeOutcome(result.outcome).lines.map((l) => <li className="tpl-step" data-state={result.outcome!.pending ? 'fail' : 'done'} key={l}><span className="tpl-step-dot"><Check size={13} /></span><span>{l}</span></li>)}
                        </ol>
                        <div className="tpl-note" style={{ marginTop: 10 }}>{i18n.t('You can undo this for 7 days from Server Settings, or restore the backup taken just before.')}</div>
                    </div>
                )}
            </DialogBody>
            {err && <DialogError>{err}</DialogError>}
            {step === 'pick' && <DialogFooter hint={i18n.t('Free for every account.')}><ClButton variant="ghost" size="sm" onClick={handleClose}>{i18n.t('Cancel')}</ClButton></DialogFooter>}
            {step === 'parts' && (
                <DialogFooter hint={parts.size ? i18n.t('{count, plural, one {# part selected} other {# parts selected}}', { count: parts.size }) : i18n.t('Choose at least one part')}>
                    <ClButton variant="ghost" size="sm" onClick={() => setStep('pick')}><ArrowLeft size={14} aria-hidden="true" style={{ marginRight: 4 }} />{i18n.t('Back')}</ClButton>
                    <span data-testid="tpl-to-review" style={{ display: 'contents' }}><ClButton size="sm" disabled={parts.size === 0 || busy} loading={busy} onClick={() => void toReview()}>{i18n.t('Review changes')}</ClButton></span>
                </DialogFooter>
            )}
            {step === 'review' && plan && model && (
                <DialogFooter hint={plan.can_apply ? (model.nothingToDo ? i18n.t('Already in place') : i18n.t('A backup is taken first')) : i18n.t('Fix the items above to continue')}>
                    <ClButton variant="ghost" size="sm" onClick={() => setStep('parts')}><ArrowLeft size={14} aria-hidden="true" style={{ marginRight: 4 }} />{i18n.t('Back')}</ClButton>
                    <span data-testid="tpl-apply" style={{ display: 'contents' }}><ClButton size="sm" disabled={!canApply} onClick={() => void apply()}>{applyLabel(model)}</ClButton></span>
                </DialogFooter>
            )}
            {step === 'applying' && <DialogFooter hint={i18n.t('Don’t close this window')}><ClButton size="sm" disabled loading>{i18n.t('Applying…')}</ClButton></DialogFooter>}
            {step === 'done' && result && (
                <DialogFooter hint={result.outcome?.pending ? i18n.t('Some steps are left: Settings → Overview shows “Finish setting up”.') : undefined}>
                    {onOpenBackups && <ClButton variant="ghost" size="sm" onClick={() => { handleClose(); onOpenBackups(); }}>{i18n.t('Restore from backup…')}</ClButton>}
                    <ClButton variant="ghost" size="sm" onClick={() => void undoNow(result.apply.apply_id, result.apply.title).then(handleClose)}><Undo2 size={14} aria-hidden="true" style={{ marginRight: 4 }} />{i18n.t('Undo')}</ClButton>
                    <ClButton size="sm" onClick={handleClose}>{i18n.t('Done')}</ClButton>
                </DialogFooter>
            )}
        </ClModal>
    );
};

function summaryLine(r: ApplyResult): string {
    const c = r.counts;
    const bits = [c.new_channels ? `${c.new_channels} channel${c.new_channels === 1 ? '' : 's'}` : '', c.new_roles ? `${c.new_roles} role${c.new_roles === 1 ? '' : 's'}` : '', c.new_categories ? `${c.new_categories} categor${c.new_categories === 1 ? 'y' : 'ies'}` : ''].filter(Boolean);
    return bits.length ? `Added ${bits.join(', ')}` + (c.changed ? ` and updated ${c.changed} setting${c.changed === 1 ? '' : 's'}.` : '.') : i18n.t('{changed, plural, one {Updated # setting.} other {Updated # settings.}}', { changed: c.changed });
}
function applyLabel(model: { adds: unknown[]; changes: unknown[] }): string {
    const n = model.adds.length, c = model.changes.length;
    if (n > 0) return (c ? i18n.t('{n, plural, one {Add # item and change {c}} other {Add # items and change {c}}}', { c, n }) : i18n.t('{n, plural, one {Add # item} other {Add # items}}', { n }));
    return c > 0 ? i18n.t('{c, plural, one {Change # thing} other {Change # things}}', { c }) : i18n.t('Apply');
}

export { templateIcon };
export default ApplyTemplateDialog;
