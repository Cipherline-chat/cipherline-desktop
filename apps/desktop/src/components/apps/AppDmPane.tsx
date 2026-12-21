/**
 * A DM with a bot (plan 5.6): the conversation pane the Dashboard shows in place of ChatPane while a bot DM is open.
 *
 * Same chrome as a member DM where it matters: the bot's name with the BOT tag (and the verified tick), a ⋯ menu with
 * Block / Unblock, Report and Close, and a composer that stops when either side is blocked. The header says plainly who
 * can read it: "Encrypted between you and <Bot>. Its developer can read what you send here." Bot messages are drawn
 * with the same renderer as bot posts in channels (embeds, Markdown), without buttons (DM components are not built).
 */
import { formatClock } from '../../utils/a11y/timeFormat';
import React, { useEffect, useRef, useState } from 'react';
import { Ban, Flag, Loader2, Lock, MoreHorizontal, RotateCcw, Send, ShieldAlert, X } from 'lucide-react';
import {
    closeAppDm, discardFailed, openAppDm, renderDmBody, sendAppDm, setActiveAppDm, setAppDmBlocked, appDmThread, type AppDmMessage,
} from '../../utils/apps/appDms';
import { requestAgePrompt } from '../../utils/ageDeclare';
import { useAuth } from '../../contexts/AuthContext';
import { ClButton, ClConfirm, ClMenu, ClMenuItem, ClMenuSeparator } from '../cl';
import { AppAvatar, AppTag } from './AppIdentity';
import { AppMessageBody } from './AppMessageBody';
import { useAppDmsVersion } from './useApps';
import { t } from '../../i18n';
import './apps.css';

export interface AppDmPaneProps {
    appId: string;
    /** Opens the standard report dialog for the bot's account. */
    onReport?: (botUserId: string, name: string) => void;
    timeLabel?: (ms: number) => string;
}

const defaultTime = (ms: number) => formatClock(ms);

function errorText(code: string | null | undefined, name: string): string {
    switch (code) {
        case 'CANNOT_DM': return t('You can not message {bot} right now. It may have been removed from your servers, or one of you blocked the other.', { bot: name });
        case 'ROOT_CHANGED': return t('{bot} changed its security key. Nothing is sent to it until you check the warning.', { bot: name });
        case 'NO_DEVICES': return t('{bot} is not set up to receive messages yet.', { bot: name });
        case 'AGE_ADULT_REQUIRED': return t('Messaging bots is for adults.');
        case 'RATE_LIMITED': return t('Slow down a little, then try again.');
        case 'OFFLINE': return t('You are offline.');
        default: return t('Something went wrong. Try again.');
    }
}

const DmRow: React.FC<{ m: AppDmMessage; appId: string; name: string; me: string; time: (ms: number) => string; onRetry: (m: AppDmMessage) => void }> = ({ m, appId, name, me, time, onRetry }) => {
    const ms = Date.parse(m.at);
    const body = !m.mine && m.state === 'ok' ? renderDmBody(m) : null;
    return (
        <div className={`app-dm-row ${m.mine ? 'is-mine' : ''}`} data-state={m.state}>
            {m.mine ? <div className="app-dm-me" aria-hidden="true">{Array.from(me.trim())[0]?.toUpperCase() ?? '?'}</div> : <AppAvatar id={appId} name={name} size={36} />}
            <div className="app-msg-main">
                <div className="app-msg-head">
                    <span className="app-msg-name">{m.mine ? me : name}</span>
                    {!m.mine && <AppTag kind="app" />}
                    {Number.isFinite(ms) && <span className="app-msg-time">{time(ms)}</span>}
                </div>
                {m.state === 'unreadable' ? (
                    <div className="app-failed"><ShieldAlert size={14} aria-hidden="true" />{m.error === 'NOT_KEPT'
                        ? t('You sent this from this device before it kept a copy.')
                        : t('This message could not be checked, so it is not shown.')}</div>
                ) : body ? (
                    <AppMessageBody body={body} handlers={{ disabledReason: t('Buttons in DMs are not supported yet.') }} />
                ) : (
                    <div className="app-text">{m.text}</div>
                )}
                {m.state === 'sending' && <div className="app-note"><Loader2 size={11} className="app-spin" aria-hidden="true" /> {t('Sending…')}</div>}
                {m.state === 'failed' && (
                    <div className="app-dm-failed">
                        <span>{errorText(m.error, name)}</span>
                        <button type="button" className="app-plain-toggle" onClick={() => onRetry(m)}><RotateCcw size={11} aria-hidden="true" /> {t('Try again')}</button>
                        <button type="button" className="app-plain-toggle" onClick={() => discardFailed(appId, m.id)}>{t('Discard')}</button>
                    </div>
                )}
            </div>
        </div>
    );
};

export const AppDmPane: React.FC<AppDmPaneProps> = ({ appId, onReport, timeLabel }) => {
    useAppDmsVersion();
    const auth = useAuth() as { user?: { username?: string; age_status?: string } | null };
    const me = auth.user?.username ?? t('You');
    const th = appDmThread(appId);
    const [draft, setDraft] = useState('');
    const [menuOpen, setMenuOpen] = useState(false);
    const [confirm, setConfirm] = useState<'block' | 'close' | null>(null);
    const menuBtn = useRef<HTMLButtonElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const time = timeLabel ?? defaultTime;

    useEffect(() => {
        void openAppDm(appId);
    }, [appId]);

    const count = th?.messages.length ?? 0;
    useEffect(() => {
        const el = listRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [count, appId]);

    if (!th) return null;
    const name = th.name;
    const blocked = th.blocked === true;
    const cannot = th.error === 'CANNOT_DM' || th.error === 'AGE_ADULT_REQUIRED';
    const canWrite = !!th.dmId && !blocked && !cannot && !th.loading;

    const send = async () => {
        const text = draft.trim();
        if (!text || !canWrite) return;
        setDraft('');
        const ok = await sendAppDm(appId, text);
        if (!ok) inputRef.current?.focus();
    };
    const retry = (m: AppDmMessage) => {
        discardFailed(appId, m.id);
        if (m.text) void sendAppDm(appId, m.text);
    };

    return (
        <section className="app-dm" aria-label={t('Direct message with {bot}', { bot: name })}>
            <header className="app-dm-head">
                <AppAvatar id={appId} name={name} size={28} />
                <h2 className="app-dm-title">{name}</h2>
                <AppTag kind="app" verified={th.verified} />
                <div className="app-dm-head-actions">
                    <button ref={menuBtn} type="button" className="app-icon-btn" aria-label={t('More')} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}>
                        <MoreHorizontal size={18} />
                    </button>
                    <button type="button" className="app-icon-btn" aria-label={t('Close this view')} title={t('Close this view')} onClick={() => setActiveAppDm(null)}>
                        <X size={18} />
                    </button>
                </div>
                <ClMenu open={menuOpen} onClose={() => setMenuOpen(false)} anchorRef={menuBtn} align="end" label={t('Bot DM actions')}>
                    {blocked ? (
                        <ClMenuItem icon={<Ban size={15} />} onSelect={() => { setMenuOpen(false); void setAppDmBlocked(appId, false); }}>{t('Unblock')}</ClMenuItem>
                    ) : (
                        <ClMenuItem icon={<Ban size={15} />} danger disabled={!th.botUserId} onSelect={() => { setMenuOpen(false); setConfirm('block'); }}>{t('Block')}</ClMenuItem>
                    )}
                    {onReport && th.botUserId && (
                        <ClMenuItem icon={<Flag size={15} />} danger onSelect={() => { setMenuOpen(false); onReport(th.botUserId!, name); }}>{t('Report bot')}</ClMenuItem>
                    )}
                    <ClMenuSeparator />
                    <ClMenuItem icon={<X size={15} />} disabled={!th.dmId} onSelect={() => { setMenuOpen(false); setConfirm('close'); }}>{t('Close DM')}</ClMenuItem>
                </ClMenu>
            </header>

            <div className="app-dm-scroll" ref={listRef}>
                <div className="app-dm-intro">
                    <AppAvatar id={appId} name={name} size={64} />
                    <div className="app-dm-intro-name">{name} <AppTag kind="app" verified={th.verified} /></div>
                    <p className="app-dm-intro-text"><Lock size={13} aria-hidden="true" /> {t('Encrypted between you and {bot}. Its developer can read what you send here.', { bot: name })}</p>
                    <p className="app-dm-intro-sub">{t('Bots only see messages you send them. Never send a password.')}</p>
                </div>
                {th.loading && !count && <div className="app-opening"><Loader2 size={14} className="app-spin" aria-hidden="true" />{t('Opening…')}</div>}
                {th.messages.map((m) => <DmRow key={m.id} m={m} appId={appId} name={name} me={me} time={time} onRetry={retry} />)}
            </div>

            <footer className="app-dm-foot">
                {blocked ? (
                    <div className="app-dm-banner">
                        <span>{t('You blocked {bot}. It can not message you, and you can not message it.', { bot: name })}</span>
                        <ClButton size="sm" variant="ghost" onClick={() => void setAppDmBlocked(appId, false)}>{t('Unblock')}</ClButton>
                    </div>
                ) : th.error && !th.loading && (cannot || !th.dmId) ? (
                    <div className="app-dm-banner">
                        <span>{errorText(th.error, name)}</span>
                        {auth.user?.age_status === 'unknown' && th.error === 'AGE_ADULT_REQUIRED'
                            ? <ClButton size="sm" variant="ghost" onClick={requestAgePrompt}>{t('Confirm your age')}</ClButton>
                            : <ClButton size="sm" variant="ghost" onClick={() => void openAppDm(appId)}>{t('Try again')}</ClButton>}
                    </div>
                ) : (
                    <div className="app-dm-composer">
                        <textarea
                            ref={inputRef}
                            className="app-dm-input"
                            rows={1}
                            maxLength={4000}
                            value={draft}
                            disabled={!canWrite}
                            placeholder={t('Message {bot}', { bot: name })}
                            aria-label={t('Message {bot}', { bot: name })}
                            onChange={(e) => setDraft(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
                                if (e.key === 'Escape') setActiveAppDm(null);
                            }}
                        />
                        <button type="button" className="app-icon-btn app-dm-send" aria-label={t('Send')} title={t('Send')} disabled={!canWrite || !draft.trim()} onClick={() => void send()}>
                            <Send size={17} />
                        </button>
                    </div>
                )}
            </footer>

            <ClConfirm
                open={confirm === 'block'}
                onClose={() => setConfirm(null)}
                onConfirm={() => { setConfirm(null); void setAppDmBlocked(appId, true); }}
                danger
                title={t('Block {bot}?', { bot: name })}
                message={t('It will not be able to message you, and you will not be able to message it. Its posts in servers stay, like a blocked member\'s. You can unblock it later.')}
                confirmLabel={t('Block')}
                cancelLabel={t('Cancel')}
            />
            <ClConfirm
                open={confirm === 'close'}
                onClose={() => setConfirm(null)}
                onConfirm={() => { setConfirm(null); void closeAppDm(appId).then(() => setActiveAppDm(null)); }}
                title={t('Close this DM?')}
                message={t('{bot} can not write to you again until you open it. Messages kept on this device stay.', { bot: name })}
                confirmLabel={t('Close DM')}
                cancelLabel={t('Cancel')}
            />
        </section>
    );
};

export default AppDmPane;
