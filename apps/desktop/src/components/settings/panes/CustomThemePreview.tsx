import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bell, Check, Hash, Plus, Send, ShieldCheck, Volume2 } from 'lucide-react';
import { themeCssVariables, type Theme } from '../../../theme/themes';
import '../../../styles/theme-preview.css';
import { t, tx } from '../../../i18n';

/**
 * The custom theme editor's live preview: a small, static model of the app
 * (rail, channel list, chat with a mention, a link and code, the composer,
 * the member list with presence and a verified shield, buttons, a toggle and
 * a toast), painted ONLY from the theme being edited: the root carries every
 * `--cl-*` variable of that theme inline, and every rule in
 * styles/theme-preview.css (.ctp-*) reads tokens. So the picture is the real
 * token set, never an approximation, whatever theme the app itself shows.
 *
 * Portable on purpose: React, lucide and the pure theme data only, so the
 * chat's theme-link card and the website's /theme page (apps/website,
 * `@app-theme-preview` alias) render the very same picture.
 */
export const CustomThemePreview: React.FC<{ theme: Theme; label?: string; compact?: boolean }> = ({ theme, label, compact }) => {
    const style = useMemo(() => {
        const vars: Record<string, string> = { ...themeCssVariables(theme), colorScheme: theme.scheme };
        return vars as React.CSSProperties;
    }, [theme]);
    return (
        <div className={`ctp${compact ? ' ctp--compact' : ''}`} style={style} role="img" aria-label={label ?? t('Preview of {themeName}', { themeName: theme.name })}>
            <div className="ctp-rail" aria-hidden="true">
                <span className="ctp-srv ctp-srv--home"><Hash size={12} strokeWidth={3} /></span>
                <i className="ctp-sep" />
                <span className="ctp-srv ctp-srv--on">{t('MC')}</span>
                <span className="ctp-srv">{tx('GN<b>3</b>', undefined, { b: (chunks) => <b className="ctp-badge">{chunks}</b> })}</span>
                <span className="ctp-srv">{t('AR')}</span>
                <span className="ctp-srv ctp-srv--add"><Plus size={12} strokeWidth={3} /></span>
            </div>
            <div className="ctp-list" aria-hidden="true">
                <div className="ctp-list-head">{t('Maker Collective')}</div>
                <div className="ctp-cat">{t('Text')}</div>
                <div className="ctp-ch ctp-ch--on"><Hash size={11} />{t('general')}</div>
                <div className="ctp-ch ctp-ch--unread"><Hash size={11} />{tx('design<b>2</b>', undefined, { b: (chunks) => <b className="ctp-pill">{chunks}</b> })}</div>
                <div className="ctp-ch"><Hash size={11} />{t('random')}</div>
                <div className="ctp-cat">{t('Voice')}</div>
                <div className="ctp-ch"><Volume2 size={11} />{t('Lounge')}</div>
                <div className="ctp-vc"><i className="ctp-av ctp-av--b" />{t('Rui')}</div>
                <div className="ctp-leave">{t('Leave server')}</div>
            </div>
            <div className="ctp-chat" aria-hidden="true">
                <div className="ctp-chat-head">
                    <Hash size={12} /><b>{t('general')}</b><span className="ctp-topic">{t('Projects and show-and-tell')}</span>
                    <span className="ctp-head-actions">
                        <span className="ctp-toggle" title={t('Notifications')}><i /></span>
                        <span className="ctp-btn ctp-btn--ghost"><Bell size={10} /></span>
                        <span className="ctp-btn ctp-btn--primary">{t('Invite')}</span>
                    </span>
                </div>
                <div className="ctp-feed">
                    <div className="ctp-msg">
                        <i className="ctp-av ctp-av--a" />
                        <div className="ctp-body">
                            <div className="ctp-meta"><b className="ctp-name ctp-name--role">{t('Maya')}</b><span className="ctp-time">{t('Today 9:41')}</span></div>
                            <p>{tx('New colours are live. Notes at <span>cipherline.chat/themes</span>', undefined, { span: (chunks) => <span className="ctp-link">{chunks}</span> })}</p>
                        </div>
                    </div>
                    <div className="ctp-msg ctp-msg--mention">
                        <i className="ctp-av ctp-av--b" />
                        <div className="ctp-body">
                            <div className="ctp-meta"><b className="ctp-name">{t('Rui')}</b><span className="ctp-time">{t('Today 9:43')}</span></div>
                            <p>{tx('<span>@you</span> can you check the', undefined, { span: (chunks) => <span className="ctp-mention">{chunks}</span> })}{' '}<code className="ctp-code">palette</code> {' '}{t('diff?')}</p>
                            <pre className="ctp-pre"><span className="ctp-kw">{t('const')}</span> theme = <span className="ctp-fn">{t('derive')}</span>(<span className="ctp-str">{t('\'knobs\'')}</span>);</pre>
                        </div>
                    </div>
                    <div className="ctp-msg">
                        <i className="ctp-av ctp-av--c" />
                        <div className="ctp-body">
                            <div className="ctp-meta"><b className="ctp-name">{t('You')}</b><span className="ctp-time">{t('Today 9:44')}</span></div>
                            <p>{t('Looks great. Saving it now.')}</p>
                        </div>
                    </div>
                </div>
                <div className="ctp-composer"><span>{t('Message #general')}</span><span className="ctp-send"><Send size={10} /></span></div>
                <div className="ctp-toast"><span className="ctp-toast-ic"><Check size={10} strokeWidth={3} /></span><span><b>{t('Theme saved')}</b><em>{t('Applied on this device')}</em></span></div>
            </div>
            <div className="ctp-members" aria-hidden="true">
                <div className="ctp-cat">{t('Online — 3')}</div>
                <div className="ctp-mem"><i className="ctp-av ctp-av--a"><b className="ctp-dot ctp-dot--ok" /></i><span className="ctp-name--role">{t('Maya')}</span><ShieldCheck size={11} className="ctp-verified" /></div>
                <div className="ctp-mem"><i className="ctp-av ctp-av--b"><b className="ctp-dot ctp-dot--idle" /></i><span>{t('Rui')}</span></div>
                <div className="ctp-mem"><i className="ctp-av ctp-av--c"><b className="ctp-dot ctp-dot--dnd" /></i><span>{t('You')}</span></div>
                <div className="ctp-cat">{t('Offline — 1')}</div>
                <div className="ctp-mem ctp-mem--off"><i className="ctp-av ctp-av--d"><b className="ctp-dot ctp-dot--off" /></i><span>{t('Ana')}</span></div>
                <div className="ctp-danger-btn">{t('Delete')}</div>
            </div>
        </div>
    );
};

/** The natural size the thumbnail lays the preview out at before scaling it. */
export const THEME_THUMB_STAGE = { width: 560, height: 315 } as const;

/**
 * The preview as a fixed 16:9 thumbnail (the theme-link card, the website):
 * laid out at THEME_THUMB_STAGE (so every panel keeps its real proportions —
 * rail, channel list, chat, member list) and scaled down to fit `maxWidth` or
 * the space it is given, whichever is smaller. A CSS transform keeps text and
 * edges vector-sharp at any device pixel ratio.
 */
export const ThemePreviewThumb: React.FC<{ theme: Theme; maxWidth: number; label?: string }> = ({ theme, maxWidth, label }) => {
    const ref = useRef<HTMLDivElement>(null);
    const [avail, setAvail] = useState(maxWidth);
    useLayoutEffect(() => {
        const host = ref.current?.parentElement;
        if (!host || typeof ResizeObserver === 'undefined') return;
        const measure = () => { const w = host.clientWidth; if (w > 0) setAvail(w); };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(host);
        return () => ro.disconnect();
    }, []);
    const width = Math.max(160, Math.min(maxWidth, avail));
    const scale = width / THEME_THUMB_STAGE.width;
    return (
        <div ref={ref} className="ctp-thumb" style={{ width, height: Math.round(THEME_THUMB_STAGE.height * scale) }}>
            <div className="ctp-thumb-stage" style={{ transform: `scale(${scale})` }}>
                <CustomThemePreview theme={theme} label={label} compact />
            </div>
        </div>
    );
};

/** A thumbnail of a theme for the picker tiles (same classes as ThemePicker's `Mini`). */
export const CustomThemeMini: React.FC<{ theme: Theme }> = ({ theme }) => {
    const p = theme.palette;
    const style = {
        '--tp-abyss': p.abyss, '--tp-deep': p.deep, '--tp-surface': p.surface, '--tp-raise': p.raise,
        '--tp-border': p.border, '--tp-text': p.text, '--tp-muted': p.muted, '--tp-faint': p.faint,
        '--tp-lume': p.lume, '--tp-lume-text': p['lume-text'], '--tp-flash': p.flash,
    } as React.CSSProperties;
    return (
        <span className="tp-mini" style={style} aria-hidden="true">
            <span className="tp-rail"><i className="tp-dot tp-dot--on" /><i className="tp-dot" /><i className="tp-dot" /></span>
            <span className="tp-list"><i className="tp-line tp-line--on" /><i className="tp-line" /><i className="tp-line tp-line--short" /></span>
            <span className="tp-chat">
                <i className="tp-msg"><b /><em /></i>
                <i className="tp-msg"><b className="tp-name--lume" /><em className="tp-em--short" /></i>
                <i className="tp-compose" />
            </span>
        </span>
    );
};
