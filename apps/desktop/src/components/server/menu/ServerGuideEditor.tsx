import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Hash, ScrollText, Tags, X } from 'lucide-react';
import { INFO_CARD_LIMITS } from '@cipherline/shared';
import { ClButton, ClInput, ClSelect, ClTextarea } from '../../cl';
import { KitNote } from '../kit/ModKit';
import { useAuth } from '../../../contexts/AuthContext';
import { useToast } from '../../../contexts/ToastContext';
import { pinAsInfoCard, postContentNow } from '../../../utils/channelSeal';
import { invalidateInfoCards, type InfoCardRef } from '../../../utils/infoCards';
import { PIN_PARTIAL, mapPostError } from '../community/messages/messagesModel';
import {
    START_MAX, guideCardAttachmentIds, guideCardContent, guideEditFrom, guideEditProblems, guideEditUnchanged, type GuideChannel, type GuideEdit,
} from './serverGuideModel';
import type { ServerInfo } from '../../../hooks/useServers';
import { ServerGuideSwitch } from './ServerGuideSwitch';
import '../../../styles/server-menu.css';
import { t, tDynamic } from '../../../i18n';

/** Where Server Settings can be opened from the editor (the rules and role menus have their own full editors there). */
export type GuideSettingsTab = 'rules' | 'welcome';

/**
 * "Edit guide" (owner 2026-12-06, "we need to make that editable"): change the Server guide from the guide itself.
 *
 *   Welcome         the welcome card's title and text. Saving posts the new card in the same channel and pins it in place of the old one,
 *                   exactly like "Pin as info card" in Automations -> Messages (the card is an ordinary E2EE message; there is no
 *                   in-place edit for a pinned card). Accent colour, picture, buttons and look are carried over untouched.
 *   Where to start  the channels, in order, picked here; stored inside the encrypted card (`guide.start`), so the server never sees it.
 *   Rules, roles    shortcuts to their own editors in Server Settings.
 *   On / off        the guide itself can be switched off ("server guide should be optional"); that switch acts at once (ServerGuideSwitch).
 *
 * UX only: posting needs send rights in that channel, pinning needs Manage Server, and the server checks both.
 */
export const ServerGuideEditor: React.FC<{
    server: ServerInfo;
    token: string | null;
    userId: string | null;
    channels: readonly GuideChannel[];
    /** The welcome card now (null = none yet) and its decrypted content. */
    welcomeRef: InfoCardRef | null;
    welcomeContent: unknown;
    /** The "Where to start" list members see now (the editor starts from it). */
    shownStart: readonly GuideChannel[];
    onCancel: () => void;
    onSaved: () => void;
    /** Open Server Settings on a tab; absent = not available from here (the guide is for a server that is not the open one). */
    onOpenSettings?: (tab: GuideSettingsTab) => void;
}> = ({ server, token, userId, channels, welcomeRef, welcomeContent, shownStart, onCancel, onSaved, onOpenSettings }) => {
    const { deviceId } = useAuth();
    const toast = useToast();
    const initial = useMemo(() => guideEditFrom(welcomeContent, shownStart, server), [welcomeContent, shownStart, server]);
    const [e, setE] = useState<GuideEdit>(initial);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);

    const textChannels = useMemo(() => channels.filter(c => c.kind === 'text'), [channels]);
    const nameOf = (id: string) => textChannels.find(c => c.channel_id.toLowerCase() === id.toLowerCase())?.name ?? 'unknown channel';
    // No card yet: it goes in the channel new members land in (the system channel), else the first text channel; the moderator can change it.
    const defaultHome = welcomeRef?.channel_id
        ?? textChannels.find(c => server.system_channel_id && c.channel_id.toLowerCase() === server.system_channel_id.toLowerCase())?.channel_id
        ?? textChannels[0]?.channel_id ?? '';
    const [home, setHome] = useState(defaultHome);
    const homeId = welcomeRef?.channel_id ?? (textChannels.some(c => c.channel_id === home) ? home : defaultHome);

    const problems = guideEditProblems(e, !!homeId);
    const unchanged = !!welcomeRef && guideEditUnchanged(e, initial);
    const extras = (() => {
        const c = (welcomeContent as { card?: { buttons?: unknown[]; image?: unknown; style?: unknown; color?: unknown } } | null)?.card;
        return !!c && ((c.buttons?.length ?? 0) > 0 || !!c.image || !!c.style || !!c.color);
    })();

    const move = (i: number, by: -1 | 1) => setE(x => {
        const j = i + by;
        if (j < 0 || j >= x.start.length) return x;
        const start = [...x.start];
        [start[i], start[j]] = [start[j], start[i]];
        return { ...x, start };
    });
    const remove = (id: string) => setE(x => ({ ...x, start: x.start.filter(s => s !== id) }));
    const add = (id: string) => setE(x => (x.start.length >= START_MAX || x.start.includes(id) ? x : { ...x, start: [...x.start, id] }));
    const addable = textChannels.filter(c => !e.start.some(s => s.toLowerCase() === c.channel_id.toLowerCase()));

    const save = async () => {
        setTried(true);
        if (busy || problems.length > 0) return;
        if (unchanged) { onCancel(); return; }
        if (!token || !userId || !deviceId) { setErr(t('Sign in on this device to save the guide.')); return; }
        setBusy(true); setErr(null);
        let posted: string | null = null;
        try {
            const content = guideCardContent(welcomeContent, e);
            posted = await postContentNow(content, homeId, token, { userId, deviceId });
            if (!posted) throw new Error('The server did not return the new message.');
            const held = guideCardAttachmentIds(content);
            await (held.length
                ? pinAsInfoCard(server.server_id, homeId, posted, welcomeRef?.position ?? 'top', token, held)
                : pinAsInfoCard(server.server_id, homeId, posted, welcomeRef?.position ?? 'top', token));
            invalidateInfoCards(server.server_id);
            toast.push({ kind: 'success', message: t('Server guide saved.') });
            onSaved();
        } catch (x) {
            setErr(posted ? `${tDynamic(PIN_PARTIAL)} ${mapPostError(x).message}` : mapPostError(x).message);
        } finally { setBusy(false); }
    };

    return (
        <div className="spg-guide spg-edit" data-testid="server-guide-editor">
            <ServerGuideSwitch server={server} token={token} />
            <KitNote>
                {t('Saving posts the updated welcome card in')}{' '}<strong>#{homeId ? nameOf(homeId) : t('a text channel')}</strong> {' '}{t('and pins it in place of the old one. It is encrypted on your device, like any message.')}</KitNote>

            {/* ── Welcome ─────────────────────────────────────────────────────────── */}
            <section className="spg-sec" aria-labelledby="spg-edit-welcome-h">
                <h3 className="spg-h" id="spg-edit-welcome-h">{t('Welcome')}</h3>
                <div className="spg-field">
                    <label className="spg-label" htmlFor="spg-edit-title">{t('Title')}</label>
                    <ClInput id="spg-edit-title" value={e.title} maxLength={INFO_CARD_LIMITS.title} placeholder={t('Welcome to {serverName}', { serverName: server.name })}
                        error={tried && !e.title.trim()} onChange={ev => setE(x => ({ ...x, title: ev.target.value }))} data-testid="guide-edit-title" />
                </div>
                <div className="spg-field">
                    <label className="spg-label" htmlFor="spg-edit-body">{t('Text')}</label>
                    <ClTextarea id="spg-edit-body" rows={6} value={e.body} maxLength={INFO_CARD_LIMITS.body} placeholder={t('What should new members know first?')}
                        onChange={ev => setE(x => ({ ...x, body: ev.target.value }))} data-testid="guide-edit-body" />
                    <span className="spg-mini">{(extras ? t('{count} of {body}. Plain text. The card’s colour, picture, buttons and look stay as they are.', { count: e.body.length, body: INFO_CARD_LIMITS.body }) : t('{count} of {body}. Plain text.', { count: e.body.length, body: INFO_CARD_LIMITS.body }))}</span>
                </div>
                {!welcomeRef && textChannels.length > 1 && (
                    <div className="spg-field">
                        <span className="spg-label">{t('Post the welcome card in')}</span>
                        <ClSelect<string> ariaLabel={t('Channel for the welcome card')} value={homeId} onChange={setHome}
                            options={textChannels.map(c => ({ value: c.channel_id, label: `#${c.name}` }))} />
                    </div>
                )}
            </section>

            {/* ── Where to start ──────────────────────────────────────────────────── */}
            <section className="spg-sec" aria-labelledby="spg-edit-start-h">
                <div className="spg-h-row">
                    <h3 className="spg-h" id="spg-edit-start-h">{t('Where to start')}</h3>
                    <span className="spg-mini">{t('{count} of {START_MAX}', { count: e.start.length, START_MAX })}</span>
                </div>
                {e.start.length === 0
                    ? <p className="spg-text" data-testid="guide-edit-start-empty">{t('No channels. Add the ones a new member should open first.')}</p>
                    : (
                        <ol className="spg-start spg-start-edit" data-testid="guide-edit-start">
                            {e.start.map((id, i) => (
                                <li key={id} className="spg-start-erow">
                                    <Hash size={15} aria-hidden="true" />
                                    <span className="spg-start-name">{nameOf(id)}</span>
                                    <button type="button" className="mk-iconbtn" aria-label={t('Move #{id} up', { id: nameOf(id) })} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={15} /></button>
                                    <button type="button" className="mk-iconbtn" aria-label={t('Move #{id} down', { id: nameOf(id) })} disabled={i === e.start.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></button>
                                    <button type="button" className="mk-iconbtn" aria-label={t('Remove #{id}', { id: nameOf(id) })} onClick={() => remove(id)}><X size={15} /></button>
                                </li>
                            ))}
                        </ol>
                    )}
                <div className="spg-add">
                    <ClSelect<string> ariaLabel={t('Add a channel to Where to start')} value="" placeholder={e.start.length >= START_MAX ? t('Up to {START_MAX} channels', { START_MAX }) : t('Add a channel…')}
                        disabled={e.start.length >= START_MAX || addable.length === 0} onChange={add}
                        options={addable.map(c => ({ value: c.channel_id, label: `#${c.name}` }))} />
                </div>
                <span className="spg-mini">{t('“Choose your roles” is added on its own when the server has role menus.')}</span>
            </section>

            {/* ── Rules and roles: their own editors ──────────────────────────────── */}
            {onOpenSettings && (
                <section className="spg-sec" aria-labelledby="spg-edit-more-h">
                    <h3 className="spg-h" id="spg-edit-more-h">{t('Rules and roles')}</h3>
                    <ul className="spg-start">
                        <li><button type="button" className="spg-start-row" onClick={() => onOpenSettings('rules')} data-testid="guide-edit-rules">
                            <ScrollText size={15} aria-hidden="true" /><span className="spg-start-name">{t('Edit the rules')}</span><span className="spg-start-where">{t('Server settings')}</span><ChevronRight size={15} aria-hidden="true" className="spg-start-go" />
                        </button></li>
                        <li><button type="button" className="spg-start-row" onClick={() => onOpenSettings('welcome')} data-testid="guide-edit-roles">
                            <Tags size={15} aria-hidden="true" /><span className="spg-start-name">{t('Edit role menus')}</span><span className="spg-start-where">{t('Server settings')}</span><ChevronRight size={15} aria-hidden="true" className="spg-start-go" />
                        </button></li>
                    </ul>
                </section>
            )}

            {tried && problems.length > 0 && <ul className="spg-problems" role="alert" data-testid="guide-edit-problems">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
            {err && <p className="spg-agree-err" role="alert" data-testid="guide-edit-error">{err}</p>}
            <div className="spg-edit-actions">
                <ClButton size="sm" variant="ghost" onClick={onCancel} disabled={busy}>{t('Cancel')}</ClButton>
                <ClButton size="sm" variant="primary" loading={busy} disabled={busy} onClick={() => void save()}>{t('Save guide')}</ClButton>
            </div>
        </div>
    );
};

export default ServerGuideEditor;
