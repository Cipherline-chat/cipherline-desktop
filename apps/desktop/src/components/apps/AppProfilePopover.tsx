/**
 * A bot's profile card in a popover, opened from the bot's picture or name on its post (contract 9.5.e) or from the
 * member list (9.5.f): banner, picture, name + BOT tag, status line, bio, and "Report profile". The public profile
 * (`GET /applications/:aid/public`) is cached for 3 minutes per bot and re-read on open after that, so a changed status
 * shows the next time the card opens; until it arrives the card shows what the caller already knows.
 *
 * Keyboard: opens with focus inside, Esc closes and returns focus to the trigger; a click outside closes.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Flag } from 'lucide-react';
import { Bots } from '@cipherline/shared';
import { computeMenuPlacement } from '../cl';
import { appsApi } from '../../utils/apps/appsApi';
import { appsSession } from '../../utils/apps/appsClient';
import { parseAppImage, type AppImage } from '../../utils/apps/appImages';
import { safeAppName } from '../../utils/apps/appMessageModel';
import { AppProfileCard } from './AppIdentity';
import { ReportBotProfileDialog } from './ReportBotProfileDialog';
import { useEscape } from '../../hooks/useEscape';
import { t } from '../../i18n';

interface PublicProfile {
    name: string | null; description: string | null; icon: AppImage | null; banner: AppImage | null; verified: boolean | null;
    status: Bots.BotStatus | null; botUserId: string | null;
}
/** 9.5.f: kept 3 minutes, then re-read on the next open (status lines change; no live push to members). */
export const PROFILE_TTL_MS = 3 * 60_000;
const profiles = new Map<string, { at: number; p: Promise<PublicProfile | null> }>();

/** Parses the public profile additively: unknown or malformed fields are simply absent. */
function parsePublicProfile(raw: unknown): PublicProfile | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    return {
        name: typeof r.name === 'string' ? r.name : null,
        description: typeof r.description === 'string' ? r.description : null,
        icon: parseAppImage(r.icon),
        banner: parseAppImage(r.banner),
        verified: typeof r.verified === 'boolean' ? r.verified : null,
        status: Bots.parseBotStatus(r.cl_status),
        botUserId: r.bot && typeof r.bot === 'object' && typeof (r.bot as { id?: unknown }).id === 'string' ? (r.bot as { id: string }).id : null,
    };
}

export function loadProfile(appId: string, now = Date.now()): Promise<PublicProfile | null> {
    const hit = profiles.get(appId);
    if (hit && now - hit.at <= PROFILE_TTL_MS) return hit.p;
    const token = appsSession()?.token;
    if (!token) return hit?.p ?? Promise.resolve(null);
    const p = appsApi.publicProfile(token, appId).then(parsePublicProfile)
        .catch(() => { profiles.delete(appId); return null; })
        .then((v) => v ?? hit?.p ?? null); // a failed re-read keeps the old copy
    profiles.set(appId, { at: now, p });
    return p;
}

export const AppProfilePopover: React.FC<{
    appId: string;
    name: string;
    verified?: boolean;
    icon?: AppImage | null;
    /** 9.5.f: what the caller already knows (member list), drawn until the profile arrives. */
    status?: Bots.BotStatus | null;
    description?: string | null;
    botUserId?: string | null;
    anchor: HTMLElement;
    onClose: () => void;
}> = ({ appId, name, verified, icon, status, description, botUserId, anchor, onClose }) => {
    const [prof, setProf] = useState<PublicProfile | null>(null);
    const [reporting, setReporting] = useState(false);
    const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        let live = true;
        // Draw the last copy at once (possibly stale), then whatever the (re-)read returns.
        const prev = profiles.get(appId);
        if (prev) void prev.p.then((p) => { if (live && p) setProf(p); });
        void loadProfile(appId).then((p) => { if (live && p) setProf(p); });
        return () => { live = false; };
    }, [appId]);

    useLayoutEffect(() => {
        const place = () => {
            const el = ref.current;
            if (!el) return;
            const a = anchor.getBoundingClientRect();
            const trigger = { left: a.right + 8, right: a.right + 8, top: a.top, bottom: a.top };
            const p = computeMenuPlacement(trigger, el.scrollHeight, { width: innerWidth, height: innerHeight }, { contentWidth: 300, gap: 0 });
            setPos(p.openUp ? { left: p.left, bottom: p.bottom, maxHeight: p.maxHeight } : { left: p.left, top: p.top, maxHeight: p.maxHeight });
        };
        place();
        addEventListener('resize', place);
        return () => removeEventListener('resize', place);
    }, [anchor, prof]);

    useEffect(() => {
        if (reporting) return; // the report dialog owns Escape and clicks while it is open
        ref.current?.focus();
        const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose(); };
        document.addEventListener('mousedown', down, true);
        return () => { document.removeEventListener('mousedown', down, true); };
    }, [anchor, onClose, reporting]);

    // Escape closes the card through the shared stack (the report dialog, when open, owns Escape instead).
    useEscape(() => { onClose(); anchor.focus(); }, !reporting);

    const shownName = safeAppName(prof?.name ?? name, t('Bot'));
    const reportId = prof?.botUserId ?? botUserId ?? null;
    if (reporting && reportId) {
        return <ReportBotProfileDialog botUserId={reportId} botName={shownName} onClose={() => { setReporting(false); onClose(); anchor.focus(); }} />;
    }
    return createPortal(
        <div
            ref={ref}
            role="dialog"
            aria-label={t('{app} profile', { app: shownName })}
            tabIndex={-1}
            className="app-profile-pop"
            style={pos ? { left: pos.left, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight } : { left: -9999, top: 0 }}
        >
            <AppProfileCard
                appId={appId}
                name={shownName}
                verified={prof?.verified ?? verified}
                icon={prof?.icon ?? icon ?? null}
                banner={prof?.banner ?? null}
                sub={t('A bot, not a person.')}
                status={prof ? prof.status : status ?? null}
                description={prof ? prof.description : description ?? null}
            >
                {reportId && (
                    <div className="app-profile-actions">
                        <button type="button" className="app-profile-report" onClick={() => setReporting(true)}>
                            <Flag size={12} aria-hidden="true" /> {t('Report profile')}
                        </button>
                    </div>
                )}
            </AppProfileCard>
        </div>,
        document.body,
    );
};
