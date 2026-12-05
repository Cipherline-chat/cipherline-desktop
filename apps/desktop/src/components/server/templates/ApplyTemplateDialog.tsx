import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Layers, Loader2, Undo2, Upload } from 'lucide-react';
import { BLUEPRINT_FEATURES_DESKTOP, visibleTemplates, type BlueprintCapabilities, type BlueprintPart, type BlueprintV1, type Resolution, type TemplateEntry } from '@cipherline/shared';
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
import { TemplateDiffReview } from './TemplateDiffReview';
import '../../../styles/dialog-server.css';
import '../../../styles/templates.css';

type Step = 'pick' | 'parts' | 'review' | 'applying' | 'done';
const STEP_LABEL: Record<'pick' | 'parts' | 'review' | 'done', string> = { pick: 'Choose', parts: 'Parts', review: 'Review', done: 'Done' };

interface Source { kind: 'template' | 'file'; id?: string; title: string; blueprint: BlueprintV1 }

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
    const idem = useRef(newIdempotencyKey());
    useEffect(() => { if (openFilePicker) fileRef.current?.click(); }, [openFilePicker]);

    const live = useMemo(() => (capabilities ? capabilities.live.filter((t) => (BLUEPRINT_FEATURES_DESKTOP as readonly string[]).includes(t)) : []), [capabilities]);
    const templates = useMemo<TemplateEntry[]>(() => visibleTemplates(live), [live]);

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
        const s: Source = { kind: 'file', title: parsed.doc.meta.title, blueprint: parsed.doc };
        setSource(s); setParts(new Set(availableParts(parsed.doc))); setChoices({}); setProblems([]); setStep('parts');
    };

    // ---------------------------------------------------------------- step 2 -> 3

    const toReview = async () => { if (source && (await refresh(parts, merge, choices, source))) { setTyped(''); setNotice(null); setStep('review'); } };
    const onChoose = async (ref: string, r: Resolution) => { if (!source) return; const next = { ...choices, [ref]: r }; setChoices(next); await refresh(parts, merge, next, source); };
    const onMerge = async (m: typeof merge) => { if (!source) return; setMerge(m); await refresh(parts, m, choices, source); };

    // ---------------------------------------------------------------- step 4: apply

    const model = useMemo(() => (plan ? reviewModel(plan.plan, source?.title ?? '') : null), [plan, source]);
    const confirmReason = plan ? typeToConfirmReason(plan.plan) : null;
    const hasSafetyChange = !!plan?.plan.ops.some((o) => o.op === 'set_safety');
    const canApply = !!plan && plan.can_apply && !busy && !!model && !model.nothingToDo && (!confirmReason || confirmMatches(typed, source?.title ?? ''));

    const undoNow = useCallback(async (applyId: string, title: string) => {
        try { await api.undo(server.server_id, applyId); toast.push({ kind: 'success', message: `Undone: ${title}. What it added is removed and what it changed is back.` }); }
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
            toast.push({ kind: 'success', message: `Template applied: ${res.title}`, durationMs: 10_000, action: { label: 'Undo', onClick: () => { void undoNow(res.apply_id, res.title); } } });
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
        <ClModal open={!closing} onClose={handleClose} width={step === 'pick' ? 760 : 640} label="Apply a template" cardClassName="dlg-card dlg-card--srv dlg-card--tpl">
            <DialogHeader icon={<Layers size={18} strokeWidth={2.2} />} title={step === 'done' ? 'Template applied' : 'Apply a template'} subtitle={`${server.name}. Nothing is deleted, and you can undo it.`} />
            <DialogBody>
                <ol className="tpl-apply-steps" aria-label="Steps">{crumbs.map((c) => <li key={c} aria-current={c === current ? 'step' : undefined}>{STEP_LABEL[c]}</li>)}</ol>

                {step === 'pick' && (
                    <>
                        <TemplateGallery templates={templates} mode="apply" onChoose={choose} emptyNote={capabilities ? 'No templates are available on this server’s version of Cipherline yet. You can still import a setup file.' : 'Couldn’t check which templates are available. You can still import a setup file.'} />
                        <input ref={fileRef} type="file" accept=".json,application/json" hidden data-testid="tpl-file-input" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
                        {problems.length > 0 && (
                            <div role="alert" style={{ marginTop: 12 }}>
                                <div className="tpl-group-title"><Upload size={12} aria-hidden="true" /> That file can’t be used</div>
                                <ul className="tpl-problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
                            </div>
                        )}
                    </>
                )}

                {step === 'parts' && source && (
                    <>
                        <div className="tpl-group-title">What should be applied from <b>{source.title}</b>?</div>
                        <div className="tpl-parts" role="group" aria-label="Parts">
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
                        <TemplateDiffReview model={model} safetyMerge={merge} hasSafetyChange={hasSafetyChange} onMerge={(m) => void onMerge(m)} onChoose={(r, c) => void onChoose(r, c)} warnings={plan.warnings} notice={notice} />
                        {confirmReason && plan.can_apply && !model.nothingToDo && (
                            <div className="tpl-confirm" data-testid="tpl-type-confirm">
                                <div className="tpl-confirm-msg">{confirmReason} To apply it, type <b>{source?.title}</b> below.</div>
                                <ClInput value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" aria-label={`Type ${source?.title} to confirm`} placeholder={source?.title} data-testid="tpl-type-input" />
                            </div>
                        )}
                    </>
                )}

                {step === 'applying' && (
                    <ol className="tpl-steps" aria-live="polite" data-testid="tpl-applying">
                        <li className="tpl-step" data-state="run"><span className="tpl-step-dot"><Loader2 size={13} className="tpl-spin" /></span><span>Applying to your server (a backup is taken first)</span></li>
                        {plan?.plan.ops.some((o) => o.op === 'publish_rules') && <li className="tpl-step" data-state="wait"><span className="tpl-step-dot" /><span>Signing your filters on this device</span></li>}
                    </ol>
                )}

                {step === 'done' && result && (
                    <div data-testid="tpl-done">
                        <ol className="tpl-steps">
                            <li className="tpl-step" data-state="done"><span className="tpl-step-dot"><Check size={13} /></span><span>{summaryLine(result.apply)}</span></li>
                            {result.outcome && describeOutcome(result.outcome).lines.map((l) => <li className="tpl-step" data-state={result.outcome!.pending ? 'fail' : 'done'} key={l}><span className="tpl-step-dot"><Check size={13} /></span><span>{l}</span></li>)}
                        </ol>
                        <div className="tpl-note" style={{ marginTop: 10 }}>You can undo this for 7 days from Server Settings, or restore the backup taken just before.</div>
                    </div>
                )}
            </DialogBody>
            {err && <DialogError>{err}</DialogError>}
            {step === 'pick' && <DialogFooter hint="Free for every account."><ClButton variant="ghost" size="sm" onClick={handleClose}>Cancel</ClButton></DialogFooter>}
            {step === 'parts' && (
                <DialogFooter hint={parts.size ? `${parts.size} part${parts.size === 1 ? '' : 's'} selected` : 'Choose at least one part'}>
                    <ClButton variant="ghost" size="sm" onClick={() => setStep('pick')}><ArrowLeft size={14} aria-hidden="true" style={{ marginRight: 4 }} />Back</ClButton>
                    <span data-testid="tpl-to-review" style={{ display: 'contents' }}><ClButton size="sm" disabled={parts.size === 0 || busy} loading={busy} onClick={() => void toReview()}>Review changes</ClButton></span>
                </DialogFooter>
            )}
            {step === 'review' && plan && model && (
                <DialogFooter hint={plan.can_apply ? (model.nothingToDo ? 'Already in place' : 'A backup is taken first') : 'Fix the items above to continue'}>
                    <ClButton variant="ghost" size="sm" onClick={() => setStep('parts')}><ArrowLeft size={14} aria-hidden="true" style={{ marginRight: 4 }} />Back</ClButton>
                    <span data-testid="tpl-apply" style={{ display: 'contents' }}><ClButton size="sm" disabled={!canApply} onClick={() => void apply()}>{applyLabel(model)}</ClButton></span>
                </DialogFooter>
            )}
            {step === 'applying' && <DialogFooter hint="Don’t close this window"><ClButton size="sm" disabled loading>Applying…</ClButton></DialogFooter>}
            {step === 'done' && result && (
                <DialogFooter hint={result.outcome?.pending ? 'Some steps are left: Settings → Overview shows “Finish setting up”.' : undefined}>
                    {onOpenBackups && <ClButton variant="ghost" size="sm" onClick={() => { handleClose(); onOpenBackups(); }}>Restore from backup…</ClButton>}
                    <ClButton variant="ghost" size="sm" onClick={() => void undoNow(result.apply.apply_id, result.apply.title).then(handleClose)}><Undo2 size={14} aria-hidden="true" style={{ marginRight: 4 }} />Undo</ClButton>
                    <ClButton size="sm" onClick={handleClose}>Done</ClButton>
                </DialogFooter>
            )}
        </ClModal>
    );
};

function summaryLine(r: ApplyResult): string {
    const c = r.counts;
    const bits = [c.new_channels ? `${c.new_channels} channel${c.new_channels === 1 ? '' : 's'}` : '', c.new_roles ? `${c.new_roles} role${c.new_roles === 1 ? '' : 's'}` : '', c.new_categories ? `${c.new_categories} categor${c.new_categories === 1 ? 'y' : 'ies'}` : ''].filter(Boolean);
    return bits.length ? `Added ${bits.join(', ')}` + (c.changed ? ` and updated ${c.changed} setting${c.changed === 1 ? '' : 's'}.` : '.') : `Updated ${c.changed} setting${c.changed === 1 ? '' : 's'}.`;
}
function applyLabel(model: { adds: unknown[]; changes: unknown[] }): string {
    const n = model.adds.length, c = model.changes.length;
    if (n > 0) return `Add ${n} item${n === 1 ? '' : 's'}${c ? ` and change ${c}` : ''}`;
    return c > 0 ? `Change ${c} thing${c === 1 ? '' : 's'}` : 'Apply';
}

export { templateIcon };
export default ApplyTemplateDialog;
