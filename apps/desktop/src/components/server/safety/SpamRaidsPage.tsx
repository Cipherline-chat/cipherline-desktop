import { useState } from 'react';
import axios from 'axios';
import { Cloud, Plus } from 'lucide-react';
import { ClSegment, ClSelect } from '../../cl';
import { apiUrl } from '../../../utils/apiPath';
import { RAID_MODE_OPTIONS, type HoneypotAction, type RaidMode } from '../../../utils/safety';
import { fromSeconds, toSeconds, type SentenceUnitId } from '../kit/sentence';
import { KitNote, SentenceRule } from '../kit/ModKit';
import { CLEANUP_WINDOWS, HONEYPOT_ACTIONS, HONEYPOT_DURATION, buildHoneypotPut, buildTrapChannelBody, honeypotSentence, modConfigOf, modWarnings } from './safetyLogic';
import { LockdownRows } from './knobRows';
import { SpamRuleCard } from './SpamRuleCards';
import { CommitNumber, InlineError, RowCard, Skeleton, type SafetyCtx } from './parts';
import { errText, useTextChannels } from './useSafety';
import { t, tx } from '../../../i18n';

/**
 * Safety -> Spam and raids (SPEC 5.2). Real rules only:
 *   - the RAID sentence (`settings.raid`) and what a lockdown does (`settings.lockdown`);
 *   - the TRAP CHANNEL (`mod.honeypot`): a text channel nobody should post in; whoever does is quarantined, timed out, kicked or banned.
 *   - MESSAGE FLOOD and REACTION SPAM (`mod.spam`): server-side counters, metadata only, Test only until the owner says otherwise.
 *   - RISKY FILES is a device-run filter (it reads file names, which the server never sees), so it lives in Rules and filters; this page
 *     only points at it. "Same thing in many channels" is a content rule (the repeat filter there).
 */
const UNITS: SentenceUnitId[] = ['minutes', 'hours', 'days'];

export function SpamRaidsPage({ ctx }: { ctx: SafetyCtx }) {
    const s = ctx.view.settings;
    const raidOn = s.raid.mode !== 'off';
    const preset = ctx.view.presets[ctx.view.level];
    const { channels, error: chError, reload: reloadChannels } = useTextChannels(ctx.serverId, ctx.token);
    const hp = modConfigOf(ctx.view).honeypot;
    const [busy, setBusy] = useState(false);
    const [createError, setCreateError] = useState<string | null>(null);
    const warnings = modWarnings(ctx.view).filter(w => /HONEYPOT|TRAP/i.test(w));

    const known = channels?.find(c => c.channel_id === hp.channel_id) ?? null;
    const missing = !!hp.channel_id && channels !== null && !known;
    const dur = fromSeconds(hp.duration_s);
    const durUnit: SentenceUnitId = UNITS.includes(dur.unit) ? dur.unit : 'minutes';
    const durAmount = UNITS.includes(dur.unit) ? dur.amount : Math.round(hp.duration_s / 60);

    const setHp = (change: Parameters<typeof buildHoneypotPut>[0], message: string | ((v: import('../../../utils/safety').SafetyView) => string), undo: Parameters<typeof buildHoneypotPut>[0]) =>
        ctx.saveMod(buildHoneypotPut(change), message, buildHoneypotPut(undo));

    const createForMe = async () => {
        if (busy || !ctx.token) return;
        setBusy(true); setCreateError(null);
        try {
            const res = await axios.post(apiUrl`/servers/${ctx.serverId}/channels`, buildTrapChannelBody(), { headers: { Authorization: `Bearer ${ctx.token}` } });
            const created = res.data as { channel_id?: string; name?: string };
            await reloadChannels();
            if (created.channel_id) await setHp({ channel_id: created.channel_id }, t('Trap channel is now #{count}', { count: created.name ?? 'do-not-post' }), { channel_id: hp.channel_id });
        } catch (e) { setCreateError(errText(e, t('Could not create the channel.'))); } finally { setBusy(false); }
    };

    const channelOptions = [
        { value: '', label: t('Not set') },
        ...(channels ?? []).map(c => ({ value: c.channel_id, label: `#${c.name}` })),
        ...(missing ? [{ value: hp.channel_id!, label: t('A channel that no longer exists') }] : []),
    ];

    return (
        <div className="ms-stack" data-testid="safety-spam-page">
            <p className="ms-cloud"><Cloud size={13} aria-hidden="true" /> {' '}{t('Runs on Cipherline’s servers. Raid protection counts joins, never messages.')}</p>

            <SentenceRule title={t('Raid')} enabled={raidOn} data-testid="rule-raid"
                onToggle={on => void ctx.setKnob('raid.mode', on ? (preset && preset.raid.mode !== 'off' ? preset.raid.mode : 'alert') : 'off', 'Raid response', v => RAID_MODE_OPTIONS.find(o => o.value === v)?.label ?? String(v))}
                when={<>
                    <CommitNumber value={s.raid.joins_per_minute} min={ctx.view.limits.MIN_JOINS_PER_MINUTE ?? 3} max={ctx.view.limits.MAX_JOINS_PER_MINUTE ?? 1000} label={t('People joining per minute')} disabled={ctx.saving}
                        onCommit={n => void ctx.setKnob('raid.joins_per_minute', n, 'Raid threshold', v => `${v} joins a minute`)} />
                    <span>{t('people join in 1 minute')}</span>
                    <span className="ms-muted ms-sentence-note">{(ctx.view.raid.joins_last_minute !== null ? t('For a server your size it never triggers below {threshold}. {joins_last_minute} joined in the last minute.', { threshold: ctx.view.raid.threshold, joins_last_minute: ctx.view.raid.joins_last_minute }) : t('For a server your size it never triggers below {threshold}.', { threshold: ctx.view.raid.threshold }))}</span>
                </>}
                then={raidOn ? <>
                    <ClSelect<string> value={s.raid.mode} ariaLabel={t('Raid response')} disabled={ctx.saving} style={{ minWidth: 220 }}
                        options={RAID_MODE_OPTIONS.filter(o => o.value !== 'off')} onChange={x => void ctx.setKnob('raid.mode', x as RaidMode, 'Raid response', v => RAID_MODE_OPTIONS.find(o => o.value === v)?.label ?? String(v))} />
                    {s.raid.mode === 'lockdown' && <><span>{t('for')}</span><CommitNumber value={s.raid.lockdown_minutes} min={1} max={ctx.view.limits.MAX_LOCKDOWN_MINUTES ?? 1440} label={t('Automatic lockdown minutes')} disabled={ctx.saving}
                        onCommit={n => void ctx.setKnob('raid.lockdown_minutes', n, 'Automatic lockdown', v => `${v} minutes`)} /><span>{t('minutes')}</span></>}
                </> : <span className="ms-muted">{t('Nothing happens when lots of people join at once.')}</span>} />

            <SpamRuleCard ctx={ctx} id="flood" />
            <SpamRuleCard ctx={ctx} id="reaction_spam" />
            <KitNote>{t('Risky files (programs and installers) and repeated messages are filters that run on each member’s own device, because the server never sees file names or text.')}{' '}
                <button type="button" className="mk-link" onClick={() => ctx.goTo({ kind: 'tab', tab: 'rules' })}>{t('Set them in Rules & filters')}</button>.</KitNote>

            <RowCard title={t('During a lockdown')} hint={t('Applies whoever starts it: you, a moderator or raid protection. Ending the lockdown puts everything back.')} testId="lockdown-behaviour">
                <LockdownRows ctx={ctx} />
            </RowCard>

            <SentenceRule title={t('Trap channel')} data-testid="rule-trap"
                when={<>
                    <span>{t('anyone posts in')}</span>
                    {channels === null && !chError ? <Skeleton rows={1} label={t('Loading channels')} /> : (
                        <ClSelect<string> value={hp.channel_id ?? ''} options={channelOptions} ariaLabel={t('Trap channel')} disabled={ctx.saving || busy} style={{ minWidth: 200 }}
                            search={(channels?.length ?? 0) >= 8 ? { filter: (opts, q) => opts.filter(o => String(o.label).toLowerCase().includes(q.trim().toLowerCase())), placeholder: t('Find a channel') } : undefined}
                            onChange={v => void setHp({ channel_id: v || null }, v ? `Trap channel is now #${channels?.find(c => c.channel_id === v)?.name ?? 'set'}` : 'Trap channel removed', { channel_id: hp.channel_id })} />
                    )}
                    <button type="button" className="ms-btn is-sm" disabled={busy || ctx.saving} onClick={() => void createForMe()}><Plus size={13} aria-hidden="true" /> {(busy ? t('Creating…') : t('Create it for me'))}</button>
                </>}
                then={hp.channel_id ? <>
                    <ClSegment<HoneypotAction> value={hp.action} options={HONEYPOT_ACTIONS.map(a => ({ value: a.id, label: a.label }))}
                        onChange={v => void setHp({ action: v }, t('Trap channel: {label}', { label: HONEYPOT_ACTIONS.find(a => a.id === v)?.label.toLowerCase() }), { action: hp.action })} />
                    {hp.action === 'timeout' && <>
                        <CommitNumber value={durAmount} min={1} max={Math.floor(HONEYPOT_DURATION.max / toSeconds(1, durUnit))} label={t('Time-out length')} disabled={ctx.saving}
                            onCommit={n => void setHp({ duration_s: toSeconds(n, durUnit) }, t('Trap time-out length saved'), { duration_s: hp.duration_s })} />
                        <ClSelect<SentenceUnitId> className="mk-unit" value={durUnit} ariaLabel={t('Time-out unit')} disabled={ctx.saving} options={UNITS.map(u => ({ value: u, label: u }))}
                            onChange={u => void setHp({ duration_s: toSeconds(durAmount, u) }, t('Trap time-out length saved'), { duration_s: hp.duration_s })} />
                    </>}
                    <ClSelect<string> value={String(hp.cleanup_window_s)} ariaLabel={t('Message cleanup')} disabled={ctx.saving} options={CLEANUP_WINDOWS} style={{ minWidth: 200 }}
                        onChange={x => void setHp({ cleanup_window_s: Number(x) }, t('Trap cleanup saved'), { cleanup_window_s: hp.cleanup_window_s })} />
                </> : <span className="ms-muted">{tx('Pick a channel, or let us make <strong>#do-not-post</strong>. Bots that post everywhere hit it first.', undefined, { strong: (chunks) => <strong>{chunks}</strong> })}</span>} />
            {hp.channel_id && <p className="ms-group-hint" data-testid="trap-sentence">{t('{hp} {hint} Owners, admins and moderators are never actioned.', { hp: honeypotSentence(hp, known?.name ?? null), hint: HONEYPOT_ACTIONS.find(a => a.id === hp.action)?.hint })}</p>}
            {missing && <KitNote tone="caution">{t('The trap channel was deleted. Pick another channel or create a new one.')}</KitNote>}
            {warnings.map(w => <KitNote key={w} tone="caution">{w}</KitNote>)}
            {chError && <InlineError message={t('Could not load the channel list.')} onRetry={() => void reloadChannels()} />}
            {createError && <InlineError message={createError} />}
        </div>
    );
}
