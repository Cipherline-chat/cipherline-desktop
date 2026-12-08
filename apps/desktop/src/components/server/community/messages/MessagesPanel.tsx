import React, { useCallback, useEffect, useState } from 'react';
import { FileText, Pencil, Plus, Trash2 } from 'lucide-react';
import { ClButton, ClConfirm, ClSegment } from '../../../cl';
import { useToast } from '../../../../contexts/ToastContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { secureLocalStore } from '../../../../utils/secureLocalStore';
import { blankCard, type CardDraft } from '../../../messageCard/infoCardModel';
import { KitNote } from '../../kit/ModKit';
import type { ChannelLite, RoleLite } from '../automationsModel';
import { canManageAutomationsClient } from '../automationsModel';
import type { ServerRef } from '../communityParts';
import { CardBuilder } from './CardBuilder';
import { ScheduledList } from './ScheduledList';
import { takeCardDraft } from './cardHandoff';
import { CARD_STARTERS, POSTS_AS_YOU, draftsKey, parseSaved, removeSaved, serializeSaved, upsertSaved, type SavedCard } from './messagesModel';
import '../../../../styles/mod-kit.css';
import '../../../../styles/mod-community.css';
import '../../../../styles/mod-build3b.css';
import '../../../../styles/mod-messages.css';
import { t } from '../../../../i18n';

export interface MessagesPanelProps {
    server: ServerRef; token: string | null; userId: string | null; myPermissions: bigint; roles: RoleLite[]; channels: ChannelLite[];
}

type Tab = 'cards' | 'scheduled';
type Phase = 'loading' | 'ready' | 'error';
type Editing = { card: SavedCard | null; start: CardDraft } | null;

/**
 * Automations -> Messages: build a card (title, text, accent colour, link buttons), keep it as a draft on this device, post it now, schedule it (once or
 * repeating) or pin it as a channel's info card. The Scheduled tab lists what is queued. Everything is written and encrypted on this device; the server
 * only ever holds the encrypted message.
 */
export const MessagesPanel: React.FC<MessagesPanelProps> = ({ server, token, userId, myPermissions, channels }) => {
    const toast = useToast();
    const { deviceId } = useAuth();
    const [tab, setTab] = useState<Tab>('cards');
    const [phase, setPhase] = useState<Phase>('loading');
    const [saved, setSaved] = useState<SavedCard[]>([]);
    // A card handed over from another page (Rules & filters -> "Post the rules as a card") opens the builder with it, once.
    const [editing, setEditing] = useState<Editing>(() => { const d = takeCardDraft(server.server_id); return d ? { card: null, start: d } : null; });
    const [del, setDel] = useState<SavedCard | null>(null);
    const canManage = canManageAutomationsClient(myPermissions);

    const load = useCallback(async () => {
        if (!userId) return;
        try {
            await secureLocalStore.whenAccountReady();
            if (secureLocalStore.isLocked()) { setPhase('error'); return; }
            setSaved(parseSaved(secureLocalStore.getItem(draftsKey(userId))));
            setPhase('ready');
        } catch { setPhase('error'); }
    }, [userId]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / account change
    useEffect(() => { void load(); }, [load]);

    const persist = (next: SavedCard[]): boolean => {
        if (!userId) return false;
        try { secureLocalStore.setItem(draftsKey(userId), serializeSaved(next)); setSaved(next); return true; }
        catch { toast.push({ kind: 'error', message: t('Could not save on this device. Its storage may be locked.') }); return false; }
    };
    const onSave = (card: SavedCard): boolean => {
        const r = upsertSaved(saved, card);
        if (r.full) { toast.push({ kind: 'error', message: t('You have the most saved cards you can keep. Delete one first.') }); return false; }
        return persist(r.list);
    };

    if (!userId || !token) return <div className="mcm-state" role="status" data-testid="messages-panel"><p>{t('Sign in to build messages.')}</p></div>;

    if (editing) {
        return (
            <div data-testid="messages-panel">
                <CardBuilder key={editing.card?.id ?? 'new'} server={server} token={token} userId={userId} channels={channels} initial={editing.card} startDraft={editing.start}
                    onSave={onSave} onClose={() => setEditing(null)} onScheduled={() => { setEditing(null); setTab('scheduled'); }} />
            </div>
        );
    }

    return (
        <div className="mmsg" data-testid="messages-panel">
            <div className="mmsg-head">
                <ClSegment<Tab> options={[{ value: 'cards', label: t('Cards') }, { value: 'scheduled', label: t('Scheduled') }]} value={tab} onChange={setTab} />
                {tab === 'cards' && <ClButton size="sm" variant="primary" onClick={() => setEditing({ card: null, start: blankCard() })}><Plus size={14} aria-hidden="true" /> {' '}{t('New card')}</ClButton>}
            </div>

            {tab === 'scheduled' ? (
                <ScheduledList server={server} token={token} userId={userId} deviceId={deviceId} channels={channels} canManage={canManage} />
            ) : phase === 'loading' ? (
                <ul className="mcm-skel" aria-hidden="true" data-testid="messages-skeleton">{[0, 1].map(i => <li key={i}><span className="mcm-skel-a" /><span className="mcm-skel-b" /></li>)}</ul>
            ) : phase === 'error' ? (
                <div className="mcm-state" role="alert" data-testid="messages-error"><p>{t('Saved cards cannot be opened right now.')}</p><span>{t('This device\'s storage is locked or unreadable. Unlock it, then try again. You can still build a new card.')}</span>
                    <ClButton size="sm" variant="ghost" onClick={() => { setPhase('loading'); void load(); }}>{t('Try again')}</ClButton></div>
            ) : (
                <>
                    <KitNote>{t('{POSTS_AS_YOU} Saved cards stay on this device (and in your encrypted backup).', { POSTS_AS_YOU })}</KitNote>
                    {saved.length === 0 ? (
                        <div className="mcm-state" role="status" data-testid="messages-empty"><FileText size={22} aria-hidden="true" /><p>{t('No saved cards yet')}</p><span>{t('A card is a message with a title, some text and link buttons. Start from one of these, or from nothing.')}</span>
                            <div className="mcb-starters" role="group" aria-label={t('Starters')}>
                                {CARD_STARTERS.map(s => <button key={s.id} type="button" className="mcb-chip" title={s.blurb} data-testid={`messages-starter-${s.id}`} onClick={() => setEditing({ card: null, start: s.draft() })}>{s.title}</button>)}
                            </div>
                        </div>
                    ) : (
                        <ul className="mmsg-rows" aria-label={t('Saved cards')} data-testid="messages-saved">
                            {saved.map(c => (
                                <li key={c.id} className="mmsg-row" data-testid="messages-saved-row">
                                    <div className="mmsg-row-main">
                                        <span className="mmsg-row-title">{c.name}</span>
                                        <span className="mmsg-row-sub">{c.draft.title.trim() || t('No title')}{c.draft.buttons.length ? ` - ${c.draft.buttons.length} button${c.draft.buttons.length === 1 ? '' : 's'}` : ''}</span>
                                    </div>
                                    <div className="mmsg-row-actions">
                                        <ClButton size="sm" variant="ghost" onClick={() => setEditing({ card: c, start: c.draft })}><Pencil size={14} aria-hidden="true" /> {' '}{t('Open')}</ClButton>
                                        <button type="button" className="mk-iconbtn" aria-label={t('Delete {cName}', { cName: c.name })} onClick={() => setDel(c)}><Trash2 size={15} /></button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            )}
            <ClConfirm open={del !== null} onClose={() => setDel(null)} danger title={t('Delete this saved card?')} message={t('Only the draft on this device is deleted. Messages already posted or scheduled are not affected.')}
                confirmLabel={t('Delete')} onConfirm={() => { if (del) persist(removeSaved(saved, del.id)); setDel(null); }} />
        </div>
    );
};

export default MessagesPanel;
