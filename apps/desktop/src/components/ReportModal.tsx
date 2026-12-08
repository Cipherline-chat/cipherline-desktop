import { voicePreviewText } from '../utils/voiceNote/surfaces';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Flag, CheckCircle2, ShieldCheck, BadgeCheck, ImagePlus, X, MessageSquareWarning } from 'lucide-react';
import { API_BASE } from '../constants';
import { apiUrl } from '../utils/apiPath';
import { ClButton, ClCheckbox, ClModal, ClRadioGroup, ClSelect, ClTextarea } from './cl';
import { DialogHeader, DialogBody, DialogFooter, DialogText, DialogError } from './dialog/DialogFrame';
import { DialogForm, DialogField, DialogStack, DialogNote } from './dialog/DialogExtras';
import type { ClSelectOption } from './cl';
import { useModalExit } from '../hooks/useModalExit';
import { safeImageSrc } from '../utils/safeMediaUrl';
import { REPORT_SNIPPET_MAX, snippetWithEvidence, type ReportEvidence } from '../utils/integrations/coverReport';
import { REPORT_CATEGORIES, isChildSafetyCategory, mustReachPlatform } from '../utils/reportCategories';
import { buildFrankedReport, frankBody, type FrankedReportResult, type ReportedMessageRef } from '../utils/franking';
import {
    collectPersonalEmojiEvidence, reportableEmojiTokens, uploadReportPersonalEmoji,
    type EmojiBytesReader, type PersonalEmojiCollection,
} from '../utils/reportEmoji';
import { personalEmojis } from '../utils/personalEmoji/service';
import { ReportEmojiList, ReportEmojiText } from './ReportEmojiPreview';
import {
    REPORT_IMAGE_MAX_BYTES, REPORT_IMAGE_MAX_COUNT, REPORT_IMAGE_TYPES, pickReportImages, reportedFileProblem, uploadReportEvidence,
    type PickedImage, type ReportImageType,
} from '../utils/reportEvidenceFiles';
import * as i18n from '../i18n';

interface Props {
    targetUserId: string;
    targetUsername: string;
    token: string;
    onClose: () => void;
    /** Pre-fills the content excerpt - used when reporting a specific message
     *  so the reporter doesn't have to retype/repaste what they saw. */
    initialSnippet?: string;
    /**
     * Content this device decrypted and the server cannot see (a friend's
     * end-to-end encrypted cover). Shown, removable, and appended to the
     * excerpt on send (utils/integrations/coverReport.ts).
     */
    evidence?: ReportEvidence;
    /**
     * The message being reported. With its franking proof (utils/franking.ts)
     * the report carries a message the API can VERIFY was sent by the reported
     * user, unchanged - the typed excerpt is then not needed (and not trusted).
     */
    message?: ReportedMessageRef;
    /**
     * The server this PERSON is being reported from (its member list, a profile opened inside it). With no message, this is what
     * lets the report ALSO reach that server's moderators (as a report about the member). Without it, a member report only ever went
     * to Cipherline's team and the server's Mod inbox never showed it.
     */
    server?: { serverId: string; serverName?: string | null } | null;
    /** Where personal emoji bytes are read from. Defaults to this device's My Emojis store; tests pass a fake. */
    emojiStore?: EmojiBytesReader;
}

const REPORT_OPTIONS: ClSelectOption<string>[] = [
    { value: '', get label() { return i18n.t('Select a reason…'); } },
    ...REPORT_CATEGORIES.map(t => ({ value: t.value, label: t.label })),
];

/** What an account report (no message attached) is about. */
type ReportSubject = 'message' | 'profile' | 'other';
const REPORT_SUBJECTS: { value: ReportSubject; label: React.ReactNode }[] = [
    { value: 'message', label: <span style={{ fontSize: 13 }}>{i18n.t('Something they sent in a chat')}</span> },
    { value: 'profile', label: <span style={{ fontSize: 13 }}>{i18n.t('Their profile (name, picture, bio, status)')}</span> },
    { value: 'other', label: <span style={{ fontSize: 13 }}>{i18n.t('Something else (a call, a server, or the message is gone)')}</span> },
];

type Proof = { state: 'none' } | { state: 'checking' } | { state: 'ready'; result: FrankedReportResult };

const WHY_UNVERIFIED: Record<string, string> = {
    no_franking: 'This message was sent before messages could be verified (or from an older version of the app), so it will be reported as text you provide, marked unverified.',
    content_changed: 'This message was edited after it was received without a verifiable copy of the edit, so it will be reported as text you provide, marked unverified.',
    no_content: 'This message has no text to verify, so it will be reported as text you provide, marked unverified.',
    sender_mismatch: 'This message could not be tied to the account you are reporting, so it will be reported as unverified.',
    malformed: 'This message could not be verified, so it will be reported as text you provide, marked unverified.',
};

interface Shot { id: number; picked: PickedImage; url: string }

export const ReportModal: React.FC<Props> = ({ targetUserId, targetUsername, token, onClose, initialSnippet, evidence, message, server, emojiStore }) => {
    const { closing, handleClose } = useModalExit(onClose, 260);
    const [reportType, setReportType] = useState('');
    const [description, setDescription] = useState('');
    const [snippet, setSnippet] = useState((initialSnippet ?? '').slice(0, 4000));
    const [submitting, setSubmitting] = useState(false);
    const [submitted, setSubmitted] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [attach, setAttach] = useState(!!evidence);
    const attached = attach && evidence ? evidence : null;
    const snippetMax = attached ? Math.max(0, REPORT_SNIPPET_MAX - attached.text.length - 2) : REPORT_SNIPPET_MAX;
    const evidenceImg = safeImageSrc(attached?.imageSrc ?? null);

    // ── Message franking: can the reported message be sent as a VERIFIED message? ──
    // The check is async (WebCrypto); its result is filed against the message it was for, so
    // a different `message` reads as "checking" again without any state reset in the effect.
    const [checked, setChecked] = useState<{ for: ReportedMessageRef; result: FrankedReportResult } | null>(null);
    useEffect(() => {
        if (!message) return;
        let cancelled = false;
        void buildFrankedReport(message).then(result => { if (!cancelled) setChecked({ for: message, result }); });
        return () => { cancelled = true; };
    }, [message]);
    const proof: Proof = !message ? { state: 'none' }
        : checked && checked.for === message ? { state: 'ready', result: checked.result }
        : { state: 'checking' };
    const franked = proof.state === 'ready' && proof.result.ok ? proof.result.franked : null;
    const unverifiedWhy = proof.state === 'ready' && !proof.result.ok ? (WHY_UNVERIFIED[proof.result.reason] ?? WHY_UNVERIFIED.malformed) : null;

    // The decrypted image of a verified attachment message, offered as evidence
    // (the API checks it against the hash the sender committed to).
    // Videos, GIFs and other files cannot be sent (the API takes PNG, JPEG or
    // WebP up to 8 MB), so they are not offered: the dialog says why instead.
    const fileProblem = franked?.kind === 'attachment' ? reportedFileProblem(franked.attachment) : null;
    const attachmentUrl = franked?.kind === 'attachment' && !fileProblem ? safeImageSrc(message?.attachmentUrl ?? null) : undefined;
    const [includeFile, setIncludeFile] = useState(true);

    // ── Custom emoji in the reported message (utils/reportEmoji.ts) ──
    // Only emoji that are in the reported message AND still in the text being
    // sent. Server emoji: the API copies its own image into the report. Personal
    // emoji: only this device has the bytes, so they are uploaded after the
    // report exists - the dialog shows the very images that will go.
    const messageFb = message ? frankBody(message.content) : null;
    const messageText = messageFb?.kind === 'text' ? messageFb.body : '';
    const sentText = franked ? (franked.kind === 'text' ? franked.text ?? '' : '') : snippet;
    const emojiKey = message ? reportableEmojiTokens(sentText, messageText).map(t => `${t.id}:${t.name}`).join('|') : '';
    const emojiTokens = useMemo(
        () => (emojiKey ? reportableEmojiTokens(sentText, messageText) : []),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the token list, not every keystroke
        [emojiKey],
    );
    const personalKey = emojiTokens.filter(t => t.source === 'personal').map(t => `${t.id}:${t.name}`).join('|');
    const [personal, setPersonal] = useState<{ key: string; collection: PersonalEmojiCollection; urls: Record<string, string> } | null>(null);
    useEffect(() => {
        if (!personalKey) return;
        let live = true;
        const urls: Record<string, string> = {};
        const store: EmojiBytesReader = emojiStore ?? personalEmojis().store;
        void collectPersonalEmojiEvidence(emojiTokens, store).then(collection => {
            if (!live) return;
            for (const e of collection.included) urls[e.id] = URL.createObjectURL(new Blob([e.bytes as BlobPart], { type: e.mime }));
            setPersonal({ key: personalKey, collection, urls });
        }).catch(() => { if (live) setPersonal({ key: personalKey, collection: { included: [], missing: [] }, urls }); });
        return () => { live = false; for (const u of Object.values(urls)) URL.revokeObjectURL(u); };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- emojiTokens is derived from personalKey
    }, [personalKey, emojiStore]);
    const personalNow = personal && personal.key === personalKey ? personal : null;
    const emojiCollection: PersonalEmojiCollection | null = personalKey ? personalNow?.collection ?? null : { included: [], missing: [] };
    const personalUrls = personalNow?.urls ?? {};
    // Submit waits for the (local, fast) emoji read so the images are not silently left out.
    const emojiChecking = !!personalKey && !personalNow;

    // ── Screenshots ──
    const [shots, setShots] = useState<Shot[]>([]);
    const [shotProblems, setShotProblems] = useState<string[]>([]);
    const nextShotId = useRef(1);
    const fileInput = useRef<HTMLInputElement | null>(null);
    const shotsRef = useRef<Shot[]>([]);
    useEffect(() => { shotsRef.current = shots; }, [shots]);
    useEffect(() => () => { for (const s of shotsRef.current) URL.revokeObjectURL(s.url); }, []);
    // The whole child-safety class (csam, grooming, trafficking): no images are captured or uploaded.
    const isCsam = isChildSafetyCategory(reportType);

    const addFiles = async (list: FileList | null) => {
        if (!list || list.length === 0) return;
        const { accepted, problems } = await pickReportImages(shotsRef.current.length, Array.from(list));
        setShotProblems(problems);
        if (accepted.length) {
            setShots(prev => [...prev, ...accepted.map(picked => ({ id: nextShotId.current++, picked, url: URL.createObjectURL(picked.file) }))]);
        }
        if (fileInput.current) fileInput.current.value = '';
    };
    const removeShot = (id: number) => {
        setShots(prev => {
            const gone = prev.find(s => s.id === id);
            if (gone) URL.revokeObjectURL(gone.url);
            return prev.filter(s => s.id !== id);
        });
        setShotProblems([]);
    };

    const [sentNote, setSentNote] = useState<string | null>(null);

    // ── Where the report goes ──
    // Always to Cipherline's team as before. When the message was read in a server channel it can ALSO go to
    // that server's moderators (metadata only: which message and the category, never who reported).
    // Child-safety categories and non-consensual intimate images are ALWAYS filed with Cipherline.
    const serverCtx: { serverId: string; serverName: string; channelId: string | null; messageId: string | null } | null =
        message?.serverId && message.channelId && message.id
            ? { serverId: message.serverId, channelId: message.channelId, messageId: message.id, serverName: message.serverName ?? 'this server' }
            : server?.serverId
                ? { serverId: server.serverId, channelId: null, messageId: null, serverName: server.serverName ?? 'this server' }
                : null;
    /** What happened to the moderators' copy, so "Report sent" never claims more than happened. */
    const [modsOutcome, setModsOutcome] = useState<'sent' | 'again' | 'already' | 'failed' | null>(null);
    const [toPlatform, setToPlatform] = useState(true);
    const [toMods, setToMods] = useState(true);
    const platformLocked = mustReachPlatform(reportType);
    const sendPlatform = platformLocked || toPlatform || !serverCtx;
    const sendMods = !!serverCtx && toMods;
    // Opened from a profile, member list, DM header or call: no message rides along.
    // Messages are end-to-end encrypted, so the team can only ever see one the
    // reporter picks with "Report Message". Most such reports arrived as a bare
    // category with nothing to act on (owner, 2026-12-05), so this path points at
    // the message menu and asks for at least a description of what happened.
    //
    // Owner, 2026-12-05: a report about something a person SENT must be made on
    // the message. So this path first asks what the report is about; "a message"
    // sends the reporter to the message menu and files nothing. The other two
    // answers (their profile; a call, a server, or a message that is gone) keep
    // every reason, child safety included, and need a description.
    const aboutAccount = !message && !evidence;
    const [subject, setSubject] = useState<'' | ReportSubject>('');
    const steerToMessage = aboutAccount && subject === 'message';
    const formOpen = !aboutAccount || subject === 'profile' || subject === 'other';
    const needsDetail = aboutAccount && !description.trim() && !snippet.trim() && shots.length === 0;

    const submit = async () => {
        if (!formOpen) return;
        if (!reportType) { setError(i18n.t('Please select a reason for the report.')); return; }
        if (needsDetail) { setError(i18n.t('Please describe what happened, paste what you saw, or add a screenshot.')); return; }
        setSubmitting(true);
        setError(null);
        try {
            const base = {
                reported_user_id: targetUserId,
                report_type: reportType,
                description: description.trim() || undefined,
                // A verified message replaces the typed excerpt: only text the reporter
                // added themselves (cover evidence) still rides in the excerpt.
                content_snippet: snippetWithEvidence(franked ? '' : snippet, attached) || undefined,
            };
            const headers = { Authorization: `Bearer ${token}` };
            let res;
            if (!sendPlatform) {
                // Mods only: nothing goes to Cipherline, so there is no platform report, no franking and no evidence upload.
                res = undefined;
            } else try {
                res = await axios.post(`${API_BASE}/reports`, franked ? { ...base, franked_message: franked } : base, { headers });
            } catch (e) {
                // An API that predates franking rejects the unknown field (400): fall back
                // to the plain report, carrying the message as the excerpt it always was.
                const status = (e as { response?: { status?: number } })?.response?.status;
                if (!franked || status !== 400) throw e;
                const fallbackSnippet = snippetWithEvidence(initialSnippet ?? snippet, attached) || undefined;
                res = await axios.post(`${API_BASE}/reports`, { ...base, content_snippet: fallbackSnippet }, { headers });
            }
            const reportId: string | undefined = res?.data?.id;
            const verdict: string | undefined = res?.data?.evidence;

            // The server's moderators. Metadata only (ids + category); the reporter stays anonymous to them.
            let modsNote: string | null = null;
            if (sendMods && serverCtx) {
                try {
                    const where = serverCtx.messageId && serverCtx.channelId
                        ? { channel_id: serverCtx.channelId, message_id: serverCtx.messageId }
                        : { target_user_id: targetUserId };
                    const r = await axios.post(apiUrl`/servers/${serverCtx.serverId}/reports`, {
                        category: reportType,
                        ...where,
                        ...(reportId ? { platform_report_id: reportId } : {}),
                    }, { headers });
                    // The API answers a repeat honestly: still open = the moderators already have it; handled before = reopened for them.
                    setModsOutcome(r?.data?.duplicate ? 'already' : r?.data?.reopened ? 'again' : 'sent');
                } catch (e) {
                    const status = (e as { response?: { status?: number } })?.response?.status;
                    if (!sendPlatform) throw e; // mods-only: nothing was sent, so this is a real failure
                    setModsOutcome('failed');
                    modsNote = status === 503
                        ? `Your report reached our team, but ${serverCtx.serverName}'s moderators could not receive it yet.`
                        : `Your report reached our team, but could not be sent to ${serverCtx.serverName}'s moderators.`;
                }
            }

            // Images go up AFTER the report exists. A failure here never undoes the report.
            let failed = 0;
            let total = 0;
            let emojiNote: string | null = null;
            if (reportId && !isCsam) {
                for (const s of shots) {
                    total++;
                    if (!await uploadReportEvidence({ reportId, kind: 'screenshot', blob: s.picked.file, type: s.picked.type, token })) failed++;
                }
                // The reported message's personal emoji (only this device has their bytes).
                // The API checks each against the token's content-addressed id.
                let emojiFailed = 0;
                for (const emoji of emojiCollection?.included ?? []) {
                    if (!await uploadReportPersonalEmoji({ reportId, emoji, token })) emojiFailed++;
                }
                if (emojiFailed > 0) {
                    const n = emojiCollection?.included.length ?? 0;
                    emojiNote = `${emojiFailed} of ${n} emoji image${n === 1 ? '' : 's'} could not be attached; our team will see ${emojiFailed === 1 ? 'its name' : 'their names'}.`;
                }
                if (attachmentUrl && includeFile && verdict === 'verified') {
                    total++;
                    let ok = false;
                    try {
                        const blob = await (await fetch(attachmentUrl)).blob();
                        const t = blob.type as ReportImageType;
                        if ((REPORT_IMAGE_TYPES as readonly string[]).includes(t) && blob.size <= REPORT_IMAGE_MAX_BYTES) {
                            ok = await uploadReportEvidence({ reportId, kind: 'attachment', blob, type: t, token });
                        }
                    } catch { /* counted as failed below */ }
                    if (!ok) failed++;
                }
            }
            const notes: string[] = [];
            if (franked && verdict === 'unverified') notes.push(i18n.t('The message could not be verified by the server, so it was filed as unverified text.'));
            if (failed > 0) notes.push(`${failed} of ${total} image${total === 1 ? '' : 's'} could not be attached.`);
            if (emojiNote) notes.push(emojiNote);
            if (modsNote) notes.push(modsNote);
            setSentNote(notes.length ? notes.join(' ') : null);
            setSubmitted(true);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            setError(e?.response?.data?.message || i18n.t('Failed to submit report. Please try again.'));
        } finally {
            setSubmitting(false);
        }
    };

    const preview = franked
        ? franked.kind === 'text' ? franked.text ?? ''
        : franked.kind === 'attachment' ? (voicePreviewText(message?.content) ? `[${voicePreviewText(message?.content)}]` : `[Attachment: ${franked.attachment?.filename ?? 'file'}]`)
        : '[GIF]'
        : '';

    return (
        <ClModal
            open={!closing}
            onClose={handleClose}
            width={460}
            overlayStyle={{ zIndex: 10000 }}
            label={i18n.t('Report {targetUsername}', { targetUsername })}
            cardClassName="dlg-card"
        >
            {submitted ? (
                <>
                    <DialogHeader
                        tone="ok"
                        icon={<CheckCircle2 size={18} strokeWidth={2.2} />}
                        title={i18n.t('Report sent')}
                        subtitle={i18n.t('Thank you for helping keep Cipherline safe.')}
                    />
                    <DialogBody>
                        <DialogText>
                            {sendPlatform
                                ? i18n.t('Your report has been received. Our team will review it and take appropriate action.')
                                : modsOutcome === 'already'
                                    ? i18n.t('You already reported this to {count}\'s moderators, and they still have it.', { count: serverCtx?.serverName ?? 'the server' })
                                    : (modsOutcome === 'again' ? i18n.t('Your report was sent to {count}\'s moderators again.', { count: serverCtx?.serverName ?? 'the server' }) : i18n.t('Your report was sent to {count}\'s moderators.', { count: serverCtx?.serverName ?? 'the server' }))}
                            {sendPlatform && sendMods && serverCtx && modsOutcome !== 'failed'
                                ? modsOutcome === 'already'
                                    ? ' ' + i18n.t('You had already reported this to {serverName}\'s moderators, and they still have it.', { serverName: serverCtx.serverName })
                                    : ' ' + (modsOutcome === 'again' ? i18n.t('{serverName}\'s moderators were told again, without your name.', { serverName: serverCtx.serverName }) : i18n.t('{serverName}\'s moderators were told too, without your name.', { serverName: serverCtx.serverName }))
                                : ''}
                        </DialogText>
                        {sentNote && <DialogText>{sentNote}</DialogText>}
                    </DialogBody>
                    <DialogFooter>
                        <ClButton size="sm" onClick={handleClose}>{i18n.t('Done')}</ClButton>
                    </DialogFooter>
                </>
            ) : (
                <DialogForm onSubmit={() => { if (!submitting) void submit(); }}>
                    <DialogHeader
                        tone="danger"
                        icon={<Flag size={18} strokeWidth={2.2} />}
                        title={i18n.t('Report {targetUsername}', { targetUsername })}
                        subtitle={i18n.t('Tell our team what happened.')}
                    />
                    <DialogBody className="dlg-body--scroll">
                        <DialogStack>
                            <DialogNote icon={<ShieldCheck size={15} />} data-testid="report-privacy-line">
                                {(serverCtx ? i18n.t('Moderators never see who reported. False reports can lead to action on your account.') : i18n.t('False reports can lead to action on your account.'))}
                            </DialogNote>

                            {aboutAccount && (
                                <DialogField label={i18n.t('What are you reporting?')} aside="Required">
                                    <div data-testid="report-subject">
                                        <ClRadioGroup<ReportSubject>
                                            value={subject as ReportSubject}
                                            onChange={v => { setSubject(v); setError(null); }}
                                            gap={8}
                                            options={REPORT_SUBJECTS}
                                        />
                                    </div>
                                </DialogField>
                            )}

                            {steerToMessage && (
                                <DialogNote icon={<MessageSquareWarning size={15} />} data-testid="report-message-tip">
                                    {i18n.tx('Please report the message itself. Close this, right-click the message (or use its <strong>⋯</strong> menu) and choose <strong2>Report Message</strong2>. Each message you report reaches our team with proof that {targetUsername} really sent it. Only the messages you pick are shared; the rest of your chats stay private.', { targetUsername }, { strong: (chunks) => <strong>{chunks}</strong>, strong2: (chunks) => <strong>{chunks}</strong> })}</DialogNote>
                            )}

                            {formOpen && (<>
                            <DialogField label={i18n.t('Reason')} aside="Required">
                                <ClSelect<string>
                                    value={reportType}
                                    onChange={(v) => { setReportType(v); setError(null); }}
                                    options={REPORT_OPTIONS}
                                    ariaLabel={i18n.t('Reason')}
                                    style={{ width: '100%' }}
                                />
                            </DialogField>

                            {serverCtx && (
                                <DialogField label={i18n.t('Send to')} aside={platformLocked ? (isChildSafetyCategory(reportType) ? 'Child-safety reports always go to Cipherline' : 'Reports of this kind always go to Cipherline') : undefined}>
                                    <div data-testid="report-destinations" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        <span data-testid="report-to-platform" style={{ display: 'contents' }}>
                                            <ClCheckbox
                                                checked={platformLocked || toPlatform}
                                                disabled={platformLocked || submitting}
                                                onChange={v => { setToPlatform(v); if (!v && !toMods) setToMods(true); }}
                                                label={<span style={{ fontSize: 13 }}>{(platformLocked ? i18n.t('Cipherline\'s team (always)') : i18n.t('Cipherline\'s team'))}</span>}
                                            />
                                        </span>
                                        <span data-testid="report-to-mods" style={{ display: 'contents' }}>
                                            <ClCheckbox
                                                checked={toMods}
                                                disabled={submitting}
                                                onChange={v => { setToMods(v); if (!v && !(platformLocked || toPlatform)) setToPlatform(true); }}
                                                label={<span style={{ fontSize: 13 }}>{i18n.t('{serverName}\'s moderators', { serverName: serverCtx.serverName })}</span>}
                                            />
                                        </span>
                                    </div>
                                </DialogField>
                            )}

                            <DialogField label={i18n.t('Description')} aside={aboutAccount ? 'Required' : 'Optional'} htmlFor="report-description">
                                <ClTextarea
                                    id="report-description"
                                    placeholder={aboutAccount ? i18n.t('What happened? Where and when?') : i18n.t('Briefly describe the violation…')}
                                    value={description}
                                    maxLength={2000}
                                    onChange={e => setDescription(e.target.value)}
                                    style={{ width: '100%', height: 80, resize: 'none' }}
                                />
                            </DialogField>

                            {franked && (
                                <DialogField label={i18n.t('The message')} aside="Verified">
                                    <div data-testid="report-verified" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        <DialogNote tone="ok" icon={<BadgeCheck size={15} />}>
                                            {i18n.t('This message is sent with a cryptographic proof that {targetUsername} sent exactly this, so it cannot be changed or faked. Our team sees it as verified.', { targetUsername })}</DialogNote>
                                        <div
                                            data-testid="report-verified-text"
                                            style={{ fontFamily: 'var(--cl-font-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 120, overflowY: 'auto', padding: '8px 10px', borderRadius: 8, background: 'rgb(var(--cl-bright-rgb) / 0.04)' }}
                                        >
                                            {franked.kind === 'text'
                                                ? <ReportEmojiText text={preview} personalUrls={personalUrls} token={token} />
                                                : franked.kind === 'klipy_gif' && safeImageSrc(franked.klipy?.url)
                                                    // The GIF the reporter already saw in the chat (KLIPY's own media hosts only).
                                                    ? <img data-testid="report-gif" src={safeImageSrc(franked.klipy?.url)} alt={i18n.t('GIF: {count}', { count: franked.klipy?.slug ?? '' })}
                                                        referrerPolicy="no-referrer" draggable={false}
                                                        style={{ display: 'block', maxWidth: 220, maxHeight: 160, borderRadius: 6 }} />
                                                    : preview}
                                        </div>
                                        {attachmentUrl && !isCsam && (
                                            <span data-testid="report-include-file" style={{ display: 'contents' }}>
                                                <ClCheckbox checked={includeFile} onChange={setIncludeFile}
                                                    label={<span style={{ fontSize: 13 }}>{i18n.t('Also send the image from this message (checked against what was sent)')}</span>} />
                                            </span>
                                        )}
                                        {fileProblem && !isCsam && (
                                            <div data-testid="report-file-not-sendable">
                                                <DialogNote role="note">
                                                    {(fileProblem === 'size' ? i18n.t('This image is too large to send with a report (over 8 MB), so our team will see only its name, type and size. Add a screenshot below if it helps show what’s in it.') : i18n.t('This file can’t be sent with a report, so our team will see only its name, type and size. Add a screenshot below if it helps show what’s in it.'))}</DialogNote>
                                            </div>
                                        )}
                                    </div>
                                </DialogField>
                            )}
                            {proof.state === 'checking' && (
                                <DialogNote role="status">{i18n.t('Checking the message…')}</DialogNote>
                            )}
                            {unverifiedWhy && (
                                <DialogNote tone="warn" role="note">{unverifiedWhy}</DialogNote>
                            )}

                            {evidence && (
                                <DialogField label={i18n.t('Attached')} aside={attached ? 'Sent with your report' : 'Not attached'}>
                                    <div className="report-evidence" data-testid="report-evidence" data-attached={attached ? 'true' : 'false'}
                                        style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                        {evidenceImg && attached && (
                                            <img src={evidenceImg} alt="" width={48} height={48} draggable={false}
                                                style={{ borderRadius: 6, objectFit: 'cover', flex: 'none' }} />
                                        )}
                                        <span style={{ flex: 1, minWidth: 0 }}>{evidence.label}</span>
                                        <ClButton type="button" variant="ghost" size="sm" onClick={() => setAttach(a => !a)}>
                                            {(attached ? i18n.t('Remove') : i18n.t('Attach'))}
                                        </ClButton>
                                    </div>
                                </DialogField>
                            )}

                            {!franked && (
                                <DialogField
                                    label={i18n.t('Content excerpt')}
                                    aside={proof.state === 'none' && !message ? 'Optional — paste what you saw' : 'Unverified'}
                                    htmlFor="report-snippet"
                                >
                                    <ClTextarea
                                        id="report-snippet"
                                        placeholder={i18n.t('Paste a message or describe content you received…')}
                                        value={snippet}
                                        maxLength={snippetMax}
                                        onChange={e => setSnippet(e.target.value)}
                                        style={{ width: '100%', height: 80, resize: 'none', fontFamily: 'var(--cl-font-mono)' }}
                                    />
                                </DialogField>
                            )}

                            {emojiTokens.length > 0 && (
                                <DialogField
                                    label={i18n.t('Emoji in this message')}
                                    aside={isCsam || !(emojiCollection?.included.length) ? 'Names only' : `${emojiCollection.included.length} image${emojiCollection.included.length === 1 ? '' : 's'} included`}
                                >
                                    <div data-testid="report-emoji" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        <ReportEmojiList
                                            tokens={emojiTokens}
                                            collection={emojiCollection}
                                            personalUrls={personalUrls}
                                            token={token}
                                            imagesAllowed={!isCsam}
                                        />
                                    </div>
                                </DialogField>
                            )}

                            {isCsam ? (
                                <DialogNote tone="warn" role="note" icon={<ShieldCheck size={15} />}>
                                    {i18n.t('Do not capture or upload images for a child-safety report. Our team gets what it needs from the report itself.')}</DialogNote>
                            ) : (
                                <DialogField label={i18n.t('Screenshots')} aside={`Optional — up to ${REPORT_IMAGE_MAX_COUNT}`}>
                                    <div data-testid="report-shots" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        {shots.length > 0 && (
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                                {shots.map(s => (
                                                    <div key={s.id} data-testid="report-shot" style={{ position: 'relative', width: 72, height: 72 }}>
                                                        <img src={safeImageSrc(s.url)} alt={s.picked.file.name} width={72} height={72} draggable={false}
                                                            style={{ borderRadius: 8, objectFit: 'cover', width: 72, height: 72 }} />
                                                        <button
                                                            type="button"
                                                            aria-label={i18n.t('Remove {fileName}', { fileName: s.picked.file.name })}
                                                            onClick={() => removeShot(s.id)}
                                                            style={{ position: 'absolute', top: -6, right: -6, width: 20, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer', display: 'grid', placeItems: 'center' }}
                                                        >
                                                            <X size={12} />
                                                        </button>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                        <input
                                            ref={fileInput}
                                            type="file"
                                            accept={REPORT_IMAGE_TYPES.join(',')}
                                            multiple
                                            hidden
                                            data-testid="report-shot-input"
                                            onChange={e => { void addFiles(e.target.files); }}
                                        />
                                        <div>
                                            <ClButton
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                disabled={shots.length >= REPORT_IMAGE_MAX_COUNT || submitting}
                                                onClick={() => fileInput.current?.click()}
                                            >
                                                <ImagePlus size={14} style={{ marginRight: 6 }} />
                                                {i18n.t('Add a screenshot')}</ClButton>
                                        </div>
                                        {shotProblems.map((p, i) => (
                                            <div key={i} className="dlg-field-error" role="alert">{p}</div>
                                        ))}
                                    </div>
                                </DialogField>
                            )}
                            </>)}
                        </DialogStack>
                    </DialogBody>
                    {error && <DialogError>{error}</DialogError>}
                    <DialogFooter hint={submitting ? i18n.t('Sending…') : steerToMessage ? i18n.t('Nothing has been sent') : i18n.t('Only what you include is sent')}>
                        {steerToMessage ? (
                            <ClButton type="button" size="sm" onClick={handleClose}>{i18n.t('Got it')}</ClButton>
                        ) : (<>
                        <ClButton type="button" variant="ghost" size="sm" onClick={handleClose} disabled={submitting}>{i18n.t('Cancel')}</ClButton>
                        <ClButton
                            type="submit"
                            variant="danger"
                            size="sm"
                            disabled={!formOpen || !reportType || needsDetail || submitting || proof.state === 'checking' || emojiChecking}
                            loading={submitting}
                        >
                            {(submitting ? i18n.t('Submitting…') : i18n.t('Submit report'))}
                        </ClButton>
                        </>)}
                    </DialogFooter>
                </DialogForm>
            )}
        </ClModal>
    );
};
