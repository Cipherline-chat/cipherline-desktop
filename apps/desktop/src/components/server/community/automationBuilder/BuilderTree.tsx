import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Plus, X } from 'lucide-react';
import type { AutomationAction, AutomationConditionLeaf, AutomationDocV2, AutomationIfStep, AutomationStep, ConditionNode } from '@cipherline/shared';
import { isIfStep } from '@cipherline/shared';
import { ClButton, ClSegment, ClSelect } from '../../../cl';
import {
    actionOptionsAt, conditionOptionsAt, newAction, newLeaf, nodePhrase, optionLabel, setField, type BuilderOption, type Problem,
} from '../automationBuilderModel';
import { capFirst } from '../automationsModel';
import {
    addCondition, addGroup, addOtherwise, addStep, canAddAction, canAddCondition, canAddIf, distinctKinds, getAt, groupAllowsSubgroup, groupKids,
    groupModeOf, isGroupNode, isNegatedLeaf, leafPathOf, liveInfo, moveStep, newIfStep, nodeKindOf, removeCondition, removeOtherwise, removeStep,
    setAt, setGroupMode, setNegated, splitLast, updateAt, type Gate, type KindSet,
} from '../automationTree';
import { ProblemLine, StepBlock } from './StepBlock';
import type { BuilderCtx } from './types';
import { t } from '../../../../i18n';

/** What every part of the v2 builder shares: the draft, what can reach each point, where each problem is shown, and how to change things. */
export interface Kit {
    doc: AutomationDocV2;
    ctx: BuilderCtx;
    live: ReadonlyMap<string, KindSet>;
    docKinds: KindSet;
    placed: ReadonlyMap<string, Problem[]>;
    /** Two or more triggers. */
    several: boolean;
    kindChoices: Array<{ value: string; label: string }>;
    /** The viewer's zone: where a new time or day condition starts. */
    tz: string;
    /** Bumped on every remove / move / wrap, so lists re-key and nothing keeps a neighbour's half-typed text. */
    rev: number;
    /** Apply a change. `focus` is the `data-fk` of what gets focus next (`sel` picks a control inside it). */
    change: (next: AutomationDocV2 | ((d: AutomationDocV2) => AutomationDocV2), opts?: { focus?: string; sel?: string; structural?: boolean }) => void;
    onFix: (p: Problem) => void;
    ifLabel: (path: string) => string;
    confirm: (c: { title: string; message: string; confirmLabel: string; run: () => void }) => void;
}

const problemsAt = (k: Kit, ...paths: string[]): Problem[] => paths.flatMap(p => k.placed.get(p) ?? []);
/** Problems for a block that is drawn as one piece (it owns every path below it). */
const problemsUnder = (k: Kit, path: string): Problem[] => [...k.placed.entries()].filter(([a]) => a === path || a.startsWith(`${path}.`) || a.startsWith(`${path}[`)).flatMap(([, v]) => v);
const LimitNote: React.FC<{ gates: Gate[] }> = ({ gates }) => {
    const why = [...new Set(gates.flatMap(g => (g.ok ? [] : [g.reason])))];
    return why.length ? <span className="mcm-hint mab-limit" data-testid="mab-limit">{why.join(' ')}</span> : null;
};
/** Where focus goes when a condition is removed: its group's add control, or (when the group went too) the parent's. */
const addAfterRemove = (next: AutomationDocV2, groupPath: string): string => (getAt(next, groupPath) !== undefined || groupPath === 'when' ? `${groupPath}:add` : `${groupPath.replace(/\.(all|any)\[\d+\]$/, '')}:add`);
const listOfPath = (stepPath: string): string => splitLast(stepPath)?.list ?? 'steps';

// ── Conditions ──────────────────────────────────────────────────────────────────────────────────────

const LeafRow: React.FC<{ k: Kit; slot: string; label: string; removeLabel: string }> = ({ k, slot, label, removeLabel }) => {
    const { doc } = k;
    const neg = isNegatedLeaf(getAt(doc, slot));
    const lp = leafPathOf(doc, slot);
    const leaf = getAt(doc, lp) as AutomationConditionLeaf;
    const options = conditionOptionsAt(liveInfo(k.live.get(slot) ?? k.docKinds), k.kindChoices).filter(o => o.id !== 'trigger_is' || o.available || o.id === leaf.type);
    const groupPath = (splitLast(slot)?.list ?? 'when').replace(/\.(all|any)$/, '');
    return (
        <StepBlock label={label} fk={slot} stepKey={`${slot}:${leaf.type}:${k.rev}`} options={options} currentId={leaf.type} step={leaf} ctx={k.ctx}
            problems={problemsAt(k, slot, ...(lp !== slot ? [lp] : []))} several={k.several} onFix={k.onFix}
            sense={{ negated: neg, onChange: v => k.change(d => setNegated(d, slot, v)) }}
            onPick={id => k.change(d => setAt(d, slot, newLeaf(id, { tz: k.tz, kinds: distinctKinds(d) })))}
            onField={(key, v) => k.change(d => updateAt(d, leafPathOf(d, slot), x => setField(x as object, key, v)))}
            removeLabel={removeLabel}
            onRemove={() => { const next = removeCondition(doc, slot); k.change(next, { structural: true, focus: addAfterRemove(next, groupPath) }); }} />
    );
};

/** A condition the builder does not draw as a row (made elsewhere, e.g. "not" around a whole group): read in words, removable. */
const OddCondition: React.FC<{ k: Kit; slot: string; label: string; removeLabel: string }> = ({ k, slot, label, removeLabel }) => {
    const node = getAt(k.doc, slot) as ConditionNode;
    const groupPath = (splitLast(slot)?.list ?? 'when').replace(/\.(all|any)$/, '');
    return (
        <div className="mab-step" role="group" aria-label={label} data-fk={slot}>
            <div className="mab-step-top">
                <span className="mab-odd">{capFirst(nodePhrase(node, k.ctx.names, x => x))}</span>
                <button type="button" className="mk-iconbtn" aria-label={removeLabel} title={t('Remove')}
                    onClick={() => { const next = removeCondition(k.doc, slot); k.change(next, { structural: true, focus: addAfterRemove(next, groupPath) }); }}><X size={16} /></button>
            </div>
            <p className="mcm-hint">{t('This condition was built somewhere else, so it can only be read and removed here.')}</p>
            {problemsUnder(k, slot).map(p => <ProblemLine key={`${p.path}:${p.code}`} p={p} onFix={k.onFix} />)}
        </div>
    );
};

/**
 * A condition group: "All of these" / "Any of these" (shown once there are two or more, and always on a sub-group), its conditions, one
 * level of sub-groups ("+ Add a group", top level only) and the add controls. The gate's group is created by its first condition.
 */
export const ConditionGroup: React.FC<{
    k: Kit; path: string; ariaLabel: string; name: string; prefix: string; groupPrefix: string; addLabel: string; removeItemLabel: (n: number) => string;
    onRemoveGroup?: () => void;
}> = ({ k, path, ariaLabel, name, prefix, groupPrefix, addLabel, removeItemLabel, onRemoveGroup }) => {
    const { doc } = k;
    const [blocked, setBlocked] = useState<string | null>(null);
    const g = getAt(doc, path);
    const mode = groupModeOf(g);
    const kids = g === undefined ? [] : groupKids(g);
    const top = groupAllowsSubgroup(path);
    const appendSlot = `${path}.${mode}[${kids.length}]`;
    const addOptions = conditionOptionsAt(liveInfo(k.live.get(appendSlot) ?? k.docKinds), k.kindChoices).filter(o => o.id !== 'trigger_is' || o.available);
    const canCond = canAddCondition(doc);
    const add = (id: string) => {
        const o = addOptions.find(x => x.id === id);
        if (!o) return;
        if (!o.available) { setBlocked(o.blockedReason); return; }
        setBlocked(null);
        const r = addCondition(doc, path, newLeaf(id, { tz: k.tz, kinds: distinctKinds(doc) }));
        k.change(r.doc, { focus: r.path });
    };
    let ci = 0, gi = 0;
    return (
        <div className={`mab-group${top ? '' : ' is-sub'}`} role="group" aria-label={ariaLabel} data-fk={path}>
            {(!top || kids.length >= 2) && (
                <div className="mab-group-head">
                    {!top && <span className="mab-group-name">{name}</span>}
                    <div className="mab-mode" role="group" aria-label={t('{name}: how they combine', { name })}>
                        <ClSegment<'all' | 'any'> options={[{ value: 'all', label: t('All of these') }, { value: 'any', label: t('Any of these') }]} value={mode} onChange={m => k.change(d => setGroupMode(d, path, m))} />
                    </div>
                    {onRemoveGroup && <button type="button" className="mk-iconbtn" aria-label={t('Remove {name}', { name })} title={t('Remove')} onClick={onRemoveGroup}><X size={16} /></button>}
                </div>
            )}
            {kids.map((c, i) => {
                const slot = `${path}.${mode}[${i}]`;
                const key = `${i}:${k.rev}`;
                if (isGroupNode(c)) {
                    gi++;
                    const gName = `${groupPrefix} ${gi}`;
                    return (
                        <ConditionGroup key={key} k={k} path={slot} ariaLabel={gName} name={gName} prefix={t('{gName}, condition', { gName })} groupPrefix={`${gName}, group`}
                            addLabel={`Add a condition to ${gName}`} removeItemLabel={n => `Remove ${gName}, condition ${n}`}
                            onRemoveGroup={() => { const next = removeCondition(doc, slot); k.change(next, { structural: true, focus: addAfterRemove(next, path) }); }} />
                    );
                }
                ci++;
                const label = `${prefix} ${ci}`;
                return nodeKindOf(c) === 'leaf' || isNegatedLeaf(c)
                    ? <LeafRow key={key} k={k} slot={slot} label={label} removeLabel={removeItemLabel(ci)} />
                    : <OddCondition key={key} k={k} slot={slot} label={label} removeLabel={removeItemLabel(ci)} />;
            })}
            {problemsAt(k, path).map(p => <ProblemLine key={`${p.path}:${p.code}`} p={p} onFix={k.onFix} />)}
            <div className="mab-addrow" data-fk={`${path}:add`}>
                <ClSelect<string> ariaLabel={addLabel} className="mab-add" placeholder={t('+ Add a condition')} value="" disabled={!canCond.ok}
                    options={addOptions.map(o => ({ value: o.id, label: optionLabel(o, k.several), triggerLabel: '+ Add a condition' }))} onChange={add} />
                {top && (
                    <button type="button" className="mk-link" disabled={!canCond.ok} aria-label={path === 'when' ? t('Add a group') : t('Add a group to {name}', { name })}
                        onClick={() => { const r = addGroup(doc, path); k.change(r.doc, { focus: `${r.path}:add` }); }}>{t('+ Add a group')}</button>
                )}
                <LimitNote gates={[canCond]} />
            </div>
            {blocked && <p className="mcm-hint mab-blocked" role="status">{blocked}</p>}
        </div>
    );
};

// ── Steps ───────────────────────────────────────────────────────────────────────────────────────────

type Move = { up?: () => void; down?: () => void } | undefined;

const IfBlock: React.FC<{ k: Kit; path: string; move: Move }> = ({ k, path, move }) => {
    const { doc } = k;
    const s = getAt(doc, path) as AutomationIfStep;
    const label = k.ifLabel(path);
    const has = (list?: AutomationStep[]) => (list?.length ?? 0) > 0;
    const removeIf = () => {
        const run = () => k.change(d => removeStep(d, path), { structural: true, focus: `${listOfPath(path)}:add` });
        if (has(s.then) || has(s.else)) k.confirm({ title: t('Remove {label}?', { label }), message: t('Its conditions and every step inside it go too.'), confirmLabel: t('Remove {label}', { label }), run });
        else run();
    };
    const dropElse = () => {
        const run = () => k.change(d => removeOtherwise(d, path), { structural: true, focus: `${path}:else` });
        if (has(s.else)) k.confirm({ title: t('Remove “Otherwise” from {label}?', { label }), message: t('The steps under “Otherwise” go too.'), confirmLabel: t('Remove “Otherwise”'), run });
        else run();
    };
    return (
        <div className="mab-if" role="group" aria-label={label} data-fk={path}>
            <div className="mab-if-top">
                <span className="mab-if-name">{label}</span>
                {move && (
                    <span className="mab-move">
                        <button type="button" className="mk-iconbtn" aria-label={t('Move {label} up', { label })} title={t('Move up')} disabled={!move.up} onClick={move.up}><ChevronUp size={16} /></button>
                        <button type="button" className="mk-iconbtn" aria-label={t('Move {label} down', { label })} title={t('Move down')} disabled={!move.down} onClick={move.down}><ChevronDown size={16} /></button>
                    </span>
                )}
                <button type="button" className="mk-iconbtn" aria-label={t('Remove {label}', { label })} title={t('Remove')} onClick={removeIf}><X size={16} /></button>
            </div>
            {problemsAt(k, path).map(p => <ProblemLine key={`${p.path}:${p.code}`} p={p} onFix={k.onFix} />)}
            <ConditionGroup k={k} path={`${path}.if`} ariaLabel={t('{label}: conditions', { label })} name={label} prefix={t('{label}, condition', { label })} groupPrefix={`${label}, group`}
                addLabel={`Add a condition to ${label}`} removeItemLabel={n => `Remove ${label}, condition ${n}`} />
            <div className="mab-branch" role="group" aria-label={t('{label}: then', { label })}>
                <span className="mab-branch-h">{t('Then')}</span>
                <StepList k={k} path={`${path}.then`} labelFor={j => `${label}, then ${j + 1}`} addLabel={`Add a step to ${label}, then`} scope={`${label}, then`} />
            </div>
            {Array.isArray(s.else) ? (
                <div className="mab-branch is-else" role="group" aria-label={t('{label}: otherwise', { label })}>
                    <div className="mab-branch-head">
                        <span className="mab-branch-h">{t('Otherwise')}</span>
                        <button type="button" className="mk-link" aria-label={t('Remove “Otherwise” from {label}', { label })} onClick={dropElse}>{t('Remove “Otherwise”')}</button>
                    </div>
                    <StepList k={k} path={`${path}.else`} labelFor={j => `${label}, otherwise ${j + 1}`} addLabel={`Add a step to ${label}, otherwise`} scope={`${label}, otherwise`} />
                </div>
            ) : (
                <div className="mab-addrow" data-fk={`${path}:else`}>
                    <button type="button" className="mk-link" aria-label={t('Add “Otherwise” to {label}', { label })} onClick={() => k.change(d => addOtherwise(d, path), { focus: `${path}.else:add` })}>{t('+ Add “Otherwise”')}</button>
                </div>
            )}
        </div>
    );
};

/**
 * A list of steps run one after another (the top level, or one way of an If): actions and Ifs, each movable, then the add controls. A limit
 * that is reached shows its add control disabled with the reason beside it.
 */
export const StepList: React.FC<{ k: Kit; path: string; labelFor: (i: number) => string; addLabel: string; scope: string }> = ({ k, path, labelFor, addLabel, scope }) => {
    const { doc } = k;
    const [blocked, setBlocked] = useState<string | null>(null);
    const raw = getAt(doc, path);
    const steps: AutomationStep[] = Array.isArray(raw) ? raw : [];
    const top = path === 'steps';
    const addOptions: BuilderOption[] = actionOptionsAt(liveInfo(k.live.get(path) ?? k.docKinds));
    const canAct = canAddAction(doc, path);
    const canIf = canAddIf(doc, path);
    const mv = (i: number, dir: -1 | 1) => {
        const r = moveStep(doc, `${path}[${i}]`, dir);
        k.change(r.doc, { structural: true, focus: r.path, sel: dir < 0 ? '[aria-label$=" up"]' : '[aria-label$=" down"]' });
    };
    const moveFor = (i: number): Move => (steps.length < 2 ? undefined : { up: i > 0 ? () => mv(i, -1) : undefined, down: i < steps.length - 1 ? () => mv(i, 1) : undefined });
    const add = (id: string) => {
        const o = addOptions.find(x => x.id === id);
        if (!o) return;
        if (!o.available) { setBlocked(o.blockedReason); return; }
        setBlocked(null);
        const r = addStep(doc, path, newAction(id));
        k.change(r.doc, { focus: r.path });
    };
    return (
        <div className="mab-steps" data-fk={path}>
            {steps.length === 0 && <p className="mcm-hint mab-empty">{t('Nothing here yet.')}</p>}
            {steps.map((s, i) => {
                const sp = `${path}[${i}]`;
                const key = `${i}:${k.rev}`;
                if (isIfStep(s)) return <IfBlock key={key} k={k} path={sp} move={moveFor(i)} />;
                const a = s as AutomationAction;
                const label = labelFor(i);
                const options = actionOptionsAt(liveInfo(k.live.get(sp) ?? k.docKinds));
                return (
                    <StepBlock key={key} label={label} fk={sp} stepKey={`${sp}:${a.type}:${k.rev}`} options={options} currentId={a.type} step={a} ctx={k.ctx}
                        problems={problemsAt(k, sp)} several={k.several} onFix={k.onFix} move={moveFor(i)}
                        onPick={id => k.change(d => setAt(d, sp, newAction(id)))}
                        onField={(key2, v) => k.change(d => updateAt(d, sp, x => setField(x as object, key2, v)))}
                        removeLabel={top ? `Remove step ${i + 1}` : `Remove ${label}`}
                        onRemove={top && steps.length <= 1 ? undefined : () => k.change(d => removeStep(d, sp), { structural: true, focus: `${path}:add` })} />
                );
            })}
            {problemsAt(k, path).map(p => <ProblemLine key={`${p.path}:${p.code}`} p={p} onFix={k.onFix} />)}
            <div className="mab-addrow" data-fk={`${path}:add`}>
                <ClSelect<string> ariaLabel={addLabel} className="mab-add" placeholder={t('+ Add a step')} value="" disabled={!canAct.ok}
                    options={addOptions.map(o => ({ value: o.id, label: optionLabel(o, k.several), triggerLabel: '+ Add a step' }))} onChange={add} />
                <ClButton size="sm" variant="ghost" disabled={!canIf.ok} ariaLabel={scope ? t('Add an If to {scope}', { scope }) : t('Add an If')}
                    onClick={() => { const r = addStep(doc, path, newIfStep(doc)); k.change(r.doc, { focus: r.path }); }}><Plus size={13} aria-hidden="true" /> {' '}{t('Add If…')}</ClButton>
                <LimitNote gates={[canAct, canIf]} />
            </div>
            {blocked && <p className="mcm-hint mab-blocked" role="status">{blocked}</p>}
        </div>
    );
};
