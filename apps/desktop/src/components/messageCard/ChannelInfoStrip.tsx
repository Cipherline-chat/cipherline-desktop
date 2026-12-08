import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Pin } from 'lucide-react';
import { Permissions, hasPermission } from '@cipherline/shared';
import { ClButton, ClConfirm } from '../cl';
import { useToast } from '../../contexts/ToastContext';
import { listInfoCards, loadInfoCardContent, removeInfoCard, stripTitle } from '../../utils/infoCards';
import { InfoCardView } from './InfoCardView';
import '../../styles/mod-messages.css';
import * as i18n from '../../i18n';

type Phase =
    | { s: 'none' }
    | { s: 'loading'; position: 'top' | 'bottom' }
    | { s: 'ready'; position: 'top' | 'bottom'; content: unknown; messageId: string }
    | { s: 'error'; position: 'top' | 'bottom'; gone: boolean };

const collapsedChannels = new Set<string>();

/**
 * The channel's pinned info card, as a collapsible strip above (or below) the messages, per the position a moderator chose. Everyone who can see the
 * channel sees it; managers also get "Unpin info card". It reads the pinned message like any other (fetched by id, decrypted on this device), reuses
 * an already-loaded copy when the message is on screen, and draws it with the same safe renderer as the chat. Nothing is shown when there is no card.
 */
export const ChannelInfoStrip: React.FC<{
    serverId: string; channelId: string; token: string | null; myUserId: string | null; messages?: ReadonlyArray<{ id?: string; content?: unknown }>; perms?: bigint;
}> = ({ serverId, channelId, token, messages, perms }) => {
    const toast = useToast();
    const [phase, setPhase] = useState<Phase>({ s: 'none' });
    const [open, setOpen] = useState(() => !collapsedChannels.has(channelId));
    const [confirm, setConfirm] = useState(false);
    const [busy, setBusy] = useState(false);
    const [tick, setTick] = useState(0);
    const canManage = perms !== undefined && (hasPermission(perms, Permissions.ADMINISTRATOR) || hasPermission(perms, Permissions.MANAGE_SERVER));

    // eslint-disable-next-line react-hooks/set-state-in-effect -- the open state is per channel and remembered for the session
    useEffect(() => { setOpen(!collapsedChannels.has(channelId)); }, [channelId]);

    const loadedCopy = useCallback((id: string): unknown => messages?.find(m => m.id === id && (m.content as { type?: string } | undefined)?.type === 'card')?.content, [messages]);

    useEffect(() => {
        if (!token) return undefined;
        let live = true;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- a new channel starts from nothing
        setPhase({ s: 'none' });
        (async () => {
            try {
                const list = await listInfoCards(serverId, token, { force: tick > 0 });
                const ref = list.cards.find(c => c.channel_id === channelId);
                if (!ref || !live) return;
                const have = loadedCopy(ref.message_id);
                if (have) { setPhase({ s: 'ready', position: ref.position, content: have, messageId: ref.message_id }); return; }
                setPhase({ s: 'loading', position: ref.position });
                const r = await loadInfoCardContent(channelId, ref.message_id, token);
                if (!live) return;
                if (r.kind === 'ok') setPhase({ s: 'ready', position: ref.position, content: r.content, messageId: ref.message_id });
                else setPhase({ s: 'error', position: ref.position, gone: r.kind === 'gone' || r.kind === 'not_a_card' });
            } catch {
                // The list itself failed: say nothing for members (a strip that is only an error is noise); a retry happens on the next channel switch.
                if (live) setPhase({ s: 'none' });
            }
        })();
        return () => { live = false; };
        // `loadedCopy` is deliberately not a dependency: re-running on every new message would refetch the list.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [serverId, channelId, token, tick]);

    const toggle = () => setOpen(o => { const n = !o; if (n) collapsedChannels.delete(channelId); else collapsedChannels.add(channelId); return n; });

    const unpin = async () => {
        if (!token || busy) return;
        setBusy(true);
        try { await removeInfoCard(serverId, channelId, token); setPhase({ s: 'none' }); setConfirm(false); toast.push({ kind: 'success', message: i18n.t('Info card unpinned. The message stays in the channel.') }); }
        catch { toast.push({ kind: 'error', message: i18n.t('Could not unpin the info card. Check your connection and try again.') }); }
        finally { setBusy(false); }
    };

    if (phase.s === 'none') return null;
    if (phase.s === 'error' && phase.gone && !canManage) return null;
    const position = phase.position;
    const title = phase.s === 'ready' ? stripTitle(phase.content) : i18n.t('Pinned card');
    const bodyId = `cis-body-${channelId}`;

    return (
        <section className="cis" data-position={position} style={position === 'bottom' ? { order: 99 } : undefined} aria-label={i18n.t('Pinned info card')} data-testid="channel-info-strip">
            <button type="button" className="cis-toggle" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
                <Pin size={13} aria-hidden="true" />
                <span className="cis-title">{title}</span>
                <ChevronDown size={14} aria-hidden="true" className="cis-chev" data-open={open} />
            </button>
            {open && (
                <div className="cis-body" id={bodyId}>
                    {phase.s === 'loading' && <div className="cis-skel" role="status" aria-label={i18n.t('Loading the pinned card')} data-testid="cis-loading" />}
                    {phase.s === 'ready' && <InfoCardView content={phase.content} testId="cis-card" server={{ serverId, token }} />}
                    {phase.s === 'error' && (
                        <p className="cis-note" role="status" data-testid="cis-error">
                            {(phase.gone ? i18n.t('The message this card was pinned from is gone.') : i18n.t('This card could not be opened on this device yet.'))}
                            {!phase.gone && <> <button type="button" className="cis-link" onClick={() => setTick(t => t + 1)}>{i18n.t('Try again')}</button></>}
                        </p>
                    )}
                    {canManage && (
                        <div className="cis-actions"><ClButton size="sm" variant="ghost" onClick={() => setConfirm(true)}>{i18n.t('Unpin info card')}</ClButton></div>
                    )}
                </div>
            )}
            <ClConfirm open={confirm} onClose={() => setConfirm(false)} onConfirm={() => void unpin()} title={i18n.t('Unpin the info card?')} message={i18n.t('The card stops showing in this channel. The message itself stays where it was posted.')} confirmLabel={i18n.t('Unpin')} />
        </section>
    );
};

export default ChannelInfoStrip;
