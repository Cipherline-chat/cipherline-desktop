import React, { useState, useEffect, useCallback } from 'react';
import { ClModal } from './cl/ClModal';
import { formatMemberSince, memberSinceDayOf } from '../utils/memberSince';
import { shownGame, type GameDetail } from '../utils/richPresence';
import { MessageSquare, Pencil, MoreVertical, PhoneCall, Server, UserPlus, UserMinus, Ban, AtSign, Check, X, Flag, Share2, Plus } from 'lucide-react';
import { ImageLightbox } from './ImageLightbox';

import type { FriendStatusEntry, UserStatus } from '../hooks/useUserStatus';
import { useEncryptedAvatar } from '../hooks/useEncryptedAvatar';
import { useModalExit } from '../hooks/useModalExit';
import { useContextMenu } from '../hooks/useContextMenu';
import { useModerationMenu } from '../contexts/ModerationMenuContext';
import { useEscape } from '../hooks/useEscape';
import { formatLastSeen } from '../utils/formatLastSeen';
import { isFriendsOnly } from '../utils/profileVisibility';
import { getVerificationState } from '../utils/keyVerification';
import { fetchProfile as fetchProfileCached, profileErrorText, peekProfile, __profilePrefetchTuning, type PublicProfile } from '../utils/profileCache';
import { lookupUserAvatarId, lookupUserBannerId, lookupUserName } from '../utils/peerIdentityCache';
import { roleColorHexFromInt } from '../utils/roleColor';
import { roleIconOf, roleSwatchBackground } from '../utils/roleStyle';
import { RoleIconBadge } from './server/roles/RoleIconBadge';
import { ClButton, ClInput } from './cl';
import { ProfileCardSection } from './ProfileCardParts';
import { ProfilePopoutCard, OpenProfileButton } from './profile/ProfilePopoutCard';
import { buildProfileCardData } from './profile/buildProfileCardData';
import { ProfilePresence, ProfileAvatarBadge } from './profile/ProfilePresence';
import { ProfileFullView } from './profile/ProfileFullView';
import { ProfileShareDialog } from './profile/ProfileShareDialog';
import type { ProfileCardData, ProfileFullTab } from './profile/profileCardData';
import { useProfileActivity } from '../hooks/useProfileActivity';
import { useProfileConnections } from '../hooks/useProfileConnections';
import { placePopover, type Placement } from '../utils/popoverPlacement';
import { useMostPlayed } from '../hooks/useMostPlayed';
import { ProfileNoteField } from './profile/ProfileNoteField';
import { HighFiveButton } from './profile/HighFiveButton';
import { cleanInterests } from '../utils/profileExtras';
import { anniversaryYearsFor } from '../utils/profileMoments';
import { useMutuals, useSteamCard } from '../hooks/useProfileRelations';
import { useOpenProfile } from '../contexts/ProfileOpenContext';
import { useRolePicker } from '../contexts/RolePickerContext';
import { useToast } from '../contexts/ToastContext';
import { copyUserIdItem } from './copyUserId';
import { useServerRoster } from '../hooks/useServerRoster';
import { refreshRoster } from '../utils/serverRosterCache';
import { sortRolesForDisplay } from './server/roles/roleOrder';
import { canToggleRole } from './server/roles/rolePickerModel';
import { roleToggleErrorMessage, setMemberRole, useMemberRoleIds } from './server/roles/memberRoleMutation';
import '../styles/role-picker.css';
import { botOf, noteBot } from '../utils/apps/botPeople';
import { t } from '../i18n';

export interface ProfileModalProps {
    userId: string;
    onClose: () => void;
    token: string;
    currentUserId: string;
    /** Live status map from useUserStatus — no extra fetch needed for status/game */
    friendStatuses: Record<string, FriendStatusEntry>;
    /** Own status when viewing own profile */
    myStatus?: UserStatus;
    myGame?: string | null;
    /** Own game's Rich Presence detail lines (shown to you always; utils/richPresence.ts). */
    myGameDetail?: GameDetail | null;
    /** Own custom status when viewing own profile (the cached profile can be stale after an edit). */
    myCustom?: { text: string; emoji: string; expiresAt: string | null };
    onMessage?: (userId: string) => void;
    /** Opens Settings > My Profile tab — only shown when viewing own profile */
    onOpenSettings?: () => void;
    /** Whether the target user is a current accepted friend — toggles "Remove friend" visibility */
    isFriend?: boolean;
    /** Fires the "Add Friend" action when the viewer is not yet friends with the target.
     *  Receives the target's username + discriminator so the caller can hit
     *  POST /v1/friends/request with the same payload AddFriendModal uses. */
    onSendFriendRequest?: (userId: string, username: string, discriminator: number | null) => void;
    /** Action-menu handlers — only relevant for other users' profiles */
    onCall?: (userId: string) => void;
    onAddToGroup?: (friend: { user_id: string; username: string; avatar_url: string | null }) => void;
    onRemoveFriend?: (userId: string, username: string) => void;
    onBlock?: (userId: string, username: string) => void;
    onReport?: (userId: string, username: string) => void;
    /** Viewport coordinates the popover should open near (typically the click
     *  point). If omitted, the popover opens at top-center. */
    anchor?: { x: number; y: number } | null;
    /** Open straight onto the full profile instead of the preview popover. */
    startFull?: boolean;
    /** With `startFull`: the tab to open on (e.g. the level badge on the DM panel opens Achievements). */
    startTab?: ProfileFullTab;
    /**
     * When the profile is opened from a server context, these carry the
     * available roles and the member's assigned role IDs so we can render
     * role chips below the bio. Both must be provided or neither is shown.
     */
    serverRoles?: Array<{ role_id: string; name: string; color: number }>;
    memberRoleIds?: string[];
    /** When the viewer belongs to servers, show an "Invite to Server" picker.
     *  Each item: server name + onSelect handler that sends the invite. */
    inviteToServerItems?: Array<{ label: string; onSelect: () => void }>;
    /**
     * Server context for nickname editing. When provided (profile opened from
     * a server member list), allows changing the target's nickname if the
     * viewer has the requisite permission (CHANGE_NICKNAME for own nick,
     * MANAGE_NICKNAMES for others').
     */
    serverId?: string;
    /** Target user's current server nickname (null = using account username). */
    currentNickname?: string | null;
    /** Viewer is allowed to set the target's nickname in this server. */
    canSetNickname?: boolean;
    /** Called when the viewer saves a new nickname (null = reset to username). */
    onSetNickname?: (userId: string, nickname: string | null) => Promise<void>;
    /** Open straight into the nickname editor (see ProfileOpenContext's
     *  matching field) instead of waiting for the viewer to find the "More"
     *  menu's "Change Nickname" row. Fires once, as soon as the effective
     *  nickname is known — immediately if `currentNickname` was supplied,
     *  otherwise after this component's own lazy fetch resolves. No-op
     *  unless `canSetNickname` is also true. */
    autoEditNickname?: boolean;
    /** A mutual server's row pressed: go to that server (the popover closes). */
    onOpenServer?: (serverId: string) => void;
    /** The viewer's icon for a server they are in (mutual-server rows). */
    renderServerIcon?: (serverId: string, name: string) => React.ReactNode;
}

/** The preview popover's width. Sized so the card fits an 800x600 window beside a member list. */
export const POPOUT_WIDTH = 320;
const MARGIN = 12;

export const ProfileModal: React.FC<ProfileModalProps> = ({
    userId,
    onClose,
    token,
    currentUserId,
    friendStatuses,
    myStatus,
    myGame,
    myGameDetail,
    myCustom,
    onMessage,
    onSendFriendRequest,
    onOpenSettings,
    isFriend = false,
    onCall,
    onAddToGroup,
    onRemoveFriend,
    onBlock,
    onReport,
    anchor = null,
    startFull = false,
    startTab = 'overview',
    serverRoles,
    memberRoleIds,
    inviteToServerItems,
    serverId,
    currentNickname,
    canSetNickname = false,
    onSetNickname,
    autoEditNickname = false,
    onOpenServer,
    renderServerIcon,
}) => {
    // Preview (the anchored popover) or the full profile (a large modal).
    const [view, setView] = useState<{ mode: 'preview' | 'full'; tab: ProfileFullTab }>({ mode: startFull ? 'full' : 'preview', tab: startFull ? startTab : 'overview' });
    // Opening another person from inside (a mutual friend) starts on their Overview, in the same mode.
    const [seenUser, setSeenUser] = useState(userId);
    if (seenUser !== userId) { setSeenUser(userId); setView((v) => ({ mode: v.mode, tab: 'overview' })); }
    const openFull = useCallback((tab: ProfileFullTab = 'overview') => setView({ mode: 'full', tab }), []);

    // Focus goes back to whatever opened the profile (the avatar, the name, the menu row) when it closes.
    const openerRef = React.useRef<Element | null>(typeof document !== 'undefined' ? document.activeElement : null);
    useEffect(() => () => {
        const el = openerRef.current as HTMLElement | null;
        if (el && el.isConnected && typeof el.focus === 'function' && el !== document.body) el.focus({ preventScroll: true });
    }, []);

    // Where the popover goes (utils/popoverPlacement): beside the click, never
    // under the titlebar, the whole card on screen. Placed from the MEASURED
    // card before paint, and again whenever the card or the window resizes.
    const cardRef = React.useRef<HTMLDivElement>(null);
    const place = useCallback((h: number) => placePopover({
        anchor, size: { w: POPOUT_WIDTH, h }, viewport: { w: window.innerWidth, h: window.innerHeight }, margin: MARGIN,
    }), [anchor]);
    const [pos, setPos] = useState<Placement>(() => (typeof window === 'undefined'
        ? { left: 0, top: 0, maxHeight: null, side: 'center' }
        : placePopover({ anchor, size: { w: POPOUT_WIDTH, h: 460 }, viewport: { w: window.innerWidth, h: window.innerHeight }, margin: MARGIN })));
    const inPreview = view.mode === 'preview';
    React.useLayoutEffect(() => {
        if (!inPreview) return;
        const frame = cardRef.current;
        const card = frame?.firstElementChild as HTMLElement | null | undefined;
        if (!frame || !card) return;
        const fit = () => {
            const next = place(card.offsetHeight);
            setPos((prev) => (prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight && prev.side === next.side ? prev : next));
        };
        fit();
        const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
        ro?.observe(card);
        window.addEventListener('resize', fit);
        return () => { ro?.disconnect(); window.removeEventListener('resize', fit); };
    }, [place, inPreview]);

    const isOwnProfile = userId === currentUserId;

    // Seeded from the session profile cache: a re-open paints the whole card
    // on its first frame and revalidates underneath (see utils/profileCache).
    const [profile, setProfile] = useState<PublicProfile | null>(() => peekProfile(userId));
    const [loading, setLoading] = useState(() => !peekProfile(userId));
    const [error, setError] = useState<string | null>(null);

    // Most played: the server answers a stranger with the same empty list as a
    // user with nothing, so a stranger's card never fetches it (and never shows it).
    const mayReadActivity = userId === currentUserId || isFriend;
    const mostPlayed = useMostPlayed(mayReadActivity ? userId : null, userId === currentUserId);
    // Your own interests, to highlight the ones you share (others' cards only).
    const [myInterests, setMyInterests] = useState<string[] | null>(() => (peekProfile(currentUserId)?.interests ? cleanInterests(peekProfile(currentUserId)?.interests) : null));

    // Which images to show. The profile response is the authority once it is
    // here; before that, the ids this device already knows — the friends list,
    // an earlier open, last session's identity cache — so both images start
    // (or paint from the decrypted-blob cache) on the click instead of one
    // profile round trip later. A stale id survives at most that one round
    // trip, and the hook keeps showing it until the replacement has decrypted,
    // so a change never flashes the placeholder.
    const avatarId = profile ? profile.avatar_url : lookupUserAvatarId(userId);
    const bannerId = profile ? profile.banner_url : lookupUserBannerId(userId);

    // When the profile is opened from a call tile (no pre-fetched role/member data),
    // lazy-fetch the server roles and this member's role IDs + nickname.
    const [fetchedRoles, setFetchedRoles] = useState<Array<{ role_id: string; name: string; color: number }> | null>(null);
    const [fetchedMemberRoleIds, setFetchedMemberRoleIds] = useState<string[] | null>(null);
    const [fetchedNickname, setFetchedNickname] = useState<string | null | undefined>(undefined); // undefined = not yet fetched

    const needsLazyFetch = !!serverId && !serverRoles && !memberRoleIds;

    // The server's live roster (shared cache, utils/serverRosterCache) wins
    // over the snapshot the opener passed in: a role added or removed — here,
    // from a menu, or by another moderator — shows on the open card at once.
    const liveRoster = useServerRoster(serverId ?? null);
    const rosterRoles = React.useMemo(
        () => (liveRoster ? sortRolesForDisplay(liveRoster.roles.filter(r => !r.is_everyone)) : undefined),
        [liveRoster],
    );
    const rosterHasMember = !!liveRoster && liveRoster.members.some(m => m.user_id === userId);

    // Effective values — the live roster, then props (pre-fetched by caller), then the lazy fetch.
    const effectiveServerRoles = rosterRoles ?? serverRoles ?? fetchedRoles ?? undefined;
    const effectiveMemberRoleIds = useMemberRoleIds(serverId, userId, memberRoleIds ?? fetchedMemberRoleIds ?? undefined);
    // currentNickname prop takes priority; fetchedNickname fills in when opened from a call.
    const effectiveNickname = currentNickname !== undefined ? currentNickname : fetchedNickname;

    useEffect(() => {
        if (!needsLazyFetch || !token) return;
        let cancelled = false;
        const fetchServerCtx = async () => {
            try {
                // Through the shared roster cache: one request pair, shared
                // with the member list and the role picker.
                const roster = await refreshRoster(serverId!, token);
                if (cancelled || !roster) return;
                const member = roster.members.find(m => m.user_id === userId);
                setFetchedRoles(roster.roles.filter(r => !r.is_everyone));
                setFetchedMemberRoleIds(member?.role_ids ?? []);
                setFetchedNickname(member?.nickname ?? null);
            } catch {
                // Non-fatal — profile still opens, just no role chips
            }
        };
        fetchServerCtx();
        return () => { cancelled = true; };
    }, [needsLazyFetch, serverId, userId, token]);
    // Opened with a server but only a placeholder role snapshot (a chat name
    // click): make sure the roster is there so the roles can show.
    useEffect(() => {
        if (!serverId || !token || needsLazyFetch) return;
        refreshRoster(serverId, token).catch(() => { /* no role chips; the card still works */ });
    }, [serverId, token, needsLazyFetch]);
    // Profile-modal "More" menu — uses useContextMenu so the dropdown
    // portals to body (the modal itself caps width at max-w-md, and the
    // dropdown sat at right-0 inside the absolute-positioned trigger;
    // viewport-clamping was already mostly fine here, but this gives us
    // consistent behavior with every other menu in the app).
    const profileMenu = useContextMenu();
    const moderationMenu = useModerationMenu();
    const [lightboxOpen, setLightboxOpen] = useState(false);
    const { closing, handleClose } = useModalExit(onClose);

    // Nickname editing
    const [nicknameEditOpen, setNicknameEditOpen] = useState(false);
    const [nicknameInput, setNicknameInput] = useState('');
    const [nicknameSaving, setNicknameSaving] = useState(false);
    const [nicknameError, setNicknameError] = useState<string | null>(null);

    const openNicknameEdit = () => {
        setNicknameInput(effectiveNickname ?? '');
        setNicknameError(null);
        setNicknameEditOpen(true);
    };
    const closeNicknameEdit = () => {
        setNicknameEditOpen(false);
        setNicknameError(null);
    };
    // A layer of its own: Escape backs out of the nickname edit without
    // closing the profile popover underneath it.
    useEscape(closeNicknameEdit, nicknameEditOpen);
    const saveNickname = async () => {
        if (!onSetNickname) return;
        setNicknameSaving(true);
        setNicknameError(null);
        try {
            const trimmed = nicknameInput.trim();
            await onSetNickname(userId, trimmed || null);
            // Update local fetched state so the display refreshes immediately
            // (for call-opened profiles where currentNickname prop updates async).
            setFetchedNickname(trimmed || null);
            setNicknameEditOpen(false);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            setNicknameError(e?.response?.data?.message || t('Failed to update nickname'));
        } finally {
            setNicknameSaving(false);
        }
    };

    // Auto-open the nickname editor when the caller asked for it (the call
    // participant self-menu's "Change Nickname" shortcut, which skips the
    // "View Profile" step entirely). Waits for the effective nickname to be
    // known — either it arrived via the `currentNickname` prop already, or
    // (the call-tile path) this component's own lazy fetch above resolves
    // `fetchedNickname` from `undefined` to a real value. A ref guards this
    // to fire at most once per mount; without it, `effectiveNickname`
    // changing again later (e.g. after a save) would reopen the editor.
    const autoEditFiredRef = React.useRef(false);
    useEffect(() => {
        if (autoEditFiredRef.current) return;
        if (!autoEditNickname || !canSetNickname) return;
        if (needsLazyFetch && fetchedNickname === undefined) return; // still fetching
        autoEditFiredRef.current = true;
        openNicknameEdit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoEditNickname, canSetNickname, needsLazyFetch, fetchedNickname]);

    // Resolved avatar blob URL for the lightbox (hook is cached — EncryptedAvatar
    // already loaded this, so this is essentially free).
    const avatarBlobUrl = useEncryptedAvatar(avatarId, token);

    // Stale-while-revalidate. A copy younger than FRESH_MS (a hover prefetch
    // moments ago, or the press that opened this card) is used as-is; anything
    // older is shown immediately and replaced when the fresh answer lands. The
    // request is shared with any prefetch already in flight for this user.
    const fetchProfile = useCallback(async () => {
        const cached = peekProfile(userId);
        setProfile(cached);
        setLoading(!cached);
        setError(null);
        try {
            const fresh = await fetchProfileCached(userId, token, { maxAgeMs: __profilePrefetchTuning.FRESH_MS });
            setProfile(fresh);
        } catch (e) {
            // A cached card stays up on a failed revalidation; only a card
            // with nothing to show reports the error.
            if (!cached) setError(profileErrorText(e));
        } finally {
            setLoading(false);
        }
    }, [userId, token]);

    useEffect(() => {
        void fetchProfile();
    }, [fetchProfile]);

    // Only when this card shows interests: read OUR OWN (cached) profile once to find the shared ones.
    const theirInterestCount = profile?.interests?.length ?? 0;
    useEffect(() => {
        if (isOwnProfile || theirInterestCount === 0 || !token || !currentUserId) return;
        let cancelled = false;
        fetchProfileCached(currentUserId, token, { maxAgeMs: __profilePrefetchTuning.FRESH_MS })
            .then((me) => { if (!cancelled) setMyInterests(cleanInterests(me.interests)); })
            .catch(() => { /* no highlighting */ });
        return () => { cancelled = true; };
    }, [isOwnProfile, theirInterestCount, token, currentUserId]);

    // Esc dismisses the popover through the shared stack. ImageLightbox and
    // the More menu (ContextMenu, via useContextMenu) each push their own
    // layer only while THEY are open, and — being opened on top of this one
    // — sit above it on the stack, so a press reaches them first and this
    // layer only fires once both are closed. No manual isOpen checks needed.
    useEscape(handleClose);

    // Determine live status and game:
    // For own profile use myStatus/myGame prop; for others use friendStatuses map.
    // Fall back to profile.status (from API) if not in the live map yet.
    const liveEntry: FriendStatusEntry = isOwnProfile
        ? {
              status: myStatus ?? (profile?.status ?? 'offline'),
              custom_status_text: myCustom ? (myCustom.text || null) : (profile?.custom_status_text ?? null),
              custom_status_emoji: myCustom ? (myCustom.emoji || null) : (profile?.custom_status_emoji ?? null),
              custom_status_expires_at: myCustom ? myCustom.expiresAt : (profile?.custom_status_expires_at ?? null),
              current_game: myGame ?? null,
              current_game_detail: myGame ? (myGameDetail ?? null) : null,
          }
        : (friendStatuses[userId] ?? {
              status: profile?.status ?? 'offline',
              custom_status_text: profile?.custom_status_text ?? null,
              custom_status_emoji: profile?.custom_status_emoji ?? null,
              custom_status_expires_at: profile?.custom_status_expires_at ?? null,
              current_game: null,
              on_mobile: profile?.on_mobile ?? false,
          });

    const onMobile = !isOwnProfile && liveEntry.status !== 'offline' && !!liveEntry.on_mobile;

    const displayName = profile?.username || '';
    // A name for the failure state: the roster / id cache knows many people the profile route cannot be asked about right now.
    const knownName = displayName || lookupUserName(userId);

    const assignedRoles = React.useMemo(() => {
        if (!effectiveServerRoles || !effectiveMemberRoleIds) return [];
        return effectiveServerRoles.filter(r => effectiveMemberRoleIds.includes(r.role_id));
    }, [effectiveServerRoles, effectiveMemberRoleIds]);

    // "You verified their safety number": this device's own pinned-key state,
    // read locally. Nothing about it is sent to or known by the server.
    const verifiedByMe = !isOwnProfile && !!currentUserId && getVerificationState(currentUserId, userId) === 'verified';
    const playingNow = !!(isOwnProfile ? liveEntry.current_game : shownGame(liveEntry)) && liveEntry.status !== 'offline';
    // The celebration is for friends, on the day (local), and is skipped under reduced motion.
    const anniversary = !isOwnProfile && isFriend ? anniversaryYearsFor(userId) : 0;
    const lastSeen = liveEntry.status === 'offline' ? formatLastSeen(profile?.last_seen_at ?? null) : null;
    // Mutual friends / servers (others' cards only) and the verified Steam block (when there is one to see).
    const mutuals = useMutuals(isOwnProfile ? null : userId, token);
    const steamCard = useSteamCard(profile?.steam?.steam_id ? userId : null, token);
    const openProfile = useOpenProfile();
    const rolePicker = useRolePicker();
    const toast = useToast();

    // Everything the card draws, from the profile response (the server already
    // withheld whatever this viewer may not see).
    const cardData: ProfileCardData | null = profile ? buildProfileCardData(profile, {
        isOwn: isOwnProfile, anniversary, myInterests, mostPlayed: mostPlayed.games, verified: verifiedByMe,
        steamPersona: steamCard?.persona_name ?? null, steamAvatar: steamCard?.avatar ?? null,
    }) : null;

    const handleAddToGroup = () => {
        if (!profile) return;
        onAddToGroup?.({
            user_id: profile.user_id,
            username: profile.username,
            avatar_url: profile.avatar_url,
        });
    };
    const handleRemoveFriend = () => {
        if (!profile) return;
        onRemoveFriend?.(profile.user_id, profile.username);
    };
    const handleBlock = () => {
        if (!profile) return;
        onBlock?.(profile.user_id, profile.username);
    };
    // A bot is messaged without being a friend; it cannot be rung, put in a group or sent an invite.
    const botHere = !isOwnProfile ? profile?.bot?.application_id ?? botOf(userId)?.appId ?? null : null;
    if (botHere && profile?.bot) noteBot(userId, profile.bot);
    // Bots have no profile (owner, 2026-12-28): close, unless this was opened to change the bot's server nickname.
    const botNick = !!botHere && !!autoEditNickname && !!canSetNickname && !!onSetNickname;
    const botNickWasOpen = React.useRef(false);
    useEffect(() => {
        if (!botHere) return;
        if (nicknameEditOpen) botNickWasOpen.current = true;
        else if (!botNick || botNickWasOpen.current) onClose();
    }, [botHere, botNick, nicknameEditOpen, onClose]);
    const canMessage = isFriend;
    const personFriend = isFriend;

    const handleReport = () => {
        if (!profile) return;
        onReport?.(profile.user_id, profile.username);
    };

    const openMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        // Items built fresh per click so isFriend / canSetNickname stay current.
        const menuItems = [
            ...(canMessage && onMessage ? [{ icon: <MessageSquare />, label: t('Message'), onSelect: () => onMessage(userId) }] : []),
            ...(personFriend && onCall ? [{ icon: <PhoneCall />, label: t('Call'), onSelect: () => onCall(userId) }] : []),
            ...(personFriend && onAddToGroup ? [{ icon: <UserPlus />, label: t('Add to Group Chat'), onSelect: handleAddToGroup }] : []),
            ...(personFriend && inviteToServerItems?.length ? [{
                icon: <Server />, label: t('Invite to Server'), onSelect: () => {},
                submenu: inviteToServerItems.map(it => ({ label: it.label, onSelect: it.onSelect })),
            }] : []),
            // Nickname change — viewer has MANAGE_NICKNAMES for this server member
            ...(serverId && canSetNickname && onSetNickname ? [{ icon: <AtSign />, label: t('Change Nickname'), onSelect: openNicknameEdit }] : []),
            ...(isFriend ? [{ divider: true as const }] : []),
            ...(isFriend ? [{ icon: <UserMinus />, label: t('Remove Friend'), danger: true, onSelect: handleRemoveFriend }] : []),
            { icon: <Ban />, label: t('Block'), danger: true, onSelect: handleBlock },
            ...(onReport ? [{ icon: <Flag />, label: t('Report User'), danger: true, onSelect: handleReport }] : []),
            // Opened inside a server: the same Warn / Time out / Kick / Ban rows as the member list (shared builder).
            ...(serverId && moderationMenu ? moderationMenu.items(serverId, userId, knownName || 'this member') : []),
            { divider: true as const },
            copyUserIdItem(userId, (message) => toast.push({ kind: 'error', message })),
        ];
        if (menuItems.length > 0) profileMenu.open(e, menuItems, displayName);
    };

    // What they are doing right now, and their connected accounts (integration seams: INTEGRATION_SLOTS.md).
    const activities = useProfileActivity({ userId, isSelf: isOwnProfile, profile, liveGame: playingNow ? liveEntry.current_game ?? null : null, liveGameDetail: playingNow ? liveEntry.current_game_detail ?? null : null, status: liveEntry.status });
    const connections = useProfileConnections({ userId, isSelf: isOwnProfile, profile, steamPersona: steamCard?.persona_name ?? null });
    const [shareOpen, setShareOpen] = useState(false);

    // Presence + custom status (the game is the activity row below it).
    const presenceNode = (profile || isOwnProfile || friendStatuses[userId]) ? <ProfilePresence entry={liveEntry} userId={userId} onMobile={onMobile} lastSeen={lastSeen} /> : null;

    const nicknameSection = profile && serverId ? (
        <ProfileCardSection title={t('Server nickname')} testId="profile-nickname">
            {nicknameEditOpen ? (
                <div className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-1.5">
                        <ClInput
                            autoFocus
                            value={nicknameInput}
                            onChange={e => setNicknameInput(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === 'Enter') { e.preventDefault(); saveNickname(); }
                            }}
                            maxLength={32}
                            placeholder={profile?.username ?? t('Nickname (leave blank to reset)')}
                            aria-label={t('Server nickname')}
                            onClick={e => e.stopPropagation()}
                        />
                        <ClButton icon variant="ok" size="sm" onClick={(e) => { e.stopPropagation(); saveNickname(); }} disabled={nicknameSaving} tooltip={t('Save')}>
                            <Check size={13} strokeWidth={2.5} />
                        </ClButton>
                        <ClButton icon variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); closeNicknameEdit(); }} disabled={nicknameSaving} tooltip={t('Cancel')}>
                            <X size={13} />
                        </ClButton>
                    </div>
                    {nicknameError && <p className="text-[11px] text-cl-flash-text m-0" role="alert">{nicknameError}</p>}
                    <p className="text-[11px] text-cl-faint m-0">{t('Leave blank to use their username.')}</p>
                </div>
            ) : (
                <div className="flex items-center gap-2">
                    <span className="text-[13px] text-cl-muted">
                        {effectiveNickname ?? <span className="text-cl-faint">{t('None')}</span>}
                    </span>
                    {canSetNickname && onSetNickname && (
                        <ClButton icon variant="ghost" className="clb--icon-xs" onClick={(e) => { e.stopPropagation(); openNicknameEdit(); }} tooltip={t('Edit nickname')}>
                            <Pencil size={10} />
                        </ClButton>
                    )}
                </div>
            )}
        </ProfileCardSection>
    ) : null;

    // ── Roles: chips, plus (for role managers) "+" → the shared role picker and
    // an × on each chip they may remove. UX mirror only — MANAGE_ROLES /
    // ADMINISTRATOR and "below your highest role" are enforced by the API.
    const canEditRoles = !!serverId && rosterHasMember && !!rolePicker?.canAssignRoles(serverId);
    const myHighestRole = canEditRoles ? rolePicker!.actorHighest(serverId) : -1;
    const rolePositions = React.useMemo(
        () => new Map((liveRoster?.roles ?? []).map(r => [r.role_id, r] as const)),
        [liveRoster],
    );
    const [removingRoles, setRemovingRoles] = useState<ReadonlySet<string>>(() => new Set());
    const removeRole = (roleId: string) => {
        if (!serverId || removingRoles.has(roleId)) return;
        setRemovingRoles(prev => new Set(prev).add(roleId));
        setMemberRole({ serverId, userId, roleId, assign: false, token, fallbackIds: effectiveMemberRoleIds })
            .catch(err => toast.push({ kind: 'error', title: t('Could not remove role'), message: roleToggleErrorMessage(err) }))
            .finally(() => setRemovingRoles(prev => { const n = new Set(prev); n.delete(roleId); return n; }));
    };
    const pickerOpenHere = !!rolePicker?.openFor && rolePicker.openFor.serverId === serverId && rolePicker.openFor.userId === userId;
    const openRolePicker = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (!serverId || !rolePicker) return;
        const r = e.currentTarget.getBoundingClientRect();
        rolePicker.open({
            serverId, userId,
            anchor: { x: r.right + 6, y: r.top },
            displayName: effectiveNickname || profile?.username || undefined,
            fallbackRoleIds: effectiveMemberRoleIds,
            returnFocusTo: e.currentTarget,
        });
    };

    const rolesSection = assignedRoles.length > 0 || canEditRoles ? (
        <ProfileCardSection title={assignedRoles.length > 0 ? t('Roles · {count}', { count: assignedRoles.length }) : t('Roles')} testId="profile-roles">
            <ul className="pcd-chips">
                {assignedRoles.map(r => {
                    const hex = roleColorHexFromInt(r.color);
                    const full = rolePositions.get(r.role_id);
                    const removable = canEditRoles && !!full && canToggleRole(full, myHighestRole);
                    const busy = removingRoles.has(r.role_id);
                    return (
                        <li
                            key={r.role_id}
                            className="pcd-role"
                            aria-busy={busy || undefined}
                            style={{
                                color: hex ?? 'rgba(244,247,255,0.8)',
                                backgroundColor: hex ? `${hex}1f` : 'rgba(255,255,255,0.06)',
                            }}
                        >
                            <i style={{ background: roleSwatchBackground(r) ?? 'rgba(255,255,255,0.35)' }} aria-hidden="true" />
                            {(() => {
                                const icon = roleIconOf(r, serverId ?? null);
                                return icon ? <RoleIconBadge icon={icon} token={token} size={13} decorative /> : null;
                            })()}
                            {r.name}
                            {removable && (
                                <button
                                    type="button"
                                    className="pcd-role-x"
                                    onClick={(e) => { e.stopPropagation(); removeRole(r.role_id); }}
                                    disabled={busy}
                                    aria-label={t('Remove role {rName}', { rName: r.name })}
                                    title={t('Remove {rName}', { rName: r.name })}
                                    data-testid="profile-role-remove"
                                >
                                    <X size={11} strokeWidth={2.6} aria-hidden="true" />
                                </button>
                            )}
                        </li>
                    );
                })}
                {canEditRoles && (
                    <li>
                        <button
                            type="button"
                            className="pcd-role-add"
                            onClick={openRolePicker}
                            aria-label={t('Add roles')}
                            title={t('Add roles')}
                            aria-haspopup="dialog"
                            aria-expanded={pickerOpenHere}
                            data-testid="profile-role-add"
                        >
                            <Plus size={14} strokeWidth={2.4} aria-hidden="true" />
                        </button>
                    </li>
                )}
            </ul>
        </ProfileCardSection>
    ) : null;

    // "Member since" in this server: a Discord-imported first-join day
    // (member_since, given on claim) when there is one, else the day they
    // joined here. Display only; unread state never reads member_since.
    const since = serverId ? memberSinceDayOf(liveRoster?.members.find(m => m.user_id === userId)) : null;
    const memberSinceSection = profile && since ? (
        <ProfileCardSection title={t('Member since')} testId="profile-member-since">
            <p className="pcd-since m-0 text-[13px]" style={{ color: 'var(--cl-text)' }}>
                {formatMemberSince(since.day)}
                {since.imported && <span style={{ color: 'var(--cl-faint)' }}> {' '}{t('· joined on Discord')}</span>}
            </p>
        </ProfileCardSection>
    ) : null;

    // The preview shows server context only while it matters there: the roles, the member-since day, and the nickname while it is being edited.
    const previewExtras = profile && (rolesSection || memberSinceSection || nicknameEditOpen) ? <>{nicknameEditOpen && nicknameSection}{rolesSection}{memberSinceSection}</> : null;
    const fullExtras = profile && (nicknameSection || rolesSection || memberSinceSection) ? (
        <section className="pfp-panel-card pfp-server">{nicknameSection}{rolesSection}{memberSinceSection}</section>
    ) : null;

    const messageOrAdd = (fullWidth: boolean) => profile && !isOwnProfile ? (
        canMessage && onMessage ? (
            <>
                <ClButton variant="primary" fullWidth={fullWidth} onClick={() => onMessage(userId)}>
                    <MessageSquare size={14} />
                    {t('Message')}</ClButton>
            </>
        ) : !isFriend && onSendFriendRequest ? (
            <ClButton variant="primary" fullWidth={fullWidth} onClick={() => onSendFriendRequest(userId, profile.username, profile.discriminator ?? null)}>
                <UserPlus size={14} />
                {t('Add friend')}</ClButton>
        ) : null
    ) : null;

    const previewActions = profile ? (
        isOwnProfile ? (
            <>
                <ClButton variant="ghost" fullWidth onClick={() => { handleClose(); onOpenSettings?.(); }}>
                    <Pencil size={14} />
                    {t('Edit profile')}</ClButton>
                <button type="button" className="ppo-icon-btn" onClick={(e) => { e.stopPropagation(); setShareOpen(true); }} aria-label={t('Share your profile')} title={t('Share your profile')} data-testid="share-profile">
                    <Share2 size={15} aria-hidden="true" />
                </button>
                <OpenProfileButton onClick={() => openFull('overview')} />
            </>
        ) : (
            <>
                {messageOrAdd(true) ?? <span />}
                <HighFiveButton userId={userId} token={token} count={profile.high_five_count ?? 0} alreadyToday={profile.high_fived_today} againAt={profile.high_five_again_at} />
                <OpenProfileButton onClick={() => openFull('overview')} />
            </>
        )
    ) : null;

    const fullActions = profile ? (
        isOwnProfile ? (
            <>
                <ClButton variant="ghost" onClick={() => { handleClose(); onOpenSettings?.(); }}>
                    <Pencil size={14} />
                    {t('Edit profile')}</ClButton>
                <ClButton variant="primary" onClick={() => setShareOpen(true)}>
                    <Share2 size={14} />
                    {t('Share')}</ClButton>
            </>
        ) : (
            <>
                {messageOrAdd(false)}
                <HighFiveButton userId={userId} token={token} count={profile.high_five_count ?? 0} alreadyToday={profile.high_fived_today} againAt={profile.high_five_again_at} />
            </>
        )
    ) : null;

    const menuButton = !isOwnProfile && profile ? (
        <button type="button" className="pcd-menu-btn" aria-label={t('More actions')} title={t('More actions')} onClick={openMenu} data-testid="profile-more">
            <MoreVertical size={16} aria-hidden="true" />
        </button>
    ) : undefined;

    const avatarBadge = !loading && <ProfileAvatarBadge entry={liveEntry} onMobile={onMobile} />;

    if (botHere) return botNick && nicknameEditOpen && profile ? (
        <ClModal open onClose={onClose} label={t('Change Nickname')} width={360}>
            <div style={{ padding: 16 }}>{nicknameSection}</div>
        </ClModal>
    ) : null;

    return (
        <>
            {view.mode === 'preview' ? (
                <>
                    {/* Transparent click-catcher: outside clicks close, no dim. Stacked above the
                        fullscreen call overlay (z-[9999]) so a profile opened from a tile shows. */}
                    <div className="fixed inset-0 z-[10000]" onClick={handleClose} style={{ background: 'transparent' }} />
                    <div
                        ref={cardRef}
                        role="dialog"
                        aria-label={displayName ? t('{displayName}\'s profile', { displayName }) : t('Profile')}
                        className="custom-scrollbar fixed z-[10001] ppo-pop"
                        data-closing={closing ? 'true' : undefined}
                        data-side={pos.side}
                        data-testid="profile-popover"
                        style={{
                            left: pos.left,
                            top: pos.top,
                            width: POPOUT_WIDTH,
                            ...(pos.maxHeight !== null ? {
                                maxHeight: pos.maxHeight, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain',
                            } as const : null),
                        }}
                        onClick={(e) => { e.stopPropagation(); }}
                    >
                        <ProfilePopoutCard
                            userId={userId}
                            token={token}
                            isSelf={isOwnProfile}
                            className="ppo--float"
                            data={cardData}
                            avatarId={avatarId}
                            bannerId={bannerId}
                            bannerFriendsOnly={isFriendsOnly(profile?.friends_only_fields, 'banner')}
                            loading={loading}
                            error={error}
                            onRetry={() => void fetchProfile()}
                            fallbackName={knownName}
                            presence={presenceNode}
                            activities={activities}
                            avatarBadge={avatarBadge}
                            menu={menuButton}
                            extras={previewExtras}
                            actions={previewActions}
                            mutuals={mutuals.data}
                            onOpenFull={openFull}
                        />
                    </div>
                </>
            ) : (
                <div className="pfp-layer" data-testid="profile-full-layer">
                    <ProfileFullView
                        key={`${userId}:${view.tab}`}
                        userId={userId}
                        token={token}
                        isSelf={isOwnProfile}
                        data={cardData}
                        profile={profile}
                        avatarId={avatarId}
                        bannerId={bannerId}
                        bannerFriendsOnly={isFriendsOnly(profile?.friends_only_fields, 'banner')}
                        loading={loading}
                        error={error}
                        onRetry={() => void fetchProfile()}
                        fallbackName={knownName}
                        presence={presenceNode}
                        activities={activities}
                        connections={connections}
                        avatarBadge={avatarBadge}
                        onAvatarClick={avatarBlobUrl ? () => setLightboxOpen(true) : undefined}
                        actions={fullActions}
                        menu={menuButton}
                        extras={fullExtras}
                        note={!isOwnProfile && profile ? <ProfileNoteField userId={userId} /> : null}
                        mutuals={isOwnProfile ? null : mutuals.data}
                        initialTab={view.tab}
                        onClose={handleClose}
                        closing={closing}
                        onOpenUser={openProfile ? (uid, at) => openProfile(uid, at) : undefined}
                        onOpenServer={onOpenServer ? (sid) => { onOpenServer(sid); handleClose(); } : undefined}
                        renderServerIcon={renderServerIcon}
                    />
                </div>
            )}

            {/* Avatar lightbox: a sibling, so the profile stays mounted underneath */}
            {lightboxOpen && avatarBlobUrl && (
                <ImageLightbox
                    src={avatarBlobUrl}
                    alt={displayName}
                    onClose={() => setLightboxOpen(false)}
                />
            )}

            {shareOpen && profile && isOwnProfile && (
                <ProfileShareDialog
                    token={token}
                    userId={userId}
                    data={cardData}
                    avatarId={avatarId}
                    bannerId={bannerId}
                    onClose={() => setShareOpen(false)}
                />
            )}

            {profileMenu.menu}
        </>
    );
};
