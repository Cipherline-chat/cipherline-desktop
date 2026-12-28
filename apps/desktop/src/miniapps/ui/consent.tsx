/* eslint-disable react-refresh/only-export-components -- small helpers live beside the components they serve; hot reload of this file is not needed */
/**
 * The two consent screens of in-chat apps, both drawn by the host, outside any frame (contract §5.1):
 *
 *  - Install sheet (admin, Server Settings → Apps → Add): what the app can do, the actions it brings and who gets
 *    them at first, and what it can never see. In v1 every capability is required: accept the whole list or cancel.
 *    Same row look as the bot consent list (`.bcs`), so the two kinds of "app" read the same way.
 *  - First-use sheet (member, once per member per install): today only `media.youtube` (Watch Party). The bridge
 *    asks through `requestMemberConsent`; the answer is remembered in the member's encrypted local store.
 */
import React, { useId, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, Check, EyeOff, Info, Lock, Users } from 'lucide-react';
import { ClButton, ClModal } from '../../components/cl';
import { DialogBody, DialogCallout, DialogFooter, DialogHeader, DialogError, DialogText } from '../../components/dialog/DialogFrame';
import { AppTile, MiniAppTag } from './AppIdentity';
import { miniappsStore } from '../store';
import type { ActionDecl, Capability, MiniappManifest } from '../contract';
import { t } from '../../i18n';
import { MEMBER_CONSENT_CAPABILITIES } from './consentRules';
import { Miniapps } from '@cipherline/shared';
import { abilityWords } from '../abilities/words';
import '../../components/apps/bot-directory.css';
import { appRunsOnDesktop } from '../platforms';
import { PlatformPill } from './PlatformPill';
import './miniapps.css';

export interface ConsentRowData { id: string; label: string; hint: string; danger?: boolean; tail?: string }

export function capabilityRows(caps: readonly Capability[], app: string): ConsentRowData[] {
    // The abilities (§31) keep their words in one place; a risky one is marked like a risky action.
    const rows: Record<Exclude<Capability, Miniapps.AbilityCapability>, () => ConsentRowData> = {
        'members.names': () => ({ id: 'members.names', label: t('Show the names and pictures of people using it'), hint: t('{app} gets a stand-in id for each person, different in every server, and their display name. Never their account.', { app }) }),
        'chat.post_card': () => ({ id: 'chat.post_card', label: t('Post cards in its channel when someone clicks in it'), hint: t('A card is an ordinary encrypted message from the person who clicked, marked "via {app}".', { app }) }),
        'call.sound': () => ({ id: 'call.sound', label: t('Play sounds into a call you are in'), hint: t('Only after you press in the app, and only in calls of this server unless Cipherline made the app. It plays on its own track that others can mute.') }),
        'media.youtube': () => ({ id: 'media.youtube', label: t('Play videos from other sites'), hint: t('YouTube, Twitch, Vimeo and more. Each person is asked once per site before a video loads, because the site sees their IP address.') }),
        'web.page': () => ({ id: 'web.page', label: t('Show websites an admin picks'), hint: t('Each person is asked once for each website, because it sees their IP address. No signing in and no downloads; adult and harmful websites are refused.') }),
        'ui.fullscreen': () => ({ id: 'ui.fullscreen', label: t('Fill the window when someone asks it to'), hint: t('Only right after a click inside it. Esc always leaves, and the APP badge stays in the corner.') }),
        'mentions': () => ({ id: 'mentions', label: t('Show channels and people you pick as mentions'), hint: t('{app} only gets the ones you choose in a Cipherline window. Cipherline fills in the names on your device, and only for channels you can see.', { app }) }),
        'topics': () => ({ id: 'topics', label: t('Keep posts and replies for this channel'), hint: t('Encrypted on each person\'s device with the channel\'s key. People in the channel can read them.') }),
        'inbox': () => ({ id: 'inbox', label: t('Collect private answers'), hint: t('Encrypted so only the sender and the people let in to read them can open them. {app} itself sees what is typed into it and shown in it.', { app }) }),
        'files': () => ({ id: 'files', label: t('Keep shared files for this server'), hint: t('Encrypted on the uploader\'s device before upload. They count toward the server\'s storage.') }),
        'notify': () => ({ id: 'notify', label: t('Send you notifications'), hint: t('Your turn, a reply, a new answer. The words are encrypted. You choose per app: all, only ones for you, or none.') }),
        'email': () => ({ id: 'email', label: t('Email you, only if you turn it on'), hint: t('To your account\'s confirmed address. An email says that something happened, never what you wrote.') }),
        'automations': () => ({ id: 'automations', label: t('Let server managers choose what happens after something is sent or checked'), hint: t('Such as giving a role. A manager picks it in a Cipherline window; {app} cannot do it or change it.', { app }) }),
        'verify': () => ({ id: 'verify', label: t('Check newcomers and show who is waiting'), hint: t('Cipherline\'s server asks the questions and decides. Your team sees who passed and which steps, never an IP address, a device or other servers.') }),
    };
    return caps.flatMap((c): ConsentRowData[] => {
        if (Miniapps.isAbilityCapability(c)) {
            const w = abilityWords(c, app);
            return [{ id: c, label: w.label, hint: w.hint, danger: w.risky }];
        }
        return c in rows ? [rows[c]()] : [];
    });
}

export function actionRows(actions: readonly ActionDecl[]): ConsentRowData[] {
    const who = { everyone: t('Everyone'), managers: t('App managers'), nobody: t('Nobody yet') } as const;
    return actions.map(a => ({
        id: `action:${a.id}`,
        label: a.label,
        hint: a.description ?? t('You can change who may do this later in Server Settings → Apps.'),
        danger: !!a.risky,
        tail: who[a.default],
    }));
}

export function neverRows(): ConsentRowData[] {
    return [
        { id: 'never.messages', label: t('Messages in any channel or DM'), hint: t('Apps run sealed off from the chat. Even the Talk chat next to an app is end-to-end encrypted and out of its reach.') },
        { id: 'never.keys', label: t('Your keys or your account'), hint: t('The app\'s own state is encrypted by Cipherline with a key the app never holds.') },
        { id: 'never.other', label: t('Other servers, or who you are in them'), hint: t('The id it gets for you is different in every server.') },
    ];
}

const Rows: React.FC<{ rows: ConsentRowData[]; icon: React.ReactNode }> = ({ rows, icon }) => {
    const pre = useId();
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
    const flip = (id: string) => setOpen(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    return (
        <ul className="bcs-rows">
            {rows.map(r => {
                const hid = `${pre}-${r.id}`;
                return (
                    <li key={r.id} className="bcs-row" data-danger={r.danger || undefined}>
                        <span className="bcs-row-main">
                            <span className="bcs-row-ic" aria-hidden="true">{icon}</span>
                            <span className="bcs-row-label">{r.label}</span>
                            {r.danger && <span className="bcs-risk">{t('High risk')}</span>}
                            {r.tail && <span className="mapp-consent-tail">{r.tail}</span>}
                            <button type="button" className="bcs-info" aria-expanded={open.has(r.id)} aria-controls={hid}
                                aria-label={t('What "{label}" means', { label: r.label })} onClick={() => flip(r.id)}>
                                <Info size={14} aria-hidden="true" />
                            </button>
                        </span>
                        <span id={hid} className="bcs-row-why" hidden={!open.has(r.id)}>{r.hint}</span>
                    </li>
                );
            })}
        </ul>
    );
};

/** The install consent list on its own (also used read-only on the app's detail in Server Settings). */
export const MiniappConsentList: React.FC<{ manifest: MiniappManifest }> = ({ manifest }) => {
    const caps = capabilityRows(manifest.capabilities, manifest.name);
    const acts = actionRows(manifest.actions);
    return (
        <div className="bcs">
            <section className="bcs-block">
                <div className="bcs-head"><Check size={14} aria-hidden="true" /> {t('Can do')}{caps.length > 0 && <span className="bcs-n">{caps.length}</span>}</div>
                {caps.length === 0 ? <div className="bcs-empty">{t('Nothing beyond running in its own channel.')}</div> : <Rows rows={caps} icon={<Check size={12} />} />}
            </section>
            {acts.length > 0 && (
                <section className="bcs-block">
                    <div className="bcs-head"><Users size={14} aria-hidden="true" /> {t('Who can')} <span className="bcs-sub">{t('at first; change it any time')}</span></div>
                    <Rows rows={acts} icon={<Users size={12} />} />
                    {acts.some(a => a.danger) && (
                        <div className="bcs-note bcs-note--danger" role="note"><AlertTriangle size={13} aria-hidden="true" /> {t('High risk ones let people remove things others added.')}</div>
                    )}
                </section>
            )}
            <section className="bcs-block">
                <div className="bcs-head"><EyeOff size={14} aria-hidden="true" /> {t('Can never see')} <span className="bcs-sub">{t('end-to-end encryption')}</span></div>
                <Rows rows={neverRows()} icon={<EyeOff size={12} />} />
            </section>
        </div>
    );
};

export const InstallConsentSheet: React.FC<{
    open: boolean;
    manifest: MiniappManifest | null;
    busy?: boolean;
    error?: string | null;
    onCancel: () => void;
    onInstall: () => void;
}> = ({ open, manifest, busy, error, onCancel, onInstall }) => {
    if (!manifest) return null;
    const desktop = appRunsOnDesktop(manifest.platforms);
    const phone = manifest.platforms.includes('phone');
    return (
        <ClModal open={open} onClose={onCancel} width={520} label={t('Add {app}', { app: manifest.name })} cardClassName="dlg-card">
            <DialogHeader
                icon={<AppTile appId={manifest.id} name={manifest.name} size={22} />}
                title={<span className="mapp-consent-title">{t('Add {app}', { app: manifest.name })} <MiniAppTag /></span>}
                subtitle={manifest.description}
            />
            <DialogBody>
                <div className="mapp-consent">
                    <DialogText>{desktop && phone ? t('It gets its own channel in the Apps section, and runs on each person\'s computer or phone, sealed off from the chat.')
                        : phone ? t('It gets its own channel in the Apps section, and runs on each person\'s phone, sealed off from the chat.')
                            : t('It gets its own channel in the Apps section, and runs on each person\'s computer, sealed off from the chat.')}</DialogText>
                    <div><PlatformPill platforms={manifest.platforms} /></div>
                    <MiniappConsentList manifest={manifest} />
                    {!(desktop && phone) && (
                        <DialogCallout icon={<Lock size={14} aria-hidden="true" />} tone="ok">{phone
                            ? t('People on a computer see it in the channel list, and are told to open it on their phone.')
                            : t('People on a phone see it in the channel list, and are told to open it on their computer.')}</DialogCallout>
                    )}
                </div>
            </DialogBody>
            {error && <DialogError>{error}</DialogError>}
            <DialogFooter hint={t('Everything listed is needed for it to work.')}>
                <ClButton variant="ghost" size="sm" onClick={onCancel}>{t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={onInstall} disabled={busy}>{busy ? t('Adding…') : t('Add app')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

// ── first-use consent (members) ─────────────────────────────────────────────

interface Pending { installId: string; app: string; appId: string; consent: string; resolve: (ok: boolean) => void }
let queue: Pending[] = [];
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** Asks the member once per install; resolves true if they agreed now or before. Declining is not remembered. */
export function requestMemberConsent(installId: string, appId: string, app: string, consent: string): Promise<boolean> {
    if (miniappsStore.hasConsent(installId, consent)) return Promise.resolve(true);
    if (!MEMBER_CONSENT_CAPABILITIES.includes(consent) || !MEMBER_CONSENT_TEXT[consent]) return Promise.resolve(false);
    return new Promise(resolve => { queue = [...queue, { installId, app, appId, consent, resolve }]; emit(); });
}

const MEMBER_CONSENT_TEXT: Record<string, (app: string) => { title: string; body: string; yes: string }> = {
    'media.youtube': (app) => ({
        title: t('Play videos in {app}?', { app }),
        body: t('{app} plays videos from sites such as YouTube and Twitch. A site sees your IP address when its video loads.', { app }),
        yes: t('Play videos'),
    }),
    'email': (app) => ({
        title: t('Let {app} email you?', { app }),
        body: t('{app} can email your account\'s confirmed address when something you sent is received or reviewed. The email says only that it happened, plus a short note written by this server\'s admins. You can turn it off here or from any email.', { app }),
        yes: t('Email me'),
    }),
};

export const MemberConsentHost: React.FC = () => {
    const q = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => queue, () => queue);
    const cur = q[0];
    if (!cur) return null;
    const text = MEMBER_CONSENT_TEXT[cur.consent](cur.app);
    const answer = (ok: boolean) => {
        if (ok) miniappsStore.giveConsent(cur.installId, cur.consent);
        // Every queued ask for the same install and consent gets the same answer.
        const same = queue.filter(p => p.installId === cur.installId && p.consent === cur.consent);
        queue = queue.filter(p => !same.includes(p));
        emit();
        for (const p of same) p.resolve(ok);
    };
    return <MemberConsentSheet open appId={cur.appId} app={cur.app} title={text.title} body={text.body} yes={text.yes} onAnswer={answer} />;
};

export const MemberConsentSheet: React.FC<{ open: boolean; appId: string; app: string; title: string; body: string; yes: string; onAnswer: (ok: boolean) => void }> = ({ open, appId, app, title, body, yes, onAnswer }) => (
    <ClModal open={open} onClose={() => onAnswer(false)} width={440} label={title} cardClassName="dlg-card">
        <DialogHeader icon={<AppTile appId={appId} name={app} size={22} />} title={title} subtitle={<span className="mapp-consent-title">{t('Asked by {app}', { app })} <MiniAppTag compact /></span>} />
        <DialogBody>
            <DialogText>{body}</DialogText>
            <div className="mapp-consent-small">{t('Cipherline only asks once on this computer.')}</div>
        </DialogBody>
        <DialogFooter hint={null}>
            <ClButton variant="ghost" size="sm" onClick={() => onAnswer(false)}>{t('Not now')}</ClButton>
            <ClButton size="sm" onClick={() => onAnswer(true)}>{yes}</ClButton>
        </DialogFooter>
    </ClModal>
);
