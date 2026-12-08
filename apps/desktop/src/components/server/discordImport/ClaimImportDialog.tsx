/**
 * The confirm step of claiming imported messages (Discord import phase 3;
 * plan B6.3 and B8 "Claim UI"), and the auto-map notice, in one dialog:
 *
 *   mode 'claim'  "N messages in <server>, imported by @admin on <date>, will
 *                 show as you." Review them · Cancel · Claim
 *   mode 'auto'   "Your Discord messages imported into <server> now show as
 *                 you." Review · Report · Unclaim · OK   (D28 notice)
 *
 * "Review them" lists where the messages are, in channels you can see, with
 * a Show button that opens the channel at the newest one (the rows decrypt
 * through the normal history path). Nothing here decides ownership: the
 * server checks your Discord proof on every claim.
 */
import { formatMemberSince } from '../../../utils/memberSince';
import React, { useEffect, useRef, useState } from 'react';
import { Ban, ChevronDown, ChevronRight, Flag, Hash, Shield, UserCheck } from 'lucide-react';
import { ClButton, ClModal } from '../../cl';
import { DialogHeader, DialogBody, DialogFooter, DialogError, DialogOk, DialogText, useInitialFocus } from '../../dialog/DialogFrame';
import '../../../styles/claim-import-dialog.css';
import { DialogStack, DialogNote } from '../../dialog/DialogExtras';
import { formatLongMonthDayYear } from '../../../utils/messageTimeFormat';
import {
    claimAuthor, claimContentsLabel, claimErrorMessage, hasGrants, importedRoleColor, importerLabel, messageCountLabel, reportImportedAuthor, reviewAuthor, unclaimAuthor,
    type ClaimableAuthor, type ImportedGrants, type ReviewChannel,
} from '../../../utils/discordClaims';
import * as i18n from '../../../i18n';

export type ClaimDialogMode = 'claim' | 'auto';

const dateOf = (iso: string | null | undefined): string => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? formatLongMonthDayYear(new Date(t)) : '';
};

export function claimSummary(a: ClaimableAuthor): { count: string; server: string; importer: string; date: string } {
    const latest = a.imports[0];
    // A person with roles but no imported messages: the structure import is
    // the only "import" there is, so its importer and date are shown.
    const viaGrants = !latest && a.grants ? { import_id: '', imported_at: a.grants.granted_at ?? '', importer: a.grants.granted_by } : undefined;
    return {
        count: claimContentsLabel(a),
        server: a.server_name || 'this server',
        importer: importerLabel(latest ?? viaGrants),
        date: dateOf((latest ?? viaGrants)?.imported_at),
    };
}


/**
 * "What you'll get": every role by name (Administrator called out), the
 * per-channel permissions, the nickname, and a ban if the Discord server had
 * banned this account. Shown BEFORE Claim (owner rule).
 *
 * Laid out as one aligned label / value list so every fact starts on the same
 * edge; the Administrator warning is the dialog's only callout (a Discord ban,
 * when there is one, is the other, and it is rare).
 */
export const ClaimGrantsList: React.FC<{ grants: ImportedGrants; mode: ClaimDialogMode; member: boolean; server: string }> = ({ grants, mode, member, server }) => {
    const given = mode === 'auto' && grants.given;
    const admin = grants.roles.some(r => r.administrator);
    const anything = grants.roles.length > 0 || grants.overrides > 0 || !!grants.nickname || !!grants.member_since;
    return (
        <div className="claim-grants" data-claim-grants>
            {anything && (
                <>
                    <div className="claim-grants-label" id="claim-grants-label">{(given ? i18n.t('You now have') : i18n.t('You will also get'))}</div>
                    <dl className="claim-facts" aria-labelledby="claim-grants-label">
                        {grants.roles.length > 0 && (
                            <div className="claim-fact">
                                <dt>{i18n.t('{count, plural, one {Role} other {Roles}}', { count: grants.roles.length })}</dt>
                                <dd>
                                    <ul className="claim-roles" aria-label={i18n.t('Roles')} data-claim-roles>
                                        {grants.roles.map(r => (
                                            <li key={r.role_id} className="claim-role">
                                                <span aria-hidden="true" className="claim-role-dot" style={{ backgroundColor: importedRoleColor(r.color) }} />
                                                <span className="claim-role-name" title={r.name}>{r.name}</span>
                                                {r.administrator && <Shield size={12} strokeWidth={2.4} aria-label={i18n.t('Administrator')} className="claim-role-admin" />}
                                            </li>
                                        ))}
                                    </ul>
                                </dd>
                            </div>
                        )}
                        {grants.overrides > 0 && (
                            <div className="claim-fact">
                                <dt>{i18n.t('Channels')}</dt>
                                <dd>{i18n.t('{overrides, plural, one {Your own permissions in # channel or category} other {Your own permissions in # channels or categories}}', { overrides: grants.overrides })}</dd>
                            </div>
                        )}
                        {grants.nickname && (
                            <div className="claim-fact">
                                <dt>{i18n.t('Nickname')}</dt>
                                <dd><b>{grants.nickname}</b><span className="claim-fact-note">{i18n.t('if you have none in {server}', { server })}</span></dd>
                            </div>
                        )}
                        {grants.member_since && (
                            <div className="claim-fact">
                                <dt>{i18n.t('Member since')}</dt>
                                <dd data-claim-member-since><b>{formatMemberSince(grants.member_since)}</b><span className="claim-fact-note">{i18n.t('on your profile in {server}', { server })}</span></dd>
                            </div>
                        )}
                    </dl>
                </>
            )}
            {!member && !grants.banned && anything && (
                <div className="claim-grants-later">{i18n.t('You get them as soon as you join {server}.', { server })}</div>
            )}
            {admin && (
                <DialogNote tone="warn" icon={<Shield size={15} strokeWidth={2.2} aria-hidden="true" />}>
                    {i18n.tx('<b>Administrator</b> gives full control of {server}, the same as on Discord.', { server }, { b: (chunks) => <b>{chunks}</b> })}</DialogNote>
            )}
            {grants.banned && (
                <DialogNote tone="danger" icon={<Ban size={15} strokeWidth={2.2} aria-hidden="true" />}>
                    {i18n.tx('This Discord account was <b>banned</b> from the original server, so it is banned from {server} too.', { server }, { b: (chunks) => <b>{chunks}</b> })}</DialogNote>
            )}
        </div>
    );
};

export const ClaimImportDialog: React.FC<{
    open: boolean;
    mode: ClaimDialogMode;
    author: ClaimableAuthor;
    token: string | null;
    /** "#general" for a channel id of this server; null when unknown to this device. */
    channelName?: (channelId: string) => string | null;
    /** Open a channel at a message (absent = Review lists without Show). */
    onOpenMessage?: (serverId: string, channelId: string, messageId: string) => void;
    onClose: () => void;
    /** After a successful claim / unclaim / report. */
    onChanged?: (next: { claimed: boolean }) => void;
}> = ({ open, mode, author, token, channelName, onOpenMessage, onClose, onChanged }) => {
    const [busy, setBusy] = useState<null | 'claim' | 'unclaim' | 'report'>(null);
    const [error, setError] = useState<string | null>(null);
    const [reviewOpen, setReviewOpen] = useState(false);
    const [review, setReview] = useState<ReviewChannel[] | null>(null);
    const [reviewError, setReviewError] = useState<string | null>(null);
    const [reported, setReported] = useState(false);
    const s = claimSummary(author);
    // The notice is informational: OK takes first focus, so Enter / Space
    // never lands on Report or Unclaim (both act at once, no confirm step).
    const okSlot = useRef<HTMLSpanElement>(null);
    useInitialFocus(okSlot, open && mode === 'auto');

    useEffect(() => {
        if (!open) { setReviewOpen(false); setReview(null); setError(null); setReviewError(null); setReported(false); }
    }, [open]);

    useEffect(() => {
        if (!reviewOpen || review || !token) return;
        let live = true;
        reviewAuthor(token, author.server_id, author.author_id)
            .then(r => { if (live) setReview(r); })
            .catch(err => { if (live) setReviewError(claimErrorMessage(err, i18n.t('Could not load the list. Try again.'))); });
        return () => { live = false; };
    }, [reviewOpen, review, token, author.server_id, author.author_id]);

    const run = async (kind: 'claim' | 'unclaim' | 'report') => {
        if (!token || busy) return;
        setBusy(kind); setError(null);
        try {
            if (kind === 'claim') { await claimAuthor(token, author.server_id, author.author_id); onChanged?.({ claimed: true }); onClose(); }
            if (kind === 'unclaim') { await unclaimAuthor(token, author.server_id, author.author_id); onChanged?.({ claimed: false }); onClose(); }
            if (kind === 'report') {
                const r = await reportImportedAuthor(token, author.server_id, author.author_id);
                setReported(true);
                onChanged?.({ claimed: false });
                if (!r.reported) setError(i18n.t('Unclaimed. The person who imported these has left Cipherline, so there is no one to report.'));
            }
        } catch (err) {
            setError(claimErrorMessage(err, kind === 'claim' ? 'Could not claim these messages. Try again.' : 'That did not work. Try again.'));
        } finally {
            setBusy(null);
        }
    };

    const onlyGrants = author.message_count === 0 && hasGrants(author);
    const title = onlyGrants
        ? (mode === 'auto' ? i18n.t('Your Discord roles came with you') : i18n.t('Claim your Discord roles?'))
        : (mode === 'auto' ? i18n.t('Your Discord messages now show as you') : i18n.t('Show these messages as you?'));
    const when = s.date ? <> {' '}{i18n.t('on {date}', { date: s.date })}</> : null;
    return (
        <ClModal open={open} onClose={onClose} width={480} label={title} cardClassName="dlg-card claim-dlg">
            <DialogHeader icon={<UserCheck size={18} strokeWidth={2.2} />} title={title} subtitle={s.server} />
            <DialogBody className="dlg-body--scroll">
                <DialogStack>
                    <DialogText>
                        {onlyGrants ? (
                            mode === 'auto'
                                ? <>{i18n.tx('<b>{importer}</b> imported this server from Discord{when}. Your linked Discord account was a member there.', { importer: s.importer, when }, { b: (chunks) => <b>{chunks}</b> })}</>
                                : <>{i18n.tx('<b>{importer}</b> imported this server from Discord{when}. Claim your Discord account there to get what you had. Everyone in {server} will see this account was yours.', { importer: s.importer, when, server: s.server }, { b: (chunks) => <b>{chunks}</b> })}</>
                        ) : mode === 'auto' ? (
                            <>{i18n.tx('<b>{messageCountLabel}</b> you wrote on Discord, imported by <b2>{importer}</b2>{when}, now show with your name, picture and profile, because your linked Discord account matches.', { messageCountLabel: messageCountLabel(author.message_count), importer: s.importer, when }, { b: (chunks) => <b>{chunks}</b>, b2: (chunks) => <b>{chunks}</b> })}</>
                        ) : (
                            <>{i18n.tx('<b>{messageCountLabel}</b>, imported by <b2>{importer}</b2>{when}, will show as you: your name, picture and profile, to everyone in {server}.', { messageCountLabel: messageCountLabel(author.message_count), importer: s.importer, when, server: s.server }, { b: (chunks) => <b>{chunks}</b>, b2: (chunks) => <b>{chunks}</b> })}</>
                        )}
                    </DialogText>
                    {author.grants && hasGrants(author) && (
                        <ClaimGrantsList grants={author.grants} mode={mode} member={author.member} server={s.server} />
                    )}
                    {author.message_count > 0 && <div>
                        <button
                            type="button"
                            className="inline-flex items-center gap-1 text-[12.5px] font-semibold bg-transparent border-0 p-0 cursor-pointer rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cl-glow)]"
                            style={{ color: 'var(--cl-glow-text)' }}
                            aria-expanded={reviewOpen}
                            aria-controls="claim-review-list"
                            data-claim-review-toggle
                            onClick={() => setReviewOpen(v => !v)}
                        >
                            {reviewOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                            {i18n.t('Review them')}</button>
                        {reviewOpen && (
                            <div id="claim-review-list" className="mt-2" aria-live="polite">
                                {reviewError ? (
                                    <div className="text-[12.5px]" style={{ color: 'var(--cl-danger-text)' }}>{reviewError}</div>
                                ) : !review ? (
                                    <div className="text-[12.5px]" style={{ color: 'var(--cl-faint)' }}>{i18n.t('Loading…')}</div>
                                ) : review.length === 0 ? (
                                    <div className="text-[12.5px]" style={{ color: 'var(--cl-faint)' }}>{i18n.t('None of them are in channels you can see.')}</div>
                                ) : (
                                    <ul className="m-0 p-0 list-none rounded-lg border divide-y" style={{ borderColor: 'var(--cl-border)' }} data-claim-review>
                                        {review.map(c => {
                                            const name = channelName?.(c.channel_id) ?? null;
                                            const range = [dateOf(c.first_at), dateOf(c.last_at)].filter(Boolean);
                                            const span = range.length === 2 && range[0] !== range[1] ? `${range[0]} to ${range[1]}` : range[0] ?? '';
                                            return (
                                                <li key={c.channel_id} className="flex items-center gap-2 px-3 py-2" style={{ borderColor: 'var(--cl-border)' }}>
                                                    <Hash size={14} aria-hidden="true" style={{ color: 'var(--cl-faint)' }} />
                                                    <div className="min-w-0 flex-1">
                                                        <div className="text-[13px] font-semibold truncate" style={{ color: 'var(--cl-bright)' }}>{name ?? i18n.t('A channel')}</div>
                                                        <div className="text-[11.5px] truncate" style={{ color: 'var(--cl-faint)' }}>
                                                            {messageCountLabel(c.count)}{span && <> {' '}{i18n.t('· copied from messages sent {span}', { span })}</>}
                                                        </div>
                                                    </div>
                                                    {onOpenMessage && c.message_ids[0] && (
                                                        <ClButton size="sm" variant="ghost" onClick={() => { onOpenMessage(author.server_id, c.channel_id, c.message_ids[0]); onClose(); }}>
                                                            {i18n.t('Show')}</ClButton>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                            </div>
                        )}
                    </div>}
                    <div className="claim-footnote">
                        {mode === 'auto'
                            ? <>{i18n.tx('<b>Report</b> unclaims and tells our team. You can turn automatic claiming off in Settings, Activity & Style, Discord.', undefined, { b: (chunks) => <b>{chunks}</b> })}</>
                            : author.message_count > 0
                                ? <>{i18n.t('You can undo this any time in Settings, Activity & Style, Discord, and you can delete these messages there too.')}</>
                                : <>{i18n.t('You can undo this any time in Settings, Activity & Style, Discord.')}</>}
                    </div>
                </DialogStack>
            </DialogBody>
            {error && <DialogError>{error}</DialogError>}
            {reported && !error && <DialogOk>{i18n.t('Unclaimed and reported. Our team will look at this import.')}</DialogOk>}
            {mode === 'auto' ? (
                <DialogFooter
                    hint={!reported && (
                        <span className="claim-notyours">
                            <span>{i18n.t('Not yours?')}</span>
                            <button type="button" className="dlg-foot-link" onClick={() => void run('report')} disabled={!!busy} aria-busy={busy === 'report'} data-claim-report>
                                <Flag size={13} aria-hidden="true" /> {(busy === 'report' ? i18n.t('Reporting…') : i18n.t('Report'))}
                            </button>
                            <button type="button" className="dlg-foot-link" onClick={() => void run('unclaim')} disabled={!!busy} aria-busy={busy === 'unclaim'} data-claim-unclaim>
                                {(busy === 'unclaim' ? i18n.t('Unclaiming…') : i18n.t('Unclaim'))}
                            </button>
                        </span>
                    )}
                >
                    <span className="dlg-focus-slot" ref={okSlot}>
                        <ClButton size="sm" onClick={onClose} disabled={!!busy}>OK</ClButton>
                    </span>
                </DialogFooter>
            ) : (
                <DialogFooter>
                    <ClButton size="sm" variant="ghost" onClick={onClose} disabled={!!busy}>{i18n.t('Cancel')}</ClButton>
                    <ClButton size="sm" onClick={() => void run('claim')} loading={busy === 'claim'} disabled={!!busy || !token}>
                        {(author.message_count > 0 ? i18n.t('Claim {messageCountLabel}', { messageCountLabel: messageCountLabel(author.message_count) }) : i18n.t('Claim'))}
                    </ClButton>
                </DialogFooter>
            )}
        </ClModal>
    );
};

export default ClaimImportDialog;
