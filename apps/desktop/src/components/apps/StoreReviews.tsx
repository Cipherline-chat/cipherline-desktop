/**
 * Ratings and reviews on a Cipherline Store page (docs/plans/apps-store.md 5.3; API docs/specs/store-reviews-api.md).
 * Used on a bot's page today and on an app's page once the Apps tab lands (S2): give it `kind` + `listingId`.
 *
 * Every rule (who may review, 24 hours, one per account, word filter, developer-only replies) is enforced by the
 * server; this only explains it. Reviews are public and not end-to-end encrypted, and the write box says so.
 * Avatars go through EncryptedAvatar, so a stranger's picture still shows only to their friends (initials otherwise).
 */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Flag, Loader2, MessageSquareReply, Pencil, Star, ThumbsUp, Trash2 } from 'lucide-react';
import { StoreReviews } from '@cipherline/shared';
import { ClButton, ClConfirm, ClModal, ClRadioGroup, ClSelect, ClTextarea } from '../cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader, DialogOk } from '../dialog/DialogFrame';
import { EncryptedAvatar } from '../EncryptedAvatar';
import { appsApi, AppsApiError } from '../../utils/apps/appsApi';
import { REVIEW_REPORT_LABELS, SORT_LABELS, blockedText, reviewErrText } from './storeReviewText';
import { t } from '../../i18n';
import './store-reviews.css';

type Review = StoreReviews.StoreReview & { hidden?: boolean };
type List = StoreReviews.StoreReviewList;
type Sort = StoreReviews.StoreReviewSort;
const L = StoreReviews.STORE_REVIEW_LIMITS;

export interface StoreReviewsProps {
    token: string;
    kind: StoreReviews.StoreReviewKind;
    listingId: string;
    /** The bot's or app's name, for sentences. */
    name: string;
    /** Told when the summary changes (after you post, edit or delete), so the page can update its rating. */
    onSummary?: (s: StoreReviews.StoreReviewSummary) => void;
}

const fmtDate = (iso: string) => {
    try { return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); } catch { return ''; }
};

/** Five stars, filled to `value` (halves shown for averages). Decorative: the number next to it is the text. */
export const StarRow: React.FC<{ value: number; size?: number; className?: string }> = ({ value, size = 14, className }) => {
    const { full, half } = StoreReviews.starShape(value);
    return (
        <span className={`srev-stars${className ? ` ${className}` : ''}`} aria-hidden="true">
            {[0, 1, 2, 3, 4].map((i) => (
                <span key={i} className={`srev-star${i < full ? ' is-on' : ''}`}>
                    <Star size={size} strokeWidth={1.75} />
                    {i === full && half && <span className="srev-star-half"><Star size={size} strokeWidth={1.75} /></span>}
                </span>
            ))}
        </span>
    );
};

/** A small "★ 4.3 (12)" for store cards and facts. Nothing when there are no reviews. */
export const RatingBadge: React.FC<{ rating?: { average: number; count: number } | null }> = ({ rating }) => {
    if (!rating || rating.count < 1) return null;
    const label = t('Rated {avg} out of 5 from {count, plural, one {# review} other {# reviews}}', { avg: StoreReviews.formatAverage(rating.average), count: rating.count });
    return (
        <span className="srev-badge" title={label} aria-label={label}>
            <Star size={12} strokeWidth={2} aria-hidden="true" className="srev-badge-star" />
            <span aria-hidden="true">{StoreReviews.formatAverage(rating.average)}</span>
            <span className="srev-badge-n" aria-hidden="true">({rating.count})</span>
        </span>
    );
};

/** 1-5 star picker: a radio group (arrow keys move, Space/Enter picks). */
const StarPicker: React.FC<{ value: number; onChange: (n: number) => void; labelledBy: string }> = ({ value, onChange, labelledBy }) => {
    const [hover, setHover] = useState(0);
    const refs = useRef<(HTMLButtonElement | null)[]>([]);
    const words = [t('Poor'), t('Not great'), t('OK'), t('Good'), t('Great')];
    const shown = hover || value;
    const onKey = (e: React.KeyboardEvent, n: number) => {
        let next = n;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(5, n + 1);
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(1, n - 1);
        else if (e.key === 'Home') next = 1;
        else if (e.key === 'End') next = 5;
        else return;
        e.preventDefault();
        onChange(next);
        refs.current[next - 1]?.focus();
    };
    return (
        <div className="srev-pick">
            <div className="srev-pick-stars" role="radiogroup" aria-labelledby={labelledBy} onMouseLeave={() => setHover(0)}>
                {[1, 2, 3, 4, 5].map((n) => (
                    <button
                        key={n}
                        ref={(el) => { refs.current[n - 1] = el; }}
                        type="button"
                        role="radio"
                        aria-checked={value === n}
                        aria-label={t('{n, plural, one {# star} other {# stars}}', { n })}
                        tabIndex={value === n || (value === 0 && n === 1) ? 0 : -1}
                        className={`srev-pick-star${n <= shown ? ' is-on' : ''}`}
                        onMouseEnter={() => setHover(n)}
                        onClick={() => onChange(n)}
                        onKeyDown={(e) => onKey(e, n)}
                    >
                        <Star size={24} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                ))}
            </div>
            <span className="srev-pick-word" aria-hidden="true">{shown ? words[shown - 1] : t('Tap a star')}</span>
        </div>
    );
};

/** Write or edit your review. */
const ReviewComposer: React.FC<{
    token: string; kind: StoreReviews.StoreReviewKind; listingId: string; name: string;
    existing: Review | null; onSaved: (r: Review) => void; onCancel?: () => void;
}> = ({ token, kind, listingId, name, existing, onSaved, onCancel }) => {
    const [stars, setStars] = useState(existing?.stars ?? 0);
    const [body, setBody] = useState(existing?.body ?? '');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const labelId = useId();
    const len = [...body].length;
    const save = async () => {
        if (!stars) { setErr(t('Pick 1 to 5 stars first.')); return; }
        setBusy(true); setErr(null);
        try {
            onSaved(await appsApi.writeReview(token, kind, listingId, { stars, body: body.trim() ? body : null }));
        } catch (e) { setErr(reviewErrText(e)); } finally { setBusy(false); }
    };
    return (
        <div className="srev-compose">
            <div className="srev-compose-title" id={labelId}>{existing ? t('Edit your review of {name}', { name }) : t('Rate {name}', { name })}</div>
            <StarPicker value={stars} onChange={(n) => { setStars(n); setErr(null); }} labelledBy={labelId} />
            <ClTextarea
                className="srev-compose-text"
                value={body}
                rows={4}
                maxLength={L.bodyMax}
                onChange={(e) => setBody(e.target.value)}
                placeholder={t('What was good or bad about it? (optional)')}
                aria-label={t('Your review')}
            />
            <div className="srev-compose-foot">
                <span className="srev-compose-note">{t('Reviews are public: anyone can read them, with your username. They are not end-to-end encrypted and never say which server you used it in.')}</span>
                <span className="srev-compose-count" aria-live="polite">{t('{n} of {max}', { n: len, max: L.bodyMax })}</span>
            </div>
            {err && <DialogError>{err}</DialogError>}
            <div className="srev-compose-actions">
                {onCancel && <ClButton size="sm" variant="ghost" onClick={onCancel} disabled={busy}>{t('Cancel')}</ClButton>}
                <ClButton size="sm" onClick={() => void save()} disabled={busy}>
                    {busy ? <><Loader2 size={14} className="app-spin" aria-hidden="true" /> {t('Saving…')}</> : existing ? t('Save') : t('Post review')}
                </ClButton>
            </div>
        </div>
    );
};

const ReplyComposer: React.FC<{ token: string; review: Review; onSaved: (r: StoreReviews.StoreReviewReply) => void; onCancel: () => void }> = ({ token, review, onSaved, onCancel }) => {
    const [body, setBody] = useState(review.reply?.body ?? '');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const send = async () => {
        if (!body.trim()) return;
        setBusy(true); setErr(null);
        try { onSaved(await appsApi.replyToReview(token, review.id, body)); } catch (e) { setErr(reviewErrText(e)); } finally { setBusy(false); }
    };
    return (
        <div className="srev-reply-compose">
            <ClTextarea value={body} rows={3} maxLength={L.replyMax} autoFocus onChange={(e) => setBody(e.target.value)} placeholder={t('Reply as the developer. Everyone can read it.')} aria-label={t('Your reply')} />
            {err && <DialogError>{err}</DialogError>}
            <div className="srev-compose-actions">
                <ClButton size="sm" variant="ghost" onClick={onCancel} disabled={busy}>{t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={() => void send()} disabled={busy || !body.trim()}>{busy ? t('Saving…') : t('Post reply')}</ClButton>
            </div>
        </div>
    );
};

const ReviewItem: React.FC<{
    token: string; review: Review; canReply: boolean;
    onChange: (r: Review) => void; onReport: (r: Review) => void;
    onEditMine?: () => void; onDeleteMine?: () => void;
}> = ({ token, review: r, canReply, onChange, onReport, onEditMine, onDeleteMine }) => {
    const [replying, setReplying] = useState(false);
    const [voteBusy, setVoteBusy] = useState(false);
    const [removeReply, setRemoveReply] = useState(false);
    const vote = async () => {
        if (r.mine || voteBusy) return;
        const on = !r.helpful_by_me;
        // Optimistic: the count is predictable; roll back on failure.
        onChange({ ...r, helpful_by_me: on, helpful_count: Math.max(0, r.helpful_count + (on ? 1 : -1)) });
        setVoteBusy(true);
        try {
            const res = await appsApi.setReviewHelpful(token, r.id, on);
            onChange({ ...r, ...res });
        } catch { onChange(r); } finally { setVoteBusy(false); }
    };
    const starsLabel = t('{n, plural, one {# star} other {# stars}} out of 5', { n: r.stars });
    const initial = (r.author.username || '?').slice(0, 1).toUpperCase();
    return (
        <article className={`srev-item${r.mine ? ' is-mine' : ''}`} aria-label={t('Review by {user}', { user: r.author.username || t('a member') })}>
            <div className="srev-item-head">
                <EncryptedAvatar
                    attachmentId={r.author.avatar_url}
                    userId={r.author.user_id}
                    token={token}
                    className="srev-av"
                    fallbackSize={14}
                    fallbackText={initial}
                    disableClickProfile
                />
                <div className="srev-item-id">
                    <span className="srev-item-user">{r.author.username || t('Former member')}{r.mine && <span className="srev-you">{t('You')}</span>}</span>
                    <span className="srev-item-meta">
                        <span role="img" aria-label={starsLabel}><StarRow value={r.stars} size={13} /></span>
                        <span>{fmtDate(r.created_at)}</span>
                        {r.edited_at && <span className="srev-edited">{t('edited')}</span>}
                    </span>
                </div>
                {r.mine && onEditMine && (
                    <div className="srev-item-tools">
                        <button type="button" className="srev-icon-btn" onClick={onEditMine} aria-label={t('Edit your review')} title={t('Edit')}><Pencil size={14} aria-hidden="true" /></button>
                        <button type="button" className="srev-icon-btn" onClick={onDeleteMine} aria-label={t('Delete your review')} title={t('Delete')}><Trash2 size={14} aria-hidden="true" /></button>
                    </div>
                )}
            </div>
            {r.hidden && <div className="srev-hidden-note">{t('Cipherline staff hid this review. Only you can see it.')}</div>}
            {r.body && <div className="srev-item-body">{r.body}</div>}
            {r.reply && !replying && (
                <div className="srev-reply">
                    <div className="srev-reply-head">
                        <MessageSquareReply size={13} aria-hidden="true" />
                        <span className="srev-reply-who">{t('Reply from {dev}', { dev: r.reply.developer_name })}</span>
                        <span className="srev-reply-date">{fmtDate(r.reply.created_at)}{r.reply.edited ? ` · ${t('edited')}` : ''}</span>
                    </div>
                    <div className="srev-item-body">{r.reply.body}</div>
                </div>
            )}
            {replying && (
                <ReplyComposer token={token} review={r} onCancel={() => setReplying(false)} onSaved={(reply) => { setReplying(false); onChange({ ...r, reply }); }} />
            )}
            <div className="srev-item-actions">
                {!r.mine && (
                    <button type="button" className={`srev-action${r.helpful_by_me ? ' is-on' : ''}`} aria-pressed={r.helpful_by_me} onClick={() => void vote()}>
                        <ThumbsUp size={13} aria-hidden="true" /> {t('Helpful')}{r.helpful_count > 0 ? ` (${r.helpful_count})` : ''}
                    </button>
                )}
                {r.mine && r.helpful_count > 0 && (
                    <span className="srev-action-static">{t('{n, plural, one {# person found this helpful} other {# people found this helpful}}', { n: r.helpful_count })}</span>
                )}
                {canReply && !replying && (
                    <button type="button" className="srev-action" onClick={() => setReplying(true)}>
                        <MessageSquareReply size={13} aria-hidden="true" /> {r.reply ? t('Edit reply') : t('Reply')}
                    </button>
                )}
                {canReply && r.reply && !replying && (
                    <button type="button" className="srev-action" onClick={() => setRemoveReply(true)}>{t('Remove reply')}</button>
                )}
                {!r.mine && (
                    <button type="button" className="srev-action srev-action--quiet" onClick={() => onReport(r)}>
                        <Flag size={12} aria-hidden="true" /> {t('Report')}
                    </button>
                )}
            </div>
            <ClConfirm
                open={removeReply}
                danger
                title={t('Remove your reply?')}
                message={t('The review stays. You can reply again later.')}
                confirmLabel={t('Remove')}
                onClose={() => setRemoveReply(false)}
                onConfirm={() => {
                    setRemoveReply(false);
                    appsApi.deleteReviewReply(token, r.id).then(() => onChange({ ...r, reply: null })).catch(() => undefined);
                }}
            />
        </article>
    );
};

const ReportReviewDialog: React.FC<{ token: string; review: Review; onClose: () => void; onDone: () => void }> = ({ token, review, onClose, onDone }) => {
    const [reason, setReason] = useState<StoreReviews.StoreReviewReportReason>('spam');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const send = async () => {
        setBusy(true); setErr(null);
        try {
            await appsApi.reportReview(token, review.id, { reason, note: note.trim() || undefined });
            onDone();
        } catch (e) {
            if (e instanceof AppsApiError && e.code === 'REVIEW_ALREADY_REPORTED') { onDone(); return; }
            setErr(reviewErrText(e));
        } finally { setBusy(false); }
    };
    return (
        <ClModal open onClose={onClose} width={460} label={t('Report this review')} cardClassName="dlg-card">
            <DialogHeader icon={<Flag size={18} />} tone="warn" title={t('Report this review')} subtitle={t('Cipherline staff read every report. The writer is not told who sent it.')} />
            <DialogBody className="dlg-body--fields">
                <ClRadioGroup<StoreReviews.StoreReviewReportReason>
                    value={reason}
                    onChange={setReason}
                    gap={10}
                    options={StoreReviews.STORE_REVIEW_REPORT_REASONS.map((r) => ({ value: r, label: REVIEW_REPORT_LABELS[r]() }))}
                />
                <ClTextarea value={note} maxLength={L.reportNoteMax} rows={3} onChange={(e) => setNote(e.target.value)} placeholder={t('Anything that helps us check (optional)')} aria-label={t('Details')} />
            </DialogBody>
            {err && <DialogError>{err}</DialogError>}
            <DialogFooter hint={t('{n} of {max}', { n: note.length, max: L.reportNoteMax })}>
                <ClButton size="sm" variant="ghost" onClick={onClose}>{t('Cancel')}</ClButton>
                <ClButton size="sm" disabled={busy} onClick={() => void send()}>{busy ? t('Sending…') : t('Send report')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

export const StoreReviewsSection: React.FC<StoreReviewsProps> = ({ token, kind, listingId, name, onSummary }) => {
    const [data, setData] = useState<List | null>(null);
    const [items, setItems] = useState<Review[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [sort, setSort] = useState<Sort>('newest');
    const [err, setErr] = useState<string | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [editing, setEditing] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [reporting, setReporting] = useState<Review | null>(null);
    const [reportedIds, setReportedIds] = useState<Set<string>>(new Set());
    const req = useRef(0);

    const load = useCallback(async (more: boolean, after?: string | null) => {
        const id = ++req.current;
        if (more) setLoadingMore(true);
        setErr(null);
        try {
            const page = await appsApi.reviews(token, kind, listingId, { sort, cursor: more ? after ?? undefined : undefined });
            if (id !== req.current) return;
            setData(page);
            setItems((prev) => (more ? [...prev, ...page.items] : page.items));
            setCursor(page.next_cursor);
            if (!more) onSummary?.(page.summary);
        } catch (e) {
            if (id !== req.current) return;
            setErr(reviewErrText(e));
        } finally { if (id === req.current) setLoadingMore(false); }
    }, [token, kind, listingId, sort, onSummary]);

    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-change: reload when the listing or sort changes
    useEffect(() => { void load(false); }, [load]);

    const mine = data?.mine ?? null;
    const others = useMemo(() => items.filter((r) => !r.mine && !reportedIds.has(r.id)), [items, reportedIds]);
    const patch = (r: Review) => {
        setItems((prev) => prev.map((x) => (x.id === r.id ? r : x)));
        if (r.mine && data) setData({ ...data, mine: r });
    };

    if (!data && !err) {
        return (
            <section className="bdir-section srev" aria-busy="true">
                <div className="app-section-label">{t('Ratings and reviews')}</div>
                <div className="srev-loading"><Loader2 size={16} className="app-spin" aria-hidden="true" /> {t('Loading reviews…')}</div>
            </section>
        );
    }
    if (!data) {
        return (
            <section className="bdir-section srev">
                <div className="app-section-label">{t('Ratings and reviews')}</div>
                <DialogError>{err} <button type="button" className="bdir-retry" onClick={() => void load(false)}>{t('Try again')}</button></DialogError>
            </section>
        );
    }
    if (!data.available) return null; // the API has no review tables yet: show nothing rather than an empty promise

    const s = data.summary;
    const max = Math.max(1, ...s.histogram);
    const blocked = blockedText(data.can_review, name);
    const showComposer = (editing && !!mine) || (!mine && data.can_review.ok);

    return (
        <section className="bdir-section srev" aria-labelledby={`srev-h-${listingId}`}>
            <div className="app-section-label" id={`srev-h-${listingId}`}>{t('Ratings and reviews')}</div>
            <div className="srev-top">
                <div className="srev-score">
                    <span className="srev-score-n">{s.count ? StoreReviews.formatAverage(s.average) : '–'}</span>
                    <StarRow value={s.average ?? 0} size={16} />
                    <span className="srev-score-count">{s.count ? t('{count, plural, one {# review} other {# reviews}}', { count: s.count }) : t('No reviews yet')}</span>
                </div>
                {s.count > 0 && (
                    <div className="srev-bars" role="list" aria-label={t('How people rated it')}>
                        {[5, 4, 3, 2, 1].map((n) => (
                            <div key={n} className="srev-bar-row" role="listitem" aria-label={t('{n, plural, one {# star} other {# stars}}: {count}', { n, count: s.histogram[n - 1] })}>
                                <span className="srev-bar-label" aria-hidden="true">{n}</span>
                                <span className="srev-bar" aria-hidden="true"><span className="srev-bar-fill" style={{ width: `${(s.histogram[n - 1] / max) * 100}%` }} /></span>
                                <span className="srev-bar-n" aria-hidden="true">{s.histogram[n - 1]}</span>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {showComposer ? (
                <ReviewComposer
                    key={mine?.id ?? 'new'}
                    token={token}
                    kind={kind}
                    listingId={listingId}
                    name={name}
                    existing={editing ? mine : null}
                    onCancel={editing ? () => setEditing(false) : undefined}
                    onSaved={() => { setEditing(false); void load(false); }}
                />
            ) : mine ? (
                <div className="srev-mine">
                    <div className="srev-mine-label">{t('Your review')}</div>
                    <ReviewItem token={token} review={mine} canReply={false} onChange={patch} onReport={() => undefined} onEditMine={() => setEditing(true)} onDeleteMine={() => setConfirmDelete(true)} />
                </div>
            ) : blocked ? (
                <div className="srev-blocked">{blocked}</div>
            ) : null}

            {others.length > 0 && (
                <div className="srev-list-head">
                    <ClSelect<Sort>
                        className="srev-sort"
                        value={sort}
                        onChange={(v) => setSort(v)}
                        options={StoreReviews.STORE_REVIEW_SORTS.map((v) => ({ value: v, label: SORT_LABELS[v]() }))}
                        ariaLabel={t('Sort reviews')}
                    />
                </div>
            )}
            {err && <DialogError>{err}</DialogError>}
            {reportedIds.size > 0 && <div className="srev-thanks"><DialogOk>{t('Thanks. We review every report.')}</DialogOk></div>}
            <div className="srev-list">
                {others.map((r) => (
                    <ReviewItem key={r.id} token={token} review={r} canReply={data.can_reply} onChange={patch} onReport={setReporting} />
                ))}
            </div>
            {s.count === 0 && !mine && <div className="srev-empty">{t('No one has reviewed {name} yet.', { name })}</div>}
            {cursor && (
                <div className="bdir-more">
                    <ClButton size="sm" variant="ghost" disabled={loadingMore} onClick={() => void load(true, cursor)}>
                        {loadingMore ? <><Loader2 size={14} className="app-spin" aria-hidden="true" /> {t('Loading…')}</> : t('Show more reviews')}
                    </ClButton>
                </div>
            )}

            <ClConfirm
                open={confirmDelete}
                danger
                title={t('Delete your review?')}
                message={t('Your stars and text are removed for everyone. You can write a new one later.')}
                confirmLabel={t('Delete')}
                onClose={() => setConfirmDelete(false)}
                onConfirm={() => {
                    setConfirmDelete(false);
                    appsApi.deleteReview(token, kind, listingId).then(() => load(false)).catch((e) => setErr(reviewErrText(e)));
                }}
            />
            {reporting && (
                <ReportReviewDialog
                    token={token}
                    review={reporting}
                    onClose={() => setReporting(null)}
                    onDone={() => { setReportedIds((p) => new Set(p).add(reporting.id)); setReporting(null); }}
                />
            )}
        </section>
    );
};

export default StoreReviewsSection;
