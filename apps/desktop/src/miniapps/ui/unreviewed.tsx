/**
 * Not reviewed apps (apps-store S5, plan §2.3, §5.1, §5.2; renders 03, 04, 05). Every screen here is drawn by the host,
 * outside any frame, so an app can never fake or hide it.
 *
 *  - UnreviewedSwitchCard   Server Settings → Apps: the owner's switch "Apps Cipherline hasn't reviewed".
 *  - AddFromLinkDialog      Server Settings → Apps → Add from a link: paste the link, then the add sheet (render 04)
 *                           with the developer, the signing key's fingerprint, what stays true, what nobody checked,
 *                           the websites a connected app reaches, and "I understand".
 *  - FirstOpenGate          A member's warning before the frame loads (render 05). Adults confirm once per app;
 *                           members under 18 (or of unknown age) again for each new version or website.
 *  - TrustBlockedNotice     "Ask a server admin" when the server refuses to open the app for this member.
 *
 * The server enforces all of it again (owner switch, adults only, pinned key, domains): these screens only explain.
 */
import { PlatformPill } from './PlatformPill';
import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Check, Globe, KeyRound, Link2, Loader2, ShieldAlert } from 'lucide-react';
import { ClButton, ClCheckbox, ClInput, ClModal, ClToggle } from '../../components/cl';
import { DialogBody, DialogCallout, DialogError, DialogFooter, DialogHeader, DialogText } from '../../components/dialog/DialogFrame';
import { AppTile } from './AppIdentity';
import { AppTrustBadge } from './TrustBadge';
import { capabilityRows } from './consent';
import { abilityWords, UNREVIEWED_WARNED } from '../abilities/words';
import { errText } from './appErrText';
import { parseAppLinkToken } from './unreviewedRules';
import { miniappsApi, type InstallTrust, type LinkPreview } from '../api';
import { t } from '../../i18n';
import './miniapps.css';

// ── owner switch (render 03) ──────────────────────────────────────────────

export const UnreviewedSwitchCard: React.FC<{
    serverId: string; token: string;
    /** Names of Not reviewed apps already in the server ("Turning it off pauses Dice Tower …"). */
    pausedNames: string[];
    onChanged?: (allow: boolean) => void;
}> = ({ serverId, token, pausedNames, onChanged }) => {
    const [policy, setPolicy] = useState<{ allow_unreviewed: boolean; is_owner: boolean } | null>(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const [missing, setMissing] = useState(false);
    const titleId = useId();
    const descId = useId();
    useEffect(() => {
        let live = true;
        miniappsApi.appsPolicy(token, serverId)
            .then(p => { if (live) { setPolicy(p); onChanged?.(p.allow_unreviewed); } })
            .catch(e => { if (live) { if ((e as { status?: number })?.status === 404) setMissing(true); else setErr(errText(e)); } });
        return () => { live = false; };
    }, [serverId, token]); // eslint-disable-line react-hooks/exhaustive-deps
    if (missing) return null; // an older API: there is nothing to switch
    const flip = async (allow: boolean) => {
        setBusy(true); setErr(null);
        try { const p = await miniappsApi.setAppsPolicy(token, serverId, allow); setPolicy(p); onChanged?.(p.allow_unreviewed); }
        catch (e) { setErr(errText(e)); }
        finally { setBusy(false); }
    };
    const paused = pausedNames.length === 0 ? null
        : pausedNames.length === 1 ? t('Turning it off pauses {app} until it is turned back on.', { app: pausedNames[0] })
        : t('Turning it off pauses {count, plural, one {# app} other {# apps}} until it is turned back on.', { count: pausedNames.length });
    return (
        <section className="mapp-unrev-card" aria-labelledby={titleId} data-on={policy?.allow_unreviewed || undefined}>
            <AlertTriangle size={18} className="mapp-unrev-card-ic" aria-hidden="true" />
            <div className="mapp-unrev-card-main">
                <h3 className="mapp-unrev-card-title" id={titleId}>{t('Apps Cipherline hasn\'t reviewed')}</h3>
                <p className="mapp-unrev-card-body" id={descId}>
                    {t('Let admins add apps from a link even though nobody at Cipherline checked them. They still can\'t read messages, and they reach only the websites they list, but they could be buggy or misleading. Members see a warning before one opens.')}
                </p>
                <p className="mapp-unrev-card-foot">
                    {t('Only the server owner can change this.')}
                    {paused ? ` ${paused}` : ''}
                </p>
                {err && <div className="dlg-error" role="alert" style={{ margin: '6px 0 0' }}>{err}</div>}
            </div>
            <div className="mapp-unrev-card-switch">
                {policy === null && !err ? <Loader2 size={16} className="app-spin" aria-label={t('Loading')} />
                    : <ClToggle checked={!!policy?.allow_unreviewed} disabled={busy || !policy?.is_owner} onChange={v => void flip(v)}
                        aria-label={t('Apps Cipherline hasn\'t reviewed')} aria-describedby={descId} />}
            </div>
        </section>
    );
};

// ── add from a link (render 04) ───────────────────────────────────────────

/** "7F3A 91D0 … C21E" as the sheet's mono chip. */
const KeyChip: React.FC<{ fp: string }> = ({ fp }) => <code className="mapp-key-chip" title={t('Signing key')}>{fp}</code>;

/** The websites a connected app reaches, as a short list of chips. */
export const DomainList: React.FC<{ domains: readonly string[] }> = ({ domains }) => (
    <ul className="mapp-domains" aria-label={t('Websites it reaches')}>
        {domains.map(d => <li key={d} className="mapp-domain"><Globe size={12} aria-hidden="true" /> <span>{d}</span></li>)}
    </ul>
);

const Line: React.FC<{ ok?: boolean; children: React.ReactNode }> = ({ ok, children }) => (
    <li className="mapp-unrev-line" data-ok={ok || undefined}>
        {ok ? <Check size={15} aria-hidden="true" /> : <AlertTriangle size={15} aria-hidden="true" />}
        <span>{children}</span>
    </li>
);

export const AddFromLinkDialog: React.FC<{
    open: boolean; serverId: string; serverName: string; token: string;
    onClose: () => void;
    onAdded: (r: { install_id: string; channel_id: string }) => void;
    /** Tests and the harness: start on the sheet for this link. */
    initialLink?: string;
}> = ({ open, serverId, serverName, token, onClose, onAdded, initialLink }) => {
    const [link, setLink] = useState(initialLink ?? '');
    const [preview, setPreview] = useState<{ token: string; p: LinkPreview } | null>(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const [understood, setUnderstood] = useState(false);
    const inputId = useId();
    const inputRef = useRef<HTMLInputElement>(null);
    /** The sheet opens at its top (the developer and the warning), not scrolled down to the "I understand" box. */
    const topRef = useRef<HTMLHeadingElement>(null);
    useEffect(() => { if (preview) topRef.current?.focus({ preventScroll: false }); }, [preview]);

    const reset = () => { setPreview(null); setErr(null); setUnderstood(false); setBusy(false); };
    useEffect(() => { if (!open) { reset(); setLink(initialLink ?? ''); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    const look = async (raw: string) => {
        const tok = parseAppLinkToken(raw);
        if (!tok) { setErr(t('That is not an app link. Paste the whole link the developer gave you.')); return; }
        setBusy(true); setErr(null);
        try { setPreview({ token: tok, p: await miniappsApi.previewLink(token, serverId, tok) }); }
        catch (e) { setErr(errText(e)); }
        finally { setBusy(false); }
    };
    useEffect(() => { if (open && initialLink) void look(initialLink); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    const add = async () => {
        if (!preview) return;
        setBusy(true); setErr(null);
        try {
            const r = await miniappsApi.installFromLink(token, serverId, preview.token, {
                capabilities: preview.p.capabilities, understood: true,
                ...(preview.p.kind === 'connected' ? { domains: preview.p.domains } : {}),
            });
            onAdded(r);
        } catch (e) { setErr(errText(e)); setBusy(false); }
    };

    if (!preview) {
        return (
            <ClModal open={open} onClose={onClose} width={460} label={t('Add an app from a link')} cardClassName="dlg-card" initialFocusRef={inputRef}>
                <DialogHeader icon={<Link2 size={18} aria-hidden="true" />} title={t('Add an app from a link')}
                    subtitle={t('For apps Cipherline hasn\'t reviewed. You will see who made it before anything is added.')} />
                <DialogBody>
                    <form onSubmit={e => { e.preventDefault(); void look(link); }}>
                        <label className="dlg-label" htmlFor={inputId}>{t('App link')}</label>
                        <ClInput id={inputId} ref={inputRef} value={link} onChange={e => setLink(e.target.value)} placeholder="https://cipherline.chat/app/…"
                            autoComplete="off" spellCheck={false} maxLength={512} aria-invalid={!!err || undefined} />
                    </form>
                </DialogBody>
                {err && <DialogError>{err}</DialogError>}
                <DialogFooter hint={null}>
                    <ClButton variant="ghost" size="sm" onClick={onClose}>{t('Cancel')}</ClButton>
                    <ClButton size="sm" onClick={() => void look(link)} disabled={busy || link.trim().length === 0}>
                        {busy ? t('Checking…') : t('Continue')}
                    </ClButton>
                </DialogFooter>
            </ClModal>
        );
    }

    const p = preview.p;
    const connected = p.kind === 'connected' && p.domains.length > 0;
    const caps = capabilityRows(p.capabilities, p.name);
    return (
        <ClModal open={open} onClose={onClose} width={560} label={t('Add {app} to {server}?', { app: p.name, server: serverName })} cardClassName="dlg-card" initialFocusRef={topRef}>
            <DialogHeader
                icon={<AppTile appId={p.app_id} name={p.name} size={22} />}
                title={<span className="mapp-consent-title">{t('Add {app} to {server}?', { app: p.name, server: serverName })}</span>}
                subtitle={<span className="mapp-unrev-by">{t('by {dev}', { dev: p.developer_name })} · <KeyRound size={12} aria-hidden="true" /> {t('signing key')} <KeyChip fp={p.key_fingerprint} /></span>}
            />
            <DialogBody>
                <div className="mapp-unrev-sheet">
                    <h3 ref={topRef} tabIndex={-1} className="sr-only">{t('Before you add it')}</h3>
                    <DialogCallout icon={<AlertTriangle size={15} aria-hidden="true" />}>
                        {t('Cipherline has not reviewed this app. You are trusting the person who made it, for everyone in your server.')}
                    </DialogCallout>
                    {p.description && <DialogText>{p.description}</DialogText>}
                    <div><PlatformPill platforms={p.platforms} /></div>
                    <div className="mapp-unrev-head">{t('Still true for every app')}</div>
                    <ul className="mapp-unrev-lines">
                        <Line ok>{t('It can\'t read messages, DMs, calls or keys')}</Line>
                        {connected ? <Line ok>{t('It can reach only the websites listed below, nothing else')}</Line>
                            : !p.capabilities.includes('helper') && <Line ok>{t('It can\'t reach the internet or send data out')}</Line>}
                        <Line ok>{t('It can\'t change roles, kick or ban anyone')}</Line>
                    </ul>
                    {connected && (
                        <>
                            <div className="mapp-unrev-head">{t('Websites it reaches')}</div>
                            <DomainList domains={p.domains} />
                            <p className="mapp-unrev-small">{t('Anything people type or do in this app can be sent to these websites, and they see each person\'s IP address. Cipherline hasn\'t checked what they do with it.')}</p>
                        </>
                    )}
                    {caps.length > 0 && (
                        <>
                            <div className="mapp-unrev-head">{t('It asks to')}</div>
                            <ul className="mapp-unrev-lines">{caps.map(c => <Line key={c.id} ok>{c.label}</Line>)}</ul>
                        </>
                    )}
                    <div className="mapp-unrev-head">{t('What nobody checked')}</div>
                    <ul className="mapp-unrev-lines">
                        <Line>{t('Whether what it shows is honest or appropriate')}</Line>
                        <Line>{t('Whether it works properly or slows computers down')}</Line>
                        <Line>{t('Updates: each new version asks you again, and a changed signing key is refused')}</Line>
                    </ul>
                    <div className="mapp-unrev-ack">
                        <ClCheckbox checked={understood} onChange={setUnderstood} disabled={!p.can_add}
                            label={connected ? t('I understand. Members will see a warning, with these websites, before they open it.') : t('I understand. Members will see a warning before they open it.')} />
                    </div>
                </div>
            </DialogBody>
            {(err || (!p.can_add && p.refusal)) && <DialogError>{err ?? p.refusal}</DialogError>}
            <DialogFooter hint={p.version ? t('Version {v}', { v: p.version }) : null}>
                <ClButton variant="ghost" size="sm" onClick={onClose}>{t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={() => void add()} disabled={busy || !understood || !p.can_add}>{busy ? t('Adding…') : t('Add anyway')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

// ── member: first open (render 05) and refusals ───────────────────────────

export const FirstOpenGate: React.FC<{
    appId: string; name: string; trust: InstallTrust;
    /** What the app was given: the warning names what reaches further than the app itself (§31.6). */
    capabilities?: readonly string[];
    onOpen: (remember: boolean) => void;
    onNotNow: () => void;
}> = ({ name, trust, capabilities, onOpen, onNotNow }) => {
    const warned = UNREVIEWED_WARNED.filter(c => capabilities?.includes(c)).map(c => ({ id: c, label: abilityWords(c, name).label }));
    const helper = capabilities?.includes('helper') === true;
    const adult = trust.viewer_adult === true;
    const [remember, setRemember] = useState(false);
    const titleId = useId();
    const connected = trust.kind === 'connected' && trust.approved_domains.length > 0;
    const openRef = useRef<HTMLDivElement>(null);
    useEffect(() => { openRef.current?.querySelector<HTMLButtonElement>('[data-primary]')?.focus({ preventScroll: true }); }, []);
    return (
        <div className="mapp-gate-wrap">
            <div className="mapp-gate" role="dialog" aria-modal="false" aria-labelledby={titleId} ref={openRef}>
                <div className="mapp-gate-title" id={titleId}><AlertTriangle size={20} aria-hidden="true" /> {t('Cipherline hasn\'t reviewed this app')}</div>
                <p className="mapp-gate-body">
                    {connected
                        ? t('An admin added it from a link. It runs on your computer, sealed off: it can\'t read your messages. It does talk to the websites below, and anything you type or do in it can be sent there. They see your IP address.')
                        : helper
                            ? t('An admin added it from a link. It runs on your computer, sealed off: it can\'t read your messages. It can send what you ask of it to a program an admin runs.')
                            : t('An admin added it from a link. It runs on your computer, sealed off: it can\'t read your messages or reach the internet.')}
                    {' '}{t('It could still show things that aren\'t true, so don\'t type passwords or recovery words into it.')}
                </p>
                {connected && <DomainList domains={trust.approved_domains} />}
                {warned.length > 0 && (
                    <>
                        <p className="mapp-gate-small">{t('It was also given these:')}</p>
                        <ul className="mapp-unrev-lines">{warned.map(c => <Line key={c.id}>{c.label}</Line>)}</ul>
                    </>
                )}
                {trust.developer_name && <p className="mapp-gate-small">{t('Made by {dev}', { dev: trust.developer_name })}{trust.key_fingerprint ? ` · ${t('signing key')} ${trust.key_fingerprint}` : ''}</p>}
                {adult
                    ? <ClCheckbox checked={remember} onChange={setRemember} label={t('Don\'t ask again for {app}', { app: name })} />
                    : <p className="mapp-gate-small">{t('You\'ll be asked again when the app changes.')}</p>}
                <div className="mapp-gate-actions">
                    <ClButton variant="ghost" size="sm" onClick={onNotNow}>{t('Not now')}</ClButton>
                    <ClButton size="sm" data-primary onClick={() => onOpen(adult ? remember : true)}>{t('Open app')}</ClButton>
                </div>
            </div>
        </div>
    );
};

export const TrustBlockedNotice: React.FC<{ code: string; onClose: () => void }> = ({ code, onClose }) => {
    const body = code === 'MINIAPP_ADULTS_ONLY' ? t('This app is not open to members under 18 here.')
        : code === 'MINIAPP_KEY_CHANGED' ? t('This app is now signed by a different key than when it was added, so it is switched off.')
        : t('The server owner turned off apps Cipherline hasn\'t reviewed.');
    return (
        <div className="mapp-notice" role="status">
            <ShieldAlert size={22} className="mapp-notice-ic" aria-hidden="true" />
            <div className="mapp-notice-title">{t('Ask a server admin')}</div>
            <div className="mapp-notice-body">{body}</div>
            <div className="mapp-notice-actions"><ClButton size="sm" variant="ghost" onClick={onClose}>{t('Close app')}</ClButton></div>
        </div>
    );
};

/** The header's pill for an open app another developer made and Cipherline reviewed. One nobody reviewed has the header's warning icon instead. */
export const HeaderTrust: React.FC<{ trust: InstallTrust | null | undefined; compact?: boolean }> = ({ trust, compact }) =>
    trust?.tier === 'reviewed' ? <AppTrustBadge tier={trust.tier} compact={compact} fit /> : null;

