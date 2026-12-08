import { useRef, useState } from 'react';
import { ChevronDown, ImageOff } from 'lucide-react';
import { ClMenu, ClMenuItem, ClSegment } from '../../cl';
import type { ExplicitBlurSetting } from '../../../utils/rules/rulePresets';
import type { EditorChannel } from '../../../hooks/useRulesEditor';
import { ScopePicker, SentenceRule } from '../kit/ModKit';
import { MEDIA_BLUR_COPY, fromScopeValue, mediaBlurLabel, toScopeValue } from './filterMeta';
import { t } from '../../../i18n';

/**
 * One row under the filters: "Blur explicit images for everyone". It is not a filter (nothing is blocked or hidden), so it has its own
 * On / Off menu instead of the "What happens" one. Expanded: which channels it covers. PRESENTATION ONLY: every change goes back through
 * `onChange` (useRulesEditor.setExplicitBlur).
 */
export function MediaBlurRow({ value, channels, disabled, onChange }: {
    value: ExplicitBlurSetting | undefined;
    channels: EditorChannel[];
    disabled?: boolean;
    onChange: (patch: Partial<ExplicitBlurSetting>) => void;
}) {
    const [menu, setMenu] = useState(false);
    const [open, setOpen] = useState(false);
    const btn = useRef<HTMLButtonElement>(null);
    const on = !!value?.on;
    const isOpen = open && on;
    const label = MEDIA_BLUR_COPY.label;
    return (
        <ul className="mr-filters" aria-label={t('Media')} data-testid="rules-media">
            <li data-preset="explicit_blur" className={`mr-filter${on ? ' is-on' : ''}${isOpen ? ' is-open' : ''}`}>
                <div className="mr-filter-head">
                    <span className="mr-filter-ico" aria-hidden="true"><ImageOff size={18} /></span>
                    <div className="mr-filter-text">
                        <div className="mr-filter-name">{label}</div>
                        <div className="mr-filter-desc">{MEDIA_BLUR_COPY.blurb}</div>
                    </div>
                    <button ref={btn} type="button" disabled={disabled} className={`mk-pill mr-resp is-${on ? 'on' : 'off'}${menu ? ' is-open' : ''}${on ? ' is-active' : ''}`}
                        aria-haspopup="listbox" aria-expanded={menu} aria-label={t('{label}: on or off', { label })} data-state={on ? 'on' : 'off'} onClick={() => setMenu(o => !o)}>
                        <span className="mk-pill-text">{mediaBlurLabel(on)}</span>
                        <ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
                    </button>
                    <ClMenu open={menu} onClose={() => setMenu(false)} anchorRef={btn} align="end" role="listbox" label={t('{label}: on or off', { label })} focusFirst contentWidth={300} maxWidth={340}>
                        {([true, false] as const).map(v => (
                            <ClMenuItem key={String(v)} role="option" checked={v === on} description={(v ? MEDIA_BLUR_COPY.on : MEDIA_BLUR_COPY.off).detail}
                                onSelect={() => { onChange({ on: v }); setMenu(false); }}>
                                {mediaBlurLabel(v)}
                            </ClMenuItem>
                        ))}
                    </ClMenu>
                    <button type="button" className="mk-iconbtn mr-chev" disabled={!on} aria-expanded={isOpen} aria-label={(isOpen ? t('{label}: hide settings', { label }) : t('{label}: show settings', { label }))}
                        onClick={() => setOpen(o => !o)}>
                        <ChevronDown size={16} aria-hidden="true" />
                    </button>
                </div>
                {isOpen && (
                    <div className="mr-filter-body">
                        <SentenceRule
                            data-testid="rule-explicit_blur"
                            when={<>{MEDIA_BLUR_COPY.when}</>}
                            then={<span>{value?.action === 'block' ? MEDIA_BLUR_COPY.thenBlock : MEDIA_BLUR_COPY.thenBlur}</span>}
                            where={
                                <ScopePicker value={toScopeValue(value?.scope)} onChange={v => onChange({ scope: fromScopeValue(v) })}
                                    options={channels.map(c => ({ id: c.channel_id, name: `#${c.name}` }))} noun={{ one: 'channel', many: 'channels' }} />
                            }
                        />
                        <div className="mr-media-action" data-testid="rule-explicit_action" role="group" aria-label={t('What happens to an explicit image')}>
                            <span className="mr-muted" id="mr-media-action-label">{t('What happens')}</span>
                            <ClSegment
                                value={value?.action === 'block' ? 'block' : 'blur'}
                                onChange={(a: 'blur' | 'block') => onChange({ action: a })}
                                options={[
                                    { value: 'blur', label: MEDIA_BLUR_COPY.actions.blur.label },
                                    { value: 'block', label: MEDIA_BLUR_COPY.actions.block.label },
                                ]}
                            />
                            <span className="mr-muted">{(value?.action === 'block' ? MEDIA_BLUR_COPY.actions.block : MEDIA_BLUR_COPY.actions.blur).detail}</span>
                        </div>
                        <p className="mr-muted">{MEDIA_BLUR_COPY.note}</p>
                    </div>
                )}
            </li>
        </ul>
    );
}
