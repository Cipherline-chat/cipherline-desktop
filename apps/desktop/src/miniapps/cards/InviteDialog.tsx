/**
 * The host's invite dialog (contract §19.4), drawn outside the frame for `rooms.invite`, `chat.postCard` and
 * `session.invite`: what is being shared, a search field, one list of places with a Send button each (several can be
 * sent, the dialog stays), and the link. The app asked for it and learns nothing about what was picked.
 */
import React, { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Check, Link2, Search, X } from 'lucide-react';
import { ClButton, ClInput, ClModal } from '../../components/cl';
import { DialogBody, DialogFooter, DialogHeader } from '../../components/dialog/DialogFrame';
import { EncryptedAvatar } from '../../components/EncryptedAvatar';
import { copyText } from '../../utils/clipboard';
import { refreshRoster } from '../../utils/serverRosterCache';
import { mentionsLinks } from '../mentions/host';
import { EmojiText } from '../emoji/EmojiText';
import { AppTile, MiniAppTag } from '../ui/AppIdentity';
import { ServerBadgeIcon } from '../../components/server/ServerBadgeIcon';
import { InviteCard } from '../../components/invite/InviteCard';
import { AppInviteIcon, knownServer } from '../../components/invite/AppInviteIcon';
import { miniappsSessionToken } from './sendCard';
import { closeCardDialog, currentCardDialog, subscribeCardDialog, type CardDialog } from './postDialogState';
import { inviteSections, inviteTargets, type InviteSection, type InviteTarget, oneAtATime } from './inviteTargets';
import { inviteContext, inviteFailText, sendInvite, type CardShot, type InviteNote } from './inviteSend';
import { PagePreview } from './PagePreview';
import { refreshRoom, roomInviteOf, roomView, subscribeRoom, type RoomRef } from './roomStore';
import { InvitePicture, SHOWS_VIDEO, videoIdOf } from '../../components/invite/InvitePicture';
import { t } from '../../i18n';
import '../ui/miniapps.css';
import { useBorrowedKeyboard } from '../bridge/keyboardHandover';

const opened = new WeakMap<CardDialog, number>();
let openings = 0;
const keyOf = (d: CardDialog) => { let n = opened.get(d); if (n === undefined) opened.set(d, n = ++openings); return n; };

export const InviteDialogHost: React.FC = () => {
    const cur = useSyncExternalStore(subscribeCardDialog, currentCardDialog, currentCardDialog);
    return cur ? <InviteDialog key={keyOf(cur)} open={cur} /> : null;
};

/** A line to go with it, not a letter. */
const NOTE_MAX = 500;

type RowState = { s: 'sending' } | { s: 'sent' } | { s: 'failed'; why: string };

const SECTION_TITLE = (s: InviteSection): string => ({
    here: t('You are here'), people: t('People'), groups: t('Group chats'), server: t('This server'), others: t('Other servers'),
}[s]);

const secondary = (to: InviteTarget): string => {
    if (to.kind === 'group') return t('Group chat');
    if (to.kind === 'person') return to.conversationId ? t('Direct message') : t('Friend');
    if (to.kind === 'app') return t('For everyone who can open the app');
    return to.serverName || t('Channel');
};

const RowPicture: React.FC<{ to: InviteTarget; appId: string; appName: string; token: string | null; playing: boolean }> = ({ to, appId, appName, token, playing }) => {
    // A channel is its server's icon with a #; an app's own chat, the same icon with the app.
    if (to.kind === 'channel' || to.kind === 'app') {
        return (
            <ServerBadgeIcon
                serverId={to.serverId} name={to.serverName} icon={to.serverIcon} token={token} playing={playing}
                badge={to.kind === 'app' ? <AppTile appId={appId} name={appName} size={16} /> : '#'}
            />
        );
    }
    return (
        <div className="dlg-row-av mapp-invite-av mapp-invite-av--plain" aria-hidden="true">
            <EncryptedAvatar
                attachmentId={to.avatarId} token={token} className="w-full h-full object-cover" fallbackSize={16} disableClickProfile
                {...(to.kind === 'group' ? { isGroup: true } : { userId: to.userId })}
            />
        </div>
    );
};

/** The picture the party's invite will carry, read from the same shared copy of the room as the cards in chat. */
const PreviewPicture: React.FC<{ room: RoomRef }> = ({ room }) => {
    const view = useSyncExternalStore(
        useCallback((l: () => void) => subscribeRoom(room, l), [room]),
        () => roomView(room),
        () => roomView(room),
    );
    useEffect(() => { void refreshRoom(room); }, [room]);
    return <InvitePicture serverId={room.serverId} videoId={videoIdOf(view.card?.data)} near known={!!view.card} thumb />;
};

/** One place to send to. An animated server icon plays while the pointer or the keyboard is on the row. */
const InviteRow: React.FC<{ rowKey: string; children: (playing: boolean) => React.ReactNode }> = ({ rowKey, children }) => {
    const [over, setOver] = useState(false);
    const [focused, setFocused] = useState(false);
    return (
        <li
            data-invite-row={rowKey}
            onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)}
            onFocus={() => setFocused(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
        >
            <div className="dlg-row mapp-invite-row">{children(over || focused)}</div>
        </li>
    );
};

const InviteDialog: React.FC<{ open: CardDialog }> = ({ open }) => {
    useBorrowedKeyboard();
    const token = miniappsSessionToken();
    const all = useMemo(() => inviteTargets(mentionsLinks(), open), [open]);
    const ctx = useMemo(() => inviteContext(mentionsLinks(), open.serverId), [open]);
    const [query, setQuery] = useState('');
    const previewRoom = useMemo<RoomRef | null>(() => {
        const invite = SHOWS_VIDEO.has(open.card.app_id) ? roomInviteOf(open.card.button.payload) : null;
        return invite && token ? { token, installId: open.card.install_id, serverId: open.serverId, room: invite.room, code: invite.code } : null;
    }, [open, token]);
    const [note, setNote] = useState('');
    const noteSent = useRef<InviteNote['sent']>(new Set());
    const sections = useMemo(() => inviteSections(all, query), [all, query]);
    const shownSections = useDeferredValue(sections);
    const [states, setStates] = useState<Record<string, RowState>>({});
    const [announce, setAnnounce] = useState('');
    const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no');
    /** §27: undefined while the picture is being taken. */
    const [shot, setShot] = useState<CardShot | null | undefined>(open.page ? undefined : null);
    const [withShot, setWithShot] = useState(true);
    useEffect(() => {
        let live = true;
        void open.page?.picture.then((p) => { if (live) setShot(p); });
        return () => { live = false; };
    }, [open]);
    const search = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const busy = useRef(new Set<string>());
    const headingId = useId();
    /** The row whose Send was pressed from the keyboard: a button that is sending is disabled and drops the focus. */
    const refocus = useRef<string | null>(null);
    useEffect(() => {
        const key = refocus.current;
        if (!key || states[key]?.s === 'sending') return;
        refocus.current = null;
        // Only when the focus fell to nothing (or the dialog put it back on the search field), never over another row.
        const now = document.activeElement;
        if (now && now !== document.body && now !== search.current) return;
        list.current?.querySelector<HTMLButtonElement>(`[data-invite-row="${key}"] button`)?.focus();
    }, [states]);

    // Who is in the app's server, so somebody outside it who cannot be invited is told so instead of being sent a card.
    useEffect(() => { void refreshRoster(open.serverId, token).catch(() => { /* the send then goes as it is */ }); }, [open.serverId, token]);
    useEffect(() => { list.current?.scrollTo?.({ top: 0 }); }, [query]);

    const send = async (to: InviteTarget) => {
        if (busy.current.has(to.key) || states[to.key]?.s === 'sent') return;
        busy.current.add(to.key);
        if (document.activeElement?.closest(`[data-invite-row="${to.key}"]`)) refocus.current = to.key;
        setStates(s => ({ ...s, [to.key]: { s: 'sending' } }));
        try {
            // A Send pressed while the picture is still being taken waits for it (never more than a few seconds).
            const picture = open.page && withShot ? await open.page.picture : null;
            await sendInvite(ctx, open, to, { text: note, sent: noteSent.current }, picture);
            setStates(s => ({ ...s, [to.key]: { s: 'sent' } }));
            setAnnounce(t('Sent to {name}', { name: to.name }));
        } catch (e) {
            const why = inviteFailText(e);
            setStates(s => ({ ...s, [to.key]: { s: 'failed', why } }));
        } finally { busy.current.delete(to.key); }
    };
    const copy = async () => {
        if (!open.link) return;
        const ok = await copyText(open.link);
        setCopied(ok ? 'yes' : 'failed');
        if (ok) setAnnounce(t('Link copied'));
    };

    const buttons = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[data-invite-row] button') ?? []);
    const focusRow = (i: number) => {
        const b = buttons();
        if (i < 0) { search.current?.focus(); return; }
        const el = b[Math.min(i, b.length - 1)];
        el?.focus();
        el?.scrollIntoView?.({ block: 'nearest' });
    };
    const onSearchKey = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(0); }
        else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            const first = sections[0]?.rows[0];
            if (first && query.trim()) void send(first);
        }
    };
    const onListKey = (e: React.KeyboardEvent) => {
        const at = buttons().indexOf(document.activeElement as HTMLButtonElement);
        if (at < 0) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(at + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); focusRow(at - 1); }
        else if (e.key === 'Home') { e.preventDefault(); focusRow(0); }
        else if (e.key === 'End') { e.preventDefault(); focusRow(buttons().length - 1); }
    };

    const title = open.link && roomInviteOf(open.card.button.payload) ? t('Invite people to {app}', { app: open.appName }) : t('Share from {app}', { app: open.appName });
    return (
        <ClModal open onClose={closeCardDialog} width={480} label={title} cardClassName="dlg-card mapp-invite" initialFocusRef={search}>
            <DialogHeader
                icon={<AppTile appId={open.card.app_id} name={open.appName} size={40} />}
                title={title}
                subtitle={t('Pick who gets it. {app} never sees your choice.', { app: open.appName })}
                trailing={<button type="button" className="mapp-icon-btn" onClick={closeCardDialog} aria-label={t('Close')}><X size={16} aria-hidden="true" /></button>}
            />
            <DialogBody className="mapp-invite-body">
                <div className="mapp-invite-preview" data-testid="mapp-invite-preview">
                    <div className="mapp-invite-preview-eyebrow">{t('What you send')}</div>
                    <InviteCard
                        icon={<AppInviteIcon serverId={open.serverId} appId={open.card.app_id} appName={open.appName} />}
                        title={<EmojiText text={open.card.rich_title ?? open.card.title} serverId={open.serverId} />} titleText={open.card.title}
                        action={previewRoom ? <PreviewPicture room={previewRoom} /> : undefined}
                    >
                        <div className="inv-line">
                            <span>{t('via {app}', { app: open.appName })}</span><MiniAppTag compact />
                            {knownServer(open.serverId) && <span>· {knownServer(open.serverId)!.name}</span>}
                        </div>
                        {open.card.body && <div className="inv-desc" dir="auto"><EmojiText text={open.card.rich_body ?? open.card.body} serverId={open.serverId} /></div>}
                    </InviteCard>
                </div>
                {open.page && <PagePreview site={open.page.site} picture={shot} included={withShot} onInclude={setWithShot} />}
                <div className="cl-kit mapp-invite-note">
                    <ClInput
                        value={note} onChange={e => setNote(e.target.value)} maxLength={NOTE_MAX}
                        placeholder={t('Add a message')} aria-label={t('Add a message')} autoComplete="off"
                    />
                </div>
                <div className="cl-kit mapp-invite-search">
                    <div className="srch">
                        <Search size={15} aria-hidden="true" />
                        <ClInput
                            ref={search} value={query} onChange={e => setQuery(e.target.value)} onKeyDown={onSearchKey}
                            placeholder={t('Search people, chats and channels')} aria-label={t('Search people, chats and channels')}
                            spellCheck={false} autoComplete="off"
                        />
                    </div>
                </div>
                <div className="mapp-invite-list custom-scrollbar" ref={list} onKeyDown={onListKey}>
                    {!shownSections.length && (
                        <div className="dlg-empty">{query.trim() ? t('Nothing matches “{search}”', { search: query.trim() }) : t('There is nowhere to send this yet. Copy the link instead.')}</div>
                    )}
                    {shownSections.map(sec => (
                        <section key={sec.section} aria-labelledby={`${headingId}-${sec.section}`}>
                            <h3 className="mapp-invite-section" id={`${headingId}-${sec.section}`}>{SECTION_TITLE(sec.section)}</h3>
                            <ul className="mapp-invite-rows">
                                {sec.rows.map(to => {
                                    const state = states[to.key];
                                    const shown = to.kind === 'app' ? t('Chat in {app}', { app: to.name }) : to.name;
                                    // Read out as what it is: the picture that says so is not.
                                    const where = to.kind === 'channel' ? t('channel in {server}', { server: to.serverName }) : to.kind === 'app' ? t('app chat in {server}', { server: to.serverName }) : null;
                                    const name = where ? `${shown}, ${where}` : shown;
                                    return (
                                        <InviteRow key={to.key} rowKey={to.key}>{playing => (<>
                                                <RowPicture to={to} appId={open.card.app_id} appName={open.appName} token={token} playing={playing} />
                                                <div className="mapp-invite-who">
                                                    <div className="mapp-invite-name" title={shown}>{shown}{where && <span className="sr-only">, {where}</span>}</div>
                                                    {state?.s === 'failed'
                                                        ? <div className="mapp-invite-err" role="alert">{state.why}</div>
                                                        : <div className="mapp-invite-sub">{note.trim() && oneAtATime(ctx.links, to) ? t('Slow mode: goes without your message') : secondary(to)}</div>}
                                                </div>
                                                <ClButton
                                                    size="sm" variant={state?.s === 'sent' ? 'ok' : 'ghost'} loading={state?.s === 'sending'} className="mapp-invite-send"
                                                    onClick={() => void send(to)}
                                                    ariaLabel={state?.s === 'sent' ? t('Sent to {name}', { name }) : state?.s === 'failed' ? t('Try again: send to {name}', { name }) : t('Send to {name}', { name })}
                                                >
                                                    {state?.s === 'sent' ? <><Check size={13} aria-hidden="true" /> {t('Sent')}</> : state?.s === 'failed' ? t('Try again') : t('Send')}
                                                </ClButton>
                                        </>)}</InviteRow>
                                    );
                                })}
                            </ul>
                            {sec.more > 0 && <div className="mapp-invite-more">{t('{count, plural, one {# more} other {# more}}. Keep typing to find them.', { count: sec.more })}</div>}
                        </section>
                    ))}
                </div>
                <div className="sr-only" role="status" aria-live="polite">{announce}</div>
            </DialogBody>
            <DialogFooter
                hint={open.link
                    ? <input className="mapp-invite-link" readOnly value={open.link} aria-label={t('Link')} onFocus={e => e.currentTarget.select()} />
                    : undefined}
            >
                {open.link && (
                    <ClButton variant="ghost" size="sm" onClick={() => void copy()} className="mapp-invite-copy">
                        {copied === 'yes' ? <><Check size={14} aria-hidden="true" /> {t('Copied')}</> : <><Link2 size={14} aria-hidden="true" /> {copied === 'failed' ? t('Could not copy') : t('Copy link')}</>}
                    </ClButton>
                )}
                {Object.values(states).some(s => s.s === 'sent') && <ClButton size="sm" onClick={closeCardDialog}>{t('Done')}</ClButton>}
            </DialogFooter>
        </ClModal>
    );
};
