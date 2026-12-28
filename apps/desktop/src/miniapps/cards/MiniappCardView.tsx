/* eslint-disable react-refresh/only-export-components -- small helpers live beside the components they serve; hot reload of this file is not needed */
/**
 * An app card in chat (contract §9.5): a member's own encrypted message, drawn with the app's tile, the APP tag and
 * "via <App>" so nobody mistakes it for something the member typed or for a person. The button opens the app's
 * channel at the card's session and hands the app the payload; it never opens a link. Plain text only.
 *
 * A card for a room (§19.4) is drawn live by RoomInviteCard instead.
 */
import { useAppsClosed } from '../usable';
import React, { useEffect, useRef, useState } from 'react';
import { ViaLine } from './ViaLine';
import { ClButton } from '../../components/cl';
import { InviteCard } from '../../components/invite/InviteCard';
import { AppInviteIcon, knownServer } from '../../components/invite/AppInviteIcon';
import { useInviteMotion } from '../../components/invite/useInviteMotion';
import type { InviteApp } from '../../components/server/ServerInviteEmbed';
import { parseMiniappCard } from './cardModel';
import { openMiniapp, registerMiniappNavigator } from './openMiniapp';
import { painted, useTooSoon } from './cardPress';
import { openAfterJoin } from './afterJoin';
import { RoomInviteCard } from './RoomInviteCard';
import { FiveResultCard } from './FiveResultCard';
import { DrawingPicture } from './DrawingPicture';
import { dataLook } from './dataLook';
import { formOfPayload, useNotForMe } from './formAccess';
import { miniappsSessionToken } from './sendCard';
import { useCardDone } from './cardDone';
import { miniappsIdentity } from '../runtime/records';
import { CardImage } from '../../components/messageCard/InfoCardView';
import { PageStandIn } from './PageStandIn';
import { LiveCardLine } from '../abilities/small/LiveCardLine';
import { EmojiText } from '../emoji/EmojiText';
import { roomInviteOf } from './roomStore';
import { mentionsLinks } from '../mentions/host';
import { t } from '../../i18n';
import { installRunsHere, OnlyForPhones } from '../platforms';
import '../ui/miniapps.css';

/** Display names of Cipherline's own apps (the card carries only the id). */
const NAMES: Record<string, string> = {
    get 'cl.watchparty'() { return t('Watch Party'); },
    get 'cl.calendar'() { return t('Event Calendar'); },
    get 'cl.boardnight'() { return t('Table Flip'); },
    get 'cl.kiosk'() { return t('Kiosk'); },
    get 'cl.forum'() { return t('Forum'); },
    get 'cl.forms'() { return t('Forms'); },
    get 'cl.verification'() { return t('Verification'); },
    get 'cl.wordnight'() { return t('Word Noodle'); },
    get 'cl.partynight'() { return t('Party Box'); },
};
/** `fallback`: what the server calls it, for apps that are not Cipherline's own. */
export const miniappDisplayName = (appId: string, fallback?: string | null): string => NAMES[appId] ?? (fallback || t('App'));

export { openMiniapp, registerMiniappNavigator };

/**
 * In a server channel `serverId` is that channel's server. In a DM or group chat it is null and the card names its
 * server (`server_id`, owner 2026-12-20): a member of it gets Join; anyone else gets the card's server invite when
 * the sender could make one (`renderInvite` draws it as the chat draws any invite), or is told they are not part of
 * that server, with nothing to press.
 */
export const MiniappCardView: React.FC<{ content: unknown; serverId: string | null; renderInvite?: (code: string, app: InviteApp) => React.ReactNode;
    /** Who sent the message, for a card about them (a puzzle result). */
    player?: { name: string; mine: boolean; avatar?: React.ReactNode };
    /** A picture the card's app put with it (`image`), drawn 16:9 above the card by whoever can load it. */
    picture?: React.ReactNode }> = ({ content, serverId, renderInvite, player, picture }) => {
    const box = useRef<HTMLDivElement>(null);
    const closed = useAppsClosed(miniappsSessionToken());
    const motion = useInviteMotion(box);
    const card = parseMiniappCard(content);
    const [busy, setBusy] = useState(false);
    const tooSoon = useTooSoon();
    const five = card?.data?.kind === 'five' ? card.data : null;
    const drawing = card?.data?.kind === 'drawing' ? card.data : null;
    const played = useCardDone(miniappsIdentity()?.userId ?? null, card?.install_id ?? '', five?.day ?? 0, five?.lang ?? '');
    const form = card?.data?.kind === 'form' ? formOfPayload(card.button.payload) : null;
    const notForMe = useNotForMe(miniappsSessionToken(), card?.install_id ?? '', form);
    // Every hook stays above the returns below: "apps are off" can arrive after a card has been drawn.
    const outsider = !closed && !!card?.server_id && serverId !== card.server_id && !mentionsLinks()?.findApp?.(card.install_id);
    const [, look] = useState(0);
    useEffect(() => {
        if (!outsider) return;
        const id = setInterval(() => look((n) => n + 1), 1_000);
        return () => clearInterval(id);
    }, [outsider]);
    // A card somebody else's app put in an ordinary chat: nothing of the app, and nothing to press.
    if (closed) return <div className="mapp-card mapp-card--bad" data-testid="mapp-card-closed">{t('Apps are not available.')}</div>;
    if (!card) return <div className="mapp-card mapp-card--bad">{t('This app card could not be shown.')}</div>;
    // A card that left its app's server (a DM, a group chat, another server's channel) names it.
    const inDm = !!card.server_id && serverId !== card.server_id;
    const known = mentionsLinks()?.findApp?.(card.install_id) ?? null;
    const where = inDm ? known : null;
    // Which app this is, is what the server's own channel says: the card's sender could write any app's name on it.
    const appId = known?.appId || card.app_id;
    const app = miniappDisplayName(appId, known?.name);
    const target = inDm ? where?.serverId ?? null : serverId;
    // In the server, but the app is not in what this device holds of it: the channels are still on their way, or they can't see it.
    const myServer = outsider ? mentionsLinks()?.servers?.().find((x) => x.serverId === card.server_id) ?? null : null;
    const open = async () => {
        if (!target || busy || tooSoon()) return;
        setBusy(true);
        await painted();
        openMiniapp(target, card.install_id, card.button.payload, card.session_id ?? null);
        setBusy(false);
    };
    const invite = roomInviteOf(card.button.payload);
    if (invite && !outsider) {
        return <RoomInviteCard installId={card.install_id} appId={appId} appName={app} invite={invite} serverId={target} serverName={where?.serverName ?? null} title={card.rich_title ?? card.title} body={card.rich_body ?? card.body} />;
    }
    // Somebody outside the server, with its invite: one card, the server's invite with the app on it.
    if (outsider && !myServer && card.invite && renderInvite) {
        return (
            <div
                className="mapp-card" data-app={appId} data-testid="mapp-card-outside"
                onClickCapture={(e) => { if ((e.target as Element).closest('button')) openAfterJoin({ installId: card.install_id, payload: card.button.payload, sessionId: card.session_id ?? null }); }}
            >
                {renderInvite(card.invite, { appId, name: app, title: card.title })}
            </div>
        );
    }
    const serverName = knownServer(target)?.name ?? where?.serverName;
    const here = installRunsHere(card.install_id);
    const button = (label: string) => outsider || !here ? undefined : (
        <ClButton size="sm" className="inv-btn" onClick={() => void open()} disabled={!target || busy || notForMe} loading={busy}
            // Many cards say the same word on their button: out loud it is the word and which card.
            ariaLabel={t('{label}: {title}', { label, title: card.title })}>
            {label}
        </ClButton>
    );
    const notIn = !here ? <OnlyForPhones /> : outsider && (myServer
        ? <div className="inv-status" role="status">{mentionsLinks()?.channels(myServer.serverId).length ? t('You can\'t open this app in {server}.', { server: myServer.name }) : t('Loading {server}…', { server: myServer.name })}</div>
        : <div className="inv-status" role="note">{t('You are not part of the server this is in.')}</div>);
    if (five) {
        return (
            <div ref={box} className="mapp-card">
                <FiveResultCard data={five} appId={appId} appName={app} serverName={serverName} player={player} done={played || !!player?.mine} action={button} note={notIn} />
            </div>
        );
    }
    const drawn = card.data && card.data.kind !== 'drawing' && card.data.kind !== 'five' ? dataLook(card.data, target) : null;
    const said = card.rich_body ?? card.body;
    const words = drawn?.words ? drawn.words(said) : said;
    return (
        <InviteCard
            ref={box} className={`mapp-card${drawn ? ` ${drawn.cls}` : ''}`} data-app={appId} data-testid={outsider ? 'mapp-card-outside' : undefined}
            icon={drawn?.icon ?? <AppInviteIcon serverId={target} appId={appId} appName={app} animate={motion.animate} still={motion.still} />}
            banner={drawn?.banner}
            title={drawing ? drawing.word : <EmojiText text={card.rich_title ?? card.title} serverId={target} />} titleText={card.title}
            action={button(card.button.label)}
            picture={drawing ? <DrawingPicture ops={drawing.ops} label={t('Drawing of {word} by {name}', { word: drawing.word, name: drawing.by })} />
                // A card about a website (§27): the sharer's picture of it, or a drawn tile with its name.
                : card.site ? (
                    <div className="inv-page">
                        {card.picture ? <CardImage image={card.picture} serverId={target ?? undefined} /> : <PageStandIn site={card.site} />}
                        {card.picture && <span className="inv-page-site">{card.site}</span>}
                    </div>
                ) : picture}
        >
            <ViaLine app={app} serverName={serverName} />
            {drawing
                ? <div className="inv-desc" dir="auto">{t('Drawn by {name}', { name: drawing.by })}</div>
                : words && !drawn?.noBody && <div className="inv-desc" dir="auto"><EmojiText text={words} serverId={target} /></div>}
            {drawn?.lines}
            {card.live && !outsider && <LiveCardLine installId={card.install_id} live={card.live} />}
            {notForMe && <div className="inv-status" role="note">{t('This form is for other people')}</div>}
            {notIn}
        </InviteCard>
    );
};
