import React, { useState } from 'react';
import { Cloud, Play, Wrench, Zap } from 'lucide-react';
import type { AutomationDoc } from '@cipherline/shared';
import { ClButton, ClInput, ClSelect } from '../../../cl';
import { browserZone } from '../automationBuilderModel';
import { ZoneField } from './StepFields';
import { RECIPES, recipeDefaults, recipeDoc, recipeInUse, recipeProblem, recipeRoleChoices, type Recipe, type RecipeAnswers, type RecipeNeed } from '../automationRecipes';
import { RUNS_ON_SERVER, STATUS_WORD, channelsOfKind, mapAutomationError, statusOf, unitWord, type AutomationRowView, type SimulateResult } from '../automationsModel';
import { SimulatePanel } from './SimulatePanel';
import type { BuilderCtx, SaveResult, SimState } from './types';
import { pickOrCreateRole, withCreateRole } from './roleCreateOption';
import { t, tDynamic } from '../../../../i18n';

const NONE = '';
/** 0 -> "12 AM (midnight)", 13 -> "1 PM". */
const hourLabel = (h: number): string => (h === 0 ? t('12 AM (midnight)') : h === 12 ? t('12 PM (noon)') : h < 12 ? t('{h} AM', { h }) : t('{count} PM', { count: h - 12 }));

const NeedField: React.FC<{ recipe: Recipe; need: RecipeNeed; value: string; ctx: BuilderCtx; onChange: (v: string) => void }> = ({ recipe, need, value, ctx, onChange }) => {
    const label = t('{needLabel} for {recipeTitle}', { needLabel: need.label, recipeTitle: recipe.title });
    const wrap = (control: React.ReactNode) => <label className="mab-need"><span className="mab-flabel">{(need.optional ? t('{needLabel} (optional)', { needLabel: need.label }) : t('{needLabel}', { needLabel: need.label }))}</span>{control}{need.hint && <span className="mcm-hint">{need.hint}</span>}</label>;
    if (need.kind === 'role') {
        const list = recipeRoleChoices(need, ctx.grantable, ctx.anyRole).map(r => ({ value: r.role_id, label: r.name }));
        // A role to hand out can be made right here ("+ Create a role…" last); a role a trigger only looks at cannot.
        const options = need.scope === 'any' ? list : withCreateRole(list, ctx);
        return <div className="mab-need"><span className="mab-flabel">{need.label}</span><ClSelect<string> ariaLabel={label} className="mcm-pick" placeholder={t('Pick a role')} value={value} options={options} onChange={v => pickOrCreateRole(v, ctx, onChange)} />{need.hint && <span className="mcm-hint">{need.hint}</span>}</div>;
    }
    if (need.kind === 'channel') {
        const list = channelsOfKind(ctx.channels, need.channelKind === 'voice' ? 'voice' : 'text').map(c => ({ value: c.channel_id, label: c.name }));
        const options = need.optional ? [{ value: NONE, label: t('Any voice channel') }, ...list] : list;
        return <div className="mab-need"><span className="mab-flabel">{(need.optional ? t('{needLabel} (optional)', { needLabel: need.label }) : t('{needLabel}', { needLabel: need.label }))}</span><ClSelect<string> ariaLabel={label} className="mcm-pick" placeholder={t('Pick a channel')} value={value} options={options} onChange={onChange} />{need.hint && <span className="mcm-hint">{need.hint}</span>}</div>;
    }
    if (need.kind === 'number' && need.key === 'hour') {
        const hours = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h) }));
        return <div className="mab-need"><span className="mab-flabel">{need.label}</span><ClSelect<string> ariaLabel={label} className="mcm-pick" value={value} options={hours} onChange={onChange} />{need.hint && <span className="mcm-hint">{need.hint}</span>}</div>;
    }
    if (need.kind === 'number') return wrap(<span className="mab-num-unit"><ClInput type="number" inputMode="numeric" className="mab-num" aria-label={label} min={need.min} max={need.max} value={value} onChange={e => onChange(e.target.value)} />{need.unit && <span className="mcm-hint">{unitWord(need.unit, value)}</span>}</span>);
    if (need.key === 'tz') return <div className="mab-need"><span className="mab-flabel">{need.label}</span><ZoneField value={value} label={label} onChange={onChange} />{need.hint && <span className="mcm-hint">{need.hint}</span>}</div>;
    return wrap(<ClInput className="mab-text" aria-label={label} value={value} onChange={e => onChange(e.target.value)} />);
};

const RecipeCard: React.FC<{
    recipe: Recipe; have: AutomationRowView | null; ctx: BuilderCtx; atCap: boolean; busyAny: boolean;
    onAdd: (doc: AutomationDoc, recipe: Recipe, mode: 'on' | 'test') => Promise<SaveResult>; onSimulate: (doc: AutomationDoc) => Promise<SimulateResult>; onSeeYours: () => void;
    /** Only one recipe shows its questions at a time, so an open card never stretches its neighbours (owner: "elements are big so they push others down"). */
    open: boolean; onOpen: (open: boolean) => void;
}> = ({ recipe, have, ctx, atCap, busyAny, onAdd, onSimulate, onSeeYours, open, onOpen }) => {
    const [answers, setAnswers] = useState<RecipeAnswers>(() => recipeDefaults(recipe.id, browserZone()));
    const [err, setErr] = useState<string | null>(null);
    const [sim, setSim] = useState<SimState>({ phase: 'idle' });
    const [busy, setBusy] = useState<'on' | 'test' | null>(null);
    const set = (k: string, v: string) => { setAnswers(a => ({ ...a, [k]: v })); setErr(null); setSim({ phase: 'idle' }); };
    const st = have ? statusOf(have) : null;

    const add = async (mode: 'on' | 'test') => {
        const problem = recipeProblem(recipe.id, answers);
        if (problem) { setErr(problem); return; }
        setBusy(mode); setErr(null);
        const r = await onAdd(recipeDoc(recipe.id, answers, mode), recipe, mode);
        setBusy(null);
        if (!r.ok) setErr(r.message);
    };
    const check = async () => {
        const problem = recipeProblem(recipe.id, answers);
        if (problem) { setErr(problem); return; }
        setErr(null); setSim({ phase: 'busy' });
        try { setSim({ phase: 'done', result: await onSimulate(recipeDoc(recipe.id, answers, 'test')) }); }
        catch (e) { setSim({ phase: 'idle' }); setErr(mapAutomationError(e).message); }
    };

    // One footer pattern on every collapsed card (state text left, one button right); the actions live in the opened set-up view.
    const expanded = open && !have;
    // An opened recipe takes a whole row (the grid repacks around it), so bring it into view where it landed.
    const liRef = React.useRef<HTMLLIElement>(null);
    React.useEffect(() => { if (open) liRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); }, [open]);
    return (
        <li ref={liRef} className={`mcm-card${open ? ' is-open' : ''}`} data-testid={`mcm-recipe-${recipe.id}`}>
            <div className="mcm-card-head">
                <span className="mcm-ico" aria-hidden="true"><Zap size={16} /></span>
                {have && st && <span className={`mk-tag is-${st === 'on' ? 'on' : st === 'test' ? 'test' : st === 'paused' ? 'attention' : 'off'}`}>{STATUS_WORD[st]}</span>}
            </div>
            <h3 className="mcm-card-title" title={recipe.title}>{recipe.title}</h3>
            <p className="mcm-card-body" title={recipe.blurb}>{recipe.blurb}</p>
            <p className="mcm-runs"><Cloud size={13} aria-hidden="true" /> {tDynamic(RUNS_ON_SERVER)}</p>
            {!have && expanded && recipe.needs.map(n => <NeedField key={n.key} recipe={recipe} need={n} ctx={ctx} value={answers[n.key] ?? ''} onChange={v => set(n.key, v)} />)}
            {!have && expanded && recipe.id === 'warn_timeout' && ctx.ladder && <p className="mcm-hint mab-ladder-overlap" role="note" data-testid="recipe-ladder-overlap">{t('Your warning ladder already does this. {ladder} Turning this on as well would punish the same warnings twice. Change the ladder in Safety → Who moderates → Warnings & timeouts instead.', { ladder: ctx.ladder })}</p>}
            {!have && expanded && recipe.needs.some(n => n.kind === 'role' && n.scope !== 'any') && ctx.grantable.length === 0 && <p className="mcm-hint">{ctx.createRole ? t('No role can be handed out automatically yet. Choose Create a role in the list to make one.') : t('No role can be handed out automatically yet. Roles with powerful permissions are never offered.')}</p>}
            {err && <p className="mcm-err" role="alert">{err}</p>}
            {!have && expanded && <SimulatePanel state={sim} fallbackTz={answers.tz} testId={`mab-sim-${recipe.id}`} />}
            <div className="mcm-card-foot">
                {have ? (
                    <><span className="mcm-hint mcm-needs mcm-added">{t('Added')}</span><ClButton size="sm" variant="ghost" onClick={onSeeYours}>{t('See it in Yours')}</ClButton></>
                ) : !expanded ? (
                    <><span className="mcm-hint mcm-needs">{recipe.needs.length === 0 ? t('Ready to turn on') : t('{count, plural, one {1 question to answer} other {# questions to answer}}', { count: recipe.needs.length })}</span>
                        <ClButton size="sm" variant="ghost" aria-expanded={false} onClick={() => onOpen(true)}>{t('Set up')}</ClButton></>
                ) : (
                    <>
                        <button type="button" className="mk-link mcm-close" onClick={() => onOpen(false)}>{t('Close')}</button>
                        <span className="mab-card-links">
                            <button type="button" className="mk-link" disabled={sim.phase === 'busy' || busyAny} onClick={() => void check()}><Play size={12} aria-hidden="true" /> {(sim.phase === 'busy' ? t('Checking') : t('Check first'))}</button>
                            <button type="button" className="mk-link" disabled={busyAny || atCap} onClick={() => void add('test')}>{(busy === 'test' ? t('Adding') : t('Add as Test only'))}</button>
                        </span>
                        <ClButton size="sm" variant="primary" loading={busy === 'on'} disabled={busyAny || atCap} onClick={() => void add('on')}>{t('Turn on')}</ClButton>
                    </>
                )}
            </div>
        </li>
    );
};

/** The front door (SPEC 5.14): nine recipes, each saying where it runs, one click to turn on, a role or channel picker only where the recipe needs one. */
export const RecipeGallery: React.FC<{
    rows: readonly AutomationRowView[]; ctx: BuilderCtx; atCap: boolean;
    onAdd: (doc: AutomationDoc, recipe: Recipe, mode: 'on' | 'test') => Promise<SaveResult>; onSimulate: (doc: AutomationDoc) => Promise<SimulateResult>;
    onSeeYours: () => void; onBuild: () => void;
}> = ({ rows, ctx, atCap, onAdd, onSimulate, onSeeYours, onBuild }) => {
    const [pending, setPending] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const guarded = async (doc: AutomationDoc, recipe: Recipe, mode: 'on' | 'test') => { setPending(true); try { return await onAdd(doc, recipe, mode); } finally { setPending(false); } };
    return (
        <>
            <ul className="mcm-grid" aria-label={t('Recipes')} data-testid="mcm-recipes">
                {RECIPES.map(r => <RecipeCard key={r.id} recipe={r} have={recipeInUse(r.id, rows)} ctx={ctx} atCap={atCap} busyAny={pending} onAdd={guarded} onSimulate={onSimulate} onSeeYours={onSeeYours}
                    open={openId === r.id} onOpen={o => setOpenId(o ? r.id : null)} />)}
            </ul>
            <section className="mab-adv" aria-label={t('Build your own')} data-testid="mab-advanced">
                <span className="mcm-ico" aria-hidden="true"><Wrench size={16} /></span>
                <div className="mab-adv-text">
                    <strong>{t('Build your own')}</strong>
                    <span className="mcm-hint">{t('When something happens, if these are true, do that. It starts as Test only for 24 hours and you can check it first without changing anything.')}</span>
                </div>
                <ClButton size="sm" variant="primary" disabled={atCap} onClick={onBuild}>{t('Start building')}</ClButton>
            </section>
        </>
    );
};
