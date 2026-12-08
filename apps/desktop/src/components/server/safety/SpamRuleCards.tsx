import { ClSegment, ClToggle } from '../../cl';
import { fromSeconds, toSeconds, type SentenceUnitId } from '../kit/sentence';
import { ClSelect } from '../../cl';
import { SentenceRule } from '../kit/ModKit';
import type { ModSpam, SpamAction } from '../../../utils/safety';
import { SPAM_LIMITS, buildSpamPut, modConfigOf, spamOutcomeText, type SpamRuleId } from './safetyLogic';
import { CommitNumber, type SafetyCtx } from './parts';
import * as i18n from '../../../i18n';

/**
 * Safety -> Spam and raids: "Message flood" and "Reaction spam" (SPEC 5.2). Server-side counters: the server counts how OFTEN a member
 * posts or reacts in a window, never what they wrote. Both start in Test only mode, so switching one on never punishes anyone until the
 * owner turns Test only off. Staff are never actioned (the API exempts them; the card says so).
 */
const UNITS: SentenceUnitId[] = ['minutes', 'hours'];

type Rule = ModSpam['flood'] | ModSpam['reaction_spam'];

const COPY: Record<SpamRuleId, { title: string; noun: string; unitLabel: string; testId: string }> = {
    flood: { get title() { return i18n.t('Message flood'); }, noun: 'messages', unitLabel: 'Messages', testId: 'rule-flood' },
    reaction_spam: { get title() { return i18n.t('Reaction spam'); }, noun: 'reactions', unitLabel: 'Reactions', testId: 'rule-reaction-spam' },
};

export function SpamRuleCard({ ctx, id }: { ctx: SafetyCtx; id: SpamRuleId }) {
    const rule: Rule = modConfigOf(ctx.view).spam[id];
    const copy = COPY[id];
    const count = id === 'flood' ? (rule as ModSpam['flood']).messages : (rule as ModSpam['reaction_spam']).reactions;
    const countKey = id === 'flood' ? 'messages' : 'reactions';
    const limits = id === 'flood' ? SPAM_LIMITS.flood : SPAM_LIMITS.reactions;
    const t = fromSeconds(rule.timeout_s);
    const unit: SentenceUnitId = UNITS.includes(t.unit) ? t.unit : 'minutes';
    const amount = UNITS.includes(t.unit) ? t.amount : Math.round(rule.timeout_s / 60);

    const save = (change: Partial<Rule>, message: string, undo: Partial<Rule>) =>
        ctx.saveMod(buildSpamPut(id, change as never), message, buildSpamPut(id, undo as never));

    return (
        <SentenceRule title={copy.title} enabled={rule.enabled} testOnly={rule.enabled && rule.test_only} data-testid={copy.testId}
            onToggle={on => void save({ enabled: on }, `${copy.title} is ${on ? 'on' : 'off'}${on && rule.test_only ? ' (Test only)' : ''}`, { enabled: rule.enabled })}
            when={<>
                <span>{i18n.t('a member sends')}</span>
                <CommitNumber value={count} min={limits.min} max={limits.max} label={i18n.t('{unitLabel} that trip the rule', { unitLabel: copy.unitLabel })} disabled={ctx.saving}
                    onCommit={n => void save({ [countKey]: n } as Partial<Rule>, `${copy.title}: ${n} ${copy.noun}`, { [countKey]: count } as Partial<Rule>)} />
                <span>{i18n.t('{noun} in', { noun: copy.noun })}</span>
                <CommitNumber value={rule.window_s} min={SPAM_LIMITS.window.min} max={SPAM_LIMITS.window.max} label={i18n.t('Seconds in the window')} disabled={ctx.saving}
                    onCommit={n => void save({ window_s: n }, `${copy.title}: ${n} seconds`, { window_s: rule.window_s })} />
                <span>{i18n.t('seconds')}</span>
            </>}
            then={rule.enabled ? <>
                <ClSegment<SpamAction> value={rule.action} options={[{ value: 'alert', label: i18n.t('Tell the mods') }, { value: 'timeout', label: i18n.t('Time them out') }]}
                    onChange={v => void save({ action: v }, `${copy.title}: ${v === 'timeout' ? 'time out' : 'tell the mods'}`, { action: rule.action })} />
                {rule.action === 'timeout' && <>
                    <CommitNumber value={amount} min={1} max={Math.floor(SPAM_LIMITS.timeout.max / toSeconds(1, unit))} label={i18n.t('Time-out length')} disabled={ctx.saving}
                        onCommit={n => void save({ timeout_s: toSeconds(n, unit) }, `${copy.title}: time-out length saved`, { timeout_s: rule.timeout_s })} />
                    <ClSelect<SentenceUnitId> className="mk-unit" value={unit} ariaLabel={i18n.t('Time-out unit')} disabled={ctx.saving} options={UNITS.map(u => ({ value: u, label: u }))}
                        onChange={u => void save({ timeout_s: toSeconds(amount, u) }, `${copy.title}: time-out length saved`, { timeout_s: rule.timeout_s })} />
                </>}
                <label className="ms-inline-toggle"><ClToggle checked={rule.test_only} disabled={ctx.saving} aria-label={i18n.t('{copyTitle}: Test only', { copyTitle: copy.title })}
                    onChange={v => void save({ test_only: v }, v ? `${copy.title}: Test only, nobody is punished` : `${copy.title} now acts for real`, { test_only: rule.test_only })} /> {' '}{i18n.t('Test only')}</label>
                <span className="ms-muted">{i18n.t('{spamOutcomeText} Owners, admins and moderators are never actioned.', { spamOutcomeText: spamOutcomeText(rule) })}</span>
            </> : <span className="ms-muted">{i18n.t('Off. Turn it on to be told, or to slow people down, when someone goes too fast.')}</span>} />
    );
}
