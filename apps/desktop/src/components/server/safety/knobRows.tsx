import { ClSelect, ClToggle } from '../../cl';
import { changedFromPreset, type AntiNukeMode, type SafetySettings } from '../../../utils/safety';
import { SettingRow } from '../kit/ModKit';
import { CommitNumber, type SafetyCtx } from './parts';
import { t } from '../../../i18n';

/**
 * The individual settings on the Safety sub-pages, as SettingRows with a fixed-width control column (SPEC 2.2). Each change is ONE
 * `PUT safety { settings }` through `ctx.setKnob`, which says what the server answered and offers Undo. A Lume dot marks a value changed
 * from the chosen level.
 *
 * Copy rule (2026-11-28 once-over): every label says WHAT it is about and every number says its unit in the control itself ("30 seconds",
 * "3 days"), never "(seconds)" in the label or "0 means none" in the hint. The old "Advanced settings" fold that repeated every row on the
 * Safety home is gone: each setting lives on exactly one page.
 */
const ANTINUKE_SHORT: Array<{ value: AntiNukeMode; label: string }> = [
    { value: 'alert', get label() { return t('Only tell me'); } }, { value: 'freeze', get label() { return t('Stop them and tell me'); } }, { value: 'strip', get label() { return t('Stop them, take their roles'); } },
];
const LOCKDOWN_JOIN = [{ value: 'queue', get label() { return t('Wait for a moderator'); } }, { value: 'pause', get label() { return t('Can’t join until it ends'); } }];

const secondsLabel = (s: number): string => (s <= 0 ? t('Off') : s < 60 ? t('{s} seconds', { s }) : s < 3600 ? (s === 60 ? t('{value} minute', { value: s / 60 }) : t('{value} minutes', { value: s / 60 })) : (s === 3600 ? t('{value} hour', { value: s / 3600 }) : t('{value} hours', { value: s / 3600 })));
/** Slowmode choices, plus the stored value when it is not one of them (an API or blueprint can set any number). */
export function slowmodeOptions(current: number, max: number): Array<{ value: string; label: string }> {
    const base = [0, 5, 10, 30, 60, 300, 900, 3600].filter(s => s <= max).map(s => ({ value: String(s), label: secondsLabel(s) }));
    return base.some(o => o.value === String(current)) ? base : [...base, { value: String(current), label: Number.isInteger(current / 60) || current < 60 ? secondsLabel(current) : t('{current} seconds', { current }) }];
}
const daysLabel = (d: number): string => (d <= 0 ? t('Right away') : d === 7 ? t('After 1 week') : d === 14 ? t('After 2 weeks') : t('{d, plural, one {After # day} other {After # days}}', { d }));
export function friendWaitOptions(current: number, max: number): Array<{ value: string; label: string }> {
    const base = [0, 1, 3, 7, 14, 30].filter(d => d <= max).map(d => ({ value: String(d), label: daysLabel(d) }));
    return base.some(o => o.value === String(current)) ? base : [...base, { value: String(current), label: daysLabel(current) }];
}

/** What a rogue-moderator limit counts, as a sentence fragment: "Channels deleted". */
const BUDGET_ROW: Record<keyof SafetySettings['antinuke']['budgets'], { label: string; unit: string }> = {
    channel_delete: { get label() { return t('Channels deleted'); }, unit: 'channels' },
    role_delete: { get label() { return t('Roles deleted'); }, unit: 'roles' },
    kick: { get label() { return t('Members kicked'); }, unit: 'kicks' },
    ban: { get label() { return t('Members banned'); }, unit: 'bans' },
    purge: { get label() { return t('Bulk message deletes'); }, unit: 'purges' },
    permission_grant: { get label() { return t('Powerful permissions handed out'); }, unit: 'grants' },
};

export interface RowsProps { ctx: SafetyCtx }

const useRow = (ctx: SafetyCtx) => {
    const s: SafetySettings = ctx.view.settings;
    const preset = ctx.view.presets[ctx.view.level];
    const changed = (p: string) => !!preset && changedFromPreset(s, preset, p);
    return { s, L: ctx.view.limits, changed, dis: ctx.saving };
};

export function LockdownRows({ ctx }: RowsProps) {
    const { s, L, changed, dis } = useRow(ctx);
    const slow = slowmodeOptions(s.lockdown.slowmode_seconds, L.MAX_SLOWMODE_SECONDS ?? 21600);
    return (
        <>
            <SettingRow label={t('New people trying to join')} changed={changed('lockdown.join_mode')}>
                <ClSelect<string> value={s.lockdown.join_mode} options={LOCKDOWN_JOIN} ariaLabel={t('Joins during lockdown')} disabled={dis}
                    onChange={x => void ctx.setKnob('lockdown.join_mode', x, t('Joins during a lockdown'), val => LOCKDOWN_JOIN.find(o => o.value === val)?.label ?? String(val))} />
            </SettingRow>
            <SettingRow label={t('Recent joiners become read-only')} hint={t('People who joined in the last hour and have no role can read but not post.')} changed={changed('lockdown.quarantine_recent')}>
                <ClToggle checked={s.lockdown.quarantine_recent} disabled={dis} aria-label={t('Make recent joiners read-only during a lockdown')}
                    onChange={x => void ctx.setKnob('lockdown.quarantine_recent', x, 'Recent joiners', val => (val ? 'read-only in a lockdown' : 'unaffected'))} />
            </SettingRow>
            <SettingRow label={t('Slowmode in every text channel')} hint={t('How long each member waits between messages while the lockdown lasts.')} changed={changed('lockdown.slowmode_seconds')}>
                <ClSelect<string> value={String(s.lockdown.slowmode_seconds)} options={slow} ariaLabel={t('Lockdown slowmode')} disabled={dis}
                    onChange={x => void ctx.setKnob('lockdown.slowmode_seconds', Number(x), 'Lockdown slowmode', val => secondsLabel(Number(val)).toLowerCase())} />
            </SettingRow>
        </>
    );
}

export function RogueRows({ ctx }: RowsProps) {
    const { s, L, changed, dis } = useRow(ctx);
    return (
        <>
            {!ctx.isOwner && <p className="ms-row-note">{t('You can make this stricter. Only the server owner can turn it down.')}</p>}
            <SettingRow label={t('When a moderator goes over a limit')} changed={changed('antinuke.mode')}>
                <ClSelect<string> value={s.antinuke.mode} options={ANTINUKE_SHORT} ariaLabel={t('Rogue-moderator response')} disabled={dis}
                    onChange={x => void ctx.setKnob('antinuke.mode', x as AntiNukeMode, 'Rogue-moderator response', val => ANTINUKE_SHORT.find(o => o.value === val)?.label ?? String(val))} />
            </SettingRow>
            {(Object.keys(BUDGET_ROW) as Array<keyof typeof BUDGET_ROW>).map(k => (
                <SettingRow key={k} label={BUDGET_ROW[k].label} hint={t('Most allowed in any 10 minutes, per moderator.')} changed={changed(`antinuke.budgets.${k}`)}>
                    <span className="ms-num-unit">
                        <CommitNumber value={s.antinuke.budgets[k]} min={1} max={L.MAX_BUDGET ?? 200} label={t('{label}: most in 10 minutes', { label: BUDGET_ROW[k].label })} disabled={dis}
                            onCommit={n => void ctx.setKnob(`antinuke.budgets.${k}`, n, BUDGET_ROW[k].label, val => `at most ${val} in 10 minutes`)} />
                        <span className="ms-muted">{BUDGET_ROW[k].unit}</span>
                    </span>
                </SettingRow>
            ))}
        </>
    );
}

export function DmRows({ ctx }: RowsProps) {
    const { s, L, changed, dis } = useRow(ctx);
    const waits = friendWaitOptions(s.dm.friend_request_min_days, L.MAX_FRIEND_REQUEST_DAYS ?? 30);
    return (
        <>
            <SettingRow label={t('New members can send friend requests')} hint={t('Counted from when they joined this server. DMs need a friendship, so this is what stops DM spam from server-mates.')} changed={changed('dm.friend_request_min_days')}>
                <ClSelect<string> value={String(s.dm.friend_request_min_days)} options={waits} ariaLabel={t('When new members can send friend requests')} disabled={dis}
                    onChange={x => void ctx.setKnob('dm.friend_request_min_days', Number(x), t('Friend requests from new members'), val => daysLabel(Number(val)).toLowerCase())} />
            </SettingRow>
            <SettingRow label={t('Pause friend requests in a lockdown')} hint={t('Between members of this server, while a lockdown lasts.')} changed={changed('dm.pause_in_lockdown')}>
                <ClToggle checked={s.dm.pause_in_lockdown} disabled={dis} aria-label={t('Pause friend requests in a lockdown')}
                    onChange={x => void ctx.setKnob('dm.pause_in_lockdown', x, t('Friend requests in a lockdown'), val => (val ? 'paused' : 'allowed'))} />
            </SettingRow>
        </>
    );
}
