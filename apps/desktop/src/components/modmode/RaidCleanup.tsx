import { useMemo, useState } from 'react';
import { EyeOff, Trash2 } from 'lucide-react';
import {
    filterSelectable, isNewAccount, matchPhrase, PHRASE_WINDOWS_MIN,
    type CopyPasteGroup, type MemberFacts, type RaidMessage, type SelectCtx, type WatchedWave,
} from './raidSignals';
import { PersonBadges, PersonRow, type PersonActions } from './RaidPanels';
import { ago, displayText, plural } from './raidFormat';
import { t } from '../../i18n';

// ── Copy-paste groups ────────────────────────────────────────────────────────

export function CopyPasteGroups({ groups, now, act, selCtx, onSelect, onRemoveAndBan, onHide }: {
    groups: readonly CopyPasteGroup[];
    now: number;
    act: PersonActions;
    selCtx: SelectCtx;
    onSelect: (ids: string[]) => void;
    onRemoveAndBan: (g: CopyPasteGroup, ids: string[]) => void;
    onHide: (key: string) => void;
}) {
    return (
        <section className="rv-panel" aria-labelledby="rv-cp-h" data-testid="rv-copy-paste">
            <div className="rv-ph"><h3 id="rv-cp-h">{t('Copy-paste groups')}</h3><span className="rv-n">{groups.length}</span></div>
            <p className="rv-help">{t('Accounts posting the same text (ignoring case, spacing, punctuation and invisible characters) in the last 5 minutes. Worked out on this device.')}</p>
            {groups.length === 0 ? <p className="rv-empty">{t('No repeated text.')}</p> : groups.slice(0, 12).map(g => {
                const sel = filterSelectable(g.userIds, selCtx);
                const excluded = g.userIds.length - sel.length;
                return (
                    <div key={g.key} className="rv-group" data-testid="rv-cp-group">
                        <p className="rv-group-text">“{displayText(g.sample) || g.key}”</p>
                        <div className="rv-group-meta">
                            <span className="rv-badge is-kick">{plural(g.userIds.length, 'account')}</span>
                            <span className="rv-sub">{t('{count} · last {ago} ago', { count: plural(g.messageIds.length, 'message'), ago: ago(now - g.lastTs) })}</span>
                            {excluded > 0 && <span className="rv-sub" title={t('Moderators, the owner and banned accounts are never selected')}>{t('{excluded} not selectable', { excluded })}</span>}
                        </div>
                        <ul className="rv-list" style={{ margin: '6px 0' }}>
                            {g.userIds.slice(0, 6).map(id => <PersonRow key={id} id={id} order={g.userIds} act={act} />)}
                            {g.userIds.length > 6 && <li className="rv-sub" style={{ padding: '2px 6px' }}>{t('and')}{' '}{g.userIds.length - 6} {' '}{t('more')}</li>}
                        </ul>
                        <div className="rv-group-meta">
                            <button type="button" className="rv-btn is-sm" disabled={sel.length === 0} onClick={() => onSelect(sel)}>{t('Select {count}', { count: sel.length })}</button>
                            <button type="button" className="rv-btn is-sm is-danger" disabled={sel.length === 0} onClick={() => onRemoveAndBan(g, sel)}><Trash2 size={12} /> {' '}{t('Remove all and ban')}</button>
                            <button type="button" className="rv-btn is-sm" onClick={() => onHide(g.key)} title={t('Not spam: hide this group for the session')}><EyeOff size={12} /> {' '}{t('Not spam')}</button>
                        </div>
                    </div>
                );
            })}
        </section>
    );
}

// ── Ban by phrase ────────────────────────────────────────────────────────────

export function BanByPhrase({ messages, now, facts, act, selCtx, onBan }: {
    messages: readonly RaidMessage[];
    now: number;
    facts: ReadonlyMap<string, MemberFacts>;
    act: PersonActions;
    selCtx: SelectCtx;
    onBan: (ids: string[]) => void;
}) {
    const [phrase, setPhrase] = useState('');
    const [win, setWin] = useState<number>(15);
    const result = useMemo(() => (phrase.trim() ? matchPhrase(messages, phrase, now, win) : null), [messages, phrase, now, win]);
    const hits = useMemo(() => (result && !('error' in result) ? result : []), [result]);
    const selectable = useMemo(() => hits.filter(h => filterSelectable([h.userId], selCtx).length === 1), [hits, selCtx]);
    const excludedMods = hits.length - selectable.length;
    // New accounts start ticked; once the moderator ticks or unticks anything, their choice for THIS phrase + window wins.
    const queryKey = `${phrase}\u0000${win}`;
    const [manual, setManual] = useState<{ key: string; set: ReadonlySet<string> } | null>(null);
    const defaults = useMemo(() => new Set(selectable.filter(h => isNewAccount(facts.get(h.userId)?.age)).map(h => h.userId)), [selectable, facts]);
    const checked: ReadonlySet<string> = manual && manual.key === queryKey ? manual.set : defaults;
    const toggle = (id: string) => {
        const s = new Set(checked);
        if (s.has(id)) s.delete(id); else s.add(id);
        setManual({ key: queryKey, set: s });
    };
    const ids = selectable.map(h => h.userId).filter(id => checked.has(id));
    const rowAct: PersonActions = { ...act, isSelected: (id) => checked.has(id), onToggle: toggle, onPersonClick: (id, e, order) => (e.shiftKey ? toggle(id) : act.onPersonClick(id, e, order)) };
    return (
        <section className="rv-panel" aria-labelledby="rv-phrase-h" data-testid="rv-phrase">
            <div className="rv-ph"><h3 id="rv-phrase-h">{t('Ban by phrase')}</h3></div>
            <p className="rv-help">{t('A word, phrase or link (whole words, at least 3 characters) in messages this device saw. New accounts start ticked; moderators are never included.')}</p>
            <div className="rv-field">
                <input className="rv-input" value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder={t('free nitro, discord.gift/…')} aria-label={t('Phrase to find')} data-testid="rv-phrase-input" />
                <span className="rv-seg" role="group" aria-label={t('Look back')}>
                    {PHRASE_WINDOWS_MIN.map(m => <button key={m} type="button" className={win === m ? 'is-on' : ''} aria-pressed={win === m} onClick={() => setWin(m)}>{t('{m} min', { m })}</button>)}
                </span>
            </div>
            {result && 'error' in result && <p className="rv-err" role="alert">{result.error}</p>}
            {result && !('error' in result) && (
                hits.length === 0 ? <p className="rv-empty">{t('No messages in the last {win} minutes match.', { win })}</p> : (
                    <>
                        <ul className="rv-list">
                            {selectable.slice(0, 50).map(h => (
                                <PersonRow key={h.userId} id={h.userId} order={selectable.map(x => x.userId)} act={rowAct}
                                    badges={<PersonBadges f={facts.get(h.userId)} now={now} />} sub={plural(h.messageIds.length, 'match', 'matches')} testId="rv-phrase-hit" />
                            ))}
                        </ul>
                        {excludedMods > 0 && <p className="rv-help" style={{ marginTop: 6 }}>{t('{excludedMods2, plural, one {{excludedMods} (or the owner) also matched and is left out.} other {{excludedMods} (or the owner) also matched and are left out.}}', { excludedMods: plural(excludedMods, 'moderator'), excludedMods2: excludedMods })}</p>}
                        <div className="rv-group-meta" style={{ marginTop: 6 }}>
                            <button type="button" className="rv-btn is-sm is-danger" disabled={ids.length === 0} onClick={() => onBan(ids)} data-testid="rv-phrase-ban">{t('Ban {count} ticked…', { count: ids.length })}</button>
                        </div>
                    </>
                )
            )}
        </section>
    );
}

// ── Watched waves ────────────────────────────────────────────────────────────

export function WatchedWaves({ waves, now, posting, onSelect, onForget }: {
    waves: readonly WatchedWave[];
    now: number;
    posting: ReadonlyMap<string, string[]>;
    onSelect: (ids: string[]) => void;
    onForget: (id: string) => void;
}) {
    return (
        <section className="rv-panel" aria-labelledby="rv-watch-h" data-testid="rv-watched">
            <div className="rv-ph"><h3 id="rv-watch-h">{t('Watched waves')}</h3><span className="rv-n">{waves.length}</span></div>
            <p className="rv-help">{t('Remembered for 30 days on this device only. You are warned when 3 or more of a wave post within 2 minutes.')}</p>
            {waves.length === 0 ? <p className="rv-empty">{t('None. Drag across the joins chart, then “Watch this wave”.')}</p> : waves.map(w => {
                const p = posting.get(w.id);
                return (
                    <div key={w.id} className="rv-group">
                        <div className="rv-group-meta">
                            <b style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{w.label || t('Join wave')}</b>
                            <span className="rv-sub">{t('{count} · {ago} ago', { count: plural(w.userIds.length, 'account'), ago: ago(now - w.createdAt) })}</span>
                        </div>
                        {p && <p className="rv-err" style={{ margin: '6px 0 0' }}>{t('{count} posting together now', { count: plural(p.length, 'account') })}</p>}
                        <div className="rv-group-meta" style={{ marginTop: 6 }}>
                            <button type="button" className="rv-btn is-sm" onClick={() => onSelect(w.userIds)}>{t('Select')}</button>
                            <button type="button" className="rv-btn is-sm" onClick={() => onForget(w.id)}>{t('Forget')}</button>
                        </div>
                    </div>
                );
            })}
        </section>
    );
}
