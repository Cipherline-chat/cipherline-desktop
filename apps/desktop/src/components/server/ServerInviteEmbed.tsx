/**
 * ServerInviteEmbed — rich card rendered inline in chat when a message
 * contains `{ type: 'server_invite', code }`.
 *
 * One shape (components/invite/InviteCard) for every state: the server's icon (animated icons play while the card is on
 * screen), its name, how many members, what it says about itself, and one button:
 *   loading      — "Loading invite…" while fetching preview
 *   valid        — Join
 *   joined       — already a member (or my own invite) → Open
 *   waiting / turned down — my request to join, said plainly; the button opens the join dialog
 *   invalid      — the server said not found / expired / used up → "Invite expired". The ONLY state that says expired.
 *   error        — couldn't load (rate limited, offline, 5xx — auto-retried by
 *                  useInvitePreview before it gets here) → "Couldn't load" + Try again
 * With `app` it is the invite a member outside an app's server gets: the app's tile on the server's icon.
 *
 * Every state that is not a server card shows the invite link itself. A bare
 * invite link is hidden from the message text when the card renders
 * (utils/formatting/inviteLinks.ts), and a `server_invite` message has no text
 * at all, so for a message that is ONLY an invite the card is the whole
 * message: a skeleton or a status line without the link left the sender
 * looking at a row with nothing of what he sent in it, and he sent it again.
 *
 * The preview is not asked for until the card is near the viewport
 * (useNearViewport), and every card shares one cached, rate-aware lookup
 * (utils/invitePreviewCache.ts).
 */

import { openInviteKeysAfterJoin } from '../../utils/inviteKeySecret';
import { acceptWithGates } from '../../utils/safety';
import React, { useRef, useState } from 'react';
import axios from 'axios';
import { ServerCrash, Ticket } from 'lucide-react';
import { apiUrl } from '../../utils/apiPath';
import { useWaitingFor } from '../../hooks/useWaiting';
import { isDenied } from '../../utils/modState/waitingStore';
import { ServerIcon } from './ServerIcon';
import { useContextMenu } from '../../hooks/useContextMenu';
import { useInvitePreview, type InvitePreview } from '../../hooks/useInvitePreview';
import { useEncryptedAvatar, avatarUrlMime } from '../../hooks/useEncryptedAvatar';
import { useStillGate } from '../../utils/animatedImage';
import { safeImageSrc } from '../../utils/safeMediaUrl';
import { InviteCard } from '../invite/InviteCard';
import { useInviteMotion } from '../invite/useInviteMotion';
import { AppTile, MiniAppTag } from '../../miniapps/ui/AppIdentity';
import { useNearViewport } from '../../hooks/useNearViewport';
import type { ServerInfo } from '../../hooks/useServers';
import { ClButton } from '../cl';
import { copyText } from '../../utils/clipboard';
import { useToast } from '../../contexts/ToastContext';
import { t } from '../../i18n';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
    code: string;
    token: string | null;
    /** Current user's server list — used to detect "already a member". */
    servers: ServerInfo[];
    onJoin: (serverId: string, serverName: string) => void;
    /** Opens THE join dialog for this invite (components/server/JoinServerModal.tsx): preview, then Join, with its calm waiting /
     *  too-new states and the rules step. When a host provides it, the card's Join goes there instead of joining in place
     *  (owner 2026-12-02: one join dialog everywhere). */
    onOpenInvite?: (code: string) => void;
    /** I sent this invite. */
    mine?: boolean;
    /** The invite to an app's server that came with its card (somebody outside it, in a DM or group chat). */
    app?: InviteApp;
}

export interface InviteApp { appId: string; name: string; title: string }

const BANNER_KIND = { kind: 'banner' } as const;

/** The server's banner, moving by the same rule as its icon. A picture that cannot be read leaves the plain strip. */
const ServerBanner: React.FC<{ preview: InvitePreview; token: string | null; moving: boolean }> = ({ preview, token, moving }) => {
    const full = safeImageSrc(useEncryptedAvatar(preview.server_banner, token, { keyB64: preview.server_banner_key_b64!, nonceB64: preview.server_banner_nonce_b64! }, BANNER_KIND)) ?? null;
    const url = useStillGate(full, avatarUrlMime(full), moving);
    const [broken, setBroken] = useState<string | null>(null);
    return url && broken !== url ? <img src={url} alt="" onError={() => setBroken(url)} /> : null;
};

// ── Component ─────────────────────────────────────────────────────────────────

export const ServerInviteEmbed: React.FC<Props> = ({ code, token, servers, onJoin, onOpenInvite, mine = false, app }) => {
    const boxRef = useRef<HTMLDivElement>(null);
    const near = useNearViewport(boxRef);
    const { preview, state, reload } = useInvitePreview(code, token, servers, { enabled: near });
    // My own request for this server: still waiting, or turned down in the last day (utils/modState/waitingStore). The card says so
    // instead of offering Join again; its button opens the join dialog, which explains.
    const myRequest = useWaitingFor(preview?.server_id ?? null);
    const [joining, setJoining]   = useState(false);
    const [joinError, setJoinError] = useState<string | null>(null);
    const ctx = useContextMenu();
    const toast = useToast();
    const motion = useInviteMotion(boxRef);

    const inviteUrl = `https://cipherline.chat/invite/${code}`;
    // The link as the sender wrote it (minus the scheme): shown in every state
    // that is not a server card, so the message is never an empty box.
    const linkLine = (
        <div className="inv-line inv-cut select-text" title={inviteUrl} data-invite-link dir="ltr">
            {inviteUrl.replace(/^https:\/\//, '')}
        </div>
    );
    const handleContextMenu = (e: React.MouseEvent) => {
        ctx.open(e, [
            {
                label: t('Copy Invite Link'),
                onSelect: () => {
                    // The link is printed on the card (linkLine), so a failed copy is still recoverable.
                    void copyText(inviteUrl).then(ok => toast.push(ok
                        ? { kind: 'success', message: t('Invite link copied.') }
                        : { kind: 'error', message: t('Could not copy. Select the link on the card and copy it yourself.') }));
                },
            },
        ]);
    };

    // ── Join ──────────────────────────────────────────────────────────────────

    const handleJoin = async () => {
        if (!token || !preview || joining) return;
        setJoining(true);
        setJoinError(null);
        try {
            const outcome = await acceptWithGates(
                (body) => axios.post(apiUrl`/invites/${code}/accept`, body, { headers: { Authorization: `Bearer ${token}` } }),
                window.electronAPI?.solvePow,
            );
            // A queued join is shown as a plain note in the card (the full waiting screen is the invite prompt's).
            if (outcome.kind === 'pending') { setJoinError(t('Your request to join {value} was sent. A moderator needs to approve it; we will tell you when they do.', { value: outcome.serverName ?? 'this server' })); return; }
            if (outcome.kind === 'error') { setJoinError(outcome.message); return; }
            // See the identical fix in JoinServerModal: `state` belongs to
            // useInvitePreview and has no setter, so this referenced an
            // undeclared name and threw right after a SUCCESSFUL join —
            // surfacing "Failed to join" and skipping onJoin(), which is what
            // made the joined server only appear after a restart. The hook
            // reconciles to 'joined' on its own once `servers` includes it.
            await openInviteKeysAfterJoin(token, preview.server_id, code);
            onJoin(preview.server_id, preview.server_name);
        } catch (e: unknown) {
            const msg = axios.isAxiosError(e) ? e.response?.data?.message : undefined;
            if (!axios.isAxiosError(e)) console.error('[ServerInviteEmbed] join threw:', e);
            setJoinError(msg ?? t('Failed to join'));
        } finally {
            setJoining(false);
        }
    };

    // ── Derived invite metadata ───────────────────────────────────────────────
    // Both round DOWN and stop at "soon"/"expired" rather than counting
    // seconds — a live-ticking countdown in a chat transcript would be noise,
    // and the card doesn't re-render on a timer anyway.
    const expiryLabel = (() => {
        if (!preview?.expires_at) return null;
        const ms = Date.parse(preview.expires_at) - Date.now();
        if (!Number.isFinite(ms)) return null;
        if (ms <= 0) return t('Expired');
        const days = Math.floor(ms / 86_400_000);
        if (days >= 1) return t('Expires in {days}d', { days });
        const hours = Math.floor(ms / 3_600_000);
        if (hours >= 1) return t('Expires in {hours}h', { hours });
        return t('Expires soon');
    })();

    const usesLabel = (() => {
        if (!preview?.max_uses) return null;      // null/0 = unlimited, nothing to say
        const left = Math.max(0, preview.max_uses - (preview.uses ?? 0));
        return t('{left, plural, one {# use left} other {# uses left}}', { left });
    })();

    // ── Render ────────────────────────────────────────────────────────────────

    const tile = app ? <span className="inv-badge"><AppTile appId={app.appId} name={app.name} size={20} /></span> : null;
    const glyph = (icon: React.ReactNode) => <><span className="inv-glyph">{icon}</span>{tile}</>;
    const via = app && <div className="inv-line"><span>{t('via {app}', { app: app.name })}</span><MiniAppTag compact /></div>;

    const cardContent = (() => {
        if (state === 'loading') {
            return (
                <InviteCard aria-busy="true" icon={<span className="inv-skel inv-skel--icon" />} title={app?.title ?? t('Loading invite…')}>
                    {via}
                    <span className="inv-skel inv-skel--line" aria-hidden="true" />
                    {linkLine}
                </InviteCard>
            );
        }

        if (state === 'invalid') {
            return (
                <InviteCard dead icon={glyph(<ServerCrash size={20} />)} title={t('Invite expired')}>
                    {via}
                    <div className="inv-line">{t('This invite link is no longer valid.')}</div>
                    {linkLine}
                </InviteCard>
            );
        }

        if (state === 'error' || !preview) {
            // Not a dead invite: we could not find out (rate limited, offline,
            // a server error), and useInvitePreview already retried quietly.
            // So it looks like a card that is still there, with Try again.
            return (
                <InviteCard
                    icon={glyph(<Ticket size={20} />)} title={t('Couldn’t load this invite')}
                    action={<ClButton size="sm" variant="ghost" className="inv-btn" onClick={reload}>{t('Try again')}</ClButton>}
                >
                    {via}
                    {typeof navigator !== 'undefined' && navigator.onLine === false && <div className="inv-line" role="status">{t('You’re offline.')}</div>}
                    {linkLine}
                </InviteCard>
            );
        }

        const joined = state === 'joined';
        const request = !joined && myRequest ? (isDenied(myRequest) ? 'denied' : 'waiting') : null;
        const hasBanner = !!(preview.server_banner && preview.server_banner_key_b64 && preview.server_banner_nonce_b64);
        const members = t('{member_count2, plural, one {{member_count} member} other {{member_count} members}}', { member_count: preview.member_count.toLocaleString(), member_count2: preview.member_count });
        const action = joined ? (
            <ClButton size="sm" variant="ghost" className="inv-btn" ariaLabel={t('Open {server}', { server: preview.server_name })} onClick={() => onJoin(preview.server_id, preview.server_name)}>
                {t('Open')}
            </ClButton>
        ) : request ? (
            <ClButton size="sm" variant="ghost" className="inv-btn" onClick={onOpenInvite ? () => onOpenInvite(code) : undefined} disabled={!onOpenInvite}>
                {request === 'denied' ? t('Request turned down') : t('Waiting for approval')}
            </ClButton>
        ) : (
            <ClButton
                size="sm" className="inv-btn"
                ariaLabel={joinError ? t('Try again: join {server}', { server: preview.server_name }) : t('Join {server}', { server: preview.server_name })}
                onClick={onOpenInvite ? () => onOpenInvite(code) : handleJoin}
                disabled={joining || !token}
                loading={joining}
            >
                {joining ? t('Joining…') : joinError ? t('Try again') : t('Join')}
            </ClButton>
        );
        return (
            <InviteCard
                data-request={request ?? undefined}
                banner={hasBanner ? <ServerBanner preview={preview} token={token} moving={motion.animate} /> : undefined}
                icon={(
                    <>
                        <ServerIcon
                            serverId={preview.server_id}
                            name={preview.server_name}
                            attachmentId={preview.server_icon}
                            keyB64={preview.server_icon_key_b64}
                            nonceB64={preview.server_icon_nonce_b64}
                            token={token}
                            animate={motion.animate}
                            still={motion.still}
                            className="inv-servericon"
                        />
                        {tile}
                    </>
                )}
                title={app?.title ?? preview.server_name}
                titleText={app?.title ?? preview.server_name}
                action={action}
            >
                {app ? (
                    <>
                        {via}
                        <div className="inv-line"><span>{t('In {server}', { server: preview.server_name })}</span><span>· {members}</span></div>
                        {!joined && <div className="inv-status">{t('Join the server to get in.')}</div>}
                    </>
                ) : (
                    <>
                        {/* Names the thing before its details, so an invite reads as one at a glance in a busy channel. */}
                        <div className="inv-line">
                            <span>{mine ? t('Sent by you') : t('Server invite')}</span>
                            <span>· {members}</span>
                        </div>
                        {preview.server_description && <div className="inv-desc" dir="auto">{preview.server_description}</div>}
                        {/* How long it keeps working: the difference between "a link" and knowing it is about to stop. */}
                        {(!joined || mine) && (expiryLabel || usesLabel) && (
                            <div className="inv-line">
                                {expiryLabel && <span>{expiryLabel}</span>}
                                {usesLabel && <span>{expiryLabel ? '· ' : ''}{usesLabel}</span>}
                            </div>
                        )}
                        {joined && !mine && <div className="inv-status">{t('You’re already in this server')}</div>}
                    </>
                )}
                {request && <div className="inv-status" role="status">{request === 'denied' ? t('Your request wasn’t accepted') : t('Waiting for a moderator')}</div>}
                {joinError && <div className="inv-status inv-status--err" role="status">{joinError}</div>}
            </InviteCard>
        );
    })();

    return (
        <>
            {/* Wrap in a div so onContextMenu fires wherever the user right-clicks
                the card — even over its border/padding area. */}
            <div ref={boxRef} className="mt-1 select-none inv-embed" onContextMenu={handleContextMenu} data-invite-state={state}>
                {cardContent}
            </div>
            {ctx.menu}
        </>
    );
};
