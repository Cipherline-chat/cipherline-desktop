/**
 * Bot platform T8: a form (modal) a bot asked to show, on the house DialogFrame. Text inputs (Discord's `TextInput`,
 * bare in an action row or wrapped in a `Label`) and select menus in a `Label` (string, user, role, mentionable,
 * channel; contract 9.5.d); anything else makes the whole form unshowable rather than half-shown. The footer always warns against typing a password: the bot reads every word.
 *
 * Submitting sends a type 5 interaction (ModalSubmit) sealed to the bot, in Discord's data shape.
 */
import React, { useMemo, useRef, useState } from 'react';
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

/** How long Submit waits before it gives the button back. */
const SEND_LIMIT_MS = 30_000;

export const AppModal: React.FC<{ req: ModalRequest }> = ({ req }) => {
    const parsed = useMemo(() => parseModal(req.modal), [req.modal]);
    const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries((parsed?.fields ?? []).map((f) => [f.customId, f.value])));
    // ── Select menus in forms (contract 9.5.d) ──
    const directory = usePickerDirectory(req.guildId ?? req.channelId); // a bot DM's lists are under its id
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
    const formRef = useRef<HTMLFormElement>(null);
    /** The fields still wanting something, by the label on screen, in the form's order. */
    const missing = (parsed?.order ?? []).filter((o) => errors[o.customId]).map((o) => ({
        id: o.customId,
        label: (o.kind === 'select' ? parsed!.selects : parsed!.fields).find((x) => x.customId === o.customId)!.label,
    }));

    const submit = async () => {
        if (!parsed) return;
        setTouched(true);
        if (invalid) {
            // Submit stays usable: each press shows where to go.
            const field = [...(formRef.current?.querySelectorAll<HTMLElement>('[data-field]') ?? [])].find((el) => el.dataset.field === missing[0]?.id);
            field?.scrollIntoView?.({ block: 'nearest' });
            field?.querySelector<HTMLElement>('input, textarea, select, button, [tabindex]')?.focus();
            return;
        }
        setSending(true);
        setErr(null);
        let limit: ReturnType<typeof setTimeout> | undefined;
        try {
            const args = {
                serverId: req.guildId, channelId: req.channelId, appId: req.appId, appName: req.appName,
                type: Bots.InteractionType.ModalSubmit, data: modalSubmitData(parsed, values, picks, directory),
                messageId: req.messageId ?? undefined, messageEphemeral: !!req.messageEphemeral, label: parsed.title,
            };
            const late = new Promise<{ ok: false; code: string }>((done) => { limit = setTimeout(() => done({ ok: false, code: 'no_response' }), SEND_LIMIT_MS); });
            const r = await Promise.race([invoke(args), late]);
            if (r.ok) closeModal();
            else if (r.code === 'RATE_LIMITED' || r.code === 'OFFLINE' || r.code === 'no_response') setErr(failureText(r.code, req.appName));
            else { recordFailure(args, r.code); closeModal(); }
        } catch {
            setErr(failureText(null, req.appName));
        } finally {
            clearTimeout(limit);
            setSending(false);
        }
    };

    return (
        <ClModal open onClose={closeModal} width={480} label={parsed?.title ?? req.appName} cardClassName="dlg-card">
            <DialogHeader icon={<FileText size={18} />} title={parsed?.title ?? req.appName} subtitle={t('A form from {app}', { app: req.appName })} />
            <DialogBody className="dlg-body--fields">
                {parsed ? (
                    <form ref={formRef} className="app-modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
                        {parsed.order.map((o, i) => {
                            const id = `app-modal-${i}`;
                            if (o.kind === 'select') {
                                const sf = parsed.selects.find((x) => x.customId === o.customId)!;
                                const e = touched ? errors[sf.customId] : null;
                                return (
                                    <div key={sf.customId} data-field={sf.customId}>
                                        <ClField htmlFor={id} label={<>{sf.label}{sf.required && <span className="app-req" aria-hidden="true"> *</span>}</>} error={e ?? undefined} note={sf.description ?? undefined}>
                                            <FormSelect id={id} f={sf} value={picks[sf.customId] ?? []} invalid={!!e} dir={directory} onChange={(v) => setPicks((p) => ({ ...p, [sf.customId]: v }))} />
                                        </ClField>
                                    </div>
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
                                <div key={f.customId} data-field={f.customId}>
                                    <ClField htmlFor={id} label={<>{f.label}{f.required && <span className="app-req" aria-hidden="true"> *</span>}</>} error={e ?? undefined} note={f.description ?? undefined}>
                                        {f.paragraph ? <ClTextarea {...common} rows={4} /> : <ClInput {...common} autoFocus={parsed.order[0]?.customId === f.customId} />}
                                    </ClField>
                                </div>
                            );
                        })}
                        <button type="submit" hidden />
                    </form>
                ) : (
                    <div className="app-modal-bad">{t('{app} sent a form Cipherline can not show.', { app: req.appName })}</div>
                )}
            </DialogBody>
            {touched && missing.length > 0 && <div data-testid="app-modal-missing"><DialogError>{t('Still needed: {fields}', { fields: missing.map((m) => m.label).join(', ') })}</DialogError></div>}
            {err && <DialogError>{err}</DialogError>}
            <DialogFooter hint={<span className="app-pw-warn"><KeyRound size={13} aria-hidden="true" />{t('{app} reads what you type. Never enter a password here.', { app: req.appName })}</span>}>
                <ClButton variant="ghost" size="sm" onClick={closeModal}>{t('Cancel')}</ClButton>
                <ClButton size="sm" disabled={!parsed || sending} onClick={() => void submit()}>{sending ? t('Sending…') : t('Submit')}</ClButton>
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
