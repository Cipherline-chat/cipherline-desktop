import { useMemo, useRef, useState } from 'react';
import type { RuleDef } from '@cipherline/shared';
import { describeOtherRule } from '../../../utils/rules/otherRules';
import { AtSign, Ban, FlaskConical, Puzzle, Trash2, ChevronDown, FileWarning, Link2, ListFilter, Repeat, ShieldAlert, Smile, Type } from 'lucide-react';
import { ClInput, ClMenu, ClMenuItem } from '../../cl';
import {
    PRESET_COPY, TUNE_LIMITS, presetBlurb, responseOf, responsesFor, tuneOf,
    type ExplicitBlurSetting, type FilterResponse, type PresetAdvanced, type PresetId, type PresetState, type PresetTune,
} from '../../../utils/rules/rulePresets';
import type { EditorChannel, EditorRole } from '../../../hooks/useRulesEditor';
import { KitNote, ScopePicker, SentenceNumber, SentenceRule } from '../kit/ModKit';
import { MediaBlurRow } from './MediaBlurRow';
import { FILTER_META, FILTER_ORDER, RESPONSE_COPY, fromScopeValue, responseTone, skipSummary, toScopeValue, type FilterIconName } from './filterMeta';
import * as i18n from '../../../i18n';

const ICONS: Record<FilterIconName, typeof Link2> = {
    link: Link2, shield: ShieldAlert, file: FileWarning, at: AtSign, caps: Type, smile: Smile, repeat: Repeat, ban: Ban, list: ListFilter,
};

/** The "What happens" dropdown: a pill that opens a menu with one sentence of explanation per choice. */
function ResponseMenu({ preset, value, disabled, onPick }: { preset: PresetId; value: FilterResponse; disabled?: boolean; onPick: (r: FilterResponse) => void }) {
    const [open, setOpen] = useState(false);
    const btn = useRef<HTMLButtonElement>(null);
    const label = PRESET_COPY[preset].label;
    const tone = responseTone(value);
    return (
        <>
            <button ref={btn} type="button" disabled={disabled} className={`mk-pill mr-resp is-${tone}${open ? ' is-open' : ''}${tone === 'on' ? ' is-active' : ''}`}
                aria-haspopup="listbox" aria-expanded={open} aria-label={i18n.t('{label}: what happens', { label })} data-response={value} onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-text">{RESPONSE_COPY[value].label}</span>
                <ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={btn} align="end" role="listbox" label={i18n.t('{label}: what happens', { label })} focusFirst contentWidth={300} maxWidth={340}>
                {responsesFor(preset).map(r => (
                    <ClMenuItem key={r} role="option" checked={r === value} description={RESPONSE_COPY[r].detail} onSelect={() => { onPick(r); setOpen(false); }}>
                        {RESPONSE_COPY[r].label}
                    </ClMenuItem>
                ))}
            </ClMenu>
        </>
    );
}

/** "Who it skips": members with these roles are never affected. A checklist menu over the server's roles. */
function SkipRoles({ label, ids, roles, onChange }: { label: string; ids: string[]; roles: EditorRole[]; onChange: (ids: string[]) => void }) {
    const [open, setOpen] = useState(false);
    const btn = useRef<HTMLButtonElement>(null);
    const names = new Map(roles.map(r => [r.role_id, r.name]));
    return (
        <>
            <button ref={btn} type="button" className={`mk-pill${ids.length ? ' is-active' : ''}${open ? ' is-open' : ''}`} aria-haspopup="menu" aria-expanded={open}
                aria-label={i18n.t('{label}: who it skips', { label })} onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-text">{skipSummary(ids, id => names.get(id) ?? 'a role')}</span>
                <ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={btn} label={i18n.t('Roles this filter skips')} contentWidth={260} focusFirst>
                {roles.length === 0 && <div className="mk-empty" role="status">{i18n.t('No roles yet.')}</div>}
                {roles.map(r => (
                    <ClMenuItem key={r.role_id} role="menuitemcheckbox" check="box" checked={ids.includes(r.role_id)}
                        onSelect={() => onChange(ids.includes(r.role_id) ? ids.filter(x => x !== r.role_id) : [...ids, r.role_id])}>{r.name}</ClMenuItem>
                ))}
            </ClMenu>
        </>
    );
}

function Sentence({ preset, adv, onTune, label }: { preset: PresetId; adv: PresetAdvanced; onTune: (t: Partial<PresetTune>) => void; label: string }) {
    const t = tuneOf(adv);
    switch (FILTER_META[preset].tunes) {
        case 'mentions':
            return <>{i18n.t('a message mentions more than')}{' '}<SentenceNumber label={`${label}: most mentions`} value={t.max} min={TUNE_LIMITS.mentionsMax.min} max={TUNE_LIMITS.mentionsMax.max} onChange={n => onTune({ max: n })} /> {' '}{i18n.t('people or roles')}</>;
        case 'emoji':
            return <>{i18n.t('a message has more than')}{' '}<SentenceNumber label={`${label}: most emoji`} value={t.emojiMax} min={TUNE_LIMITS.emojiMax.min} max={TUNE_LIMITS.emojiMax.max} onChange={n => onTune({ max: n })} /> {' '}{i18n.t('emoji')}</>;
        case 'caps':
            return <>{i18n.t('a long message is')}{' '}<SentenceNumber label={`${label}: capitals percent`} value={t.capsPercent} min={TUNE_LIMITS.capsPercent.min} max={TUNE_LIMITS.capsPercent.max} onChange={n => onTune({ capsPercent: n })} /> {' '}{i18n.t('% capital letters or more')}</>;
        case 'repeat':
            return <>{i18n.t('someone sends the same message')}{' '}<SentenceNumber label={`${label}: repeat count`} value={t.count} min={TUNE_LIMITS.repeatCount.min} max={TUNE_LIMITS.repeatCount.max} onChange={n => onTune({ count: n })} /> {' '}{i18n.t('times in')}{' '}<SentenceNumber label={`${label}: repeat window seconds`} value={t.windowSecs} min={TUNE_LIMITS.repeatWindowSecs.min} max={TUNE_LIMITS.repeatWindowSecs.max} onChange={n => onTune({ windowSecs: n })} width={64} /> {' '}{i18n.t('seconds')}</>;
        default:
            return <>{PRESET_COPY[preset].blurb.replace(/\.$/, '')}</>;
    }
}

const THEN_TEXT: Record<FilterResponse, string> = {
    get block() { return i18n.t('Stop it before it is sent, and tell the sender why'); },
    get hide() { return i18n.t('Hide it for everyone, and alert the moderators'); },
    get alert() { return i18n.t('Only alert the moderators'); },
    get test() { return i18n.t('Do nothing yet: count what it would have caught'); },
    get off() { return i18n.t('Nothing'); },
};

/**
 * Filters (SPEC 5.4): one row per filter with its icon, name, one sentence, a "What happens" dropdown and an expand chevron. Expanded,
 * the filter is a sentence rule (numbers inline), where it applies, who it skips and the note members see. PRESENTATION ONLY:
 * every change goes back through the useRulesEditor callbacks.
 *
 * No per-rule hit count: the engine reports hits per message, nothing persists a tally, so there is no honest number to show.
 */
/**
 * Rules in the signed set that are not one of the presets above: a template's "Hold links from brand-new members", Discord AutoMod
 * imports, rules written by a newer app. They used to be kept on save but never shown. Each says what it looks for, what happens, who
 * and where, and can be paused (test only) or removed. Changes join the page's one Save like every other filter change.
 */
function OtherRules({ rules, channels, roles, disabled, onRemove, onTestOnly }: {
    rules: readonly RuleDef[]; channels: EditorChannel[]; roles: EditorRole[]; disabled?: boolean;
    onRemove: (id: string) => void; onTestOnly: (id: string, testOnly: boolean) => void;
}) {
    const views = useMemo(() => {
        const ch = new Map(channels.map(c => [c.channel_id, c.name]));
        const ro = new Map(roles.map(r => [r.role_id, r.name]));
        return rules.map(r => describeOtherRule(r, { channelName: id => ch.get(id) ?? i18n.t('a deleted channel'), roleName: id => ro.get(id) ?? i18n.t('a deleted role') }));
    }, [rules, channels, roles]);
    if (!views.length) return null;
    return (
        <section className="mr-other" aria-labelledby="mr-other-h" data-testid="rules-other">
            <h3 id="mr-other-h" className="mr-other-h">{i18n.t('Other rules')}</h3>
            <p className="mr-muted">{i18n.t('Added by a server template, a Discord import or another app. They run like the filters above.')}</p>
            <ul className="mr-filters" aria-label={i18n.t('Other rules')}>
                {views.map(v => (
                    <li key={v.id} className={`mr-filter is-on${v.testOnly ? ' is-test' : ''}`} data-other-rule={v.id}>
                        <div className="mr-filter-head">
                            <span className="mr-filter-ico" aria-hidden="true"><Puzzle size={18} /></span>
                            <div className="mr-filter-text">
                                <div className="mr-filter-name">{v.name}{v.testOnly && <span className="mr-other-tag">{i18n.t('Test only')}</span>}</div>
                                <div className="mr-filter-desc">{i18n.t('When: {when}.', { when: v.when })}{' '}{v.testOnly ? i18n.t('Then: {then}, once switched on. For now it only counts what it would catch.', { then: v.then }) : i18n.t('Then: {then}.', { then: v.then })}</div>
                                {(v.who || v.where) && <div className="mr-filter-desc">{[v.who, v.where].filter(Boolean).join('. ')}.</div>}
                                {v.note && <div className="mr-filter-desc">{i18n.t('Members see: “{note}”', { note: v.note })}</div>}
                            </div>
                            <div className="mr-other-acts">
                                <button type="button" className="mk-pill" disabled={disabled} onClick={() => onTestOnly(v.id, !v.testOnly)}
                                    aria-label={v.testOnly ? i18n.t('{name}: switch on', { name: v.name }) : i18n.t('{name}: test only', { name: v.name })}>
                                    <FlaskConical size={14} aria-hidden="true" /> <span className="mk-pill-text">{v.testOnly ? i18n.t('Switch on') : i18n.t('Test only')}</span>
                                </button>
                                <button type="button" className="mk-iconbtn" disabled={disabled} onClick={() => onRemove(v.id)}
                                    aria-label={i18n.t('Remove {name}', { name: v.name })} title={i18n.t('Remove this rule (Save to apply)')}>
                                    <Trash2 size={16} aria-hidden="true" />
                                </button>
                            </div>
                        </div>
                    </li>
                ))}
            </ul>
        </section>
    );
}

export function FiltersPanel({ state, channels, roles, unavailable, onResponse, onAdvanced, onTune, onExplicitBlur, onGoWords, onGoTest, disabled, otherRules = [], onRemoveOther, onOtherTestOnly }: {
    state: PresetState;
    channels: EditorChannel[];
    roles: EditorRole[];
    unavailable: (p: PresetId) => string | null;
    onResponse: (p: PresetId, r: FilterResponse) => void;
    onAdvanced: (p: PresetId, patch: Partial<PresetAdvanced>) => void;
    onTune: (p: PresetId, patch: Partial<PresetTune>) => void;
    onExplicitBlur: (patch: Partial<ExplicitBlurSetting>) => void;
    onGoWords: () => void;
    onGoTest: () => void;
    disabled?: boolean;
    otherRules?: readonly RuleDef[];
    onRemoveOther?: (id: string) => void;
    onOtherTestOnly?: (id: string, testOnly: boolean) => void;
}) {
    const [open, setOpen] = useState<PresetId | null>(null);
    const onCount = FILTER_ORDER.filter(p => state.enabled[p]).length + otherRules.filter(r => r.mode !== 'test').length;
    return (
        <div className="mr-stack" data-testid="rules-filters">
            <KitNote>{i18n.t('Filters run on each member’s own device, because messages are end-to-end encrypted. Cipherline’s servers never read them. A modified app could skip its own check, so everyone else’s app still hides the message and alerts the moderators.')}</KitNote>
            <ul className="mr-filters" aria-label={i18n.t('Filters')}>
                {FILTER_ORDER.map(p => {
                    const why = unavailable(p);
                    const blocked = !!why && p !== 'custom_words';
                    const resp = responseOf(state, p);
                    const adv = state.advanced[p] ?? {};
                    const on = resp !== 'off';
                    const label = PRESET_COPY[p].label;
                    const Icon = ICONS[FILTER_META[p].icon];
                    const isOpen = open === p && on;
                    return (
                        <li key={p} data-preset={p} className={`mr-filter${on ? ' is-on' : ''}${isOpen ? ' is-open' : ''}`}>
                            <div className="mr-filter-head">
                                <span className="mr-filter-ico" aria-hidden="true"><Icon size={18} /></span>
                                <div className="mr-filter-text">
                                    <div className="mr-filter-name">{label}</div>
                                    <div className="mr-filter-desc">{blocked ? why : presetBlurb(p, adv)}</div>
                                    {!blocked && why && <div className="mr-filter-desc is-warn">{why}</div>}
                                </div>
                                <ResponseMenu preset={p} value={resp} disabled={disabled || blocked} onPick={r => onResponse(p, r)} />
                                <button type="button" className="mk-iconbtn mr-chev" disabled={!on} aria-expanded={isOpen} aria-label={(isOpen ? i18n.t('{label}: hide settings', { label }) : i18n.t('{label}: show settings', { label }))}
                                    onClick={() => setOpen(o => (o === p ? null : p))}>
                                    <ChevronDown size={16} aria-hidden="true" />
                                </button>
                            </div>
                            {isOpen && (
                                <div className="mr-filter-body">
                                    <SentenceRule
                                        data-testid={`rule-${p}`}
                                        testOnly={resp === 'test'}
                                        when={<Sentence preset={p} adv={adv} label={label} onTune={t => onTune(p, t)} />}
                                        then={<span>{THEN_TEXT[resp]}</span>}
                                        where={
                                            <ScopePicker value={toScopeValue(adv.scope)} onChange={v => onAdvanced(p, { scope: fromScopeValue(v) })}
                                                options={channels.map(c => ({ id: c.channel_id, name: `#${c.name}` }))} noun={{ one: 'channel', many: 'channels' }} />
                                        }
                                    />
                                    <div className="mr-field">
                                        <span className="mr-field-label">{i18n.t('Who it skips')}</span>
                                        <SkipRoles label={label} ids={adv.exempt_roles ?? []} roles={roles} onChange={ids => onAdvanced(p, { exempt_roles: ids })} />
                                    </div>
                                    <div className="mr-field is-wide">
                                        <label className="mr-field-label" htmlFor={`note-${p}`}>{i18n.t('Note members see')}</label>
                                        <ClInput id={`note-${p}`} aria-label={i18n.t('{label}: note shown to members', { label })} placeholder={i18n.t('Optional. Said after the standard sentence (200 characters)')} maxLength={200}
                                            value={adv.explanation ?? ''} onChange={e => onAdvanced(p, { explanation: e.target.value })} />
                                    </div>
                                    <div className="mr-field">
                                        {p === 'custom_words' && <button type="button" className="mk-link" onClick={onGoWords}>{i18n.t('Edit the words')}</button>}
                                        <button type="button" className="mk-link" onClick={onGoTest}>{i18n.t('Test it')}</button>
                                    </div>
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            {onRemoveOther && onOtherTestOnly && <OtherRules rules={otherRules} channels={channels} roles={roles} disabled={disabled} onRemove={onRemoveOther} onTestOnly={onOtherTestOnly} />}
            <MediaBlurRow value={state.explicitBlur} channels={channels} disabled={disabled} onChange={onExplicitBlur} />
            {onCount === 0 && <p className="mr-muted" role="status">{i18n.t('Every filter is off. Pick what happens on a row to switch it on. “Test only” is a safe way to start.')}</p>}
        </div>
    );
}
