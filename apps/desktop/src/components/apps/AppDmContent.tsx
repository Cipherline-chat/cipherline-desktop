/**
 * The body of a bot DM message that is more than words (embeds, pictures, components), or one that is still sending,
 * failed, or could not be checked. ChatPane draws it inside the ordinary message row.
 */
import React, { useState } from 'react';
import { Loader2, RotateCcw, ShieldAlert } from 'lucide-react';
import { appDmThread, discardFailed, renderDmBody, sendAppDm } from '../../utils/apps/appDms';
import { chooseOptions, pressButton, type RowCtx } from './appActions';
import { appDmErrorText } from '../../utils/apps/appDmChat';
import { usePickerDirectory } from './useApps';
import { AppMessageBody } from './AppMessageBody';
import { MessageCard } from '../messageCard/MessageCard';
import { normalizeCardStyle } from '@cipherline/shared';
import { cardModeFor, resolveCard, type CardRenderContext } from '../../utils/cardStyle/cardStyleReact';
import { t } from '../../i18n';
import './apps.css';

export const AppDmContent: React.FC<{ appId: string; messageId: string; state: string; cardCtx: CardRenderContext; plain?: boolean }> = ({ appId, messageId, cardCtx, plain = false }) => {
    const [busyId, setBusyId] = useState<string | null>(null);
    const th = appDmThread(appId);
    const directory = usePickerDirectory(th?.dmId);
    const m = th?.messages.find((x) => x.id === messageId);
    if (!th || !m) return null;
    const body = !m.mine && m.state === 'ok' ? renderDmBody(m) : null;
    const card = body?.cardStyle ? resolveCard(normalizeCardStyle(body.cardStyle), cardModeFor(cardCtx, plain)) : null;
    // A bot DM has no server: a press goes to the bot alone, named by this DM and this message.
    const ctx: RowCtx | null = th.dmId ? { serverId: null, channelId: th.dmId, appId, appName: th.name, messageId } : null;
    const run = async (id: string | null, f: () => Promise<void>) => {
        setBusyId(id);
        try { await f(); } finally { setBusyId(null); }
    };
    return (
        <div className="app-dm-content" data-state={m.state}>
            {m.state === 'unreadable' ? (
                <div className="app-failed"><ShieldAlert size={14} aria-hidden="true" />{m.error === 'NOT_KEPT'
                    ? t('You sent this from this device before it kept a copy.')
                    : t('This message could not be checked, so it is not shown.')}</div>
            ) : body ? (
                <MessageCard resolved={card}>
                    <AppMessageBody
                        body={body}
                        handlers={{
                            busyId,
                            directory,
                            disabledReason: th.blocked ? t('You blocked {bot}. It can not message you, and you can not message it.', { bot: th.name }) : null,
                            onButton: ctx ? (b) => void run(b.customId, () => pressButton(ctx, b)) : undefined,
                            onSelect: ctx ? (s, v) => void run(s.customId, () => chooseOptions(ctx, s, v, directory)) : undefined,
                        }}
                    />
                </MessageCard>
            ) : (
                <div className="app-text">{m.text}</div>
            )}
            {m.state === 'sending' && <div className="app-note"><Loader2 size={11} className="app-spin" aria-hidden="true" /> {t('Sending…')}</div>}
            {m.state === 'failed' && (
                <div className="app-dm-failed">
                    <span>{appDmErrorText(m.error, th.name)}</span>
                    <button type="button" className="app-plain-toggle" onClick={() => { discardFailed(appId, m.id); if (m.text) void sendAppDm(appId, m.text); }}><RotateCcw size={11} aria-hidden="true" /> {t('Try again')}</button>
                    <button type="button" className="app-plain-toggle" onClick={() => discardFailed(appId, m.id)}>{t('Discard')}</button>
                </div>
            )}
        </div>
    );
};
