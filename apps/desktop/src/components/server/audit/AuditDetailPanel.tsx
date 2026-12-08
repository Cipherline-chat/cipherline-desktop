import React, { useMemo } from 'react';
import { Copy, Undo2, X } from 'lucide-react';
import { formatDateTime } from '../../../utils/a11y/timeFormat';
import { auditCategoryOf } from '@cipherline/shared';
import { describeAuditEntry } from '../auditLog';
import { burstPhrase, type AuditItem } from './auditCoalesce';
import { agoPhrase, deletionDate, type AuditRow } from './auditModel';
import { entitiesOf, reasonOf } from './auditSentence';
import { diffRows, linkedRefs, undoExplanation, undoOffer, type UndoOffer } from './auditDetail';
import { ActorAvatar, AuditTag, SentenceView } from './AuditRows';
import { actorName, categoryLabel, isFormerModerator, type Person } from './auditPeople';
import { categoryIcon } from './auditCategoryIcon';
import { ClButton } from '../../cl';
import { t, tx } from '../../../i18n';

interface Props {
    item: AuditItem;
    people: Map<string, Person>;
    token: string | null;
    now: Date;
    perms: bigint;
    isOwner: boolean;
    /** Narrow the list ("Everything by Kenji"). */
    onPivot: (p: { actor?: string; member?: string; categories?: string[]; q?: string }) => void;
    /** Open a case in Moderation -> Cases. Absent: a case number only pivots the log (search by number). */
    onOpenCase?: (caseNumber: number) => void;
    onUndo: (offer: UndoOffer, entry: AuditRow) => void;
    onCopyId: (id: string) => void;
    onClose: () => void;
}

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
    <div className="aud-kv"><div className="aud-k">{label}</div><div className="aud-v">{children}</div></div>
);

/**
 * The detail panel (SPEC 4.5): the sentence, reason, a safe-undo offer, when / who / about / where, a
 * Setting / Before / After table, linked case numbers, one-click pivots, and the deletion date. A burst lists
 * every entry it folded. The log never holds message text or IP addresses, and the footer says so.
 */
export const AuditDetailPanel: React.FC<Props> = ({ item, people, token, now, perms, isOwner, onPivot, onOpenCase, onUndo, onCopyId, onClose }) => {
    const entry = item.kind === 'row' ? item.entry : item.entries[0];
    const burst = item.kind === 'burst' ? item.entries : null;
    const d = useMemo(() => describeAuditEntry(entry), [entry]);
    const sentence = burst ? `${actorName(entry)} ${burstPhrase(burst)}` : d.sentence;
    const offer = burst ? null : undoOffer(entry, perms, isOwner, now);
    const diff = burst ? [] : diffRows(entry);
    const refs = burst ? [] : linkedRefs(entry);
    const when = new Date(entry.created_at);
    const reason = reasonOf(entry);
    const actor = entry.actor_user_id ? people.get(entry.actor_user_id) : undefined;
    const aboutName = entry.target_username;
    const details = d.details.filter(x => !x.startsWith('Reason:'));
    const day = (x: Date) => formatDateTime(x, undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
    return (
        <aside className="aud-detail" aria-label={t('Entry details')} data-testid="audit-detail">
            <header className="aud-d-head">
                <AuditTag>{categoryIcon(entry.action)} {categoryLabel(entry.action)}</AuditTag>
                <span className="aud-d-spacer" />
                <button type="button" className="mk-iconbtn" aria-label={t('Copy entry ID')} title={t('Copy entry ID')} onClick={() => onCopyId(entry.id)}><Copy size={15} /></button>
                <button type="button" className="mk-iconbtn" aria-label={t('Close details')} title={t('Close (Esc)')} onClick={onClose}><X size={15} /></button>
            </header>
            <div className="aud-d-scroll">
                <div className="aud-d-sentence"><SentenceView sentence={sentence} entities={entitiesOf(entry)} people={people} words={[]} large /></div>
                {reason && <Row label={t('Reason')}><span className="aud-d-reason">{reason}</span></Row>}
                {offer && (
                    <div className="aud-undo" data-testid="audit-undo">
                        <Undo2 size={16} aria-hidden="true" />
                        <div className="aud-undo-text"><strong>{t('This can be undone.')}</strong> {undoExplanation(offer)}</div>
                        <ClButton variant="ghost" size="sm" onClick={() => onUndo(offer, entry)}>{offer.label}</ClButton>
                    </div>
                )}
                <Row label={t('When')}>
                    <span>{day(when)}</span>
                    <span className="aud-faint">{agoPhrase(when, now)}</span>
                </Row>
                <Row label={t('Done by')}>
                    <span className="aud-who">
                        <ActorAvatar entry={entry} people={people} token={token} size={22} />
                        <b>{actorName(entry)}</b>
                        {entry.automated && <span className="aud-faint">{t('Automated')}</span>}
                        {isFormerModerator(entry) && <span className="aud-faint">{t('Account deleted')}</span>}
                        {actor?.roleName && <span className="aud-faint">{actor.roleName}</span>}
                    </span>
                </Row>
                {aboutName && <Row label={t('About')}><b>{aboutName}</b></Row>}
                {entry.target_channel_name && <Row label={t('Channel')}><b>#{entry.target_channel_name}</b></Row>}
                {entry.target_role_name && <Row label={t('Role')}><b>{entry.target_role_name}</b></Row>}
                {diff.length > 0 && (
                    <section aria-label={t('What changed')}>
                        <div className="aud-d-h">{t('What changed')}</div>
                        <table className="aud-diff">
                            <thead><tr><th scope="col">{t('Setting')}</th><th scope="col">{t('Before')}</th><th scope="col">{t('After')}</th></tr></thead>
                            <tbody>{diff.map((r, i) => <tr key={i}><th scope="row">{r.label}</th><td className="is-before">{r.before}</td><td className="is-after">{r.after}</td></tr>)}</tbody>
                        </table>
                    </section>
                )}
                {details.length > 0 && !burst && (
                    <section aria-label={t('Details')}><div className="aud-d-h">{t('Details')}</div><ul className="aud-bullets">{details.map((x, i) => <li key={i}>{x}</li>)}</ul></section>
                )}
                {burst && (
                    <section aria-label={t('All entries')}>
                        <div className="aud-d-h">{t('All {count} entries', { count: burst.length })}</div>
                        <ul className="aud-bullets aud-all">{burst.map(e => (
                            <li key={e.id}><time>{formatDateTime(new Date(e.created_at), undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</time> {describeAuditEntry(e).sentence}</li>
                        ))}</ul>
                    </section>
                )}
                {refs.length > 0 && (
                    <section aria-label={t('Linked')}>
                        <div className="aud-d-h">{t('Linked')}</div>
                        <div className="aud-pivots">{refs.map(r => <button key={r.label} type="button" className="mk-pill" onClick={() => (r.kind === 'case' && r.n !== undefined && onOpenCase ? onOpenCase(r.n) : onPivot({ q: r.q }))}>{r.label}</button>)}</div>
                    </section>
                )}
                <section aria-label={t('Show more like this')}>
                    <div className="aud-d-h">{t('Show more like this')}</div>
                    <div className="aud-pivots">
                        {entry.actor_user_id && <button type="button" className="mk-pill" onClick={() => onPivot({ actor: `u:${entry.actor_user_id}` })}>{t('Everything by {actorName}', { actorName: actorName(entry) })}</button>}
                        {!entry.actor_user_id && entry.actor_label && <button type="button" className="mk-pill" onClick={() => onPivot({ actor: `l:${entry.actor_label}` })}>{t('Everything by {actorName}', { actorName: actorName(entry) })}</button>}
                        {entry.target_user_id && aboutName && <button type="button" className="mk-pill" onClick={() => onPivot({ member: entry.target_user_id! })}>{t('Everything about {aboutName}', { aboutName })}</button>}
                        <button type="button" className="mk-pill" onClick={() => onPivot({ categories: [auditCategoryOf(entry.action)] })}>{t('Only {categoryLabel}', { categoryLabel: categoryLabel(entry.action) })}</button>
                    </div>
                </section>
            </div>
            <footer className="aud-d-foot">
                {tx('Entry <span>{id}…</span> · deleted automatically on {dateTime}. The log never holds message text or IP addresses.', { id: entry.id.slice(0, 8), dateTime: formatDateTime(deletionDate(when), undefined, { day: 'numeric', month: 'short', year: 'numeric' }) }, { span: (chunks) => <span className="mono">{chunks}</span> })}</footer>
        </aside>
    );
};
