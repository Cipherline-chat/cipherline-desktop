import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { ClCheckbox, ClInput, ClSegment, ClSelect } from '../../cl';
import { PUZZLE_OPTIONS, accountAgeLabel, accountAgeOptions, changedFromPreset, type GeneratedNameCheck, type InvitePolicy, type JoinApproval, type JoinCheckHit } from '../../../utils/safety';
import { ActionChips, KitNote, SettingRow, type ActionChip } from '../kit/ModKit';
import {
    GENERATED_CHECKS, GENERATED_CHECK_LABEL, HIT_LABEL, NAME_PATTERNS_MAX, buildJoinChecksPut, cleanNamePatterns, modConfigOf,
} from './safetyLogic';
import { RadioCards, RowCard, type SafetyCtx } from './parts';
import { useUnsavedReport } from '../../../hooks/useUnsavedChangesGuard';

/**
 * Safety -> Who can join (SPEC 5.3, reorganised 2026-11-28). One question per card, in the order an owner thinks about it:
 *   1. Who can join at all (anyone with an invite, or only people a moderator lets in) and who can make invites.
 *   2. Account checks the server enforces (`settings.join`): how old an account must be, the join puzzle, and what happens to someone who
 *      does not pass.
 *   3. Extra checks from the moderation document (`mod.join_checks`): accounts made between two dates, auto-generated names, name patterns,
 *      and what happens to someone who matches one.
 * The extras only ever look at the joiner's own account (name, creation time): never an IP, a device or another server.
 *
 * Gone on purpose: "Their email isn't verified" (every account verifies its email before it can use the app, so it never stopped anyone),
 * and the second account-age check ("made in the last N hours"), which did exactly what Account age does. A server that already has the
 * second one keeps it, shown as a removable line, so nothing changes behind the owner's back.
 */
const dateValue = (iso: string | null): string => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 10) : '');
const toIso = (d: string, end: boolean): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T${end ? '23:59:59' : '00:00:00'}.000Z` : null);

/** The last week, as the starting point when the date-range check is switched on. */
function defaultRange(): { from: string | null; to: string | null } {
    const now = Date.now();
    return { from: toIso(new Date(now - 7 * 86_400_000).toISOString().slice(0, 10), false), to: toIso(new Date(now).toISOString().slice(0, 10), true) };
}

function Cond({ on, onToggle, label, hint, children, disabled, testId }: { on: boolean; onToggle: (v: boolean) => void; label: string; hint?: string; children?: React.ReactNode; disabled?: boolean; testId?: string }) {
    return (
        <div className="ms-cond is-check" data-testid={testId}>
            <ClCheckbox checked={on} onChange={onToggle} disabled={disabled} label={<span className="ms-cond-text">{label}</span>} />
            {hint && <span className="ms-cond-hint is-under-check">{hint}</span>}
            {on && children && <div className="ms-cond-ctl is-under-check">{children}</div>}
        </div>
    );
}

/** What happens to someone who does not pass an account check. `always` is not here: it is the "Only people we let in" choice above. */
const FAIL_OPTIONS: Array<{ value: Exclude<JoinApproval, 'always'>; label: string }> = [
    { value: 'off', label: 'Turned away' },
    { value: 'failing_gate', label: 'Wait for a moderator' },
    { value: 'lockdown_only', label: 'Turned away; wait in a lockdown' },
];
const FAIL_HINT: Record<Exclude<JoinApproval, 'always'>, string> = {
    off: 'They see a message saying which check they missed and, for account age, when they can try again.',
    failing_gate: 'They wait in the Moderation inbox; a moderator sees their account age and name and lets them in or not.',
    lockdown_only: 'Turned away normally. During a lockdown everyone waits for a moderator instead.',
};
/** Shorter words than the shared list, so the choice fits the control column without "…". */
const INVITE_OPTIONS: Array<{ value: InvitePolicy; label: string }> = [
    { value: 'as_set', label: 'Roles with Create Invite' }, { value: 'mods_only', label: 'Moderators only' }, { value: 'paused', label: 'Nobody (paused)' },
];

export function JoinChecksPage({ ctx }: { ctx: SafetyCtx }) {
    const s = ctx.view.settings;
    const jc = modConfigOf(ctx.view).join_checks;
    const dis = ctx.saving;
    const [draft, setDraft] = useState('');
    const [patternError, setPatternError] = useState<string | null>(null);
    // A typed but not-yet-added name pattern is the one draft on this page (everything else saves on change).
    useUnsavedReport(draft.trim() !== '', { label: 'A name pattern' });
    const hours = s.join.min_account_age_hours;
    const approveAll = s.join.approval === 'always';
    const preset = ctx.view.presets[ctx.view.level];
    const changed = (p: string) => !!preset && changedFromPreset(s, preset, p);

    const mod = (change: Parameters<typeof buildJoinChecksPut>[1], msg: string, undo: Parameters<typeof buildJoinChecksPut>[1]) =>
        ctx.saveMod(buildJoinChecksPut(jc, change), msg, buildJoinChecksPut(jc, undo));

    const addPattern = () => {
        const { patterns, error } = cleanNamePatterns([...jc.name_patterns, draft]);
        if (error && patterns.length === jc.name_patterns.length) { setPatternError(error); return; }
        setPatternError(null); setDraft('');
        void mod({ name_patterns: patterns }, `Name patterns: ${patterns.length}`, { name_patterns: jc.name_patterns });
    };

    const genChips: ActionChip[] = jc.generated_name.checks.map(c => ({ id: c, label: GENERATED_CHECK_LABEL[c] }));
    const genAvail: ActionChip[] = GENERATED_CHECKS.map(c => ({ id: c, label: GENERATED_CHECK_LABEL[c] }));
    const setGen = (checks: GeneratedNameCheck[], enabled = checks.length > 0) =>
        mod({ generated_name: { enabled, checks } }, enabled ? 'Auto-generated names are now checked' : 'Auto-generated names are no longer checked', { generated_name: jc.generated_name });
    const puzzle = PUZZLE_OPTIONS.some(o => o.value === String(s.join.pow_difficulty)) ? PUZZLE_OPTIONS : [...PUZZLE_OPTIONS, { value: String(s.join.pow_difficulty), label: `Custom (${s.join.pow_difficulty})` }];
    const failValue = approveAll ? 'failing_gate' : s.join.approval;

    return (
        <div className="ms-stack" data-testid="safety-join-page">
            <RowCard title="Who can join" testId="join-who">
                <div className="ms-row-pad">
                    <RadioCards<'invite' | 'approve'> label="Who can join" columns={2} value={approveAll ? 'approve' : 'invite'} disabled={dis}
                        onChange={v => void ctx.setKnob('join.approval', v === 'approve' ? 'always' : 'failing_gate', 'Joining', x => (x === 'always' ? 'everyone waits for a moderator' : 'anyone with an invite'))}
                        options={[
                            { value: 'invite', title: 'Anyone with an invite', body: 'They join straight away if they pass the checks below.' },
                            { value: 'approve', title: 'Only people a moderator lets in', body: 'Everyone waits in the Moderation inbox until a moderator says yes.' },
                        ]} />
                </div>
                <SettingRow label="Who can make invites" hint="Fewer people with invite links means fewer surprise arrivals." changed={changed('invites')} data-testid="join-invites">
                    <ClSelect<string> value={s.invites} options={INVITE_OPTIONS} ariaLabel="Who can make invites" disabled={dis}
                        onChange={x => void ctx.setKnob('invites', x as InvitePolicy, 'Invites', v => INVITE_OPTIONS.find(o => o.value === v)?.label.toLowerCase() ?? String(v))} />
                </SettingRow>
            </RowCard>

            <RowCard title="Account checks" hint="Checked by Cipherline’s servers on every join, so a modified app cannot skip them." testId="join-conditions">
                <SettingRow label="Account age" hint="How old someone’s Cipherline account must be before they can join. Raid accounts are usually minutes old." changed={changed('join.min_account_age_hours')} data-testid="cond-age">
                    <ClSelect<string> value={String(hours)} options={accountAgeOptions(hours)} ariaLabel="Account age: how old an account must be to join" disabled={dis}
                        onChange={x => void ctx.setKnob('join.min_account_age_hours', Number(x), 'Account age', v => accountAgeLabel(Number(v)).toLowerCase())} />
                </SettingRow>
                <SettingRow label="Join puzzle" hint="Their app solves a short puzzle before joining. People barely notice; bots joining in bulk slow to a crawl." changed={changed('join.pow_difficulty')} data-testid="cond-puzzle">
                    <ClSelect<string> value={String(s.join.pow_difficulty)} options={puzzle} ariaLabel="Join puzzle" disabled={dis}
                        onChange={x => void ctx.setKnob('join.pow_difficulty', Number(x), 'Join puzzle', v => puzzle.find(o => o.value === String(v))?.label.toLowerCase() ?? String(v))} />
                </SettingRow>
                {approveAll ? (
                    <p className="ms-row-note" data-testid="join-fail-approve-all">Everyone already waits for a moderator, so someone who fails a check simply waits too. The moderator sees which check they failed.</p>
                ) : (
                    <SettingRow label="Someone who doesn’t pass" hint={FAIL_HINT[failValue as Exclude<JoinApproval, 'always'>] ?? FAIL_HINT.off} changed={changed('join.approval')} data-testid="join-fail">
                        <ClSelect<string> value={failValue} options={FAIL_OPTIONS} ariaLabel="Someone who does not pass an account check" disabled={dis}
                            onChange={x => void ctx.setKnob('join.approval', x, 'Someone who does not pass', v => FAIL_OPTIONS.find(o => o.value === v)?.label.toLowerCase() ?? String(v))} />
                    </SettingRow>
                )}
            </RowCard>

            <RowCard title="Extra checks" hint="Optional. Useful during a raid by look-alike accounts. They only look at the account’s name and when it was made." testId="join-extra">
                <Cond testId="cond-between" on={jc.created_between !== null} disabled={dis} label="Account made between two dates" hint="For a raid by a batch of accounts made on the same days."
                    onToggle={v => void mod({ created_between: v ? defaultRange() : null }, v ? 'Accounts made in a date range are now checked' : 'The date-range check is off', { created_between: jc.created_between })}>
                    {jc.created_between && (
                        <>
                            <input type="date" className="ms-date" aria-label="Account made from" value={dateValue(jc.created_between.from)} disabled={dis}
                                onChange={e => void mod({ created_between: { from: toIso(e.target.value, false), to: jc.created_between!.to } }, 'Date range updated', { created_between: jc.created_between })} />
                            <span className="ms-muted">to</span>
                            <input type="date" className="ms-date" aria-label="Account made until" value={dateValue(jc.created_between.to)} disabled={dis}
                                onChange={e => void mod({ created_between: { from: jc.created_between!.from, to: toIso(e.target.value, true) } }, 'Date range updated', { created_between: jc.created_between })} />
                        </>
                    )}
                </Cond>
                <Cond testId="cond-generated" on={jc.generated_name.enabled && jc.generated_name.checks.length > 0} disabled={dis} label="Name looks auto-generated" hint="Like “user48213” or “qxzvbn”."
                    onToggle={v => void setGen(v ? ['trailing_digits', 'random_letters'] : [], v)}>
                    {jc.generated_name.enabled && (
                        <ActionChips chips={genChips} available={genAvail} addLabel="Add a kind" emptyLabel="Pick at least one"
                            onAdd={id => void setGen([...jc.generated_name.checks, id as GeneratedNameCheck])}
                            onRemove={id => void setGen(jc.generated_name.checks.filter(c => c !== id))} />
                    )}
                </Cond>
                {jc.created_within_hours > 0 && (
                    <div className="ms-cond" data-testid="cond-recent">
                        <span className="ms-cond-text">Account made in the last {jc.created_within_hours} hour{jc.created_within_hours === 1 ? '' : 's'}
                            <span className="ms-cond-hint">An older setting that does the same job as Account age above. Remove it and use Account age instead.</span></span>
                        <button type="button" className="ms-btn is-sm" disabled={dis}
                            onClick={() => void mod({ created_within_hours: 0 }, 'The older brand-new-account check is removed', { created_within_hours: jc.created_within_hours })}>Remove</button>
                    </div>
                )}
                <div className="ms-cond ms-cond-names" data-testid="cond-names">
                    <div className="ms-cond-text">Name contains any of these<span className="ms-cond-hint">Use * and ? as wildcards; without them a pattern matches anywhere in the name.</span></div>
                    {jc.name_patterns.length > 0 && (
                        <div className="ms-patterns">
                            {jc.name_patterns.map(p => (
                                <span key={p} className="mk-chip">
                                    <span className="mk-chip-label">{p}</span>
                                    <button type="button" className="mk-chip-btn" aria-label={`Remove pattern ${p}`} disabled={dis}
                                        onClick={() => void mod({ name_patterns: jc.name_patterns.filter(x => x !== p) }, 'Pattern removed', { name_patterns: jc.name_patterns })}><X size={12} /></button>
                                </span>
                            ))}
                        </div>
                    )}
                    {jc.name_patterns.length < NAME_PATTERNS_MAX && (
                        <div className="ms-add">
                            <ClInput aria-label="Add a name pattern" placeholder="e.g. support* or *admin*" value={draft} maxLength={64} disabled={dis} style={{ flex: 1, minWidth: 0 }}
                                onChange={e => { setDraft(e.target.value); setPatternError(null); }} onKeyDown={e => { if (e.key === 'Enter' && draft.trim()) { e.preventDefault(); addPattern(); } }} />
                            <button type="button" className="ms-btn is-sm" disabled={dis || !draft.trim()} onClick={addPattern}><Plus size={13} aria-hidden="true" /> Add</button>
                        </div>
                    )}
                    {patternError && <span className="mk-num-err" role="alert">{patternError}</span>}
                </div>
                <SettingRow label="Someone who matches an extra check" hint="Nobody is banned for matching. Turned-away people get a generic message, so your patterns can’t be probed." wide data-testid="join-then">
                    <ClSegment<JoinCheckHit> value={jc.on_hit} options={(['refuse', 'queue', 'alert'] as JoinCheckHit[]).map(v => ({ value: v, label: HIT_LABEL[v] }))}
                        onChange={v => void mod({ on_hit: v }, `Extra checks: ${HIT_LABEL[v].toLowerCase()}`, { on_hit: jc.on_hit })} />
                </SettingRow>
            </RowCard>

            <KitNote>Start lenient and tighten during trouble. People who have to wait see a waiting screen. Moderators only ever see a joiner’s account age and name, never an IP address.</KitNote>
        </div>
    );
}
