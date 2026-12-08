/**
 * The card editor: what "Style this message" opens, and what Settings →
 * Appearance → Message styles uses to create or change a saved style.
 *
 * Crafting a post, not picking a theme: a roomy editor with a LIVE preview of
 * the card at real width (the same MessageCard + shared resolver the chat
 * uses, with the message's own text and formatting), templates and "My
 * styles" to start from, a visual editor, and an "Edit as CSS" box. Both
 * editors produce the same validated object (packages/shared/card-style.ts):
 * the visual one edits the object and shows its CSS; the CSS box parses
 * through the strict allowlist and lists every declaration as accepted,
 * adjusted or ignored, with the reason. Readability notes (a text colour
 * nudged, a background dropped) come from the same resolver the readers run.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pencil, Trash2, Save, AlertTriangle, CircleSlash, Info } from 'lucide-react';
import {
    CARD_ANIMATIONS, CARD_BORDER_STYLES, CARD_LIMITS, CARD_PADDINGS, CARD_STRIPE_LIMITS,
    cardStyleToCss, normalizeCardStyle, parseCardStyleCss, sameCardStyle,
    type CardAlign, type CardAnimationName, type CardBackground, type CardBorderStyle, type CardColor,
    type CardCssDeclarationReport, type CardGradientStop, type CardPadding, type CardShadow, type CardStyle,
} from '@cipherline/shared';
import { ClButton } from '../ClButton';
import { ClSlider } from '../ClSlider';
import { ClSegment } from '../cl';
import { MessageCard } from './MessageCard';
import { CardColorField } from './CardColorField';
import { renderFormatted } from '../formatting/FormattedText';
import { resolveCard } from '../../utils/cardStyle/cardStyleReact';
import { CARD_STYLE_TEMPLATES } from '../../utils/cardStyle/cardStyleTemplates';
import type { LibraryCardStyle } from '../../hooks/useCardStylePrefs';
import '../../styles/card-style-editor.css';
import * as i18n from '../../i18n';

export interface CardStyleLibraryApi {
    items: LibraryCardStyle[];
    save: (name: string, style: CardStyle) => LibraryCardStyle | null;
    rename: (id: string, name: string) => boolean;
    remove: (id: string) => boolean;
}

export interface CardStyleEditorProps {
    value: CardStyle | null;
    onChange: (s: CardStyle | null) => void;
    /** The message being written (composer syntax), shown in the preview. */
    previewText: string;
    previewName: string;
    /** The message's font stack (formatting bar), so the preview matches. */
    previewFont?: string;
    library?: CardStyleLibraryApi;
    /** Settings: no "start from" column, just design + preview. */
    compact?: boolean;
}


type BgKind = 'none' | 'solid' | 'gradient' | 'pattern';
const bgKindOf = (bg: CardBackground | undefined): BgKind => !bg ? 'none' : bg.type === 'solid' ? 'solid' : bg.type.startsWith('repeating-') ? 'pattern' : 'gradient';

/** Pattern presets: generated from two colours and a size, as repeating gradients. */
const PATTERNS = {
    stripes: (a: CardColor, b: CardColor, size: number): CardBackground => ({ type: 'repeating-linear', angle: 45, stops: [{ color: a, at: 0 }, { color: a, at: size / 2 }, { color: b, at: size / 2 }, { color: b, at: size }] }),
    rings: (a: CardColor, b: CardColor, size: number): CardBackground => ({ type: 'repeating-radial', shape: 'circle', stops: [{ color: a, at: 0 }, { color: a, at: size / 2 }, { color: b, at: size / 2 }, { color: b, at: size }] }),
};

const ANIM_HINT: Record<CardAnimationName, string> = {
    get drift() { return i18n.t('Slowly shifts a gradient background'); },
    get pulse() { return i18n.t('The shadow breathes'); },
    get shimmer() { return i18n.t('A faint light sweeps across'); },
};

function Row({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
    return (
        <div className="cse-row">
            <div className="cse-row-label">
                <span>{label}</span>
                {hint && <small>{hint}</small>}
            </div>
            <div className="cse-row-ctl">{children}</div>
        </div>
    );
}

function Chips<T extends string>({ value, options, onChange, label }: { value: T; options: readonly { v: T; label: string; disabled?: boolean; hint?: string }[]; onChange: (v: T) => void; label: string }) {
    return (
        <div className="cse-chips" role="radiogroup" aria-label={label}>
            {options.map(o => (
                <button
                    key={o.v}
                    type="button"
                    role="radio"
                    aria-checked={value === o.v}
                    disabled={o.disabled}
                    title={o.hint}
                    className="cse-chip"
                    data-value={o.v}
                    onClick={() => onChange(o.v)}
                >
                    {o.label}
                </button>
            ))}
        </div>
    );
}

function Slider({ label, value, min, max, step = 1, unit = 'px', onChange, resetValue }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (n: number) => void; resetValue?: number }) {
    return (
        <ClSlider value={value} min={min} max={max} step={step} onChange={onChange} ariaLabel={label} resetValue={resetValue}
            formatLabel={(v) => `${+v.toFixed(step < 1 ? 1 : 0)}${unit}`} className="cse-slider" />
    );
}

/** The live preview: a real chat row with the real card around the real formatted text. */
export function CardPreviewRow({ style, text, name, font, kind }: { style: CardStyle | null; text: string; name: string; font?: string; kind: 'channel' | 'dm' }) {
    const resolved = resolveCard(style, 'full');
    const body = text.trim() ? text : 'Your message';
    return (
        <div className="cse-preview-row" data-kind={kind}>
            <div className="cse-preview-avatar" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</div>
            <div className="cse-preview-main">
                <div className="cse-preview-head">
                    <b>{name}</b>
                    <span>{i18n.t('Today at 9:41 PM')}</span>
                </div>
                <MessageCard resolved={resolved}>
                    <div className="cse-preview-body" style={{ fontFamily: font, ...(resolved?.textColor ? { color: resolved.textColor } : {}) }}>
                        {renderFormatted(body, { renderLeaf: (leaf) => leaf })}
                    </div>
                </MessageCard>
            </div>
        </div>
    );
}

/** Gradient stops: one compact row each (colour, position, remove), plus "Add a colour". */
function StopRows({ stops, label, onChange }: { stops: CardGradientStop[]; label: string; onChange: (s: CardGradientStop[]) => void }) {
    const even = (list: CardGradientStop[]) => list.map((x, j) => ({ ...x, at: Math.round((j / (list.length - 1)) * 100) }));
    return (
        <div className="cse-stops">
            {stops.map((st, i) => (
                <div className="cse-stop" key={i}>
                    <span className="cse-stop-label">{i === 0 ? i18n.t('From') : i === stops.length - 1 ? i18n.t('To') : i18n.t('Via {i}', { i })}</span>
                    <CardColorField label={`${label} ${i + 1}`} value={st.color} noAlpha onChange={(c) => onChange(stops.map((x, j) => (j === i ? { ...x, color: c } : x)))} />
                    <Slider label={i18n.t('{label} {value} position', { label, value: i + 1 })} value={st.at} min={0} max={100} unit="%" onChange={(n) => onChange(stops.map((x, j) => (j === i ? { ...x, at: n } : x)))} />
                    {stops.length > CARD_LIMITS.stops.min
                        ? <button type="button" className="cse-icon-btn" aria-label={i18n.t('Remove {label} {value}', { label: label.toLowerCase(), value: i + 1 })} onClick={() => onChange(even(stops.filter((_, j) => j !== i)))}><Trash2 size={14} /></button>
                        : <span />}
                </div>
            ))}
            {stops.length < CARD_LIMITS.stops.max && (
                <button type="button" className="cse-add" onClick={() => onChange(even([...stops, { color: stops[stops.length - 1].color, at: 100 }]))}>{i18n.t('+ Add a colour')}</button>
            )}
        </div>
    );
}

function Report({ items, error }: { items: CardCssDeclarationReport[]; error?: string }) {
    if (error) return <p className="cse-report-error" role="alert"><AlertTriangle size={14} /> {error}</p>;
    if (items.length === 0) return <p className="cse-report-empty">{i18n.t('Write declarations like')}{' '}<code>background: linear-gradient(135deg, #1d2b64, #0f3b3a);</code></p>;
    return (
        <ul className="cse-report" aria-label={i18n.t('What was accepted')}>
            {items.map((d, i) => (
                <li key={i} data-status={d.status}>
                    <span className="cse-report-icon" aria-hidden="true">
                        {d.status === 'accepted' ? <Check size={13} /> : d.status === 'adjusted' ? <Info size={13} /> : <CircleSlash size={13} />}
                    </span>
                    <code>{d.text}</code>
                    <span className="cse-report-status">{d.status === 'accepted' ? i18n.t('Accepted') : d.status === 'adjusted' ? i18n.t('Adjusted') : d.status === 'overridden' ? i18n.t('Replaced later') : i18n.t('Ignored')}</span>
                    {d.reason && <span className="cse-report-reason">{d.reason}</span>}
                </li>
            ))}
        </ul>
    );
}

export const CardStyleEditor: React.FC<CardStyleEditorProps> = ({ value, onChange, previewText, previewName, previewFont, library, compact }) => {
    const style = value;
    const [tab, setTab] = useState<'design' | 'css'>('design');
    const [cssText, setCssText] = useState(() => cardStyleToCss(style));
    const cssFocused = useRef(false);
    const [saveName, setSaveName] = useState('');
    const [renaming, setRenaming] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState('');

    // The CSS box follows the visual editor, except while the user is typing in it.
    useEffect(() => { if (!cssFocused.current) setCssText(cardStyleToCss(style)); }, [style]);
    const parsed = useMemo(() => parseCardStyleCss(cssText), [cssText]);
    const resolved = resolveCard(style, 'full');

    const set = (patch: Partial<CardStyle>, drop: (keyof CardStyle)[] = []) => {
        const base: Record<string, unknown> = { ...(style ?? { v: 1 }), ...patch };
        for (const k of drop) delete base[k];
        onChange(normalizeCardStyle(base));
    };

    const bg = style?.background;
    const bgKind = bgKindOf(bg);
    const border = style?.border;
    const borderKind: 'none' | 'colour' | 'gradient' = !border ? 'none' : 'gradient' in border ? 'gradient' : 'colour';
    const radius = style?.radius;
    const perCorner = Array.isArray(radius);
    const shadows: CardShadow[] = style?.shadows ?? [];
    const hasGradientBg = !!bg && bg.type !== 'solid';

    const design = (
        <div className="cse-design">
            <section className="cse-sec" aria-labelledby="cse-bg-h">
                <h4 id="cse-bg-h">{i18n.t('Background')}</h4>
                <Chips label={i18n.t('Background')} value={bgKind} onChange={(k) => {
                    if (k === 'none') return set({}, ['background', 'backgroundOpacity']);
                    if (k === 'solid') return set({ background: { type: 'solid', color: bg?.type === 'solid' ? bg.color : '#131a30' } });
                    if (k === 'gradient') return set({ background: { type: 'linear', angle: 135, stops: [{ color: '#1d2b64', at: 0 }, { color: '#0f3b3a', at: 100 }] } });
                    return set({ background: PATTERNS.stripes('#ffffff0d', '#00000000', 10) });
                }} options={[{ v: 'none', label: i18n.t('None') }, { v: 'solid', label: i18n.t('Colour') }, { v: 'gradient', label: i18n.t('Gradient') }, { v: 'pattern', label: i18n.t('Pattern') }]} />
                {bg?.type === 'solid' && (
                    <CardColorField label={i18n.t('Background colour')} value={bg.color} onChange={(c) => set({ background: { type: 'solid', color: c } })} />
                )}
                {bg && bg.type !== 'solid' && bgKind === 'gradient' && (
                    <>
                        <Row label={i18n.t('Shape')}>
                            <Chips label={i18n.t('Gradient shape')} value={bg.type as 'linear' | 'radial'} onChange={(t) => set({ background: t === 'linear' ? { type: 'linear', angle: 135, stops: bg.stops } : { type: 'radial', shape: 'ellipse', stops: bg.stops } })}
                                options={[{ v: 'linear', label: i18n.t('Linear') }, { v: 'radial', label: i18n.t('Radial') }]} />
                        </Row>
                        {'angle' in bg && (
                            <Row label={i18n.t('Angle')}>
                                <Slider label={i18n.t('Gradient angle')} value={bg.angle} min={0} max={359} unit="°" onChange={(a) => set({ background: { ...bg, angle: a } })} />
                            </Row>
                        )}
                        <StopRows
                            stops={bg.stops}
                            label={i18n.t('Gradient colour')}
                            onChange={(stops) => set({ background: { ...bg, stops } as CardBackground })}
                        />
                    </>
                )}
                {bg && bgKind === 'pattern' && bg.type !== 'solid' && (
                    <>
                        <Row label={i18n.t('Pattern')}>
                            <Chips label={i18n.t('Pattern')} value={bg.type === 'repeating-radial' ? 'rings' : 'stripes'} onChange={(p) => set({ background: PATTERNS[p](bg.stops[0].color, bg.stops[bg.stops.length - 1].color, bg.stops[bg.stops.length - 1].at) })}
                                options={[{ v: 'stripes', label: i18n.t('Stripes') }, { v: 'rings', label: i18n.t('Rings') }]} />
                        </Row>
                        <Row label={i18n.t('Colours')}>
                            <CardColorField label={i18n.t('Pattern colour')} value={bg.stops[0].color} onChange={(c) => set({ background: PATTERNS[bg.type === 'repeating-radial' ? 'rings' : 'stripes'](c, bg.stops[bg.stops.length - 1].color, bg.stops[bg.stops.length - 1].at) })} />
                        </Row>
                        <Row label={i18n.t('Between')}>
                            <CardColorField label={i18n.t('Pattern gap colour')} value={bg.stops[bg.stops.length - 1].color} onChange={(c) => set({ background: PATTERNS[bg.type === 'repeating-radial' ? 'rings' : 'stripes'](bg.stops[0].color, c, bg.stops[bg.stops.length - 1].at) })} />
                        </Row>
                        <Row label={i18n.t('Size')}>
                            <Slider label={i18n.t('Pattern size')} value={bg.stops[bg.stops.length - 1].at} min={CARD_LIMITS.repeatPeriodMin} max={30} unit="%" onChange={(n) => set({ background: PATTERNS[bg.type === 'repeating-radial' ? 'rings' : 'stripes'](bg.stops[0].color, bg.stops[bg.stops.length - 1].color, n) })} />
                        </Row>
                    </>
                )}
                {bg && (
                    <Row label={i18n.t('Opacity')}>
                        <Slider label={i18n.t('Background opacity')} value={style?.backgroundOpacity ?? 100} min={0} max={100} unit="%" onChange={(n) => set({ backgroundOpacity: n })} />
                    </Row>
                )}
            </section>

            <section className="cse-sec" aria-labelledby="cse-border-h">
                <h4 id="cse-border-h">{i18n.t('Border')}</h4>
                <Chips label={i18n.t('Border')} value={borderKind} onChange={(k) => {
                    if (k === 'none') return set({}, ['border']);
                    if (k === 'colour') return set({ border: { width: 1, style: 'solid', color: 'theme(accent / 40%)' } });
                    return set({ border: { width: 2, style: 'solid', gradient: { angle: 135, stops: [{ color: 'theme(accent)', at: 0 }, { color: '#a78bfa', at: 100 }] } } });
                }} options={[{ v: 'none', label: i18n.t('None') }, { v: 'colour', label: i18n.t('Colour') }, { v: 'gradient', label: i18n.t('Gradient') }]} />
                {border && 'color' in border && (
                    <>
                        <Row label={i18n.t('Width')} hint={Array.isArray(border.width) ? i18n.t('Top, right, bottom, left') : undefined}>
                            {Array.isArray(border.width)
                                ? (['Top', 'Right', 'Bottom', 'Left'] as const).map((side, i) => (
                                    <Slider key={side} label={i18n.t('{side} border width', { side })} value={(border.width as number[])[i]} min={0} max={CARD_LIMITS.borderWidth.max}
                                        onChange={(n) => set({ border: { ...border, width: (border.width as number[]).map((x, j) => (j === i ? n : x)) as [number, number, number, number] } })} />
                                ))
                                : <Slider label={i18n.t('Border width')} value={border.width} min={1} max={CARD_LIMITS.borderWidth.max} onChange={(n) => set({ border: { ...border, width: n } })} />}
                            <label className="cse-check">
                                <input type="checkbox" checked={Array.isArray(border.width)} onChange={(e) => {
                                    const w = Array.isArray(border.width) ? border.width[0] : border.width;
                                    set({ border: { ...border, width: e.target.checked ? [w, w, w, w] : w } });
                                }} /> {' '}{i18n.t('Per side')}</label>
                        </Row>
                        <Row label={i18n.t('Style')}>
                            <Chips label={i18n.t('Border style')} value={border.style} onChange={(st: CardBorderStyle) => set({ border: { ...border, style: st } })}
                                options={CARD_BORDER_STYLES.map(v => ({ v, label: v[0].toUpperCase() + v.slice(1) }))} />
                        </Row>
                        <Row label={i18n.t('Colour')}>
                            <CardColorField label={i18n.t('Border colour')} value={Array.isArray(border.color) ? border.color[0] : border.color} onChange={(c) => set({ border: { ...border, color: c } })} />
                        </Row>
                    </>
                )}
                {border && 'gradient' in border && (
                    <>
                        <Row label={i18n.t('Width')}><Slider label={i18n.t('Border width')} value={border.width} min={1} max={CARD_LIMITS.borderWidth.max} onChange={(n) => set({ border: { ...border, width: n } })} /></Row>
                        <Row label={i18n.t('Angle')}><Slider label={i18n.t('Border gradient angle')} value={border.gradient.angle} min={0} max={359} unit="°" onChange={(a) => set({ border: { ...border, gradient: { ...border.gradient, angle: a } } })} /></Row>
                        <StopRows
                            stops={border.gradient.stops}
                            label={i18n.t('Border colour')}
                            onChange={(stops) => set({ border: { ...border, gradient: { ...border.gradient, stops } } })}
                        />
                    </>
                )}
            </section>

            <section className="cse-sec" aria-labelledby="cse-shape-h">
                <h4 id="cse-shape-h">{i18n.t('Shape')}</h4>
                <Row label={i18n.t('Corners')} hint={perCorner ? i18n.t('Top-left, top-right, bottom-right, bottom-left') : undefined}>
                    {perCorner
                        ? (['Top-left', 'Top-right', 'Bottom-right', 'Bottom-left'] as const).map((c, i) => (
                            <Slider key={c} label={i18n.t('{c} corner', { c })} value={(radius as number[])[i]} min={0} max={CARD_LIMITS.radius.max}
                                onChange={(n) => set({ radius: (radius as number[]).map((x, j) => (j === i ? n : x)) as [number, number, number, number] })} />
                        ))
                        : <Slider label={i18n.t('Corner radius')} value={(radius as number | undefined) ?? 10} min={0} max={CARD_LIMITS.radius.max} onChange={(n) => set({ radius: n })} />}
                    <label className="cse-check">
                        <input type="checkbox" checked={perCorner} onChange={(e) => {
                            const r = Array.isArray(radius) ? radius[0] : (radius ?? 10);
                            set({ radius: e.target.checked ? [r, r, r, r] : r });
                        }} /> {' '}{i18n.t('Per corner')}</label>
                </Row>
                <Row label={i18n.t('Padding')}>
                    <Chips label={i18n.t('Padding')} value={style?.padding ?? 'cozy'} onChange={(p: CardPadding) => set({ padding: p })}
                        options={CARD_PADDINGS.map(v => ({ v, label: v[0].toUpperCase() + v.slice(1) }))} />
                </Row>
            </section>

            <section className="cse-sec" aria-labelledby="cse-shadow-h">
                <h4 id="cse-shadow-h">{i18n.t('Glow & shadow')}</h4>
                {shadows.map((sh, i) => (
                    <div className="cse-sub" key={i}>
                        <Row label={i === 0 ? i18n.t('Shadow 1') : i18n.t('Shadow 2')}>
                            <CardColorField label={i18n.t('Shadow {value} colour', { value: i + 1 })} value={sh.color} onChange={(c) => set({ shadows: shadows.map((x, j) => (j === i ? { ...x, color: c } : x)) })} />
                            <button type="button" className="cse-icon-btn" aria-label={i18n.t('Remove shadow {value}', { value: i + 1 })} onClick={() => set(shadows.length > 1 ? { shadows: shadows.filter((_, j) => j !== i) } : {}, shadows.length > 1 ? [] : ['shadows'])}><Trash2 size={14} /></button>
                        </Row>
                        <Row label={i18n.t('Blur')}><Slider label={i18n.t('Shadow {value} blur', { value: i + 1 })} value={sh.blur} min={0} max={CARD_LIMITS.shadowBlur.max} onChange={(n) => set({ shadows: shadows.map((x, j) => (j === i ? { ...x, blur: n } : x)) })} /></Row>
                        <Row label={i18n.t('Spread')}><Slider label={i18n.t('Shadow {value} spread', { value: i + 1 })} value={sh.spread} min={0} max={CARD_LIMITS.shadowSpread.max} onChange={(n) => set({ shadows: shadows.map((x, j) => (j === i ? { ...x, spread: n } : x)) })} /></Row>
                        <Row label={i18n.t('Offset')}><Slider label={i18n.t('Shadow {value} vertical offset', { value: i + 1 })} value={sh.y} min={CARD_LIMITS.shadowOffset.min} max={CARD_LIMITS.shadowOffset.max} onChange={(n) => set({ shadows: shadows.map((x, j) => (j === i ? { ...x, y: n } : x)) })} /></Row>
                    </div>
                ))}
                {shadows.length < CARD_LIMITS.shadows.max && (
                    <button type="button" className="cse-add" onClick={() => set({ shadows: [...shadows, shadows.length === 0 ? { x: 0, y: 0, blur: 12, spread: 0, color: 'theme(accent / 30%)' } : { x: 0, y: 4, blur: 14, spread: 0, color: '#00000066' }] })}>
                        {(shadows.length === 0 ? i18n.t('+ Add a glow') : i18n.t('+ Add a drop shadow'))}
                    </button>
                )}
            </section>

            <section className="cse-sec" aria-labelledby="cse-text-h">
                <h4 id="cse-text-h">{i18n.t('Text')}</h4>
                <Row label={i18n.t('Colour')} hint={resolved?.notes.textAdjusted ? i18n.t('Adjusted for readability (was {ratio}:1)', { ratio: resolved.notes.textAdjusted.ratio }) : i18n.t('Readers always see it at 3:1 or better')}>
                    <Chips label={i18n.t('Text colour')} value={style?.text ? 'custom' : 'auto'} onChange={(v) => (v === 'auto' ? set({}, ['text']) : set({ text: '#f4f7ff' }))}
                        options={[{ v: 'auto', label: i18n.t('Automatic') }, { v: 'custom', label: i18n.t('Custom') }]} />
                    {style?.text && <CardColorField label={i18n.t('Text colour')} value={style.text} onChange={(c) => set({ text: c })} />}
                </Row>
                <Row label={i18n.t('Glow')}>
                    <Chips label={i18n.t('Text glow')} value={style?.textGlow ? 'on' : 'off'} onChange={(v) => (v === 'off' ? set({}, ['textGlow']) : set({ textGlow: { color: 'theme(accent / 40%)', blur: 6 } }))}
                        options={[{ v: 'off', label: i18n.t('Off') }, { v: 'on', label: i18n.t('On') }]} />
                    {style?.textGlow && (
                        <>
                            <CardColorField label={i18n.t('Text glow colour')} value={style.textGlow.color} onChange={(c) => set({ textGlow: { ...style.textGlow!, color: c } })} />
                            <Slider label={i18n.t('Text glow blur')} value={style.textGlow.blur} min={CARD_LIMITS.textGlowBlur.min} max={CARD_LIMITS.textGlowBlur.max} onChange={(n) => set({ textGlow: { ...style.textGlow!, blur: n } })} />
                        </>
                    )}
                </Row>
                <Row label={i18n.t('Align')}>
                    <Chips label={i18n.t('Text alignment')} value={style?.align ?? 'left'} onChange={(a: CardAlign) => set({ align: a })}
                        options={[{ v: 'left', label: i18n.t('Left') }, { v: 'center', label: i18n.t('Centre') }, { v: 'right', label: i18n.t('Right') }]} />
                </Row>
                <Row label={i18n.t('Headings')}>
                    <Chips label={i18n.t('Heading alignment')} value={style?.headingAlign ?? style?.align ?? 'left'} onChange={(a: CardAlign) => set({ headingAlign: a })}
                        options={[{ v: 'left', label: i18n.t('Left') }, { v: 'center', label: i18n.t('Centre') }, { v: 'right', label: i18n.t('Right') }]} />
                </Row>
                <Row label={i18n.t('Spacing')}>
                    <Slider label={i18n.t('Letter spacing')} value={style?.letterSpacing ?? 0} min={CARD_LIMITS.letterSpacing.min} max={CARD_LIMITS.letterSpacing.max} step={0.1} onChange={(n) => set({ letterSpacing: n })} />
                </Row>
            </section>

            <section className="cse-sec" aria-labelledby="cse-stripe-h">
                <h4 id="cse-stripe-h">{i18n.t('Accent stripe')}</h4>
                <Chips label={i18n.t('Accent stripe')} value={style?.stripe ? 'on' : 'off'} onChange={(v) => (v === 'off' ? set({}, ['stripe']) : set({ stripe: { color: 'theme(accent)', width: CARD_STRIPE_LIMITS.default } }))}
                    options={[{ v: 'off', label: i18n.t('Off') }, { v: 'on', label: i18n.t('On') }]} />
                {style?.stripe && (
                    <>
                        <CardColorField label={i18n.t('Stripe colour')} value={style.stripe.color} onChange={(c) => set({ stripe: { ...style.stripe!, color: c } })} noAlpha />
                        <Row label={i18n.t('Width')}><Slider label={i18n.t('Stripe width')} value={style.stripe.width} min={CARD_STRIPE_LIMITS.min} max={CARD_STRIPE_LIMITS.max} onChange={(n) => set({ stripe: { ...style.stripe!, width: n } })} /></Row>
                    </>
                )}
            </section>

            <section className="cse-sec" aria-labelledby="cse-anim-h">
                <h4 id="cse-anim-h">{i18n.t('Animation')}</h4>
                <Chips label={i18n.t('Animation')} value={style?.animation?.name ?? 'none'} onChange={(v) => (v === 'none' ? set({}, ['animation']) : set({ animation: { name: v as CardAnimationName, seconds: style?.animation?.seconds ?? 8 } }))}
                    options={[
                        { v: 'none', label: i18n.t('None') },
                        ...CARD_ANIMATIONS.map(a => ({
                            v: a as string, label: a[0].toUpperCase() + a.slice(1), hint: ANIM_HINT[a],
                            disabled: (a === 'drift' && !hasGradientBg) || (a === 'pulse' && shadows.length === 0),
                        })),
                    ]} />
                {style?.animation && (
                    <Row label={i18n.t('Speed')} hint={i18n.t('Readers who turn motion off, or ask their OS for less, see it still')}>
                        <Slider label={i18n.t('Animation length')} value={style.animation.seconds} min={CARD_LIMITS.animationSeconds.min} max={CARD_LIMITS.animationSeconds.max} unit="s" onChange={(n) => set({ animation: { ...style.animation!, seconds: n } })} />
                    </Row>
                )}
            </section>
        </div>
    );

    const cssBox = (
        <div className="cse-css">
            <label className="cse-css-label" htmlFor="cse-css-input">{i18n.t('Edit as CSS')}{' '}<small>{i18n.t('A safe subset: everything stays inside the card.')}</small></label>
            <textarea
                id="cse-css-input"
                className="cse-css-input"
                spellCheck={false}
                value={cssText}
                onFocus={() => { cssFocused.current = true; }}
                onBlur={() => { cssFocused.current = false; setCssText(cardStyleToCss(style)); }}
                onChange={(e) => {
                    setCssText(e.target.value);
                    onChange(parseCardStyleCss(e.target.value).style);
                }}
                aria-describedby="cse-css-report"
            />
            <div id="cse-css-report"><Report items={parsed.declarations} error={parsed.error} /></div>
        </div>
    );

    const notes = resolved?.notes;
    return (
        <div className={`cse${compact ? ' cse--compact' : ''}`} data-testid="card-style-editor">
            {/* The preview is for looking at: its spoilers / links are inert, so focus
                lands on the controls, not on a preview spoiler. */}
            <div className="cse-preview" aria-label={i18n.t('Preview')} inert>
                <CardPreviewRow style={style} text={previewText} name={previewName} font={previewFont} kind="channel" />
            </div>
            {(notes?.textAdjusted || notes?.backgroundDropped || notes?.autoText) && (
                <p className="cse-note" role="status">
                    <Info size={13} />
                    {notes.backgroundDropped ? i18n.t('No text colour can be read on this background, so readers see it without the background.')
                        : notes.textAdjusted ? i18n.t('Text colour adjusted for readability: it was {ratio}:1 against the card, so readers see it lightened or darkened to at least 3:1.', { ratio: notes.textAdjusted.ratio })
                            : i18n.t('The text colour is chosen automatically so it stays readable on this background.')}
                </p>
            )}
            <div className="cse-body">
                {!compact && (
                    <aside className="cse-start" aria-label={i18n.t('Start from')}>
                        <h4>{i18n.t('Templates')}</h4>
                        <div className="cse-tiles">
                            {CARD_STYLE_TEMPLATES.map(t => (
                                <button key={t.id} type="button" className="cse-tile" data-template={t.id} aria-pressed={sameCardStyle(t.style, style)} title={t.hint} onClick={() => onChange(normalizeCardStyle(t.style))}>
                                    <MessageCard resolved={resolveCard(t.style, 'static')} className="cse-tile-card"><span>{t.label}</span></MessageCard>
                                </button>
                            ))}
                        </div>
                        {library && (
                            <>
                                <h4>{i18n.t('My styles')}</h4>
                                {library.items.length === 0 && <p className="cse-empty">{i18n.t('Save a style you like to use it again in one click.')}</p>}
                                <ul className="cse-lib">
                                    {library.items.map(item => (
                                        <li key={item.id} data-active={sameCardStyle(item.style, style) ? '' : undefined}>
                                            {renaming === item.id ? (
                                                <form className="cse-lib-rename" onSubmit={(e) => { e.preventDefault(); if (library.rename(item.id, renameValue)) setRenaming(null); }}>
                                                    <input autoFocus value={renameValue} maxLength={40} aria-label={i18n.t('Style name')} onChange={(e) => setRenameValue(e.target.value)} />
                                                    <button type="submit" className="cse-icon-btn" aria-label={i18n.t('Save name')}><Check size={14} /></button>
                                                </form>
                                            ) : (
                                                <>
                                                    <button type="button" className="cse-lib-apply" onClick={() => onChange(item.style)} aria-label={i18n.t('Use {itemName}', { itemName: item.name })}>
                                                        <MessageCard resolved={resolveCard(item.style, 'static')} className="cl-msg-card--swatch"><span /></MessageCard>
                                                        <span>{item.name}</span>
                                                    </button>
                                                    <button type="button" className="cse-icon-btn" aria-label={i18n.t('Rename {itemName}', { itemName: item.name })} onClick={() => { setRenaming(item.id); setRenameValue(item.name); }}><Pencil size={13} /></button>
                                                    <button type="button" className="cse-icon-btn" aria-label={i18n.t('Delete {itemName}', { itemName: item.name })} onClick={() => library.remove(item.id)}><Trash2 size={13} /></button>
                                                </>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                                <form className="cse-save" onSubmit={(e) => { e.preventDefault(); if (style && library.save(saveName || 'My style', style)) setSaveName(''); }}>
                                    <input value={saveName} maxLength={40} placeholder={i18n.t('Name this style')} aria-label={i18n.t('Name for the saved style')} onChange={(e) => setSaveName(e.target.value)} />
                                    <ClButton size="sm" variant="ghost" type="submit" disabled={!style}><Save size={14} /> {' '}{i18n.t('Save')}</ClButton>
                                </form>
                            </>
                        )}
                    </aside>
                )}
                <div className="cse-edit">
                    <ClSegment value={tab} onChange={setTab} options={[{ value: 'design', label: i18n.t('Design') }, { value: 'css', label: i18n.t('CSS') }]} />
                    {tab === 'design' ? design : cssBox}
                </div>
            </div>
        </div>
    );
};

export default CardStyleEditor;
