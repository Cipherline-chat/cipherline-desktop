import { Plus, X } from 'lucide-react';
import { ClSelect, ClToggle } from '../../cl';
import { KitNote } from '../kit/ModKit';
import { CommitNumber, RowCard, SettingRow, type SafetyCtx } from './parts';
import {
    DEFAULT_TIMEOUT_CHOICES, EXPIRY_CHOICES, LADDER_LIMITS, STARTER_STEPS, buildStepsPut, defaultTimeoutLabel, duplicateStep, expiryLabel,
    nextStep, stepChoiceId, stepChoices, warningsConfigOf, type LadderStepLite,
} from './warningsLogic';
import { t } from '../../../i18n';

/**
 * Safety -> Who moderates -> "Warnings & timeouts" (server settings audit 2026-12-19). Templates switch the warning ladder on and the
 * warn dialog reads these settings, but nothing in the app showed or changed them: Safety said they "live in Moderation" and they did not.
 * Every change is one `mod` PUT through `ctx.saveMod` (toast + Undo), the same path as the trap channel and join checks; the API checks
 * every value again. Managers only (the Safety page already is).
 */
export function WarningsCard({ ctx }: { ctx: SafetyCtx }) {
    const { ladder, settings } = warningsConfigOf(ctx.view);
    const steps = ladder.steps;
    const saveSteps = (next: LadderStepLite[], message: string) => {
        const dup = duplicateStep(next);
        if (dup) { ctx.toast.push({ kind: 'error', message: t('Two steps can’t both be at {count} warnings within {days} days. Change one of them.', { count: dup.count, days: dup.within_days }) }); return; }
        void ctx.saveMod(buildStepsPut(next), message, buildStepsPut(steps));
    };
    const setStep = (i: number, patch: Partial<LadderStepLite>) => saveSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)), t('Warning step saved'));
    const toggle = (on: boolean) => {
        if (on && steps.length === 0) void ctx.saveMod({ mod: { ladder: { enabled: true, steps: buildStepsPut([...STARTER_STEPS]).mod.ladder.steps } } }, t('Warnings now step up automatically'), { mod: { ladder: { enabled: false, steps: [] } } });
        else void ctx.saveMod({ mod: { ladder: { enabled: on } } }, on ? t('Warnings now step up automatically') : t('Warnings no longer step up automatically'), { mod: { ladder: { enabled: !on } } });
    };
    const setSetting = (patch: Record<string, unknown>, message: string, undo: Record<string, unknown>) => void ctx.saveMod({ mod: { mod_settings: patch } }, message, { mod: { mod_settings: undo } });

    return (
        <RowCard title={t('Warnings & timeouts')} hint={t('What happens when someone keeps getting warned. Members see the next step on every warning, so it is never a surprise.')} testId="safety-warnings">
            <SettingRow label={t('Step up automatically')} hint={t('After enough warnings, the app times out, removes or bans the member for you.')}>
                <ClToggle checked={ladder.enabled && steps.length > 0} disabled={ctx.saving} aria-label={t('Step up automatically')} onChange={toggle} />
            </SettingRow>
            {ladder.enabled && steps.length > 0 && (
                <div className="ms-ladder" data-testid="warn-ladder">
                    {steps.map((s, i) => (
                        <div className="ms-ladder-step" key={`${i}-${s.count}-${s.within_days}`} data-testid="warn-ladder-step">
                            <span>{t('At')}</span>
                            <CommitNumber value={s.count} min={1} max={LADDER_LIMITS.MAX_COUNT} width={60} label={t('Number of warnings')} disabled={ctx.saving} onCommit={n => setStep(i, { count: n })} />
                            <span>{t('warnings within')}</span>
                            <CommitNumber value={s.within_days} min={1} max={LADDER_LIMITS.MAX_DAYS} width={64} label={t('Days')} disabled={ctx.saving} onCommit={n => setStep(i, { within_days: n })} />
                            <span>{t('days:')}</span>
                            <div className="ms-ladder-then">
                                <ClSelect<string> value={stepChoiceId(s)} ariaLabel={t('What happens')} disabled={ctx.saving} style={{ width: '100%' }}
                                    options={stepChoices(s).map(c => ({ value: c.id, label: c.label }))}
                                    onChange={id => { const c = stepChoices(s).find(x => x.id === id); if (c) setStep(i, { action: c.action, duration_s: c.duration_s }); }} />
                            </div>
                            <button type="button" className="ms-btn is-quiet is-sm" disabled={ctx.saving} aria-label={t('Remove this step')} title={t('Remove this step')}
                                onClick={() => (steps.length === 1 ? toggle(false) : saveSteps(steps.filter((_, j) => j !== i), t('Warning step removed')))}><X size={14} aria-hidden="true" /></button>
                        </div>
                    ))}
                    <div className="ms-ladder-foot">
                        {steps.length < LADDER_LIMITS.MAX_STEPS && (
                            <button type="button" className="ms-btn is-sm" disabled={ctx.saving} onClick={() => saveSteps([...steps, nextStep(steps)], t('Warning step added'))}><Plus size={13} aria-hidden="true" /> {t('Add a step')}</button>
                        )}
                    </div>
                </div>
            )}
            <SettingRow label={t('Warnings stop counting')} hint={t('An old warning no longer counts toward the steps above. The case stays in the record.')}>
                <ClSelect<string> value={ladder.warn_expiry_days === null ? 'never' : String(ladder.warn_expiry_days)} ariaLabel={t('Warnings stop counting')} disabled={ctx.saving}
                    options={[...EXPIRY_CHOICES.map(c => ({ value: c.value, label: expiryLabel(c.days) })),
                        ...(ladder.warn_expiry_days !== null && !EXPIRY_CHOICES.some(c => c.days === ladder.warn_expiry_days) ? [{ value: String(ladder.warn_expiry_days), label: expiryLabel(ladder.warn_expiry_days) }] : [])]}
                    onChange={v => void ctx.saveMod({ mod: { ladder: { warn_expiry_days: v === 'never' ? null : Number(v) } } }, t('Saved: warnings stop counting {when}', { when: expiryLabel(v === 'never' ? null : Number(v)).toLowerCase() }), { mod: { ladder: { warn_expiry_days: ladder.warn_expiry_days } } })} />
            </SettingRow>
            <SettingRow label={t('Moderators must give a reason')} hint={t('The member sees the reason with the warning, timeout or ban.')}>
                <ClToggle checked={settings.require_reason} disabled={ctx.saving} aria-label={t('Moderators must give a reason')}
                    onChange={on => setSetting({ require_reason: on }, on ? t('A reason is now required') : t('A reason is now optional'), { require_reason: !on })} />
            </SettingRow>
            <SettingRow label={t('Ask before acting on someone twice')} hint={t('If another moderator acted on the same person within this many minutes, ask first. 0 turns it off.')}>
                <span className="ms-num-unit">
                    <CommitNumber value={settings.confirm_recent_minutes} min={0} max={LADDER_LIMITS.MAX_CONFIRM_MINUTES} label={t('Minutes')} disabled={ctx.saving}
                        onCommit={n => setSetting({ confirm_recent_minutes: n }, n === 0 ? t('Moderators are no longer asked twice') : t('Saved: ask within {n} minutes', { n }), { confirm_recent_minutes: settings.confirm_recent_minutes })} />
                    <span>{t('minutes')}</span>
                </span>
            </SettingRow>
            <SettingRow label={t('Timeout length to suggest')} hint={t('What the Time out dialog picks first. Moderators can still choose another length.')}>
                <ClSelect<string> value={settings.default_timeout_s === null ? 'none' : String(settings.default_timeout_s)} ariaLabel={t('Timeout length to suggest')} disabled={ctx.saving}
                    options={[...DEFAULT_TIMEOUT_CHOICES.map(s => ({ value: s === null ? 'none' : String(s), label: defaultTimeoutLabel(s) })),
                        ...(settings.default_timeout_s !== null && !DEFAULT_TIMEOUT_CHOICES.includes(settings.default_timeout_s) ? [{ value: String(settings.default_timeout_s), label: defaultTimeoutLabel(settings.default_timeout_s) }] : [])]}
                    onChange={v => setSetting({ default_timeout_s: v === 'none' ? null : Number(v) }, t('Saved: suggested timeout length'), { default_timeout_s: settings.default_timeout_s })} />
            </SettingRow>
            {!ladder.enabled && steps.length > 0 && <KitNote>{t('Steps are saved but switched off. Switch it back on to use them again.')}</KitNote>}
        </RowCard>
    );
}
