import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Lightbulb, Sparkles, Wrench, Palette, MessageCircle, X, Check, AlertTriangle, Send, ShieldCheck } from 'lucide-react';
import { ClButton, ClCheckbox, ClInput, ClModal, ClTextarea } from '../cl';
import { APP_VERSION } from '../../constants';
import {
    SUGGESTION_LIMITS, PLATFORM_LABEL, buildSuggestion, currentPlatform, normalizeTitle, sendSuggestion,
    type SuggestionBody, type SuggestionCategory, type SuggestionResult,
} from '../../utils/suggestions';
import { ReportImagePicker } from '../diagnostics/ReportImagePicker';
import { uploadReportImages, releasePicked, type PickedImage, type UploadOutcome } from '../../utils/reportImages';
import '../diagnostics/reportProblem.css';
import './suggestion.css';
import { EMPTY_DRAFT, getSuggestionDraft, setSuggestionDraft, type SuggestionDraft } from './suggestionDraft';
import * as i18n from '../../i18n';

/**
 * Settings → Advanced → "Make a suggestion".
 *
 * One screen: kind of idea, a short title, optional details, and whether we
 * may contact them. What leaves the device is exactly those fields plus the
 * app version and platform, both shown in the form before sending.
 *
 * The draft survives closing the dialog (module memory only, never written to
 * disk) so an accidental Escape or overlay click does not lose a paragraph.
 */

const CATEGORY_UI: Array<{ id: SuggestionCategory; title: string; hint: string; Icon: typeof Lightbulb; placeholder: string }> = [
    { id: 'feature', get title() { return i18n.t('New feature'); }, get hint() { return i18n.t('Something Cipherline can’t do yet'); }, Icon: Sparkles, get placeholder() { return i18n.t('e.g. Scheduled messages in DMs'); } },
    { id: 'improvement', get title() { return i18n.t('Improvement'); }, get hint() { return i18n.t('Make something that exists work better'); }, Icon: Wrench, get placeholder() { return i18n.t('e.g. Remember my volume per voice channel'); } },
    { id: 'design', get title() { return i18n.t('Look and feel'); }, get hint() { return i18n.t('Design, layout, themes or wording'); }, Icon: Palette, get placeholder() { return i18n.t('e.g. A more compact member list'); } },
    { id: 'other', get title() { return i18n.t('Something else'); }, get hint() { return i18n.t('Any idea that doesn’t fit above'); }, Icon: MessageCircle, get placeholder() { return i18n.t('Your idea in a few words'); } },
];

type Draft = SuggestionDraft;
const EMPTY = EMPTY_DRAFT;

export interface SuggestionModalProps {
    token: string | null;
    username: string | null;
    onClose: () => void;
    /** Injectable for the screenshot harness and tests. */
    send?: (body: SuggestionBody, token: string) => Promise<SuggestionResult>;
    /** Injectable for tests; uploads the user's pictures once the suggestion is stored. */
    uploadImages?: (id: string, images: PickedImage[], token: string) => Promise<UploadOutcome>;
}

type Phase = 'edit' | 'sending' | 'sent';

export const SuggestionModal: React.FC<SuggestionModalProps> = ({ token, username, onClose, send = sendSuggestion, uploadImages = (id, imgs, tok) => uploadReportImages('suggestion', id, imgs, tok) }) => {
    const [open, setOpen] = useState(true);
    const [draft, setDraft] = useState<Draft>(getSuggestionDraft);
    const [phase, setPhase] = useState<Phase>('edit');
    const [error, setError] = useState<string | null>(null);
    const [tried, setTried] = useState(false);
    const [sentContact, setSentContact] = useState(false);
    const [images, setImages] = useState<PickedImage[]>([]);
    const [imageNote, setImageNote] = useState<string | null>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const doneRef = useRef<HTMLHeadingElement>(null);
    const errorRef = useRef<HTMLDivElement>(null);

    useEffect(() => { if (phase !== 'sent') setSuggestionDraft(draft); }, [draft, phase]);

    const close = useCallback(() => setOpen(false), []);
    // Let ClModal play its exit before the parent unmounts us.
    useEffect(() => {
        if (open) return;
        const t = setTimeout(onClose, 260);
        return () => clearTimeout(t);
    }, [open, onClose]);

    // A send failure is shown at the end of the scrolling body: bring it into view.
    useEffect(() => {
        if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest' });
    }, [error]);

    useEffect(() => {
        if (phase !== 'sent') return;
        const id = requestAnimationFrame(() => doneRef.current?.focus());
        return () => cancelAnimationFrame(id);
    }, [phase]);

    const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft(d => ({ ...d, [k]: v }));

    const titleLen = normalizeTitle(draft.title).length;
    const titleOk = titleLen >= SUGGESTION_LIMITS.minTitleChars && titleLen <= SUGGESTION_LIMITS.maxTitleChars;
    const canSend = !!draft.category && titleOk && !!token && phase !== 'sending';
    const cat = CATEGORY_UI.find(c => c.id === draft.category) ?? null;
    const platformLabel = PLATFORM_LABEL[currentPlatform()];

    const submit = async () => {
        setTried(true);
        if (!draft.category || !titleOk || !token || phase === 'sending') return;
        setPhase('sending');
        setError(null);
        const r = await send(buildSuggestion({ ...draft, category: draft.category }), token);
        if (r.ok) {
            setImageNote(null);
            if (images.length > 0) {
                const up = r.id ? await uploadImages(r.id, images, token) : { sent: 0, failed: images.length, message: 'failed' };
                if (up.failed > 0) setImageNote(i18n.t('Your suggestion was sent, but {failed} of your pictures couldn’t be added.', { failed: up.failed }));
                releasePicked(images);
                setImages([]);
            }
            setSentContact(draft.contactOk);
            setSuggestionDraft(EMPTY);
            setPhase('sent');
        } else {
            setError(r.message);
            setPhase('edit');
        }
    };

    const another = () => {
        setDraft(EMPTY);
        setImageNote(null);
        setTried(false);
        setError(null);
        setPhase('edit');
        requestAnimationFrame(() => headingRef.current?.focus());
    };

    const onCatKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const btns = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]'));
        const i = btns.indexOf(document.activeElement as HTMLButtonElement);
        if (i < 0) return;
        const cols = window.matchMedia?.('(max-width: 640px)').matches ? 1 : 2;
        const go = (j: number) => {
            e.preventDefault();
            const b = btns[Math.max(0, Math.min(btns.length - 1, j))];
            b?.focus();
            b?.click();
        };
        if (e.key === 'ArrowRight') go(i + 1);
        else if (e.key === 'ArrowLeft') go(i - 1);
        else if (e.key === 'ArrowDown') go(i + cols);
        else if (e.key === 'ArrowUp') go(i - cols);
    };

    const sendOnCtrlEnter = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit(); }
    };

    const showCatErr = tried && !draft.category;
    const showTitleErr = tried && !titleOk;
    const dirty = draft.title.trim() !== '' || draft.details.trim() !== '';

    return (
        <ClModal
            open={open}
            onClose={phase === 'sending' ? () => {} : close}
            closeOnOverlay={phase !== 'sending' && !dirty}
            width={580}
            cardClassName="rp-card sg-card"
            overlayStyle={{ zIndex: 10001 }}
            label={phase === 'sent' ? i18n.t('Suggestion sent') : i18n.t('Make a suggestion')}
            initialFocusRef={headingRef}
        >
            {phase === 'sent' ? (
                <>
                    <div className="rp-body" style={{ paddingTop: 10 }}>
                        <div className="rp-done rp-enter" aria-live="polite">
                            <div className="rp-done-badge"><Check size={30} strokeWidth={2.6} aria-hidden /></div>
                            <h3 ref={doneRef} tabIndex={-1} style={{ outline: 'none' }}>{i18n.t('Thanks, we got it')}</h3>
                            <div className="rp-done-text">
                                {(sentContact ? i18n.t('The team reads every suggestion. If we have a question, or once it ships, we may get in touch.') : i18n.t('The team reads every suggestion. You chose not to be contacted, so we won’t follow up about this one.'))}
                            </div>
                            {imageNote && <div className="rp-notice rp-notice--err" role="status" style={{ marginTop: 12 }}><AlertTriangle size={15} aria-hidden /><span>{imageNote}</span></div>}
                        </div>
                    </div>
                    <div className="rp-foot sg-foot-done">
                        <ClButton variant="ghost" onClick={another}>{i18n.t('Send another')}</ClButton>
                        <div style={{ width: 160 }}><ClButton onClick={close} fullWidth>{i18n.t('Done')}</ClButton></div>
                    </div>
                </>
            ) : (
                <>
                    <div className="rp-head">
                        <div className="rp-tile" aria-hidden>{cat ? <cat.Icon size={20} /> : <Lightbulb size={20} />}</div>
                        <div className="rp-titles">
                            <h2 className="rp-title" ref={headingRef} tabIndex={-1} style={{ outline: 'none' }}>{i18n.t('Make a suggestion')}</h2>
                            <div className="rp-sub">{i18n.t('Got an idea that would make Cipherline better? We read every one.')}</div>
                        </div>
                    </div>

                    <div className="rp-body">
                        <div className="rp-field">
                            <span className="rp-label" id="sg-cat-label">{i18n.t('What kind of idea?')}</span>
                            <div
                                className="rp-cats sg-cats"
                                role="radiogroup"
                                aria-labelledby="sg-cat-label"
                                aria-describedby={showCatErr ? 'sg-cat-err' : undefined}
                                onKeyDown={onCatKey}
                            >
                                {CATEGORY_UI.map((c, i) => (
                                    <button
                                        key={c.id}
                                        type="button"
                                        role="radio"
                                        aria-checked={draft.category === c.id}
                                        tabIndex={(draft.category ? draft.category === c.id : i === 0) ? 0 : -1}
                                        className="rp-cat"
                                        onClick={() => set('category', c.id)}
                                    >
                                        <span className="rp-cat-ico"><c.Icon size={17} aria-hidden /></span>
                                        <span>
                                            <b>{c.title}</b>
                                            <span className="rp-hint">{c.hint}</span>
                                        </span>
                                    </button>
                                ))}
                            </div>
                            {showCatErr && <div id="sg-cat-err" className="rp-err" role="alert">{i18n.t('Pick the kind of idea.')}</div>}
                        </div>

                        <div className="rp-field">
                            <label className="rp-label" htmlFor="sg-title">
                                {i18n.t('Your idea in a few words')}<small>{titleLen} / {SUGGESTION_LIMITS.maxTitleChars}</small>
                            </label>
                            <ClInput
                                id="sg-title"
                                className="rp-input"
                                value={draft.title}
                                maxLength={SUGGESTION_LIMITS.maxTitleChars + 20}
                                placeholder={cat?.placeholder ?? i18n.t('e.g. Scheduled messages in DMs')}
                                aria-invalid={showTitleErr}
                                aria-describedby={showTitleErr ? 'sg-title-err' : undefined}
                                onChange={e => set('title', e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void submit(); } }}
                            />
                            {showTitleErr && (
                                <div id="sg-title-err" className="rp-err" role="alert">
                                    {(titleLen < SUGGESTION_LIMITS.minTitleChars ? i18n.t('Give it a title of at least {minTitleChars} characters.', { minTitleChars: SUGGESTION_LIMITS.minTitleChars }) : i18n.t('Keep the title to {maxTitleChars} characters; put the rest in the details.', { maxTitleChars: SUGGESTION_LIMITS.maxTitleChars }))}
                                </div>
                            )}
                        </div>

                        <div className="rp-field">
                            <label className="rp-label" htmlFor="sg-details">
                                <span>{i18n.tx('Tell us more <span>Optional</span>', undefined, { span: (chunks) => <span className="sg-opt">{chunks}</span> })}</span>
                                <small>{draft.details.length.toLocaleString()} / {SUGGESTION_LIMITS.maxDetailsChars.toLocaleString()}</small>
                            </label>
                            <ClTextarea
                                id="sg-details"
                                className="rp-textarea"
                                value={draft.details}
                                maxLength={SUGGESTION_LIMITS.maxDetailsChars}
                                placeholder={i18n.t('What would it help you do? How do you picture it working?')}
                                aria-describedby="sg-details-help"
                                onChange={e => set('details', e.target.value)}
                                onKeyDown={sendOnCtrlEnter}
                            />
                            <div id="sg-details-help" className="rp-help">{i18n.t('Please don’t include passwords, messages or anything else private.')}</div>
                        </div>

                        <ReportImagePicker idPrefix="sg" images={images} onChange={setImages} disabled={phase === 'sending'} />

                        <div className="sg-contact" data-on={draft.contactOk}>
                            <ClCheckbox
                                checked={draft.contactOk}
                                onChange={v => set('contactOk', v)}
                                label={i18n.t('You can contact me about this')}
                            />
                            <div className="rp-help sg-contact-help" aria-live="polite">
                                {draft.contactOk
                                    ? <>{i18n.t('The team will see your username')}{username ? <> (<b>@{username}</b>)</> : null} {' '}{i18n.t('so we can follow up.')}</>
                                    : i18n.t('Off: the team sees your suggestion without your name or username.')}
                            </div>
                        </div>

                        <div className="rp-never sg-sentwith">
                            <ShieldCheck size={15} aria-hidden />
                            <span>{images.length > 0
                                ? i18n.t('Sent with it: Cipherline {APP_VERSION} on {platformLabel}, and the pictures you added. Nothing else is attached.', { APP_VERSION, platformLabel })
                                : i18n.t('Sent with it: Cipherline {APP_VERSION} on {platformLabel}. Nothing else is attached.', { APP_VERSION, platformLabel })}</span>
                        </div>

                        {error && (
                            <div ref={errorRef} className="rp-notice rp-notice--err" role="alert" style={{ marginTop: 14 }}>
                                <AlertTriangle size={15} aria-hidden />
                                <span>{error}</span>
                            </div>
                        )}
                    </div>

                    <div className="rp-foot">
                        <span className="rp-foot-note sg-hint">{(currentPlatform() === 'darwin' ? i18n.t('⌘ Enter to send') : i18n.t('Ctrl+Enter to send'))}</span>
                        <span className="rp-spacer" />
                        <ClButton variant="ghost" onClick={close} disabled={phase === 'sending'}>{i18n.t('Cancel')}</ClButton>
                        <ClButton onClick={() => void submit()} disabled={phase === 'sending' || (tried && !canSend) || !token} loading={phase === 'sending'}>
                            {phase === 'sending' ? i18n.t('Sending…') : <><Send size={15} aria-hidden /> {' '}{i18n.t('Send suggestion')}</>}
                        </ClButton>
                    </div>

                    {/* Last in DOM order so focus lands on the content first. */}
                    <button
                        type="button"
                        className="rp-close"
                        style={{ position: 'absolute', top: 22, right: 22 }}
                        onClick={close}
                        disabled={phase === 'sending'}
                        aria-label={i18n.t('Close')}
                    >
                        <X size={17} aria-hidden />
                    </button>
                </>
            )}
        </ClModal>
    );
};

export default SuggestionModal;
