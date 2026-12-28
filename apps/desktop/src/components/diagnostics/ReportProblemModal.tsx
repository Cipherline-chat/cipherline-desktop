import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Bug, MonitorUp, Headphones, Video, Gauge, Bell, MessageCircleQuestion, LifeBuoy, X, ChevronDown,
    Info, ShieldCheck, AlertTriangle, Loader2, Check, Copy, Download, Send, ArrowLeft, RotateCcw,
} from 'lucide-react';
import { ClButton, ClInput, ClModal, ClSegment, ClTextarea } from '../cl';
import { DIAGNOSTIC_LIMITS, type DiagnosticCategory, type DiagnosticReportBody } from '../../utils/diagnostics/reportTypes';
import { describeCollection, isValidReplyEmail } from '../../utils/diagnostics/bundle';
import { buildFromPrepared, prepareReportInputs, type LiveContext, type PreparedInputs } from '../../utils/diagnostics/collect';
import { newestCrash } from '../../utils/diagnostics/ipc';
import type { ReportRequest, ReportStep } from '../../utils/diagnostics/reportRequest';
import type { SendResult } from '../../utils/diagnostics/sendPolicy';
import { sendDiagnosticReport, saveDiagnosticReport, type SaveResult } from '../../utils/diagnostics/send';
import { ReportPreview, RawJson } from './ReportPreview';
import { ReportImagePicker } from './ReportImagePicker';
import { uploadReportImages, releasePicked, type PickedImage, type UploadOutcome } from '../../utils/reportImages';
import './reportProblem.css';
import { formatFullDateTime } from '../../utils/a11y/timeFormat';
import { copyText } from '../../utils/clipboard';
import * as i18n from '../../i18n';

/**
 * "Report a problem" — category → details → preview → send.
 *
 * The contract with the user, enforced by construction:
 *   • The Preview renders `built.body`, the Raw JSON view is
 *     JSON.stringify(built.body), and Send / Save to file transmit that same
 *     object. There is no second build between showing and sending.
 *   • Nothing is uploaded until Send is pressed (automatic crash sending is a
 *     separate, opt-in path in ReportProblemHost).
 *   • The report is linked to the account server-side; we say so, with the
 *     username, before anything is sent.
 */

const CATEGORY_UI: Array<{ id: DiagnosticCategory; title: string; hint: string; Icon: typeof Bug }> = [
    { id: 'screen_share', get title() { return i18n.t('Screen share quality'); }, get hint() { return i18n.t('Choppy, blurry, or not reaching the frame rate you picked — e.g. not getting 90 fps'); }, Icon: MonitorUp },
    { id: 'call_audio', get title() { return i18n.t('Call or audio quality'); }, get hint() { return i18n.t('Robotic or cutting-out voices, echo, people can’t hear you'); }, Icon: Headphones },
    { id: 'video_camera', get title() { return i18n.t('Video or camera'); }, get hint() { return i18n.t('Camera won’t start, freezes, looks dark or stutters'); }, Icon: Video },
    { id: 'performance', get title() { return i18n.t('Performance or freezes'); }, get hint() { return i18n.t('Slow, stuttering, or “Not responding” moments'); }, Icon: Gauge },
    { id: 'crash', get title() { return i18n.t('Crash'); }, get hint() { return i18n.t('Cipherline closed, went blank, or showed an error screen'); }, Icon: Bug },
    { id: 'notifications', get title() { return i18n.t('Notifications'); }, get hint() { return i18n.t('Missing, late or unwanted notifications and sounds'); }, Icon: Bell },
    { id: 'other', get title() { return i18n.t('Something else'); }, get hint() { return i18n.t('Backup or restore trouble, or anything that doesn’t fit the categories above'); }, Icon: MessageCircleQuestion },
];
const CATEGORY_BY_ID = Object.fromEntries(CATEGORY_UI.map(c => [c.id, c])) as Record<DiagnosticCategory, typeof CATEGORY_UI[number]>;

const PLACEHOLDER: Record<DiagnosticCategory, string> = {
    get screen_share() { return i18n.t('e.g. I picked 90 fps at 1440p but friends say it looks like 60, and it stutters when the game is busy.'); },
    get call_audio() { return i18n.t('e.g. My voice cuts out every few seconds in voice channels since this morning.'); },
    get video_camera() { return i18n.t('e.g. My camera freezes after about a minute in a call.'); },
    get performance() { return i18n.t('e.g. The app freezes for a few seconds whenever I switch servers.'); },
    get crash() { return i18n.t('What were you doing right before it closed? Anything you can remember helps.'); },
    get notifications() { return i18n.t('e.g. I don’t get notifications for DMs while the window is minimized.'); },
    get other() { return i18n.t('Tell us what happened and what you expected to happen. For a backup or restore, say which one and what you saw.'); },
};

export interface ReportProblemModalProps {
    request: ReportRequest;
    token: string | null;
    username: string | null;
    live: LiveContext;
    onClose: () => void;
    /** Injectable for the screenshot harness and tests. */
    prepare?: (live: LiveContext) => Promise<PreparedInputs>;
    send?: (body: DiagnosticReportBody, token: string) => Promise<SendResult>;
    save?: (body: DiagnosticReportBody) => Promise<SaveResult>;
    /** Called after a successful send that included a pending crash. */
    onCrashSent?: (signature: string) => void;
    /** Injectable for tests; uploads the user's pictures once the report is stored. */
    uploadImages?: (id: string, images: PickedImage[], token: string) => Promise<UploadOutcome>;
}

type Phase = 'edit' | 'sending' | 'sent';

const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

export const ReportProblemModal: React.FC<ReportProblemModalProps> = ({
    request, token, username, live, onClose,
    prepare = prepareReportInputs, send = sendDiagnosticReport, save = saveDiagnosticReport, onCrashSent,
    uploadImages = (id, imgs, tok) => uploadReportImages('diagnostic', id, imgs, tok),
}) => {
    const [open, setOpen] = useState(true);
    const [step, setStep] = useState<ReportStep>(request.step ?? (request.category ? 'details' : 'category'));
    const [category, setCategory] = useState<DiagnosticCategory | null>(request.category ?? null);
    const [description, setDescription] = useState(request.description ?? '');
    const [replyEmail, setReplyEmail] = useState('');
    const [emailTouched, setEmailTouched] = useState(false);
    const [collectedOpen, setCollectedOpen] = useState(false);
    const [view, setView] = useState<'readable' | 'raw'>('readable');

    const [prepared, setPrepared] = useState<PreparedInputs | null>(null);
    const [prepareFailed, setPrepareFailed] = useState(false);
    const [phase, setPhase] = useState<Phase>('edit');
    const [sendError, setSendError] = useState<string | null>(null);
    const [reference, setReference] = useState<string | null>(null);
    const [saveState, setSaveState] = useState<'idle' | 'saving' | SaveResult>('idle');
    const [refCopied, setRefCopied] = useState(false);
    const [images, setImages] = useState<PickedImage[]>([]);
    const [imageNote, setImageNote] = useState<string | null>(null);

    const headingRef = useRef<HTMLHeadingElement>(null);
    const firstCatRef = useRef<HTMLButtonElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);

    const close = useCallback(() => setOpen(false), []);
    // Let ClModal play its exit before the host unmounts us.
    useEffect(() => {
        if (open) return;
        const t = setTimeout(onClose, 260);
        return () => clearTimeout(t);
    }, [open, onClose]);

    // Gather once, as soon as the reporter opens — by the time the user has
    // written a description the preview is ready. "Try again" bumps the nonce.
    const [prepareNonce, setPrepareNonce] = useState(0);
    useEffect(() => {
        let alive = true;
        prepare(live).then(p => { if (alive) setPrepared(p); }).catch(() => { if (alive) setPrepareFailed(true); });
        return () => { alive = false; };
    // `live` is read once per attempt on purpose: the report describes the
    // moment the user opened the reporter, not every later re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [prepare, prepareNonce]);
    // The share snapshot (~10 s of 1 s samples) fills in while the user types: rebuild
    // the report once when it is complete, so the preview, Save and Send carry all of it.
    const [snapshotTick, setSnapshotTick] = useState(0);
    useEffect(() => {
        const h = prepared?.shareSnapshot;
        if (!h) return;
        let alive = true;
        void h.done.then(() => { if (alive) setSnapshotTick(n => n + 1); });
        return () => { alive = false; };
    }, [prepared]);
    const retryPrepare = () => {
        setPrepareFailed(false);
        setPrepared(null);
        setPrepareNonce(n => n + 1);
    };

    const crashEntry = useMemo(() => (prepared ? newestCrash(prepared.pendingCrashes) : null), [prepared]);

    const emailOk = replyEmail.trim() === '' || isValidReplyEmail(replyEmail);

    // THE report. Rebuilt only from the inputs the user can see change; the
    // preview, the raw view, Save and Send all use this one object.
    const built = useMemo(() => {
        if (!prepared || !category || step !== 'preview') return null;
        void snapshotTick; // a dependency only: buildFromPrepared reads the live share-snapshot handle
        return buildFromPrepared(prepared, {
            category,
            trigger: request.trigger,
            description,
            replyEmail: replyEmail.trim() || undefined,
            crash: category === 'crash' ? crashEntry?.crash ?? null : null,
            previousSession: category === 'crash' ? crashEntry?.previous_session ?? null : null,
        });
    }, [prepared, category, step, request.trigger, description, replyEmail, crashEntry, snapshotTick]);

    // Focus follows the step, so keyboard and screen-reader users land at the
    // top of the new content rather than on a button that just disappeared.
    useEffect(() => {
        const id = requestAnimationFrame(() => {
            if (step === 'category') (firstCatRef.current ?? headingRef.current)?.focus();
            else if (step === 'details') textareaRef.current?.focus();
            else headingRef.current?.focus();
        });
        return () => cancelAnimationFrame(id);
    }, [step, phase]);

    const pickCategory = (c: DiagnosticCategory) => {
        setCategory(c);
        setStep('details');
    };

    const onCatKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const btns = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]'));
        const i = btns.indexOf(document.activeElement as HTMLButtonElement);
        if (i < 0) return;
        const cols = window.matchMedia?.('(max-width: 640px)').matches ? 1 : 2;
        const go = (j: number) => { e.preventDefault(); btns[Math.max(0, Math.min(btns.length - 1, j))]?.focus(); };
        if (e.key === 'ArrowRight') go(i + 1);
        else if (e.key === 'ArrowLeft') go(i - 1);
        else if (e.key === 'ArrowDown') go(i + cols);
        else if (e.key === 'ArrowUp') go(i - cols);
        else if (e.key === 'Home') go(0);
        else if (e.key === 'End') go(btns.length - 1);
    };

    const toPreview = () => {
        setEmailTouched(true);
        if (!emailOk) return;
        setSendError(null);
        setSaveState('idle');
        setView('readable');
        setStep('preview');
    };

    const doSend = async () => {
        if (!built || !token) return;
        setPhase('sending');
        setSendError(null);
        const r = await send(built.body, token);
        if (r.ok) {
            setImageNote(null);
            if (images.length > 0) {
                const up = r.id ? await uploadImages(r.id, images, token) : { sent: 0, failed: images.length, message: 'failed' };
                if (up.failed > 0) setImageNote(i18n.t('Your report was sent, but {failed} of your pictures couldn’t be added.', { failed: up.failed }));
                releasePicked(images);
                setImages([]);
            }
            setReference(r.reference);
            setPhase('sent');
            if (category === 'crash' && crashEntry && built.body.payload.crash) onCrashSent?.(crashEntry.signature);
        } else {
            setSendError(r.message);
            setPhase('edit');
        }
    };

    const doSave = async () => {
        if (!built) return;
        setSaveState('saving');
        setSaveState(await save(built.body));
    };

    const copyRef = async () => {
        if (!reference) return;
        if (await copyText(reference)) { setRefCopied(true); setTimeout(() => setRefCopied(false), 1800); } // reference is displayed beside the button either way
    };

    const stepIndex = step === 'category' ? 0 : step === 'details' ? 1 : 2;
    const cat = category ? CATEGORY_BY_ID[category] : null;
    const wide = step === 'preview' && phase !== 'sent';

    // ── Header copy per step ────────────────────────────────────────────────
    const head = phase === 'sent'
        ? null
        : step === 'category'
            ? { title: i18n.t('Report a problem'), sub: i18n.t('What kind of problem are you seeing? We’ll attach the diagnostics that help with that — and you’ll see all of it before anything is sent.') }
            : step === 'details'
                ? { title: cat?.title ?? i18n.t('Details'), sub: i18n.t('Tell us what happened. The more specific, the faster we can fix it.') }
                : { title: i18n.t('Review what will be sent'), sub: i18n.t('This is the complete report, exactly as it will leave your device.') };

    return (
        <ClModal
            open={open}
            onClose={phase === 'sending' ? () => {} : close}
            closeOnOverlay={phase !== 'sending' && step === 'category'}
            width={wide ? 760 : 600}
            cardClassName={`rp-card${wide ? ' rp-wide' : ''}`}
            overlayStyle={{ zIndex: 10001 }}
            label={head?.title ?? i18n.t('Report sent')}
        >
            {phase === 'sent' ? (
                <>
                    <div className="rp-body" style={{ paddingTop: 10 }}>
                        <div className="rp-done rp-enter" aria-live="polite">
                            <div className="rp-done-badge"><Check size={30} strokeWidth={2.6} aria-hidden /></div>
                            <h3 ref={headingRef} tabIndex={-1} style={{ outline: 'none' }}>{i18n.t('Report sent — thank you')}</h3>
                            <div className="rp-done-text">{(replyEmail.trim() ? i18n.t('We received exactly what you reviewed. It’s linked to your account, so we can follow up at {replyEmail}.', { replyEmail: replyEmail.trim() }) : i18n.t('We received exactly what you reviewed. It’s linked to your account, so we can follow up.'))}</div>
                            {reference && (
                                <div className="rp-ref">
                                    <span>{i18n.t('Reference')}</span>
                                    <code>{reference}</code>
                                    <button type="button" onClick={copyRef} aria-label={refCopied ? i18n.t('Reference copied') : i18n.t('Copy reference')}>
                                        {refCopied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
                                    </button>
                                </div>
                            )}
                            {imageNote && <div className="rp-notice rp-notice--err" role="status" style={{ marginTop: 12 }}><AlertTriangle size={15} aria-hidden /><span>{imageNote}</span></div>}
                            {reference && <div className="rp-help" style={{ marginTop: 10 }}>{i18n.t('Mention it if you contact support about this.')}</div>}
                        </div>
                    </div>
                    <div className="rp-foot" style={{ borderTop: 'none', background: 'none', justifyContent: 'center', paddingBottom: 26 }}>
                        <div style={{ width: 200 }}><ClButton onClick={close} fullWidth>{i18n.t('Done')}</ClButton></div>
                    </div>
                </>
            ) : (
                <>
                    <div className="rp-head">
                        <div className={`rp-tile${step !== 'category' && category === 'crash' ? ' rp-tile--flash' : ''}`} aria-hidden>
                            {step === 'category' || !cat ? <LifeBuoy size={20} /> : <cat.Icon size={20} />}
                        </div>
                        <div className="rp-titles">
                            <h2 className="rp-title" ref={headingRef} tabIndex={-1} style={{ outline: 'none' }}>{head!.title}</h2>
                            <div className="rp-sub">{head!.sub}</div>
                        </div>
                    </div>
                    <div className="rp-steps" aria-hidden>
                        {[0, 1, 2].map(i => <span key={i} className={i <= stepIndex ? 'on' : ''} />)}
                    </div>

                    <div className="rp-body">
                        {step === 'category' && (
                            <div key="cat" className="rp-enter">
                                <div className="rp-cats" role="radiogroup" aria-label={i18n.t('Problem type')} onKeyDown={onCatKey}>
                                    {CATEGORY_UI.map((c, i) => (
                                        <button
                                            key={c.id}
                                            ref={i === 0 ? firstCatRef : undefined}
                                            type="button"
                                            role="radio"
                                            aria-checked={category === c.id}
                                            tabIndex={(category ? category === c.id : i === 0) ? 0 : -1}
                                            className={`rp-cat${i === CATEGORY_UI.length - 1 ? ' rp-cat--wide' : ''}`}
                                            onClick={() => pickCategory(c.id)}
                                        >
                                            <span className="rp-cat-ico"><c.Icon size={17} aria-hidden /></span>
                                            <span>
                                                <b>{c.title}</b>
                                                <span className="rp-hint">{c.hint}</span>
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {step === 'details' && category && (
                            <div key="details" className="rp-enter">
                                <div className="rp-chiprow">
                                    <span className="rp-chip">{cat && <cat.Icon size={13} aria-hidden />}{cat?.title}</span>
                                    <button type="button" className="rp-link" onClick={() => setStep('category')}>{i18n.t('Change')}</button>
                                </div>

                                {category === 'crash' && prepared && (
                                    crashEntry
                                        ? <div className="rp-notice rp-notice--warn" style={{ marginBottom: 16 }}>
                                            <AlertTriangle size={15} aria-hidden />
                                            <span>{i18n.t('We’ll include the most recent crash we recorded on this device ({fullDateTime}).', { fullDateTime: formatFullDateTime(new Date(crashEntry.crash.occurred_at)) })}</span>
                                        </div>
                                        : <div className="rp-notice" style={{ marginBottom: 16 }}>
                                            <Info size={15} aria-hidden />
                                            <span>{i18n.t('No crash was recorded on this device, so this report will rely on your description and recent app errors.')}</span>
                                        </div>
                                )}

                                <div className="rp-field">
                                    <label className="rp-label" htmlFor="rp-desc">
                                        {i18n.t('What happened?')}<small>{description.length.toLocaleString()} / {DIAGNOSTIC_LIMITS.maxDescriptionChars.toLocaleString()}</small>
                                    </label>
                                    <ClTextarea
                                        id="rp-desc"
                                        ref={textareaRef}
                                        className="rp-textarea"
                                        value={description}
                                        maxLength={DIAGNOSTIC_LIMITS.maxDescriptionChars}
                                        placeholder={PLACEHOLDER[category]}
                                        aria-describedby="rp-desc-help"
                                        onChange={e => setDescription(e.target.value)}
                                        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); toPreview(); } }}
                                    />
                                    <div id="rp-desc-help" className="rp-help">
                                        {i18n.t('Sent as you write it, after we automatically remove emails, links and file paths. Please don’t include passwords, messages or anything else private.')}</div>
                                </div>

                                <ReportImagePicker idPrefix="rp" images={images} onChange={setImages} disabled={phase === 'sending'} />

                                <div className="rp-field">
                                    <label className="rp-label" htmlFor="rp-email">{i18n.t('Email for a reply')}{' '}<small>{i18n.t('Optional')}</small></label>
                                    <ClInput
                                        id="rp-email"
                                        className="rp-input"
                                        type="email"
                                        inputMode="email"
                                        autoComplete="email"
                                        value={replyEmail}
                                        maxLength={DIAGNOSTIC_LIMITS.maxReplyEmailChars}
                                        placeholder="you@example.com"
                                        aria-invalid={emailTouched && !emailOk}
                                        aria-describedby="rp-email-help"
                                        onChange={e => setReplyEmail(e.target.value)}
                                        onBlur={() => setEmailTouched(true)}
                                    />
                                    {emailTouched && !emailOk
                                        ? <div id="rp-email-help" className="rp-err" role="alert">{i18n.t('That doesn’t look like an email address.')}</div>
                                        : <div id="rp-email-help" className="rp-help">{i18n.t('Only if you’d like us to write back. It’s sent alongside the report, never inside the diagnostic data.')}</div>}
                                </div>

                                <div className="rp-notice">
                                    <Info size={15} aria-hidden />
                                    <span>{i18n.t('This report is linked to your account')}{username ? <> (<b>@{username}</b>)</> : null} {' '}{i18n.t('so we can follow up.')}</span>
                                </div>

                                <div className="rp-collected" data-open={collectedOpen}>
                                    <button type="button" aria-expanded={collectedOpen} aria-controls="rp-collected-list" onClick={() => setCollectedOpen(v => !v)}>
                                        <ShieldCheck size={15} style={{ color: 'var(--cl-lume-text)' }} aria-hidden />
                                        {i18n.t('What’s collected for this report')}<ChevronDown size={15} className="rp-chev" aria-hidden />
                                    </button>
                                    {collectedOpen && (
                                        <ul id="rp-collected-list">
                                            {describeCollection(category).map(l => <li key={l}>{l}</li>)}
                                            <li>{i18n.tx('<b>Never included:</b> messages, keys, file names, contacts, names.', undefined, { b: (chunks) => <b style={{ color: 'var(--cl-text)' }}>{chunks}</b> })}</li>
                                        </ul>
                                    )}
                                </div>
                            </div>
                        )}

                        {step === 'preview' && (
                            <div key="preview" className="rp-enter">
                                {prepareFailed ? (
                                    <div className="rp-notice rp-notice--err" role="alert">
                                        <AlertTriangle size={15} aria-hidden />
                                        <span>{i18n.t('Couldn’t gather the diagnostics.')}{' '}<button type="button" className="rp-link" onClick={retryPrepare}>{i18n.t('Try again')}</button></span>
                                    </div>
                                ) : !built ? (
                                    <div className="rp-loading" role="status">
                                        <Loader2 size={22} className="rp-spin" aria-hidden />
                                        {i18n.t('Gathering diagnostics…')}</div>
                                ) : (
                                    <>
                                        <div className="rp-pbar">
                                            <ClSegment<'readable' | 'raw'>
                                                value={view}
                                                onChange={setView}
                                                options={[{ value: 'readable', label: i18n.t('Readable') }, { value: 'raw', label: i18n.t('Raw JSON') }]}
                                            />
                                            <span className="rp-size">{kb(built.bodyBytes)} · {category}</span>
                                        </div>
                                        {sendError && (
                                            <div className="rp-notice rp-notice--err" role="alert" style={{ marginBottom: 12 }}>
                                                <AlertTriangle size={15} aria-hidden />
                                                <span>{sendError}</span>
                                            </div>
                                        )}
                                        {view === 'readable' ? <ReportPreview body={built.body} trimmed={built.trimmed} /> : <RawJson body={built.body} />}
                                        {images.length > 0 && (
                                            <div className="ri-preview" style={{ marginTop: 14 }}>
                                                <div className="rp-label">{i18n.t('Pictures you added ({count}) are sent too', { count: images.length })}</div>
                                                <ul className="ri-thumbs">
                                                    {images.map((im, n) => <li key={im.id} className="ri-thumb"><img src={im.url} alt={i18n.t('Picture {n} you added', { n: n + 1 })} /></li>)}
                                                </ul>
                                            </div>
                                        )}
                                        <div className="rp-never" style={{ marginTop: 14 }}>
                                            <ShieldCheck size={15} aria-hidden />
                                            {i18n.t('Never included: messages, keys, file names, contacts, names.')}</div>
                                    </>
                                )}
                            </div>
                        )}
                    </div>

                    <div className="rp-foot">
                        {step === 'category' && (
                            <>
                                <span className="rp-foot-note"><ShieldCheck size={14} aria-hidden /> {' '}{i18n.t('You’ll review everything before it’s sent.')}</span>
                                <span className="rp-spacer" />
                                <ClButton variant="ghost" onClick={close}>{i18n.t('Cancel')}</ClButton>
                            </>
                        )}
                        {step === 'details' && (
                            <>
                                <ClButton variant="ghost" onClick={() => setStep('category')}><ArrowLeft size={15} aria-hidden /> {' '}{i18n.t('Back')}</ClButton>
                                <span className="rp-spacer" />
                                <ClButton onClick={toPreview} disabled={emailTouched && !emailOk}>{i18n.t('Review report')}</ClButton>
                            </>
                        )}
                        {step === 'preview' && (
                            <>
                                <ClButton variant="ghost" onClick={() => setStep('details')} disabled={phase === 'sending'}><ArrowLeft size={15} aria-hidden /> {' '}{i18n.t('Back')}</ClButton>
                                <span className="rp-spacer" />
                                {saveState === 'saved' && <span className="rp-foot-note" role="status"><Check size={14} style={{ color: 'var(--cl-ok-text)' }} aria-hidden /> {' '}{i18n.t('Saved')}</span>}
                                {saveState === 'failed' && <span className="rp-foot-note" role="alert" style={{ color: 'var(--cl-flash-text)' }}>{i18n.t('Couldn’t save the file')}</span>}
                                <ClButton variant="ghost" onClick={doSave} disabled={!built || phase === 'sending' || saveState === 'saving'} loading={saveState === 'saving'}>
                                    <Download size={15} aria-hidden /> {' '}{saveState === 'failed' ? i18n.t('Try again') : i18n.t('Save to file')}</ClButton>
                                <ClButton onClick={doSend} disabled={!built || !token || phase === 'sending'} loading={phase === 'sending'}>
                                    {phase === 'sending' ? i18n.t('Sending…') : sendError ? <><RotateCcw size={15} aria-hidden /> {' '}{i18n.t('Try again')}</> : <><Send size={15} aria-hidden /> {' '}{i18n.t('Send to Cipherline')}</>}
                                </ClButton>
                            </>
                        )}
                    </div>

                    {/* Last in DOM order so ClModal's first-focusable autofocus lands
                        on the content, not on the close button. */}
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

export default ReportProblemModal;
