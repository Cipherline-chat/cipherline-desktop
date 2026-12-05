import { useRef, useState } from 'react';
import { AtSign, Ban, ChevronDown, FileWarning, Link2, ListFilter, Repeat, ShieldAlert, Smile, Type } from 'lucide-react';
import { ClInput, ClMenu, ClMenuItem } from '../../cl';
import {
    PRESET_COPY, TUNE_LIMITS, presetBlurb, responseOf, responsesFor, tuneOf,
    type ExplicitBlurSetting, type FilterResponse, type PresetAdvanced, type PresetId, type PresetState, type PresetTune,
} from '../../../utils/rules/rulePresets';
import type { EditorChannel, EditorRole } from '../../../hooks/useRulesEditor';
import { KitNote, ScopePicker, SentenceNumber, SentenceRule } from '../kit/ModKit';
import { MediaBlurRow } from './MediaBlurRow';
import { FILTER_META, FILTER_ORDER, RESPONSE_COPY, fromScopeValue, responseTone, skipSummary, toScopeValue, type FilterIconName } from './filterMeta';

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
                aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: what happens`} data-response={value} onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-text">{RESPONSE_COPY[value].label}</span>
                <ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={btn} align="end" role="listbox" label={`${label}: what happens`} focusFirst contentWidth={300} maxWidth={340}>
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
                aria-label={`${label}: who it skips`} onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-text">{skipSummary(ids, id => names.get(id) ?? 'a role')}</span>
                <ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={btn} label="Roles this filter skips" contentWidth={260} focusFirst>
                {roles.length === 0 && <div className="mk-empty" role="status">No roles yet.</div>}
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
            return <>a message mentions more than <SentenceNumber label={`${label}: most mentions`} value={t.max} min={TUNE_LIMITS.mentionsMax.min} max={TUNE_LIMITS.mentionsMax.max} onChange={n => onTune({ max: n })} /> people or roles</>;
        case 'emoji':
            return <>a message has more than <SentenceNumber label={`${label}: most emoji`} value={t.emojiMax} min={TUNE_LIMITS.emojiMax.min} max={TUNE_LIMITS.emojiMax.max} onChange={n => onTune({ max: n })} /> emoji</>;
        case 'caps':
            return <>a long message is <SentenceNumber label={`${label}: capitals percent`} value={t.capsPercent} min={TUNE_LIMITS.capsPercent.min} max={TUNE_LIMITS.capsPercent.max} onChange={n => onTune({ capsPercent: n })} /> % capital letters or more</>;
        case 'repeat':
            return <>someone sends the same message <SentenceNumber label={`${label}: repeat count`} value={t.count} min={TUNE_LIMITS.repeatCount.min} max={TUNE_LIMITS.repeatCount.max} onChange={n => onTune({ count: n })} /> times in <SentenceNumber label={`${label}: repeat window seconds`} value={t.windowSecs} min={TUNE_LIMITS.repeatWindowSecs.min} max={TUNE_LIMITS.repeatWindowSecs.max} onChange={n => onTune({ windowSecs: n })} width={64} /> seconds</>;
        default:
            return <>{PRESET_COPY[preset].blurb.replace(/\.$/, '')}</>;
    }
}

const THEN_TEXT: Record<FilterResponse, string> = {
    block: 'Stop it before it is sent, and tell the sender why',
    hide: 'Hide it for everyone, and alert the moderators',
    alert: 'Only alert the moderators',
    test: 'Do nothing yet: count what it would have caught',
    off: 'Nothing',
};

/**
 * Filters (SPEC 5.4): one row per filter with its icon, name, one sentence, a "What happens" dropdown and an expand chevron. Expanded,
 * the filter is a sentence rule (numbers inline), where it applies, who it skips and the note members see. PRESENTATION ONLY:
 * every change goes back through the useRulesEditor callbacks.
 *
 * No per-rule hit count: the engine reports hits per message, nothing persists a tally, so there is no honest number to show.
 */
export function FiltersPanel({ state, channels, roles, unavailable, onResponse, onAdvanced, onTune, onExplicitBlur, onGoWords, onGoTest, disabled }: {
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
}) {
    const [open, setOpen] = useState<PresetId | null>(null);
    const onCount = FILTER_ORDER.filter(p => state.enabled[p]).length;
    return (
        <div className="mr-stack" data-testid="rules-filters">
            <KitNote>Filters run on each member’s own device, because messages are end-to-end encrypted. Cipherline’s servers never read them. A modified app could skip its own check, so everyone else’s app still hides the message and alerts the moderators.</KitNote>
            <ul className="mr-filters" aria-label="Filters">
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
                                <button type="button" className="mk-iconbtn mr-chev" disabled={!on} aria-expanded={isOpen} aria-label={`${label}: ${isOpen ? 'hide' : 'show'} settings`}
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
                                        <span className="mr-field-label">Who it skips</span>
                                        <SkipRoles label={label} ids={adv.exempt_roles ?? []} roles={roles} onChange={ids => onAdvanced(p, { exempt_roles: ids })} />
                                    </div>
                                    <div className="mr-field is-wide">
                                        <label className="mr-field-label" htmlFor={`note-${p}`}>Note members see</label>
                                        <ClInput id={`note-${p}`} aria-label={`${label}: note shown to members`} placeholder="Optional. Said after the standard sentence (200 characters)" maxLength={200}
                                            value={adv.explanation ?? ''} onChange={e => onAdvanced(p, { explanation: e.target.value })} />
                                    </div>
                                    <div className="mr-field">
                                        {p === 'custom_words' && <button type="button" className="mk-link" onClick={onGoWords}>Edit the words</button>}
                                        <button type="button" className="mk-link" onClick={onGoTest}>Test it</button>
                                    </div>
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            <MediaBlurRow value={state.explicitBlur} channels={channels} disabled={disabled} onChange={onExplicitBlur} />
            {onCount === 0 && <p className="mr-muted" role="status">Every filter is off. Pick what happens on a row to switch it on. “Test only” is a safe way to start.</p>}
        </div>
    );
}
