import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Plus } from 'lucide-react';
import { APP_EMAIL_LIMITS, appEmailNoteProblem } from '@cipherline/shared';
import { ClButton, ClCheckbox, ClInput, ClMenu, ClMenuItem, ClMenuLabel, ClSegment, ClSelect, ClTextarea, ClToggle } from '../../../cl';
import { DEFAULT_TEMPLATE_TEXT, TEMPLATE_MAX_CHARS, TEMPLATE_VARIABLES, previewTemplate, templateProblem, type TemplateKind } from '../../../../utils/serverTemplates';
import {
    DURATION_UNITS, UNIT_SECONDS, WEEKDAYS, codeWordsOf, cronFromParts, knownZones, partsFromCron, slugCode, splitDuration, valueOf,
    type CronMode, type DurationUnit, type FieldSpec,
} from '../automationBuilderModel';
import { channelsOfKind, isVoiceRoom, unitWord } from '../automationsModel';
import { StaffRoleWarning } from '../communityParts';
import type { BuilderCtx, EmailAddress, MemberChoice, ScheduledChoice } from './types';
import { pickOrCreateRole, withCreateRole } from './roleCreateOption';
import * as i18n from '../../../../i18n';

/** The inputs a When / If / Then step is made of. Plain controls, tokens only; each one has an accessible name. */

export type FieldChange = (key: string, value: string | number | boolean | string[] | number[] | undefined) => void;
const NONE = '__none';

const optionsWithCurrent = (list: Array<{ value: string; label: string }>, cur: string, label: (id: string) => string) => (
    cur && !list.some(o => o.value.toLowerCase() === cur.toLowerCase()) ? [{ value: cur, label: label(cur) }, ...list] : list);

/** Seconds as a number plus a unit (minutes / hours / days), emitted as seconds. Key it by step so it resets when the step changes. */
export const DurationField: React.FC<{ label: string; seconds: number | undefined; onChange: (s: number | undefined) => void; invalid?: boolean }> = ({ label, seconds, onChange, invalid }) => {
    const init = splitDuration(seconds ?? 0);
    const [text, setText] = useState(seconds === undefined ? '' : String(init.n));
    const [unit, setUnit] = useState<DurationUnit>(seconds === undefined ? 'hours' : init.unit);
    const emit = (t: string, u: DurationUnit) => {
        const n = Number(t);
        onChange(t.trim() === '' || !Number.isFinite(n) ? undefined : Math.round(n * UNIT_SECONDS[u]));
    };
    const units: DurationUnit[] = unit === 'seconds' ? ['seconds', ...DURATION_UNITS] : DURATION_UNITS;
    return (
        <span className="mab-dur">
            <ClInput type="number" inputMode="numeric" min={0} className="mab-num" aria-label={label} error={invalid} value={text} placeholder={i18n.t('None')} onChange={e => { setText(e.target.value); emit(e.target.value, unit); }} />
            <ClSelect<DurationUnit> ariaLabel={i18n.t('{label}: unit', { label })} className="mab-unit" value={unit} options={units.map(u => ({ value: u, label: u }))} onChange={u => { setUnit(u); emit(text, u); }} />
        </span>
    );
};

/** Several channels from a pill menu (the voice and call "in these channels" condition). */
export const ChannelsPicker: React.FC<{ label: string; channels: BuilderCtx['channels']; value: string[]; onChange: (ids: string[]) => void; names: BuilderCtx['names'] }> = ({ label, channels, value, onChange, names }) => {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const text = value.length === 0 ? i18n.t('No channels') : value.length <= 2 ? value.map(names.channel).join(', ') : i18n.t('{count} channels', { count: value.length });
    return (
        <>
            <button ref={trigger} type="button" className={`mk-pill${value.length ? ' is-active' : ''}${open ? ' is-open' : ''}`} aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${text}`} onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-text">{text}</span><ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={trigger} role="dialog" label={label} contentWidth={280}>
                <div className="mk-scroll">
                    <ClMenuLabel>{label}</ClMenuLabel>
                    {channels.length === 0 && <div className="mk-empty" role="status">{i18n.t('No channels to pick yet.')}</div>}
                    {channels.map(c => {
                        const on = value.includes(c.channel_id);
                        return <ClMenuItem key={c.channel_id} role="menuitemcheckbox" check="box" checked={on} onSelect={() => onChange(on ? value.filter(x => x !== c.channel_id) : value.length < 25 ? [...value, c.channel_id] : value)}>{c.name}</ClMenuItem>;
                    })}
                </div>
            </ClMenu>
        </>
    );
};

const CRON_MODES: Array<{ value: CronMode; label: string }> = [
    { value: 'daily', get label() { return i18n.t('Every day'); } }, { value: 'weekly', get label() { return i18n.t('Every week'); } }, { value: 'hourly', get label() { return i18n.t('Every hour'); } }, { value: 'custom', get label() { return i18n.t('Custom schedule'); } },
];
const pad = (n: number) => String(n).padStart(2, '0');

/** The schedule trigger's When: a plain repeat + time, or a five-field cron behind "Custom". The zone is always chosen, never guessed. */
export const ScheduleField: React.FC<{ cron: string; tz: string; onChange: (patch: { cron?: string; tz?: string }) => void; invalid?: boolean }> = ({ cron, tz, onChange, invalid }) => {
    const [mode, setMode] = useState<CronMode>(() => partsFromCron(cron).mode);
    const parts = partsFromCron(cron);
    const setParts = (p: Partial<typeof parts>) => onChange({ cron: cronFromParts({ ...parts, ...p, mode: mode === 'custom' ? 'daily' : mode }) });
    return (
        <div className="mab-sched">
            <ClSelect<CronMode> ariaLabel={i18n.t('How often')} value={mode} options={CRON_MODES} onChange={m => { setMode(m); if (m !== 'custom') onChange({ cron: cronFromParts({ ...parts, mode: m }) }); }} />
            {mode === 'weekly' && <ClSelect<string> ariaLabel={i18n.t('Day of the week')} value={String(parts.dow)} options={WEEKDAYS.map((d, i) => ({ value: String(i), label: d }))} onChange={v => setParts({ dow: Number(v) })} />}
            {(mode === 'daily' || mode === 'weekly') && (
                <ClInput type="time" aria-label={i18n.t('Time of day')} className="mab-time" value={`${pad(parts.hour)}:${pad(parts.minute)}`}
                    onChange={e => { const m = /^(\d{2}):(\d{2})$/.exec(e.target.value); if (m) setParts({ hour: Number(m[1]), minute: Number(m[2]) }); }} />
            )}
            {mode === 'hourly' && <ClInput type="number" min={0} max={59} aria-label={i18n.t('Minute past the hour')} className="mab-num" value={parts.minute} onChange={e => setParts({ minute: Math.min(59, Math.max(0, Number(e.target.value) || 0)) })} />}
            {mode === 'custom' && <ClInput aria-label={i18n.t('Cron schedule: minute hour day-of-month month day-of-week')} className="mab-cron" error={invalid} value={cron} spellCheck={false} placeholder="0 9 * * *" onChange={e => onChange({ cron: e.target.value })} />}
            <ZoneField value={tz} onChange={z => onChange({ tz: z })} invalid={invalid} />
        </div>
    );
};

/** One field of a step, drawn by its kind. A blocked field says why and cannot be set. */
export const FieldInput: React.FC<{ spec: FieldSpec; step: object; ctx: BuilderCtx; onChange: FieldChange; invalid?: boolean; stepKey: string }> = ({ spec, step, ctx, onChange, invalid, stepKey }) => {
    const raw = valueOf(step, spec.key);
    const label = spec.label;
    if (spec.blocked) return null;
    switch (spec.kind) {
        case 'role': {
            const cur = typeof raw === 'string' ? raw : '';
            const list = (spec.anyRole ? ctx.anyRole : ctx.grantable).map(r => ({ value: r.role_id, label: r.name }));
            const base = [...(spec.required ? [] : [{ value: NONE, label: 'No one' }]), ...optionsWithCurrent(list, cur, ctx.names.role)];
            // A role this step hands out can be made from the list ("+ Create a role…" last); one it only looks at cannot.
            const options = spec.anyRole ? base : withCreateRole(base, ctx);
            const sel = <ClSelect<string> ariaLabel={label} className="mab-sel" placeholder={i18n.t('Pick a role')} value={cur || (spec.required ? '' : NONE)} options={options} onChange={v => pickOrCreateRole(v, ctx, id => onChange(spec.key, id === NONE ? undefined : id))} />;
            // A role this step HANDS OUT that can act on other members: say so (owner 2026-12-19: warn, never block).
            if (spec.anyRole || !cur) return sel;
            return <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>{sel}<StaffRoleWarning roles={ctx.grantable} ids={[cur]} where={i18n.t('Everyone this automation gives it to gets those powers. Use a moderator role only if you mean to.')} /></div>;
        }
        case 'channel': {
            const cur = typeof raw === 'string' ? raw : '';
            const list = channelsOfKind(ctx.channels, spec.channelKind).map(c => ({ value: c.channel_id, label: c.name }));
            const options = [...(spec.required ? [] : [{ value: NONE, label: spec.channelKind === 'voice' ? 'Any voice channel' : 'Any channel' }]), ...optionsWithCurrent(list, cur, ctx.names.channel)];
            return <ClSelect<string> ariaLabel={label} className="mab-sel" placeholder={i18n.t('Pick a channel')} value={cur || (spec.required ? '' : NONE)} options={options} onChange={v => onChange(spec.key, v === NONE ? undefined : v)} />;
        }
        case 'channels': {
            const picked = Array.isArray(raw) ? (raw as string[]) : [];
            // Only voice rooms are offered here, but one already picked stays listed so it can be taken off.
            const offered = spec.channelKind === 'voice' ? ctx.channels.filter(c => isVoiceRoom(c.kind) || picked.includes(c.channel_id)) : ctx.channels;
            return <ChannelsPicker label={label} channels={offered} names={ctx.names} value={picked} onChange={ids => onChange(spec.key, ids)} />;
        }
        case 'number': {
            const input = <ClInput type="number" inputMode="numeric" className="mab-num" aria-label={label} error={invalid} min={spec.min} max={spec.max} value={typeof raw === 'number' ? raw : ''} placeholder={spec.required ? '' : 'None'}
                onChange={e => { const t = e.target.value; onChange(spec.key, t.trim() === '' ? undefined : Number(t)); }} />;
            return spec.unit ? <span className="mab-num-unit">{input}<span className="mcm-hint">{unitWord(spec.unit, raw)}</span></span> : input;
        }
        case 'duration': return <DurationField key={stepKey} label={label} seconds={typeof raw === 'number' ? raw : undefined} invalid={invalid} onChange={s => onChange(spec.key, s)} />;
        case 'text': return <ClInput className="mab-text" aria-label={label} error={invalid} value={typeof raw === 'string' ? raw : ''} placeholder={spec.hint} onChange={e => onChange(spec.key, e.target.value)} />;
        case 'choice': return <ClSelect<string> ariaLabel={label} className="mab-sel" value={typeof raw === 'string' ? raw : (spec.choices?.[0]?.value ?? '')} options={spec.choices ?? []} onChange={v => onChange(spec.key, v === '' && !spec.required ? undefined : v)} />;
        case 'wording': return <WordingField step={step} value={typeof raw === 'string' ? raw : ''} ctx={ctx} invalid={invalid} onChange={id => onChange(spec.key, id)} />;
        case 'scheduled': return <ScheduledField value={typeof raw === 'string' ? raw : ''} ctx={ctx} invalid={invalid} onChange={id => onChange(spec.key, id)} />;
        case 'zone': return <ZoneField value={typeof raw === 'string' ? raw : ''} label={label} invalid={invalid} onChange={z => onChange(spec.key, z)} />;
        case 'slug': return <SlugField key={stepKey} value={typeof raw === 'string' ? raw : ''} label={label} invalid={invalid} onChange={c => onChange(spec.key, c)} />;
        case 'toggle': return <ClToggle checked={raw === true} aria-label={label} onChange={v => onChange(spec.key, v)} />;
        case 'time': return <ClInput type="time" className="mab-time" aria-label={label} error={invalid} value={typeof raw === 'string' ? raw : ''} onChange={e => onChange(spec.key, e.target.value || undefined)} />;
        case 'days': return <DaysField label={label} value={Array.isArray(raw) ? (raw as number[]) : []} invalid={invalid} onChange={d => onChange(spec.key, d)} />;
        case 'kinds': return <KindsField label={label} choices={spec.choices ?? []} value={Array.isArray(raw) ? (raw as string[]) : []} onChange={k => onChange(spec.key, k)} />;
        case 'email_note': return <EmailNoteField label={label} value={typeof raw === 'string' ? raw : ''} serverName={ctx.serverName} invalid={invalid} onChange={v => onChange(spec.key, v)} />;
        case 'email_team': return <EmailTeamField step={step} ctx={ctx} onChange={onChange} />;
        default: return null;
    }
};

/** Monday first, the way a week is read; stored as 0 (Sunday) to 6 (Saturday). */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
/** Days of the week as seven buttons that stay pressed (each says its full name to a screen reader). */
export const DaysField: React.FC<{ label: string; value: number[]; onChange: (days: number[]) => void; invalid?: boolean }> = ({ label, value, onChange, invalid }) => (
    <div className={`mab-days${invalid ? ' is-invalid' : ''}`} role="group" aria-label={label}>
        {WEEK_ORDER.map(d => {
            const on = value.includes(d);
            return (
                <button key={d} type="button" className={`mab-day${on ? ' is-on' : ''}`} aria-pressed={on} aria-label={WEEKDAYS[d]}
                    onClick={() => onChange(on ? value.filter(x => x !== d) : [...value, d].sort((a, b) => a - b))}>{WEEKDAYS[d].slice(0, 3)}</button>
            );
        })}
    </div>
);

/** "Which trigger started it": a tick per trigger of this automation. One that left the When list stays listed, so it can be unticked. */
export const KindsField: React.FC<{ label: string; choices: Array<{ value: string; label: string }>; value: string[]; onChange: (kinds: string[]) => void }> = ({ label, choices, value, onChange }) => {
    const gone = value.filter(v => !choices.some(c => c.value === v)).map(v => ({ value: v, label: i18n.t('A trigger no longer in the When list') }));
    return (
        <div className="mab-kinds" role="group" aria-label={label}>
            {[...choices, ...gone].map(c => {
                const on = value.includes(c.value);
                return <ClCheckbox key={c.value} checked={on} label={c.label} onChange={v => onChange(v ? [...value, c.value] : value.filter(x => x !== c.value))} />;
            })}
        </div>
    );
};

// ── Fields that replace raw ids (2026-11-28 once-over) ─────────────────────────────────────────────

/** Every real time zone, searchable. A zone the browser does not list (a value saved elsewhere) stays selectable. */
export const ZoneField: React.FC<{ value: string; onChange: (tz: string) => void; invalid?: boolean; label?: string }> = ({ value, onChange, label = 'Time zone' }) => {
    const zones = useMemo(() => knownZones(value), [value]);
    return (
        <ClSelect<string> ariaLabel={label} className="mab-tz" value={value} placeholder={i18n.t('Pick a time zone')} options={zones.map(z => ({ value: z, label: z.replace(/_/g, ' ') }))}
            search={{ filter: (opts, q) => opts.filter(o => String(o.label).toLowerCase().includes(q.trim().toLowerCase().replace(/_/g, ' '))), placeholder: i18n.t('Find a city or region') }}
            onChange={onChange} />
    );
};

const NOTICE_TEMPLATE_KIND: Record<string, TemplateKind> = { welcome: 'welcome', role_added: 'role_added', level_up: 'level_up', call_ping: 'call_ping', custom: 'custom' };

/**
 * A notice's words, written here. "Standard wording" stores nothing; "My own words" is encrypted on this device and saved as an immutable
 * template, and the step stores only the id that comes back (the server never sees the words). Editing an existing one loads its text.
 */
export const WordingField: React.FC<{ step: object; value: string; ctx: BuilderCtx; onChange: (id: string | undefined) => void; invalid?: boolean }> = ({ step, value, ctx, onChange }) => {
    const noticeKind = String(valueOf(step, 'kind') ?? 'custom');
    const tk = NOTICE_TEMPLATE_KIND[noticeKind] ?? 'custom';
    const [mode, setMode] = useState<'standard' | 'own'>(value || noticeKind === 'custom' ? 'own' : 'standard');
    const [text, setText] = useState('');
    const [savedText, setSavedText] = useState<string | null>(null);
    const [state, setState] = useState<'idle' | 'loading' | 'saving' | 'unreadable' | 'error'>(value ? 'loading' : 'idle');
    const [err, setErr] = useState<string | null>(null);
    const loadedFor = useRef<string | null>(null);
    useEffect(() => {
        if (!value || loadedFor.current === value || !ctx.templates) return;
        loadedFor.current = value;
        let live = true;
        void ctx.templates.load(value, tk).then(r => {
            if (!live) return;
            if (r.kind === 'ok') { setText(r.text); setSavedText(r.text); setState('idle'); } else setState('unreadable');
        }).catch(() => { if (live) setState('unreadable'); });
        return () => { live = false; };
    }, [value, tk, ctx.templates]);
    const sample = previewTemplate(text || DEFAULT_TEMPLATE_TEXT[tk] || '', ctx.serverName);
    const dirty = mode === 'own' && text.trim() !== (savedText ?? '').trim();
    const save = async () => {
        if (!ctx.templates) return;
        const problem = templateProblem(text);
        if (problem) { setErr(problem); return; }
        setState('saving'); setErr(null);
        try {
            const r = await ctx.templates.save(tk, text);
            if (r.ok) { setSavedText(text); loadedFor.current = r.id; onChange(r.id); setState('idle'); } else { setErr(r.message); setState('error'); }
        } catch { setErr(i18n.t('Could not save the wording. Try again.')); setState('error'); }
    };
    return (
        <div className="mab-wording" data-testid="mab-wording">
            <ClSegment<'standard' | 'own'> value={mode} options={[{ value: 'standard', label: i18n.t('Standard wording') }, { value: 'own', label: i18n.t('My own words') }]}
                onChange={m => { setMode(m); setErr(null); if (m === 'standard') onChange(undefined); else if (!text && DEFAULT_TEMPLATE_TEXT[tk]) setText(DEFAULT_TEMPLATE_TEXT[tk]); }} />
            {mode === 'own' && (
                <>
                    {state === 'loading' && <p className="mcm-hint" role="status">{i18n.t('Opening the saved wording…')}</p>}
                    {state === 'unreadable' && <p className="mcm-hint" role="status">{i18n.t('This device cannot read the saved wording yet (its keys may still be arriving). Writing new words replaces it.')}</p>}
                    <ClTextarea aria-label={i18n.t('What the notice says')} rows={3} maxLength={TEMPLATE_MAX_CHARS} value={text} placeholder={DEFAULT_TEMPLATE_TEXT[tk] || i18n.t('Write the notice')}
                        onChange={e => { setText(e.target.value); setErr(null); }} />
                    <div className="mab-wording-vars" role="group" aria-label={i18n.t('Insert a name')}>
                        {TEMPLATE_VARIABLES.map(v => <button key={v.name} type="button" className="mk-chip is-add" onClick={() => setText(t => `${t}{${v.name}}`)}>+ {v.label}</button>)}
                    </div>
                    <div className="mab-wording-foot">
                        <span className="mcm-hint">{i18n.t('Members see:')}{' '}<em>{sample || i18n.t('your words, with names filled in')}</em></span>
                        <ClButton size="sm" variant={dirty ? 'primary' : 'ghost'} loading={state === 'saving'} disabled={!ctx.templates || !dirty || !text.trim()} onClick={() => void save()}>
                            {(savedText !== null && !dirty ? i18n.t('Saved') : i18n.t('Save these words'))}
                        </ClButton>
                    </div>
                    {dirty && <p className="mcm-hint">{(value ? i18n.t('Save the words before saving the automation, or it keeps the previous wording.') : i18n.t('Save the words before saving the automation, or it keeps the standard wording.'))}</p>}
                    {err && <p className="mcm-err" role="alert">{err}</p>}
                </>
            )}
            {mode === 'standard' && <p className="mcm-hint">{i18n.tx('Members see: <em>{previewTemplate}</em>', { previewTemplate: previewTemplate(DEFAULT_TEMPLATE_TEXT[tk] || 'A short notice from the server.', ctx.serverName) }, { em: (chunks) => <em>{chunks}</em> })}</p>}
        </div>
    );
};

/**
 * Pick one of this server's one-off scheduled messages, by channel and time (the server never returns what they say). "Write a new one" opens the
 * card builder and comes back with the new message selected. A message that is gone stays shown as such, so the step is never silently empty.
 */
export const ScheduledField: React.FC<{ value: string; ctx: BuilderCtx; onChange: (id: string) => void; invalid?: boolean }> = ({ value, ctx, onChange, invalid }) => {
    const [list, setList] = useState<ScheduledChoice[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [creating, setCreating] = useState(false);
    const load = React.useCallback(async () => {
        if (!ctx.scheduled) return;
        setFailed(false);
        try { setList(await ctx.scheduled.list()); } catch { setFailed(true); }
    }, [ctx.scheduled]);
    useEffect(() => { void load(); }, [load]);
    const create = async () => {
        if (!ctx.scheduled?.create) return;
        setCreating(true);
        try {
            const id = await ctx.scheduled.create();
            await load();
            if (id) onChange(id);
        } finally { setCreating(false); }
    };
    if (!ctx.scheduled) return <p className="mcm-hint">{i18n.t('Scheduled messages are not available here.')}</p>;
    const options = [...(list ?? []).map(c => ({ value: c.id, label: c.label })), ...(value && list && !list.some(c => c.id === value) ? [{ value, label: i18n.t('A message that was sent or cancelled') }] : [])];
    return (
        <div className="mab-sched-pick">
            {failed ? <p className="mcm-err" role="alert">{i18n.t('Scheduled messages did not load.')}{' '}<button type="button" className="mk-link is-strong" onClick={() => void load()}>{i18n.t('Retry')}</button></p>
                : list === null ? <p className="mcm-hint" role="status">{i18n.t('Loading scheduled messages…')}</p>
                    : options.length === 0 ? <p className="mcm-hint">{i18n.t('No scheduled messages yet.')}</p>
                        : <ClSelect<string> ariaLabel={i18n.t('The scheduled message')} className={`mab-sel${invalid ? " is-invalid" : ""}`} placeholder={i18n.t('Pick a message')} value={value} options={options} onChange={onChange} />}
            {ctx.scheduled.create && <ClButton size="sm" variant="ghost" loading={creating} onClick={() => void create()}><Plus size={13} aria-hidden="true" /> {' '}{i18n.t('Write a new one…')}</ClButton>}
        </div>
    );
};

/**
 * The admins' note in an automation email, with what is wrong with it as it is typed (no links, addresses or phone numbers) and how it
 * reads in the mail. The same check runs again on Cipherline's side when the automation is saved and before every send.
 */
export const EmailNoteField: React.FC<{ label: string; value: string; serverName?: string; invalid?: boolean; onChange: (v: string) => void }> = ({ label, value, serverName, invalid, onChange }) => {
    const problem = value.trim() ? appEmailNoteProblem(value) : null;
    return (
        <div className="mab-email-note">
            <ClTextarea aria-label={label} rows={3} maxLength={APP_EMAIL_LIMITS.noteChars} value={value} aria-invalid={invalid || !!problem || undefined}
                placeholder={i18n.t('For example: Welcome. Your form was approved, see you on Saturday.')} onChange={e => onChange(e.target.value)} />
            {problem && <p className="mcm-err" role="alert">{i18n.tDynamic(problem)}</p>}
            <div className="mab-email-preview" aria-label={i18n.t('How the email reads')}>
                <span className="mcm-hint">{serverName ? i18n.t('Subject: Update from "{server}" on Cipherline', { server: serverName }) : i18n.t('Subject: Update from your server on Cipherline')}</span>
                <span className="mcm-hint">{i18n.t('Written by this server’s admins:')}</span>
                <blockquote>{value.trim() || i18n.t('Your note')}</blockquote>
                <span className="mcm-hint">{i18n.t('Every email also says who sent it and has Stop and Report links.')}</span>
            </div>
            <span className="mcm-hint">{i18n.t('This note is not end-to-end encrypted: Cipherline’s server reads it to send the email. Leave out anything private.')}</span>
        </div>
    );
};

/** Who on the team is emailed: yourself, whoever added themselves before, and outside addresses that pressed Confirm. */
export const EmailTeamField: React.FC<{ step: object; ctx: BuilderCtx; onChange: FieldChange }> = ({ step, ctx, onChange }) => {
    const members = (valueOf(step, 'members') as string[] | undefined) ?? [];
    const addresses = (valueOf(step, 'addresses') as string[] | undefined) ?? [];
    const [list, setList] = useState<EmailAddress[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [people, setPeople] = useState<MemberChoice[]>([]);
    const [draft, setDraft] = useState('');
    const [adding, setAdding] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const api = ctx.email;
    const load = React.useCallback(async () => {
        if (!api) return;
        setFailed(false);
        try { setList(await api.list()); } catch { setFailed(true); }
    }, [api]);
    useEffect(() => {
        let live = true;
        api?.list().then(l => { if (live) setList(l); }, () => { if (live) setFailed(true); });
        return () => { live = false; };
    }, [api]);
    const others = members.filter(m => m !== ctx.me);
    const needNames = others.length > 0;
    useEffect(() => {
        if (!needNames || !ctx.members) return;
        let live = true;
        ctx.members.list().then(l => { if (live) setPeople(l); }).catch(() => undefined);
        return () => { live = false; };
    }, [needNames, ctx.members]);
    const mine = !!ctx.me && members.includes(ctx.me);
    const set = (key: 'members' | 'addresses', next: string[]) => onChange(key, next);
    const add = async () => {
        const email = draft.trim();
        if (!api || !email || adding) return;
        setAdding(true); setErr(null);
        try {
            const r = await api.add(email);
            if (r.ok) { setDraft(''); await load(); } else setErr(r.message);
        } catch { setErr(i18n.t('That did not work. Check your connection and try again.')); }
        finally { setAdding(false); }
    };
    const remove = async (id: string) => {
        if (!api) return;
        setErr(null);
        try { await api.remove(id); set('addresses', addresses.filter(x => x !== id)); await load(); }
        catch { setErr(i18n.t('That did not work. Check your connection and try again.')); }
    };
    return (
        <div className="mab-email-team" role="group" aria-label={i18n.t('Who on your team')}>
            {ctx.me && <ClCheckbox checked={mine} label={i18n.t('Me, at my account’s email address')} onChange={v => set('members', v ? [...others, ctx.me!] : others)} />}
            {others.map(id => (
                <div key={id} className="mab-email-row">
                    <span>{people.find(p => p.user_id === id)?.label ?? i18n.t('A manager')}</span>
                    <button type="button" className="mk-link" onClick={() => set('members', members.filter(x => x !== id))}>{i18n.t('Take off')}</button>
                </div>
            ))}
            {api && (
                <>
                    {failed && <p className="mcm-err" role="alert">{i18n.t('The addresses did not load.')}{' '}<button type="button" className="mk-link is-strong" onClick={() => void load()}>{i18n.t('Retry')}</button></p>}
                    {!failed && list === null && <p className="mcm-hint" role="status">{i18n.t('Loading addresses…')}</p>}
                    {(list ?? []).map(a => (
                        <div key={a.address_id} className="mab-email-row">
                            <ClCheckbox checked={addresses.includes(a.address_id)} label={a.email}
                                onChange={v => set('addresses', v ? [...addresses, a.address_id] : addresses.filter(x => x !== a.address_id))} />
                            {!a.confirmed && <span className="mk-tag is-off">{i18n.t('Waiting for them to confirm')}</span>}
                            <button type="button" className="mk-link" aria-label={i18n.t('Remove {email} from this server', { email: a.email })} onClick={() => void remove(a.address_id)}>{i18n.t('Remove')}</button>
                        </div>
                    ))}
                    <div className="mab-email-add">
                        <ClInput type="email" className="mab-text" aria-label={i18n.t('Another email address')} placeholder={i18n.t('name@example.com')} value={draft} maxLength={254}
                            onChange={e => { setDraft(e.target.value); setErr(null); }} onKeyDown={e => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); void add(); } }} />
                        <ClButton size="sm" variant="ghost" loading={adding} disabled={!draft.trim()} onClick={() => void add()}>{i18n.t('Send a confirm link')}</ClButton>
                    </div>
                    <p className="mcm-hint">{i18n.t('They get one email with a Confirm button. Nothing else reaches them until they press it.')}</p>
                </>
            )}
            {err && <p className="mcm-err" role="alert">{err}</p>}
        </div>
    );
};

/** A short label in words; stored as the lowercase code the API accepts, shown back as words. */
export const SlugField: React.FC<{ value: string; label: string; onChange: (code: string | undefined) => void; invalid?: boolean; placeholder?: string }> = ({ value, label, onChange, invalid, placeholder }) => {
    const [text, setText] = useState(value ? codeWordsOf(value) : '');
    const code = slugCode(text);
    return (
        <span className="mab-slug">
            <ClInput className="mab-text" aria-label={label} error={invalid} value={text} maxLength={60} placeholder={placeholder ?? i18n.t('spam wave')}
                onChange={e => { setText(e.target.value); const c = slugCode(e.target.value); onChange(c || undefined); }} />
            {code && code !== text && <span className="mcm-hint">{i18n.t('Shown as “{code}”', { code: codeWordsOf(code) })}</span>}
        </span>
    );
};
