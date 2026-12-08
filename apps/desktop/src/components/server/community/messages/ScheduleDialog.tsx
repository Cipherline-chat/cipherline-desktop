import React, { useMemo, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { ClButton, ClModal, ClSelect } from '../../../cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader, DialogText } from '../../../dialog/DialogFrame';
import { useToast } from '../../../../contexts/ToastContext';
import { scheduleOnce, scheduleSeries } from '../../../../utils/scheduledMessages';
import { cardDraftProblems, cardFromDraft, type CardDraft } from '../../../messageCard/infoCardModel';
import { CardPictureUploadError, PICTURE_COPY, withUploadedPicture } from '../../../messageCard/cardPicture';
import { createThumbUploader } from '../../../../utils/linkEmbeds/uploadThumb';
import { API_BASE } from '../../../../constants';
import { KitNote } from '../../kit/ModKit';
import type { ChannelLite } from '../automationsModel';
import type { ServerRef } from '../communityParts';
import {
    REPEAT_OPTIONS, SERIES_QUEUE, WEEKDAYS, blankSchedule, cronFor, deviceZone, describeSchedule, firstOccurrences, formatInZone, listTimeZones, mapScheduleError, resolveOnce, scheduleProblems,
    type Repeat, type ScheduleDraft,
} from '../scheduleModel';
import '../../../../styles/mod-messages.css';
import * as i18n from '../../../../i18n';

/** The five times shown under the form: what the server will be asked to release, in the chosen zone and (when different) on this computer's clock. */
// eslint-disable-next-line react-refresh/only-export-components -- a pure helper unit-tested on its own, kept beside the one component that uses it
export function previewTimes(d: ScheduleDraft, now: Date): Date[] { return firstOccurrences(d, now, 5); }

export interface ScheduleDialogProps {
    open: boolean; onClose: () => void; server: ServerRef; token: string | null; userId: string | null; deviceId: string | null; channels: ChannelLite[]; draft: CardDraft;
    /** After it is scheduled; the id of a one-off message (a repeating one has no single id an automation could release). */
    onScheduled: (scheduledId?: string) => void;
}

/**
 * Schedule a card: once or on a rhythm, in a real time zone (09:00 stays 09:00 local across clock changes). Every message is encrypted on this device
 * NOW and the server releases it later, so this device keeps a copy of the card to top a repeating message up.
 */
export const ScheduleDialog: React.FC<ScheduleDialogProps> = ({ open, onClose, server, token, userId, deviceId, channels, draft, onScheduled }) => {
    const toast = useToast();
    const [s, setS] = useState<ScheduleDraft>(() => blankSchedule());
    const [channelId, setChannelId] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const now = new Date();
    const zones = useMemo(() => listTimeZones(s.tz), [s.tz]);
    const mine = deviceZone();
    const chosen = channelId && channels.some(c => c.channel_id === channelId) ? channelId : channels[0]?.channel_id ?? '';

    const probs = [...cardDraftProblems(draft), ...scheduleProblems(s, now)];
    const times = probs.length ? [] : previewTimes(s, now);
    const adjusted = s.repeat === 'none' ? resolveOnce(s.date, s.time, s.tz)?.adjusted === true : false;
    const patch = (p: Partial<ScheduleDraft>) => { setS(x => ({ ...x, ...p })); setErr(null); };

    const submit = async () => {
        if (busy || !token || !userId || !deviceId || !chosen || probs.length) return;
        setBusy(true); setErr(null);
        const ctx = { userId, deviceId, token };
        try {
            // The picture (if any) is encrypted and uploaded to THIS channel now; if that fails nothing is scheduled.
            const card = cardFromDraft(await withUploadedPicture(draft, createThumbUploader({ token, apiBase: API_BASE, channelId: chosen })));
            let kept: boolean;
            let createdId: string | undefined;
            if (s.repeat === 'none') {
                const at = resolveOnce(s.date, s.time, s.tz)?.at;
                if (!at) { setErr(i18n.t('That time is not a real time in that zone.')); return; }
                const made = await scheduleOnce(server.server_id, chosen, card, at, ctx);
                kept = made.kept; createdId = made.id || undefined;
            } else {
                const cron = cronFor(s);
                const list = firstOccurrences(s, new Date(), SERIES_QUEUE);
                if (!cron || !list.length) { setErr(i18n.t('That schedule never runs.')); return; }
                kept = (await scheduleSeries(server.server_id, chosen, card, cron, s.tz, list, ctx)).kept;
            }
            toast.push({ kind: 'success', message: s.repeat === 'none' ? i18n.t('Message scheduled.') : i18n.t('Repeating message scheduled.') });
            if (!kept) toast.push({ kind: 'info', message: i18n.t('This device could not keep a copy of the card, so it cannot top it up or change its time later.') });
            onScheduled(createdId);
        } catch (e) { setErr(e instanceof CardPictureUploadError ? PICTURE_COPY.upload : mapScheduleError(e).message); }
        finally { setBusy(false); }
    };

    return (
        <ClModal open={open} onClose={onClose} width={540} label={i18n.t('Schedule a message')} cardClassName="dlg-card">
            <div className="dlg-form" data-testid="schedule-dialog">
                <DialogHeader icon={<CalendarClock size={18} />} title={i18n.t('Schedule a message')} />
                <DialogBody className="dlg-body--fields">
                <div className="mmsg-stack">
                <DialogText>{i18n.t('It is encrypted on this device now and posted as you at the time you choose. Cipherline\'s servers only hold the encrypted message until then.')}</DialogText>
                {channels.length === 0 ? <KitNote tone="caution">{i18n.t('This server has no text channel to post in yet.')}</KitNote> : (
                    <div className="mcb-fields">
                        <div className="mcb-field"><span className="dlg-label">{i18n.t('Channel')}</span>
                            <ClSelect<string> ariaLabel={i18n.t('Channel to post in')} value={chosen} options={channels.map(c => ({ value: c.channel_id, label: `#${c.name}` }))} onChange={setChannelId} /></div>
                        <div className="mcb-field"><span className="dlg-label">{i18n.t('How often')}</span>
                            <ClSelect<Repeat> ariaLabel={i18n.t('How often')} value={s.repeat} options={REPEAT_OPTIONS.map(o => ({ value: o.value, label: o.label }))} onChange={v => patch({ repeat: v })} /></div>
                        <div className="mcb-field"><label className="dlg-label" htmlFor="sch-date">{(s.repeat === 'none' ? i18n.t('Date') : i18n.t('Starting on'))}</label>
                            <input id="sch-date" type="date" className="inp" value={s.date} onChange={e => patch({ date: e.target.value })} /></div>
                        <div className="mcb-field"><label className="dlg-label" htmlFor="sch-time">{i18n.t('Time')}</label>
                            <input id="sch-time" type="time" className="inp" value={s.time} onChange={e => patch({ time: e.target.value })} /></div>
                        <div className="mcb-field mmsg-wide"><span className="dlg-label">{i18n.t('Time zone')}</span>
                            <ClSelect<string> ariaLabel={i18n.t('Time zone')} value={s.tz} options={zones.map(z => ({ value: z, label: z.replace(/_/g, ' ') }))} onChange={v => patch({ tz: v })}
                                search={{ filter: (opts, q) => opts.filter(o => String(o.value).toLowerCase().includes(q.trim().toLowerCase().replace(/\s+/g, '_'))), placeholder: i18n.t('Search time zones'), ariaLabel: i18n.t('Search time zones'), rowHeight: 34, emptyText: () => i18n.t('No time zone matches') }} />
                            {s.tz !== mine && <span className="mcb-mini">{i18n.t('Your computer is in {replace}.', { replace: mine.replace(/_/g, ' ') })}</span>}</div>
                        {s.repeat === 'weekly' && (
                            <div className="mcb-field mmsg-wide"><span className="dlg-label" id="sch-days">{i18n.t('On these days')}</span>
                                <div className="mcb-days" role="group" aria-labelledby="sch-days">
                                    {WEEKDAYS.map(w => (
                                        <button key={w.n} type="button" className="mcb-day" aria-pressed={s.weekdays.includes(w.n)} aria-label={w.long}
                                            onClick={() => patch({ weekdays: s.weekdays.includes(w.n) ? s.weekdays.filter(n => n !== w.n) : [...s.weekdays, w.n] })}>{w.short}</button>
                                    ))}
                                </div></div>
                        )}
                        {s.repeat === 'monthly' && (
                            <div className="mcb-field"><span className="dlg-label">{i18n.t('Day of the month')}</span>
                                <ClSelect<string> ariaLabel={i18n.t('Day of the month')} value={String(s.dom)} options={Array.from({ length: 28 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))} onChange={v => patch({ dom: Number(v) })} /></div>
                        )}
                    </div>
                )}

                {(draft.picture || draft.image) && <p className="mcb-mini" data-testid="schedule-picture-note">{i18n.t('This card has a picture. It stays as long as the channel keeps attachments, so a card scheduled far ahead, or one that repeats, may lose it.')}</p>}
                <section className="mmsg-next" aria-label={i18n.t('Next times')} data-testid="schedule-next">
                    <span className="mcb-flow-label">{(s.repeat === 'none' ? i18n.t('It will post at') : i18n.t('The next five times'))}</span>
                    {times.length > 0 ? (
                        <ul className="mcb-runs">
                            {times.map(t => (
                                <li key={t.getTime()}>{formatInZone(t, s.tz)}{s.tz !== mine && <span className="mmsg-dim"> {' '}{i18n.t('({t} on your computer)', { t: formatInZone(t, mine) })}</span>}</li>
                            ))}
                        </ul>
                    ) : <p className="mcb-mini">{i18n.t('Fill in the details to see the times.')}</p>}
                    {times.length > 0 && <p className="mcb-mini">{describeSchedule(s)}</p>}
                    {adjusted && <p className="mcb-mini" role="status">{i18n.t('That clock time does not exist on that day (the clocks move forward), so it posts at the time shown above instead.')}</p>}
                    {s.repeat !== 'none' && <p className="mcb-mini">{i18n.t('The next {SERIES_QUEUE} are prepared now. This device tops them up as they run low, so keep this app signed in here.', { SERIES_QUEUE })}</p>}
                </section>

                {probs.length > 0 && <ul className="mcb-problems" role="alert" data-testid="schedule-problems">{probs.map(p => <li key={p}>{p}</li>)}</ul>}
                </div>
                </DialogBody>
                {err && <DialogError><span data-testid="schedule-error">{err}</span></DialogError>}
                <DialogFooter>
                    <ClButton size="sm" variant="ghost" onClick={onClose}>{i18n.t('Cancel')}</ClButton>
                    <ClButton size="sm" variant="primary" loading={busy} disabled={busy || probs.length > 0 || !chosen || !deviceId} onClick={() => void submit()}>{i18n.t('Schedule')}</ClButton>
                </DialogFooter>
            </div>
        </ClModal>
    );
};

export default ScheduleDialog;
