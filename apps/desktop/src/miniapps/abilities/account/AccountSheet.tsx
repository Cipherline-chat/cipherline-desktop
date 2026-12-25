/**
 * §36: "Share your Steam account with {app}?", drawn by Cipherline, outside the frame. It says who gets what, what
 * other people will see, and holds "Don't show me". With no Steam account linked it starts the usual linking first and
 * comes back. An app cannot put any text of its own in here.
 */
import React, { useCallback, useId, useState, useSyncExternalStore } from 'react';
import { Loader2 } from 'lucide-react';
import { Miniapps } from '@cipherline/shared';
import { ClButton, ClModal, ClToggle } from '../../../components/cl';
import { DialogBody, DialogCallout, DialogFooter, DialogHeader, DialogText } from '../../../components/dialog/DialogFrame';
import { useSteamConnect } from '../../../hooks/useSteamConnect';
import { useBorrowedKeyboard } from '../../bridge/keyboardHandover';
import { AppTile, MiniAppTag } from '../../ui/AppIdentity';
import { accountShownSentence } from '../words';
import { answerAccount, currentAccountAsk, subscribeAccountAsk, type AccountAnswer, type AccountAsk } from './sheetState';
import { t } from '../../../i18n';
import '../../ui/miniapps.css';

export const AccountSheetHost: React.FC<{ token: string | null; userId: string | null }> = ({ token, userId }) => {
    const cur = useSyncExternalStore(subscribeAccountAsk, currentAccountAsk, currentAccountAsk);
    return cur ? <AccountSheet key={cur.id} ask={cur.ask} token={token} userId={userId} onAnswer={(a) => answerAccount(cur.id, a)} /> : null;
};

/** Who gets what, one sentence each. */
export function givenSentences(ask: Pick<AccountAsk, 'provider' | 'needs' | 'app'>): string[] {
    const { app } = ask;
    const out: string[] = [];
    if (ask.provider === 'steam') {
        if (ask.needs & Miniapps.ACCOUNT_GIVES.APP) out.push(t('{app} and its website get your Steam ID, which leads to your public Steam profile. Its developer can recognize you by it wherever you use this app.', { app }));
        if (ask.needs & Miniapps.ACCOUNT_GIVES.HELPER) out.push(t('The program a server admin runs for {app} gets your Steam ID, to tell which player you are.', { app }));
        if (!out.length) out.push(t('{app} only learns that you have linked Steam, not your Steam ID.', { app }));
    } else {
        out.push(t('The program a server admin runs for {app} checks which Minecraft player you are, with a code you type in the game. Cipherline never stores your player name.', { app }));
    }
    return out;
}

export const AccountSheet: React.FC<{ ask: AccountAsk; token: string | null; userId: string | null; onAnswer: (a: AccountAnswer) => void }> = ({ ask, token, userId, onAnswer }) => {
    useBorrowedKeyboard();
    const [linked, setLinked] = useState(ask.linked);
    const [hidden, setHidden] = useState(false);
    const hideId = useId();
    const { recheck } = ask;
    const onChanged = useCallback(async () => { if (await recheck().catch(() => false)) setLinked(true); }, [recheck]);
    const steam = useSteamConnect({ token, userId: userId ?? undefined, linked, onChanged });
    const title = ask.provider === 'steam' ? t('Share your Steam account with {app}?', { app: ask.app }) : t('Let {app} know which Minecraft player you are?', { app: ask.app });
    const no = () => onAnswer({ share: false });
    return (
        <ClModal open onClose={no} width={460} label={title} cardClassName="dlg-card">
            <DialogHeader
                icon={<AppTile appId={ask.appId} name={ask.app} size={22} />} title={title}
                subtitle={<span className="mapp-consent-title">{t('Asked by {app}', { app: ask.app })} <MiniAppTag compact /></span>}
            />
            <DialogBody>
                <div data-testid="mapp-account-sheet">
                    {givenSentences(ask).map((s) => <DialogText key={s}>{s}</DialogText>)}
                    <DialogCallout tone="ok">{accountShownSentence()}</DialogCallout>
                    <div className="mapp-account-hide">
                        <div>
                            <div className="mapp-account-hide-label">{t('Don\'t show me')}</div>
                            <div className="mapp-consent-small" id={hideId}>{t('While this is on, your account is not given to anyone and you are not shown.')}</div>
                        </div>
                        <ClToggle checked={hidden} onChange={setHidden} aria-label={t('Don\'t show me')} aria-describedby={hideId} />
                    </div>
                    {!linked && (
                        <div className="mapp-account-link" aria-live="polite">
                            <span>{steam.waiting ? t('Finish signing in on Steam\'s page in your browser. This updates by itself.') : t('First link your Steam account. You sign in on Steam\'s own page; Cipherline never sees your password.')}</span>
                            {steam.waiting
                                ? <span className="mapp-account-wait"><Loader2 size={16} className="mapp-spin" aria-label={t('Waiting for Steam')} /><ClButton size="sm" variant="ghost" onClick={steam.cancel}>{t('Cancel')}</ClButton></span>
                                : <ClButton size="sm" onClick={() => void steam.connect()} loading={steam.busy}>{t('Connect Steam')}</ClButton>}
                        </div>
                    )}
                    <div className="mapp-consent-small">{t('Take it back any time in Settings, Privacy, Connections.')}</div>
                </div>
            </DialogBody>
            <DialogFooter hint={linked ? null : t('Link Steam to share it.')}>
                <ClButton variant="ghost" size="sm" onClick={no}>{t('Not now')}</ClButton>
                <ClButton size="sm" disabled={!linked} onClick={() => onAnswer({ share: true, hidden })}>{ask.provider === 'steam' ? t('Share') : t('Allow')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
