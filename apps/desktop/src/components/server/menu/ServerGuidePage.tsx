import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Hash, Tags } from 'lucide-react';
import { InfoCardView } from '../../messageCard/InfoCardView';
import { ModStateButton, ModStateRules, ModStateStatusPill } from '../../modstate/ModState';
import { KitNote } from '../kit/ModKit';
import { Skeleton } from '../safety/parts';
import { fetchMemberMenus } from '../community/roleMenuClaim';
import { useRulesAcceptance } from '../../../hooks/useRulesAcceptance';
import { listInfoCards, loadInfoCardContent } from '../../../utils/infoCards';
import * as copy from '../../../utils/modState/copy';
import { pickWelcomeCard, startChannels, type GuideChannel } from './serverGuideModel';
import type { ServerInfo } from '../../../hooks/useServers';
import '../../../styles/mod-kit.css';
import '../../../styles/server-menu.css';

type WelcomePhase =
    | { s: 'loading' }
    /** No pinned card: the server's description stands in, or the section is left out. */
    | { s: 'none' }
    | { s: 'ready'; content: unknown }
    /** The card exists but this device cannot read it yet (keys still syncing) or the read failed: retryable. */
    | { s: 'error' };

/**
 * The "Server guide" page (UX round 2026-12-02, screen 08): everything a member needs to find their feet, in one place instead of
 * spread across #welcome, #rules and #pick-your-roles.
 *
 *   Welcome         the server's welcome card (the info card it pinned; the same safe renderer as the chat), else its description
 *   Rules           the rules, whether you agreed, and the agree button when the server asks for it
 *   Where to start  the channels the welcome card names, and "Choose your roles" when the server has role menus
 *
 * The welcome card is fetched by id and decrypted on this device like any channel message (the server never sees it). Agreeing is
 * the same `POST rules/accept` the message box used; every open copy of the rules hook hears about it. UX only: the server is the gate.
 */
export const ServerGuidePage: React.FC<{
    server: ServerInfo;
    token: string | null;
    channels: readonly GuideChannel[];
    /** Scroll to the rules and put focus on the agree button (the "Read the rules" line in the message box's place). */
    focusRules?: boolean;
    onOpenChannel: (channelId: string) => void;
    onOpenRoles: () => void;
}> = ({ server, token, channels, focusRules, onOpenChannel, onOpenRoles }) => {
    const serverId = server.server_id;
    const rules = useRulesAcceptance(serverId, token, true);
    const [welcome, setWelcome] = useState<WelcomePhase>({ s: 'loading' });
    const [tick, setTick] = useState(0);
    const [hasMenus, setHasMenus] = useState(false);
    const rulesRef = useRef<HTMLElement>(null);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- signed out: nothing to read
        if (!token) { setWelcome({ s: 'none' }); return undefined; }
        let live = true;
        setWelcome({ s: 'loading' }); // a retry starts from the loading state
        (async () => {
            try {
                const list = await listInfoCards(serverId, token, { force: tick > 0 });
                const ref = pickWelcomeCard(list.cards, server.system_channel_id, channels);
                if (!live) return;
                if (!ref) { setWelcome({ s: 'none' }); return; }
                const r = await loadInfoCardContent(ref.channel_id, ref.message_id, token);
                if (!live) return;
                if (r.kind === 'ok') setWelcome({ s: 'ready', content: r.content });
                else setWelcome(r.kind === 'locked' ? { s: 'error' } : { s: 'none' });
            } catch { if (live) setWelcome({ s: 'error' }); }
        })();
        return () => { live = false; };
        // `channels` is read for ordering only; a new channel list must not refetch the card.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [serverId, token, server.system_channel_id, tick]);

    useEffect(() => {
        if (!token) return undefined;
        let live = true;
        fetchMemberMenus(serverId, token).then(m => { if (live) setHasMenus(!!m && m.length > 0); }).catch(() => undefined);
        return () => { live = false; };
    }, [serverId, token]);

    // "Read the rules": once the rules are on screen, bring them into view and put focus on the agree button (or the heading).
    const focusedOnce = useRef(false);
    useEffect(() => {
        if (!focusRules || focusedOnce.current || rules.status !== 'ready') return;
        focusedOnce.current = true;
        const t = setTimeout(() => {
            const sec = rulesRef.current;
            if (!sec) return;
            sec.scrollIntoView?.({ block: 'start' });
            (sec.querySelector<HTMLElement>('[data-guide-agree] button') ?? sec.querySelector<HTMLElement>('h3'))?.focus();
        }, 60);
        return () => clearTimeout(t);
    }, [focusRules, rules.status]);

    const start = startChannels(welcome.s === 'ready' ? welcome.content : null, channels, server.system_channel_id);
    const description = server.description?.trim() || '';
    const card = rules.card;

    return (
        <div className="spg-guide" data-testid="server-guide">
            {/* ── Welcome ─────────────────────────────────────────────────────────── */}
            {(welcome.s !== 'none' || description) && (
                <section className="spg-sec" aria-labelledby="spg-welcome-h">
                    <h3 className="spg-h" id="spg-welcome-h">Welcome</h3>
                    {welcome.s === 'loading' && <Skeleton rows={2} label="Loading the welcome card" />}
                    {welcome.s === 'ready' && <InfoCardView content={welcome.content} testId="guide-welcome-card" server={{ serverId, token }} />}
                    {welcome.s === 'none' && <p className="spg-text" data-testid="guide-description">{description}</p>}
                    {welcome.s === 'error' && (
                        <KitNote tone="info" action={<button type="button" className="mk-link is-strong" onClick={() => setTick(t => t + 1)}>Try again</button>}>
                            <span data-testid="guide-welcome-error">The welcome card could not be opened on this device yet.</span>
                        </KitNote>
                    )}
                </section>
            )}

            {/* ── Rules ───────────────────────────────────────────────────────────── */}
            <section className="spg-sec" aria-labelledby="spg-rules-h" ref={rulesRef} data-testid="guide-rules">
                <div className="spg-h-row">
                    <h3 className="spg-h" id="spg-rules-h" tabIndex={-1}>Rules</h3>
                    {card?.gate && (card.accepted
                        ? <ModStateStatusPill tone="info"><Check size={13} aria-hidden="true" /> You agreed</ModStateStatusPill>
                        : <ModStateStatusPill tone="wait">Not agreed yet</ModStateStatusPill>)}
                </div>
                {(rules.status === 'loading' || rules.status === 'idle') && <Skeleton rows={3} label="Loading the rules" />}
                {rules.status === 'failed' && (
                    <KitNote tone="blocked" action={<button type="button" className="mk-link is-strong" onClick={() => void rules.reload()}>Retry</button>}>
                        <span role="alert" data-testid="guide-rules-error">The rules did not load.</span>
                    </KitNote>
                )}
                {rules.status === 'ready' && card && (
                    <>
                        {card.rules.length > 0
                            ? <ModStateRules rules={card.rules} />
                            : <p className="spg-text" data-testid="guide-rules-empty">The moderators haven’t written any rules yet.</p>}
                        {card.gate && !card.accepted && (
                            <div className="spg-agree" data-guide-agree="" data-testid="guide-rules-agree">
                                <span className={rules.error ? 'spg-agree-err' : 'spg-agree-note'} role={rules.error ? 'alert' : undefined}>{rules.error ?? copy.RULES_GATE_FOOT}</span>
                                <ModStateButton primary onClick={() => void rules.accept()} disabled={rules.busy}>{rules.busy ? 'Saving…' : copy.RULES_ACCEPT}</ModStateButton>
                            </div>
                        )}
                        {card.gate && card.accepted && (
                            <p className="spg-agreed" role="status" data-testid="guide-rules-agreed"><Check size={14} aria-hidden="true" /> {copy.RULES_AGREED} You can chat.</p>
                        )}
                    </>
                )}
            </section>

            {/* ── Where to start ──────────────────────────────────────────────────── */}
            {(start.length > 0 || hasMenus) && (
                <section className="spg-sec" aria-labelledby="spg-start-h">
                    <h3 className="spg-h" id="spg-start-h">Where to start</h3>
                    <ul className="spg-start" data-testid="guide-start">
                        {hasMenus && (
                            <li><button type="button" className="spg-start-row" onClick={onOpenRoles} data-testid="guide-start-roles">
                                <Tags size={15} aria-hidden="true" /><span className="spg-start-name">Choose your roles</span><ChevronRight size={15} aria-hidden="true" className="spg-start-go" />
                            </button></li>
                        )}
                        {start.map(c => (
                            <li key={c.channel_id}><button type="button" className="spg-start-row" onClick={() => onOpenChannel(c.channel_id)} data-testid="guide-start-channel">
                                <Hash size={15} aria-hidden="true" /><span className="spg-start-name">{c.name}</span><ChevronRight size={15} aria-hidden="true" className="spg-start-go" />
                            </button></li>
                        ))}
                    </ul>
                </section>
            )}
        </div>
    );
};

export default ServerGuidePage;
