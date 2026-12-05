import React, { useMemo, useState } from 'react';
import { ArrowLeft, CalendarClock, Paintbrush, Pin, Plus, Send, Trash2 } from 'lucide-react';
import { INFO_CARD_LIMITS } from '@cipherline/shared';
import { ClButton, ClInput, ClModal, ClSegment, ClSelect, ClTextarea } from '../../../cl';
import { useToast } from '../../../../contexts/ToastContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { postContentNow, pinAsInfoCard } from '../../../../utils/channelSeal';
import { invalidateInfoCards } from '../../../../utils/infoCards';
import { CARD_COLORS, addButton, cardDraftProblems, contentFromDraft, normaliseLink, patchButton, removeButton, type CardDraft } from '../../../messageCard/infoCardModel';
import { InfoCardView, type LocalCardPicture } from '../../../messageCard/InfoCardView';
import { CardStyleDialog } from '../../../messageCard/CardStyleDialog';
import { useCardStyleLibrary } from '../../../../hooks/useCardStylePrefs';
import { CardPictureUploadError, PICTURE_COPY, pictureAttachmentIds, pictureCacheKey, pictureDataUrl, withUploadedPicture } from '../../../messageCard/cardPicture';
import { createThumbUploader } from '../../../../utils/linkEmbeds/uploadThumb';
import { API_BASE } from '../../../../constants';
import { CardPicturePicker } from './CardPicturePicker';
import { KitNote } from '../../kit/ModKit';
import type { ChannelLite } from '../automationsModel';
import type { ServerRef } from '../communityParts';
import {
    POSITIONS, POSTS_AS_YOU, PIN_PARTIAL, formatTextCard, isBlankDraft, mapPostError, parseTextCard, postableChannels, savedNameFor, textButtonOverflow,
    CARD_STARTERS, type SavedCard,
} from './messagesModel';
import { ScheduleDialog } from './ScheduleDialog';
import { useUnsavedReport } from '../../../../hooks/useUnsavedChangesGuard';
import '../../../../styles/mod-kit.css';
import '../../../../styles/mod-community.css';
import '../../../../styles/mod-build3b.css';
import '../../../../styles/mod-messages.css';

type Use = 'post' | 'pin' | null;

export interface CardBuilderProps {
    server: ServerRef; token: string | null; userId: string | null; channels: ChannelLite[];
    /** The saved card being edited, or null for a new one. */
    initial: SavedCard | null; startDraft: CardDraft;
    /** Save to this device. Returns false when it could not be kept (the builder says so). */
    onSave: (card: SavedCard) => boolean;
    onClose: () => void;
    /** After a message was scheduled: the host moves to the Scheduled list. */
    onScheduled?: (scheduledId?: string) => void;
}

/** The card a visitor would get right now: unfinished parts are left out of the preview instead of turning it into the "could not be shown" box. */
// eslint-disable-next-line react-refresh/only-export-components -- a pure helper unit-tested on its own, kept beside the one component that uses it
export function previewDraftOf(d: CardDraft): { draft: CardDraft; hidden: number } {
    const ready = d.buttons.filter(b => b.label.trim() && b.kind === 'link' && normaliseLink(b.url));
    return { draft: { ...d, title: d.title.trim() || 'Your title', buttons: ready }, hidden: d.buttons.length - ready.length };
}

/**
 * The message builder: write a card with the visual editor or as plain lines, see exactly what members will see (the same renderer as the chat), keep it
 * as a draft on this device, then use it: post it now, schedule it, or pin it as the channel's info card.
 */
export const CardBuilder: React.FC<CardBuilderProps> = ({ server, token, userId, channels, initial, startDraft, onSave, onClose, onScheduled }) => {
    const toast = useToast();
    const { deviceId } = useAuth();
    const [d, setD] = useState<CardDraft>(initial?.draft ?? startDraft);
    const [name, setName] = useState(initial?.name ?? '');
    const [mode, setMode] = useState<'visual' | 'text'>('visual');
    const [text, setText] = useState('');
    const [savedId, setSavedId] = useState<string | null>(initial?.id ?? null);
    const [use, setUse] = useState<Use>(null);
    const [sched, setSched] = useState(false);
    const [tried, setTried] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [styling, setStyling] = useState(false);
    const library = useCardStyleLibrary(userId);

    const problems = useMemo(() => cardDraftProblems(d), [d]);
    const preview = useMemo(() => previewDraftOf(d), [d]);
    // A picture chosen but not uploaded yet is previewed from its own bytes, through the same explicit-image guard members get.
    const localPicture = useMemo<LocalCardPicture | undefined>(
        () => (d.picture && !d.image ? { url: pictureDataUrl(d.picture), width: d.picture.width, height: d.picture.height, cacheKey: pictureCacheKey(d.picture) } : undefined),
        [d.picture, d.image],
    );
    const edit = (fn: (x: CardDraft) => CardDraft) => { setD(fn); setDirty(true); };
    const switchMode = (m: 'visual' | 'text') => {
        if (m === mode) return;
        if (m === 'text') setText(formatTextCard(d)); else setD(x => parseTextCard(text, x));
        setMode(m);
    };
    const onText = (v: string) => { setText(v); edit(x => parseTextCard(v, x)); };

    const save = (): boolean => {
        const card: SavedCard = { id: savedId ?? crypto.randomUUID(), name: name.trim() || savedNameFor(d), draft: d, updated_at: Date.now() };
        if (onSave(card)) { setSavedId(card.id); setDirty(false); toast.push({ kind: 'success', message: 'Draft saved on this device.' }); return true; }
        return false;
    };
    // An unsaved card makes Server Settings ask before closing or switching tabs; Save from that prompt keeps it as a draft on this device.
    useUnsavedReport(dirty && !isBlankDraft(d), { label: 'This card', save });
    const need = (): boolean => { setTried(true); return problems.length === 0; };
    const ready = problems.length === 0;
    const textChannels = postableChannels(channels);

    return (
        <div className="mcb" data-testid="msg-builder">
            <div className="mcb-top">
                <button type="button" className="mk-link mcb-back" onClick={onClose}><ArrowLeft size={14} aria-hidden="true" /> {dirty ? 'Back (unsaved changes stay here)' : 'Back'}</button>
                <h3 className="mcb-title">{initial ? 'Edit card' : 'New card'}</h3>
            </div>
            <div className="mcb-split">
                <div className="mcb-main">
                    <section className="mcb-step" aria-labelledby="msg-s1">
                        <div className="mcb-step-head">
                            <h4 className="mcb-step-title" id="msg-s1">The card</h4>
                            <span className="mmsg-spacer" />
                            <ClSegment<'visual' | 'text'> options={[{ value: 'visual', label: 'Visual' }, { value: 'text', label: 'Text' }]} value={mode} onChange={switchMode} />
                        </div>
                        {isBlankDraft(d) && mode === 'visual' && (
                            <div className="mcb-starters" role="group" aria-label="Starters" data-testid="msg-starters">
                                {CARD_STARTERS.map(s => <button key={s.id} type="button" className="mcb-chip" title={s.blurb} onClick={() => edit(() => s.draft())}>{s.title}</button>)}
                            </div>
                        )}
                        {mode === 'visual' ? (
                            <div className="mcb-fields mmsg-fields">
                                <div className="mcb-field"><label className="mcb-label" htmlFor="msg-title">Title</label>
                                    <ClInput id="msg-title" value={d.title} maxLength={INFO_CARD_LIMITS.title} placeholder="Server rules" error={tried && !d.title.trim()} onChange={e => edit(x => ({ ...x, title: e.target.value }))} /></div>
                                <div className="mcb-field mmsg-wide"><label className="mcb-label" htmlFor="msg-body">Text</label>
                                    <ClTextarea id="msg-body" rows={6} value={d.body} maxLength={INFO_CARD_LIMITS.body} placeholder="What do people need to know?" onChange={e => edit(x => ({ ...x, body: e.target.value }))} />
                                    <span className="mcb-mini">{d.body.length} of {INFO_CARD_LIMITS.body}. Plain text only: no formatting, no pictures.</span></div>
                            </div>
                        ) : (
                            <div className="mcb-field" data-testid="msg-text-editor">
                                <label className="mcb-label" htmlFor="msg-raw">Write the card as lines</label>
                                <ClTextarea id="msg-raw" rows={10} value={text} spellCheck onChange={e => onText(e.target.value)} placeholder={'Server rules\n\nBe kind. No spam.\n\n[Read the full rules](https://example.com/rules)'} />
                                <span className="mcb-mini">The first line is the title. A line like [Label](https://link) becomes a button (up to {INFO_CARD_LIMITS.buttons}). Everything else is the text.</span>
                                {textButtonOverflow(text) > 0 && <span className="mcm-err" role="alert">Only the first {INFO_CARD_LIMITS.buttons} buttons are kept.</span>}
                            </div>
                        )}
                    </section>

                    <section className="mcb-step" aria-labelledby="msg-s2">
                        <div className="mcb-step-head"><h4 className="mcb-step-title" id="msg-s2">Accent colour</h4></div>
                        <div className="mmsg-swatches" role="radiogroup" aria-label="Accent colour">
                            {CARD_COLORS.map(c => (
                                <button key={c.value || 'brand'} type="button" role="radio" aria-checked={d.color === c.value} aria-label={c.label} title={c.label} className="mmsg-swatch"
                                    data-on={d.color === c.value} style={c.value ? ({ ['--sw' as string]: c.value } as React.CSSProperties) : undefined} onClick={() => edit(x => ({ ...x, color: c.value }))} />
                            ))}
                        </div>
                    </section>

                    <section className="mcb-step" aria-labelledby="msg-s-look">
                        <div className="mcb-step-head"><h4 className="mcb-step-title" id="msg-s-look">Look</h4></div>
                        <p className="mcm-hint">Give the card its own background, border, corners, shadow and text colour, or start from a template. You can also write CSS:
                            it is read through a strict list of allowed properties and only ever changes this card, never the app around it.</p>
                        <div className="mcb-actions" style={{ justifyContent: 'flex-start' }}>
                            <ClButton size="sm" variant="ghost" onClick={() => setStyling(true)} data-testid="msg-style"><Paintbrush size={14} aria-hidden="true" /> {d.style ? 'Change the look…' : 'Style this card…'}</ClButton>
                            {d.style && <ClButton size="sm" variant="ghost" onClick={() => edit(x => ({ ...x, style: null }))}>Back to plain</ClButton>}
                        </div>
                    </section>

                    <CardPicturePicker
                        picture={d.picture} hasUploaded={!!d.image && !d.picture}
                        onChange={p => edit(x => { const { image: _image, picture: _picture, ...rest } = x; void _image; void _picture; return p ? { ...rest, picture: p } : rest; })}
                    />

                    {mode === 'visual' && (
                        <section className="mcb-step" aria-labelledby="msg-s3">
                            <div className="mcb-step-head"><h4 className="mcb-step-title" id="msg-s3">Link buttons</h4></div>
                            {d.buttons.length === 0 && <p className="mcm-hint">No buttons. Add one to send people to a web page.</p>}
                            <ul className="mcb-opts" aria-label="Buttons on this card" data-testid="msg-buttons">
                                {d.buttons.map((b, i) => (
                                    <li key={b.id} className="mmsg-btnrow">
                                        <ClInput aria-label={`Label for button ${i + 1}`} value={b.label} maxLength={INFO_CARD_LIMITS.buttonLabel} placeholder="Read more" error={tried && !b.label.trim()} onChange={e => edit(x => patchButton(x, b.id, { label: e.target.value }))} />
                                        <ClInput aria-label={`Link for button ${i + 1}`} value={b.url} maxLength={2048} inputMode="url" placeholder="https://example.com" error={tried && !normaliseLink(b.url)} onChange={e => edit(x => patchButton(x, b.id, { url: e.target.value }))} />
                                        <button type="button" className="mk-iconbtn" aria-label={`Remove button ${i + 1}`} onClick={() => edit(x => removeButton(x, b.id))}><Trash2 size={15} /></button>
                                    </li>
                                ))}
                            </ul>
                            <div className="mcb-actions" style={{ justifyContent: 'space-between' }}>
                                <span className="mcb-mini">{d.buttons.length} of {INFO_CARD_LIMITS.buttons}. Links open only after people confirm they are leaving Cipherline.</span>
                                <ClButton size="sm" variant="ghost" disabled={d.buttons.length >= INFO_CARD_LIMITS.buttons} onClick={() => edit(x => addButton(x, 'link'))}><Plus size={14} aria-hidden="true" /> Add a button</ClButton>
                            </div>
                        </section>
                    )}

                    <section className="mcb-step" aria-labelledby="msg-s4">
                        <div className="mcb-step-head"><h4 className="mcb-step-title" id="msg-s4">Use it</h4></div>
                        <p className="mcm-hint">{POSTS_AS_YOU}</p>
                        <div className="mmsg-uses" role="group" aria-label="Use this card">
                            <ClButton size="sm" variant="primary" onClick={() => { if (need()) setUse('post'); }}><Send size={14} aria-hidden="true" /> Post now</ClButton>
                            <ClButton size="sm" variant="ghost" onClick={() => { if (need()) setSched(true); }}><CalendarClock size={14} aria-hidden="true" /> Schedule...</ClButton>
                            <ClButton size="sm" variant="ghost" onClick={() => { if (need()) setUse('pin'); }}><Pin size={14} aria-hidden="true" /> Pin as info card...</ClButton>
                        </div>
                        {tried && problems.length > 0 && <ul className="mcb-problems" role="alert" data-testid="msg-problems">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
                    </section>

                    <div className="mcb-actions">
                        <div className="mmsg-savename">
                            <ClInput aria-label="Name for this saved card" value={name} maxLength={60} placeholder={savedNameFor(d)} onChange={e => { setName(e.target.value); setDirty(true); }} />
                        </div>
                        <ClButton size="sm" variant="ghost" onClick={onClose}>Close</ClButton>
                        <ClButton size="sm" variant="primary" disabled={isBlankDraft(d)} onClick={save}>Save draft</ClButton>
                    </div>
                </div>

                <aside className="mcb-side" aria-label="Preview">
                    <span className="mcb-flow-label">What members see</span>
                    <InfoCardView content={contentFromDraft(preview.draft, 'preview')} testId="msg-preview" localPicture={localPicture} />
                    {preview.hidden > 0 && <p className="mcb-mini" data-testid="msg-preview-hidden">{preview.hidden === 1 ? '1 button is not finished and is left out of this preview.' : `${preview.hidden} buttons are not finished and are left out of this preview.`}</p>}
                    {ready ? <p className="mcb-mini">Ready to use.</p> : <p className="mcb-mini">Not ready yet: {problems[0]}</p>}
                </aside>
            </div>

            <UseDialog use={use} onClose={() => setUse(null)} server={server} token={token} userId={userId} deviceId={deviceId} channels={textChannels} draft={d} />
            <ScheduleDialog open={sched} onClose={() => setSched(false)} server={server} token={token} userId={userId} deviceId={deviceId} channels={textChannels} draft={d} onScheduled={id => { setSched(false); onScheduled?.(id); }} />
            {styling && (
                <CardStyleDialog open initial={d.style ?? null} title="Style this card" applyLabel="Use this look" previewName={name.trim() || savedNameFor(d)}
                    previewText={[d.title.trim() || 'Your title', d.body.trim()].filter(Boolean).join('\n\n')} library={library}
                    onApply={st => { edit(x => ({ ...x, style: st })); setStyling(false); }} onClose={() => setStyling(false)} />
            )}
        </div>
    );
};

const UseDialog: React.FC<{
    use: Use; onClose: () => void; server: ServerRef; token: string | null; userId: string | null; deviceId: string | null; channels: ChannelLite[]; draft: CardDraft;
}> = ({ use, onClose, server, token, userId, deviceId, channels, draft }) => {
    const toast = useToast();
    const [channelId, setChannelId] = useState('');
    const [position, setPosition] = useState<'top' | 'bottom'>('top');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const chosen = channelId && channels.some(c => c.channel_id === channelId) ? channelId : channels[0]?.channel_id ?? '';
    const pin = use === 'pin';
    const options = channels.map(c => ({ value: c.channel_id, label: `#${c.name}` }));

    const go = async () => {
        if (busy || !token || !userId || !deviceId || !chosen) return;
        setBusy(true); setErr(null);
        const ctx = { userId, deviceId };
        let posted: string | null = null;
        try {
            // The picture (if any) is encrypted and uploaded to THIS channel first; if that fails nothing is posted.
            const ready = await withUploadedPicture(draft, createThumbUploader({ token, apiBase: API_BASE, channelId: chosen }));
            posted = await postContentNow(contentFromDraft(ready), chosen, token, ctx);
            if (pin) {
                if (!posted) throw new Error('The server did not return the new message.');
                const held = pictureAttachmentIds(ready);
                await (held.length ? pinAsInfoCard(server.server_id, chosen, posted, position, token, held) : pinAsInfoCard(server.server_id, chosen, posted, position, token));
                invalidateInfoCards(server.server_id);
            }
            toast.push({ kind: 'success', message: pin ? 'Posted and pinned as the channel info card.' : 'Card posted.' });
            onClose();
        } catch (e) {
            if (e instanceof CardPictureUploadError) { setErr(PICTURE_COPY.upload); return; }
            setErr(posted && pin ? `${PIN_PARTIAL} ${mapPostError(e).message}` : mapPostError(e).message);
        } finally { setBusy(false); }
    };

    return (
        <ClModal open={use !== null} onClose={onClose} width={440} label={pin ? 'Pin as info card' : 'Post card now'}>
            <div className="mmsg-dlg" data-testid="msg-use-dialog">
                <h3 className="mcb-title">{pin ? 'Pin as info card' : 'Post now'}</h3>
                <p className="mcm-hint">{POSTS_AS_YOU}{pin ? ' It is then pinned at the top or bottom of the channel for everyone who can see it.' : ''}</p>
                {channels.length === 0 ? <KitNote tone="caution">This server has no text channel to post in yet.</KitNote> : (
                    <>
                        <div className="mcb-field"><span className="mcb-label">Channel</span>
                            <ClSelect<string> ariaLabel="Channel to post in" value={chosen} options={options} onChange={setChannelId} /></div>
                        {pin && <div className="mcb-field"><span className="mcb-label">Where it sits</span>
                            <ClSelect<'top' | 'bottom'> ariaLabel="Where the info card sits" value={position} options={POSITIONS.map(p => ({ value: p.value, label: p.label }))} onChange={setPosition} /></div>}
                    </>
                )}
                {err && <p className="mcm-err" role="alert" data-testid="msg-use-error">{err}</p>}
                <div className="mcb-actions">
                    <ClButton size="sm" variant="ghost" onClick={onClose}>Cancel</ClButton>
                    <ClButton size="sm" variant="primary" loading={busy} disabled={busy || !chosen || !deviceId} onClick={() => void go()}>{pin ? 'Post and pin' : 'Post now'}</ClButton>
                </div>
            </div>
        </ClModal>
    );
};

export default CardBuilder;
