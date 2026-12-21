/**
 * "Post a card" (contract §9.5, owner 2026-12-15: "copy a link or post into any channel"). Drawn by Cipherline outside
 * the frame: a preview of the card, Post in (the text channels of this server the member can view and send in, the
 * app's own chat first), Post, and Copy link. The app only asked for a card; it never learns where it went.
 */
import React, { useMemo, useState, useSyncExternalStore } from 'react';
import { Hash, Link2, Send } from 'lucide-react';
import { ClButton, ClModal, ClSelect, type ClSelectOption } from '../../components/cl';
import { DialogBody, DialogFooter, DialogHeader } from '../../components/dialog/DialogFrame';
import { useToast } from '../../contexts/ToastContext';
import { copyText } from '../../utils/clipboard';
import { mentionsLinks } from '../mentions/host';
import { MiniappCardView } from './MiniappCardView';
import { sendCard } from './sendCard';
import { cardTargets, closeCardDialog, currentCardDialog, subscribeCardDialog, type CardDialog } from './postDialogState';
import { t } from '../../i18n';
import '../ui/miniapps.css';

export const PostCardDialogHost: React.FC = () => {
    const cur = useSyncExternalStore(subscribeCardDialog, currentCardDialog, currentCardDialog);
    if (!cur) return null;
    return <PostCardDialog key={cur.card.title + cur.appChannelId} open={cur} />;
};

const PostCardDialog: React.FC<{ open: CardDialog }> = ({ open }) => {
    const toast = useToast();
    const targets = useMemo(
        () => cardTargets(mentionsLinks()?.channels(open.serverId) ?? [], open.serverId, open.appChannelId, open.appName),
        [open],
    );
    const [where, setWhere] = useState(targets[0].id);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const picked = targets.find(x => x.id === where) ?? targets[0];

    const post = async () => {
        if (busy) return;
        setBusy(true); setError(null);
        try {
            await sendCard(open.serverId, picked.id, { ...open.card, client_msg_id: crypto.randomUUID() });
            closeCardDialog();
            toast.push({ kind: 'success', message: picked.app ? t('Posted in {app}\'s chat', { app: open.appName }) : t('Posted in #{channel}', { channel: picked.name }) });
        } catch {
            setError(t('That did not post. Check your connection and try again.'));
        } finally { setBusy(false); }
    };
    const copy = async () => {
        if (!open.link) return;
        if (await copyText(open.link)) {
            closeCardDialog();
            toast.push({ kind: 'success', message: t('Link copied. Paste it in any chat: people who can use {app} can open it.', { app: open.appName }) });
        } else setError(t('Could not copy — try again.'));
    };

    const options: ClSelectOption<string>[] = targets.map(x => ({
        value: x.id,
        label: <span className="mapp-post-opt"><Hash size={13} aria-hidden="true" /><span className="mapp-post-opt-name">{x.name}</span>{x.app && <span className="mapp-post-opt-note">{t('this app\'s chat')}</span>}</span>,
        triggerLabel: <span className="mapp-post-opt"><Hash size={13} aria-hidden="true" /><span className="mapp-post-opt-name">{x.name}</span></span>,
    }));
    const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

    return (
        <ClModal open onClose={() => { if (!busy) closeCardDialog(); }} width={460} label={t('Share from {app}', { app: open.appName })} cardClassName="dlg-card">
            <DialogHeader icon={<Send size={18} />} title={t('Share from {app}', { app: open.appName })} subtitle={t('{app} does not learn where you post it.', { app: open.appName })} />
            <DialogBody>
                <div className="mapp-post-preview" aria-label={t('Preview')} data-testid="mapp-post-preview">
                    <MiniappCardView content={open.card} serverId={null} />
                </div>
                <div className="mapp-post-where">
                    <label className="mapp-post-label" id="mapp-post-in">{t('Post in')}</label>
                    <ClSelect<string>
                        ariaLabel={t('Post in')} options={options} value={where} onChange={setWhere} disabled={busy}
                        search={targets.length > 8 ? { filter: (opts, q) => opts.filter(o => fold(targets.find(x => x.id === o.value)?.name ?? '').includes(fold(q))), placeholder: t('Search channels') } : undefined}
                    />
                </div>
                {error && <div className="mapp-post-error" role="alert">{error}</div>}
            </DialogBody>
            <DialogFooter hint={open.link ? null : t('This card cannot be shared as a link.')}>
                <ClButton variant="ghost" size="sm" onClick={() => closeCardDialog()} disabled={busy}>{t('Cancel')}</ClButton>
                {open.link && <ClButton variant="ghost" size="sm" onClick={() => void copy()} disabled={busy} className="mapp-post-copy"><Link2 size={14} aria-hidden="true" /> {t('Copy link')}</ClButton>}
                <ClButton size="sm" onClick={() => void post()} loading={busy} disabled={busy} className="mapp-post-send"><Send size={14} aria-hidden="true" /> {t('Post')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
