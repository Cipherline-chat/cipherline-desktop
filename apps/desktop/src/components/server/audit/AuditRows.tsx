import React, { useMemo, useState } from 'react';
import { Bot, ChevronDown, Clock, Filter, Radar, ShieldCheck, Snowflake, Undo2, UserX, Zap } from 'lucide-react';
import { EncryptedAvatar } from '../../EncryptedAvatar';
import { readableNameColor } from '../../../utils/roleColor';
import { formatClock, formatFullDateTime } from '../../../utils/a11y/timeFormat';
import { describeAuditEntry } from '../auditLog';
import { burstPhrase, type AuditItem } from './auditCoalesce';
import { relativeTime, type AuditRow } from './auditModel';
import { entitiesOf, highlight, reasonOf, segmentSentence, type Entity } from './auditSentence';
import { linkedRefs, undoOffer } from './auditDetail';
import { actorName, isFormerModerator, categoryLabel, type Person } from './auditPeople';
import { categoryIcon } from './auditCategoryIcon';
import { t } from '../../../i18n';

const AUTOMATED_ICON: Array<[RegExp, React.ReactNode]> = [
    [/automod|filter/i, <Filter key="f" size={16} />],
    [/raid/i, <Radar key="r" size={16} />],
    [/rogue|moderator protection|anti/i, <ShieldCheck key="s" size={16} />],
    [/automation/i, <Zap key="z" size={16} />],
    [/lockdown|freeze/i, <Snowflake key="sn" size={16} />],
    [/system|cipherline|timer/i, <Clock key="c" size={16} />],
];

/** The actor's avatar: a person's own, a tool icon for an automated actor, a dashed silhouette for a deleted moderator. */
export const ActorAvatar: React.FC<{ entry: AuditRow; people: Map<string, Person>; token: string | null; size?: number }> = ({ entry, people, token, size = 36 }) => {
    const box: React.CSSProperties = { width: size, height: size };
    if (isFormerModerator(entry)) return <span className="aud-av is-former" style={box} title={t('A moderator whose account was deleted')} aria-hidden="true"><UserX size={size * 0.45} /></span>;
    if (!entry.actor_user_id) {
        const icon = AUTOMATED_ICON.find(([re]) => re.test(entry.actor_label ?? ''))?.[1] ?? <Bot size={16} />;
        return <span className="aud-av is-tool" style={box} aria-hidden="true">{icon}</span>;
    }
    const p = people.get(entry.actor_user_id);
    return (
        <span className="aud-av" style={box} aria-hidden="true">
            <EncryptedAvatar attachmentId={p?.avatar ?? undefined} userId={entry.actor_user_id} token={token} className="w-full h-full" fallbackSize={size * 0.55} disableClickProfile />
        </span>
    );
};

const Marked: React.FC<{ text: string; words: string[] }> = ({ text, words }) => (
    <>{highlight(text, words).map((p, i) => (p.hit ? <mark key={i} className="aud-mark">{p.text}</mark> : <React.Fragment key={i}>{p.text}</React.Fragment>))}</>
);

/** The sentence with names tinted, channels/roles bold and search words marked. */
export const SentenceView: React.FC<{ sentence: string; entities: Entity[]; people: Map<string, Person>; words: string[]; reason?: string | null; large?: boolean }> = ({ sentence, entities, people, words, reason, large }) => (
    <span className={`aud-sentence${large ? ' is-large' : ''}`}>
        {segmentSentence(sentence, entities).map((s, i) => {
            if (s.kind === 'plain') return <Marked key={i} text={s.text} words={words} />;
            const color = (s.kind === 'actor' || s.kind === 'member') && s.userId ? readableNameColor(people.get(s.userId)?.color ?? null) : null;
            return <b key={i} className={`aud-ent is-${s.kind}`} style={color ? { color } : undefined}><Marked text={s.text} words={words} /></b>;
        })}
        {reason && <span className="aud-reason">: <Marked text={reason} words={words} /></span>}
    </span>
);

export const AuditTag: React.FC<{ children: React.ReactNode; tone?: 'cat' | 'auto' | 'case' | 'undo' | 'count' }> = ({ children, tone = 'cat' }) => <span className={`aud-tag is-${tone}`}>{children}</span>;

interface RowProps {
    item: AuditItem;
    selected: boolean;
    active: boolean;
    now: Date;
    people: Map<string, Person>;
    token: string | null;
    words: string[];
    perms: bigint;
    isOwner: boolean;
    onSelect: (id: string) => void;
    registerRef: (id: string, el: HTMLElement | null) => void;
}

/** One log row: avatar, sentence, tags, relative time. A burst row expands to its first six entries. */
export const AuditRowView: React.FC<RowProps> = ({ item, selected, active, now, people, token, words, perms, isOwner, onSelect, registerRef }) => {
    const [open, setOpen] = useState(false);
    const first = item.kind === 'row' ? item.entry : item.entries[0];
    const id = item.kind === 'row' ? item.entry.id : item.id;
    const d = useMemo(() => describeAuditEntry(first), [first]);
    const burst = item.kind === 'burst';
    const sentence = burst ? `${actorName(first)} ${burstPhrase(item.entries)}` : d.sentence;
    const ents = useMemo(() => entitiesOf(first), [first]);
    const reason = burst ? null : reasonOf(first);
    const when = new Date(first.created_at);
    const clock = (x: Date) => formatClock(x);
    const refs = burst ? [] : linkedRefs(first);
    const canUndo = !burst && !!undoOffer(first, perms, isOwner, now);
    return (
        <li className="aud-li">
            <div
                role="option"
                aria-selected={selected}
                tabIndex={active ? 0 : -1}
                ref={el => registerRef(id, el)}
                className={`aud-row${selected ? ' is-selected' : ''}`}
                onClick={() => onSelect(id)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(id); } }}
                data-testid="audit-row"
            >
                <ActorAvatar entry={first} people={people} token={token} />
                <div className="aud-body">
                    <SentenceView sentence={sentence} entities={ents} people={people} words={words} reason={reason} />
                    <div className="aud-meta">
                        <AuditTag>{categoryIcon(first.action)} {categoryLabel(first.action)}</AuditTag>
                        {first.automated && <AuditTag tone="auto"><Zap size={11} /> {' '}{t('Automated')}</AuditTag>}
                        {refs.map(r => <AuditTag key={r.label} tone="case">{r.label}</AuditTag>)}
                        {canUndo && <AuditTag tone="undo"><Undo2 size={11} /> {' '}{t('Can be undone')}</AuditTag>}
                        {burst && <AuditTag tone="count">{t('{count} actions', { count: item.entries.length })}</AuditTag>}
                    </div>
                </div>
                <time className="aud-time" dateTime={when.toISOString()} title={formatFullDateTime(when)} aria-label={formatFullDateTime(when)}>
                    {relativeTime(when, now, clock)}
                </time>
            </div>
            {burst && (
                <>
                    <button type="button" className="aud-expand" aria-expanded={open} onClick={() => setOpen(o => !o)}>
                        <ChevronDown size={13} className={open ? 'is-open' : ''} aria-hidden="true" /> {(open ? t('Hide the first {min}', { min: Math.min(6, item.entries.length) }) : t('Show the first {min}', { min: Math.min(6, item.entries.length) }))}
                    </button>
                    {open && (
                        <ul className="aud-sub">
                            {item.entries.slice(0, 6).map(e => (
                                <li key={e.id}><time>{formatClock(new Date(e.created_at), undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</time> {describeAuditEntry(e).sentence}</li>
                            ))}
                        </ul>
                    )}
                </>
            )}
        </li>
    );
};

export const AuditSkeleton: React.FC<{ rows?: number }> = ({ rows = 7 }) => (
    <ul className="aud-skel" aria-hidden="true" data-testid="audit-skeleton">
        {Array.from({ length: rows }, (_, i) => (
            <li key={i}><span className="aud-skel-av" /><span className="aud-skel-lines"><span style={{ width: `${62 + ((i * 13) % 30)}%` }} /><span style={{ width: `${28 + ((i * 7) % 20)}%` }} /></span></li>
        ))}
    </ul>
);
