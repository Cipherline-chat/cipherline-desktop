/**
 * "Add to a server" (render 02): a button that opens a list of your servers. Servers where you hold Manage Apps (or
 * own) can be picked; the rest say "No permission"; one that already has the app says "Added". From Server Settings
 * Discover is already pointed at one server, so the button adds there straight away ("Add to <server>").
 *
 * UX only: the API checks Manage Apps again on the install itself.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, Plus } from 'lucide-react';
import { canAddHere, orderChoices, type ServerAccess } from './storeAccess';
import { ClButton, ClMenu, ClMenuItem, ClMenuLabel } from '../../cl';
import { ServerIcon } from '../../server/ServerIcon';
import { t } from '../../../i18n';

export type { ServerAccess, ServerChoice } from './storeAccess';

export const AddToServerMenu: React.FC<{
    access: ServerAccess;
    token: string | null;
    /** Already pointed at a server (opened from its Settings): add there without a list. */
    presetServerId?: string | null;
    /** Server ids that already have this app, or null while unknown (bots: the install review says it instead). */
    added?: ReadonlySet<string> | null;
    /** Why nobody can add it from this account (age), or null. Shown under the button. */
    blockedReason?: string | null;
    busy?: boolean;
    size?: 'sm' | 'md';
    onPick: (serverId: string) => void;
    /** Asked when the list opens (to learn which servers already have it). */
    onOpen?: (serverIds: string[]) => void;
}> = ({ access, token, presetServerId, added, blockedReason, busy, size = 'md', onPick, onOpen }) => {
    const [open, setOpen] = useState(false);
    const anchor = useRef<HTMLSpanElement>(null);
    const preset = presetServerId ? access.servers.find((s) => s.server_id === presetServerId) ?? null : null;
    const ordered = useMemo(() => orderChoices(access), [access]);

    // Opening the list fills in what is not known yet: permissions, and where the app already is.
    useEffect(() => {
        if (!open) return;
        for (const s of access.servers) if (canAddHere(access, s) === null) access.loadPermissions(s.server_id);
        onOpen?.(access.servers.filter((s) => canAddHere(access, s) === true).map((s) => s.server_id));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening; permissions arrive through props
    }, [open]);

    const menu = (
        <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={anchor} align="end" role="listbox" label={t('Servers where you can add apps')} focusFirst contentWidth={300} maxWidth={340} className="dst-servers">
            <ClMenuLabel>{t('Servers where you can add apps')}</ClMenuLabel>
            {ordered.length === 0 && <div className="dst-servers-empty">{t('You are not in any servers yet.')}</div>}
            {ordered.map((s) => {
                const can = canAddHere(access, s);
                const here = added?.has(s.server_id) ?? false;
                return (
                    <ClMenuItem
                        key={s.server_id}
                        role="option"
                        disabled={can !== true || here}
                        icon={<span className="dst-srv-ic"><ServerIcon serverId={s.server_id} name={s.name} attachmentId={s.icon_attachment ?? null} keyB64={s.icon_key_b64 ?? null} nonceB64={s.icon_nonce_b64 ?? null} token={token} /></span>}
                        trailing={here ? <span className="dst-srv-state">{t('Added')}</span>
                            : can === false ? <span className="dst-srv-state">{t('No permission')}</span>
                            : can === null ? <Loader2 size={13} className="app-spin" aria-label={t('Checking')} /> : null}
                        onSelect={() => { setOpen(false); onPick(s.server_id); }}
                    >{s.name}</ClMenuItem>
                );
            })}
        </ClMenu>
    );

    // Opened from a server's settings: one click adds there; the arrow picks any other server instead.
    if (preset) {
        const here = added?.has(preset.server_id) ?? false;
        const can = canAddHere(access, preset);
        return (
            <div className="dst-add">
                <span ref={anchor} className="dst-add-anchor dst-add-split" data-testid="dst-add-to-server">
                    <ClButton size={size === 'sm' ? 'sm' : undefined} disabled={!!blockedReason || here || can === false || busy} onClick={() => onPick(preset.server_id)}>
                        {busy ? <Loader2 size={15} className="app-spin" aria-hidden="true" /> : here ? <Check size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
                        <span className="dst-add-label">{here ? t('Added to {server}', { server: preset.name }) : t('Add to {server}', { server: preset.name })}</span>
                    </ClButton>
                    <ClButton size={size === 'sm' ? 'sm' : undefined} variant="ghost" className="dst-add-more" disabled={!!blockedReason || busy} ariaPressed={open} onClick={() => setOpen((o) => !o)} ariaLabel={t('Choose another server')} tooltip={t('Choose another server')}>
                        <ChevronDown size={14} aria-hidden="true" />
                    </ClButton>
                </span>
                {(blockedReason || can === false) && <div className="dst-add-why">{blockedReason ?? t('You need Manage Apps in this server.')}</div>}
                {menu}
            </div>
        );
    }

    return (
        <div className="dst-add">
            <span ref={anchor} className="dst-add-anchor" data-testid="dst-add-to-server">
                <ClButton size={size === 'sm' ? 'sm' : undefined} disabled={!!blockedReason || busy} ariaPressed={open} onClick={() => setOpen((o) => !o)}>
                    {busy ? <Loader2 size={15} className="app-spin" aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
                    {t('Add to a server')}
                    <ChevronDown size={14} aria-hidden="true" />
                </ClButton>
            </span>
            {blockedReason && <div className="dst-add-why">{blockedReason}</div>}
            {menu}
        </div>
    );
};
