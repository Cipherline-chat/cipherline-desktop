import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, LayoutTemplate, MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import { ClInput, ClMenu, ClMenuItem, ClToggle } from '../../cl';
import { RULES_MAX, RULE_DETAIL_MAX, RULE_TITLE_MAX } from '../../../utils/safety';
import type { RulesTextItem } from '../../../hooks/useRulesEditor';
import { KitNote, SettingRow } from '../kit/ModKit';
import { moveItem } from './moveItem';
import { t } from '../../../i18n';

function RowMenu({ index, count, onMove, onRemove }: { index: number; count: number; onMove: (to: number) => void; onRemove: () => void }) {
    const [open, setOpen] = useState(false);
    const btn = useRef<HTMLButtonElement>(null);
    return (
        <>
            <button ref={btn} type="button" className="mk-iconbtn" aria-haspopup="menu" aria-expanded={open} aria-label={t('Rule {value} options', { value: index + 1 })} title={t('Options')} onClick={() => setOpen(o => !o)}>
                <MoreHorizontal size={16} aria-hidden="true" />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={btn} align="end" label={t('Rule {value} options', { value: index + 1 })} focusFirst contentWidth={200}>
                <ClMenuItem icon={<ArrowUp size={14} />} disabled={index === 0} onSelect={() => { onMove(index - 1); setOpen(false); }}>{t('Move up')}</ClMenuItem>
                <ClMenuItem icon={<ArrowDown size={14} />} disabled={index === count - 1} onSelect={() => { onMove(index + 1); setOpen(false); }}>{t('Move down')}</ClMenuItem>
                <ClMenuItem icon={<Trash2 size={14} />} danger onSelect={() => { onRemove(); setOpen(false); }}>{t('Remove rule')}</ClMenuItem>
            </ClMenu>
        </>
    );
}

/**
 * The server's rules TEXT (title + optional detail per rule): a numbered, draggable list (drag the grip, or use the row's "..." menu
 * to move it), the "members must accept before they can chat" gate, and a live preview of the sheet a member reads. Rules text is
 * server-readable metadata, like the server description: the screen says so. PRESENTATION ONLY.
 */
export function RulesTextPanel({ items, onChange, gate, onGate, reaccept, onReaccept, dirty, saving, status, onSave, onPostAsCard }: {
    items: RulesTextItem[];
    onChange: (items: RulesTextItem[]) => void;
    gate: boolean;
    onGate: (on: boolean) => void;
    reaccept: boolean;
    onReaccept: (on: boolean) => void;
    dirty: boolean;
    saving: boolean;
    status: 'idle' | 'saving' | 'saved' | 'failed';
    onSave: () => void;
    /** "Post the rules as a card": opens the card builder with these rules, where they can be styled (custom CSS included) and pinned. */
    onPostAsCard?: () => void;
}) {
    const [dragFrom, setDragFrom] = useState<number | null>(null);
    const [dragOver, setDragOver] = useState<number | null>(null);
    const filled = items.filter(r => r.title.trim());
    return (
        <div className="mr-split" data-testid="rules-text-panel">
            <section aria-label={t('Server rules')} className="mr-col">
                <KitNote>{t('Your server’s rules are shown to people before they join, so Cipherline’s servers can read them (like the server name).')}</KitNote>
                {items.length === 0 && (
                    <div className="mr-empty" role="status">
                        <strong>{t('No rules yet')}</strong>
                        <span>{t('Write a few short rules. Members read them before they join, and can be asked to accept them before chatting.')}</span>
                    </div>
                )}
                <ol className="mr-rules">
                    {items.map((r, i) => (
                        <li key={i} className={`mr-rule${dragOver === i && dragFrom !== null && dragFrom !== i ? ' is-over' : ''}`} draggable={dragFrom === i}
                            onDragOver={e => { if (dragFrom !== null) { e.preventDefault(); setDragOver(i); } }}
                            onDrop={e => { e.preventDefault(); if (dragFrom !== null) onChange(moveItem(items, dragFrom, i)); setDragFrom(null); setDragOver(null); }}
                            onDragEnd={() => { setDragFrom(null); setDragOver(null); }}>
                            <span className="mr-rule-grip" aria-hidden="true" title={t('Drag to reorder')} onMouseDown={() => setDragFrom(i)} onMouseUp={() => setDragFrom(null)}><GripVertical size={16} /></span>
                            <span className="mr-rule-n" aria-hidden="true">{i + 1}</span>
                            <div className="mr-rule-fields">
                                <ClInput aria-label={t('Rule {value} title', { value: i + 1 })} placeholder={t('Short rule, like “Be kind”')} value={r.title} maxLength={RULE_TITLE_MAX}
                                    onChange={e => onChange(items.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)))} />
                                <ClInput aria-label={t('Rule {value} detail', { value: i + 1 })} placeholder={t('Optional detail')} value={r.detail ?? ''} maxLength={RULE_DETAIL_MAX}
                                    onChange={e => onChange(items.map((x, k) => (k === i ? { ...x, detail: e.target.value } : x)))} />
                            </div>
                            <RowMenu index={i} count={items.length} onMove={to => onChange(moveItem(items, i, to))} onRemove={() => onChange(items.filter((_, k) => k !== i))} />
                        </li>
                    ))}
                </ol>
                <div className="mr-addrow">
                    <button type="button" className="ms-btn is-sm" disabled={items.length >= RULES_MAX} onClick={() => onChange([...items, { title: '' }])}>
                        <Plus size={14} aria-hidden="true" /> {' '}{t('Add a rule')}</button>
                    <span className="mr-count" aria-live="polite">{t('{count} of {RULES_MAX}', { count: items.length, RULES_MAX })}</span>
                </div>

                <div className="mr-rows">
                    <SettingRow data-testid="rules-gate" label={t('Members accept the rules before chatting')} hint={t('Until they press “I agree” they can read, but not send. The server enforces this.')}>
                        <ClToggle checked={gate} onChange={onGate} aria-label={t('Members must accept the rules before they can chat')} />
                    </SettingRow>
                    {gate && (
                        <SettingRow label={t('Rules changed: ask everyone again')} hint={t('Everyone who already agreed sees the card once more.')}>
                            <ClToggle checked={reaccept} onChange={onReaccept} aria-label={t('Rules changed: ask everyone to accept again')} />
                        </SettingRow>
                    )}
                </div>
                <div className="mr-savebar">
                    <button type="button" className="ms-btn is-primary" disabled={!dirty || saving} onClick={onSave}>{(saving ? t('Saving…') : t('Save rules'))}</button>
                    <span role="status" aria-live="polite" className={`mr-status${status === 'failed' ? ' is-warn' : ''}`}>
                        {status === 'saved' ? t('Saved.') : status === 'failed' ? t('Couldn’t save. Nothing changed. Try again.') : ''}
                    </span>
                </div>
            </section>

            <aside className="mr-col mr-preview" aria-label={t('What a member sees')}>
                <div className="mr-eyebrow">{t('What a member sees')}</div>
                <div className="mr-sheet" data-testid="rules-preview">
                    <div className="mr-sheet-title">{(gate ? t('Read and accept the rules to chat') : t('Server rules'))}</div>
                    {filled.length === 0
                        ? <p className="mr-muted">{t('The moderators haven’t written any rules yet.')}</p>
                        : <ol className="mr-sheet-list">{filled.map((r, i) => <li key={i}><strong>{r.title}</strong>{r.detail?.trim() ? <div className="mr-muted">{r.detail}</div> : null}</li>)}</ol>}
                    {gate && <span className="mr-sheet-btn" aria-hidden="true">{t('I agree')}</span>}
                </div>
                {onPostAsCard && (
                    <div className="mr-card-cta" data-testid="rules-post-as-card">
                        <div className="mr-card-cta-text">
                            <strong>{t('Want them in a channel, with your own look?')}</strong>
                            <span>{t('Post the rules as a card: pick colours, a border and a background, or write CSS. Pin it at the top of #rules.')}</span>
                        </div>
                        <button type="button" className="ms-btn is-sm" disabled={filled.length === 0} onClick={onPostAsCard}><LayoutTemplate size={14} aria-hidden="true" /> {' '}{t('Post the rules as a card…')}</button>
                    </div>
                )}
            </aside>
        </div>
    );
}
