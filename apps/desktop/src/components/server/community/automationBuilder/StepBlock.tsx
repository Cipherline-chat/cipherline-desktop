import React, { useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { ClSegment, ClSelect } from '../../../cl';
import { optionLabel, senseLabels, valueOf, type BuilderOption, type Problem } from '../automationBuilderModel';
import { ClToggle } from '../../../cl';
import { FieldInput, ScheduleField, type FieldChange } from './StepFields';
import type { BuilderCtx } from './types';
import { t } from '../../../../i18n';

/** A problem in words, with its one-click fix when it has one ("Put this inside “If it was someone joins”"). */
export const ProblemLine: React.FC<{ p: Problem; onFix?: (p: Problem) => void }> = ({ p, onFix }) => (
    <p className="mcm-err" role="alert" data-testid="mab-problem">
        {p.sentence}
        {p.fix && onFix && <> <button type="button" className="mk-link is-strong mab-fix" onClick={() => onFix(p)}>{p.fix.label}</button></>}
    </p>
);

/**
 * One When / If / Then step: a choice (the kind), the fields that kind needs, the step's own problems in words, and Remove for an If or a Then.
 * A choice that cannot be used with the chosen When stays visible, marked, and says why instead of doing nothing. A condition can also read the
 * other way round ("They don't"), and a step can move up or down in its list.
 */
export const StepBlock: React.FC<{
    label: string; options: BuilderOption[]; currentId: string; step: object; ctx: BuilderCtx; problems: Problem[]; stepKey: string;
    onPick: (id: string) => void; onField: FieldChange; onRemove?: () => void; removeLabel?: string;
    /** Several triggers: a blocked choice says "not with these triggers". */
    several?: boolean;
    /** A condition: which way it reads ("They have it" / "They don't"). */
    sense?: { negated: boolean; onChange: (negated: boolean) => void };
    /** Move within its list; a side that cannot move is shown disabled. */
    move?: { up?: () => void; down?: () => void };
    /** Where focus lands after an edit (the builder looks this up). */
    fk?: string;
    onFix?: (p: Problem) => void;
    className?: string;
}> = ({ label, options, currentId, step, ctx, problems, stepKey, onPick, onField, onRemove, removeLabel, several, sense, move, fk, onFix, className }) => {
    const [blocked, setBlocked] = useState<string | null>(null);
    const cur = options.find(o => o.id === currentId);
    const invalid = (key: string) => problems.some(p => p.path.endsWith(`.${key}`));
    const sl = sense && cur ? senseLabels(cur.id) : null;
    const note = cur?.note?.(step) ?? null;
    return (
        <div className={`mab-step${className ? ` ${className}` : ''}`} role="group" aria-label={label} data-fk={fk}>
            <div className="mab-step-top">
                <ClSelect<string> ariaLabel={label} className="mab-kind" value={currentId} placeholder={t('Pick one')}
                    options={options.map(o => ({ value: o.id, label: optionLabel(o, several), triggerLabel: o.label }))}
                    onChange={id => { const o = options.find(x => x.id === id); if (o && !o.available) { setBlocked(o.blockedReason); return; } setBlocked(null); onPick(id); }} />
                {cur?.careful && <span className="mk-tag is-attention">{t('Acts on real people')}</span>}
                {move && (
                    <span className="mab-move">
                        <button type="button" className="mk-iconbtn" aria-label={t('Move {label} up', { label })} title={t('Move up')} disabled={!move.up} onClick={move.up}><ChevronUp size={16} /></button>
                        <button type="button" className="mk-iconbtn" aria-label={t('Move {label} down', { label })} title={t('Move down')} disabled={!move.down} onClick={move.down}><ChevronDown size={16} /></button>
                    </span>
                )}
                {onRemove && <button type="button" className="mk-iconbtn" aria-label={removeLabel ?? t('Remove {label}', { label })} title={t('Remove')} onClick={onRemove}><X size={16} /></button>}
            </div>
            {cur?.hint && <p className="mcm-hint">{cur.hint}</p>}
            {blocked && <p className="mcm-hint mab-blocked" role="status">{blocked}</p>}
            {cur && cur.fields.length > 0 && (
                <div className="mab-fields">
                    {cur.fields.map(f => {
                        if (f.when && !f.when(step)) return null;
                        if (f.key === 'tz' && cur.id === 'schedule') return null;
                        // An option that cannot be used with this trigger is not drawn as a broken-looking field; it is listed once, quietly, below.
                        if (f.blocked && f.kind !== 'toggle') return null;
                        if (f.blocked) {
                            // A switch that cannot be used here: drawn off and disabled, the reason is its tooltip and its description (no paragraph per step).
                            const rid = `${stepKey}:${f.key}:why`;
                            return (
                                <div key={f.key} className="mab-field is-toggle is-blocked" title={f.blocked}>
                                    <span className="mab-flabel">{f.label}</span>
                                    <ClToggle checked={false} disabled aria-label={f.label} aria-describedby={rid} title={f.blocked} onChange={() => undefined} />
                                    <span id={rid} className="mab-sr">{f.blocked}</span>
                                </div>
                            );
                        }
                        return (
                            <div key={f.key} className={`mab-field is-${f.kind}`}>
                                {f.kind !== 'toggle' && <span className="mab-flabel">{(f.required ? t('{fLabel}', { fLabel: f.label }) : t('{fLabel} (optional)', { fLabel: f.label }))}</span>}
                                {f.kind === 'toggle' && <span className="mab-flabel">{f.label}</span>}
                                {f.kind === 'cron'
                                    ? <ScheduleField cron={String(valueOf(step, 'cron') ?? '')} tz={String(valueOf(step, 'tz') ?? '')} invalid={invalid('cron')}
                                        onChange={p => { if (p.cron !== undefined) onField('cron', p.cron); if (p.tz !== undefined) onField('tz', p.tz); }} />
                                    : <FieldInput spec={f} step={step} ctx={ctx} stepKey={`${stepKey}:${f.key}`} invalid={invalid(f.key)} onChange={onField} />}
                                {f.hint && f.kind !== 'cron' && f.kind !== 'text' && (!f.hintWhenOn || valueOf(step, f.key) === true) && <span className="mcm-hint">{f.hint}</span>}
                            </div>
                        );
                    })}
                </div>
            )}
            {note && <p className="mcm-hint mab-note" data-testid="mab-note">{note}</p>}
            {sense && sl && (
                <div className="mab-sense" role="group" aria-label={t('{label}: which way', { label })}>
                    <ClSegment<'yes' | 'no'> options={[{ value: 'yes', label: sl.yes }, { value: 'no', label: sl.no }]} value={sense.negated ? 'no' : 'yes'} onChange={v => sense.onChange(v === 'no')} />
                </div>
            )}
            {cur && cur.fields.some(f => f.blocked && f.kind !== 'toggle') && <p className="mcm-hint mab-blocked-note">{cur.fields.filter(f => f.blocked && f.kind !== 'toggle').map(f => `“${f.label}” ${f.blocked ? `is off here: ${f.blocked.replace(/^[A-Z]/, c => c.toLowerCase())}` : ''}`).join(' ')}</p>}
            {problems.map(p => <ProblemLine key={`${p.path}:${p.code}`} p={p} onFix={onFix} />)}
        </div>
    );
};
