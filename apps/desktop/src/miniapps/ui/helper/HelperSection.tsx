/**
 * §37 "Connect a helper" in an app's settings: the helpers it has, pairing a new one, and what they were asked to do.
 * For people who manage the app; the API checks that again.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Loader2, TriangleAlert } from 'lucide-react';
import { t } from '../../../i18n';
import { ClButton, ClCheckbox, ClConfirm, ClInput } from '../../../components/cl';
import { miniappsHost, apiOrigin } from '../../host';
import { helperEnv } from '../../abilities/helper/real';
import { createHelperManager, type HelperManager, type HelperRowView, type LogView, type PairStart, type PairState } from '../../abilities/helper/manage';
import { useEscape } from '../../../hooks/useEscape';
import { copyText } from '../../../utils/clipboard';
import { formatDateTime } from '../../../utils/a11y/timeFormat';
import { HELPER_INSTALL, connectCommand, pluginConnectCommand } from './connect';
import './helper.css';

const POLL_MS = 2_000;
const when = (ms: number) => formatDateTime(ms, undefined, { dateStyle: 'medium', timeStyle: 'short' });
/** The API's own sentence when it sent one. */
const why = (e: unknown, fallback: string) => {
    const detail = (e as { detail?: unknown }).detail;
    return typeof detail === 'string' && detail ? detail : fallback;
};

export interface HelperSectionProps {
    installId: string;
    token: string;
    appName: string;
    /** `manifest.helper.calls`: the names the list of actions is shown with. */
    calls: Array<{ name: string; label: string }>;
    nameOf: (userId: string) => string | undefined;
    /** Tests and the harness hand in their own. */
    manager?: HelperManager;
}

export const HelperSection: React.FC<HelperSectionProps> = ({ installId, token, appName, calls, nameOf, manager }) => {
    const m = useMemo(() => manager ?? createHelperManager({
        installId, token, env: helperEnv(),
        main: <T,>(op: string, args: Record<string, unknown>) => {
            const host = miniappsHost();
            if (!host?.helper) return Promise.reject(new Error('unsupported'));
            return host.helper<T>(op, args);
        },
    }), [manager, installId, token]);

    const [view, setView] = useState<{ helpers: HelperRowView[]; mayManage: boolean; tier: string } | null>(null);
    const [loadError, setLoadError] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [pair, setPair] = useState<PairStart | null>(null);
    const [pairState, setPairState] = useState<PairState>({ state: 'waiting' });
    const [name, setName] = useState('');
    const [agreed, setAgreed] = useState(false);
    const [copied, setCopied] = useState<'command' | 'code' | null>(null);
    const [done, setDone] = useState<string | null>(null);
    const [noMatch, setNoMatch] = useState(false);
    const [left, setLeft] = useState(0);
    const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
    useEscape(() => setRenaming(null), renaming !== null);
    const [removing, setRemoving] = useState<HelperRowView | null>(null);
    const [log, setLog] = useState<{ entries: LogView[]; next: number | null } | 'loading' | 'error' | null>(null);

    const load = useCallback(async () => {
        setLoadError(false);
        try { setView(await m.list()); } catch { setLoadError(true); }
    }, [m]);
    useEffect(() => {
        void load();
        // Connected, lost: the list is asked again while it is on screen.
        const timer = setInterval(() => { void m.list().then(setView, () => undefined); }, 15_000);
        return () => clearInterval(timer);
    }, [m, load]);

    // A code that is on screen when the window closes is taken back.
    const open = useRef<PairStart | null>(null);
    open.current = pair;
    useEffect(() => () => { if (open.current) void m.cancel(open.current).catch(() => undefined); }, [m]);

    const state = pairState.state;
    useEffect(() => {
        if (!pair || (state !== 'waiting' && state !== 'claimed')) return;
        let stop = false;
        const tick = () => {
            const ms = pair.expiresAtMs - Date.now();
            setLeft(Math.max(0, ms));
            if (ms <= 0) { setPairState({ state: 'expired' }); return; }
            if (state === 'waiting') void m.poll(pair).then((s) => { if (!stop && s.state !== 'waiting') setPairState(s); }, () => undefined);
        };
        tick();
        const timer = setInterval(tick, POLL_MS);
        return () => { stop = true; clearInterval(timer); };
    }, [m, pair, state]);

    const act = async (fn: () => Promise<void>, failed: string) => {
        setBusy(true); setError(null);
        try { await fn(); } catch (e) { setError(why(e, failed)); } finally { setBusy(false); }
    };
    const startPairing = () => act(async () => {
        setNoMatch(false); setDone(null); setAgreed(false); setName(''); setCopied(null); setPairState({ state: 'waiting' });
        setPair(await m.start());
    }, t('A code could not be made. Check your connection and try again.'));
    const endPairing = () => {
        if (pair) void m.cancel(pair).catch(() => undefined);
        setPair(null); setPairState({ state: 'waiting' }); setError(null);
    };
    const confirmPairing = () => act(async () => {
        if (!pair || pairState.state !== 'claimed') return;
        const called = name.trim();
        await m.confirm(pair, pairState.claim, called);
        open.current = null;
        setPair(null); setDone(called);
        await load();
    }, t('The helper could not be confirmed. Try again with a new code.'));

    const readLog = async (before?: number) => {
        const had = typeof log === 'object' && log && before ? log.entries : [];
        if (!before) setLog('loading');
        try {
            const page = await m.log(before);
            setLog({ entries: [...had, ...page.entries], next: page.next });
        } catch { setLog('error'); }
    };

    const full = (view?.helpers.length ?? 0) >= 3;
    const labelOf = (call: string) => calls.find((c) => c.name === call)?.label ?? call;

    return (
        <div className="mapp-admin-block mapp-helper" data-testid="mapp-helpers">
            <div className="app-section-label">{t('Helpers')}</div>
            <div className="app-card-sub">
                {t('A helper is a small program you run on a computer next to what {app} controls, like a game server or a printer. What the app and the helper say to each other is encrypted: Cipherline passes it on and cannot read it.', { app: appName })}
            </div>
            {view?.tier === 'unreviewed' && (
                <div className="mapp-helper-warn" role="note">
                    <TriangleAlert size={15} aria-hidden="true" />
                    <span>{t('Cipherline has not reviewed this app. A helper lets it act on your computer and on what the helper controls. Connect one only if you trust whoever made the app and the plug-ins you run.')}</span>
                </div>
            )}
            {loadError && !view && (
                <div className="mapp-helper-line" role="alert">
                    <span className="mapp-helper-error">{t('The helpers could not be loaded. Check your connection and try again.')}</span>
                    <ClButton size="sm" variant="ghost" onClick={() => void load()}>{t('Try again')}</ClButton>
                </div>
            )}
            {!view && !loadError && <div className="mapp-helper-line" role="status"><Loader2 size={14} className="app-spin" aria-hidden="true" /> {t('Loading…')}</div>}
            {view && !view.helpers.length && !pair && <div className="app-card-sub" role="status">{t('No helper is connected.')}</div>}

            {view?.helpers.map((h) => (
                <div key={h.id} className="mapp-helper-row">
                    {renaming?.id === h.id ? (
                        <form className="mapp-helper-rename" onSubmit={(e) => {
                            e.preventDefault();
                            const next = renaming.name.trim();
                            if (next) void act(async () => { await m.rename(h.id, next); setRenaming(null); await load(); }, t('The name could not be changed. Try again.'));
                        }}>
                            <ClInput autoFocus maxLength={64} value={renaming.name} aria-label={t('New name')} onChange={(e) => setRenaming({ id: h.id, name: e.target.value })} />
                            <ClButton size="sm" type="submit" disabled={busy || !renaming.name.trim()}>{t('Save')}</ClButton>
                            <ClButton size="sm" variant="ghost" onClick={() => setRenaming(null)}>{t('Cancel')}</ClButton>
                        </form>
                    ) : (
                        <>
                            <div className="mapp-helper-row-text">
                                <div className="mapp-helper-name">{h.name}</div>
                                <div className={`mapp-helper-status${h.online ? ' is-on' : ''}`}>
                                    {h.online ? t('Connected') : h.lastSeenMs ? t('Not connected. Last seen {when}', { when: when(h.lastSeenMs) }) : t('Not connected')}
                                </div>
                                {!h.online && <div className="app-card-sub">{t('Start it in its folder on its computer with: {command}', { command: 'cipherline-helper run' })}</div>}
                                {!!h.plugins.length && <div className="app-card-sub">{t('Plug-ins: {list}', { list: h.plugins.join(', ') })}</div>}
                                {!h.verified && <div className="mapp-helper-error" role="alert">{t('Its record does not check out on this device. If that does not change, disconnect it and connect it again.')}</div>}
                            </div>
                            <ClButton size="sm" variant="ghost" disabled={busy || !h.verified} onClick={() => setRenaming({ id: h.id, name: h.name })}>{t('Rename')}</ClButton>
                            <ClButton size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving(h)}>{t('Disconnect')}</ClButton>
                        </>
                    )}
                </div>
            ))}

            {noMatch && !pair && <div className="mapp-helper-error" role="alert">{t('Nothing was connected. Make a new code and run it only on your own computer; if the words differ again, stop.')}</div>}
            {done && <div className="mapp-helper-done" role="status"><Check size={14} aria-hidden="true" /> {t('{name} is connected.', { name: done })}</div>}

            {pair && (
                <div className="mapp-helper-pair">
                    {state === 'waiting' && (
                        <>
                            <div>{t('The computer that will run the helper needs Node.js 22.2 or newer and the helper. It is installed once, with:')}</div>
                            <code className="mapp-helper-code" tabIndex={0}>{HELPER_INSTALL}</code>
                            <div className="app-card-sub">{t('No helper.json file yet? Make a folder for the helper and in it run {command}, with the plug-ins you want.', { command: 'cipherline-helper init monitor' })}</div>
                            <div>{t('Then, in the folder that has helper.json, run this command:')}</div>
                            <code className="mapp-helper-code" tabIndex={0}>{connectCommand(pair.code, apiOrigin())}</code>
                            <div className="app-card-sub">{t('For a helper with its own plug-in, run this in its project folder instead:')}</div>
                            <code className="mapp-helper-code" tabIndex={0}>{pluginConnectCommand(pair.code, apiOrigin())}</code>
                            <div className="app-card-sub">{t('The code works once, for {minutes, plural, one {# more minute} other {# more minutes}}. Do not share it.', { minutes: Math.max(1, Math.ceil(left / 60_000)) })}</div>
                            <div className="mapp-helper-line" role="status"><Loader2 size={14} className="app-spin" aria-hidden="true" /> {t('Waiting for the helper…')}</div>
                            <div className="app-card-sub">{t('If that computer says the code does not work, cancel here, make a new code and copy the whole command.')}</div>
                            <div className="mapp-helper-buttons">
                                <ClButton size="sm" onClick={() => { void copyText(connectCommand(pair.code, apiOrigin())).then((ok) => { if (ok) setCopied('command'); }); }}>
                                    <Copy size={13} aria-hidden="true" /> {copied === 'command' ? t('Copied') : t('Copy command')}
                                </ClButton>
                                <ClButton size="sm" variant="ghost" onClick={() => { void copyText(pair.code).then((ok) => { if (ok) setCopied('code'); }); }}>
                                    <Copy size={13} aria-hidden="true" /> {copied === 'code' ? t('Copied') : t('Copy code only')}
                                </ClButton>
                                <ClButton size="sm" variant="ghost" onClick={endPairing}>{t('Cancel')}</ClButton>
                            </div>
                        </>
                    )}
                    {pairState.state === 'claimed' && (
                        <>
                            <div>{t('The helper shows five words. Check that they are these:')}</div>
                            <div className="mapp-helper-words" data-testid="mapp-helper-words">{pairState.words.map((w, i) => <span key={i}>{w}</span>)}</div>
                            <label className="mapp-helper-field">
                                <span>{t('Name of this helper')}</span>
                                <ClInput autoFocus maxLength={64} value={name} placeholder={t('For example: Race server')} onChange={(e) => setName(e.target.value)} />
                            </label>
                            <ClCheckbox className="mapp-helper-agree" checked={agreed} onChange={setAgreed}
                                label={<span>{t('I am allowed to run this on this computer and to control what it controls.')}</span>} />
                            <div className="mapp-helper-buttons">
                                <ClButton size="sm" disabled={busy || !agreed || !name.trim()} onClick={() => void confirmPairing()}>{t('The words match: connect')}</ClButton>
                                <ClButton size="sm" variant="ghost" onClick={() => { endPairing(); setNoMatch(true); }}>{t('They do not match')}</ClButton>
                            </div>
                        </>
                    )}
                    {(state === 'expired' || state === 'locked' || state === 'wrong_keys') && (
                        <>
                            <div className="mapp-helper-error" role="alert">
                                {state === 'expired' ? t('The code ran out. Make a new one and run the new command.')
                                    : state === 'locked' ? t('This code was typed wrong 5 times, so it was switched off. Make a new one and copy the whole command.')
                                        : t('What answered is not the computer that has your code. Nothing was connected. Make a new code, and check where you paste it.')}
                            </div>
                            <div className="mapp-helper-buttons">
                                <ClButton size="sm" disabled={busy} onClick={() => { endPairing(); void startPairing(); }}>{t('New code')}</ClButton>
                                <ClButton size="sm" variant="ghost" onClick={endPairing}>{t('Cancel')}</ClButton>
                            </div>
                        </>
                    )}
                </div>
            )}

            {error && <div className="mapp-helper-error" role="alert">{error}</div>}
            {view && !pair && (
                <div className="mapp-helper-buttons">
                    <ClButton size="sm" disabled={busy || full || !view.mayManage} onClick={() => void startPairing()}>{t('Connect a helper')}</ClButton>
                    <ClButton size="sm" variant="ghost" aria-expanded={log !== null} onClick={() => { if (log === null) void readLog(); else setLog(null); }}>
                        {log === null ? t('Show what was done') : t('Hide what was done')}
                    </ClButton>
                    {full && <span className="app-card-sub">{t('An app can have 3 helpers. Disconnect one to add another.')}</span>}
                </div>
            )}

            {log === 'loading' && <div className="mapp-helper-line" role="status"><Loader2 size={14} className="app-spin" aria-hidden="true" /> {t('Loading…')}</div>}
            {log === 'error' && (
                <div className="mapp-helper-line" role="alert">
                    <span className="mapp-helper-error">{t('The list could not be loaded. Check your connection and try again.')}</span>
                    <ClButton size="sm" variant="ghost" onClick={() => void readLog()}>{t('Try again')}</ClButton>
                </div>
            )}
            {log && typeof log === 'object' && (
                <>
                    {!log.entries.length && <div className="app-card-sub">{t('Nothing has been done through a helper yet.')}</div>}
                    <ul className="mapp-helper-log">
                        {log.entries.map((e) => (
                            <li key={e.id}>
                                <span className="mapp-helper-log-what"><b>{(e.userId ? nameOf(e.userId) : null) ?? t('Somebody who left')}</b> {labelOf(e.name)}</span>
                                <span className="app-card-sub">
                                    {when(e.atMs)}{view?.helpers.length !== 1 ? ` · ${view?.helpers.find((h) => h.id === e.helper)?.name ?? t('A helper that is gone')}` : ''}
                                    {e.outcome === 'failed' ? ` · ${t('did not work')}` : e.outcome === 'unknown' ? ` · ${t('no answer seen')}` : e.outcome === 'unsigned' ? ` · ${t('not signed by their device')}` : ''}
                                </span>
                            </li>
                        ))}
                    </ul>
                    {log.next !== null && <div className="mapp-helper-buttons"><ClButton size="sm" variant="ghost" onClick={() => void readLog(log.next!)}>{t('Show older')}</ClButton></div>}
                </>
            )}

            <ClConfirm
                open={!!removing}
                danger
                title={t('Disconnect {name}?', { name: removing?.name ?? '' })}
                message={t('It stops working with this app at once. To use it again, connect it with a new code.')}
                confirmLabel={t('Disconnect')}
                loading={busy}
                onClose={() => setRemoving(null)}
                onConfirm={() => void act(async () => { await m.disconnect(removing!.id); setRemoving(null); setDone(null); await load(); }, t('It could not be disconnected. Try again.')).finally(() => setRemoving(null))}
            />
        </div>
    );
};
