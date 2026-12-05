import { ArrowLeft, Ban, History, LogOut, Search, Trash2, UserCheck } from 'lucide-react';
import { useModHistory } from '../server/moderate/useModHistory';
import type { MemberFacts, RaidMessage, Similar, Standout } from './raidSignals';
import { AGE_LABEL } from './raidSignals';
import { PersonBadges } from './RaidPanels';
import { ago, clock, displayText, plural } from './raidFormat';

/**
 * Why an account stands out (age, join wave, identical text, ghost pings, kicks), what it posted this session, its
 * moderation history (the existing cases API), and the actions. Opened by a plain click on anyone in the view.
 */
export function RaidUserCard({ serverId, token, userId, name, facts, now, reasons, messages, similar, selectable, selected, isModerator, channelName,
    onBack, onToggle, onBan, onKick, onDelete, onFindSimilar, onOpenHistory }: {
    serverId: string;
    token: string | null;
    userId: string;
    name: string;
    facts: MemberFacts | undefined;
    now: number;
    reasons: Standout[];
    messages: RaidMessage[];
    similar: Similar[] | null;
    selectable: boolean;
    selected: boolean;
    isModerator: boolean;
    channelName: (id: string) => string;
    onBack: () => void;
    onToggle: () => void;
    onBan: () => void;
    onKick: () => void;
    onDelete: () => void;
    onFindSimilar: () => void;
    onOpenHistory?: () => void;
}) {
    const hist = useModHistory(serverId, userId, token);
    return (
        <section className="rv-card" aria-label={`About ${name}`} data-testid="rv-user-card">
            <div className="rv-card-head">
                <button type="button" className="rv-x" onClick={onBack} aria-label="Back"><ArrowLeft size={16} /></button>
                <h3 className="rv-card-name" title={name}>{name}</h3>
                {isModerator && <span className="rv-badge is-mod">MOD</span>}
            </div>
            <div className="rv-panel">
                <div className="rv-group-meta" style={{ marginBottom: 8 }}>
                    <PersonBadges f={facts} now={now} />
                    <span className="rv-sub">{facts?.age ? `Account: ${AGE_LABEL[facts.age].toLowerCase()}` : 'Account: 30 days or more'}{facts?.joinedAt ? ` · joined ${ago(now - facts.joinedAt)} ago` : ''}</span>
                </div>
                <div className="rv-ph"><h3>Why this account stands out</h3></div>
                {reasons.length === 0 ? <p className="rv-empty">Nothing unusual.</p> : (
                    <ul className="rv-why">{reasons.map(r => <li key={r.key} className={r.strong ? 'is-strong' : ''}>{r.label}</li>)}</ul>
                )}
            </div>
            <div className="rv-panel">
                {!selectable && <p className="rv-help">{isModerator ? 'Moderators and the owner cannot be selected or actioned here.' : 'This account cannot be selected (already banned, or it is you).'}</p>}
                <div className="rv-card-actions">
                    <button type="button" className={`rv-btn is-sm${selected ? ' is-on' : ''}`} disabled={!selectable} aria-pressed={selected} onClick={onToggle}><UserCheck size={12} /> {selected ? 'Selected' : 'Select'}</button>
                    <button type="button" className="rv-btn is-sm is-danger" disabled={!selectable} onClick={onBan}><Ban size={12} /> Ban</button>
                    <button type="button" className="rv-btn is-sm" disabled={!selectable} onClick={onKick}><LogOut size={12} /> Kick</button>
                    <button type="button" className="rv-btn is-sm" disabled={!selectable || messages.filter(m => !m.deletedAt).length === 0} onClick={onDelete}><Trash2 size={12} /> Delete {messages.filter(m => !m.deletedAt).length}</button>
                    <button type="button" className="rv-btn is-sm" onClick={onFindSimilar}><Search size={12} /> Find similar</button>
                </div>
                {similar && (
                    <p className="rv-help" style={{ marginTop: 8, marginBottom: 0 }} role="status">
                        {similar.length === 0 ? 'No similar accounts found.' : `${plural(similar.length, 'similar account')} added to the selection (same join wave, created around the same time, or same text).`}
                    </p>
                )}
            </div>
            <div className="rv-panel">
                <div className="rv-ph"><h3>This session</h3><span className="rv-n">{messages.length}</span></div>
                {messages.length === 0 ? <p className="rv-empty">No messages seen.</p> : (
                    <ul className="rv-list">
                        {messages.slice(-12).reverse().map(m => (
                            <li key={m.id} className={`rv-msg${m.deletedAt ? ' is-deleted' : ''}`} style={{ cursor: 'default' }}>
                                <span className="rv-msg-time">{clock(m.ts)}</span>
                                <span className="rv-msg-who"><span className="rv-msg-ch">#{channelName(m.channelId)}</span>{m.ghostPing && <span className="rv-badge is-kick">GHOST PING</span>}</span>
                                <span className="rv-msg-text">{displayText(m.text) || <span className="rv-msg-note">{m.note ?? 'No text'}</span>}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            <div className="rv-panel">
                <div className="rv-ph"><h3>Mod history</h3>{onOpenHistory && <button type="button" className="rv-btn is-sm" onClick={onOpenHistory}><History size={12} /> Full history</button>}</div>
                {hist.phase === 'loading' && <p className="rv-empty">Loading…</p>}
                {hist.phase === 'unavailable' && <p className="rv-empty">{hist.unavailable === 'pending' ? 'Cases are not set up on this server yet.' : 'You cannot see cases here.'}</p>}
                {hist.phase === 'error' && <p className="rv-empty">Could not load the history.</p>}
                {hist.phase === 'ready' && (hist.items.length === 0 ? <p className="rv-empty">No moderation history.</p> : (
                    <ul className="rv-hist">
                        {hist.items.slice(0, 6).map(h => <li key={h.id}><span>{h.label}</span>{h.reason && <span className="rv-sub" style={{ marginLeft: 0 }}>· {h.reason}</span>}<span className="rv-sub">{ago(now - Date.parse(h.at))} ago</span></li>)}
                    </ul>
                ))}
            </div>
        </section>
    );
}
