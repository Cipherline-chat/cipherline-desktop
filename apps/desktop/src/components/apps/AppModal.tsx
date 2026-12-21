/**
 * Bot platform T8: a form (modal) a bot asked to show, on the house DialogFrame. Text inputs (Discord's `TextInput`,
 * bare in an action row or wrapped in a `Label`) and select menus in a `Label` (string, user, role, mentionable,
 * channel; contract 9.5.d); anything else makes the whole form unshowable rather than half-shown. The footer always warns against typing a password: the bot reads every word.
 *
 * Submitting sends a type 5 interaction (ModalSubmit) sealed to the bot, in Discord's data shape.
 */
import React, { useMemo, useState } from 'react';
import { Bots } from '@cipherline/shared';
import { FileText, KeyRound } from 'lucide-react';
import { ClButton, ClField, ClFilterMenu, ClInput, ClModal, ClSelect, ClTextarea } from '../cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader } from '../dialog/DialogFrame';
import { closeModal, invoke, recordFailure, type ModalRequest } from '../../utils/apps/appsClient';
import { failureText } from './appActions';
import { fieldError, modalSubmitData, parseModal, selectFieldError, type ModalSelectField } from '../../utils/apps/modalModel';
import { defaultPicks } from '../../utils/apps/selectModel';
import { AppEntityPicker } from './AppEntityPicker';
import { usePickerDirectory } from './useApps';
import { t } from '../../i18n';
import './apps.css';

export const AppModal: React.FC<{ req: ModalRequest }> = ({ req }) => {
    const parsed = useMemo(() => parseModal(req.modal), [req.modal]);
    const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries((parsed?.fields ?? []).map((f) => [f.customId, f.value])));
    // ── Select menus in forms (contract 9.5.d) ──
    const directory = usePickerDirectory(req.guildId);
    const [picks, setPicks] = useState<Record<string, string[]>>(() => Object.fromEntries((parsed?.selects ?? []).map((f) => [f.customId, f.select.selectType === 3 ? f.select.options.filter((o) => o.isDefault).map((o) => o.value).slice(0, f.select.max) : defaultPicks(f.select)])));
    const [touched, setTouched] = useState(false);
    const [sending, setSending] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const errors: Record<string, string | null> = parsed
        ? {
            ...Object.fromEntries(parsed.fields.map((f) => [f.customId, fieldError(f, values[f.customId] ?? '')])),
            ...Object.fromEntries(parsed.selects.map((f) => [f.customId, selectFieldError(f, picks[f.customId] ?? [])])),
        }
        : {};
    const invalid = Object.values(errors).some(Boolean);

    const submit = async () => {
        if (!parsed) return;
        setTouched(true);
        if (invalid) return;
        setSending(true);
        setErr(null);
        const args = {
            serverId: req.guildId, channelId: req.channelId, appId: req.appId, appName: req.appName,
            type: Bots.InteractionType.ModalSubmit, data: modalSubmitData(parsed, values, picks, directory),
            messageId: req.messageId ?? undefined, messageEphemeral: !!req.messageEphemeral, label: parsed.title,
        };
        const r = await invoke(args);
        setSending(false);
        if (r.ok) closeModal();
        else if (r.code === 'RATE_LIMITED' || r.code === 'OFFLINE') setErr(failureText(r.code, req.appName));
        else { recordFailure(args, r.code); closeModal(); }
    };

    return (
        <ClModal open onClose={closeModal} width={480} label={parsed?.title ?? req.appName} cardClassName="dlg-card">
            <DialogHeader icon={<FileText size={18} />} title={parsed?.title ?? req.appName} subtitle={t('A form from {app}', { app: req.appName })} />
            <DialogBody className="dlg-body--fields">
                {parsed ? (
                    <form className="app-modal-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
                        {parsed.order.map((o, i) => {
                            const id = `app-modal-${i}`;
                            if (o.kind === 'select') {
                                const sf = parsed.selects.find((x) => x.customId === o.customId)!;
                                const e = touched ? errors[sf.customId] : null;
                                return (
                                    <ClField key={sf.customId} htmlFor={id} label={<>{sf.label}{sf.required && <span className="app-req" aria-hidden="true"> *</span>}</>} error={e ?? undefined} note={sf.description ?? undefined}>
                                        <FormSelect id={id} f={sf} value={picks[sf.customId] ?? []} invalid={!!e} dir={directory} onChange={(v) => setPicks((p) => ({ ...p, [sf.customId]: v }))} />
                                    </ClField>
                                );
                            }
                            const f = parsed.fields.find((x) => x.customId === o.customId)!;
                            const e = touched ? errors[f.customId] : null;
                            const common = {
                                id,
                                value: values[f.customId] ?? '',
                                placeholder: f.placeholder ?? undefined,
                                maxLength: f.max,
                                error: !!e,
                                onChange: (ev: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValues((v) => ({ ...v, [f.customId]: ev.target.value })),
                            };
                            return (
                                <ClField key={f.customId} htmlFor={id} label={<>{f.label}{f.required && <span className="app-req" aria-hidden="true"> *</span>}</>} error={e ?? undefined} note={f.description ?? undefined}>
                                    {f.paragraph ? <ClTextarea {...common} rows={4} /> : <ClInput {...common} autoFocus={parsed.order[0]?.customId === f.customId} />}
                                </ClField>
                            );
                        })}
                        <button type="submit" hidden />
                    </form>
                ) : (
                    <div className="app-modal-bad">{t('{app} sent a form Cipherline can not show.', { app: req.appName })}</div>
                )}
            </DialogBody>
            {err && <DialogError>{err}</DialogError>}
            <DialogFooter hint={<span className="app-pw-warn"><KeyRound size={13} aria-hidden="true" />{t('{app} reads what you type. Never enter a password here.', { app: req.appName })}</span>}>
                <ClButton variant="ghost" size="sm" onClick={closeModal}>{t('Cancel')}</ClButton>
                <ClButton size="sm" disabled={!parsed || sending || (touched && invalid)} onClick={() => void submit()}>{sending ? t('Sending…') : t('Submit')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

/** One select menu in a form: a string select (the bot's options) or a member / role / channel menu. */
const FormSelect: React.FC<{ id: string; f: ModalSelectField; value: string[]; invalid: boolean; dir: ReturnType<typeof usePickerDirectory>; onChange: (v: string[]) => void }> = ({ id, f, value, invalid, dir, onChange }) => {
    const s = f.select;
    if (s.selectType !== 3) return <span className="app-pick app-pick--form"><AppEntityPicker id={id} select={s} dir={dir} value={value} onChange={onChange} invalid={invalid} ariaLabel={f.label} /></span>;
    const placeholder = s.placeholder ?? t('Make a selection');
    if (s.max <= 1) {
        return (
            <ClSelect
                id={id}
                className="app-select app-select--form"
                ariaLabel={f.label}
                placeholder={placeholder}
                disabled={s.disabled}
                value={(value[0] ?? '') as string}
                options={s.options.map((o) => ({ value: o.value, label: <span className="app-opt"><span className="app-opt-label">{o.emoji ? `${o.emoji} ` : ''}{o.label}</span>{o.description && <span className="app-opt-desc">{o.description}</span>}</span>, triggerLabel: o.label }))}
                onChange={(v: string) => onChange(v ? [v] : [])}
            />
        );
    }
    return (
        <span className="app-select-multi">
            <ClFilterMenu label={placeholder} multi disabled={s.disabled} options={s.options.map((o) => ({ value: o.value, label: o.label, description: o.description ?? undefined }))} value={value} onChange={(next: string[]) => onChange(next.slice(0, s.max))} />
        </span>
    );
};

export default AppModal;
