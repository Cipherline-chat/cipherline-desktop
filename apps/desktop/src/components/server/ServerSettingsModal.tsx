/**
 * ServerSettingsModal — 8-tab modal for managing a server's settings.
 *
 * Tabs:
 *   1. Overview   — name editing (MANAGE_SERVER)
 *   1b. Storage   — usage meter + the storage-grace countdown and its actions
 *                  (MANAGE_SERVER; packages/shared/storage-grace.ts)
 *   2. Roles      — list/create/edit/delete (MANAGE_ROLES)
 *   3. Members    — search/kick/ban/mute/nickname (KICK/BAN/MUTE/MANAGE_NICKNAMES)
 *   4. Invites    — full invite history (active + expired), revoke (MANAGE_SERVER).
 *                  The quick-share modal only ever creates and copies; this
 *                  is where invites are audited.
 *   5. Emojis     — upload/rename/delete this server's custom emojis
 *                  (MANAGE_EMOJIS). See docs/custom-emoji-design.md. The
 *                  picker/message-renderer consumers of the emoji list are a
 *                  separate phase — this tab only manages the set.
 *   6. Bans       — list banned users, unban (BAN_MEMBERS)
 *   7. Audit Log  — paginated action history (VIEW_AUDIT_LOG)
 *
 * Channel/category creation, editing, and permission overrides live in the
 * right-click context menus of the channel sidebar itself (ChannelSettingsDialog
 * / CategoryFormDialog) — there is no Channels tab here anymore; it duplicated
 * that UI with no capability of its own.
 *
 * The server enforces all permission checks; the UI makes the calls and
 * surfaces errors returned by the API.
 */
import { graphemeLength } from '@cipherline/shared';
import { serverNameDraftError, SERVER_NAME_INPUT_MAX_UNITS } from '../../utils/serverRoleNames';
import React, { useState, useEffect, useCallback, useRef, useLayoutEffect } from 'react';
import axios from 'axios';
import { ClButton } from '../ClButton';
import { ClSelect, ClInput, ClTextarea, ClImageCropper } from '../cl';
import { useIdentityImageGate } from '../explicit/useIdentityImageGate';
import { PasswordConfirmDialog } from '../dialog/PasswordConfirmDialog';
import { imageUploadType, imageUploadExt } from '../../utils/imageCrop';
import { DialogText } from '../dialog/DialogFrame';
import { formatClock, formatDateTime } from '../../utils/a11y/timeFormat';
import { motion, AnimatePresence } from 'framer-motion';
import '../../styles/server-dock.css';
import {
    X, Server, Shield, Users, Link, ClipboardList, ScrollText,
    Trash2, Check, Copy,
    Camera, Image as ImageIcon,
    ChevronDown, ChevronUp, Clock,
    Smile, Sticker as StickerIcon, Upload, Pencil, HardDrive,
    ShieldAlert, ShieldCheck, Search, Inbox, Bot, HandHeart, CalendarClock, Compass, ArrowLeft,
    LayoutGrid, Zap, Webhook, ArrowRight,
    Rocket,
} from 'lucide-react';
import type { ServerInfo } from '../../hooks/useServers';
import { useAttachments } from '../../hooks/useAttachments';
import { assertSharedAssetAllowed } from '../../utils/explicitBlur/sharedAssetGate';
import { IMAGE_ACCEPT_ATTR, validateImageUpload, validateEmojiUpload } from '../../utils/imageUploadValidation';
import { AVATAR_OUTPUT, BANNER_OUTPUT, cssAspectRatio } from '../../utils/imageCrop';
import { insightsSections, serverSettingsTabVisibility, type ServerSettingsTab } from '../../utils/serverSettingsAccess';
import { ServerAppsTab } from '../apps/ServerAppsTab';
import { ServerAppsPage } from '../../miniapps/ui/ServerAppsPage';
import { ServerBoostsPage } from './boosts/ServerBoostsPage';
import { useServerBoosts } from '../../hooks/useServerBoosts';
import { useAppsUsable } from '../apps/useApps';
import { useMiniappsUsable } from '../../miniapps/usable';
import { WebhooksPanel } from './webhooks/WebhooksPanel';
import { Permissions, hasPermission, formatBytes, type ServerMessageStyles } from '@cipherline/shared';
import { ServerIcon } from './ServerIcon';
import { EmojiImage } from './EmojiImage';
import { useServerEmojis, type ServerEmoji } from '../../hooks/useServerEmojis';
import { useServerStorageQuota, type ServerStorageQuota } from '../../hooks/useServerStorageQuota';
import {
    emojiQuotaExceededMessage, isStorageQuotaError,
    emojiCountLimitMessage, emojiCountNearMessage, isEmojiCountLimitError,
    EMOJI_COUNT_LIMIT_FALLBACK, EMOJI_COUNT_NOTE_AT,
} from '../../utils/serverStorageCopy';
import { DockBackdrop } from './DockBackdrop';
import { ServerStoragePanel } from './ServerStoragePanel';
import { ServerStorageGracePanel } from './ServerStorageGracePanel';
import { useServerStorageStatus } from '../../hooks/useServerStorageStatus';
import { apiUrl } from '../../utils/apiPath';
import { formatBanExpiry } from '../../utils/moderationOptions';
import { RolesTabContainer } from './roles/RolesTabContainer';
import { useToast } from '../../contexts/ToastContext';
import { UnsavedChangesContext, useUnsavedChangesGuard, useReportDirty } from '../../hooks/useUnsavedChangesGuard';
import { useEscape } from '../../hooks/useEscape';
import { writeToClipboard } from '../../utils/clipboard';
import { ServerModerationTab } from './ServerModerationTab';
import { ServerMembersPage } from './members/ServerMembersPage';
import type { FriendStatusEntry } from '../../utils/userStatusModel';
import { ServerSafetyTab } from './ServerSafetyTab';
import { DiscoveryTab } from './discovery/DiscoveryTab';
import { useDiscoveryVisible } from '../discover/useDiscoveryVisible';
import { discoveryJump, spotlight } from './discovery/discoveryJump';
import type { ReadinessTarget } from '../discover/discoveryApi';
import { requestOpenSettings } from '../../utils/openSettingsRequest';
import { ServerTemplatesSection } from './templates/TemplatesBackupCard';
import { ServerRulesTab, type RulesPage } from './ServerRulesTab';
import { BlockedMark, BlockedNotes } from './BlockedNotes';
import { useServerBlocked } from '../../utils/serverBlocked';
import { openServerPage } from './menu/serverPages';
import { useSlurPrompt } from '../../hooks/useSlurPrompt';
import { AutomationsTab } from './community/AutomationsTab';
import { WelcomeRolesTab } from './community/WelcomeRolesTab';
import { InsightsActivityTab, type InsightsView } from './insights/InsightsActivityTab';
import { lookingFor, searchSettings, type SettingsSearchEntry } from './settingsSearch';
import { SETTINGS_HELP } from './settingsHelp';
import { HelpButton } from './safety/parts';
import type { SafetyTarget } from './safety/safetyLogic';
import { useModInboxCounts } from '../modinbox/useModInboxCounts';
import '../../styles/mod-settings-ia.css';
import { AuditLogTab } from './audit/AuditLogTab';
import { EMOJI_NAME_RE, sanitizeEmojiNameInput, toShortcode } from '../../utils/emojiNames';
import { BulkEmojiDialog } from '../emoji/BulkEmojiDialog';
import { ServerStickersTab } from '../stickers/ServerStickersTab';
import { serverCreateGapMs } from '../../utils/emojiBulk/batch';
import * as i18n from '../../i18n';

// ── Helper Types ─────────────────────────────────────────────────────────────

interface Invite {
    code: string;
    inviter_user_id: string;
    /** Username of the member who created this invite (from User join). */
    inviter_username: string | null;
    inviter_discriminator: number | null;
    created_at: string;
    expires_at: string | null;
    max_uses: number | null;
    uses: number;
}

interface InviteUseEntry {
    user_id: string;
    username: string | null;
    discriminator: number | null;
    joined_at: string;
}

interface BanEntry {
    user_id: string;
    username: string | null;
    discriminator: number | null;
    ban_reason: string | null;
    banned_at: string;
    /** null = permanent; otherwise the server lifts the ban at this time by itself. */
    banned_until?: string | null;
}


// ── Props ────────────────────────────────────────────────────────────────────

interface Props {
    server: ServerInfo;
    token: string | null;
    userId: string | null;
    /** Caller's resolved server-level permission bitfield. Drives canManage flags. */
    myPermissions?: bigint;
    onClose: () => void;
    onServerUpdated: (updated: Partial<ServerInfo>) => void;
    /** Bumps when a server-save / unsave lands so ServerStoragePanel refetches. */
    storageRefreshKey?: number;
    /**
     * Deep link into one tab instead of the caller's usual landing tab.
     *
     * Used by callers that mean "take me to Members" (where the transfer UI
     * lives) rather than the owner's usual first tab, Overview.
     *
     * `nonce`, not the tab id, is what re-targets an ALREADY-OPEN modal. A bare
     * tab id would be a no-op prop on a second click at the same destination,
     * and would also yank the user back off any tab they picked by hand on the
     * next unrelated re-render.
     *
     * A request for a tab this user can't see is ignored, not honoured — see
     * `activeTab` below, which clamps to `tabVisibility` either way.
     *
     * `proOnly` (Members only): open the member list filtered to members who
     * have Pro — the storage-grace "Transfer ownership" action, since moving
     * the server to a Pro member is what ends the grace with nothing removed.
     */
    tabRequest?: { tab: ServerSettingsTab; nonce: number; proOnly?: boolean; auditMemberId?: string; membersFilter?: 'banned' | 'timed_out'; caseNumber?: number };
    /** Opens the full-screen Mod inbox (closing Settings). Absent when the viewer cannot use it: the header button hides. */
    onOpenModInbox?: () => void;
    /** Live presence for the Members page (Dashboard's map); without it the roster's own status is shown. */
    friendStatuses?: Record<string, FriendStatusEntry>;
    presenceAuthoritative?: boolean;
}

// ── Shared UI primitives ─────────────────────────────────────────────────────

const sectionLabel = 'text-[11px] font-mono font-semibold uppercase tracking-widest text-cl-faint mb-2';

/** The banner preview's shape: exactly the crop's (see cssAspectRatio). */
const BANNER_ASPECT = cssAspectRatio(BANNER_OUTPUT);
/** Same width as ClImageCropper's wide frame, so the preview is the size the
 *  user just positioned it at; narrower panes shrink it, keeping the shape. */
const BANNER_PREVIEW_MAX_W = 420;

// ── Tab definitions ──────────────────────────────────────────────────────────

type Tab = ServerSettingsTab;

/** "Dry Dock" station groups — the sidebar clusters tabs by the kind of work
 *  they do on the vessel: steering it, managing who crews it, and the ship's
 *  papers. Grouping only; tab ids/labels/permission gating are unchanged. */
const TAB_SECTIONS: { name: string; ids: Tab[] }[] = [
    { get name() { return i18n.t('Server'); },                ids: ['overview', 'storage', 'boosts'] },
    { get name() { return i18n.t('People'); },                ids: ['members', 'roles', 'invites'] },
    { get name() { return i18n.t('Customize'); },             ids: ['emojis', 'stickers'] },
    // Moderation UX (SPEC 1.1): five moderation destinations, not nine. Bans are a Members filter chip (UX-1).
    { get name() { return i18n.t('Safety & moderation'); },   ids: ['safety', 'rules', 'moderation', 'audit'] },
    // (No "My activity": a member's own page, it moved to the server menu as "Leaderboard & my activity", UX round 2026-12-02.)
    { get name() { return i18n.t('Community'); },             ids: ['welcome', 'automations', 'insights', 'discovery'] },
    // Apps and bots (apps-store plan 2.1, 2026-12-13): apps are not bots, so each has its own page. Tab id 'apps' stays the
    // bot list (older deep links), 'miniapps' is the Apps page.
    { get name() { return i18n.t('Apps and bots'); },         ids: ['miniapps', 'apps', 'webhooks'] },
];

/** Tabs that render their own page header (ModKit PageHeader) instead of the dock's. */
const OWN_HEADER_TABS: ReadonlySet<ServerSettingsTab> = new Set<ServerSettingsTab>(['audit', 'safety', 'rules', 'moderation', 'welcome', 'automations', 'discovery']);

const TABS: { id: Tab; label: string; icon: React.ReactNode; description?: string }[] = [
    { id: 'overview',  get label() { return i18n.t('Overview'); },   icon: <Server size={18} />,        get description() { return i18n.t('Server identity, icon & banner'); } },
    { id: 'storage',   get label() { return i18n.t('Storage'); },    icon: <HardDrive size={18} />,     get description() { return i18n.t('Saved storage, emojis & limits'); } },
    { id: 'boosts',    get label() { return i18n.t('Boosts'); },     icon: <Rocket size={18} />,        get description() { return i18n.t('Boost level and what it gives'); } },
    { id: 'roles',     get label() { return i18n.t('Roles'); },      icon: <Shield size={18} />,        get description() { return i18n.t('Hierarchy, permissions & members'); } },
    { id: 'members',   get label() { return i18n.t('Members'); },    icon: <Users size={18} />,         get description() { return i18n.t('Browse, moderate, ban, assign roles'); } },
    { id: 'invites',   get label() { return i18n.t('Invites'); },    icon: <Link size={18} />,          get description() { return i18n.t('Every invite, active and past'); } },
    { id: 'emojis',    get label() { return i18n.t('Emojis'); },     icon: <Smile size={18} />,         get description() { return i18n.t('Custom emojis for this server'); } },
    { id: 'stickers',  get label() { return i18n.t('Stickers'); },   icon: <StickerIcon size={18} />,   get description() { return i18n.t('Stickers for this server'); } },
    { id: 'safety',    get label() { return i18n.t('Safety'); },     icon: <ShieldCheck size={18} />,   get description() { return i18n.t('Protection level, lockdown & joins'); } },
    { id: 'rules',     get label() { return i18n.t('Rules & filters'); }, icon: <ScrollText size={18} />, get description() { return i18n.t('Server rules, filters & word lists'); } },
    { id: 'moderation', get label() { return i18n.t('Moderation'); }, icon: <ShieldAlert size={18} />,   get description() { return i18n.t('Cases, reports, bulk ban & purge'); } },
    { id: 'audit',     get label() { return i18n.t('Audit log'); },  icon: <ClipboardList size={18} />, get description() { return i18n.t('Admin and moderation history'); } },
    { id: 'welcome',   get label() { return i18n.t('Welcome & roles'); }, icon: <HandHeart size={18} />, get description() { return i18n.t('Starting roles, sticky roles & role menus'); } },
    { id: 'automations', get label() { return i18n.t('Automations'); }, icon: <Bot size={18} />,        get description() { return i18n.t('Recipes, your automations & their run log'); } },
    { id: 'insights',  get label() { return i18n.t('Insights & activity'); }, icon: <CalendarClock size={18} />, get description() { return i18n.t('When people are active, the leaderboard & level roles'); } },
    { id: 'discovery', get label() { return i18n.t('Discovery'); }, icon: <Compass size={18} />,       get description() { return i18n.t('List your server in Discover'); } },
    { id: 'miniapps',  get label() { return i18n.t('Apps'); },       icon: <LayoutGrid size={18} />,    get description() { return i18n.t('Apps draw a screen in their own channel. They run on members\' computers, sealed off from the chat.'); } },
    { id: 'apps',      get label() { return i18n.t('Bots'); },       icon: <Zap size={18} />,        get description() { return i18n.t('Bots in this server, what they can do and see'); } },
    { id: 'webhooks',  get label() { return i18n.t('Webhooks'); },   icon: <Webhook size={18} />,       get description() { return i18n.t('Post into channels from other services'); } },
];

// ── Overview Tab ─────────────────────────────────────────────────────────────

function OverviewTab({ server, token, userId, onServerUpdated, canManageServer, isOwner, canUndoTemplates, onOpenBackups, onDeleted, onDirtyChange }: {
    server: ServerInfo;
    token: string | null;
    onServerUpdated: (u: Partial<ServerInfo>) => void;
    canManageServer?: boolean;
    /** True only for the server owner — shows the Danger Zone. */
    isOwner?: boolean;
    userId?: string | null;
    /** Owner, trusted admin or Administrator: may undo a template. */
    canUndoTemplates?: boolean;
    /** "Restore from backup": opens the Safety tab, where the snapshots live. */
    onOpenBackups?: () => void;
    /** Called after a successful server deletion so the parent can close. */
    onDeleted?: () => void;
    /** Lets the shell guard close / tab-switch while the form has unsaved edits. */
    onDirtyChange?: (dirty: boolean) => void;
}) {
    const [name, setName] = useState(server.name);
    const [description, setDescription] = useState(server.description ?? '');
    const [defaultNotifLevel, setDefaultNotifLevel] = useState<'all' | 'mentions'>(
        server.default_notification_level ?? 'all'
    );
    const [systemChannelId, setSystemChannelId] = useState<string | null>(
        server.system_channel_id ?? null
    );
    /** Message card styles in this server's channels (packages/shared/card-style.ts). */
    const [messageStyles, setMessageStyles] = useState<ServerMessageStyles>(server.message_styles ?? 'on');
    /** Text channels available for system message routing. Fetched on mount. */
    const [textChannels, setTextChannels] = useState<Array<{ channel_id: string; name: string }>>([]);
    const [iconAttachment, setIconAttachment] = useState(server.icon_attachment);
    const [iconKeyB64, setIconKeyB64] = useState(server.icon_key_b64);
    const [iconNonceB64, setIconNonceB64] = useState(server.icon_nonce_b64);
    const [bannerAttachment, setBannerAttachment] = useState(server.banner_attachment);
    const [bannerKeyB64, setBannerKeyB64] = useState(server.banner_key_b64);
    const [bannerNonceB64, setBannerNonceB64] = useState(server.banner_nonce_b64);
    const [iconPreview, setIconPreview] = useState<string | null>(null);   // local blob URL while uploading
    const [bannerPreview, setBannerPreview] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [uploading, setUploading] = useState<'icon' | 'banner' | null>(null);
    const [saved, setSaved] = useState(false);
    /** The picked image awaiting crop, and which surface it was picked for. */
    const [cropTarget, setCropTarget] = useState<{ kind: 'icon' | 'banner'; file: File } | null>(null);
    const iconInputRef = useRef<HTMLInputElement>(null);
    const bannerInputRef = useRef<HTMLInputElement>(null);
    const toast = useToast();

    // ── Delete server dialog state ────────────────────────────────────────
    const [showDeleteDialog, setShowDeleteDialog] = useState(false);
    const [deletePassword, setDeletePassword] = useState('');
    const [deleting, setDeleting]   = useState(false);
    const [deleteError, setDeleteError] = useState<string | null>(null);

    const openDeleteDialog  = () => { setDeletePassword(''); setDeleteError(null); setShowDeleteDialog(true); };
    const closeDeleteDialog = () => { setShowDeleteDialog(false); setDeletePassword(''); setDeleteError(null); };

    const handleDeleteServer = async () => {
        if (!token || !deletePassword.trim() || deleting) return;
        setDeleting(true);
        setDeleteError(null);
        try {
            await axios.delete(apiUrl`/servers/${server.server_id}`, {
                data: { password: deletePassword },
                headers: { Authorization: `Bearer ${token}` },
            });
            onDeleted?.();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            setDeleteError(e?.response?.data?.message ?? i18n.t('Failed to delete server'));
        } finally {
            setDeleting(false);
        }
    };

    const { uploadEncryptedFile } = useAttachments(token);

    // Load the server's text channels so the system-channel picker is populated.
    useEffect(() => {
        if (!token) return;
        axios.get(apiUrl`/servers/${server.server_id}/channels`, {
            headers: { Authorization: `Bearer ${token}` },
        }).then(res => {
            const channels: Array<{ channel_id: string; name: string; kind: string }> = res.data ?? [];
            setTextChannels(channels.filter(c => c.kind === 'text').map(c => ({ channel_id: c.channel_id, name: c.name })));
        }).catch(() => { /* non-fatal — picker just won't be populated */ });
    }, [token, server.server_id]);

    const dirty =
        name.trim() !== server.name ||
        (description.trim() || null) !== (server.description ?? null) ||
        iconAttachment !== server.icon_attachment ||
        bannerAttachment !== server.banner_attachment ||
        defaultNotifLevel !== (server.default_notification_level ?? 'all') ||
        systemChannelId !== (server.system_channel_id ?? null) ||
        messageStyles !== (server.message_styles ?? 'on');
    useReportDirty(dirty, onDirtyChange);

    /** Hand a picked file to the cropper; the cropped blob comes back via onConfirm. */
    const pickForCrop = (kind: 'icon' | 'banner', e: React.ChangeEvent<HTMLInputElement>) => {
        const result = validateImageUpload(e.target.files?.[0]);
        // Always clear the input: without this, cancelling the cropper and
        // re-picking the same file fires no change event.
        if (e.target) e.target.value = '';
        if (!result.ok) { toast.push({ kind: 'error', message: result.reason }); return; }
        if (result.file) setCropTarget({ kind, file: result.file });
    };

    /** Upload the cropped blob straight away — this surface commits the image on
     *  pick and keeps the keys in state for the later PATCH. */
    const identityImageAllowed = useIdentityImageGate();
    const handleCropped = async (blob: Blob) => {
        const kind = cropTarget?.kind;
        setCropTarget(null);
        if (!kind) return;
        // On-device check (utils/explicitBlur): an explicit-looking server icon / banner is refused, whatever the blur setting. Local only.
        if (!(await identityImageAllowed(blob))) return;
        try {
            setUploading(kind);
            // Local preview while we wait for the round-trip
            const preview = URL.createObjectURL(blob);
            if (kind === 'icon')   setIconPreview(preview);   else setBannerPreview(preview);

            // Encrypted upload — same primitive as user avatars/banners. An animated
            // pick comes back from the cropper as an animated WebP, so the MIME (which
            // the receiving side uses to decide whether the image can move) is the
            // blob's own, never a hard-coded JPEG.
            const mime = imageUploadType(blob);
            const ext = imageUploadExt(mime);
            const { attachmentId, keyB64, nonceB64 } = await uploadEncryptedFile(
                blob,
                kind === 'icon' ? `server-icon.${ext}` : `server-banner.${ext}`,
                mime,
            );
            if (kind === 'icon')   { setIconAttachment(attachmentId);   setIconKeyB64(keyB64);   setIconNonceB64(nonceB64); }
            else                   { setBannerAttachment(attachmentId); setBannerKeyB64(keyB64); setBannerNonceB64(nonceB64); }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            toast.push({ kind: 'error', message: e?.message ?? i18n.t('Upload failed') });
        } finally {
            setUploading(null);
        }
    };

    const handleClearImage = (kind: 'icon' | 'banner') => {
        if (kind === 'icon') {
            setIconAttachment(null); setIconKeyB64(null); setIconNonceB64(null);
            if (iconPreview) URL.revokeObjectURL(iconPreview);
            setIconPreview(null);
        } else {
            setBannerAttachment(null); setBannerKeyB64(null); setBannerNonceB64(null);
            if (bannerPreview) URL.revokeObjectURL(bannerPreview);
            setBannerPreview(null);
        }
    };

    const handleSave = async () => {
        if (!token || !name.trim() || serverNameDraftError(name) !== null || graphemeLength(name.trim()) < 2) return;
        setSaving(true);
        try {
            // Build the patch body — only send fields the user actually changed.
            const patch: Record<string, unknown> = {};
            if (name.trim() !== server.name) patch.name = name.trim();
            if ((description.trim() || null) !== (server.description ?? null)) {
                patch.description = description.trim();
            }
            if (iconAttachment !== server.icon_attachment) {
                patch.icon_attachment = iconAttachment ?? '';
                if (iconAttachment && iconKeyB64 && iconNonceB64) {
                    patch.icon_key_b64   = iconKeyB64;
                    patch.icon_nonce_b64 = iconNonceB64;
                }
            }
            if (bannerAttachment !== server.banner_attachment) {
                patch.banner_attachment = bannerAttachment ?? '';
                if (bannerAttachment && bannerKeyB64 && bannerNonceB64) {
                    patch.banner_key_b64   = bannerKeyB64;
                    patch.banner_nonce_b64 = bannerNonceB64;
                }
            }
            if (defaultNotifLevel !== (server.default_notification_level ?? 'all')) {
                patch.default_notification_level = defaultNotifLevel;
            }
            if (systemChannelId !== (server.system_channel_id ?? null)) {
                patch.system_channel_id = systemChannelId ?? '';
            }
            if (messageStyles !== (server.message_styles ?? 'on')) {
                patch.message_styles = messageStyles;
            }
            await axios.patch(
                apiUrl`/servers/${server.server_id}`,
                patch,
                { headers: { Authorization: `Bearer ${token}` } },
            );
            onServerUpdated({
                name: name.trim(),
                description: description.trim() || null,
                icon_attachment: iconAttachment,
                icon_key_b64: iconKeyB64,
                icon_nonce_b64: iconNonceB64,
                banner_attachment: bannerAttachment,
                banner_key_b64: bannerKeyB64,
                banner_nonce_b64: bannerNonceB64,
                default_notification_level: defaultNotifLevel,
                system_channel_id: systemChannelId,
                message_styles: messageStyles,
            });
            setSaved(true);
            setTimeout(() => setSaved(false), 2000);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            toast.push({ kind: 'error', message: e?.response?.data?.message ?? i18n.t('Failed to save') });
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="space-y-6">
            {/* Identity card — banner, icon and name read as a single "who
                this server is" group, not three independent sections.

                The banner preview is EXACTLY the crop's shape (BANNER_ASPECT,
                derived from BANNER_OUTPUT — the same numbers ClImageCropper
                frames and exports), capped at the cropper's 420px frame width.
                It used to be a full-width, fixed-height (h-32) strip: ~4.5:1+
                in this pane, so `object-cover` cut the top and bottom off the
                2.5:1 image the user had just positioned. The icon + name column
                sits beside the banner and wraps underneath it when the pane is
                too narrow for both. */}
            <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-5">
              <div className="flex flex-wrap items-start gap-x-6 gap-y-5">
                <div className="w-full min-w-0" style={{ maxWidth: BANNER_PREVIEW_MAX_W }}>
                    <p className={sectionLabel}>{i18n.t('Banner')}</p>
                    <div className="relative">
                        <button
                            type="button"
                            data-testid="server-banner-preview"
                            className="block w-full p-0 rounded-xl bg-cl-surface overflow-hidden border border-cl-border cursor-pointer group relative focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cl-lume"
                            style={{ aspectRatio: BANNER_ASPECT }}
                            onClick={() => bannerInputRef.current?.click()}
                            aria-label={bannerAttachment || bannerPreview ? i18n.t('Change server banner') : i18n.t('Upload server banner')}
                        >
                            {bannerPreview ? (
                                <img src={bannerPreview} alt={i18n.t('Banner preview')} className="w-full h-full object-cover" />
                            ) : bannerAttachment && bannerKeyB64 && bannerNonceB64 ? (
                                <ServerIcon
                                    serverId={server.server_id}
                                    name={server.name}
                                    attachmentId={bannerAttachment}
                                    keyB64={bannerKeyB64}
                                    nonceB64={bannerNonceB64}
                                    token={token}
                                    banner
                                    className="w-full h-full"
                                    animate
                                />
                            ) : (
                                <div className="w-full h-full flex items-center justify-center text-cl-faint group-hover:text-cl-muted transition-colors">
                                    <ImageIcon size={28} />
                                    <span className="ml-2 text-xs">{i18n.t('Upload banner')}</span>
                                </div>
                            )}
                            <div className="absolute inset-0 flex items-center justify-center bg-pure-black/0 group-hover:bg-pure-black/40 group-focus-visible:bg-pure-black/40 transition-colors">
                                <Camera size={20} className="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 text-cl-text transition-opacity" />
                            </div>
                        </button>
                        {(bannerAttachment || bannerPreview) && (
                            <ClButton
                                icon
                                size="sm"
                                variant="ghost"
                                onClick={() => handleClearImage('banner')}
                                tooltip={i18n.t('Remove banner')}
                                // Position only: a background here paints the button's
                                // square outer wrapper, which showed as a dark box
                                // around the round X. The round cap has its own fill.
                                style={{ position: 'absolute', top: 8, right: 8 }}
                            >
                                <X size={14} aria-hidden />
                                <span className="sr-only">{i18n.t('Remove banner')}</span>
                            </ClButton>
                        )}
                    </div>
                    <p className="mt-2 mb-0 text-[11px] text-cl-faint">
                        {i18n.t('Cropped to 2.5:1 · {width}×{height}', { width: BANNER_OUTPUT.width, height: BANNER_OUTPUT.height })}
                    </p>
                    <input
                        ref={bannerInputRef}
                        type="file"
                        accept={IMAGE_ACCEPT_ATTR}
                        className="hidden"
                        onChange={e => pickForCrop('banner', e)}
                    />
                </div>

                {/* Icon (square 512x512) above the name, beside the banner */}
                <div className="flex-1 min-w-[220px] flex flex-col gap-5">
                    <div className="shrink-0">
                        <p className={sectionLabel}>{i18n.t('Icon')}</p>
                        {/* Wrapper is the positioning box for the corner X: the
                            icon box itself clips (overflow-hidden), and the X is
                            a sibling, not a child, so clicking it can't also open
                            the file picker. */}
                        <div className="relative w-20 h-20">
                        <div
                            className="w-20 h-20 rounded-2xl overflow-hidden border border-cl-border cursor-pointer relative group bg-cl-surface"
                            onClick={() => iconInputRef.current?.click()}
                        >
                            {iconPreview ? (
                                <img src={iconPreview} alt={i18n.t('Icon preview')} className="w-full h-full object-cover" />
                            ) : (
                                <ServerIcon
                                    serverId={server.server_id}
                                    name={name || server.name}
                                    attachmentId={iconAttachment}
                                    keyB64={iconKeyB64}
                                    nonceB64={iconNonceB64}
                                    token={token}
                                    className="w-full h-full text-2xl"
                                    animate
                                />
                            )}
                            <div className="absolute inset-0 flex items-center justify-center bg-pure-black/0 group-hover:bg-pure-black/40 transition-colors">
                                <Camera size={18} className="opacity-0 group-hover:opacity-100 text-cl-text transition-opacity" />
                            </div>
                        </div>
                        {(iconAttachment || iconPreview) && (
                            <ClButton
                                icon
                                variant="ghost"
                                className="clb--icon-xs"
                                onClick={() => handleClearImage('icon')}
                                tooltip={i18n.t('Remove icon')}
                                style={{ position: 'absolute', top: -8, right: -8 }}
                            >
                                <X size={12} aria-hidden />
                                <span className="sr-only">{i18n.t('Remove server icon')}</span>
                            </ClButton>
                        )}
                        </div>
                        <input
                            ref={iconInputRef}
                            type="file"
                            accept={IMAGE_ACCEPT_ATTR}
                            className="hidden"
                            onChange={e => pickForCrop('icon', e)}
                        />
                    </div>

                    <div className="w-full">
                        <p className={sectionLabel}>{i18n.t('Server Name')}</p>
                        <ClInput
                            type="text"
                            value={name}
                            onChange={e => setName(e.target.value)}
                            maxLength={SERVER_NAME_INPUT_MAX_UNITS}
                            aria-invalid={serverNameDraftError(name) !== null}
                            placeholder={i18n.t('Server name…')}
                            // Belt-and-braces: this whole tab is hidden without
                            // MANAGE_SERVER, but the field itself should never be
                            // typeable by someone who can't save it. Ungated, it
                            // was the thing plain members ended up staring at.
                            disabled={!canManageServer}
                        />
                        {serverNameDraftError(name) && <div role="alert" className="cl-fmsg">{serverNameDraftError(name)}</div>}
                    </div>
                </div>
              </div>
            </div>

            {/* Description card */}
            <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-5">
                <div className="flex items-center justify-between mb-2">
                    <p className={sectionLabel + ' mb-0'}>{i18n.t('Description')}</p>
                    <span className="text-[10px] text-cl-faint">{description.length}/1000</span>
                </div>
                <ClTextarea
                    value={description}
                    onChange={e => setDescription(e.target.value.slice(0, 1000))}
                    rows={4}
                    className="resize-none font-sans"
                    placeholder={i18n.t('Tell people what this server is about. Shown in the invite preview and server panel.')}
                    disabled={!canManageServer}
                />
            </div>

            {/* Messaging card — default notification level + system channel,
                admin only. Both gated on the same permission, so the card
                either renders whole or not at all. */}
            {canManageServer && (
                <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 divide-y divide-white/[0.05]">
                    <div className="p-5">
                        <p className={sectionLabel}>{i18n.t('Default Notifications')}</p>
                        <p className="text-[11px] text-cl-faint mb-3">
                            {i18n.t('This sets the default notification level for all members when they join the server. Individual members can always override this for themselves.')}</p>
                        <div className="flex gap-2">
                            {(['all', 'mentions'] as const).map(lvl => (
                                <ClButton
                                    key={lvl}
                                    onClick={() => setDefaultNotifLevel(lvl)}
                                    active={defaultNotifLevel === lvl}
                                    variant="ghost"
                                    className="clb--chip"
                                >
                                    {(lvl === 'all' ? i18n.t('All Messages') : i18n.t('@Mentions Only'))}
                                </ClButton>
                            ))}
                        </div>
                    </div>

                    <div className="p-5">
                        <p className={sectionLabel}>{i18n.t('System Messages Channel')}</p>
                        <p className="text-[11px] text-cl-faint mb-3">
                            {i18n.t('Server events like member joins, leaves, kicks, and bans are posted here as system messages. Set to "None" to disable system messages.')}</p>
                        <ClSelect
                            options={[
                                { value: '', label: i18n.t('None — system messages disabled') },
                                ...textChannels.map(ch => ({ value: ch.channel_id, label: `#${ch.name}` })),
                            ]}
                            value={systemChannelId ?? ''}
                            onChange={(v) => setSystemChannelId(v || null)}
                            style={{ width: '100%' }}
                        />
                    </div>

                    {/* Message card styles: members can give their messages a
                        card ("Style your own message card"). This turns the
                        styling off, or just its animation, for everyone in
                        this server's channels. DMs are unaffected, and the
                        styles themselves stay encrypted: this is a display
                        rule, not something the server reads. */}
                    <div className="p-5" data-testid="server-message-styles">
                        <p className={sectionLabel}>{i18n.t('Message Styles')}</p>
                        <p className="text-[11px] text-cl-faint mb-3">
                            {i18n.t('Members with the Style Messages permission (Roles, or per channel) can give a message a card: rules, announcements, events. Choose how cards show in this server\'s channels for everyone. Each member can still go plainer for themselves.')}</p>
                        <div className="flex gap-2 flex-wrap" aria-label={i18n.t('Message styles')}>
                            {([['on', 'On'], ['no_animation', 'No animation'], ['off', 'Off']] as const).map(([v, label]) => (
                                <ClButton
                                    key={v}
                                    onClick={() => setMessageStyles(v)}
                                    active={messageStyles === v}
                                    variant="ghost"
                                    className="clb--chip"
                                >
                                    {label}
                                </ClButton>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* Save bar */}
            <div className="flex items-center justify-end gap-3">
                {uploading && (
                    <span className="text-xs text-cl-faint">{i18n.t('Uploading {uploading}…', { uploading })}</span>
                )}
                <ClButton
                    size="sm"
                    disabled={saving || !!uploading || !name.trim() || serverNameDraftError(name) !== null || !dirty}
                    loading={saving}
                    onClick={handleSave}
                >
                    {saving ? i18n.t('Saving…') : saved ? i18n.t('Saved!') : i18n.t('Save Changes')}
                </ClButton>
            </div>

            {/* Server info card — IDs. (The storage meter moved to its own
                Storage tab with the storage-grace countdown, 2026-10-12.) */}
            <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-5 space-y-4">
                <div className="space-y-3">
                    <div>
                        <p className={sectionLabel}>{i18n.t('Server ID')}</p>
                        <p className="text-xs text-cl-faint font-mono">{server.server_id}</p>
                    </div>
                    <div>
                        <p className={sectionLabel}>{i18n.t('Owner')}</p>
                        <p className="text-xs text-cl-faint font-mono">{server.owner_user_id}</p>
                    </div>
                </div>
            </div>

            {/* ── Templates and backup (moderation suite Phase 5a) — managers only ── */}
            {canManageServer && (
                <ServerTemplatesSection server={{ server_id: server.server_id, name: server.name }} token={token} userId={userId ?? null} canUndo={!!canUndoTemplates} onOpenBackups={onOpenBackups} />
            )}

            {/* ── Danger Zone — owner only ─────────────────────────────── */}
            {isOwner && (
                <div className="mt-8 rounded-xl border border-cl-flash/25 bg-cl-flash/[0.04]">
                    <div className="px-5 py-4 border-b border-cl-flash/15">
                        <p className="text-[11px] font-mono font-semibold uppercase tracking-widest text-cl-flash-text/70">{i18n.t('Danger Zone')}</p>
                    </div>
                    <div className="px-5 py-4 flex items-center justify-between gap-6">
                        <div className="min-w-0">
                            <p className="text-[14px] font-semibold text-cl-text">{i18n.t('Delete this server')}</p>
                            <p className="text-[12px] text-cl-faint mt-0.5">
                                {i18n.t('Permanently removes all channels, messages, roles, and members. This cannot be undone.')}</p>
                        </div>
                        <ClButton variant="danger" onClick={openDeleteDialog}>
                            {i18n.t('Delete Server')}</ClButton>
                    </div>
                </div>
            )}

            {/* ── Delete confirmation dialog ───────────────────────────── */}
            <PasswordConfirmDialog
                open={showDeleteDialog}
                onClose={closeDeleteDialog}
                onSubmit={handleDeleteServer}
                overlayStyle={{ zIndex: 1100 }}
                label={i18n.t('Delete {serverName}', { serverName: server.name })}
                icon={<Trash2 size={18} strokeWidth={2.2} />}
                title={<>{i18n.t('Delete “{serverName}”?', { serverName: server.name })}</>}
                subtitle={i18n.t('This can\'t be undone.')}
                password={deletePassword}
                onPasswordChange={(v) => { setDeletePassword(v); setDeleteError(null); }}
                error={deleteError}
                busy={deleting}
                submitLabel="Delete server"
                busyLabel={i18n.t('Deleting…')}
                hint={i18n.t('Deleted for everyone')}
            >
                <DialogText>
                    {i18n.tx('This permanently deletes all channels, messages, roles, and members. It <strong>cannot be undone</strong>.', undefined, { strong: (chunks) => <strong>{chunks}</strong> })}</DialogText>
            </PasswordConfirmDialog>

            {/* Crop step — one mount, dimensions/shape switch on the picked target.
                ClModal's overlay sits at z-index 1000 (cl-kit-ext.css) while this
                settings shell is z-index 50, so the cropper stacks above without
                an overlayStyle override; the shell's Escape handler bails while
                any `.cl-kit .mod` is mounted, so Escape closes only the cropper.

                Both kinds mask as rect: unlike user/group avatars, server icons
                render as rounded SQUARES (rounded-2xl here, rounded-xl in the
                masthead), so a circular mask would preview a tighter crop than
                the user actually gets. */}
            <ClImageCropper
                open={!!cropTarget}
                file={cropTarget?.file ?? null}
                outputWidth={cropTarget?.kind === 'banner' ? BANNER_OUTPUT.width : AVATAR_OUTPUT.width}
                outputHeight={cropTarget?.kind === 'banner' ? BANNER_OUTPUT.height : AVATAR_OUTPUT.height}
                shape="rect"
                allowAnimated
                keepTransparency={cropTarget?.kind === 'icon'}
                title={cropTarget?.kind === 'banner' ? i18n.t('Position the server banner') : i18n.t('Position the server icon')}
                onCancel={() => setCropTarget(null)}
                onConfirm={handleCropped}
            />
        </div>
    );
}

// ── Members Tab: components/server/members/ServerMembersPage.tsx ─────────────

// ── Invites Tab ──────────────────────────────────────────────────────────────

/** Format a relative time string for joined_at / created_at dates. */
function relativeTime(iso: string): string {
    const diff = Date.now() - new Date(iso).getTime();
    const mins  = Math.floor(diff / 60_000);
    const hours = Math.floor(diff / 3_600_000);
    const days  = Math.floor(diff / 86_400_000);
    if (mins  <  1) return 'just now';
    if (mins  < 60) return `${mins}m ago`;
    if (hours < 24) return `${hours}h ago`;
    return `${days}d ago`;
}

/** Render a username#discriminator tag, or just the username if no disc. */
function displayName(username: string | null, discriminator: number | null): string {
    if (!username) return i18n.t('Unknown');
    return discriminator ? `${username}#${String(discriminator).padStart(4, '0')}` : username;
}

/** One collapsible invite row. */
function InviteRow({
    inv, token, serverId, onRevoke, canRevoke,
}: {
    inv: Invite;
    token: string | null;
    serverId: string;
    onRevoke: (code: string) => void;
    canRevoke: boolean;
}) {
    const [copied,       setCopied]       = useState(false);
    const [expanded,     setExpanded]     = useState(false);
    const [uses,         setUses]         = useState<InviteUseEntry[] | null>(null);
    const [usesLoading,  setUsesLoading]  = useState(false);
    const [revoking,     setRevoking]     = useState(false);
    const toast = useToast();

    const link = `https://cipherline.chat/invite/${inv.code}`;
    const isExpired = inv.expires_at ? new Date(inv.expires_at) < new Date() : false;
    const isExhausted = inv.max_uses !== null && inv.uses >= inv.max_uses;

    const copy = () => {
        writeToClipboard(link).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
        }).catch(() => {
            toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') });
        });
    };

    const toggleExpand = async () => {
        if (!expanded && uses === null) {
            setUsesLoading(true);
            try {
                const res = await axios.get(
                    apiUrl`/servers/${serverId}/invites/${inv.code}/uses`,
                    { headers: { Authorization: `Bearer ${token}` } },
                );
                setUses(res.data ?? []);
            } catch { setUses([]); }
            finally { setUsesLoading(false); }
        }
        setExpanded(v => !v);
    };

    const revoke = async () => {
        if (!canRevoke) return;
        setRevoking(true);
        try {
            await axios.delete(
                apiUrl`/servers/${serverId}/invites/${inv.code}`,
                { headers: { Authorization: `Bearer ${token}` } },
            );
            onRevoke(inv.code);
        } catch { setRevoking(false); }
    };

    return (
        <div className={`border rounded-xl overflow-hidden transition-colors ${
            isExpired || isExhausted
                ? 'border-cl-border/40 bg-cl-raise/5'
                : 'border-cl-border bg-cl-raise/20'
        }`}>
            {/* Main row */}
            <div className="flex items-center gap-2 px-3 py-2.5">
                {/* Link preview */}
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 mb-0.5">
                        <Link size={11} className="shrink-0 text-cl-lume-text/60" />
                        <code className={`text-[12px] font-mono truncate ${isExpired || isExhausted ? 'text-cl-faint line-through' : 'text-cl-lume-text'}`}>
                            cipherline.chat/invite/{inv.code}
                        </code>
                        {(isExpired || isExhausted) && (
                            <span className="text-[10px] text-cl-flash-text/70 font-medium shrink-0">
                                {(isExpired ? i18n.t('Expired') : i18n.t('Exhausted'))}
                            </span>
                        )}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[11px] text-cl-faint">
                            {i18n.tx('Created by <span>{displayName}</span>', { displayName: displayName(inv.inviter_username, inv.inviter_discriminator) }, { span: (chunks) => <span className="text-cl-muted font-medium">{chunks}</span> })}
                        </span>
                        <span className="text-cl-border">·</span>
                        <span className="text-[11px] text-cl-faint">
                            {(inv.max_uses ? i18n.tx('<span>{uses}</span>/{max_uses} uses', { uses: inv.uses, max_uses: inv.max_uses }, { span: (chunks) => <span className={inv.uses > 0 ? 'text-cl-muted font-medium' : ''}>{chunks}</span> }) : i18n.tx('<span>{uses}</span> uses', { uses: inv.uses }, { span: (chunks) => <span className={inv.uses > 0 ? 'text-cl-muted font-medium' : ''}>{chunks}</span> }))}</span>
                        {inv.expires_at && (
                            <>
                                <span className="text-cl-border">·</span>
                                <span className={`flex items-center gap-0.5 text-[11px] ${isExpired ? 'text-cl-flash-text/60' : 'text-cl-faint'}`}>
                                    <Clock size={10} />
                                    {(isExpired ? i18n.t('Expired') : (new Date(inv.expires_at).getTime() - Date.now() < 86_400_000 ? i18n.t('Expires at {time}', { time: formatClock(new Date(inv.expires_at)) }) : i18n.t('Expires {localeDateString}', { localeDateString: formatDateTime(new Date(inv.expires_at), undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) })))}
                                </span>
                            </>
                        )}
                        <span className="text-cl-border">·</span>
                        <span className="text-[11px] text-cl-faint">{relativeTime(inv.created_at)}</span>
                    </div>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-1 shrink-0">
                    {/* Expand joiners */}
                    <ClButton
                        size="sm"
                        variant="ghost"
                        onClick={toggleExpand}
                        tooltip={expanded ? i18n.t('Hide joiners') : i18n.t('Show who joined')}
                    >
                        <Users size={12} />
                        {usesLoading ? (
                            <div className="w-2.5 h-2.5 border border-cl-border border-t-cl-lume rounded-full animate-spin" />
                        ) : (
                            expanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />
                        )}
                    </ClButton>

                    {/* Copy link */}
                    <ClButton
                        icon
                        size="sm"
                        variant="ghost"
                        onClick={copy}
                        tooltip={i18n.t('Copy invite link')}
                    >
                        {copied ? <Check size={13} className="text-cl-ok-text" /> : <Copy size={13} />}
                    </ClButton>

                    {/* Revoke */}
                    {canRevoke && (
                        <ClButton
                            icon
                            size="sm"
                            variant="danger"
                            onClick={revoke}
                            disabled={revoking}
                            loading={revoking}
                            tooltip={i18n.t('Revoke invite')}
                        >
                            <Trash2 size={13} />
                        </ClButton>
                    )}
                </div>
            </div>

            {/* Joiners panel */}
            {expanded && (
                <div className="border-t border-cl-border/40 bg-cl-sink">
                    {uses === null || usesLoading ? (
                        <div className="flex justify-center py-3">
                            <div className="w-4 h-4 border border-cl-border border-t-cl-lume rounded-full animate-spin" />
                        </div>
                    ) : uses.length === 0 ? (
                        <p className="text-xs text-cl-faint text-center py-3">{i18n.t('No one has joined via this invite yet.')}</p>
                    ) : (
                        <div className="px-3 py-2 space-y-0.5">
                            {uses.map((u, i) => (
                                <div key={u.user_id + i} className="flex items-center gap-2 py-1">
                                    <div className="w-5 h-5 rounded-full bg-cl-raise flex items-center justify-center shrink-0">
                                        <span className="text-[9px] text-cl-muted font-bold">
                                            {(u.username?.[0] ?? '?').toUpperCase()}
                                        </span>
                                    </div>
                                    <span className="text-[12px] text-cl-muted font-medium">
                                        {displayName(u.username, u.discriminator)}
                                    </span>
                                    <span className="text-[11px] text-cl-faint ml-auto">{relativeTime(u.joined_at)}</span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

function InvitesTab({
    server,
    token,
    canManageServer = false,
}: {
    server: ServerInfo;
    token: string | null;
    canManageServer?: boolean;
}) {
    const [invites, setInvites] = useState<Invite[]>([]);
    const [loading, setLoading] = useState(true);
    const [creating, setCreating] = useState(false);
    const [maxUses, setMaxUses] = useState('');
    const [expiresHours, setExpiresHours] = useState(INVITE_DEFAULT_EXPIRY_S); // seconds as a string; '' = never
    const toast = useToast();

    const load = useCallback(async () => {
        if (!token) return;
        try {
            const res = await axios.get(apiUrl`/servers/${server.server_id}/invites`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            setInvites(res.data ?? []);
        } catch { /* best-effort; failure is non-fatal and intentionally ignored */ }
        finally { setLoading(false); }
    }, [server.server_id, token]);

    useEffect(() => { load(); }, [load]);

    const create = async () => {
        if (!token) return;
        setCreating(true);
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
            const body: any = {};
            if (maxUses) body.max_uses = parseInt(maxUses, 10);
            if (expiresHours) body.expires_in_seconds = parseInt(expiresHours, 10);
            await axios.post(
                apiUrl`/servers/${server.server_id}/invites`,
                body,
                { headers: { Authorization: `Bearer ${token}` } },
            );
            await load();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            toast.push({ kind: 'error', message: e?.response?.data?.message ?? i18n.t('Failed to create invite') });
        } finally { setCreating(false); }
    };

    if (loading) return (
        <div className="flex justify-center py-8">
            <div className="w-5 h-5 border-2 border-cl-border border-t-cl-lume rounded-full animate-spin" />
        </div>
    );

    return (
        <div className="space-y-5">
            {/* ── Create invite ── */}
            <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-5 space-y-3">
                <p className="text-xs text-cl-faint font-mono font-semibold uppercase tracking-wider">{i18n.t('Create Invite')}</p>
                <p className="text-xs text-cl-muted">{i18n.t('Everyone who uses a link still goes through your join checks, and a lockdown can pause every link.')}</p>
                <div className="flex gap-3 flex-wrap items-center">
                    {/* Presets like the Invite people dialog (server settings audit 2026-12-19): these were two bare number boxes, "Max uses"
                        and "Expires in hours", where 30 minutes could not be typed and a blank box silently meant "never". */}
                    <ClSelect<string> ariaLabel={i18n.t('Link expires')} value={expiresHours} onChange={setExpiresHours} className="flex-1 min-w-[160px]"
                        options={INVITE_EXPIRY_CHOICES.map(c => ({ value: c.value, label: i18n.t('Expires: {when}', { when: c.label }) }))} />
                    <ClSelect<string> ariaLabel={i18n.t('How many people can use it')} value={maxUses} onChange={setMaxUses} className="flex-1 min-w-[160px]"
                        options={INVITE_USES_CHOICES.map(c => ({ value: c.value, label: c.label }))} />
                    {/* This row previously had NO align-items, so the default
                        `stretch` pulled `.clb` (no explicit height) up to the
                        full-height ClInputs' height while its `.cap` kept its
                        own smaller natural height, top-aligned inside — the
                        kit's depth sheets (sized to the taller, stretched .clb)
                        then hung out below the cap as a detached darker slab.
                        `items-center` here lets the button keep its natural
                        size (and its full depth-sheet treatment, matching the
                        rest of the design system — see e.g. RoleListPane's
                        "Add" button) instead of suppressing the sheets. */}
                    <ClButton size="sm" disabled={creating} loading={creating} onClick={create}>{i18n.t('Generate')}</ClButton>
                </div>
            </div>

            {/* ── Active invite list ── */}
            <div>
                <div className="flex items-center justify-between mb-2">
                    <p className="text-xs text-cl-faint font-mono font-semibold uppercase tracking-wider">
                        {i18n.t('All Invites')}{invites.length > 0 && (
                            <span className="ml-1.5 text-cl-faint/50">({invites.length})</span>
                        )}
                    </p>
                </div>
                <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-2 space-y-1.5">
                    {invites.map(inv => (
                        <InviteRow
                            key={inv.code}
                            inv={inv}
                            token={token}
                            serverId={server.server_id}
                            onRevoke={(code) => setInvites(i => i.filter(x => x.code !== code))}
                            canRevoke={canManageServer || true /* creator can always revoke own */}
                        />
                    ))}
                    {invites.length === 0 && (
                        <p className="text-sm text-cl-faint text-center py-8">{i18n.t('No invite links yet. Make one above, or use Invite people in the server menu.')}</p>
                    )}
                </div>
            </div>
        </div>
    );
}

const INVITE_DEFAULT_EXPIRY_S = String(7 * 86400);
const INVITE_EXPIRY_CHOICES: ReadonlyArray<{ value: string; readonly label: string }> = [
    { value: '1800', get label() { return i18n.t('30 min'); } }, { value: '3600', get label() { return i18n.t('1 hour'); } },
    { value: '21600', get label() { return i18n.t('6 hours'); } }, { value: '86400', get label() { return i18n.t('1 day'); } },
    { value: INVITE_DEFAULT_EXPIRY_S, get label() { return i18n.t('7 days'); } }, { value: String(30 * 86400), get label() { return i18n.t('30 days'); } },
    { value: '', get label() { return i18n.t('Never'); } },
];
const INVITE_USES_CHOICES: ReadonlyArray<{ value: string; readonly label: string }> = [
    { value: '', get label() { return i18n.t('No limit on uses'); } },
    ...[1, 5, 10, 25, 50, 100].map(n => ({ value: String(n), get label() { return i18n.t('{n, plural, one {# use} other {# uses}}', { n }); } })),
];

// ── Emojis Tab ───────────────────────────────────────────────────────────────

// EMOJI_NAME_RE (`[a-z0-9_]`, 2-32) mirrors CreateEmojiDto's server-side regex and
// is the same client rule My Emojis uses - see utils/emojiNames.

/** Best-effort default name from a picked file — strips the extension,
 *  lowercases, and replaces anything outside [a-z0-9_] with '_'. The user
 *  can always edit it before confirming; this just saves typing for the
 *  common case of a file already named sensibly. */
function nameFromFile(file: File): string {
    const base = file.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9_]/g, '_');
    return base.slice(0, 32) || 'emoji';
}

/** "Custom emojis use X · Y of Z server storage used" + a slim bar. Emojis
 *  count toward the same quota as server saves. */
function EmojiStorageLine({ quota, emojiCount }: { quota: ServerStorageQuota; emojiCount: number }) {
    const pct = quota.limit_bytes > 0 ? Math.min(100, (quota.used_bytes / quota.limit_bytes) * 100) : 0;
    const fill = pct >= 90 ? 'bg-red-500' : pct >= 50 ? 'bg-amber-400' : 'bg-cl-lume';
    const count = quota.emoji_count ?? emojiCount;
    return (
        <div className="space-y-1.5" aria-label={i18n.t('Server storage')}>
            <div className="flex items-center justify-between gap-2 text-[11px] text-cl-faint">
                <span>
                    {i18n.t('{count, plural, one {# emoji} other {# emojis}}', { count })}
                    {typeof quota.emoji_bytes === 'number' && <> · {formatBytes(quota.emoji_bytes)}</>}
                    {' '}{i18n.t('— counts toward server storage')}</span>
                <span className="font-mono tabular-nums text-cl-muted">
                    {formatBytes(quota.used_bytes)} / {formatBytes(quota.limit_bytes)}
                </span>
            </div>
            <div
                className="h-1 w-full bg-white/[0.06] rounded-full overflow-hidden"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(pct)}
            >
                <div className={`h-full ${fill} transition-all duration-500`} style={{ width: `${pct}%` }} />
            </div>
        </div>
    );
}

function EmojisTab({ server, token, canManageEmojis }: {
    server: ServerInfo; token: string | null; canManageEmojis: boolean;
}) {
    const { emojis, loading, create, rename, remove } = useServerEmojis(server.server_id, token);
    // Emojis count toward the server's storage (the 1,000 backstop is not shown as a counter) — shown here so
    // a moderator sees the room left before uploading. Display only; the API
    // enforces the quota and refuses an upload that does not fit.
    const { quota, refresh: refreshQuota } = useServerStorageQuota(server.server_id, token);
    const { uploadEncryptedFile } = useAttachments(token);
    const toast = useToast();
    const fileInputRef = useRef<HTMLInputElement>(null);

    const [pending, setPending] = useState<{ file: File; name: string; previewUrl: string } | null>(null);
    const [uploading, setUploading] = useState(false);
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState('');
    const [deletingId, setDeletingId] = useState<string | null>(null);

    // The preview object URL is owned by `pending` for its whole lifetime —
    // revoke exactly once, on whichever path clears it (confirm, cancel, or
    // picking a new file over an existing pending one), and on unmount.
    useEffect(() => () => { if (pending) URL.revokeObjectURL(pending.previewUrl); }, [pending]);

    // Only a server with NO room left at all is pre-blocked: the processed
    // size of a new emoji is not known until the server has resized it.
    const storageFull = !!quota && quota.limit_bytes > 0 && quota.used_bytes >= quota.limit_bytes;
    // The 1,000-emoji backstop: never a visible counter (storage is the
    // limit people see) — a quiet note near it, a clear message at it.
    const atCountLimit = emojis.length >= EMOJI_COUNT_LIMIT_FALLBACK;
    const nearCountLimit = !atCountLimit && emojis.length >= EMOJI_COUNT_NOTE_AT;

    // One file keeps the quick inline row; two or more open the review list.
    const [bulkFiles, setBulkFiles] = useState<File[] | null>(null);
    const [dropActive, setDropActive] = useState(false);
    const canAddMore = !storageFull && !atCountLimit && !uploading;
    const handleFiles = (files: File[]) => {
        if (!canAddMore || files.length === 0) return;
        if (files.length > 1) { setPending(null); setBulkFiles(files); return; }
        const result = validateEmojiUpload(files[0]);
        if (!result.ok) { toast.push({ kind: 'error', message: result.reason }); return; }
        setPending({ file: result.file, name: nameFromFile(result.file), previewUrl: URL.createObjectURL(result.file) });
    };
    const pickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        if (e.target) e.target.value = ''; // allow re-picking the same file
        handleFiles(files);
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- axios / Error, read defensively
    const bulkErrorMessage = (e: any): string => {
        const data = e?.response?.data;
        if (isStorageQuotaError(data)) return emojiQuotaExceededMessage(data);
        if (isEmojiCountLimitError(data)) return emojiCountLimitMessage(data);
        return data?.message ?? e?.message ?? i18n.t('Upload failed');
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- axios / Error, read defensively
    const bulkFatal = (e: any): string | null => {
        const data = e?.response?.data;
        if (isStorageQuotaError(data)) return 'server storage is full.';
        if (isEmojiCountLimitError(data)) return 'the server has reached its emoji limit.';
        return null;
    };

    const confirmAdd = async () => {
        if (!pending) return;
        const name = pending.name.trim().toLowerCase();
        if (!EMOJI_NAME_RE.test(name)) {
            toast.push({ kind: 'error', message: i18n.t('Names may only use letters, numbers and underscores - no spaces or dashes (2-32 characters).') });
            return;
        }
        if (emojis.some(e => e.name === name)) {
            toast.push({ kind: 'error', message: i18n.t('An emoji named "{name}" already exists on this server.', { name }) });
            return;
        }
        setUploading(true);
        try {
            // On-device explicit-image check, before anything is uploaded: an emoji is shown to the whole server.
            await assertSharedAssetAllowed(pending.file, 'emoji');
            const { attachmentId, keyB64, nonceB64 } = await uploadEncryptedFile(
                pending.file, pending.file.name, pending.file.type,
                undefined, undefined, server.server_id,
            );
            // No `animated` field — the server derives it from the decoded
            // image itself while center-cropping it to a square, see
            // useServerEmojis.create's own comment.
            await create({ name, attachment_id: attachmentId, key_b64: keyB64, nonce_b64: nonceB64 });
            setPending(null);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            const data = e?.response?.data;
            if (isStorageQuotaError(data)) {
                toast.push({ kind: 'error', title: i18n.t('Server storage full'), message: emojiQuotaExceededMessage(data) });
            } else if (isEmojiCountLimitError(data)) {
                toast.push({ kind: 'error', title: i18n.t('Emoji limit reached'), message: emojiCountLimitMessage(data) });
            } else {
                toast.push({ kind: 'error', message: data?.message ?? e?.message ?? i18n.t('Upload failed') });
            }
        } finally {
            setUploading(false);
            void refreshQuota();
        }
    };

    const startRename = (e: ServerEmoji) => { setRenamingId(e.emoji_id); setRenameValue(toShortcode(e.name)); };
    // TASK 2: this inline rename editor had no Escape-to-cancel before — a
    // layer of its own so it backs out without closing Settings underneath.
    useEscape(() => setRenamingId(null), !!renamingId);

    const confirmRename = async (emojiId: string) => {
        const name = renameValue.trim().toLowerCase();
        if (!EMOJI_NAME_RE.test(name)) {
            toast.push({ kind: 'error', message: i18n.t('Names may only use letters, numbers and underscores - no spaces or dashes (2-32 characters).') });
            return;
        }
        try {
            await rename(emojiId, name);
            setRenamingId(null);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            toast.push({ kind: 'error', message: e?.response?.data?.message ?? i18n.t('Rename failed') });
        }
    };

    const doDelete = async (emojiId: string) => {
        setDeletingId(emojiId);
        try {
            await remove(emojiId);
            void refreshQuota(); // deleting an emoji frees its storage
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) {
            toast.push({ kind: 'error', message: e?.response?.data?.message ?? i18n.t('Delete failed') });
        } finally {
            setDeletingId(null);
        }
    };

    if (loading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-cl-border border-t-cl-lume rounded-full animate-spin" /></div>;

    return (
        <div className="space-y-4">
            {canManageEmojis && (
                <div
                    className={`dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-4 space-y-3 ${dropActive ? 'outline outline-1 outline-dashed outline-cl-lume' : ''}`}
                    onDragOver={e => { if (canAddMore && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropActive(true); } }}
                    onDragLeave={() => setDropActive(false)}
                    onDrop={e => { e.preventDefault(); setDropActive(false); handleFiles(Array.from(e.dataTransfer.files)); }}
                >
                    <div className="flex items-center justify-between gap-3">
                        <div>
                            <p className="text-sm font-medium text-cl-text">{i18n.t('Add emojis')}</p>
                            <p className="text-xs text-cl-faint">{i18n.t('JPG, PNG, WEBP, or GIF, animated ones too (up to 100 frames) — up to 5 MB each. Pick or drop as many as you like. Cropped to a square and shrunk to 128 px, so most emojis take only a few KB of server storage.')}</p>
                        </div>
                        <ClButton
                            size="sm"
                            variant="ghost"
                            disabled={storageFull || atCountLimit || uploading}
                            onClick={() => fileInputRef.current?.click()}
                        >
                            <Upload size={14} className="mr-1.5" /> {' '}{i18n.t('Upload emojis')}</ClButton>
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept={IMAGE_ACCEPT_ATTR}
                            multiple
                            className="hidden"
                            onChange={pickFile}
                        />
                    </div>
                    {quota && <EmojiStorageLine quota={quota} emojiCount={emojis.length} />}
                    {storageFull && (
                        <p className="text-xs text-cl-flash-text">
                            {emojiQuotaExceededMessage(quota ?? undefined)}
                        </p>
                    )}
                    {atCountLimit && (
                        <p className="text-xs text-cl-flash-text">{emojiCountLimitMessage()}</p>
                    )}
                    {nearCountLimit && (
                        <p className="text-[11px] text-cl-faint">{emojiCountNearMessage(emojis.length)}</p>
                    )}
                    {pending && (
                        <div className="flex items-center gap-3 px-3 py-2.5 bg-cl-raise/20 border border-cl-border rounded-xl">
                            {/* Local object-URL preview — the attachment doesn't exist
                                server-side until confirmAdd runs, so this can't go through
                                EmojiImage/useEncryptedAvatar yet. object-cover (not
                                object-contain) to match what the server will actually
                                store: EmojiImageProcessorService center-crops every upload
                                to FILL a 128×128 square (fit: 'cover'), never letterboxing
                                it — the preview should show the same fill, not a hint of
                                bars this pick will never actually have. */}
                            <img
                                src={pending.previewUrl}
                                alt=""
                                className="w-8 h-8 shrink-0 object-cover rounded bg-cl-raise/40"
                            />
                            <div className="flex-1 min-w-0">
                                <ClInput
                                    value={pending.name}
                                    onChange={e => setPending(p => p && { ...p, name: sanitizeEmojiNameInput(e.target.value) })}
                                    placeholder="emoji_name"
                                    maxLength={32}
                                />
                            </div>
                            <ClButton size="sm" onClick={confirmAdd} disabled={uploading}>
                                {(uploading ? i18n.t('Uploading…') : i18n.t('Add'))}
                            </ClButton>
                            <ClButton size="sm" variant="ghost" onClick={() => setPending(null)} disabled={uploading}>
                                {i18n.t('Cancel')}</ClButton>
                        </div>
                    )}
                </div>
            )}

            {bulkFiles && (
                <BulkEmojiDialog
                    title={i18n.t('Add emojis')}
                    subtitle={i18n.t('Check the names, then upload them all. The server checks each one again.')}
                    initialFiles={bulkFiles}
                    existingNames={emojis.map(e => e.name)}
                    slots={Math.max(0, EMOJI_COUNT_LIMIT_FALLBACK - emojis.length)}
                    slotNoun="on this server"
                    fileProblem={f => { const r = validateEmojiUpload(f); return r.ok ? null : r.reason; }}
                    concurrency={2}
                    minGapMs={serverCreateGapMs}
                    activeLabel="Uploading"
                    previewFit="cover"
                    fatalMessage={bulkFatal}
                    errorMessage={bulkErrorMessage}
                    upload={async (row, signal) => {
                        await assertSharedAssetAllowed(row.file, 'emoji');
                        const { attachmentId, keyB64, nonceB64 } = await uploadEncryptedFile(
                            row.file, row.file.name, row.file.type, undefined, signal, server.server_id,
                        );
                        await create({ name: row.name.trim().toLowerCase(), attachment_id: attachmentId, key_b64: keyB64, nonce_b64: nonceB64 });
                    }}
                    onClose={({ added }) => {
                        setBulkFiles(null);
                        void refreshQuota();
                        if (added > 0) toast.push({ kind: 'success', message: i18n.t('{added, plural, one {Added # emoji.} other {Added # emojis.}}', { added }) });
                    }}
                />
            )}

            {emojis.length === 0 ? (
                <p className="text-sm text-cl-faint text-center py-8">{i18n.t('No custom emojis yet.')}</p>
            ) : (
                <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-2 grid grid-cols-1 sm:grid-cols-2 gap-1">
                    {emojis.map(e => (
                        <div key={e.emoji_id} className="flex items-center gap-3 px-3 py-2 bg-cl-raise/20 border border-cl-border rounded-xl">
                            <EmojiImage
                                name={e.name}
                                serverId={e.server_id}
                                attachmentId={e.attachment_id}
                                keyB64={e.key_b64}
                                nonceB64={e.nonce_b64}
                                token={token}
                                className="w-8 h-8 shrink-0"
                            />
                            {renamingId === e.emoji_id ? (
                                <div className="flex-1 min-w-0 flex items-center gap-1.5">
                                    <ClInput
                                        value={renameValue}
                                        onChange={e => setRenameValue(sanitizeEmojiNameInput(e.target.value))}
                                        maxLength={32}
                                        autoFocus
                                    />
                                    <ClButton size="sm" onClick={() => confirmRename(e.emoji_id)}><Check size={14} /></ClButton>
                                    <ClButton size="sm" variant="ghost" onClick={() => setRenamingId(null)}><X size={14} /></ClButton>
                                </div>
                            ) : (
                                <>
                                    <p className="flex-1 min-w-0 text-sm text-cl-text truncate font-mono">:{e.name}:</p>
                                    {canManageEmojis && (
                                        <div className="flex items-center gap-1 shrink-0">
                                            <ClButton size="sm" variant="ghost" onClick={() => startRename(e)}>
                                                <Pencil size={14} />
                                            </ClButton>
                                            <ClButton
                                                size="sm"
                                                variant="ghost"
                                                onClick={() => doDelete(e.emoji_id)}
                                                disabled={deletingId === e.emoji_id}
                                            >
                                                <Trash2 size={14} className="text-cl-flash-text" />
                                            </ClButton>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

// ── Bans Tab ─────────────────────────────────────────────────────────────────

function BansTab({ server, token }: { server: ServerInfo; token: string | null }) {
    const [bans, setBans] = useState<BanEntry[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadFailed, setLoadFailed] = useState(false);
    const toast = useToast();

    const load = useCallback(async () => {
        if (!token) return;
        setLoadFailed(false);
        try {
            const res = await axios.get(apiUrl`/servers/${server.server_id}/bans`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            setBans(res.data ?? []);
        } catch { setLoadFailed(true); }
        finally { setLoading(false); }
    }, [server.server_id, token]);

    useEffect(() => { load(); }, [load]);

    const unban = async (targetUserId: string) => {
        if (!token) return;
        try {
            await axios.post(
                apiUrl`/servers/${server.server_id}/members/${targetUserId}/unban`,
                {},
                { headers: { Authorization: `Bearer ${token}` } },
            );
            setBans(b => b.filter(x => x.user_id !== targetUserId));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (e: any) { toast.push({ kind: 'error', message: e?.response?.data?.message ?? i18n.t('Failed to unban') }); }
    };

    if (loading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-cl-border border-t-cl-lume rounded-full animate-spin" /></div>;

    if (loadFailed) {
        return (
            <div className="text-center py-8 space-y-3" role="alert">
                <p className="text-sm text-cl-faint">{i18n.t('Could not load the ban list.')}</p>
                <ClButton size="sm" variant="ghost" onClick={() => { setLoading(true); void load(); }}>{i18n.t('Try again')}</ClButton>
            </div>
        );
    }

    return (
        <div className="space-y-3">
            {bans.length === 0 ? (
                <p className="text-sm text-cl-faint text-center py-8">{i18n.t('No banned members.')}</p>
            ) : (
                <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-2 space-y-1">
                    {bans.map(b => (
                        <div key={b.user_id} className="flex items-center gap-3 px-3 py-2.5 bg-cl-raise/20 border border-cl-border rounded-xl">
                            <div className="flex-1 min-w-0">
                                <p className="text-sm text-cl-text truncate font-medium">
                                    {b.username
                                        ? displayName(b.username, b.discriminator)
                                        : <span className="text-cl-faint">{i18n.t('Unknown User')}</span>
                                    }
                                </p>
                                <p className="text-xs text-cl-faint break-words" title={b.ban_reason ?? undefined} data-testid="ban-reason">
                                    {b.ban_reason ? <>{i18n.t('Reason: {ban_reason}', { ban_reason: b.ban_reason })}</> : <span className="text-cl-faint/60">{i18n.t('No reason given')}</span>}
                                </p>
                                <p className="text-xs text-cl-faint/60" data-testid="ban-when">
                                    {i18n.t('Banned {localeDateString} · {banned_until}', { localeDateString: new Date(b.banned_at).toLocaleDateString(), banned_until: formatBanExpiry(b.banned_until) })}
                                </p>
                            </div>
                            <ClButton size="sm" variant="ghost" onClick={() => unban(b.user_id)}>{i18n.t('Unban')}</ClButton>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

// ── Main Modal ───────────────────────────────────────────────────────────────

export const ServerSettingsModal: React.FC<Props> = ({
    server,
    token,
    userId,
    myPermissions = 0n,
    onClose,
    onServerUpdated,
    storageRefreshKey,
    tabRequest,
    onOpenModInbox,
    friendStatuses,
    presenceAuthoritative,
}) => {
    // Owner short-circuits MANAGE_ROLES; otherwise check the bit (1 << 2).
    // Server still re-validates on every PATCH/POST, so this is purely UX-gating.
    // Per-tab gating now lives in serverSettingsAccess (shared with Dashboard's
    // entry-point check). Only the two flags that drive controls INSIDE a tab
    // are still needed here; the rest of the hand-rolled bit tests were folded
    // into the helper. Note these used raw `1n << n` literals rather than the
    // Permissions constants, which is how the "(1 << 2) // MANAGE_SERVER"
    // mislabelling that predates this got in.
    const isOwner         = server.owner_user_id === userId;
    const hasAdmin        = hasPermission(myPermissions, Permissions.ADMINISTRATOR);
    const canManageRoles  = isOwner || hasAdmin || hasPermission(myPermissions, Permissions.MANAGE_ROLES);
    const canManageServer = isOwner || hasAdmin || hasPermission(myPermissions, Permissions.MANAGE_SERVER);
    const canManageEmojis = isOwner || hasAdmin || hasPermission(myPermissions, Permissions.MANAGE_EMOJIS);

    /** Per-tab visibility. Shared with Dashboard's gear-icon gate via
     *  serverSettingsAccess so the entry point and the contents can never
     *  disagree — they used to, and the mismatch is what let ordinary members
     *  reach the Overview form. Server-side enforces every individual write, so
     *  this is purely UX. */
    // Discovery: testers only until Discover is public (the API enforces it; this hides the tab for everyone else).
    const discoveryVisible = useDiscoveryVisible(token);
    // Bots (and webhooks): only while bots are on for this account and this host has the crypto bridge (bot platform T8).
    const appsOn = useAppsUsable();
    // Apps: their own page, independent of the bot platform (the miniapps probe decides).
    const builtinAppsOn = useMiniappsUsable(token).enabled;
    const boostsOn = useServerBoosts(server.server_id, token).data?.enabled === true;
    const tabVisibility = { ...serverSettingsTabVisibility(myPermissions, isOwner), ...(discoveryVisible ? {} : { discovery: false }), ...(builtinAppsOn ? {} : { miniapps: false }), ...(boostsOn ? {} : { boosts: false }), ...(appsOn ? {} : { apps: false, webhooks: false }) };
    // Insights & activity: which halves this viewer may use, and which one is showing (search and the Welcome note pick one).
    const insightsAccess = insightsSections(myPermissions, isOwner);
    const [insightsView, setInsightsView] = useState<InsightsView>('activity');
    const visibleTabs = TABS.filter(t => tabVisibility[t.id]);

    // The user's *requested* tab — what they clicked. If that tab becomes
    // hidden (e.g. their permissions were revoked mid-session), the *effective*
    // activeTab below falls back to the first visible tab — no useEffect /
    // cascading-render dance needed.
    // A deep link (`tabRequest`) is seeded here rather than applied in an effect
    // so the requested tab is what gets painted first — an effect would show a
    // frame of Overview and then jump.
    const [requestedTab, setRequestedTab] = useState<Tab>(
        () => tabRequest?.tab ?? visibleTabs[0]?.id ?? 'overview',
    );
    // `?? requestedTab` on an EMPTY visibleTabs used to resolve to 'overview'
    // and render the server name/description form to someone with no
    // permissions at all. Nothing visible now means nothing rendered — see the
    // guard below, which returns before this is ever used.
    const activeTab: Tab = tabVisibility[requestedTab] ? requestedTab : (visibleTabs[0]?.id ?? requestedTab);
    const setActiveTab = setRequestedTab;

    // Mod inbox badge + the Safety nav badge ("Needs attention"): one cheap needs-attention fetch, only for viewers who can use the inbox.
    const modInbox = useModInboxCounts(server.server_id, token, !!onOpenModInbox);
    // "Recommended: turn on the slur filter": owners and rule managers only (the Rules tab's own bar). One instance feeds this badge and the Safety row.
    const slurPrompt = useSlurPrompt({ serverId: server.server_id, token, userId, enabled: tabVisibility.rules, refreshKey: activeTab });
    const [rulesPreselect, setRulesPreselect] = useState(false);
    // Settings search can open Rules & filters on a sub-page ("filters"); leaving the page forgets it, so the rail opens it normally.
    const [rulesPageReq, setRulesPageReq] = useState<{ page: RulesPage; nonce: number } | undefined>(undefined);
    useEffect(() => { if (activeTab !== 'rules') { setRulesPreselect(false); setRulesPageReq(undefined); } }, [activeTab]);
    const [safetyTargetReq, setSafetyTargetReq] = useState<{ to: SafetyTarget; nonce: number } | undefined>(undefined);
    useEffect(() => { if (activeTab !== 'safety') setSafetyTargetReq(undefined); }, [activeTab]);
    const attention = modInbox.byKind.joinRequests + modInbox.byKind.lockdown + modInbox.byKind.pausedAutomations + modInbox.byKind.runnerErrors + modInbox.byKind.lowSchedules + (slurPrompt.show ? 1 : 0);
    const navBadge = (id: Tab): number => (id === 'safety' ? attention : 0);
    // Something stopped that this person can allow again: "!" on its page (it wins over the count), notes on top of it.
    const blocked = useServerBlocked(server.server_id, token, true);
    // A page this window does not have (bots off on this host) shows its note on the first page instead.
    const blockedShown = blocked.map(b => (tabVisibility[b.tab] ? b : { ...b, tab: (visibleTabs[0]?.id ?? 'overview') as typeof b.tab }));
    const navBlocked = (id: Tab): boolean => blockedShown.some(b => b.tab === id);
    const firstBlockedTab = blockedShown[0]?.tab;

    // Find a setting. Results replace the grouped rail while there is a query; picking one navigates (through the unsaved-changes guard).
    const [query, setQuery] = useState('');
    const results = searchSettings(query, tabVisibility, 8, { canOpenInbox: !!onOpenModInbox });
    // Esc clears a typed search first (its layer sits above the modal's); a second Esc closes Settings.
    useEscape(() => setQuery(''), query.length > 0);
    const [caseJump, setCaseJump] = useState<number | undefined>(undefined);
    const [membersChipOverride, setMembersChipOverride] = useState<{ chip: 'banned' | 'timed_out'; nonce: number } | undefined>(undefined);
    const membersChip = membersChipOverride ?? (tabRequest?.tab === 'members' && tabRequest.membersFilter ? { chip: tabRequest.membersFilter, nonce: tabRequest.nonce } : undefined);
    const openInbox = () => unsaved.guard(() => { onClose(); onOpenModInbox?.(); });
    const pickResult = (r: SettingsSearchEntry) => {
        setQuery('');
        if (r.opens === 'mod_inbox') { openInbox(); return; }
        if (r.opens === 'server_guide') { unsaved.guard(() => { onClose(); openServerPage({ serverId: server.server_id, page: 'guide' }); }); return; }
        if (r.membersFilter) setMembersChipOverride({ chip: r.membersFilter, nonce: Date.now() });
        if (r.insightsView) setInsightsView(r.insightsView);
        if (r.rulesPage) setRulesPageReq({ page: r.rulesPage, nonce: Date.now() });
        if (r.safetyTarget) setSafetyTargetReq({ to: r.safetyTarget, nonce: Date.now() });
        selectTab(r.tab);
    };

    // Discovery's "Take me there": open the page that fixes a requirement and outline its control. While the owner is
    // there, a small bar offers the way back to their application (`fromDiscovery`).
    const [fromDiscovery, setFromDiscovery] = useState(false);
    const spotCancel = useRef<(() => void) | null>(null);
    useEffect(() => () => spotCancel.current?.(), []);
    const goToRequirement = (target: ReadinessTarget) => {
        const j = discoveryJump(target);
        if (!j) return;
        if (j.userSettings) { unsaved.guard(() => { onClose(); requestOpenSettings(j.userSettings!); }); return; }
        if (!j.tab || !tabVisibility[j.tab]) return;
        const nonce = Date.now(); // eslint-disable-line react-hooks/purity -- a click handler, not render
        if (j.rulesPage) setRulesPageReq({ page: j.rulesPage, nonce });
        if (j.safetyTarget) setSafetyTargetReq({ to: j.safetyTarget, nonce });
        setFromDiscovery(true);
        selectTab(j.tab);
        spotCancel.current?.();
        if (j.selector) spotCancel.current = spotlight(j.selector, { timeoutMs: 4000, reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
    };

    // ── Storage grace ──
    // Same shared, paced cache the server banner reads, so opening settings
    // from the banner costs no extra request. `transfer` is owner-only.
    const storageStatus = useServerStorageStatus(server.server_id, token, userId);
    const proMemberIds = isOwner && storageStatus?.server_id === server.server_id
        ? (storageStatus.transfer?.pro_member_ids ?? null)
        : null;
    /**
     * Members tab filtered to Pro members. Defaults to what the current
     * `tabRequest` asked for (the banner's "Transfer ownership"); a toggle by
     * hand, or the Storage tab's own Transfer button, overrides it until the
     * next request (keyed by its nonce) — derived, so no effect has to sync it.
     */
    const [proOnlyOverride, setProOnlyOverride] = useState<{ nonce: number | undefined; value: boolean } | null>(null);
    const membersProOnly = proOnlyOverride && proOnlyOverride.nonce === tabRequest?.nonce
        ? proOnlyOverride.value
        : (tabRequest?.tab === 'members' && !!tabRequest.proOnly);
    const setMembersProOnly = useCallback(
        (value: boolean) => setProOnlyOverride({ nonce: tabRequest?.nonce, value }),
        [tabRequest?.nonce],
    );

    const activeMeta = visibleTabs.find(t => t.id === activeTab) ?? TABS.find(t => t.id === activeTab);

    // ── Windowed ↔ full-screen, live on resize ──────────────────────────────
    const dockWindowed = useCallback(
        () => window.innerWidth >= 1080 && window.innerHeight >= 780,
        [],
    );
    const [windowed, setWindowed] = useState(dockWindowed);
    useEffect(() => {
        const onResize = () => setWindowed(dockWindowed());
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, [dockWindowed]);

    // ── Unsaved edits (overview form, role permissions, channel overrides)
    //    gate every exit and tab switch behind a confirm ──
    const unsaved = useUnsavedChangesGuard(i18n.t('Your server changes'));
    const requestClose = useCallback(() => unsaved.guard(onClose), [unsaved.guard, onClose]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Escape closes the shell through the shared stack (guarded) — a kit
    //    modal or the unsaved-changes prompt opened on top pushes its own
    //    layer and is reached first, so no manual "is one open" check needed ──
    useEscape(requestClose);

    // ── Directional pane motion ──
    const flatTabOrder = TAB_SECTIONS.flatMap(s => s.ids);
    const [tabDir, setTabDir] = useState<1 | -1>(1);
    const selectTab = (id: Tab) => {
        if (id === activeTab) return;
        unsaved.guard(() => selectTabNow(id));
    };
    const selectTabNow = (id: Tab) => {
        const fromIdx = flatTabOrder.indexOf(activeTab);
        const toIdx = flatTabOrder.indexOf(id);
        setTabDir(toIdx >= fromIdx ? 1 : -1);
        setActiveTab(id);
    };

    /**
     * Re-target a modal that is ALREADY open (the mount case is handled by the
     * `requestedTab` seed above). Routed through `selectTab`, not
     * `setRequestedTab`, so an unsaved Overview edit still gets its confirm
     * prompt instead of being silently thrown away by the navigation.
     *
     * Keyed on the nonce alone: on mount this fires once with the nonce already
     * applied by the seed, and `selectTab` no-ops on a same-tab request anyway.
     */
    const appliedTabNonce = useRef(tabRequest?.nonce);
    useEffect(() => {
        if (!tabRequest || appliedTabNonce.current === tabRequest.nonce) return;
        appliedTabNonce.current = tabRequest.nonce;
        selectTab(tabRequest.tab);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tabRequest?.nonce, tabRequest?.tab]);

    // ── The sliding berth bead ──
    const railScrollRef = useRef<HTMLDivElement>(null);
    const railBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
    const [beadBox, setBeadBox] = useState<{ top: number; height: number } | null>(null);
    const measureBead = useCallback(() => {
        const btn = railBtnRefs.current[activeTab];
        const scroller = railScrollRef.current;
        if (!btn || !scroller) return;
        setBeadBox({ top: btn.offsetTop, height: btn.offsetHeight });
    }, [activeTab]);
    useLayoutEffect(measureBead, [measureBead, visibleTabs.length]);
    // The "!" may be below the fold of the rail: bring it into sight.
    useEffect(() => { if (firstBlockedTab) railBtnRefs.current[firstBlockedTab]?.scrollIntoView?.({ block: 'nearest' }); }, [firstBlockedTab]);
    useEffect(() => {
        const onResize = () => measureBead();
        window.addEventListener('resize', onResize);
        const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
        if (fonts?.ready) fonts.ready.then(measureBead);
        const t = setTimeout(measureBead, 300);
        return () => { window.removeEventListener('resize', onResize); clearTimeout(t); };
    }, [measureBead]);

    // Nothing this user can act on — render nothing at all rather than falling
    // through to the first tab. Reaching here means the caller offered an entry
    // point it shouldn't have (Dashboard now gates on the same
    // canOpenServerSettings helper, so this is a backstop, not the normal path);
    // previously that fall-through handed a plain member the editable server
    // name and description. Placed after every hook so hook order is stable.
    if (visibleTabs.length === 0) return null;

    return (
        <div
            className={windowed ? 'dock-veil' : 'fixed inset-0 z-50'}
            onClick={windowed ? (e) => { if (e.target === e.currentTarget) requestClose(); } : undefined}
        >
            {/* Every pane reports unsaved edits here (useUnsavedReport); X, Escape, the veil and tab switches all ask first. */}
            <UnsavedChangesContext.Provider value={unsaved.context}>
            <motion.div
                initial={windowed ? { opacity: 0, y: 38 } : { opacity: 0 }}
                animate={{ opacity: 1, y: 0 }}
                exit={windowed
                    ? { opacity: 0, y: 28, transition: { duration: 0.26, ease: [0.4, 0, 0.7, 1] } }
                    : { opacity: 0, transition: { duration: 0.2 } }}
                transition={windowed
                    ? { type: 'spring', stiffness: 300, damping: 26, mass: 0.9 }
                    : { duration: 0.28 }}
                className={`dock-root ${windowed ? 'dock-root--win' : 'dock-root--full'}`}
            >
                {/* Fullscreen only — see the CSS comment on .dock-topbar. */}
                {!windowed && <div className="dock-topbar drag-region" />}

                {/* ── Masthead — the settings sheet flies the server's flag.
                       Banner servers get their photo fading into the deck; the
                       rest get the lume-glow identity strip. ── */}
                <div className="dock-masthead">
                    {server.banner_attachment && server.banner_key_b64 && server.banner_nonce_b64 ? (
                        <>
                            <ServerIcon
                                serverId={server.server_id}
                                name={server.name}
                                attachmentId={server.banner_attachment}
                                keyB64={server.banner_key_b64}
                                nonceB64={server.banner_nonce_b64}
                                token={token}
                                banner
                                className="absolute inset-0 w-full h-full object-cover"
                                animate
                            />
                            <div className="absolute inset-0 bg-gradient-to-r from-cl-deep via-cl-deep/85 to-cl-deep/40 pointer-events-none" />
                            <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-cl-deep to-transparent pointer-events-none" />
                        </>
                    ) : (
                        <div
                            className="absolute inset-0"
                            style={{ background: 'radial-gradient(420px 160px at 18% 130%, var(--cl-lume-tint), transparent 70%), var(--cl-deep)' }}
                        />
                    )}
                    <div className="relative h-full px-6 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3.5 min-w-0">
                            <ServerIcon
                                serverId={server.server_id}
                                name={server.name}
                                attachmentId={server.icon_attachment ?? null}
                                keyB64={server.icon_key_b64 ?? null}
                                nonceB64={server.icon_nonce_b64 ?? null}
                                token={token}
                                className="w-11 h-11 rounded-xl text-sm shrink-0"
                            />
                            <div className="min-w-0">
                                <p
                                    className="text-[10px] font-mono font-semibold uppercase text-cl-faint m-0 mb-0.5"
                                    style={{ letterSpacing: '1.4px' }}
                                >
                                    {i18n.t('Server Settings')}</p>
                                <p className="text-[20px] font-display font-semibold text-cl-text truncate leading-tight m-0" style={{ textShadow: '0 1px 8px rgb(var(--cl-shade-rgb) / .5)' }}>
                                    {server.name}
                                </p>
                            </div>
                        </div>
                        <div className="flex flex-col items-center gap-1 shrink-0">
                            <ClButton icon size="sm" variant="ghost" onClick={requestClose} tooltip={i18n.t('Back to deck')}>
                                <X size={15} />
                            </ClButton>
                            <span className="text-[9px] font-mono text-cl-faint select-none" style={{ letterSpacing: '1px' }}>{i18n.t('ESC')}</span>
                        </div>
                    </div>
                </div>

                <div className="flex-1 flex min-h-0 border-t border-cl-border/30 dock-workspace">
                    <DockBackdrop />

                    {/* Left rail — stations, grouped by the work they do. */}
                    <div className="dock-rail">
                        <div ref={railScrollRef} className="dock-rail-scroll custom-scrollbar">
                            <div className="ms-search" role="search">
                                <Search size={14} aria-hidden="true" />
                                <input
                                    type="search"
                                    className="ms-search-input"
                                    placeholder={i18n.t('Find a setting')}
                                    aria-label={i18n.t('Find a setting')}
                                    value={query}
                                    onChange={e => setQuery(e.target.value)}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter' && results[0]) { e.preventDefault(); pickResult(results[0]); }
                                    }}
                                    data-testid="settings-search"
                                />
                            </div>
                            {query.trim() && (
                                <div className="ms-results mb-4" role="listbox" aria-label={i18n.t('Matching settings')} data-testid="settings-search-results">
                                    {results.length === 0 && <p className="ms-noresults">{i18n.t('Nothing matches. Try a different word, like "ban" or "roles".')}</p>}
                                    {results.map(r => (
                                        <button key={r.id} type="button" role="option" aria-selected={false} className="ms-result" onClick={() => pickResult(r)}>
                                            <span className="ms-result-label">{r.label}</span>
                                            {!r.isPage && <span className="ms-result-page">{r.opens ? r.page : i18n.t('in {page}', { page: r.page })}</span>}
                                        </button>
                                    ))}
                                </div>
                            )}
                            {beadBox && !query.trim() && (
                                <span
                                    className="dock-bead"
                                    style={{ top: beadBox.top, height: beadBox.height }}
                                    aria-hidden="true"
                                />
                            )}
                            {!query.trim() && TAB_SECTIONS.map(section => {
                                const items = visibleTabs.filter(t => section.ids.includes(t.id));
                                if (!items.length) return null;
                                return (
                                    <div key={section.name} className="mb-4">
                                        <p
                                            className="text-[9.5px] font-mono font-semibold uppercase text-cl-faint px-3 pb-1.5 m-0"
                                            style={{ letterSpacing: '1.3px' }}
                                        >
                                            {section.name}
                                        </p>
                                        <div className="flex flex-col gap-0.5">
                                            {items.map(t => {
                                                const isActive = activeTab === t.id;
                                                return (
                                                    <button
                                                        key={t.id}
                                                        type="button"
                                                        ref={el => { railBtnRefs.current[t.id] = el; }}
                                                        onClick={() => { setCaseJump(undefined); selectTab(t.id); }}
                                                        className={`relative flex items-center gap-2.5 w-full px-3 py-2 rounded-[10px] text-left text-[13.5px] font-semibold transition-all cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cl-lume/50 ${
                                                            isActive
                                                                ? 'bg-cl-lume/[0.08] border-cl-lume/25 text-cl-lume-text shadow-[0_0_16px_rgba(37,224,200,.12)]'
                                                                : 'bg-transparent border-transparent text-cl-muted hover:text-cl-text hover:bg-white/[0.05]'
                                                        }`}
                                                    >
                                                        {/* Active station gets an icon "chip" — a small anchor point,
                                                            same idea as LimitField's icon chips (ChannelSettingsDialog.tsx).
                                                            Inactive rows stay plain so the chip reads as presence, not noise. */}
                                                        {isActive ? (
                                                            <span className="w-[22px] h-[22px] rounded-md bg-cl-lume/15 text-cl-lume-text flex items-center justify-center shrink-0">
                                                                {t.icon}
                                                            </span>
                                                        ) : (
                                                            <span className="text-cl-faint shrink-0">{t.icon}</span>
                                                        )}
                                                        <span className="truncate flex-1">{t.label}</span>
                                                        {navBlocked(t.id) ? <BlockedMark label={i18n.t('Something here is stopped')} /> : navBadge(t.id) > 0 && <span className="ms-navbadge" aria-label={i18n.t('{id} need attention', { id: navBadge(t.id) })} data-testid={`navbadge-${t.id}`}>{navBadge(t.id)}</span>}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                );
                            })}
                            <span style={{ marginTop: 'auto' }} />
                            {/* Registry plate — short server id (handy for support) + the promise. */}
                            <p className="text-[9px] font-mono text-cl-faint px-3 pt-3 m-0 select-none" style={{ letterSpacing: '0.8px' }}>
                                {i18n.tx('ID {server_id}<br/>End-to-end encrypted', { server_id: server.server_id.slice(0, 8).toUpperCase() }, { br: () => <br /> })}</p>
                        </div>
                    </div>

                    {/* Right content — the drafting table, lit by the same caustics
                        as the rail (a bigger, fainter, slower bleed of the same
                        light) instead of a separate blueprint-grid treatment. */}
                    <div className="dock-content" style={{ background: 'var(--cl-deep)' }}>

                        {/* Header — station name + description. The icon chip mirrors
                            the rail's active-row treatment (same bg-cl-lume/15 +
                            text-cl-lume-text recipe) so the header reads as a
                            continuation of the rail's language, not a separate
                            plain title bar. dock-header-glow replaces a flat
                            border-b with a lume hairline, matching the rail's
                            own seam treatment. */}
                        {/* The moderation and community tabs draw their OWN page header (title, plain subtitle, actions, help) inside the scroll pane,
                            so they never get two stacked titles (Welcome & roles and Automations did, 2026-11-28 once-over). */}
                        {!OWN_HEADER_TABS.has(activeTab) && <div className="dock-header h-20 flex items-center gap-3.5 px-10 shrink-0" style={{ position: 'relative', zIndex: 1 }}>
                            {activeMeta?.icon && (
                                <div className="w-10 h-10 rounded-xl bg-cl-lume/15 text-cl-lume-text flex items-center justify-center shrink-0">
                                    {activeMeta.icon}
                                </div>
                            )}
                            <div className="min-w-0 flex-1">
                                <h2 className="text-2xl font-display font-semibold text-cl-text leading-tight tracking-tight truncate">
                                    {activeMeta?.label}
                                </h2>
                                {activeMeta?.description && (
                                    <p className="text-[12px] text-cl-faint mt-0.5 truncate">{activeMeta.description}</p>
                                )}
                            </div>
                            {/* Page actions sit top-right, left of the help icon (SPEC 2.3). */}
                            <div className="flex items-center gap-2 shrink-0">
                                {onOpenModInbox && (activeTab === 'moderation' || activeTab === 'members') && (
                                    <button type="button" className="mk-pill ms-inboxbtn" onClick={openInbox} data-testid="settings-mod-inbox" title={i18n.t('Open Moderation (Ctrl+Shift+M)')}>
                                        <Inbox size={14} aria-hidden="true" /> {' '}{i18n.t('Moderation')}{modInbox.total > 0 && <span className="ms-count">{modInbox.total}</span>}
                                    </button>
                                )}
                                {SETTINGS_HELP[activeTab] && <HelpButton title={SETTINGS_HELP[activeTab]!.title} lines={SETTINGS_HELP[activeTab]!.lines} />}
                            </div>
                        </div>}

                        {/* Tab content — Roles gets its own bounded, unpadded flex
                            slot (it manages its own internal scroll and needs a
                            real height to lay out against); every other tab keeps
                            the shared padded/scrolling wrapper below. */}
                        <BlockedNotes serverId={server.server_id} token={token} tab={activeTab} items={blockedShown} />
                        <div className="flex-1 min-h-0 flex flex-col" style={{ position: 'relative', zIndex: 1 }}>
                            <AnimatePresence mode="wait">
                                {activeTab === 'audit' ? (
                                    <motion.div
                                        key="audit"
                                        initial={{ opacity: 0, y: tabDir * 18 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0, transition: { duration: 0.09 } }}
                                        transition={{ type: 'spring', stiffness: 340, damping: 30, mass: 0.8 }}
                                        className="flex-1 min-h-0 flex flex-col"
                                    >
                                        <AuditLogTab server={server} token={token} userId={userId} myPermissions={myPermissions} initialMemberId={tabRequest?.tab === 'audit' ? tabRequest.auditMemberId : undefined} onOpenCase={n => { setCaseJump(n); selectTab('moderation'); }} />
                                    </motion.div>
                                ) : activeTab === 'members' ? (
                                    <motion.div
                                        key="members"
                                        initial={{ opacity: 0, y: tabDir * 18 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0, transition: { duration: 0.09 } }}
                                        transition={{ type: 'spring', stiffness: 340, damping: 30, mass: 0.8 }}
                                        className="flex-1 min-h-0 flex flex-col px-10 pt-6 pb-6 w-full max-w-5xl mx-auto"
                                    >
                                        <ServerMembersPage server={server} token={token} userId={userId} myPermissions={myPermissions} onServerUpdated={onServerUpdated} proMemberIds={proMemberIds} proOnly={membersProOnly} onProOnlyChange={setMembersProOnly} chipRequest={membersChip} onOpenModInbox={onOpenModInbox ? openInbox : undefined} waitingCount={modInbox.byKind.joinRequests} friendStatuses={friendStatuses} presenceAuthoritative={presenceAuthoritative} renderBans={() => <BansTab server={server} token={token} />} />
                                    </motion.div>
                                ) : activeTab === 'roles' ? (
                                    <motion.div
                                        key="roles"
                                        initial={{ opacity: 0, y: tabDir * 18 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0, transition: { duration: 0.09 } }}
                                        transition={{ type: 'spring', stiffness: 340, damping: 30, mass: 0.8 }}
                                        className="flex-1 min-h-0 flex flex-col"
                                    >
                                        <RolesTabContainer server={server} token={token} canManage={canManageRoles} onDirtyChange={unsaved.setDirty} />
                                    </motion.div>
                                ) : (
                                    <motion.div
                                        key={activeTab}
                                        initial={{ opacity: 0, y: tabDir * 18 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0, transition: { duration: 0.09 } }}
                                        transition={{ type: 'spring', stiffness: 340, damping: 30, mass: 0.8 }}
                                        className="flex-1 min-h-0 overflow-y-auto custom-scrollbar"
                                    >
                                        <div className="px-10 py-8 max-w-5xl mx-auto">
                                            {activeTab === 'overview'  && <OverviewTab  server={server} token={token} userId={userId} onServerUpdated={onServerUpdated} canManageServer={canManageServer} isOwner={server.owner_user_id === userId} canUndoTemplates={isOwner || hasAdmin} onOpenBackups={() => selectTab('safety')} onDeleted={onClose} onDirtyChange={unsaved.setDirty} />}
                                            {activeTab === 'storage'   && (
                                                <div className="space-y-4">
                                                    <ServerStorageGracePanel
                                                        serverId={server.server_id}
                                                        serverName={server.name}
                                                        token={token}
                                                        userId={userId}
                                                        onNavigate={(t) => {
                                                            if (t.tab === 'members') setMembersProOnly(t.proOnly);
                                                            if (t.tab !== 'storage') selectTab(t.tab);
                                                        }}
                                                    />
                                                    <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-5">
                                                        {/* Quota bar + per-channel breakdown. Refreshes after every
                                                            server-save/unsave via storageRefreshKey. */}
                                                        <ServerStoragePanel
                                                            serverId={server.server_id}
                                                            token={token}
                                                            refreshKey={storageRefreshKey}
                                                            canManage={canManageServer}
                                                        />
                                                    </div>
                                                </div>
                                            )}
                                            {activeTab === 'boosts' && token && <ServerBoostsPage serverId={server.server_id} serverName={server.name} token={token} />}
                                            {activeTab === 'miniapps'  && <ServerAppsPage serverId={server.server_id} serverName={server.name} token={token} ownerUserId={server.owner_user_id} currentUserId={userId ?? null} myPermissions={myPermissions} />}
                                            {activeTab === 'apps'      && <ServerAppsTab serverId={server.server_id} token={token} />}
                                            {activeTab === 'webhooks'  && <WebhooksPanel serverId={server.server_id} token={token} canSwitchPlain={canManageServer} />}
                                            {activeTab === 'invites'   && <InvitesTab   server={server} token={token} canManageServer={canManageServer} />}
                                            {activeTab === 'emojis'    && <EmojisTab    server={server} token={token} canManageEmojis={canManageEmojis} />}
                                            {activeTab === 'stickers'  && <ServerStickersTab server={server} token={token} canManage={canManageEmojis} />}
                                            {activeTab === 'safety'     && <ServerSafetyTab     server={server} token={token} userId={userId} isAdmin={isOwner || hasAdmin} myPermissions={myPermissions} modInboxCount={modInbox.total} onOpenModInbox={onOpenModInbox ? openInbox : undefined} onGoToTab={t => selectTab(t)} target={safetyTargetReq} slurPrompt={{ show: slurPrompt.show, dismiss: slurPrompt.dismiss, open: () => unsaved.guard(() => { setRulesPreselect(true); selectTabNow('rules'); }) }} />}
                                            {activeTab === 'rules'      && <ServerRulesTab      server={server} token={token} userId={userId} preselectSlurs={rulesPreselect} pageRequest={rulesPageReq} headerActions={SETTINGS_HELP.rules && <HelpButton title={SETTINGS_HELP.rules.title} lines={SETTINGS_HELP.rules.lines} />} onOpenMessages={() => selectTab('automations')} />}
                                            {activeTab === 'moderation' && <ServerModerationTab server={server} token={token} myPermissions={myPermissions} isOwner={isOwner} initialCaseNumber={caseJump ?? (tabRequest?.tab === 'moderation' ? tabRequest.caseNumber : undefined)}
                                                headerActions={<>
                                                    {onOpenModInbox && (
                                                        <button type="button" className="mk-pill ms-inboxbtn" onClick={openInbox} data-testid="settings-mod-inbox" title={i18n.t('Open Moderation (Ctrl+Shift+M)')}>
                                                            <Inbox size={14} aria-hidden="true" /> {' '}{i18n.t('Moderation')}{modInbox.total > 0 && <span className="ms-count">{modInbox.total}</span>}
                                                        </button>
                                                    )}
                                                    {SETTINGS_HELP.moderation && <HelpButton title={SETTINGS_HELP.moderation.title} lines={SETTINGS_HELP.moderation.lines} />}
                                                </>} />}
                                            {activeTab === 'welcome'    && <WelcomeRolesTab     server={server} token={token} userId={userId} myPermissions={myPermissions} onOpenAutomations={() => selectTab('automations')} onOpenLeaderboard={insightsAccess.leaderboard ? () => { setInsightsView('leaderboard'); selectTab('insights'); } : undefined} />}
                                            {activeTab === 'automations' && <AutomationsTab     server={server} token={token} userId={userId} myPermissions={myPermissions} canManageRoles={canManageRoles} onOpenAudit={tabVisibility.audit ? () => selectTab('audit') : undefined} />}
                                            {activeTab === 'discovery'  && <DiscoveryTab server={server} token={token} onGoTo={t => goToRequirement(t)} />}
                                            {activeTab === 'insights'   && <InsightsActivityTab server={server} token={token} myPermissions={myPermissions} sections={insightsAccess} view={insightsView} onViewChange={setInsightsView} />}
                                            {(() => {
                                                // "Looking for…": settings people often expect here that live on another page (owner, 2026-12-19).
                                                const links = lookingFor(activeTab, tabVisibility, { canOpenInbox: !!onOpenModInbox });
                                                if (!links.length) return null;
                                                return (
                                                    <nav className="ssm-lookfor" aria-label={i18n.t('Looking for something else?')} data-testid="settings-looking-for">
                                                        <h3>{i18n.t('Looking for something else?')}</h3>
                                                        <ul>
                                                            {links.map(r => (
                                                                <li key={r.id}>
                                                                    <button type="button" onClick={ev => { ev.currentTarget.closest('.overflow-y-auto')?.scrollTo({ top: 0 }); pickResult(r); }}>
                                                                        <span className="ssm-lookfor__l">{r.label}</span>
                                                                        <span className="ssm-lookfor__p">{i18n.t('in {page}', { page: r.page })}</span>
                                                                        <ArrowRight size={14} aria-hidden="true" />
                                                                    </button>
                                                                </li>
                                                            ))}
                                                        </ul>
                                                    </nav>
                                                );
                                            })()}
                                                                                    </div>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>
                    </div>
                </div>
            </motion.div>
            </UnsavedChangesContext.Provider>
            {unsaved.dialog}
            {fromDiscovery && activeTab !== 'discovery' && (
                <div className="dsy-back" role="region" aria-label={i18n.t('Discovery application')} data-testid="dsy-back">
                    <span>{i18n.t('Fixing a Discovery requirement')}</span>
                    <ClButton size="sm" variant="ghost" onClick={() => { setFromDiscovery(false); selectTab('discovery'); }}>
                        <ArrowLeft size={14} />{i18n.t('Back to Discovery')}
                    </ClButton>
                    <button type="button" className="mk-iconbtn" aria-label={i18n.t('Hide')} onClick={() => setFromDiscovery(false)}><X size={14} /></button>
                </div>
            )}
        </div>
    );
};

export default ServerSettingsModal;
