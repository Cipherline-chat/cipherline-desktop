/**
 * Bot platform T8: the body of a bot message (content, embeds, buttons, select menus, Components V2), drawn only
 * from the validated render model (utils/apps/appMessageModel.ts). Nothing here reads raw bot JSON: every string was
 * length-capped, every colour parsed, every picture is an `attachment://` file decrypted like any other attachment,
 * every link is https and opens through the leaving-Cipherline gate.
 *
 * Interactive parts call `onButton` / `onSelect`; with no handler (a webhook post, or a row whose app was removed)
 * they render disabled with the reason in a tooltip. Private replies work like public rows (contract 9.5.d).
 */
import React, { useState } from 'react';
import { ExternalLink, FileText } from 'lucide-react';
import { ClButton, ClSelect, ClFilterMenu, useClTooltip } from '../cl';
import { useEmbedThumb } from '../embeds/useEmbedThumb';
import { ExplicitGuard } from '../explicit/ExplicitMedia';
import { useExplicitActsHere } from '../explicit/useExplicitVerdict';
import { useBotPictureLabel } from '../../utils/explicitBlur/botPictureCheck';
import { openExternalLink } from '../../utils/openExternalLink';
import type { AttachmentImage, RenderBody, RenderButton, RenderComponent, RenderEmbed, RenderSelect } from '../../utils/apps/appMessageModel';
import { AppText, type AppTextNames } from './AppText';
import { AppEntityPicker } from './AppEntityPicker';
import type { PickerDirectory } from '../../utils/apps/pickerDirectory';
import { formatHourMinute, formatNumericDate } from '../../utils/messageTimeFormat';
import { t } from '../../i18n';

export interface AppInteractHandlers {
    onButton?: (b: RenderButton) => void;
    onSelect?: (s: RenderSelect, values: string[]) => void;
    /** Why the controls are off, shown on hover (null = they work). */
    disabledReason?: string | null;
    /** custom_id currently waiting for the bot (that control shows busy). */
    busyId?: string | null;
    /** What user / role / mentionable / channel menus can offer (contract 9.5.d); null = still loading. */
    directory?: PickerDirectory | null;
}

const fmtBytes = (n: number) => (n < 1024 ? t('{n} B', { n }) : n < 1024 * 1024 ? t('{n} KB', { n: (n / 1024).toFixed(1) }) : t('{n} MB', { n: (n / 1024 / 1024).toFixed(1) }));

/**
 * A bot's picture. It goes through the SAME explicit-image rule as a member's picture, and more: the bot's label (set by
 * the bot SDK's check) is not trusted alone, so this device also looks at the decrypted picture once with the members'
 * model (owner 2026-12-11, utils/explicitBlur/botPictureCheck.ts) and the STRICTER label decides blur / block under the
 * viewer's setting and the server's rule. Covered while that check runs; nothing runs when the filter is off here.
 */
const AppPicture: React.FC<{ image: AttachmentImage | null; className: string; alt?: string | null }> = ({ image, className, alt }) => {
    const { url, failed } = useEmbedThumb(image ?? undefined);
    const acts = useExplicitActsHere('media');
    const key = image ? (image.attachment_id ?? image.filename) : '';
    const { label, pending } = useBotPictureLabel(key, image && !failed ? url ?? null : null, image?.explicit ?? null, acts && !!image);
    if (!image) return null;
    if (failed) return null;
    const pic = url
        ? <img className={className} src={url} alt={alt ?? image.description ?? image.filename} draggable={false} />
        : <div className={`${className} app-pic-loading`} aria-hidden="true" />;
    if (!label && !pending) return pic;
    return (
        <ExplicitGuard label={label} pending={pending} cacheKey={key} surface="media" noun="image" compact={className.endsWith("-icon")} className="app-pic-guard">
            {pic}
        </ExplicitGuard>
    );
};

const Tip: React.FC<{ text: string | null | undefined; children: React.ReactElement }> = ({ text, children }) => {
    const tip = useClTooltip(text ?? '');
    if (!text) return children;
    return <span {...tip.anchorProps} aria-describedby={tip.describedBy} className="app-tip-anchor">{children}{tip.tooltip}</span>;
};

const AppButton: React.FC<{ b: RenderButton; h: AppInteractHandlers }> = ({ b, h }) => {
    const variant = b.style === 1 ? 'primary' : b.style === 3 ? 'ok' : b.style === 4 ? 'danger' : 'ghost';
    const isLink = b.style === 5 && !!b.url;
    const off = b.disabled || (!isLink && (!h.onButton || !!h.disabledReason));
    const busy = !!b.customId && h.busyId === b.customId;
    const body = (
        <ClButton
            size="sm"
            variant={variant}
            className={`app-btn app-btn--s${b.style}`}
            disabled={off || busy}
            onClick={(e: React.MouseEvent) => {
                e.stopPropagation();
                if (isLink) openExternalLink(b.url!, { label: b.label });
                else h.onButton?.(b);
            }}
        >
            {b.emoji && <span className="app-btn-emoji" aria-hidden="true">{b.emoji}</span>}
            {b.label && <span className="app-btn-label">{b.label}</span>}
            {busy && <span className="app-btn-spin" aria-hidden="true" />}
            {isLink && <ExternalLink size={13} aria-hidden="true" />}
        </ClButton>
    );
    return <Tip text={!isLink && !b.disabled ? h.disabledReason : null}>{body}</Tip>;
};

const AppSelect: React.FC<{ s: RenderSelect; h: AppInteractHandlers }> = ({ s, h }) => {
    const defaults = s.options.filter((o) => o.isDefault).map((o) => o.value);
    const [picked, setPicked] = useState<string[]>(defaults);
    // What was last sent: a multi menu closed without Choose goes back to it, so nothing looks sent that was not.
    const [sent, setSent] = useState<string[]>(defaults);
    const off = s.disabled || !h.onSelect || !!h.disabledReason;
    const reason = h.disabledReason;
    const placeholder = s.placeholder ?? t('Make a selection');
    const busy = h.busyId === s.customId;
    let control: React.ReactElement;
    if (s.selectType !== 3) {
        // User / role / mentionable / channel menu (contract 9.5.d).
        control = (
            <span className="app-select app-pick">
                <AppEntityPicker select={s} dir={h.directory ?? null} disabled={off} busy={busy} onSubmit={(v) => h.onSelect?.(s, v)} />
            </span>
        );
    } else if (s.max <= 1) {
        control = (
            <ClSelect
                className="app-select"
                ariaLabel={placeholder}
                placeholder={placeholder}
                disabled={off || busy}
                value={(picked[0] ?? '') as string}
                options={s.options.map((o) => ({ value: o.value, label: <span className="app-opt"><span className="app-opt-label">{o.emoji ? `${o.emoji} ` : ''}{o.label}</span>{o.description && <span className="app-opt-desc">{o.description}</span>}</span>, triggerLabel: o.label }))}
                onChange={(v: string) => { setPicked([v]); h.onSelect?.(s, [v]); }}
            />
        );
    } else {
        control = (
            <span className="app-select-multi">
                <ClFilterMenu
                    label={placeholder}
                    multi
                    disabled={off || busy}
                    options={s.options.map((o) => ({ value: o.value, label: o.label }))}
                    value={picked}
                    onChange={(next: string[]) => setPicked(next.slice(0, s.max))}
                    submit={{ label: t('Choose'), disabled: busy || picked.length < s.min, onSubmit: () => { setSent(picked); h.onSelect?.(s, picked); } }}
                    onDismiss={() => setPicked(sent)}
                />
            </span>
        );
    }
    return <Tip text={off && !s.disabled ? reason : null}>{control}</Tip>;
};

const AppEmbed: React.FC<{ e: RenderEmbed; names?: AppTextNames }> = ({ e, names }) => {
    const inlineRuns: RenderEmbed['fields'][] = [];
    for (const f of e.fields) {
        const last = inlineRuns[inlineRuns.length - 1];
        if (f.inline && last && last[0].inline && last.length < 3) last.push(f);
        else inlineRuns.push([f]);
    }
    return (
        <div className="app-embed" style={e.color ? ({ ['--app-embed-accent' as string]: e.color }) : undefined}>
            <div className="app-embed-main">
                {e.author && (
                    <div className="app-embed-author">
                        <AppPicture image={e.author.icon} className="app-embed-author-icon" alt="" />
                        {e.author.url
                            ? <span role="link" tabIndex={0} className="app-embed-link" onClick={() => openExternalLink(e.author!.url!, { label: e.author!.name })} onKeyDown={(k) => { if (k.key === 'Enter') openExternalLink(e.author!.url!, { label: e.author!.name }); }}>{e.author.name}</span>
                            : <span>{e.author.name}</span>}
                    </div>
                )}
                {e.title && (
                    <div className="app-embed-title">
                        {e.url
                            ? <span role="link" tabIndex={0} className="app-embed-link" onClick={() => openExternalLink(e.url!, { label: e.title! })} onKeyDown={(k) => { if (k.key === 'Enter') openExternalLink(e.url!, { label: e.title! }); }}>{e.title}</span>
                            : e.title}
                    </div>
                )}
                {e.description && <AppText className="app-embed-desc" text={e.description} names={names} />}
                {inlineRuns.length > 0 && (
                    <div className="app-embed-fields">
                        {inlineRuns.map((run, i) => (
                            <div key={i} className={`app-embed-frow app-embed-frow--${run.length}`}>
                                {run.map((f, j) => (
                                    <div key={j} className="app-embed-field">
                                        <div className="app-embed-fname">{f.name}</div>
                                        <AppText className="app-embed-fval" text={f.value} names={names} />
                                    </div>
                                ))}
                            </div>
                        ))}
                    </div>
                )}
                <AppPicture image={e.image} className="app-embed-image" />
                {(e.footer || e.timestamp) && (
                    <div className="app-embed-footer">
                        {e.footer?.icon && <AppPicture image={e.footer.icon} className="app-embed-footer-icon" alt="" />}
                        <span>{[e.footer?.text, e.timestamp ? `${formatNumericDate(new Date(e.timestamp))} ${formatHourMinute(new Date(e.timestamp))}` : null].filter(Boolean).join(' • ')}</span>
                    </div>
                )}
            </div>
            {e.thumbnail && <AppPicture image={e.thumbnail} className="app-embed-thumb" />}
        </div>
    );
};

const AppFileRow: React.FC<{ name: string; size: number }> = ({ name, size }) => (
    <div className="app-file">
        <FileText size={20} aria-hidden="true" />
        <div className="app-file-text">
            <div className="app-file-name">{name}</div>
            <div className="app-file-size">{fmtBytes(size)} · {t('Files from bots can not be downloaded yet')}</div>
        </div>
    </div>
);

function renderComponent(c: RenderComponent, key: string, h: AppInteractHandlers, names?: AppTextNames): React.ReactNode {
    switch (c.kind) {
        case 'row':
            return <div key={key} className="app-row">{c.children.map((x, i) => renderComponent(x, `${key}.${i}`, h, names))}</div>;
        case 'button':
            return <AppButton key={key} b={c} h={h} />;
        case 'select':
            return <AppSelect key={key} s={c} h={h} />;
        case 'text':
            return <AppText key={key} className="app-v2-text" text={c.content} names={names} />;
        case 'section':
            return (
                <div key={key} className="app-v2-section">
                    <div className="app-v2-section-texts">{c.texts.map((t, i) => <AppText key={i} text={t} names={names} />)}</div>
                    {c.accessory && (c.accessory.kind === 'button'
                        ? <div className="app-v2-accessory"><AppButton b={c.accessory} h={h} /></div>
                        : <AppPicture image={c.accessory.image} className="app-v2-thumb" alt={c.accessory.description} />)}
                </div>
            );
        case 'thumbnail':
            return <AppPicture key={key} image={c.image} className="app-v2-thumb" alt={c.description} />;
        case 'gallery':
            return (
                <div key={key} className={`app-v2-gallery app-v2-gallery--${Math.min(c.items.length, 4)}`}>
                    {c.items.map((it, i) => <AppPicture key={i} image={it.image} className={`app-v2-gallery-item${it.spoiler ? ' app-spoiler' : ''}`} alt={it.description} />)}
                </div>
            );
        case 'file':
            return c.file ? <AppFileRow key={key} name={c.file.filename} size={c.file.size} /> : null;
        case 'separator':
            return <div key={key} className={`app-v2-sep app-v2-sep--${c.spacing}${c.divider ? ' app-v2-sep--line' : ''}`} role={c.divider ? 'separator' : undefined} />;
        case 'container':
            return (
                <div key={key} className={`app-v2-container${c.spoiler ? ' app-spoiler' : ''}`} style={c.accent ? ({ ['--app-embed-accent' as string]: c.accent }) : undefined}>
                    {c.children.map((x, i) => renderComponent(x, `${key}.${i}`, h, names))}
                </div>
            );
    }
}

export const AppMessageBody: React.FC<{ body: RenderBody; handlers: AppInteractHandlers; names?: AppTextNames }> = ({ body, handlers, names }) => (
    <div className="app-body">
        {!body.v2 && body.content && <AppText className="app-content" text={body.content} names={names} />}
        {!body.v2 && !body.suppressEmbeds && body.embeds.map((e, i) => <AppEmbed key={i} e={e} names={names} />)}
        {body.components.length > 0 && (
            <div className={body.v2 ? 'app-v2' : 'app-components'}>
                {body.components.map((c, i) => renderComponent(c, `c${i}`, handlers, names))}
            </div>
        )}
        {body.images.length > 0 && (
            <div className="app-images">
                {body.images.map((im, i) => <AppPicture key={`i${i}`} image={im} className="app-image" />)}
            </div>
        )}
        {body.files.map((f, i) => <AppFileRow key={`f${i}`} name={f.filename} size={f.size} />)}
        {body.dropped > 0 && <div className="app-dropped">{t('Part of this message could not be shown.')}</div>}
    </div>
);

export default AppMessageBody;
