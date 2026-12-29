import { rememberInviteSecretFromUrl } from '../utils/inviteKeySecret';
import { sendFriendRequestToUser, friendRequestErrorText } from '../utils/sendFriendRequestToUser';
import type { Miniapps } from '@cipherline/shared';
import { appChatFiles, appChatOffText, appChatOfChannel, channelLabel } from '../utils/appChatRules';
import { AppChatHeaderContext } from '../miniapps/appChat';
import { AppTile } from '../miniapps/ui/AppIdentity';
import { groupPredecessor } from '../utils/messageGrouping';
import { useReadReceipts, useTypingUsers } from '../utils/liveEventStore';
import secureLocalStore from '../utils/secureLocalStore';
import { senderDisplayName } from '../utils/senderDisplayName';
import { replyQuoteLine } from '../utils/replyQuoteLine';
import { canReplyElsewhere as anyOtherWritableChannel, crossJumpFailureToast, crossQuoteView, replyModeFor, replySourceOf, replyWireFields, type PendingReply } from '../utils/crossChannelReply';
import type { CrossReplyApi } from '../hooks/useCrossChannelReplies';
import { CrossReplyChip, CrossReplyQuote } from './CrossChannelReply';
import { hasConversationDeviceRoster } from '../utils/conversationDeviceRoster';
import { attachmentToDeleteWithMessage } from '../utils/attachmentOnDelete';
import { openExternalLink } from '../utils/openExternalLink';
import { composerDrafts } from '../utils/composerDraftStore';
import { draftKey } from '../utils/composerDrafts';
import { freeTierTooLargeDetail } from '../utils/uploadLimitCopy';
import { uploadQuotaRefusal } from '../utils/uploadQuotaRefusal';
import { backlogPartialNotice } from '../utils/backlogFull';
import React, { useContext, useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo, useSyncExternalStore } from 'react';
import { playIco } from '../utils/clPhysics';
// Voice notes (docs/plans/voice-notes.md): the composer's mic, the recording bar, and the labels.
import VoiceRecorderBar from './voice/VoiceRecorderBar';
import { VoiceNoteLabel } from './voice/VoiceNoteLabel';
import { voiceNoteOf, voicePreviewText } from '../utils/voiceNote/surfaces';
import { voiceMetaOf, voiceTakeFile, type VoiceTake } from '../utils/voiceNote/take';
import { getHasActiveCall, subscribeActiveCall } from '../utils/activeCallRegistry';
import type { VoiceNoteMeta } from '@cipherline/shared';
import {
    ENCRYPTING_POOL, uploadLabel,
    DRAFT_ERASED_POOL, DRAFT_ERASED_AT, DRAFT_MIN_CHARS, pickRotating,
} from '../utils/eggPools';
import { MascotEmpty } from './MascotEmpty';
import { MemoRow } from './MemoRow';
import { LiveCallDuration } from './LiveCallDuration';
import { useActiveCallStatusPoll } from '../hooks/useActiveCallStatusPoll';
import { formatCallClock, mergeCallStatuses, type CallStatusEntry } from '../utils/callStatus';
import { saveReceivedFile } from './executableDownloadGuard';
import { MessageEmbed } from './embeds/MessageEmbed';
// Sender-built link previews (docs/plans/embeds.md phase 3).
import { SenderEmbed } from './embeds/SenderEmbed';
import { senderEmbedsFor } from './embeds/senderEmbeds';
import { ComposerEmbedPreviews } from './embeds/ComposerEmbedPreviews';
import { useComposerEmbeds, awaitFinalPreview, SEND_DEADLINE_MS, HELD_SEND_DEADLINE_MS } from '../hooks/useComposerEmbeds';
import { runLateAttach, sentRowIn, type LateAttachJob } from '../utils/linkEmbeds/lateAttach';
import { linkPreviewsEnabled } from '../hooks/usePrivacySettings';
import { finalizeEmbeds, takeAndFinalize } from '../utils/linkEmbeds/prepare';
import { createThumbUploader } from '../utils/linkEmbeds/uploadThumb';
import { useExplicitView } from './explicit/ExplicitContext';
import { ExplicitGuard } from './explicit/ExplicitMedia';
import { blockedUploadMessage, sendIsBlocked } from '../utils/explicitBlur/uploadGate';
import { explicitLabelField, explicitLabelForKey, warmSendClassifier } from '../utils/explicitBlur/sharedAssetGate';
import { sanitizeLinkEmbeds, type LinkEmbed } from '@cipherline/shared';
import { EmbedPlaybackContext, PlaybackScope } from './embeds/embedPlayback';
import { safeDisplayFilename } from '../utils/fileSafety';
import { useShallowStable } from '../hooks/useShallowStable';
import { useLiveCallbacks } from '../hooks/useLiveCallbacks';
import { useLateNightPlaceholder } from '../hooks/useEasterEggs';
import { useFlashedPlaceholder } from '../hooks/useFlashedPlaceholder';
import { recordEggFound } from '../utils/eggProgress';
import { mergeIfChanged, setIfChanged } from '../utils/renderMemo';
import { formatHourMinute, formatNumericDate, formatWeekdayShortMonthDay, formatWeekdayLongMonthDay, formatLongMonthDayYear } from '../utils/messageTimeFormat';
import { useTimeFormatRevision } from '../hooks/useReadability';
import { formatClockShort } from '../utils/a11y/timeFormat';
import { systemRowTime } from '../utils/systemRowTime';
import { ClButton } from './ClButton';
import { createPortal, flushSync } from 'react-dom';
import { useMessagePagination, MESSAGE_PAGE_SIZE, TRIM_ABOVE_ROWS } from '../hooks/useMessagePagination';
import { feedTrims, needsMoreBelow, shouldWarm, deferTrim, FEED_WARM_QUIET_MS } from '../utils/feedWindow';
/** Chat search shows this many matches at a time (newest first at the bottom); "Show more" adds another page. */
const SEARCH_PAGE = 50;
import { HistoryGapRow } from './HistoryGapRow';
import { ChannelKeyWait, ChannelKeyWaitBanner } from './ChannelKeyWait';
import { keyMissingRuns, keyMissingRunLabel } from '../utils/channelKeyWait';
import { useChannelKeyWait } from '../hooks/useChannelKeyWait';
import type { HistoryGap } from '../utils/channelHistoryCoverage';
import { placeholderLabel, placeholderReason } from '../utils/channelDecryptFailure';
import { isMemberEventContent, memberEventIdsToResolve, memberEventName, memberEventText } from '../utils/systemMessages';
import { welcomeLineText } from '../utils/welcomeLines';
import { MemberWelcomeRow } from './MemberWelcomeRow';
import { BoostAnnouncement } from './server/boosts/BoostAnnouncement';
import { systemRowDeleteMode, systemRowDeleteLabel, parseHiddenSystemRows, addHiddenSystemRow, hiddenSystemRowsKey } from '../utils/systemRowDelete';
import { mousedownIsActivationClick, installWindowActivationTracking } from '../utils/windowActivationClick';
import { isStaleEpochError, unregisteredEpochRefusal } from '../utils/pendingSend';
import { reportBeta } from '../utils/betaDiagnostics/reporter';
import { sendFailureDetail } from '../utils/betaDiagnostics/sanitize';
import { watchPendingSend, reportStaleEpochRefused } from '../utils/betaDiagnostics/detectors';
import { acquireDecryptedMedia, peekDecryptedMedia, putDecryptedMediaBlob, releaseDecryptedMedia } from '../utils/decryptedMediaCache';
import { backgroundCacheEncryptedAttachment } from '../utils/attachmentBackgroundCache';
import { buildRowSaveIndex, retentionShared, rowSaveKey } from '../utils/rowSaveState';
import { useKeepMountedForExit } from '../hooks/useKeepMountedForExit';
import { useEscape } from '../hooks/useEscape';
import type { RetentionHook, MessageRetention, AttachmentRetention } from '../hooks/useRetentionPolicy';
import { messageRetentionMs, attachmentRetentionMs, UNSAVE_EXPIRY_MS, getEffectiveMessageRetention, getEffectiveAttachmentRetention, resolveChatMessageRetention, resolveChatAttachmentRetention } from '../hooks/useRetentionPolicy';
import { isDeleteTargetAlreadyGone } from '../utils/deleteAlreadyGone';
import axios from 'axios';
import { useAuth } from '../contexts/AuthContext';
import { noteMessageForRules, useChannelRulesHold, useComposerRules, useRulesState } from '../hooks/useServerRules';
import { HOLD_ACCEPT } from '../utils/rules/rulesCopy';
import { useReceiverRules, ruleMentionsFromContent } from '../hooks/useReceiverRules';
import { buildWireText } from '../utils/composerWireText';
import { useRulesAcceptance } from '../hooks/useRulesAcceptance';
import { checkTextForSend, ensureHiddenChannelKey, flagMessageForMods, markRulesChecked, noteServerChannels } from '../utils/rules/rulesRegistry';
import { ComposerRulesNote } from './server/ComposerRulesNote';
import {
    ComposerStateBar, RulesDialog, RulesGateLine, SendRing, SlowmodeHint, BlockedHint, TimelineNotices,
} from './modstate/MemberStateViews';
import { openServerPage } from './server/menu/serverPages';
import { useMemberState, useMyRestriction, useTimelineNotices } from '../hooks/useMemberState';
import { useChannelLock } from '../hooks/useChannelLock';
import { isLockdownStaff, resolveComposerState, replacesComposer } from '../utils/modState/composerState';
import { useLockdownDetail, useLockdownState } from './server/lockdown/lockdownModStore';
import { LockdownStrip } from './server/lockdown/LockdownStrip';
import { memberStateStore, dismissTimeline, clearChatAgain, visibleTimeline } from '../utils/modState/memberStateStore';
import { UPDATE_TITLE, reactAria as reactAriaCopy, replyAria as replyAriaCopy } from '../utils/modState/copy';
import { ChannelRulesChip } from './server/ChannelRulesChip';
import { ModCopyChip } from './server/ModCopyChip';
import { useModCopyStatus } from '../hooks/useModCopyStatus';
import { copyRemovedMessageDetailed, describeCopyFailure, realCopyDeps } from '../utils/modLogCopy';
import { HiddenByRule, HiddenFromOthersNote } from './server/HiddenByRule';
import { useChannelMutes } from '../contexts/ChannelMuteContext';
import { buildMuteItems } from './server/muteMenu';
import { useOpenProfile } from '../contexts/ProfileOpenContext';
import { useRolePicker } from '../contexts/RolePickerContext';
import { useModerationMenu } from '../contexts/ModerationMenuContext';
import { rolesMenuItem } from './server/roles/rolesMenuItem';
import { scheduleProfilePrefetch, fetchProfileForDisplay, ProfileUnavailableError } from '../utils/profileCache';
import { classifyUserLookupFailure, userLookupRetryDelayMs } from '../utils/userLookupRetry';
import { useToast } from '../contexts/ToastContext';
import { useSubscription } from '../contexts/SubscriptionContext';
import { generateAesGcmKey, encryptBlob, exportKeyToBase64, generateCallKey } from '../utils/crypto';
import { putEncryptedAttachment, hasEncryptedAttachment, deleteEncryptedAttachment } from '../utils/attachmentCache';
import { downloadEncryptedAttachment, AttachmentDownloadError, describeDownloadError, isAttachmentGone } from '../utils/attachmentDownload';
import { fetchAndDecryptAttachment, AttachmentOpenError, describeOpenError } from '../utils/attachmentOpen';
import { getRemovedAttachmentIds, markAttachmentRemoved } from '../utils/removedAttachmentTracker';
import { PrioritySemaphore } from '../utils/avatarWarmQueue';
import { trackActivity } from '../utils/freezeLog';
import type { ClientContent, KlipyGifRef, MessageFont } from '@cipherline/shared';
import { explicitLabelOf } from '@cipherline/shared';
import { cardStyleOfContent, cardStyledFlag } from '@cipherline/shared';
import { Permissions, parseKlipyGifRef } from '@cipherline/shared';
import { requestMoment, mentionMoment, selfReact } from '../utils/moments';
import { noteAchievementMessage } from '../utils/achievements/tracker';
import { mentionTokenMatcher, type MentionTokenMatch, extractMentionsFromText, parseMentionToken, mentionsToDisplayText, messageTextMentionsUser, messageTextMentionsRole, mentionTokenLabel } from '../utils/mentionTokens';
import { ConversationPreviewText } from './ConversationPreviewText';
import { displayTextOf, toPlainText, messageTextMatches, clearSearchTextCache } from '../utils/messagePreviewText';
import { isLongMessage, previewSnippet } from '../utils/longMessage';
import { LongMessageBody } from './LongMessage';
import { UNDECRYPTABLE_KIND, placeholderText } from '../utils/dmInbound';
import { parseSafetyNumberContent } from '../utils/contentValidation';
import { lastReadableMessageId, readReceiptToSend } from '../utils/readReceipt';
import { useRecentInput } from '../hooks/useRecentInput';
import { isSelfDm, chatAffordances } from '../utils/selfConversation';
import { useWindowFocus } from '../hooks/useWindowFocus';
import { EMOJI_RE, isEmojiOnly, countEmojis } from '../utils/emojiText';
import { tokenMapsFromWireText } from '../utils/composerWireText';
import { composerToWire } from '../utils/composerEmojiShortcodes';
import { toShortcode } from '../utils/emojiNames';
import { getNativeShortcodeIndex, lookupNativeShortcode } from '../utils/nativeEmojiShortcodes';
import { useComposerShortcodes } from '../hooks/useComposerShortcodes';
import { rankMentionCandidates, describeMentionUserRow } from '../utils/mentionSuggestions';
import {
    buildChannelCandidates, rankChannelCandidates, detectChannelTrigger, collectChannelRefs,
    channelRefNameMap, sanitizeChannelRefs, findChannelRefSpans, linkableChannels, segmentByChannelSpans,
    type ChannelCandidate, type ChannelRef, type ChannelRefSpan, type LinkableChannel, type LinkableCategory,
} from '../utils/channelRefs';
import { ChannelRefPill } from './ChannelRefPill';
import { SafetyVerificationModal } from './SafetyVerificationModal';
import SafetyVerifyHint from './SafetyVerifyHint';
import { deriveContactTrust } from '../utils/contactTrust';
import { contactTrustDevices } from '../utils/contactBadgeDevices';
import { TrustBadge } from './TrustBadge';
import type { SenderVerdict } from '../utils/senderTrust';
import { UnverifiedDeviceBanner } from './UnverifiedDeviceBanner';
import { encryptAndAddress } from '../utils/encryptAndAddress';
import { guardDmRecipients, callKeyRecipients } from '../utils/newDeviceHold';
import { frankForSend, frankingHeaders, hashFileForCommitment, type ReportedMessageRef } from '../utils/franking';
import { notifyHintHeaders } from '../utils/notifyHint';
import {
    classifySubmit, decideViewportAction, correctedScrollTop,
    shouldFollow, followAfterScroll, countsAsUnseen, appendedRows, newMessagesLabel, type LastRowMark, stillPinned } from '../utils/feedScrollDecision';
import { NewMessagesBar } from './NewMessagesBar';
import { prefersReducedMotion } from '../utils/prefersReducedMotion';
import { isUnconfirmedSend, sendFailureReason, type SendPatch } from '../utils/pendingSend';
import { assignRowKeys, createEntranceTracker, createRevealGate, messageRowKey, type EntranceTracker, type RevealGate } from '../utils/messageEntrance';
import { deliveryQueue, withRateLimitRetry, SEND_POST_TIMEOUT_MS } from '../utils/deliveryQueue';
import {
    slowmodeSecondsOf, isSlowmodeExempt, isSlowmodeError, slowmodeRetryMs, startSlowmode, slowmodeLeftMs, clampSlowmode, formatCountdown,
} from '../utils/channelModeration';
import { slowmodeLabel, slowmodeShort } from '@cipherline/shared';
import { sendClock, markDelivered, wasDelivered, markCancelled, wasCancelled, clearCancelled, undeliveredMenu } from '../utils/undeliveredSend';
import { useUndeliveredSends } from '../hooks/useUndeliveredSends';
import { UndeliveredIndicator } from './UndeliveredIndicator';
import { recipientBundles, recipientBundleKey, type RecipientDevice } from '../utils/recipientBundles';
import { clampFutureTimestamp, CONTROL_TYPES } from '../utils/retentionSweeper';
import { GroupSettingsModal } from './lazyScreens';
import FileViewer from './FileViewer';
// The light wrapper — the picker itself (emoji-mart + dataset) loads on demand.
import EmojiPickerPopover from './emojiPickerLazy';
import { searchEmojiWithCustom } from './composer/emojiSuggestions';
import type { EmojiSelection } from './EmojiPicker';
import { useServerEmojis, type ServerEmoji } from '../hooks/useServerEmojis';
import { useEmojiResolver } from '../hooks/useEmojiResolver';
import { isMyReaction } from './reactionOwnership';
import { EmojiImage, EmojiPlaceholder, MissingEmojiPlaceholder } from './server/EmojiImage';
import { resolveEmojiGlyphState } from './server/emojiGlyphState';
import { PersonalEmojiImage } from './PersonalEmoji';
import { usePersonalEmojiLibrary } from '../hooks/usePersonalEmojis';
import { isPersonalEmojiId } from '../utils/personalEmoji/token';
import { serializeForSend } from '../utils/personalEmoji/wire';
import { personalEmojis } from '../utils/personalEmoji/service';
import { decideReactionAnim, crossedPileUp, createPileUpGate, type ReactionAnimKind, type ReactionSnapshot } from './reactionAnim';
import { burstReactionPill } from './reactionBurst';
import { useDismissOnOutsideClick } from '../hooks/useDismissOnOutsideClick';
import { ReactionFailurePopover } from './ReactionFailurePopover';
import { reactionStore, applyPendingReactions, reactionFailureTitle, type ReactionIntent, type ReactionSend } from '../utils/pendingReactions';
import { usePendingReactions } from '../hooks/usePendingReactions';
import { useContextMenu } from '../hooks/useContextMenu';
import { copyUserIdItem } from './copyUserId';
import { ChannelTopicDialog } from './server/ChannelTopicDialog';
import { ChannelIconRenderer } from './server/ChannelIconPicker';
import { ServerInviteEmbed } from './server/ServerInviteEmbed';
import { InfoCardView } from './messageCard/InfoCardView';
import { ChannelInfoStrip } from './messageCard/ChannelInfoStrip';
import { PinnedCardStub, usePinnedCard } from './messageCard/PinnedCardStub';
import { ChannelRoleMenus } from './server/community/ChannelRoleMenus';
import { GiftCardEmbed } from './billing/gifts/GiftCardEmbed';
import { MiniappCardView } from '../miniapps/cards/MiniappCardView';
import { AppLinkChip, AppLinkText } from '../miniapps/cards/AppLinkChip';
import { takeSharedFiles } from '../miniapps/abilities/files/share';
import { useAppsForMessage, type ChatForApps } from '../miniapps/abilities/message/useAppsForMessage';
import { withAppsRow } from '../miniapps/abilities/message/menu';
import { SafetyNumberEmbed } from './SafetyNumberEmbed';
import { settledSafetyCardIds } from '../utils/safetyNumberEmbed';
import { shareOwnContactCode, type ShareOwnCodeOutcome } from '../utils/ownContactCode';
import type { EmojiSuggestion } from './EmojiPicker';
import { SuggestionMenu, type SuggestionMenuItem } from './composer/SuggestionMenu';
import { nextSuggestionIndex, resolveCustomEmojiHint } from './composer/suggestionNav';
import { GifPicker } from './lazyScreens';
import StickerPicker, { type StickerPick } from './stickers/StickerPicker';
import { StickerMessage } from './stickers/StickerMessage';
import { addToMyStickersItem } from './stickers/stickerActions';
import { buildStickerContent, stickerRefOf, stickerReportText, type StickerRef } from '../utils/stickers/wire';
import { serverStickerAsPersonal, stickerBytes } from '../utils/stickers/bytes';
import { rememberRecentSticker } from '../utils/stickers/recent';
import KlipyGifEmbed from './KlipyGifEmbed';
import { addKlipyFavorite, findKlipyFavorite, loadFavorites, removeFavorite } from '../utils/gifStorage';
import PinnedMessagesPanel from './PinnedMessagesPanel';
import SaveCoachMark from './SaveCoachMark';
import { nudges } from '../utils/firstWeekNudgeStore';
import { isBareMediaLinkMessage } from '../utils/formatting/bareMediaLink';
import { stripImportUrlEcho } from '../utils/discordImport/urlEcho';
import { setMediaCopyUploadLimit } from '../utils/linkEmbeds/mediaCopy';

import { API_BASE, MAX_TEXT_MESSAGE_LENGTH } from '../constants';
import { apiUrl } from '../utils/apiPath';
import { safeBlobUrl } from '../utils/safeMediaUrl';

import {
    PhoneCall, Video, MoreVertical, Paperclip, Smile, Send, Sticker as StickerIcon,
    Edit2, Reply, Trash2, SmilePlus, Lock, Clock, Phone, AppWindow,
    User, Users, UserPlus, UserMinus, Ban, X, CornerUpLeft, Save,
    Link as LinkIcon, Bookmark, Pin, Archive,
    Settings, Bell, BellDot, BellOff, LogOut, Hash,
    AlertTriangle, RotateCcw, Image as ImageIcon,
    Play, FileText, Flag, HelpCircle, Copy, Download, Volume2, MessageSquare,
    ArrowBigUp, Square, Palette, Mic, Info,
} from "lucide-react";
import { PanelToggleButton, ChatHeaderSearch } from './server/ChatHeaderPanelControls';
import '../styles/member-groups.css';
import type { FriendStatusEntry } from '../hooks/useUserStatus';
import { EncryptedAvatar } from './EncryptedAvatar';
import { AuthorHoverAvatar } from './AuthorHoverAvatar';
import { enterAuthorName, leaveAuthorName } from '../utils/authorNameHover';
import { preloadAvatars, preloadAvatarsBackground } from '../hooks/useEncryptedAvatar';
import { peekRoster, refreshRoster, type Roster } from '../utils/serverRosterCache';
import { useMentionRoster } from '../hooks/useMentionRoster';
import { AppMessageRow, AppChannelTail, AppPrivateRows } from './apps/AppMessageRow';
import { AppDmContent } from './apps/AppDmContent';
import { appDmErrorText } from '../utils/apps/appDmChat';
import { AppAvatar, AppTag } from './apps/AppIdentity';
import { botOf, canOfferBotMessage, messageIfBot, noteBot } from '../utils/apps/botPeople';
import { appIconSource } from './apps/useAppImage';
import { removeAppDmMessages, sendAppDm, setAppDmBlocked } from '../utils/apps/appDms';
import type { BotDmApp } from '../utils/apps/appDmChat';
import { useBotContextMenu, withBotRows } from './apps/botContextMenu';
import { sharedMessage } from '../utils/apps/contextCommands';
import { usePrivateItems, type PrivateItem } from './apps/useApps';
import { placePrivate } from '../utils/apps/privatePlacement';
import { useCommandComposer } from './apps/CommandComposer';
import type { AppTextNames } from './apps/AppText';
import { botDmDirectory, channelTypeOfKind, publishPickerDirectory } from '../utils/apps/pickerDirectory';
import { isAppRowContent, type AppRowContent } from '../utils/apps/appRowMessages';
// ── bot reactions (claude/bot-parity-reactions, contract 9.5.b) ──
import { botReactionsFor, botReactionsVersion, botReactorName, mergeBotReactions, subscribeBotReactions } from '../utils/apps/botReactions';
import { appRow as appRowView, handOffReaction, listEphemerals, listPending } from '../utils/apps/appsClient';
import { ReactorsTooltip, type ReactorsTip } from './ReactorsTooltip';
import { typingLabel } from '../utils/typingLabel';
import { useServerRoster } from '../hooks/useServerRoster';
import { memberFacts } from '../utils/rules/authorFacts';
import { useChannelMemberFilter } from '../hooks/useChannelMemberFilter';
import {
    rememberIdentities,
    rememberUserAvatarId,
    rememberUserName,
    snapshotDeviceAvatarIds,
    snapshotDeviceNames,
    snapshotUserAvatarIds,
    snapshotUserNames,
} from '../utils/peerIdentityCache';
import { MsgBarBtn } from './primitives/MsgBarBtn';
import { focusRowInPlace, shouldReturnFocusToRow } from '../utils/menuFocusReturn';
import { ChromeText } from './primitives/ChromeText';
import { MsgActionBar } from './primitives/MsgActionBar';
import { ConfirmDialog } from './primitives/ConfirmDialog';
import { FriendActionDialog, type FriendActionKind } from './FriendActionDialog';
import {
    shouldConfirmMessageDelete,
    buildDeleteConfirmCopy,
    type DeleteActivation,
    type DeleteConfirmCopy,
} from '../utils/messageDeleteConfirm';
import { findLastEditableOwnMessage, findLastOwnMessage, shouldOpenEditorOnArrowUp } from '../utils/editLastMessage';
import {
    needsEveryoneConfirm, massMentionOf, isBigRoom, mentionAudienceCount, createSendSpamTracker, createImpactSlot, ownRowKey, claimBigPasteChip, charCounter,
    SEND_SPAM_LINES, ARROW_UP_NOTHING_LINES, BIG_PASTE_LINES, ON_THE_HOUR_LINES, firstTodayPool,
    FIRST_TODAY_CHANCE, RARE_SEND_LINE_CHANCE, RARE_SEND_CHIME_CHANCE, RARE_SEND_LINES, rollRare, pickLine,
    type SpamStage,
} from '../utils/composerFun';
import { claimFirstSendOfDay, claimOnTheHour } from '../utils/composerFunLedger';
import { EveryoneConfirmDialog } from './composer/EveryoneConfirmDialog';
import { SayHiStarters } from './composer/SayHiStarters';
import { finishSayHi, isNewHere } from '../utils/sayHi';
import { ImpactFx, SendSpamReaction, SendChime, ComposerRipple } from './composer/ComposerFun';
import { FormatToolbar } from './composer/FormatToolbar';
import { MarkdownPastePrompt } from './composer/MarkdownPastePrompt';
import { renderFormatted, renderFormattedPreview } from './formatting/FormattedText';
import { shortcutAction, type FormatAction } from '../utils/formatting/composerFormat';
import { composerPastePrompt, type ComposerPastePrompt } from '../utils/formatting/composerPaste';
import { applyMessageSize, extractUniformSize } from '../utils/formatting/richWire';
import { RichComposer, type RichComposerHandle, type ActiveFormats } from './composer/RichComposer';
import { embedUrlsOf } from '../utils/formatting/plainText';
import { inviteCodeFromUrl, stripBareCardLinks } from '../utils/formatting/inviteLinks';
import { embedKindOf } from '../utils/formatting/embedKind';
import { ThemeLinkEmbed } from './themeShare/ThemeLinkEmbed';
import { fontField, fontStackFor, messageFontOf } from '../utils/formatting/messageFont';
import { shortenLinkText, shortLinkAnchorProps, handleMessageCopy, appLinkInText } from '../utils/formatting/linkDisplay';
import { MESSAGE_BODY_CLASS, MESSAGE_BODY_LINE_HEIGHT, messageSizeOf, sizeField, sizeScaleFor } from '../utils/formatting/messageSize';
import { messageBodyFontSize, msgTextEm, msgTextPx } from '../utils/a11y/messageTextSize';
import { MessageCard } from './messageCard/MessageCard';
import { readableNameColor } from '../utils/roleColor';
import { buildMemberRoleSecondary, roleNameStyle } from '../utils/roleStyle';
import { useTheme } from '../theme/engine';
import { cardModeFor, cardTextColor, composerCardMode, composerTextStyle, resolveMessageCard, resolveCard, type CardRenderContext } from '../utils/cardStyle/cardStyleReact';
import { cardStyleEditField, cardStyleLabel, cardStyleSendField, type ComposerCard } from '../utils/cardStyle/composerCardStyle';
import { cardStylePostingGate } from '../utils/cardStyle/cardStyleGate';
import { CardStyleDialog } from './messageCard/CardStyleDialog';
import { ComposerCardSurface } from './messageCard/ComposerCardSurface';
import { useMessageColumnWidth } from './messageCard/messageColumn';
import { useNarrowerThan } from '../hooks/useNarrowerThan';
import { useMessageStylesMode, useCardStyleLibrary, isShownPlain, setShownPlain, useShownPlainVersion } from '../hooks/useCardStylePrefs';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';
import { buildAttachmentInitiateBody } from '../utils/attachmentInitiate';
import { UploadProgressOverlay } from './UploadProgressOverlay';
import { isLocalAttachmentId, pendingGifContent, pendingGifUploads, uploadGif } from '../utils/gifSend';
import { setUploadProgress as setRowUploadProgress, clearUploadProgress, uploadProgressOf, uploadHoldsLane, useUploadProgressVersion, runUploadInTurn } from '../utils/attachmentSend';
import { writeToClipboard } from '../utils/clipboard';
import { copyImageWithToast, copyImageSourceFor, embedImageUrlOf } from '../utils/copyImage';
import {
    canPinMessage,
    serverSaveAction,
    type ServerSaveAction,
    canReplyToMessage,
    canReactToMessage,
    canEditMessage,
    canDeleteMessage,
    isTextLikeMessageType,
} from '../utils/messageMenuGating';
import type { ContextMenuItem } from './primitives/ContextMenu';
import { formatFullDateTime } from '../utils/a11y/timeFormat';
import { importedAuthorView, displayTimeMs, authorGroupKey, verifiedBlockOf, isClaimantOfImportedRow } from '../utils/importedAuthor';
import { ensureReactorClaims, mergeImportedReactions, reactorClaimsFor, subscribeReactorClaims } from '../utils/importedReactions';
import { ImportedAuthorAvatar, UnclaimedAuthorCard, type UnclaimedCardTarget } from './server/discordImport/ImportedAuthor';
import { ClaimSlot } from './server/discordImport/ClaimSlot';
import { ClaimImportDialog } from './server/discordImport/ClaimImportDialog';
import { requestOpenImportedMessage, type ClaimableAuthor } from '../utils/discordClaims';
import * as i18n from '../i18n';

/** Stable empty map for memberRoleSecondary outside a server channel. */
const NO_ROLE_SECONDARY: Record<string, string> = Object.freeze({}) as Record<string, string>;

// ── Large-file chunk encryption ───────────────────────────────────────────────
// Files that don't have a disk path (getPathForFile returns '') can't use the
// Node.js stream path. For small-to-medium files WebCrypto's encryptBlob works
// fine, but above ~2 GB the V8 heap limit causes a NotReadableError. The chunk
// path reads 16 MB at a time via file.slice().arrayBuffer() so the heap never
// holds more than one chunk at a time.

/** Files larger than this threshold use chunk-based IPC encryption instead of
 *  in-renderer WebCrypto when no disk path is available. */
const LARGE_FILE_THRESHOLD = 1.5 * 1024 * 1024 * 1024; // 1.5 GB
/** An instant attachment's upload runs inside its chat's send lane, so neither step may hang forever. */
const ATTACHMENT_INITIATE_TIMEOUT_MS = 20_000;
const ATTACHMENT_STALL_TIMEOUT_MS = 60_000;
const CHUNK_ENCRYPT_SIZE   = 16  * 1024 * 1024;          // 16 MB per round-trip

/**
 * Stream-encrypt `file` through the main process in CHUNK_ENCRYPT_SIZE slices.
 * The renderer never holds more than one 16 MB plaintext + ciphertext chunk in
 * its heap at once — safe for arbitrarily large files.
 *
 * @param onProgress Called after each chunk with (bytesProcessed, totalBytes).
 * @returns Same shape as encryptFileToTemp: a temp path + key material.
 */
async function chunkEncryptFile(
    file: File,
    onProgress: (encrypted: number, total: number) => void,
): Promise<{ tempPath: string; keyB64: string; ivB64: string; encryptedSize: number }> {
    const { sessionId } = await window.electronAPI!.chunkEncryptBegin();
    try {
        let offset = 0;
        while (offset < file.size) {
            const end   = Math.min(offset + CHUNK_ENCRYPT_SIZE, file.size);
            const chunk = await file.slice(offset, end).arrayBuffer();
            await window.electronAPI!.chunkEncryptWrite(sessionId, new Uint8Array(chunk));
            offset = end;
            onProgress(offset, file.size);
        }
        return await window.electronAPI!.chunkEncryptEnd(sessionId);
    } catch (err) {
        await window.electronAPI!.chunkEncryptAbort(sessionId).catch(() => {});
        throw err;
    }
}

// ── URL embed helpers ─────────────────────────────────────────────────────────

const URL_REGEX = /https?:\/\/[^\s<>"{}|\\^`[\]]+/g;
/** Ctrl vs Cmd for the composer's formatting shortcuts (same test as Dashboard's isMac). */
const IS_MAC = typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('macintosh');

/** Matches a Cipherline server invite URL and captures the invite code. */
const INVITE_URL_RE = /^https?:\/\/cipherline\.chat\/invite\/([A-Za-z0-9_-]+)$/i;
function extractInviteCode(url: string): string | null {
    const m = url.match(INVITE_URL_RE);
    return m ? m[1] : null;
}

/** Compact human-readable file size for staged-attachment chips (e.g. "2.4 MB"). */
function formatStagedSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB'];
    let v = bytes / 1024;
    let u = 0;
    while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
    return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}

// YouTube / inline video embeds live in ./embeds (one playing per chat view).

// isImageUrl / isGifUrl live in utils/imageHosts.ts (pure + unit-tested
// there) — kept out of this file so the detection logic doesn't require
// pulling in ChatPane's whole component tree to test.

/** Open a URL found in message text — validated, deduplicated with
 *  SharedContentModal's identical copy. See utils/openExternalLink.ts. */
function openUrl(url: string) {
    const result = openExternalLink(url);
    if (!result.ok) {
        console.warn(`[ChatPane] refused to open link (${result.reason}):`, url);
    }
}

// EMOJI_RE / EMOJI_TOKEN_RE / isEmojiOnly / countEmojis live in
// ../utils/emojiText (unit-tested there). EMOJI_RE now matches skin-toned,
// flag and keycap emoji as one glyph, so those emoji-only messages go jumbo.

/**
 * Wraps each emoji in the segment with a slightly larger inline span so emojis
 * stand out in mixed text (plain text stays at the parent font size).
 */
function renderSegmentWithEmojis(segment: string, keyPrefix: string): React.ReactNode[] {
    const nodes: React.ReactNode[] = [];
    let lastIndex = 0;
    const re = new RegExp(EMOJI_RE.source, 'gu');
    let m: RegExpExecArray | null;
    while ((m = re.exec(segment)) !== null) {
        if (m.index > lastIndex) {
            nodes.push(segment.slice(lastIndex, m.index));
        }
        nodes.push(
            <span key={`${keyPrefix}-e-${m.index}`} style={{ fontSize: '1.25em', lineHeight: 1, display: 'inline-block' }}>
                {m[0]}
            </span>
        );
        lastIndex = m.index + m[0].length;
    }
    if (lastIndex < segment.length) {
        nodes.push(segment.slice(lastIndex));
    }
    return nodes;
}

/** Render a message body string with clickable inline hyperlinks and sized emojis.
 *  @param onInviteClick  When provided, Cipherline invite URLs call this with the
 *                        extracted code instead of opening the system browser.
 *  @param authToken      For an app link (contract §9.5): it reads `cipherline.chat/app/…` and a click opens
 *                        the app like its chip's Open (miniapps/cards/AppLinkChip.tsx), never the browser. */
function renderTextWithLinks(text: string, onInviteClick?: (code: string) => void, authToken?: string | null): React.ReactNode[] {
    const parts: React.ReactNode[] = [];
    let lastIndex = 0;
    const regex = new RegExp(URL_REGEX.source, 'g');
    let match: RegExpExecArray | null;
    let segIdx = 0;
    while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIndex) {
            const segment = text.slice(lastIndex, match.index);
            parts.push(...renderSegmentWithEmojis(segment, `seg-${segIdx++}`));
        }
        const url = match[0];
        if (appLinkInText(url)) {
            parts.push(<AppLinkText key={`link-${match.index}`} url={url} token={authToken ?? null} />);
            lastIndex = match.index + url.length;
            continue;
        }
        const inviteCode = onInviteClick ? inviteCodeFromUrl(url) : null;
        const handleClick = (e: React.MouseEvent | React.KeyboardEvent) => {
            e.stopPropagation();
            if (inviteCode && onInviteClick) {
                rememberInviteSecretFromUrl(inviteCode, url);
                onInviteClick(inviteCode);
            } else {
                openUrl(url);
            }
        };
        // Long bare links read shortened; the full URL stays the click target, the
        // tooltip, the accessible name and what Ctrl+C copies (utils/formatting/linkDisplay.ts).
        const display = shortenLinkText(url);
        parts.push(
            <span
                key={`link-${match.index}`}
                {...shortLinkAnchorProps(url, display)}
                role="link"
                tabIndex={0}
                onClick={handleClick}
                onKeyDown={(e) => { if (e.key === 'Enter') handleClick(e); }}
                className="text-cl-lume-text hover:underline underline-offset-2 break-all cursor-pointer"
            >
                {display.text}
            </span>
        );
        lastIndex = match.index + url.length;
    }
    if (lastIndex < text.length) {
        parts.push(...renderSegmentWithEmojis(text.slice(lastIndex), `seg-${segIdx++}`));
    }
    return parts;
}

// ── Mention / custom-emoji token regex ───────────────────────────────────────
// Matches:  <@u:USER_ID:username>  |  <@r:ROLE_ID:rolename>  |  @everyone  |
//           @here  |  <:name:EMOJI_ID>  (custom server emoji — see
//           docs/custom-emoji-design.md; shares this pipeline rather than a
//           separate one because it's the same "structured inline token in
//           otherwise-plain encrypted text" shape mentions already solved).
// MENTION_TOKEN_RE + parseMentionToken now live in ../utils/mentionTokens —
// the conversation-list preview (Dashboard.tsx) needs the exact same token
// grammar for its own plain-text resolution and must not duplicate the regex.


/**
 * A picked emoji-mart selection, reduced to what it's actually for — the wire
 * token to insert. Native (`.native` present) → the glyph itself, unchanged
 * from before custom emojis existed. Custom (`.src` present, `.native`
 * absent — see EmojiSelection) → the `<:name:id>` token this whole pipeline
 * parses back out. Used directly for reactions (no draft/edit step, so the
 * wire form IS the display form); the compose-box insertion sites use a
 * friendlier `:name:` display form instead — see emojiTokenMapRef below.
 */
function emojiSelectionToToken(emoji: EmojiSelection): string | null {
    if (emoji.native) return emoji.native;
    if (emoji.id && emoji.name && emoji.src) return `<:${emoji.name}:${emoji.id}>`;
    return null;
}

/** Reaction-pill glyph size. Deliberately larger than the pill's 13px text:
 *  the emoji is the content and the count is an annotation, so tying them to
 *  one font-size (which `1em` did) is what made reactions read as small. */
const REACTION_GLYPH_PX = 18;

/**
 * Keeps a reaction's emoji centred in its chip WHEREVER the chip lands on the
 * screen.
 *
 * The emoji is TEXT, and Chromium snaps a text baseline to a whole device
 * pixel while the chip's border and fill follow the chip's true, fractional
 * position. At a whole-number display scale (100%, 200%) the two snap the same
 * way and the emoji is dead centre. At a fractional scale (125%, 150%, 175% -
 * the usual Windows laptop settings) they disagree by up to one device pixel,
 * and WHICH way depends on the chip's fractional y in the feed. Every row
 * height contributes to that y: an image is `320 * h / w` tall, a text line is
 * 22.75px, so the same chip is dead centre under one message and a pixel high
 * under the next - and appending a message can move it into the other phase.
 * Measured on painted pixels at 125% scale: the identical chip DOM sat anywhere
 * from 0.23 css px high to 0.39 css px low (0.6 css px = 0.76 device px apart)
 * depending only on position. The DOM was never the difference; the position
 * was, and no flex/grid centring can see it.
 *
 * A (near-)identity 3D transform hands the emoji's cell to the compositor as
 * its own layer, rastered at the cell's own origin and positioned as a unit:
 * it follows the chip's fractional position exactly instead of snapping on its
 * own. Measured across 32 sub-pixel phases at 100/125/150/175/200/250/300%:
 * emoji-to-chip-centre error <= 0.07 css px at every one, identical for every
 * message shape. Only the emoji cell is moved, so the border and the count keep
 * their crisp ClearType rendering (putting the whole chip in the layer made
 * the count visibly softer).
 *
 * Why not a plain `translateZ(0)` / `will-change: transform` (both tried): a
 * 2D-equivalent transform does not leave the snapped paint path - measured
 * unchanged. The `perspective()` is what makes it genuinely 3D, and 0.0001deg
 * of rotateX (~1.7e-6 rad) is far below one pixel over a 20px glyph. Inline and
 * constant, so React never rewrites it. Applies to every glyph kind (native
 * text, custom-emoji <img>, placeholders) because it wraps the cell.
 */
const REACTION_GLYPH_UNSNAPPED: React.CSSProperties = { transform: 'perspective(1000px) rotateX(0.0001deg)' };

/**
 * Renders one reaction's glyph — a plain string reaction key (native glyph,
 * unchanged) or a custom-emoji token (`<:name:id>`, parsed the same way the
 * message-text renderer does).
 *
 * Two callers with different needs: the reaction pill passes an explicit
 * `sizePx` so the emoji can be bigger than the count next to it, while the
 * "who reacted" tooltip passes nothing and keeps the original `1em`
 * inheritance from its own font-size. Sizing is applied identically across
 * the resolved / loading / unavailable branches so the pill never resizes as
 * an emoji resolves or fails.
 */
function renderReactionGlyph(
    emoji: string,
    resolveEmoji: ((id: string) => ServerEmoji | undefined) | undefined,
    authToken: string | null,
    /** See renderTextWithMentions's own param of the same name. */
    emojisLoading?: boolean,
    /** See renderTextWithMentions's own param of the same name. */
    noServerContext?: boolean,
    /** Explicit glyph size in px. Omit to keep the original `1em`, which
     *  inherits the caller's font-size (what the tooltip relies on). */
    sizePx?: number,
): React.ReactNode {
    const parsed = parseMentionToken(emoji);
    const size = sizePx ?? '1em';
    if (parsed?.kind !== 'emoji') {
        // A native emoji is TEXT; a custom one is an <img> with an explicit
        // width/height. Those two used to produce structurally DIFFERENT boxes
        // here — the image got an exact sizePx square that the grid cell
        // centred perfectly, while this branch got an auto-height `display:
        // block` span shifted down by a hand-tuned 8% constant. So whether a
        // reaction looked centred depended on which KIND of emoji it was, which
        // is why some pills looked right and others sat high.
        //
        // A single magic offset cannot be right anyway: every emoji glyph
        // places its ink differently inside the em box, so a constant matched
        // by eye against one emoji is wrong for the next. Give this branch the
        // same explicit square the image branch gets and centre the text inside
        // it with flexbox. Both kinds now occupy an identical box, so any
        // residual optical difference is the font's own and is at least
        // CONSISTENT across every reaction.
        //
        // `sizePx` absent = the "who reacted" tooltip, which keeps its original
        // inherited rendering untouched.
        return (
            <span
                style={
                    sizePx
                        ? {
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: sizePx,
                            height: sizePx,
                            fontSize: sizePx,
                            lineHeight: 1,
                        }
                        : { lineHeight: 1 }
                }
            >
                {emoji}
            </span>
        );
    }
    const glyphBox = { height: size, width: size };
    if (isPersonalEmojiId(parsed.id)) {
        return <PersonalEmojiImage id={parsed.id} name={parsed.label} noServerContext={noServerContext} className="inline-block" style={glyphBox} />;
    }
    const found = resolveEmoji?.(parsed.id ?? '');
    const state = resolveEmojiGlyphState(found, emojisLoading, parsed?.id ?? undefined);
    if (state === 'loading') return <EmojiPlaceholder className="inline-block" style={glyphBox} />;
    if (state === 'unavailable') {
        return (
            <MissingEmojiPlaceholder
                label={parsed.label}
                noServerContext={noServerContext}
                className="inline-block"
                style={glyphBox}
            />
        );
    }
    return (
        <EmojiImage
            name={found!.name}
            serverId={found!.server_id}
            attachmentId={found!.attachment_id}
            keyB64={found!.key_b64}
            nonceB64={found!.nonce_b64}
            token={authToken}
            className="inline-block"
            style={glyphBox}
            saveable
        />
    );
}

/**
 * Reactions the local user just clicked, as `${messageId}:${emoji}` → time.
 *
 * Why this exists: a pill is keyed by its emoji, so reacting with an emoji
 * nobody has used yet MOUNTS a brand-new pill rather than updating one. The
 * animation trigger is a diff against the previous render, and on mount there
 * is no previous render — so the most common case, "I just added a reaction",
 * animated nothing at all. Relaxing the not-on-mount rule generally is not an
 * option: that rule is what stops every reaction in the channel replaying its
 * animation on every scroll and channel switch.
 *
 * A local click is the one signal that distinguishes "this pill appeared
 * because I acted" from "this pill appeared because the list rendered". The
 * marker is consumed on read and time-bounded, so a click whose pill never
 * arrives (send failed, user navigated away) cannot animate something later.
 */
const recentLocalReactionToggles = new Map<string, number>();
// Generous on purpose, though the pill now appears at once (reactions are
// optimistic - utils/pendingReactions.ts): the mark is consumed on read, so a
// wide window costs nothing, and it still covers a pill that mounts late (an
// unloaded row scrolled into view, a channel switched back to).
const LOCAL_REACTION_ANIM_WINDOW_MS = 15000;

function markLocalReactionToggle(key: string): void {
    // Bounded cleanup — entries are normally consumed on the very next render,
    // so this only ever sweeps clicks whose pill never mounted.
    if (recentLocalReactionToggles.size > 50) {
        const cutoff = Date.now() - LOCAL_REACTION_ANIM_WINDOW_MS;
        for (const [k, t] of recentLocalReactionToggles) {
            if (t < cutoff) recentLocalReactionToggles.delete(k);
        }
    }
    recentLocalReactionToggles.set(key, Date.now());
}

/**
 * Keys whose animation was ALREADY played locally, so the server echo that
 * follows must not replay it. Same consume-on-read, time-bounded shape as the
 * marker above.
 */
const locallyAnimated = new Map<string, number>();
const LOCAL_ANIM_SUPPRESS_MS = 4000;

function markLocallyAnimated(key: string): void {
    if (locallyAnimated.size > 50) {
        const cutoff = Date.now() - LOCAL_ANIM_SUPPRESS_MS;
        for (const [k, t] of locallyAnimated) if (t < cutoff) locallyAnimated.delete(k);
    }
    locallyAnimated.set(key, Date.now());
}

function consumeLocallyAnimated(key: string): boolean {
    const at = locallyAnimated.get(key);
    if (at === undefined) return false;
    locallyAnimated.delete(key);
    return Date.now() - at < LOCAL_ANIM_SUPPRESS_MS;
}

/** True if the local user clicked this reaction just now. Consumes the mark. */
function consumeLocalReactionToggle(key: string): boolean {
    const at = recentLocalReactionToggles.get(key);
    if (at === undefined) return false;
    recentLocalReactionToggles.delete(key);
    return Date.now() - at < LOCAL_REACTION_ANIM_WINDOW_MS;
}

/**
 * Has this exact reaction been rendered before, and was its message already on
 * screen when it appeared?
 *
 * A reaction with an emoji nobody has used yet MOUNTS a new pill. Mount alone
 * must never animate — that would replay every reaction in the channel on each
 * scroll and channel switch — but a REMOTE reaction arriving on a message you
 * are looking at is exactly a mount, and it is the case the local-click marker
 * cannot cover, because no click happened on this machine.
 *
 * Two records tell those apart:
 *  - `seenReactionKeys` — a key we have rendered before is a re-mount (scroll,
 *    pagination, channel re-entry), never an arrival.
 *  - `messageFirstSeen` — the first time we render ANY pill for a message.
 *    Pills that mount in that same commit are the message's existing
 *    reactions, not new ones, so an arrival must be meaningfully LATER than
 *    that first sighting. The age threshold is what separates "these came with
 *    the message" from "this one landed while I was watching"; a few
 *    milliseconds covers one render batch.
 */
const seenReactionKeys = new Set<string>();
const messageFirstSeen = new Map<string, number>();
const REACTION_ARRIVAL_MIN_AGE_MS = 250;

function noteReactionRenderAndShouldAnimateArrival(msgId: string, animKey: string): boolean {
    // Bounded: a long session in a busy server would otherwise grow these
    // without limit. Oldest-first eviction is fine — evicting a key only risks
    // one extra animation if that exact reaction is re-rendered much later.
    if (messageFirstSeen.size > 500) {
        const oldest = [...messageFirstSeen.entries()].sort((a, b) => a[1] - b[1]).slice(0, 250);
        for (const [k] of oldest) messageFirstSeen.delete(k);
    }
    if (seenReactionKeys.size > 4000) seenReactionKeys.clear();

    const now = Date.now();
    const first = messageFirstSeen.get(msgId);
    if (first === undefined) {
        // First time this message has rendered any reaction at all — these are
        // its existing reactions arriving with it, not new ones.
        messageFirstSeen.set(msgId, now);
        seenReactionKeys.add(animKey);
        return false;
    }
    if (seenReactionKeys.has(animKey)) return false;  // re-mount, not an arrival
    seenReactionKeys.add(animKey);
    return now - first > REACTION_ARRIVAL_MIN_AGE_MS;
}

/**
 * Whether reaction animations should be suppressed for accessibility.
 *
 * Queried per call rather than captured once at module load. The constant
 * form looked cheaper but had two real failure modes: it froze whatever
 * matchMedia happened to report at import time (including before the window
 * had settled), and toggling the OS setting could not take effect without a
 * full reload. matchMedia is a cheap synchronous lookup; a reaction click is
 * not a hot path.
 *
 * It also logs ONCE when it first suppresses something. A silent no-op here
 * is indistinguishable from a broken animation, and this gate is easy to trip
 * without realising: on Windows, Settings -> Accessibility -> Visual effects
 * -> "Animation effects" off, or the classic "Adjust for best performance"
 * option, both make Chromium report prefers-reduced-motion: reduce, which
 * silently disables EVERY motion affordance in the app, not just this one.
 */
/** Opt-in reaction-animation tracing. Off by default; enable in DevTools with
 *  `localStorage.setItem('cl_rxn_debug','1')` and reload. Kept because this
 *  path failed silently once and the logs are the fastest way back in. */
const rxnDebugOn = (): boolean => {
    try { return localStorage.getItem('cl_rxn_debug') === '1'; } catch { return false; }
};
const rxnLog = (...a: unknown[]) => { if (rxnDebugOn()) console.log('[rxn-anim]', ...a); };

let reducedMotionNoticeLogged = false;
function reactionAnimReduced(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced && !reducedMotionNoticeLogged) {
        reducedMotionNoticeLogged = true;
        console.info(
            '[Cipherline] Animations are suppressed because this system reports '
            + 'prefers-reduced-motion: reduce. On Windows this is Settings > Accessibility > '
            + 'Visual effects > Animation effects, or "Adjust for best performance".',
        );
    }
    return reduced;
}

/**
 * Web Animations API "pop" for a reaction pill — deliberately NOT a CSS
 * `@keyframes` class (every other one-off animation in this file toggles a
 * class defined in index.css) so this stays entirely component-scoped: no
 * global stylesheet edit needed. `el.animate()` only ever touches `transform`
 * and `opacity`, both compositor-only, so it never triggers layout even
 * though a message can carry many reaction pills across many rows — no
 * reflow, and cheap enough to fire on every remote reaction event in a busy
 * channel. No-ops under reduced motion (see reactionAnimReduced).
 */
/** Chips that have already done their pile-up burst this session. */
const pileUpGate = createPileUpGate();

function popReactionPill(el: HTMLElement | null, kind: ReactionAnimKind): void {
    if (!el) { rxnLog('SKIP: no element for', kind); return; }
    if (reactionAnimReduced()) { rxnLog('SKIP: reduced motion'); return; }
    if (typeof el.animate !== 'function') { rxnLog('SKIP: el.animate unavailable'); return; }
    rxnLog('PLAY', kind, 'on', el.tagName, el.getBoundingClientRect().width + 'px wide');
    const keyframes: Keyframe[] = kind === 'remove'
        // Your own reaction coming off — a quick settle, not a pop.
        ? [
            { transform: 'scale(1)', offset: 0 },
            { transform: 'scale(0.88)', offset: 0.4 },
            { transform: 'scale(1)', offset: 1 },
        ]
        : kind === 'bump'
        // Someone else piling on a reaction you already have — a smaller
        // nudge than your own fresh add, since it's not your action.
        ? [
            { transform: 'scale(1)', offset: 0 },
            { transform: 'scale(1.14)', offset: 0.45 },
            { transform: 'scale(1)', offset: 1 },
        ]
        // Your own fresh add — the biggest, most satisfying pop of the three.
        : [
            { transform: 'scale(0.7)', opacity: 0.7, offset: 0 },
            { transform: 'scale(1.24)', opacity: 1, offset: 0.55 },
            { transform: 'scale(1)', opacity: 1, offset: 1 },
        ];
    el.animate(keyframes, { duration: kind === 'remove' ? 180 : 260, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
}

interface ReactionPillProps {
    emoji: string;
    /** `${messageId}:${emoji}` — identifies this exact reaction for the
     *  local-click animation marker. */
    animKey: string;
    /** The owning message id, for the arrival check (see
     *  noteReactionRenderAndShouldAnimateArrival). */
    msgId: string;
    count: number;
    hasMine: boolean;
    canReact: boolean;
    resolveEmoji: ((id: string) => ServerEmoji | undefined) | undefined;
    token: string | null;
    emojisLoading?: boolean;
    noServerContext?: boolean;
    onClick: () => void;
    onHoverStart: (rect: DOMRect) => void;
    onHoverEnd: () => void;
    onContextMenuShow: (rect: DOMRect) => void;
    /** Set while this reaction did not go through (utils/pendingReactions.ts):
     *  the chip is drawn red and a hover / focus card offers Retry and Remove. */
    failure?: { kind: ReactionIntent; reason?: string; onRetry: () => void; onDiscard: () => void } | null;
}

/**
 * One reaction pill under a message. A real component (not the inline arrow
 * function this used to be, nested in the reactions `.map()`) specifically
 * so it can hold the per-reaction ref/effect that drives the pop animation —
 * hooks can't live in a plain callback passed to `.map()`.
 *
 * The animation trigger is a `count`/`hasMine` diff against the PREVIOUS
 * render, kept in a ref keyed to this component instance (itself keyed by
 * `msg.id`+`emoji` at the call site, so a reordered message list or an
 * unrelated re-render can't retrigger it — React preserves this instance,
 * and its ref, only for that exact reaction). The ref starts `null` and the
 * first effect run only seeds it — deliberately never animates on mount, or
 * every reaction on every message would replay its animation on every
 * channel switch and every scroll-triggered re-render.
 */
export function ReactionPill({
    emoji, animKey, msgId, count, hasMine, canReact, resolveEmoji, token, emojisLoading, noServerContext,
    onClick, onHoverStart, onHoverEnd, onContextMenuShow, failure,
}: ReactionPillProps): React.ReactElement {
    const btnRef = useRef<HTMLButtonElement | null>(null);
    /** The chip's positioned wrapper: the pile-up burst is drawn inside it. */
    const wrapRef = useRef<HTMLSpanElement | null>(null);
    const prevRef = useRef<ReactionSnapshot | null>(null);

    // ── Failed state: red chip + hover / focus card ─────────────────────────
    // 'hover' / 'focus' just show the card; 'click' (click or Enter on the chip)
    // pins it and moves focus to Retry, so the whole thing is keyboard-reachable.
    const failed = !!failure;
    const [cardState, setCard] = useState<null | 'hover' | 'focus' | 'click'>(null);
    // A chip that stopped being red has no card, whatever was last requested.
    const card = failed ? cardState : null;
    const cardCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cardRef = useRef<HTMLDivElement | null>(null);
    const cancelCardClose = () => { if (cardCloseTimer.current) { clearTimeout(cardCloseTimer.current); cardCloseTimer.current = null; } };
    const scheduleCardClose = () => {
        cancelCardClose();
        cardCloseTimer.current = setTimeout(() => setCard(c => (c === 'click' ? c : null)), 200);
    };
    useEffect(() => cancelCardClose, []);
    const closeCard = useCallback(() => {
        setCard(c => {
            // Hand focus back to the chip when the card was keyboard/click-driven.
            if (c === 'click') setTimeout(() => btnRef.current?.focus(), 0);
            return null;
        });
    }, []);
    useDismissOnOutsideClick(
        useCallback((t: Node) => !!(btnRef.current?.contains(t) || cardRef.current?.contains(t)), []),
        card === 'click',
        closeCard,
    );

    useEffect(() => {
        const prev = prevRef.current;
        rxnLog('effect', animKey, 'prev=', prev, 'next=', { count, hasMine });
        if (prev === null) {
            // First render of this pill. Mount alone must never animate (that
            // would replay on every scroll / channel switch) — EXCEPT when the
            // local user just clicked this exact reaction, which is precisely
            // how a first-of-its-kind reaction appears. See
            // recentLocalReactionToggles.
            const marked = consumeLocalReactionToggle(animKey);
            // Always record the render, even when the local marker wins, so the
            // key is never treated as a fresh arrival on a later re-mount.
            const arrived = noteReactionRenderAndShouldAnimateArrival(msgId, animKey);
            rxnLog('mount path, local-click marker =', marked, 'remote arrival =', arrived);
            if (marked) popReactionPill(btnRef.current, 'add');
            // Someone ELSE reacted with an emoji nobody had used yet, on a
            // message already on screen. 'bump' rather than 'add' — 'add' is
            // the bigger, more satisfying pop reserved for your own action.
            else if (arrived) popReactionPill(btnRef.current, 'bump');
        } else {
            const kind = decideReactionAnim(prev, { count, hasMine });
            const alreadyPlayed = kind ? consumeLocallyAnimated(animKey) : false;
            rxnLog('diff path, kind =', kind, 'alreadyPlayedLocally =', alreadyPlayed);
            // A remote 'bump' is never suppressed — it is someone else's action
            // and cannot have been played by our own click.
            if (kind && (kind === 'bump' || !alreadyPlayed)) popReactionPill(btnRef.current, kind);
            // The live crossing of ten (never on mount, see crossedPileUp): one
            // small burst per chip.
            if (crossedPileUp(prev.count, count) && pileUpGate.claim(animKey)) {
                burstReactionPill({ host: wrapRef.current, chip: btnRef.current, reduced: reactionAnimReduced() });
            }
        }
        prevRef.current = { count, hasMine };
    }, [count, hasMine, animKey, msgId]);

    return (
        <span
            ref={wrapRef}
            style={{ display: 'inline-flex', position: 'relative' }}
            data-reaction-failed={failed ? 'true' : undefined}
            onMouseEnter={(e) => {
                if (failed) { cancelCardClose(); setCard(c => c ?? 'hover'); return; }
                onHoverStart(e.currentTarget.getBoundingClientRect());
            }}
            onMouseLeave={() => { if (failed) scheduleCardClose(); else onHoverEnd(); }}
            onFocus={() => { if (failed) { cancelCardClose(); setCard(c => c ?? 'focus'); } }}
            onBlur={(e) => {
                if (!failed) return;
                const next = e.relatedTarget as Node | null;
                if (next && (e.currentTarget.contains(next) || cardRef.current?.contains(next))) return;
                setCard(c => (c === 'click' ? c : null));
            }}
            onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onContextMenuShow(e.currentTarget.getBoundingClientRect());
            }}
        >
            {/* Plain button, NOT a ClButton — the kit button's fixed-size
                cap turns the chip into a giant capsule around the emoji.
                Compact pill: emoji + count, lume when it's yours. Nudged up
                from the original h-6/text-[12px] ("a little bigger", not a
                redesign — still well short of dominating the message row). */}
            <button
                ref={btnRef}
                type="button"
                aria-label={failure ? i18n.t('{reactionFailureTitle}: {emoji} {count}. Press Enter for options.', { reactionFailureTitle: reactionFailureTitle(failure.kind), emoji, count }) : undefined}
                aria-haspopup={failure ? 'dialog' : undefined}
                aria-expanded={failure ? card !== null : undefined}
                onClick={(e) => {
                    e.stopPropagation();
                    // A red chip does not toggle: it opens Retry / Remove.
                    if (failure) { cancelCardClose(); setCard('click'); return; }
                    // Animate NOW. The chip itself already changed (reactions are
                    // optimistic), but a removal that empties the reaction unmounts
                    // the pill in the same render, so this click is the ONLY point at
                    // which a disappearing pill still exists to animate - and it
                    // keeps the animation from waiting on a re-render.
                    //
                    // `hasMine` is this click's direction: if it is mine, this
                    // click removes it.
                    popReactionPill(btnRef.current, hasMine ? 'remove' : 'add');
                    markLocallyAnimated(animKey);
                    onClick();
                }}
                disabled={!canReact}
                /* Two EQUAL halves, each with its content centred in it: the
                   emoji owns the left half, the count the right. `grid-cols-2`
                   is `repeat(2, minmax(0,1fr))`, so the split is exact and does
                   not drift with the glyph's or the number's intrinsic width.
                   The previous `inline-flex items-center gap-1` centred neither:
                   flex sized each child to its own content and let the gap fall
                   between them, so a 20px glyph next to a 1-character count sat
                   visibly left of centre, and shifted again at 2+ digits.
                   `place-items-center` handles the vertical axis at the same
                   time — the glyph is 20px in a 32px pill, and `items-center`
                   alone still left the text emoji riding its own baseline. */
                className={`grid grid-cols-2 place-items-center rounded-full border px-0.5 h-7 min-w-[48px] text-[12.5px] font-semibold leading-none transition-colors ${canReact ? 'cursor-pointer' : 'cursor-default'} ${
                    failure
                        ? 'bg-cl-flash/15 border-cl-flash/60 text-cl-flash-text'
                        : hasMine
                        ? 'bg-cl-lume/15 border-cl-lume/30 text-cl-lume-text'
                        : 'bg-white/[0.04] border-cl-border/40 text-cl-muted hover:border-cl-lume/30 hover:bg-white/[0.07]'
                }`}
            >
                {/* Each half gets its own centring box. The glyph branch can be
                    an <img>, a skeleton, or a text emoji, and a bare text emoji
                    would otherwise sit on its baseline rather than on the
                    pill's centre line. */}
                <span className="flex items-center justify-center leading-none" style={REACTION_GLYPH_UNSNAPPED}>
                    {renderReactionGlyph(emoji, resolveEmoji, token, emojisLoading, noServerContext, REACTION_GLYPH_PX)}
                </span>
                <span className="flex items-center justify-center tabular-nums leading-none">{count}</span>
            </button>
            {failure && card && (
                <ReactionFailurePopover
                    popRef={cardRef}
                    anchorRef={btnRef}
                    kind={failure.kind}
                    reason={failure.reason}
                    focusRetry={card === 'click'}
                    onRetry={failure.onRetry}
                    onDiscard={failure.onDiscard}
                    onClose={closeCard}
                    onPointerEnter={cancelCardClose}
                    onPointerLeave={scheduleCardClose}
                />
            )}
        </span>
    );
}

/**
 * Renders message text with @mention tokens as colored pills,
 * URLs as hyperlinks, and emojis at a slightly larger size.
 */
// eslint-disable-next-line react-refresh/only-export-components -- exported for the long-message harness (harness/long-message-main.tsx) so it measures the real renderer; Fast Refresh impact is dev-only
export function renderTextWithMentions(
    text: string,
    myUserId: string | null,
    memberRoleColors: Record<string, string | null> | undefined,
    onInviteClick?: (code: string) => void,
    /** Resolves a custom-emoji token's id to its key material. Undefined in
     *  contexts with no server (DMs/groups never carry this token anyway). */
    resolveEmoji?: (id: string) => ServerEmoji | undefined,
    authToken?: string | null,
    /** True while this channel's server emoji LIST is still loading. An
     *  unresolved token during this window means "don't know yet," not
     *  "doesn't exist" — shows a pulsing placeholder instead of jumping
     *  straight to the literal `:name:` fallback, which used to flash for
     *  every custom emoji on first paint before the list arrived. */
    emojisLoading?: boolean,
    /** True when this channel has no server to check custom-emoji tokens
     *  against (DMs/groups — see ChatPane's `emojiServerId`). Softens the
     *  "unavailable" wording since "no longer available" would assert a
     *  deletion this function can't actually confirm there. */
    noServerContext?: boolean,
    /** Whether a `user`-kind mention's id is a real, currently-resolvable
     *  person (e.g. present in ChatPane's `userIdToUsername`) — gates
     *  clickability. Undefined/omitted → nothing is clickable. `@everyone`
     *  / `@here` / role mentions never consult this; they are never people. */
    isUserKnown?: (userId: string) => boolean,
    /** Fires when a clickable user mention is activated (click, or Enter/
     *  Space while focused). Caller is responsible for opening the profile
     *  (and for `e.stopPropagation()` if it needs that — this function
     *  already stops propagation on the pill itself before calling this). */
    onMentionClick?: (userId: string, e: React.MouseEvent | React.KeyboardEvent) => void,
    /** `#channel` links (utils/channelRefs.ts): where each ref's `#name` sits
     *  in `text`, and how to draw one. Server channels only; omitted = the
     *  `#name` text renders as plain text, exactly as an old client shows it. */
    channelLinks?: { spans: ChannelRefSpan[]; renderRef: (ref: ChannelRef, key: string) => React.ReactNode },
): React.ReactNode[] {
    // Split on mention tokens first, then process each segment further for URLs
    const parts: React.ReactNode[] = [];
    let lastIndex = 0;
    // Linear scanner, not the regex: sender-chosen text (utils/mentionTokens.ts).
    const tokenRe = mentionTokenMatcher();
    let m: MentionTokenMatch | null;
    let segIdx = 0;
    // Plain text between tokens: channel links first (only a span lying wholly
    // inside the segment), then URLs / emoji in what remains.
    const pushPlain = (from: number, to: number) => {
        for (const seg of segmentByChannelSpans(from, to, channelLinks?.spans ?? [])) {
            if (seg.kind === 'ref') parts.push(channelLinks!.renderRef(seg.span.ref, `chref-${seg.span.start}`));
            // Each run restarts renderTextWithLinks' own key counters (`link-<i>`,
            // `seg-<n>`), so spreading runs into one flat array repeated keys within a
            // long message (React warns, and a re-render can drop or duplicate
            // children). One keyed Fragment per run keeps every key unique.
            else parts.push(<React.Fragment key={`run-${seg.from}`}>{renderTextWithLinks(text.slice(seg.from, seg.to), onInviteClick, authToken)}</React.Fragment>);
        }
    };

    while ((m = tokenRe.exec(text)) !== null) {
        // Text before this mention — process for URLs/emojis
        if (m.index > lastIndex) {
            pushPlain(lastIndex, m.index);
        }
        const parsed = parseMentionToken(m[0]);
        if (parsed && parsed.kind === 'emoji' && isPersonalEmojiId(parsed.id)) {
            parts.push(
                <PersonalEmojiImage
                    key={`pemoji-${segIdx++}-${m.index}`}
                    id={parsed.id}
                    name={parsed.label}
                    noServerContext={noServerContext}
                    className="inline-block align-[-0.3em]"
                    style={{ height: '1.375em', width: '1.375em' }}
                />
            );
        } else if (parsed && parsed.kind === 'emoji') {
            const found = resolveEmoji?.(parsed.id ?? '');
            const state = resolveEmojiGlyphState(found, emojisLoading, parsed?.id ?? undefined);
            parts.push(
                state === 'resolved' ? (
                    <EmojiImage
                        key={`emoji-${segIdx++}-${m.index}`}
                        name={found!.name}
                        serverId={found!.server_id}
                        attachmentId={found!.attachment_id}
                        keyB64={found!.key_b64}
                        nonceB64={found!.nonce_b64}
                        token={authToken ?? null}
                        className="inline-block align-[-0.3em]"
                        style={{ height: '1.375em', width: '1.375em' }}
                        saveable
                    />
                ) : state === 'loading' ? (
                    // The list hasn't loaded yet — don't know if this
                    // resolves or not. Pulsing placeholder instead of
                    // jumping straight to the "unavailable" glyph below, which
                    // used to flash on every custom emoji at first paint.
                    <EmojiPlaceholder
                        key={`emoji-loading-${segIdx++}-${m.index}`}
                        className="inline-block align-[-0.3em]"
                        style={{ height: '1.375em', width: '1.375em' }}
                    />
                ) : (
                    // List HAS loaded and this id genuinely isn't in it —
                    // deleted emoji, or a token from a server this viewer
                    // isn't in. The encrypted text is immutable, so old
                    // messages keep the token forever. Small hoverable
                    // placeholder instead of the raw ":name:" text — see
                    // MissingEmojiPlaceholder.
                    <MissingEmojiPlaceholder
                        key={`emoji-fallback-${segIdx++}-${m.index}`}
                        label={parsed.label}
                        noServerContext={noServerContext}
                        className="inline-block align-[-0.3em]"
                        style={{ height: '1.375em', width: '1.375em' }}
                    />
                )
            );
        } else if (parsed) {
            const isSelf = parsed.kind === 'user' && parsed.id === myUserId;
            const isSpecial = parsed.kind === 'everyone' || parsed.kind === 'here';
            const roleColor = parsed.kind === 'role' && memberRoleColors?.[parsed.id ?? ''];
            // Only a real, currently-resolvable user mention is clickable —
            // never @everyone/@here (not people) and never a user id we
            // can't actually resolve (unknown / departed — nothing to open).
            const clickable = parsed.kind === 'user' && !!parsed.id
                && !!isUserKnown?.(parsed.id) && !!onMentionClick;
            // Pill style
            let pillClass = '';
            let pillStyle: React.CSSProperties = {};
            if (isSelf) {
                // Own mention — amber highlight
                pillClass = 'bg-cl-glow/25 text-cl-glow-text hover:bg-cl-glow/35';
            } else if (isSpecial) {
                pillClass = 'bg-cl-lume/20 text-cl-lume-text hover:bg-cl-lume/30';
            } else if (roleColor) {
                pillStyle = { background: `${roleColor}33`, color: readableNameColor(roleColor) ?? roleColor };
                pillClass = 'hover:opacity-90';
            } else {
                pillClass = 'bg-cl-lume/15 text-cl-lume-text/90 hover:bg-cl-lume/25';
            }
            const activate = (e: React.MouseEvent | React.KeyboardEvent) => {
                e.stopPropagation();
                onMentionClick!(parsed.id!, e);
            };
            parts.push(
                <span
                    key={`mention-${segIdx++}-${m.index}`}
                    data-mention=""
                    className={`inline-flex items-center rounded px-1 py-0.5 text-[0.9em] font-semibold transition-colors select-none ${clickable ? 'cursor-pointer hover:underline' : 'cursor-default'} ${pillClass}`}
                    style={pillStyle}
                    {...(clickable ? {
                        role: 'button' as const,
                        tabIndex: 0,
                        'aria-label': `View ${parsed.label}'s profile`,
                        onClick: activate,
                        onKeyDown: (e: React.KeyboardEvent) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                activate(e);
                            }
                        },
                    } : {})}
                >
                    @{parsed.label}
                </span>
            );
        } else {
            // Unrecognised token — render as plain text
            parts.push(<span key={`raw-${segIdx++}`}>{m[0]}</span>);
        }
        lastIndex = m.index + m[0].length;
    }

    // Remaining text after last mention
    if (lastIndex < text.length) {
        pushPlain(lastIndex, text.length);
    }

    return parts;
}

/**
 * Renders an emoji-only message (native glyphs and/or custom-emoji tokens,
 * per isEmojiOnly above) for the jumbo size treatment. Deliberately NOT
 * `renderTextWithMentions` at a bigger font-size: that path wraps every
 * native emoji at a fixed 1.375em (renderSegmentWithEmojis) — stacked on top
 * of an already-huge jumbo container font-size, custom tokens sized to match
 * would read as visibly bigger than the native glyphs sitting right next to
 * them. Here, native glyphs pass through as plain text (inheriting the
 * container's font-size directly, exactly like the pre-custom-emoji jumbo
 * path always has) and only custom tokens get an explicit `1em` image —
 * matched to that same inherited size, not a fixed em-multiple of it.
 */
function renderJumboContent(
    text: string,
    resolveEmoji: ((id: string) => ServerEmoji | undefined) | undefined,
    authToken: string | null,
    /** See renderTextWithMentions's own param of the same name. */
    emojisLoading?: boolean,
    /** See renderTextWithMentions's own param of the same name. */
    noServerContext?: boolean,
): React.ReactNode[] {
    const parts: React.ReactNode[] = [];
    let lastIndex = 0;
    const re = mentionTokenMatcher('emoji');
    let m: MentionTokenMatch | null;
    let i = 0;
    while ((m = re.exec(text)) !== null) {
        if (m.index > lastIndex) parts.push(text.slice(lastIndex, m.index));
        const parsed = parseMentionToken(m[0]);
        if (parsed?.kind === 'emoji' && isPersonalEmojiId(parsed.id)) {
            parts.push(
                <PersonalEmojiImage
                    key={`jumbo-pemoji-${i++}`}
                    id={parsed.id}
                    name={parsed.label}
                    noServerContext={noServerContext}
                    className="inline-block align-[-0.15em]"
                    style={{ height: '1em', width: '1em' }}
                />
            );
            lastIndex = m.index + m[0].length;
            continue;
        }
        const found = parsed?.kind === 'emoji' ? resolveEmoji?.(parsed.id ?? '') : undefined;
        const state = resolveEmojiGlyphState(found, emojisLoading, parsed?.id ?? undefined);
        parts.push(
            state === 'resolved' ? (
                <EmojiImage
                    key={`jumbo-emoji-${i++}`}
                    name={found!.name}
                    serverId={found!.server_id}
                    attachmentId={found!.attachment_id}
                    keyB64={found!.key_b64}
                    nonceB64={found!.nonce_b64}
                    token={authToken}
                    className="inline-block align-[-0.15em]"
                    style={{ height: '1em', width: '1em' }}
                    saveable
                />
            ) : state === 'loading' ? (
                <EmojiPlaceholder
                    key={`jumbo-emoji-loading-${i++}`}
                    className="inline-block align-[-0.15em]"
                    style={{ height: '1em', width: '1em' }}
                />
            ) : (
                // Sized in `em`, exactly like the resolved and loading
                // branches above, so it takes the same box a real emoji
                // would have taken at this jumbo tier. An earlier version
                // pinned this to 20px out of a fear of reproducing the
                // original bug — but that bug was the raw ":name:" TEXT
                // inheriting the jumbo font-size, which made a long
                // shortcode sprawl across the message. A square 1em glyph
                // has no such failure mode: it is the emoji's own footprint,
                // which is the whole point of a placeholder. Pinning it left
                // a conspicuously tiny icon where a large emoji belonged.
                <MissingEmojiPlaceholder
                    key={`jumbo-emoji-fallback-${i++}`}
                    label={parsed?.label ?? '?'}
                    noServerContext={noServerContext}
                    className="inline-block align-[-0.15em]"
                    style={{ height: '1em', width: '1em' }}
                />
            )
        );
        lastIndex = m.index + m[0].length;
    }
    if (lastIndex < text.length) parts.push(text.slice(lastIndex));
    return parts;
}

// messageTextMentionsUser / messageTextMentionsRole now live in
// ../utils/mentionTokens (pure, so the channel mention path is testable).
// Re-exported for existing importers.
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export { messageTextMentionsUser, messageTextMentionsRole };

// extractMentionsFromText now lives in ../utils/mentionTokens, next to the parser it walks.

/** Stable default for `historyGaps` (DMs/groups have none). */
const NO_HISTORY_GAPS: HistoryGap[] = [];
/** Wall clock for the feed's scroll bookkeeping. Only ever called from event
 *  handlers, effects and ResizeObserver callbacks, never while rendering. */
const feedNow = (): number => Date.now();
const NO_KEY_RUNS: ReadonlyMap<string, number> = new Map();

interface ChatPaneProps {
    /** Server channels only: the holes in the loaded history, placed against
     *  `messages` (utils/channelHistoryCoverage.ts). The one above the first
     *  row is "load older history"; others sit between rows (after a jump,
     *  around a server-saved message, between a stale cache and the newest
     *  page). Each is filled a page (100) at a time as it scrolls into view. */
    historyGaps?: HistoryGap[];
    /** Server channels only: the channel's first message is loaded — nothing
     *  older exists. Lives in Dashboard (it never remounts; this pane does on
     *  every conversation switch). */
    historyStart?: boolean;
    /** Server channels only: fill one gap a page at a time from the side the
     *  reader is approaching it (`before` = scrolling up, `after` = scrolling
     *  down after a jump). `progressed: false` = it failed / could not move,
     *  so the pane stops auto-retrying it until the reader clicks. */
    onFillHistoryGap?: (channelId: string, gap: HistoryGap, direction: 'before' | 'after') => Promise<{ shown: number; progressed: boolean }>;
    /** Server channels only: load the page around a message that isn't loaded
     *  (jump to a reply / pin / search hit). Resolves false if it can't be. */
    onLoadMessageContext?: (channelId: string, messageId: string) => Promise<boolean>;
    /** Server channels only: the reply the user picked, held by Dashboard so it FOLLOWS them into other channels of the
     *  same server (cross-channel replies, utils/crossChannelReply.ts). Absent = the pane keeps its own reply state
     *  (DMs, harnesses), exactly as before. */
    pendingReply?: PendingReply | null;
    onPendingReplyChange?: (reply: PendingReply | null) => void;
    /** Server channels only: resolve / open the originals of cross-channel replies (hooks/useCrossChannelReplies.ts). */
    crossReplies?: CrossReplyApi;
    /** Server channels only: a jump Dashboard queued for when this channel opens (the click on a cross-channel quote).
     *  Consumed once (by `seq`); the page around the message is loaded first, then the row is centred and flashed. */
    pendingJump?: { channelId: string; messageId: string; seq: number } | null;
    onPendingJumpConsumed?: (seq: number) => void;
    bundleReady?: boolean;
    /** `botApp` set = a DM with a bot (utils/apps/appDmChat.ts): an ordinary DM without calls, sent through the bot store. */
    activeChat: { id: string, title?: string, type?: string, other_user_id?: string, avatar_url?: string, botApp?: BotDmApp };
    /** C2: contact userIds whose identity key changed since first-seen (unacknowledged). */
    keyChangedSenders?: Set<string>;
    /** F1: the specific reason each flagged contact is flagged. A superset of
     *  `keyChangedSenders` (which is now just its key set) — 'key_changed' is
     *  one of several verdicts, and the banner must say which, because
     *  "they reinstalled" and "this key is not published by their account at
     *  all" call for very different reactions from the user. */
    senderWarnings?: Record<string, SenderVerdict>;
    /** C2: called when the user resolves a key change (verify/acknowledge) for a contact. */
    onKeyChangeResolved?: (userId: string) => void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    messages: any[];
    /** Server channels only: true while `messages`' catch-up fetch for the
     *  currently active channel hasn't resolved even once yet. Without this,
     *  switching to a channel whose local cache is empty (or hasn't loaded)
     *  briefly renders the "end-to-end encrypted, no history" empty state
     *  before the real messages arrive — membersFetching/chatLoading below
     *  don't cover this (membersFetching only gates the FIRST channel opened
     *  per server; every later switch within that server skips it). */
    messagesFetching?: boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    onMessageSent: (msg: any) => void;
    onAddToGroup?: () => void;
    /** Fixed set (harnesses). In the app pass `typingKey` instead so the indicator subscribes itself. */
    typingUsers?: Set<string>;
    /** Conversation/channel id whose typers the indicator shows (live store). */
    typingKey?: string;
    /** Conversation/channel id whose read receipts to show (live store). */
    receiptsKey?: string;
    sendTypingEvent: (event: 'typing:start' | 'typing:stop', cid: string) => void;
    activeCall: { id: string, conversation_id?: string, livekit_url: string, livekit_token: string, e2ee_key_b64: string, videoByDefault?: boolean, mode?: 'p2p' | 'sfu', isInitiator?: boolean } | null;
    onCallChange: (callData: { id: string, conversation_id?: string, livekit_url: string, livekit_token: string, e2ee_key_b64: string, videoByDefault?: boolean, mode?: 'p2p' | 'sfu', isInitiator?: boolean } | null) => void;
    /** F11: the call key Dashboard's store ACCEPTED for (conversation, call),
     *  or ''. Never read a key out of a stored `call_key` message instead —
     *  those rows are kept whether or not the key passed the sender checks. */
    getCallKey?: (conversationId: string, callId: string) => string;
    /** Fired with `true` the instant the user clicks "Call", BEFORE the
     *  start-call API round-trip. Lets Dashboard fire its panel-fade
     *  transition immediately so the user gets visual feedback rather
     *  than waiting ~1-2 s for the API. Fired with `false` on error. */
    onStartingCallChange?: (starting: boolean) => void;
    chatSearch?: string;
    friendRemovedEvent?: { removed_by: string, other_user_id: string } | null;
    onCloseChatRequest?: () => void;
    /** Current notification preference for this conversation. Defaults to 'all'. */
    notifPref?: 'all' | 'mentions' | 'none';
    /** Set a specific notification mode (replaces the old binary mute toggle). */
    onSetNotifMode?: (mode: 'all' | 'mentions' | 'none') => void;
    retention: RetentionHook;
    friendStatuses?: Record<string, FriendStatusEntry>;
    /** Pinned message IDs. DMs: the local-bookmark pin list. Channels: the
     *  shared, server-backed pinned list (every entry is also in
     *  serverSavedIds — pinning always server-saves). */
    pinnedMsgIds: string[];
    onPinMessage: (msgId: string) => void;
    onUnpinMessage: (msgId: string) => void;
    /** Server-SAVED message IDs (channel messages only) — pinned or not.
     *  Drives the amber "Saved to server" icon and suppresses the local
     *  expiry countdown. A superset of pinnedMsgIds in a channel. Not
     *  present for DMs. */
    serverSavedIds?: string[];
    /** "Save to server" / "Remove from server" (channel only, SAVE_MESSAGES).
     *  Absent for DMs, which have no server to save to. */
    onServerSaveMessage?: (msgId: string) => void;
    onServerUnsaveMessage?: (msgId: string) => void;
    pinnedSidebarExpanded: boolean;
    onTogglePinnedSidebar: () => void;
    /** Server channels whose right panel can collapse (collapsible panel, owner
     *  2026-12-12/13): the header's quiet collapse / expand toggle. Absent while
     *  a call needs the panel. */
    rightPanelToggle?: { open: boolean; onToggle: () => void };
    /** The right panel is collapsed (strip or hidden), so its search bar is
     *  gone: the header shows a Search button with a drop-down instead. */
    headerSearch?: boolean;
    onOpenPinnedCallOverlay: () => void;
    pinnedSearchQuery: string;
    /** Dashboard provides this ref so it can call jumpToMessage from the call overlay. */
    jumpToMessageRef?: React.MutableRefObject<((id: string) => void) | null>;
    /** Dashboard provides this ref so the channel search bars can pull older history into the loaded set. */
    searchOlderRef?: React.MutableRefObject<(() => Promise<'loaded' | 'none'>) | null>;
    /** Clears the "Search in chat" filter (a click on a filtered result leaves the filter and jumps to it). */
    onClearChatSearch?: () => void;
    /** Opens the profile modal for the given user id. */
    onOpenProfile?: (userId: string) => void;
    /** Forwarded from useRealtime via Dashboard. When a peer changes their
     *  avatar, the message-bubble author avatars (read from a deviceToAvatar /
     *  userIdToAvatar map populated once at chat load) and any other in-pane
     *  surfaces invalidate via this signal. */
    avatarUpdatedEvent?: { user_id: string; avatar_url: string } | null;
    /**
     * When set, ChatPane is rendering a server text channel instead of a DM/group.
     * The send path uses Sender Keys (channel key encryption) instead of ECIES
     * per-recipient envelopes. Call/pin/edit/delete controls are hidden for channels.
     */
    activeChannel?: {
        channel_id: string;
        name: string;
        topic: string | null;
        /** Optional emoji prefix shown in front of the channel name (legacy). */
        icon_emoji?: string | null;
        /** Lucide-icon identifier, preferred over icon_emoji when set. */
        icon_name?: string | null;
        server_id: string;
        /** Server-resolved per-channel permissions decimal-stringified BigInt,
         *  flowed through from the channel list. Used by ChatPane to compute
         *  canManageMessages / canEmbed / canMention via the channelPermissions prop. */
        my_permissions?: string;
        /** 'restricted' when some members can't see it (useServers ChannelInfo). */
        view_scope?: 'all' | 'restricted';
        /** Seconds between one member's messages (0 / absent = off). Server-enforced. */
        slowmode_seconds?: number;
        /** Age-restricted (NSFW) channel. */
        age_restricted?: boolean;
        kind?: string;
        /** An app channel's chat: what its maker gave it (contract §2.1). */
        miniapp_chat?: Miniapps.AppChat;
    } | null;
    /** Fires (via useRealtime → Dashboard) when a moderator adds, renames, or
     *  deletes one of this channel's server's custom emojis. Refetches
     *  useServerEmojis when it matches this channel's own server_id, so an
     *  edit made by someone else shows up while this chat stays mounted —
     *  see docs/custom-emoji-design.md's "Open follow-up" section, which this
     *  closes. */
    emojisChangedEvent?: { server_id: string; ts: number } | null;
    /** Server channels only: the active server's channel list as the sidebar
     *  has it (already VIEW_CHANNEL-filtered by the API), or undefined while it
     *  has not loaded. Feeds the `#channel` picker and resolves `#channel`
     *  links by id (utils/channelRefs.ts). */
    serverChannels?: LinkableChannel[];
    /** Server channels only: the active server's categories (picker labels). */
    serverCategories?: LinkableCategory[];
    /** Server channels only: a `#channel` link was activated. Opens a text
     *  channel / reveals a Calls channel (never joins a call). */
    onNavigateToChannel?: (channelId: string) => void;
    /** Called after a channel message is successfully sent (optimistic append). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    onChannelMessageSent?: (msg: any) => void;
    /** Instant send: update the marker on a message already shown (sending →
     *  delivered / failed). See utils/pendingSend.ts. */
    onPatchSentMessage?: (kind: 'dm' | 'channel', conversationId: string, clientMsgId: string, patch: SendPatch) => void;
    /** A conversation's rows as the app holds them NOW, even after this pane has unmounted (late link previews). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- message rows are untyped REST/WS payloads (tracked typing debt)
    readThread: (kind: 'dm' | 'channel', conversationId: string) => any[];
    /** userId → hex role colour; when set, sender names are tinted by their top role. */
    memberRoleColors?: Record<string, string | null>;
    /** userId → server nickname; when set, server channel messages show the
     *  member's nickname instead of their account username. */
    serverMemberNicknames?: Record<string, string>;
    /**
     * Per-server retention overrides for the active channel. When set, the
     * expiry indicator on channel messages uses these values instead of the
     * user's global policy. Supplied by Dashboard from the per-server settings
     * stored in localStorage by ServerMemberOptionsModal.
     */
    channelMessageRetention?: MessageRetention;
    channelAttachmentRetention?: AttachmentRetention;
    /** Conversation type for the chat being rendered. Used as the type-specific
     *  retention fallback when no per-X override prop is provided — guarantees the
     *  badge calculator agrees with the Dashboard sweep. */
    convType?: 'dm' | 'group' | 'server';
    /** Current user's server list — used by ServerInviteEmbed to detect membership. */
    servers?: import('../hooks/useServers').ServerInfo[];
    /** Called when the user joins (or wants to navigate to) a server from an invite embed. */
    onInviteJoin?: (serverId: string, serverName: string) => void;
    /** Called when the user clicks an invite URL inside a text message — shows the
     *  invite preview / join modal.  If omitted, the URL opens in the system browser. */
    onInviteCodeClick?: (code: string) => void;
    /** Fully-resolved per-channel permission bitfield for the current user.
     *  Provided by Dashboard from the channel list's my_permissions field.
     *  Undefined for DMs and group chats — no server permission gating applies there. */
    channelPermissions?: bigint;
    /** True while this server channel's Sender Key hasn't arrived on this
     *  device yet (Dashboard's awaiting-keys gate). Disables the composer with
     *  a "waiting for keys" placeholder instead of letting sends fail. */
    channelKeyMissing?: boolean;
    /** Phase 4c: true when pullChannelKeys gave up installing this channel's
     *  key after repeated failures and is in its cool-off window before
     *  trying a fresh request — distinct from the plain "still waiting on
     *  the first delivery" state channelKeyMissing alone represents. */
    channelKeyCoolingOff?: boolean;
    /** Fired when a send fails specifically because the local device has no
     *  Sender Key for this channel yet (e2ee-engine's "No channel key"
     *  error) — lets the caller file a key request instead of only showing
     *  a toast that clears itself with nothing having asked for the key. */
    onChannelKeyMissing?: (serverId: string, channelId: string) => void;
    /** "Ask again" on the key-wait fallback banner: file a fresh key request
     *  for this channel and pull whatever is waiting. */
    onRetryChannelKeys?: (serverId: string, channelId: string) => void;
    /** Per-userId read_at timestamp for this conversation (DM only). */
    readReceipts?: Record<string, number>;
    /** Sends a message:read WS event when enabled. */
    sendReadReceipt?: (conversation_id: string, message_id: string, opts?: { selfOnly?: boolean }) => void;
    /** Privacy setting: show/hide read receipts. */
    showReadReceipts?: boolean;
    /** Current user's own UUID — required to look up verification state per contact. */
    myUserId?: string;
    /** Opens the report flow for a specific message's sender, with the
     *  message's own (client-decrypted) text pre-filled as evidence —
     *  the "Report Message" context-menu action. Omitted → that action
     *  is hidden (e.g. no report affordance wired up for this surface yet). */
    onReport?: (userId: string, username: string, snippet?: string, message?: ReportedMessageRef) => void;
}

/**
 * Attachments above this size decrypt automatically on first view only, then
 * require an explicit tap on revisit (decrypting a 2 GB blob on every scroll-by
 * is not free).
 *
 * Module scope because two places need it: the auto-decrypt effect, and
 * retryDecrypt(). It used to be declared inside the effect, so retryDecrypt's
 * reference resolved to nothing and retrying a failed decrypt threw a
 * ReferenceError instead of retrying — reported all along as TS2304
 * "Cannot find name 'LARGE_FILE_BYTES'".
 */
const LARGE_FILE_BYTES = 50 * 1024 * 1024;
/** The bits of an attachment message's content the media caches key on. */
type AttachmentRef = { type?: string; attachment_id?: string };
// Auto-decrypt concurrency. Opening a chat used to start a download + decrypt
// for EVERY attachment in it at once (and again, in parallel, for each chat
// flicked past on the way). Four at a time keeps the network busy while the
// newest — the ones on screen — finish first.
const attachmentDecryptSlots = new PrioritySemaphore(4);

/**
 * Quick-reaction row shown at the top of the message context menu. Fixed set,
 * not a real "recent/frequent" ranking — this app doesn't track per-user
 * emoji usage anywhere yet, so building a live-ranked row here would be a new
 * feature, not a wiring-up of an existing one. These four are a reasonable,
 * static stand-in for "recent/frequent"; "more…" opens the full picker
 * (custom server emoji included) for anything else.
 */
const QUICK_REACTION_EMOJIS = ['👍', '❤️', '😂', '🎉'];

const NOOP_TYPING: (event: 'typing:start' | 'typing:stop', cid: string) => void = () => {};

/** A reply whose original is in the channel it was posted in (or not a reply at all): today's quote. */
const SAME_CHANNEL_REPLY = { kind: 'same' } as const;

const NO_RECEIPTS: Record<string, number> = Object.freeze({}) as Record<string, number>;
const NO_TYPERS: ReadonlySet<string> = new Set<string>();

/** "X is typing…" line. Subscribes to its own conversation's typers so a typing
 *  change re-renders this line, not ChatPane or Dashboard (audit 2026-12-18 #4). */
const TypingLine: React.FC<{
    typingKey?: string;
    fixed?: ReadonlySet<string>;
    userIdToUsername: Record<string, string>;
    roomOthers: number | undefined;
}> = React.memo(({ typingKey, fixed, userIdToUsername, roomOthers }) => {
    const live = useTypingUsers(typingKey);
    const typingUsers = typingKey ? live : (fixed ?? NO_TYPERS);
    if (typingUsers.size === 0) return <div className="h-4" />;
    return (
        <div className="text-[12px] text-cl-muted mb-2 italic pl-4 font-medium h-4 truncate">
            {typingLabel(Array.from(typingUsers).map(uid => userIdToUsername[uid] ?? 'Someone'), roomOthers)}
        </div>
    );
});

function describeAttachmentFailure(err: unknown): { code: string; message: string } {
    if (err instanceof AttachmentDownloadError) return { code: err.code, message: describeDownloadError(err) };
    if (err instanceof AttachmentOpenError) return { code: err.reason, message: describeOpenError(err) };
    return { code: 'decrypt_failed', message: i18n.t('Decryption failed') };
}

const ChatPane: React.FC<ChatPaneProps> = ({ bundleReady = false, activeChat, keyChangedSenders, senderWarnings = {}, onKeyChangeResolved, messages, messagesFetching = false, onMessageSent, onAddToGroup, typingUsers: typingUsersProp, typingKey, receiptsKey, sendTypingEvent: sendTypingEventProp, activeCall, onCallChange, getCallKey, onStartingCallChange, chatSearch = '', friendRemovedEvent, onCloseChatRequest, notifPref = 'all', onSetNotifMode, retention, friendStatuses, pinnedMsgIds, onPinMessage, onUnpinMessage, serverSavedIds = [], onServerSaveMessage, onServerUnsaveMessage, pinnedSidebarExpanded, onTogglePinnedSidebar, rightPanelToggle, headerSearch = false, onOpenPinnedCallOverlay, pinnedSearchQuery, jumpToMessageRef, searchOlderRef, onClearChatSearch, onOpenProfile, avatarUpdatedEvent, activeChannel = null, emojisChangedEvent, serverChannels, serverCategories, onNavigateToChannel, onChannelMessageSent, onPatchSentMessage, readThread, memberRoleColors, serverMemberNicknames, channelMessageRetention, channelAttachmentRetention, convType, servers = [], onInviteJoin, onInviteCodeClick, channelPermissions: channelPermissionsProp, channelKeyMissing = false, channelKeyCoolingOff = false, onChannelKeyMissing, onRetryChannelKeys, historyGaps = NO_HISTORY_GAPS, historyStart = false, onFillHistoryGap, onLoadMessageContext, pendingReply, onPendingReplyChange, crossReplies, pendingJump, onPendingJumpConsumed, readReceipts: readReceiptsProp, sendReadReceipt, showReadReceipts = true, myUserId = '', onReport }) => {
    // Timestamps are formatted on render: re-render them when the Time format setting changes.
    useTimeFormatRevision();
    const { token, deviceId, user, userId: authUserId } = useAuth();
    const chatMute = useChannelMutes();
    const openProfileCtx = useOpenProfile();
    const rolePicker = useRolePicker();
    const moderationMenu = useModerationMenu();
    /** In a server channel, profiles open with the server attached so the card
     *  shows the member's roles (and, for managers, the "+" role button). */
    const serverProfileCtx = activeChannel
        ? { roleIds: [] as string[], roles: [] as Array<{ role_id: string; name: string; color: number }>, serverId: activeChannel.server_id }
        : undefined;
    const toast = useToast();
    // Apps that take a message (contract §40): the "Apps" row of a server channel message's menu.
    const [appsForMessage, keepForApps, appsLater] = useAppsForMessage(token, activeChannel);
    // One playing link embed (YouTube / inline video) per chat view (components/embeds/embedPlayback).
    const embedPlaybackScope = useMemo(() => new PlaybackScope(), []);
    // "Message yourself": a one-member DM. Derived from the chat's own shape
    // (`other_user_id` is YOUR id) so it holds for every way the chat can be
    // opened. `affordances` is the single list of what such a chat does not do.
    const isSelfChat = isSelfDm(activeChat, myUserId || user?.user_id);
    const botDm = activeChat?.botApp ?? null;
    const affordances = chatAffordances(isSelfChat, !!botDm);
    // Nobody else is there to see you type: the event is never emitted.
    const sendTypingEvent = affordances.typingIndicators ? sendTypingEventProp : NOOP_TYPING;
    // Free tier caps uploads at 100 MB (paid/trial = 2 GB). Server enforces it
    // on initiate; this is the friendly pre-upload check + upgrade nudge.
    const { maxUploadBytes, isFreeTier, promptUpgrade } = useSubscription();
    // Copies of expiring linked media (utils/linkEmbeds/mediaCopy.ts) never exceed the account's per-file limit.
    useEffect(() => { setMediaCopyUploadLimit(maxUploadBytes); }, [maxUploadBytes]);

    // ── Pinned messages panel: keep mounted through its exit animation ────────
    // `pinnedSidebarExpanded` flips false the instant the user toggles the
    // panel closed, and the portal below used to stop rendering
    // PinnedMessagesPanel that same render — the content vanished instantly
    // while the host shell (Dashboard.tsx's DM panel / ServerContextPanel.tsx)
    // spent the next 220ms animating its own height/opacity collapse around
    // an already-empty box. `pinnedPanelMounted` lags the close by
    // PINNED_PANEL_EXIT_MS (see useKeepMountedForExit.test.ts for the state
    // machine's own coverage) so `.pinned-panel-exit` (index.css) has time to
    // play, and is kept shorter than that 220ms host collapse so the content
    // is always gone before the host unmounts the portal root out from under
    // it. A re-open within the grace window just cancels the pending timer —
    // no ghost, nothing left stuck, immediate re-open.
    const PINNED_PANEL_EXIT_MS = 200;
    const pinnedPanelMounted = useKeepMountedForExit(pinnedSidebarExpanded, PINNED_PANEL_EXIT_MS);
    // Snapshot of the last-rendered-open <PinnedMessagesPanel> element.
    // Refreshed every render while open; left untouched once closing starts,
    // so the frozen element (same messages/searchQuery/scroll-bearing DOM
    // node) is what fades out — the exit animation must not visibly disturb
    // scroll position or an in-progress search by snapping to whatever the
    // live props become post-close (e.g. Dashboard.tsx clears
    // pinnedSearchQuery back to '' the moment pinnedSidebarExpanded is false).
    const pinnedPanelElementRef = useRef<React.ReactElement<React.ComponentProps<typeof PinnedMessagesPanel>> | null>(null);

    // ── Per-channel effective retention helpers ───────────────────────────────
    // When a per-server retention override is set (channelMessageRetention /
    // channelAttachmentRetention props), use that instead of the global policy
    // for all expiry calculations and "saved" state in this channel.
    const getEffectiveMsgExpiryAt = (id: string, sentAtMs: number, mediaWindow = false): number | null => {
        // Explicit save always wins.
        if (retention.policy.savedMessageIds.includes(id)) return null;
        // KLIPY GIFs age with the ATTACHMENT window (saved state stays per message id).
        if (mediaWindow) return getEffectiveMediaMsgExpiryAt(id, sentAtMs);
        // Resolution chain: per-X override > per-type default (dm/group/server) > global.
        // The per-type default fallback keeps the badge calculator in sync with the
        // Dashboard sweep, which uses the same chain.
        const typeDefault: MessageRetention = convType
            ? getEffectiveMessageRetention(retention.policy, convType)
            : retention.policy.messageRetention;
        const effRetention: MessageRetention = channelMessageRetention ?? typeDefault;
        // Explicit unsave: grace period anchored to unsave time, with natural window applied.
        if (retention.policy.unsavedMessageIds.includes(id)) {
            const unsavedAt   = retention.policy.unsavedMessageTimestamps?.[id] ?? sentAtMs;
            const graceExpiry = unsavedAt + UNSAVE_EXPIRY_MS;
            const retMs       = messageRetentionMs(effRetention);
            if (retMs === Number.POSITIVE_INFINITY) return graceExpiry;
            return Math.max(sentAtMs + retMs, graceExpiry);
        }
        if (effRetention === 'never') return null;
        return sentAtMs + messageRetentionMs(effRetention);
    };
    const getEffectiveMediaMsgExpiryAt = (id: string, sentAtMs: number): number | null => {
        const typeDefault: AttachmentRetention = convType
            ? getEffectiveAttachmentRetention(retention.policy, convType)
            : retention.policy.attachmentRetention;
        const effRetention: AttachmentRetention = channelAttachmentRetention ?? typeDefault;
        if (retention.policy.unsavedMessageIds.includes(id)) {
            const unsavedAt   = retention.policy.unsavedMessageTimestamps?.[id] ?? sentAtMs;
            const graceExpiry = unsavedAt + UNSAVE_EXPIRY_MS;
            const retMs       = attachmentRetentionMs(effRetention);
            if (retMs === Number.POSITIVE_INFINITY) return graceExpiry;
            return Math.max(sentAtMs + retMs, graceExpiry);
        }
        if (effRetention === 'never') return null;
        return sentAtMs + attachmentRetentionMs(effRetention);
    };
    const getEffectiveAttachExpiryAt = (attId: string, sentAtMs: number): number | null => {
        if (retention.policy.savedAttachmentIds.includes(attId)) return null;
        const typeDefault: AttachmentRetention = convType
            ? getEffectiveAttachmentRetention(retention.policy, convType)
            : retention.policy.attachmentRetention;
        const effRetention: AttachmentRetention = channelAttachmentRetention ?? typeDefault;
        if (retention.policy.unsavedAttachmentIds.includes(attId)) {
            const unsavedAt   = retention.policy.unsavedAttachmentTimestamps?.[attId] ?? sentAtMs;
            const graceExpiry = unsavedAt + UNSAVE_EXPIRY_MS;
            const retMs       = attachmentRetentionMs(effRetention);
            if (retMs === Number.POSITIVE_INFINITY) return graceExpiry;
            return Math.max(sentAtMs + retMs, graceExpiry);
        }
        if (effRetention === 'never') return null;
        return sentAtMs + attachmentRetentionMs(effRetention);
    };
    /** True when a message is considered "saved" under the effective policy.
     *  An explicit per-channel finite retention means messages are NOT saved
     *  by default — they will expire — even if the global policy is 'never'. */
    const isEffectiveMsgSaved = (id: string, mediaWindow = false): boolean => {
        if (retention.policy.unsavedMessageIds.includes(id)) return false;
        if (retention.policy.savedMessageIds.includes(id)) return true;
        // A KLIPY GIF is "kept by default" only when the ATTACHMENT window is Forever.
        if (mediaWindow) return resolveChatAttachmentRetention(retention.policy, convType, channelAttachmentRetention) === 'never';
        const effRetention: MessageRetention = resolveChatMessageRetention(retention.policy, convType, channelMessageRetention);
        return effRetention === 'never';
    };
    const isEffectiveAttachSaved = (attId: string): boolean => {
        if (retention.policy.unsavedAttachmentIds.includes(attId)) return false;
        if (retention.policy.savedAttachmentIds.includes(attId)) return true;
        const effRetention: AttachmentRetention = resolveChatAttachmentRetention(retention.policy, convType, channelAttachmentRetention);
        return effRetention === 'never';
    };

    // ── Unsent draft (utils/composerDrafts.ts) ───────────────────────────────
    // Dashboard keys this pane on the conversation, so it remounts on every
    // switch and the composer text used to die with it. The draft for THIS
    // conversation is read synchronously into the initial state — it is on the
    // first paint, not a flash later. A conversation is a DM/group (activeChat)
    // or a server channel; the two id spaces are kept apart in the key.
    const draftUserId = authUserId || user?.user_id || '';
    const draftConvKey = activeChannel
        ? draftKey('ch', activeChannel.channel_id)
        : activeChat?.id ? draftKey('dm', activeChat.id) : '';
    const [inputText, setInputText] = useState(() =>
        draftUserId && draftConvKey ? composerDrafts.get(draftUserId, draftConvKey) : '');
    /** A restored draft needs the caret at its end and the box sized to it. */
    const restoreCaretRef = useRef(inputText !== '');
    const [sending, setSending] = useState(false);

    // ── Physics / personality refs ────────────────────────────────────────────
    const sendIcoRef     = useRef<SVGSVGElement | null>(null);
    const emptySendRef = useRef(0);           // consecutive empty send attempts
    // Egg: 03:00–04:59 local the idle hint asks if you shouldn't be asleep (clock only).
    const lateNightPlaceholder = useLateNightPlaceholder();
    // The line is only ever the EMPTY composer's idle hint (never the self-chat one), so
    // "it is showing" is exactly: a late-night line exists and this isn't a self chat.
    const lateNightShowing = !!lateNightPlaceholder && !isSelfChat;
    useEffect(() => { if (lateNightShowing) recordEggFound('late-night'); }, [lateNightShowing]);
    const [loudInput,  setLoudInput]  = useState(false); // ALL CAPS detection
    const [composerFocused, setComposerFocused] = useState(false); // whole-pill focus glow

    // ── Composer touches (docs/personality.md → "Composer touches (2026-10-20)") ──
    // Big-room @everyone / @here waits for this dialog; the draft stays put.
    const [everyoneAsk, setEveryoneAsk] = useState<{ kind: 'everyone' | 'here'; count: number } | null>(null);
    // Server-asked explicit-image blur: the sender's check (see sendAttachmentInstant). `explicitView` says whether THIS channel is covered.
    const explicitView = useExplicitView();
    // Row key (`c:<client_msg_id>`, utils/messageEntrance.ts) of the one own
    // message that lands with an impact. Consumed when its entrance finishes.
    const [impactSlot] = useState(createImpactSlot);
    const composerFormRef = useRef<HTMLFormElement | null>(null);
    // Disabled-send spam: the tracker decides; this is what is on screen.
    const spamTrackerRef = useRef(createSendSpamTracker());
    const [spamReaction, setSpamReaction] = useState<{ stage: SpamStage; line: string; n: number } | null>(null);
    const spamSeqRef = useRef(0);
    const spamRoundRef = useRef(0);
    const spamTimerRef = useRef(0);
    const [sendChime, setSendChime] = useState(0);      // >0 = rings playing (key)
    const [composerRipple, setComposerRipple] = useState(0);
    const [pasteChip, setPasteChip] = useState<string | null>(null);
    // ── Formatting (utils/formatting, components/composer/FormatToolbar) ──────
    // The bar's open state lasts the session (like Slack's bar). The message
    // FONT is per message: nothing sticks after a send (owner, 2026-11-16:
    // "make it so all of them is never remembered after I send the message").
    // It lives in this pane's state only — never in a draft, in
    // secureLocalStore or anywhere else — so a conversation switch (the pane
    // remounts) starts at Default too. Text SIZE is a span style in the box
    // (owner, same day: "highlight some text make it big, and other text make
    // it small, all in one message"): it lives in the text like bold, and a
    // size armed for what you type next is dropped when the box is cleared.
    const [formatBarOpen, setFormatBarOpen] = useState(false);
    const [composerFont, setComposerFont] = useState<MessageFont | null>(null);
    /** The font in use before an edit loaded the edited message's own. */
    const preEditFontRef = useRef<MessageFont | null>(null);
    // Card style of the message being written ("Style this message"): a
    // deliberate, per-message choice that resets after the send, like the
    // font. Nothing is ever applied by default. While editing, it shows the
    // edited message's own style and is only sent if it was changed
    // (`editCardTouched`): an untouched edit keeps the original's style.
    const cardLibrary = useCardStyleLibrary(user?.user_id ?? authUserId ?? null);
    const [cardOverride, setCardOverride] = useState<ComposerCard | null>(null);
    const [editCardTouched, setEditCardTouched] = useState(false);
    const preEditCardRef = useRef<ComposerCard | null>(null);
    /** The card editor dialog: styling the message being written, or restyling a sent one. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a message row (untyped thread entry), as everywhere in this file
    const [cardDialog, setCardDialog] = useState<null | { mode: 'compose' } | { mode: 'restyle'; msg: any }>(null);
    /** What is active at the composer's caret, for the bar's pressed buttons. */
    const [composerFormats, setComposerFormats] = useState<ActiveFormats | null>(null);
    /** A Markdown- or code-looking paste awaiting "Format / Keep as plain": where it went in (plain-text offset in the box), what went in, which offer. */
    const [mdPaste, setMdPaste] = useState<{ start: number; inserted: string; source: string; offer: ComposerPastePrompt; landed?: boolean } | null>(null);
    const funTimersRef = useRef<number[]>([]);
    const arrowUpSeqRef = useRef(0);
    useEffect(() => () => {
        window.clearTimeout(spamTimerRef.current);
        funTimersRef.current.forEach(t => window.clearTimeout(t));
    }, []);
    const funLater = useCallback((fn: () => void, ms: number) => {
        funTimersRef.current.push(window.setTimeout(fn, ms));
    }, []);

    // Placeholder pool for empty send egg (3+ attempts)
    /** Staged-then-removed attachments before the paperclip shrugs. */
    const ATTACH_SHRUG_AT = 3;

    const EMPTY_SEND_POOL = [
        "the void can't receive messages",
        "there's nothing here to send",
        'words first, then send',
        'try saying something first',
    ];
    const emptySendPlaceholder = useRef(0);

    // ── The composer placeholder is ONE slot with three eggs wanting it ──────
    // (empty-send crash, write-then-erase, and anything added later). They all
    // go through here so a second egg can't stomp the first one's line
    // mid-display, and so the restore timer is never double-scheduled.
    // State-driven (see useFlashedPlaceholder): the override expires back to the
    // normal placeholder prop. It must NOT delete the DOM attribute -- React
    // never rewrites an unchanged prop, so the placeholder would stay gone.
    const [flashedPlaceholder, flashPlaceholder] = useFlashedPlaceholder();

    /** A click on the greyed-out send button (nothing to send). Counted by the
     *  spam tracker; only the 5th-in-2s click and the escalation steps after it
     *  show anything. Reads nothing but the click's time. */
    const onDisabledSendClick = () => {
        const stage = spamTrackerRef.current.click(Date.now());
        if (!stage) return;
        const n = ++spamSeqRef.current;
        if (stage === 'wobble') spamRoundRef.current += 1;   // a new streak: next line in each pool
        const pool = SEND_SPAM_LINES[stage];
        const line = pool[Math.max(0, spamRoundRef.current - 1) % pool.length];
        setSpamReaction({ stage, line, n });
        if (stage === 'keys') recordEggFound('send-spam');
        window.clearTimeout(spamTimerRef.current);
        spamTimerRef.current = window.setTimeout(
            () => setSpamReaction(null),
            stage === 'keys' ? 3400 : stage === 'sulk' ? 2600 : 1800,
        );
    };

    /** Restart a one-shot CSS animation class on an element; strips it on end. */
    const replayClass = (el: Element | null, cls: string) => {
        if (!el) return;
        el.classList.remove(cls);
        void (el as HTMLElement).offsetWidth;
        el.classList.add(cls);
        const done = (e: Event) => {
            if (e.target !== el) return;
            el.classList.remove(cls);
            el.removeEventListener('animationend', done);
        };
        el.addEventListener('animationend', done);
        // Fallback for a lost animationend (a class-strip only — harmless after unmount).
        window.setTimeout(() => el.classList.remove(cls), 1500);
    };

    /** ↑ on an empty composer, with no message of yours to edit: a shrug and a line. */
    const shrugNothingToEdit = () => {
        flashPlaceholder(i18n.tDynamic(ARROW_UP_NOTHING_LINES[arrowUpSeqRef.current++ % ARROW_UP_NOTHING_LINES.length]));
        if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            replayClass(composerFormRef.current, 'cmp-pill-shrug');
        }
    };

    /** The feed (not the window) takes a small hit as an impact lands — the
     *  scroller that holds the landing row. */
    const nudgeFeed = (row: HTMLElement) => {
        try { replayClass(row.closest('[data-chat-feed]'), 'cl-feed-nudge'); } catch { /* cosmetic */ }
    };

    const rareSendFired = useRef(false);
    /** Touches on a NEW send (never an edit): the hour chime, an occasional
     *  first-send-of-the-day ripple, and the very rare ones. Reads the clock, the
     *  device-local ledger and dice; nothing about the message. Never throws into
     *  the send path. */
    const runSendTouches = () => {
        try {
            const now = new Date();
            let line: string | null = null;
            if (claimOnTheHour(now)) {
                recordEggFound('on-the-hour');
                setSendChime(c => c + 1);
                funLater(() => setSendChime(0), 1300);
                line = i18n.tDynamic(ON_THE_HOUR_LINES[now.getHours() % ON_THE_HOUR_LINES.length]);
            }
            // Claimed every day either way, so a miss can't re-roll on the next send.
            if (claimFirstSendOfDay(now) && rollRare(FIRST_TODAY_CHANCE)) {
                setComposerRipple(c => c + 1);
                funLater(() => setComposerRipple(0), 1300);
                line = line ?? pickLine(firstTodayPool(now));
            }
            // At most one rare touch a session, and never on top of the two above.
            if (!line && !rareSendFired.current) {
                if (rollRare(RARE_SEND_LINE_CHANCE)) {
                    rareSendFired.current = true;
                    line = pickLine(RARE_SEND_LINES);
                } else if (rollRare(RARE_SEND_CHIME_CHANCE)) {
                    rareSendFired.current = true;
                    setSendChime(c => c + 1);
                    funLater(() => setSendChime(0), 1300);
                }
            }
            // After the composer has cleared, so the line is what shows.
            if (line) { const l = line; funLater(() => flashPlaceholder(l), 60); }
        } catch { /* cosmetic */ }
    };

    // ── Write-then-erase ────────────────────────────────────────────────────
    // Typing something real and deleting all of it, three times over. Tracks
    // the high-water length since the field was last empty, so a stray
    // keystroke doesn't count and neither does a send (which clears the field
    // through a different path — see the reset in the send handler).
    const draftHighWater = useRef(0);
    const draftErases = useRef(0);

    /** Staged files removed without ever sending — see removeStagedFile. */
    const attachRemovals = useRef(0);
    const clipRef = useRef<HTMLButtonElement>(null);

    // Header-lock escalation egg (catalog): clicking the E2EE lock repeatedly
    // earns increasingly dry reassurance in an owned status slot; reverts 3.5s
    // after the last poke. Factually true every time.
    const LOCK_POOL = ['still encrypted.', 'yes, still.', 'it’s not going to stop being encrypted.', '…'];
    const [lockMsg, setLockMsg] = useState<string | null>(null);
    const lockPokes = useRef(0);
    const lockTimer = useRef(0);
    const pokeLock = () => {
        lockPokes.current = Math.min(lockPokes.current + 1, LOCK_POOL.length);
        setLockMsg(LOCK_POOL[lockPokes.current - 1]);
        window.clearTimeout(lockTimer.current);
        lockTimer.current = window.setTimeout(() => { setLockMsg(null); lockPokes.current = 0; }, 3500);
    };
    useEffect(() => () => window.clearTimeout(lockTimer.current), []);

    // Upload status pool (catalog) — deterministic per filename so re-renders
    // don't reroll the line mid-upload.
    // Empty-conversation copy. Permanent UI text, not an egg — so no rotating
    // pool (rule 3 doesn't apply) and it stays factual. Naming the other person
    // is local data the client already holds; nothing is revealed or
    // transmitted by rendering it (rule 8).
    const emptyChatCopy = activeChannel?.kind === 'app'
        ? { title: i18n.t('No messages yet'), sub: i18n.t('Talk to the people in {app}.', { app: activeChannel.name }) }
        : activeChannel
        ? {
            title: i18n.t('#{activeChannelName} is empty', { activeChannelName: activeChannel.name }),
            sub: i18n.t('First message sets the tone. It’s encrypted either way.'),
        }
        : convType === 'group'
            ? {
                title: i18n.t('No messages yet'),
                sub: i18n.t('Everyone here has their own keys. Nothing leaves this device readable.'),
            }
            : {
                title: i18n.t('No messages yet'),
                sub: activeChat?.title
                    ? i18n.t('Whatever you send {activeChatTitle} is encrypted on this machine before it leaves.', { activeChatTitle: activeChat.title })
                    : i18n.t('Anything you send is encrypted on this machine before it leaves.'),
            };

    // Pools live in utils/eggPools.ts (testable; the doctrine's ≥3-line and
    // banned-vocabulary rules are enforced there). The label is chosen ONCE
    // when the upload is seeded and stored — the old version recomputed it
    // from a filename hash on every render specifically so it couldn't reroll
    // mid-upload, and the streak count would have broken that guarantee.
    const [uploadLabels, setUploadLabels] = useState<Record<string, string>>({});
    const uploadStreak = useRef(0);
    /** Called once per instant attachment send; the row's "encrypting" line, keyed by its client_msg_id. */
    const beginUploadLabel = (key: string, name: string) => {
        const label = uploadLabel(name, uploadStreak.current);
        uploadStreak.current++;
        setUploadLabels(prev => ({ ...prev, [key]: label }));
    };

    // ── Rate limiter: max 5 messages per 5 s (sliding window) ────────────────
    const RATE_LIMIT_MAX   = 5;
    const RATE_LIMIT_MS    = 5_000;
    const sendTimestamps   = useRef<number[]>([]);
    const [cooldownSecs, setCooldownSecs] = useState(0);
    const cooldownTimer    = useRef<ReturnType<typeof setInterval> | null>(null);

    const startCooldown = (remainingMs: number) => {
        if (cooldownTimer.current) clearInterval(cooldownTimer.current);
        setCooldownSecs(Math.ceil(remainingMs / 1000));
        cooldownTimer.current = setInterval(() => {
            setCooldownSecs(prev => {
                if (prev <= 1) {
                    clearInterval(cooldownTimer.current!);
                    cooldownTimer.current = null;
                    return 0;
                }
                return prev - 1;
            });
        }, 1000);
    };

    // ── Slowmode ─────────────────────────────────────────────────────────────
    // The SERVER enforces it (429 SLOWMODE_ACTIVE on the post); this is the
    // countdown and a courtesy refusal so a member does not have to be told by
    // a failed message. The draft stays editable throughout. The clock itself
    // lives in utils/channelModeration (module state: switching channels and
    // coming back does not lose it).
    // This server's lockdown, live (SafetyHost feeds it from `server:lockdown` and the status GET). Read here, early, because the
    // slowmode countdown below and the composer state further down both use it.
    const lockdownServerId = activeChannel?.server_id ?? null; // a server channel (isServerChannel === !!activeChannel, declared further down)
    const lockdownState = useLockdownState(lockdownServerId);
    const lockdownDetail = useLockdownDetail(lockdownServerId);
    // The lockdown slow mode counts like the channel's own (the server applies the larger of the two to every text channel).
    const slowmodeSecs = Math.max(slowmodeSecondsOf(activeChannel), lockdownState.on ? (lockdownDetail?.slowmode_seconds ?? 0) : 0);
    const slowmodeExempt = isSlowmodeExempt(activeChannel?.my_permissions);
    const slowUserId = user?.user_id ?? myUserId;
    const slowChannelId = activeChannel?.channel_id ?? '';
    const [slowLeftMs, setSlowLeftMs] = useState(() => (slowChannelId ? slowmodeLeftMs(slowUserId, slowChannelId) : 0));
    const [slowNudge, setSlowNudge] = useState(0);
    // Re-read the clock on channel change, lower the window when an admin
    // shortens (or switches off) the slowmode, and tick while it runs.
    useEffect(() => {
        if (!slowChannelId) { setSlowLeftMs(0); return; }
        clampSlowmode(slowUserId, slowChannelId, slowmodeSecs * 1000);
        let left = slowmodeLeftMs(slowUserId, slowChannelId);
        setSlowLeftMs(left);
        if (left <= 0) return;
        const t = setInterval(() => {
            left = slowmodeLeftMs(slowUserId, slowChannelId);
            setSlowLeftMs(left);
            if (left <= 0) clearInterval(t);
        }, 250);
        return () => clearInterval(t);
    }, [slowChannelId, slowUserId, slowmodeSecs, slowNudge]);
    /** A message is being sent here: open the window the server will enforce. */
    const noteSlowmodeSend = () => {
        if (!slowChannelId || slowmodeSecs <= 0 || slowmodeExempt) return;
        startSlowmode(slowUserId, slowChannelId, slowmodeSecs * 1000);
        setSlowNudge(n => n + 1);
    };
    /** The server's word on a refused / failed send overrides our guess. */
    const syncSlowmodeFromError = (err: unknown, channelId: string) => {
        const ms = slowmodeRetryMs(err);
        if (ms) startSlowmode(slowUserId, channelId, ms);
        else clampSlowmode(slowUserId, channelId, 0);   // not slowmode: the optimistic window was a phantom
        setSlowNudge(n => n + 1);
    };

    /** Returns the ms to wait before another send is allowed (0 = allowed now). */
    const getRateLimitDelay = (): number => {
        const now = Date.now();
        // Prune timestamps older than the window
        sendTimestamps.current = sendTimestamps.current.filter(t => now - t < RATE_LIMIT_MS);
        if (sendTimestamps.current.length < RATE_LIMIT_MAX) return 0;
        // Oldest timestamp in the window tells us when the slot frees up
        const oldest = sendTimestamps.current[0];
        return RATE_LIMIT_MS - (now - oldest);
    };
    // ─────────────────────────────────────────────────────────────────────────
    // Decrypted attachment URLs, by message id. Seeded from the session media
    // cache (utils/decryptedMediaCache) so re-opening a conversation shows its
    // images on the first paint instead of re-decrypting each one; the holds
    // are taken in the layout effect below and released on unmount.
    const [objectUrls, setObjectUrls] = useState<Record<string, string>>(() => {
        const seed: Record<string, string> = {};
        for (const m of messages) {
            const c = m?.content as AttachmentRef | undefined;
            if (m?.id && c?.type === 'attachment' && c.attachment_id) {
                const url = peekDecryptedMedia(c.attachment_id);
                if (url) seed[m.id] = url;
            }
        }
        return seed;
    });
    useEffect(() => { keepForApps(messages, objectUrls); }, [keepForApps, messages, objectUrls]);
    /** msgId → attachment id for every URL this pane holds in the media cache. */
    const heldMediaRef = useRef<Map<string, string>>(new Map());
    const paneMountedRef = useRef(true);
    // Attachment decrypts finish one by one; applying each as its own state
    // update re-rendered the whole pane once per image on a media-heavy chat.
    // Completions landing within one frame are applied together.
    // (`null` drops an entry — a render-time seed that was evicted before the
    // pane could take its hold; the decrypt effect then redoes it.)
    const pendingObjectUrlsRef = useRef<Record<string, string | null> | null>(null);
    const queueObjectUrl = useCallback((msgId: string, url: string | null) => {
        if (!pendingObjectUrlsRef.current) {
            pendingObjectUrlsRef.current = {};
            setTimeout(() => {
                const batch = pendingObjectUrlsRef.current;
                pendingObjectUrlsRef.current = null;
                if (!batch || !paneMountedRef.current) return;
                setObjectUrls(prev => {
                    const next = { ...prev };
                    for (const [id, u] of Object.entries(batch)) {
                        if (u === null) delete next[id]; else next[id] = u;
                    }
                    return next;
                });
            }, 16);
        }
        pendingObjectUrlsRef.current[msgId] = url;
    }, []);
    useLayoutEffect(() => {
        paneMountedRef.current = true;
        // Take the holds for the render-time seed. A seed that was evicted (or
        // replaced) in between is dropped so the decrypt effect redoes it.
        const lost: string[] = [];
        for (const m of messages) {
            const c = m?.content as AttachmentRef | undefined;
            const seeded = m?.id ? objectUrls[m.id] : undefined;
            if (!seeded || heldMediaRef.current.has(m.id) || c?.type !== 'attachment' || !c.attachment_id) continue;
            const url = acquireDecryptedMedia(c.attachment_id);
            if (url === seeded) heldMediaRef.current.set(m.id, c.attachment_id);
            else {
                if (url) releaseDecryptedMedia(c.attachment_id);
                lost.push(m.id);
            }
        }
        for (const id of lost) queueObjectUrl(id, null);
        const held = heldMediaRef.current;
        return () => {
            paneMountedRef.current = false;
            for (const attId of held.values()) releaseDecryptedMedia(attId);
            held.clear();
        };
        // Mount/unmount only: later URLs are held as they are created.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    /**
     * Show `url` (already registered in the media cache under `attachmentId`
     * and held for this caller) for message `msgId` right away. Replaces a hold
     * this row already had; if the pane is gone, gives the hold back.
     */
    const adoptAttachmentUrl = (msgId: string, attachmentId: string, url: string) => {
        if (!paneMountedRef.current) { releaseDecryptedMedia(attachmentId); return; }
        const prev = heldMediaRef.current.get(msgId);
        if (prev !== undefined) releaseDecryptedMedia(prev);
        heldMediaRef.current.set(msgId, attachmentId);
        setObjectUrls(p => ({ ...p, [msgId]: url }));
    };
    const [myDeviceIds, setMyDeviceIds] = useState<Set<string>>(new Set([deviceId || '']));
    // The participants of THIS conversation, as its own directory fetch
    // reported them. Deliberately NOT seeded from the identity cache and
    // deliberately not merged: it is the scope that keeps the four seeded maps
    // below from widening anything that reads them wholesale (today, the
    // DM/group @-mention candidate list). Empty until the fetch lands, which is
    // exactly where the pre-cache maps started, so mentions behave as before.
    const [conversationUserIds, setConversationUserIds] = useState<Set<string>>(() => new Set());
    // The four author maps, all seeded from the session-level peer identity
    // cache rather than `{}`. Dashboard keys this pane on activeChat.id, so it
    // remounts on EVERY conversation switch and these used to restart empty —
    // leaving every message row with `attachmentId === undefined` AND no name
    // until a fresh GET /conversations/:id/devices landed. That is why
    // already-downloaded avatars still flashed the fallback and cross-faded in
    // on every switch, and why rows briefly read "Unknown User" for people
    // resolved seconds earlier. Seeding makes both facts available on the FIRST
    // render: the name renders straight away, and useEncryptedAvatar's useState
    // initialiser serves the warm memory cache synchronously so the avatar
    // paints solid. See utils/peerIdentityCache — including why this can never
    // outrank a server nickname.
    const [deviceToUsername, setDeviceToUsername] = useState<Record<string, string>>(snapshotDeviceNames);
    const [deviceToAvatar, setDeviceToAvatar] = useState<Record<string, string>>(snapshotDeviceAvatarIds);
    const [userIdToUsername, setUserIdToUsername] = useState<Record<string, string>>(snapshotUserNames);
    const [userIdToAvatar, setUserIdToAvatar] = useState<Record<string, string>>(snapshotUserAvatarIds);
    // Refs for the lazy username/avatar resolver effect below. inFlightUserFetches
    // dedupes concurrent fetches for the same id; failedUserFetches caches 404s
    // (deleted accounts) so we don't retry every render. Both are per-component-
    // instance — fine for our use case since ChatPane mounts once per active chat.
    const inFlightUserFetches = useRef<Set<string>>(new Set());
    const failedUserFetches = useRef<Set<string>>(new Set());
    // A lookup that failed for a reason that is NOT "no such user" (429 from
    // the 60/min throttle, 5xx, offline) waits here until its retry time, then
    // is asked again (utils/userLookupRetry). `retryTick` re-runs the resolver
    // when the earliest wait ends.
    const userFetchRetry = useRef<Map<string, { at: number; attempt: number }>>(new Map());
    const [userFetchRetryTick, setUserFetchRetryTick] = useState(0);
    // Server IDs whose member list has been fully fetched at least once this
    // session. On first visit to a server we hold the message list behind a
    // spinner; on subsequent channel switches within the same server the maps
    // are already populated so we render immediately.
    const fetchedServerIds = useRef<Set<string>>(new Set());
    const [membersFetching, setMembersFetching] = useState(false);
    // DM/group conversation IDs whose participant list + avatars have been
    // fully preloaded. Same gate pattern as fetchedServerIds — spinner on first
    // visit, instant render on return visits (avatars already in memory cache).
    const fetchedChatIds = useRef<Set<string>>(new Set());
    const [chatLoading, setChatLoading] = useState(false);
    const [stagedFiles, setStagedFiles] = useState<File[]>([]);
    const [isDragOver, setIsDragOver] = useState(false);
    const dragCounterRef = useRef(0);
    const [manualDecryptIds, setManualDecryptIds] = useState<Set<string>>(new Set());
    const [decryptingIds, setDecryptingIds] = useState<Record<string, number>>({}); // msgId → 0-100
    /** Per-message decrypt failure state. Drives the "Couldn't decrypt — Retry"
     *  card. Cleared the moment a retry is initiated. */
    const [decryptErrors, setDecryptErrors] = useState<Record<string, { code: string; message: string }>>({});
    /** Per-message "attachment was removed (retention/server-side)" state. Drives
     *  the subtle gray "Attachment no longer available" placeholder INSTEAD of the
     *  alarming red error card. Hydrated from localStorage on every chat open so
     *  the placeholder appears immediately without an extra 404 round-trip. */
    const [removedAttachmentMsgIds, setRemovedAttachmentMsgIds] = useState<Set<string>>(new Set());
    // Join/leave lines this user removed from their own view (client-only lines;
    // utils/systemRowDelete.ts). Per account, encrypted at rest.
    const [hiddenSystemRowIds, setHiddenSystemRowIds] = useState<string[]>([]);
    useEffect(() => {
        const uid = user?.user_id;
        setHiddenSystemRowIds(uid ? parseHiddenSystemRows(secureLocalStore.getItem(hiddenSystemRowsKey(uid))) : []);
    }, [user?.user_id]);
    /** AbortControllers for in-flight manual decrypts so the Cancel button can stop them. */
    const decryptAbortRef = useRef<Map<string, AbortController>>(new Map());
    const pagination = useMessagePagination(messages, activeChat?.id);
    const preservedScrollHeightRef = useRef<number | null>(null);
    const feedRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    /** The composer box (components/composer/RichComposer): a WYSIWYG editor with a textarea-like handle. */
    const inputRef = useRef<RichComposerHandle>(null);
    /** The box's element, for the suggestion menus to anchor to (state, so render never reads the ref). */
    const [composerEl, setComposerEl] = useState<HTMLElement | null>(null);
    /** Set around our own edits of the box (a suggestion picked) so they don't reopen a menu. */
    const suppressTriggersRef = useRef(false);
    const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const hasSentOnce = useRef(false); // guard: don't steal focus on mount
    const autoDecryptingRef = useRef<Set<string>>(new Set()); // in-flight auto-decrypt guard
    const manualFresh = useRef<Set<string>>(new Set()); // Retry: skip the local copy
    const autoRetried = useRef<Set<string>>(new Set()); // one silent retry per message before the red card
    const autoRetryFresh = useRef<Set<string>>(new Set()); // next attempt skips the local copy
    const [decryptRetryTick, setDecryptRetryTick] = useState(0);

    // ── Message entrance-animation bookkeeping ────────────────────────────
    // We animate ONLY genuinely-new messages (just-sent + freshly-arrived),
    // never the initial history dump and never paginated-in older messages —
    // and each one exactly ONCE. The tracker works on the row's stable identity
    // (utils/messageEntrance.ts messageRowKey), not `msg.id`: an instantly-sent
    // channel message swaps its client id for the server's within a few hundred
    // ms, and keying on the id replayed the entrance on every swap.
    // One tracker per mounted pane (a useState initialiser: created once, and
    // usable during render without reading a ref).
    const [entrance] = useState<EntranceTracker>(createEntranceTracker);
    useEffect(() => {
        entrance.reset();
        // "in a row" means in this conversation — carrying the streak across a
        // switch would quip about files the user sent somewhere else.
        uploadStreak.current = 0;
    }, [entrance, activeChat?.id, activeChannel?.channel_id]);

    // Blob-URL cache for staged-file preview thumbnails.
    // Keyed by File object identity so the same URL is returned on every re-render
    // (progress updates must not recreate URLs — that reloads the video decoder).
    // Entries are revoked whenever a file is removed from stagedFiles.
    const stagedFileUrlCacheRef = useRef<Map<File, string>>(new Map());
    const getOrCreateStagedUrl = (f: File): string | null => {
        if (!f.type.startsWith('image/') && !f.type.startsWith('video/')) return null;
        if (!stagedFileUrlCacheRef.current.has(f)) {
            stagedFileUrlCacheRef.current.set(f, URL.createObjectURL(f));
        }
        return stagedFileUrlCacheRef.current.get(f)!;
    };
    useEffect(() => {
        // Revoke blob URLs for files that are no longer staged.
        const currentSet = new Set(stagedFiles);
        for (const [file, url] of stagedFileUrlCacheRef.current) {
            if (!currentSet.has(file)) {
                URL.revokeObjectURL(url);
                stagedFileUrlCacheRef.current.delete(file);
            }
        }
    }, [stagedFiles]);
    useEffect(() => {
        const cache = stagedFileUrlCacheRef.current;
        return () => {
            for (const url of cache.values()) URL.revokeObjectURL(url);
            cache.clear();
        };
    }, []);
    // ── Read receipts: send when messages load while this chat is active ──────
    const lastSentReceiptRef = useRef<string | null>(null);
    // Focused AND visible: a read needs a reader (utils/readReceipt.ts
    // readReceiptToSend). Re-runs the effect below when attention returns, so
    // whatever arrived while the window was in the background is reported then.
    const windowAttended = useWindowFocus();
    // ...and a person at the keyboard: a focused window on an idle PC is not
    // being read, and a receipt from it cancels the phone's notification
    // (notification-reliability audit 2026-11-25). Auto reads need real input
    // within 2 min; the effect re-runs when input returns (a click that opens
    // the chat is itself input, so an explicit open reads at once).
    const recentInput = useRecentInput();
    useEffect(() => {
        if (!sendReadReceipt || !activeChat?.id) return;
        // The newest REAL message, never a row this device made up (an
        // undecryptable placeholder, a group "X added Y" line): other devices
        // read `last_read_message_id` — mobile's gap detector reports any id it
        // does not hold as a message that never arrived — and the gateway
        // rejects a non-UUID. See utils/readReceipt.ts.
        const send = readReceiptToSend({
            lastId: lastReadableMessageId(messages),
            lastSentId: lastSentReceiptRef.current,
            attended: windowAttended,
            recentInput,
            // A self chat has no one to receipt to: always the self-only form, which
            // still clears the unread badge on your other devices.
            showReadReceipts: showReadReceipts && affordances.readReceipts,
        });
        if (!send) return;
        lastSentReceiptRef.current = send.id;
        sendReadReceipt(activeChat.id, send.id, send.selfOnly ? { selfOnly: true } : undefined);
    }, [messages, activeChat?.id, showReadReceipts, affordances.readReceipts, sendReadReceipt, windowAttended, recentInput]);

    const [safetyModalOpen, setSafetyModalOpen] = useState(false);
    const [groupSettingsOpen, setGroupSettingsOpen] = useState(false);
    // Chat-header "More" menu (3-dot button). Uses the canonical
    // useContextMenu primitive so it portals to body and viewport-clamps —
    // never clipped by the chat-pane's overflow-hidden ancestors.
    const moreMenu = useContextMenu();

    // Channel topic full-text popup — shown when the user clicks the
    // truncated topic line in the chat header for a server channel.
    const [showTopicDialog, setShowTopicDialog] = useState(false);
    // Tracks where each row's mousedown landed, so onRowClick can tell a tap
    // apart from a drag. Single ref shared across rows is fine — only one row
    // can be receiving a drag at a time.
    const rowMouseDownRef = useRef<{ x: number; y: number; activation?: boolean } | null>(null);
    // Window-focus tracking for "this click only focused the app" (idempotent, installs once).
    useEffect(() => { installWindowActivationTracking(); }, []);
    /** True for the instant a pointer press is being dispatched on a message row —
     *  see the row's onFocus for why a mouse-driven focus must not pin the bar. */
    const rowPointerPressRef = useRef(false);
    const [isFriend, setIsFriend] = useState(true); // optimistic default
    const [friendStatus, setFriendStatus] = useState<string>('accepted');

    // ── Per-channel permission gates ────────────────────────────────────────
    // channelPermissions is only set for server text channels (via my_permissions
    // from the channel list API). For DMs / groups it's undefined and all gates
    // are open (server permissions don't apply there).
    const isServerChannel = !!activeChannel;
    // The OPEN channel's permission bits, read from the live channel list. `activeChannel` is the object the member clicked and is not
    // replaced when the list refetches (a moderator pausing the channel, a role change), so its `my_permissions` -- and the prop built
    // from it -- stay as they were until the member switches channels. The list is refetched on `server:permissions_changed`, so its row
    // for this channel is the fresh answer; the prop is the fallback while the list is not loaded.
    const livePermsRow = activeChannel ? serverChannels?.find(c => c.channel_id === activeChannel.channel_id)?.my_permissions : undefined;
    const channelPermissions = useMemo<bigint | undefined>(() => {
        if (livePermsRow) { try { return BigInt(livePermsRow); } catch { /* malformed: fall back to the prop */ } }
        return channelPermissionsProp;
    }, [livePermsRow, channelPermissionsProp]);

    // ── Message card styles (packages/shared/card-style.ts) ─────────────────
    // How cards render for THIS reader: their own Appearance mode, the
    // server's setting in its channels (DMs: none), the OS reduced-motion
    // preference, and the per-message "Show plain" (session memory). The
    // same context applies to every sender kind.
    const [messageStylesMode] = useMessageStylesMode();
    const cardReducedMotion = usePrefersReducedMotion();
    // The active theme: rows re-render on a theme switch (role-name colours,
    // theme() card colours resolve per reader). See rowGlobals.
    const activeTheme = useTheme();
    useShownPlainVersion();
    const cardCtx: CardRenderContext = {
        user: messageStylesMode,
        server: isServerChannel ? (servers.find(s => s.server_id === activeChannel?.server_id)?.message_styles ?? 'on') : null,
        reducedMotion: cardReducedMotion,
    };

    // ── Custom server emojis (docs/custom-emoji-design.md) ──────────────────
    // null serverId short-circuits the hook to an empty, non-fetching list —
    // DMs/groups have no server, so no custom category and no resolvable
    // tokens (a message somehow carrying one there just falls back to
    // ":name:" text, same as a deleted emoji does everywhere).
    const emojiServerId = activeChannel?.server_id ?? null;
    const { emojis: serverEmojis, loading: serverEmojisLoading, refresh: refreshServerEmojis } = useServerEmojis(emojiServerId, token);
    const { entries: myEmojiEntries } = usePersonalEmojiLibrary();
    // Someone else (a different member/session) added, renamed, or deleted a
    // custom emoji on THIS channel's server — refetch so it shows up without
    // needing to leave and reopen the channel. Own edits already refresh
    // themselves (useServerEmojis updates local state directly on
    // create/rename/remove), so this only ever does useful work for a
    // change this client didn't just make itself.
    useEffect(() => {
        if (!emojisChangedEvent || !emojiServerId) return;
        if (emojisChangedEvent.server_id !== emojiServerId) return;
        refreshServerEmojis();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [emojisChangedEvent]);
    const emojiById = useMemo(() => {
        const m = new Map<string, ServerEmoji>();
        for (const e of serverEmojis) m.set(e.emoji_id, e);
        return m;
    }, [serverEmojis]);
    // Live list first, then this device's remembered refs, then a by-id lookup
    // (retired emojis included): an id missing from the list is NOT "deleted".
    const resolveEmoji = useEmojiResolver(emojiServerId, token, authUserId ?? user?.user_id ?? null, emojiById, serverEmojisLoading);
    // No server at all to check a custom-emoji token against (DM/group) — an
    // unresolved token here can't be honestly called "deleted" the way it can
    // in a server channel with a loaded emoji list, since it's simply outside
    // any list this client could check. Softens the "unavailable" wording;
    // see MissingEmojiPlaceholder's `noServerContext`.
    const noServerEmojiContext = emojiServerId === null;
    /** Gate for clickable @mentions (renderTextWithMentions): a user mention
     *  is only "known" — and therefore clickable — if we've actually
     *  resolved that id to a username somewhere (channel-members fetch,
     *  conversation-devices fetch, or the lazy per-user fallback fetch all
     *  populate this map). An unknown/departed user's id was never added
     *  here, so the mention correctly renders non-interactive instead of
     *  opening a profile that doesn't resolve to anything. */
    const mentionedUserIsKnown = useCallback(
        (uid: string) => !!userIdToUsername[uid],
        [userIdToUsername],
    );
    /** Opens the mentioned user's profile — same `openProfileCtx` (falling
     *  back to the `onOpenProfile` prop) pattern the sender-name click
     *  already uses just below, applied to @mention pills instead. */
    const handleMentionClick = useCallback(
        (uid: string, e: React.MouseEvent | React.KeyboardEvent) => {
            const anchor = 'clientX' in e ? { x: e.clientX, y: e.clientY } : undefined;
            if (openProfileCtx) openProfileCtx(uid, anchor);
            else onOpenProfile?.(uid);
        },
        [openProfileCtx, onOpenProfile],
    );
    /** This channel's Sender Key hasn't been delivered to this device yet —
     *  encrypting would throw, so gate the composer (distinct placeholder).
     *  Only for members who can send at all: a read-only member has nothing to
     *  encrypt, so "waiting for keys" would just hide the real reason (the
     *  permission message below) behind a state that may never resolve —
     *  nobody with SEND_MESSAGES need ever have opened the channel. */
    const keyMissing     = isServerChannel && channelKeyMissing
                           && (channelPermissions === undefined
                               || !!(channelPermissions & Permissions.SEND_MESSAGES));
    /** What is on screen needs keys this device does not hold yet: the whole
     *  feed shows the key-loading layer instead, on every open, until the page
     *  is decrypted — or, when nobody answers, the feed with one banner and
     *  collapsed placeholders (components/ChannelKeyWait.tsx,
     *  hooks/useChannelKeyWait.ts, utils/channelKeyWait.ts). Server channels
     *  only — DMs have no shared channel key to wait for. The composer keeps
     *  its own gate (keyMissing, above). */
    const keyWait = useChannelKeyWait({
        enabled: isServerChannel,
        channelId: activeChannel?.channel_id ?? null,
        messages,
        loading: messagesFetching,
        coolingOff: channelKeyCoolingOff,
    });

    // ── Server-side history paging (server channels only) ────────────────────
    // useMessagePagination only widens a window over what's already in memory.
    // Server history comes in 100-row pages through the GAPS Dashboard derives
    // from what it has loaded (utils/channelHistoryCoverage.ts): the gap above
    // the oldest loaded row is "older history"; gaps between rows appear after
    // a jump to an old message or a long absence. Each fills itself as it
    // scrolls near the viewport (HistoryGapRow), from the side the reader is
    // coming from. State is keyed by gap key, so switching channels mid-fetch
    // can't leave a stale spinner behind (this pane remounts per channel).
    const channelId = activeChannel?.channel_id ?? null;
    const [fillingGapKey, setFillingGapKey] = useState<string | null>(null);
    const fillingGapRef = useRef<string | null>(null);
    /** Gaps whose last fill failed: they wait for a click instead of
     *  auto-retrying every time they are in view. */
    const [stalledGapKeys, setStalledGapKeys] = useState<ReadonlySet<string>>(() => new Set());
    /** Which way the reader last scrolled — decides which side of a gap
     *  between two loaded stretches to fill from. */
    const lastScrollDirRef = useRef<'up' | 'down'>('up');
    /** When the READER last scrolled (our own scrollTop writes excluded): far-row trims wait for a pause (feedWindow deferTrim). */
    const lastReaderScrollAtRef = useRef(0);
    /** The row the reader is looking at while a fill is in flight, and where
     *  it sat in the viewport; the layout effect further down holds it there
     *  when rows land ABOVE it (see captureFillAnchor). */
    const fillAnchorRef = useRef<{ msgId: string; top: number } | null>(null);

    const gapByRowId = useMemo(() => {
        const m = new Map<string, HistoryGap>();
        if (isServerChannel) for (const g of historyGaps) m.set(g.beforeRowId, g);
        return m;
    }, [historyGaps, isServerChannel]);
    /** The gap above the very first cached row — "older history". */
    const topGap = messages.length ? gapByRowId.get(messages[0].id) ?? null : null;
    /** The gap below the oldest proven page, wherever it sits (search uses it). */
    const olderHistoryGap = useMemo(() => historyGaps.find(g => g.older === null) ?? null, [historyGaps]);

    /** Remember the first row visible in the feed and its viewport offset. */
    const captureFillAnchor = useCallback(() => {
        const feed = feedRef.current;
        if (!feed) return;
        const feedTop = feed.getBoundingClientRect().top;
        for (const row of Array.from(feed.querySelectorAll<HTMLElement>('[id^="msg-"]'))) {
            const r = row.getBoundingClientRect();
            if (r.bottom > feedTop) {
                fillAnchorRef.current = { msgId: row.id.slice(4), top: r.top - feedTop };
                return;
            }
        }
    }, []);

    const fillGap = useCallback(async (gap: HistoryGap, how: 'auto' | 'click') => {
        if (!channelId || !onFillHistoryGap || fillingGapRef.current) return;
        if (how === 'auto' && stalledGapKeys.has(gap.key)) return;
        // From the side the reader is approaching: scrolling DOWN into a gap
        // that has a loaded stretch above it (after a jump) fills newer rows
        // after that stretch; otherwise fill older rows before the stretch below.
        const direction: 'before' | 'after' =
            gap.older && (!gap.newer || lastScrollDirRef.current === 'down') ? 'after' : 'before';
        fillingGapRef.current = gap.key;
        setFillingGapKey(gap.key);
        captureFillAnchor();
        const anchorAtStart = fillAnchorRef.current;
        let progressed = false;
        try {
            progressed = (await onFillHistoryGap(channelId, gap, direction)).progressed;
        } finally {
            fillingGapRef.current = null;
            setFillingGapKey(null);
            setStalledGapKeys(prev => {
                if (progressed === !prev.has(gap.key)) return prev;
                const next = new Set(prev);
                if (progressed) next.delete(gap.key); else next.add(gap.key);
                return next;
            });
            // Let the commit that renders the new rows run with the anchor
            // still held, then release it.
            window.setTimeout(() => {
                if (fillAnchorRef.current === anchorAtStart) fillAnchorRef.current = null;
            }, 300);
        }
        return progressed;
    }, [channelId, onFillHistoryGap, stalledGapKeys, captureFillAnchor]);

    // The channel search bars' "Search older messages": one older page per press.
    const searchOlderGapRef = useRef<HistoryGap | null>(null);
    const searchOlderGap = olderHistoryGap ?? topGap;
    useEffect(() => { searchOlderGapRef.current = searchOlderGap; }, [searchOlderGap]);
    useEffect(() => {
        if (!searchOlderRef) return;
        searchOlderRef.current = async () => {
            const gap = searchOlderGapRef.current;
            if (!gap) return 'none';
            // undefined = a load was already running; only a fill that moved nothing means "no older rows".
            return (await fillGap(gap, 'click')) === false ? 'none' : 'loaded';
        };
        return () => { searchOlderRef.current = null; };
    }, [searchOlderRef, fillGap]);

    // Prefetch: once the reader is within two local pages of the top of what
    // is loaded, fetch the next server page in the background. Its rows land
    // above the pagination anchor, out of the DOM, so nothing on screen moves;
    // scrolling then reveals them like any other loaded rows.
    useEffect(() => {
        if (!topGap || chatSearch.trim() || fillingGapRef.current) return;
        if (pagination.hiddenAbove === 0 || pagination.hiddenAbove > 2 * MESSAGE_PAGE_SIZE) return;
        // Next tick, not inside the effect: coalesces a burst of scroll
        // renders into one request.
        const t = window.setTimeout(() => { void fillGap(topGap, 'auto'); }, 0);
        return () => window.clearTimeout(t);
    }, [topGap, pagination.hiddenAbove, chatSearch, fillGap]);

    /** Render the feed's rows with each gap marker placed above its row. */
    const withHistoryGaps = (
        rows: React.ReactNode[],
        shown: ReadonlyArray<{ id: string }>,
        privateBefore: ReadonlyMap<number, React.ReactNode>,
    ): React.ReactNode[] => {
        if ((gapByRowId.size === 0 && privateBefore.size === 0) || chatSearch.trim()) return rows;
        const out: React.ReactNode[] = [];
        for (let i = 0; i < rows.length; i++) {
            const gap = shown[i] ? gapByRowId.get(shown[i].id) : undefined;
            if (gap) {
                out.push(
                    <HistoryGapRow
                        key={`gap:${gap.key}`}
                        gap={gap}
                        variant={gap.older ? 'missing' : (gap === topGap ? 'top' : 'seam')}
                        loading={fillingGapKey === gap.key}
                        stalled={stalledGapKeys.has(gap.key)}
                        rootRef={feedRef}
                        onFill={(g, how) => { void fillGap(g, how); }}
                    />,
                );
            }
            if (privateBefore.has(i)) out.push(privateBefore.get(i));
            out.push(rows[i]);
        }
        return out;
    };

    // Jump to a message that isn't loaded: Dashboard loads the page around it;
    // this completes the jump once the row is in `messages` (effect below).
    const pendingJumpRef = useRef<string | null>(null);
    // Moderation Phase 3b: the accept-the-rules gate. The SERVER refuses a post until accepted (403 RULES_NOT_ACCEPTED); this only
    // shows the rules card instead of a composer that would be refused. Members can still read.
    const rulesServerId = isServerChannel ? activeChannel?.server_id ?? null : null;
    /** Moderator copy of removed messages (decision D4): is THIS channel covered? Drives the header chip and a moderator's copy step after a delete. */
    const modCopy = useModCopyStatus(activeChannel?.channel_id ?? null, token, isServerChannel);
    const rulesAccept = useRulesAcceptance(rulesServerId, token, isServerChannel);
    // The channel's pinned info card is drawn by the strip; its message in the timeline becomes one line (the welcome card shows ONCE).
    const pinnedCard = usePinnedCard(rulesServerId, isServerChannel ? activeChannel?.channel_id ?? null : null, token ?? null);
    // The member experience (SPEC section 9): ONE pure function decides what sits where the composer goes. Held, timed out, channel paused,
    // app too old and rules-to-accept REPLACE it with a calm bar; everything else keeps the live composer. The server refuses a refused
    // send regardless; this only explains why. The draft stays mounted (hidden), so it is still there when the bar goes away.
    const myRestriction = useMyRestriction(rulesServerId);
    const sendDeniedByPerms = isServerChannel && channelPermissions !== undefined && !(channelPermissions & Permissions.SEND_MESSAGES);
    const channelLock = useChannelLock(token, rulesServerId, activeChannel?.channel_id ?? null, sendDeniedByPerms && !myRestriction);
    const { state: modRulesState } = useRulesState(rulesServerId);
    // Lockdown (owner 2026-12-01: "when users send messages they just get an error ... I want reasons"): with "only staff can chat" on
    // and this member not staff here, the bar says so in the message box's place instead of letting the send be refused.
    const lockdownStaffOnly = isServerChannel && lockdownState.on && lockdownDetail?.staff_only === true && !isLockdownStaff(channelPermissions)
        ? { until: lockdownState.until } : null;
    const earlyComposerState = isServerChannel ? resolveComposerState({
        now: Date.now(), removed: false, engineTooOld: modRulesState.engineTooOld, rulesNeedAccept: rulesAccept.needsAccept,
        rulesChanged: false, restriction: myRestriction, channelLock, lockdownStaffOnly,
    }) : ({ kind: 'live', hint: null } as const);
    const composerReplaced = replacesComposer(earlyComposerState);
    const modTimeline = useTimelineNotices(rulesServerId);
    // While paused (timeout / hold) a marker (reaction, reply, edit) would be refused, so the toolbar says so in words, with the time:
    // the buttons stay focusable (aria-disabled) and their label carries when they come back (SPEC 9.1 Accessibility).
    const modPause = earlyComposerState.kind === 'timeout'
        ? { react: reactAriaCopy(earlyComposerState.until, Date.now()), reply: replyAriaCopy(earlyComposerState.until, Date.now()) }
        : earlyComposerState.kind === 'hold'
            ? { react: 'Reactions open once a moderator has had a look', reply: 'Replies open once a moderator has had a look' }
            : null;
    const timeoutStartAt = modTimeline.find(n => n.kind === 'timeout_start')?.at;
    const timeoutTotalMs = earlyComposerState.kind === 'timeout' && timeoutStartAt ? Math.max(1, earlyComposerState.until - timeoutStartAt) : undefined;
    // Say each thing once (owner's UX round 2026-12-02): the timeout bar replaces its in-chat card (mark 25), and a newer "can't chat"
    // state (channel paused, lockdown, hold) clears an old "You can chat again" card (mark 28). Pure rules in memberStateStore.ts.
    const composerKind = earlyComposerState.kind;
    const shownTimeline = visibleTimeline(modTimeline, composerKind);
    useEffect(() => {
        if (rulesServerId) memberStateStore.update(st => clearChatAgain(st, rulesServerId, composerKind));
    }, [rulesServerId, composerKind, modTimeline]);
    const modLockdown = useMemberState().lockdown[rulesServerId ?? ''];
    const rulesServerName = servers.find(sv => sv.server_id === rulesServerId)?.name ?? 'this server';
    const [rulesDialogOpen, setRulesDialogOpen] = useState(false);
    // A state never steals focus when it appears. But if focus was IN the composer when a bar replaced it (a timeout arrives mid-typing),
    // focus moves to the bar's first action instead of falling to <body>; the draft stays mounted (hidden) and is there when the bar goes
    // away (SPEC 9.1 Focus). Blur fires when the composer is hidden, so "just blurred" counts as "had focus".
    const lastComposerBlurRef = useRef(0);
    const prevComposerReplacedRef = useRef(false);
    useEffect(() => {
        const rising = composerReplaced && !prevComposerReplacedRef.current;
        prevComposerReplacedRef.current = composerReplaced;
        if (!rising) return;
        if (!composerFocused && Date.now() - lastComposerBlurRef.current > 400) return;
        const t = setTimeout(() => {
            document.querySelector<HTMLElement>('[data-testid^="ms-bar-"] button, [data-testid^="ms-rules-gate"] button')?.focus();
        }, 0);
        return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [composerReplaced]);
    // (Hoisted above the send gates: the rules hold below needs this member's roles for staff exemptions.)
    const mentionView = useMentionRoster(activeChannel?.server_id, user?.user_id);
    // Server rules that cannot run here yet (a custom list waiting for its key, or a rule this app is too old for) hold EVERY way of
    // posting in the channel, not just the text box: stickers, GIFs, files, voice notes and reactions never went through the text check,
    // so they used to slip past "Getting this server's rules…" (owner report 2026-12-11).
    // The rules engine reads "when did this member join" for age rules; a missing fact makes an age rule hit EVERYONE (see utils/rules/authorFacts.ts).
    const rulesRoster = useServerRoster(activeChannel?.server_id);
    const myJoinedAt = useMemo(() => memberFacts(rulesRoster?.members.find(x => x.user_id === user?.user_id)).member_joined_at, [rulesRoster, user?.user_id]);
    const rulesHold = useChannelRulesHold(rulesServerId, activeChannel?.channel_id ?? null, user?.user_id ?? null, mentionView.myRoleIds, isServerChannel && !!activeChannel, myJoinedAt);
    /**
     * Why NOTHING may be posted or reacted in this channel right now, or null. Covers the accept-the-rules gate (the server refuses
     * posts, edits and reactions until accepted), a rules hold, and every state that replaces the message box (timeout, hold, lockdown...).
     * Read by every non-text send path as a backstop, through a ref so an async path sees the current value.
     */
    const postBlockReason: string | null = !isServerChannel ? null
        : rulesAccept.needsAccept ? i18n.tDynamic(HOLD_ACCEPT)
        : rulesHold.text ? rulesHold.text
        : composerReplaced ? i18n.t('You can’t post in this channel right now.')
        : null;
    const postBlockRef = useRef<string | null>(null);
    postBlockRef.current = postBlockReason;
    /** Backstop for a send path: true (and a toast) when the post must not go. */
    const refusePost = (what: 'post' | 'react' = 'post'): boolean => {
        const why = postBlockRef.current;
        if (!why) return false;
        toast.push({ kind: 'info', title: what === 'react' ? i18n.t('Can’t react here yet') : i18n.t('Not sent'), message: why });
        return true;
    };
    /** User can post text messages in this channel. */
    const canSend        = (!botDm || botDm.ready) && (!isServerChannel || channelPermissions === undefined
                           || !!(channelPermissions & Permissions.SEND_MESSAGES)) && !keyMissing && !rulesAccept.needsAccept && !composerReplaced;
    /** User can attach files / GIFs in this channel. */
    const canAttach      = !botDm && (!isServerChannel || channelPermissions === undefined
                           || !!(channelPermissions & Permissions.ATTACH_FILES)) && !postBlockReason;
    // An app's own chat holds what its maker gave it (contract §2.1): what is left out is not offered, and a file that
    // arrives another way (paste, drop, an app's share) is turned down with the reason.
    const appChat = appChatOfChannel(activeChannel);
    const appChatHeader = useContext(AppChatHeaderContext);
    // What this app's chat leaves out, said on the line above the message box: it goes on the next typing, or by itself.
    const [offLine, setOffLine] = useState<{ text: string } | null>(null);
    useEffect(() => {
        if (!offLine) return;
        const timer = window.setTimeout(() => setOffLine(null), 6000);
        return () => window.clearTimeout(timer);
    }, [offLine]);
    useEffect(() => { setOffLine(null); }, [activeChannel?.channel_id]);
    const allowedFiles = (files: File[]): File[] => {
        const { ok, why } = appChatFiles(filterUploadableFiles(files), appChat);
        if (why) setOffLine({ text: i18n.t('Not sent. {why}', { why }) });
        return ok;
    };
    /** User can add emoji reactions in this channel. */
    const canReactServer = (appChat?.reactions ?? true) && (!isServerChannel || channelPermissions === undefined
                           || !!(channelPermissions & Permissions.ADD_REACTIONS))
                           // Rules not accepted / rules held: no reactions. A timeout or hold keeps its own aria-disabled buttons (modPause).
                           && !(isServerChannel && (rulesAccept.needsAccept || !!rulesHold.text));
    /** User can delete others' messages and server-save messages in this channel.
     *  Defaults false (strict) when channelPermissions hasn't loaded — this is a
     *  privilege bit, not a basic right, so we don't show the controls speculatively. */
    const canManageMessages = isServerChannel
                              && channelPermissions !== undefined
                              && !!(channelPermissions & Permissions.MANAGE_MESSAGES);
    /** Pin/Unpin — the SINGLE source of truth for both the hover action bar and
     *  the right-click context menu (messageMenuGating.ts). Do not re-derive
     *  "!activeChannel || canManageMessages" at a second call site — that
     *  duplication is exactly how the two menus would drift apart. */
    const canPinInThisChat = canPinMessage({ isChannelMessage: isServerChannel, canManageMessages });
    /** SAVE_MESSAGES — "Save to server" as its own action, separate from pin.
     *  Strict default (false until permissions load), same as canManageMessages. */
    const canSaveMessages = isServerChannel
                            && channelPermissions !== undefined
                            && !!(channelPermissions & Permissions.SAVE_MESSAGES);
    /** Hover bar + context menu share this, so they can never disagree
     *  (messageMenuGating.serverSaveAction). Handlers missing → hidden. */
    const serverSaveActionFor = (msgId: string): ServerSaveAction =>
        (onServerSaveMessage && onServerUnsaveMessage)
            ? serverSaveAction({
                isChannelMessage: isServerChannel,
                canSaveMessages,
                isServerSaved: serverSavedIds.includes(msgId),
                isPinned: pinnedMsgIds.includes(msgId),
            })
            : 'hidden';
    /** Whether this chat currently allows composing at all (send/reply/react/
     *  edit) — false e.g. in a DM after removing the other person as a friend,
     *  where history stays visible but the conversation is otherwise frozen.
     *  Same condition the hover action bar has always used to show itself. */
    const canComposeInThisChat = isServerChannel || isFriend || activeChat?.type === 'group';
    /** Reply needs the right to post here: hide it in read-only server channels
     *  (no SEND_MESSAGES). Unknown permissions stay permissive, like canSend. */
    const canReplyHere = canComposeInThisChat
        && (!isServerChannel || channelPermissions === undefined
            || !!(channelPermissions & Permissions.SEND_MESSAGES));
    /** User can include URLs in messages. When false, the send button disables the
     *  moment a URL is detected in the input. Default is permissive when permissions
     *  aren't loaded — the API will still reject (P8b) so the UI failure mode is graceful. */
    const canEmbed       = !isServerChannel || channelPermissions === undefined
                           || !!(channelPermissions & Permissions.EMBED_LINKS);
    /** User can @everyone / @here. Strict default (false) — a privileged action.
     *  DMs/groups have no notion of mention-everyone; permissive only there. */
    const canMention     = !isServerChannel
                           || (channelPermissions !== undefined
                               && !!(channelPermissions & Permissions.MENTION_EVERYONE));
    /** "Style this message": DMs / groups always; server channels need
     *  STYLE_MESSAGES here and the server's Message styles not Off. A mirror
     *  of the API rule (UX only; utils/cardStyle/cardStyleGate.ts). */
    const cardGate = cardStylePostingGate({ isServerChannel, serverMessageStyles: cardCtx.server, channelPermissions });
    /** The composer's live card preview: the style the next message (or the edit) will carry, drawn
     *  around the box as you type (ComposerCardSurface). Only when it would really be sent (the same
     *  gate the send uses) and you can type; same resolver + card element as the posted message. */
    const composerCard = cardGate.allowed && canSend && cardOverride ? resolveCard(cardOverride.style, composerCardMode(cardCtx)) : null;
    /** The widest a posted card gets: the feed's message column (the preview wraps where the message will). */
    const composerCardColumnW = useMessageColumnWidth(feedRef, !!composerCard);
    /** A chat beside an app: the buttons move together so there is room for words. */
    const composerTight = useNarrowerThan(feedRef, 400);
    /** Whether the current input text contains a URL. Uses a non-global clone of
     *  URL_REGEX to avoid the stateful-lastIndex pitfall when using .test(). */
    const hasUrlInInput = useMemo(
        () => /https?:\/\/[^\s<>"{}|\\^`[\]]+/.test(inputText),
        [inputText],
    );
    /** True when EMBED_LINKS denies this user from sending, AND they currently have
     *  a URL in the textarea. Drives an inline warning + send-button disable. */
    const blockedByEmbed = isServerChannel && !canEmbed && hasUrlInInput;
    // Link previews for the message being written (hooks/useComposerEmbeds):
    // built on THIS device while typing, shown above the composer with an ×,
    // sent inside the encrypted message. Off with Settings → Privacy →
    // "Generate link previews", and never where links may not be sent.
    // (the `useComposerEmbeds` call sits below `composerRules`: a link the filters stop gets no preview)
    // ────────────────────────────────────────────────────────────────────────
    const [sentFriendRequests, setSentFriendRequests] = useState<Set<string>>(new Set());
    /** Pending block / remove-friend confirmation from the DM header menu (FriendActionDialog). */
    const [friendAction, setFriendAction] = useState<{
        kind: FriendActionKind; userId: string; username: string; onConfirm: () => void;
    } | null>(null);
    /** Pending message deletion awaiting the shared ConfirmDialog. */
    const [pendingDelete, setPendingDelete] = useState<{ msgId: string; copy: DeleteConfirmCopy } | null>(null);

    // New Interaction States
    const [hoveredMsgId, setHoveredMsgId] = useState<string | null>(null);
    const hoverTimeoutRef      = useRef<ReturnType<typeof setTimeout> | null>(null);
    const hoverLeaveTimerRef   = useRef<ReturnType<typeof setTimeout> | null>(null);
    // Set to true when a picker (emoji/gif) is dismissed by an outside click so
    // that same click doesn't accidentally toggle save/unsave on the message below.
    const pickerJustClosedRef  = useRef(false);
    const [callDurations, setCallDurations] = useState<Record<string, { duration: number, active: boolean }>>({});
    const callDurationsRef = useRef<Record<string, { duration: number, active: boolean }>>({});
    const [editingId, setEditingId] = useState<string | null>(null);
    // Reply state. In a server channel with Dashboard holding it (`onPendingReplyChange`), the picked reply FOLLOWS the
    // user into the server's other channels (utils/crossChannelReply.ts): in its own channel it is today's reply
    // (`replyingId`), anywhere else in the server it is a cross-channel reply (`crossReply`). DMs keep local state.
    const [localReplyingId, setLocalReplyingId] = useState<string | null>(null);
    const liftedReply = !!activeChannel && !!onPendingReplyChange;
    const replyMode = liftedReply
        ? replyModeFor(pendingReply, { serverId: activeChannel?.server_id, channelId: activeChannel?.channel_id })
        : (localReplyingId ? { kind: 'same' as const, messageId: localReplyingId } : { kind: 'none' as const });
    const replyingId = replyMode.kind === 'same' ? replyMode.messageId : null;
    const crossReply = replyMode.kind === 'cross' ? replyMode.reply : null;
    /** What a message sent now replies to (`reply_to_id` in the encrypted content), same-channel or not. */
    const replyTargetId = replyingId ?? crossReply?.messageId ?? null;
    /** The POST-body declaration of a cross-channel reply's source (never inside the content). */
    const replyChannelField = crossReply ? { reply_to_channel_id: crossReply.channelId } : {};
    const setReplyingId = (id: string | null) => {
        if (!liftedReply) { setLocalReplyingId(id); return; }
        if (id === null) { if (pendingReply) onPendingReplyChange?.(null); return; }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the loose message shape (see `messages`)
        const target = messages.find((m: any) => m.id === id);
        onPendingReplyChange?.({
            serverId: activeChannel!.server_id,
            channelId: activeChannel!.channel_id,
            messageId: id,
            // Chip text only — local UI state, never sent anywhere.
            authorName: target ? senderDisplayName(target, {
                inServerChannel: true, nicknames: serverMemberNicknames, userIdToUsername, deviceToUsername,
                myUserId: user?.user_id, myUsername: user?.username, myDeviceIds,
            }) : null,
            snippet: target ? replyQuoteLine(target.content, c => previewSnippet(toPlainText(c.text), 120)) : '',
        });
    };
    /** Reply is offered where the user can post — and, in a server channel where they cannot (an announcements
     *  channel), whenever another text channel of the server takes posts: the reply follows them there. */
    const canStartReply = !activeChat?.botApp && (canReplyHere
        || (liftedReply && canComposeInThisChat && anyOtherWritableChannel(serverChannels, activeChannel?.channel_id)));
    const [showEmojiPicker, setShowEmojiPicker] = useState<string | null>(null);
    const [reactionPickerAnchor, setReactionPickerAnchor] = useState<HTMLElement | null>(null);
    const [showInputEmojiPicker, setShowInputEmojiPicker] = useState(false);
    const emojiButtonRef = useRef<HTMLButtonElement>(null);
    const [showGifPicker, setShowGifPicker] = useState(false);
    const gifButtonRef  = useRef<HTMLButtonElement>(null);
    // Stickers: their own button and picker next to the emoji button.
    const [stickerAnchorRect, setStickerAnchorRect] = useState<DOMRect | null>(null);
    const stickerButtonRef = useRef<HTMLButtonElement>(null);
    const [showKeyHelpPopover, setShowKeyHelpPopover] = useState(false);
    const keyHelpButtonRef = useRef<HTMLButtonElement>(null);
    const keyHelpPopoverRef = useRef<HTMLDivElement>(null);
    const [gifAnchorRect, setGifAnchorRect] = useState<DOMRect | null>(null);
    // `bots`: parallel to `names`, true for a bot (shown with the BOT tag).
    const [reactionTooltip, setReactionTooltip] = useState<ReactorsTip | null>(null);
    // Bots' reactions (utils/apps/botReactions.ts) are laid over member reactions at render time.
    useSyncExternalStore(subscribeBotReactions, botReactionsVersion, botReactionsVersion);
    const reactionHoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
    const pendingScrollMsgIdRef = useRef<string | null>(null);
    /** Until this time (ms) a jump-to-message is scrolling: the feed's
     *  scroll-to-top "load earlier" must not prepend rows under it. */
    const jumpScrollUntilRef = useRef(0);

    const gifsOffRef = useRef(false);
    useEffect(() => { gifsOffRef.current = appChatOfChannel(activeChannel)?.gifs === false; }, [activeChannel]);
    // Listen for global keybind events dispatched by Dashboard
    useEffect(() => {
        const onToggleGif = () => {
            // Asked for by its key in an app's chat without GIFs: say why nothing opens.
            if (gifsOffRef.current) { setOffLine({ text: i18n.t('Not sent. {why}', { why: appChatOffText(['gifs']) }) }); return; }
            setShowGifPicker(prev => {
                if (!prev) setGifAnchorRect(gifButtonRef.current?.getBoundingClientRect() ?? null);
                setShowInputEmojiPicker(false);
                return !prev;
            });
        };
        const onToggleEmoji = () => {
            setShowInputEmojiPicker(prev => {
                setShowGifPicker(false);
                return !prev;
            });
        };
        window.addEventListener('keybind:toggle-gif-picker', onToggleGif);
        window.addEventListener('keybind:toggle-emoji-picker', onToggleEmoji);
        return () => {
            window.removeEventListener('keybind:toggle-gif-picker', onToggleGif);
            window.removeEventListener('keybind:toggle-emoji-picker', onToggleEmoji);
        };
    }, []);

    // :emoji: autocomplete state
    const [emojiSuggestions, setEmojiSuggestions] = useState<EmojiSuggestion[]>([]);
    const [emojiQueryRange, setEmojiQueryRange] = useState<{ start: number; end: number } | null>(null);
    const [selectedSuggestionIdx, setSelectedSuggestionIdx] = useState(0);

    // @mention autocomplete state
    type MentionSuggestion = {
        type: 'everyone' | 'here' | 'user' | 'role';
        id: string;
        label: string;
        color?: string;
        /** `user` rows only — encrypted-avatar attachment id, when the user
         *  has one, for the suggestion row's icon. */
        avatarId?: string | null;
        /** `user` rows only — lets the suggestion menu disambiguate two
         *  members who share a display name (usernames aren't unique;
         *  `(username, discriminator)` is — see packages/shared/user.ts).
         *  Only populated for the channel-members source today; DM/group
         *  candidates (built from userIdToUsername) don't carry it. */
        discriminator?: number | null;
        /** `user` rows in a server channel only — the member's server
         *  nickname. DISPLAY + MATCHING ONLY: `label` stays the username, so
         *  the inserted `@label` and the wire token are unchanged. */
        nickname?: string | null;
    };
    const [mentionSuggestions, setMentionSuggestions] = useState<MentionSuggestion[]>([]);
    const [mentionQueryRange, setMentionQueryRange] = useState<{ start: number; end: number } | null>(null);
    const [selectedMentionIdx, setSelectedMentionIdx] = useState(0);
    // Members/roles for autocomplete (channel mode only), DERIVED from the live
    // shared roster — the same store the member list renders from — rather than
    // copied into state once per channel switch. The copy went stale the moment
    // someone joined / left / was banned or a role changed while the server was
    // open, so the picker (and the @name -> wire-token map) missed them until
    // the server was closed and reopened.
    const mentionMembers = mentionView.members;
    /** Who can see the open server channel (the member sidebar's filter): the
     *  @everyone / @here confirm counts only them, never the whole server. */
    const everyoneAudienceFilter = useChannelMemberFilter(
        activeChannel?.server_id ?? '',
        activeChannel ? { channel_id: activeChannel.channel_id, server_id: activeChannel.server_id, view_scope: activeChannel.view_scope } : null,
        token,
    );
    const mentionRoles = mentionView.roles;
    // Bot platform T8: the `/` command palette + command form (hidden unless bots are on for this account and host).
    const botTextServerId = activeChannel?.server_id;
    const appTextNames = useMemo<AppTextNames>(() => ({
        user: (id: string) => userIdToUsername[id],
        role: (id: string) => mentionRoles.find(r => r.role_id === id)?.name,
        channel: (id: string) => serverChannels?.find(c => c.channel_id === id)?.name,
        userId: (name: string) => {
            const want = name.toLowerCase();
            return Object.keys(userIdToUsername).find(id => userIdToUsername[id]?.toLowerCase() === want);
        },
        onUser: handleMentionClick,
        channels: botTextServerId
            ? (serverChannels?.length ? linkableChannels(serverChannels, botTextServerId) : null)
            : undefined,
        onChannel: onNavigateToChannel,
    }), [userIdToUsername, mentionRoles, serverChannels, handleMentionClick, botTextServerId, onNavigateToChannel]);
    const appPickerLists = useMemo(() => ({
        members: mentionMembers.map(m => ({ id: m.user_id, name: m.username })),
        roles: mentionRoles.map(r => ({ id: r.role_id, name: r.name })),
        // Every channel the member sees, with its type: the command decides which types it takes.
        channels: [
            ...(serverChannels ?? []).map(c => ({ id: c.channel_id, name: c.name, type: channelTypeOfKind(c.kind) })),
            ...(serverCategories ?? []).map(c => ({ id: c.category_id, name: c.name, type: 4 })),
        ],
    }), [mentionMembers, mentionRoles, serverChannels, serverCategories]);
    // Bot menus (contract 9.5.d): publish the lists this chat already shows (members, roles, the channels this member
    // can see) for a bot's user / role / channel menu. Memory only; nothing is fetched for it.
    const appDirRoster = useServerRoster(activeChannel?.server_id);
    useEffect(() => {
        const sid = activeChannel?.server_id;
        if (!sid) return;
        const cats = serverCategories ?? [];
        publishPickerDirectory(sid, {
            serverId: sid,
            loading: !appDirRoster,
            members: (appDirRoster?.members ?? []).map(m => ({ id: m.user_id, username: m.username, nick: m.nickname, roleIds: [...(m.role_ids ?? [])] })),
            roles: (appDirRoster?.roles ?? []).filter(r => !r.is_everyone).map(r => ({ id: r.role_id, name: r.name, color: r.color >= 0 ? r.color : null, position: r.position })),
            channels: [
                ...cats.map(c => ({ id: c.category_id, name: c.name, type: 4, parentId: null, parentName: null, position: c.position })),
                ...(serverChannels ?? []).filter(c => c.server_id === sid).map(c => ({
                    id: c.channel_id, name: c.name, type: channelTypeOfKind(c.kind), parentId: c.parent_category_id,
                    parentName: cats.find(k => k.category_id === c.parent_category_id)?.name ?? null, position: c.position,
                })),
            ],
        });
    }, [activeChannel?.server_id, appDirRoster, serverChannels, serverCategories]);
    // The same menus on a bot's message or form in its DM: the two people in it, under the DM's id (tester B28).
    const botDmId = botDm ? activeChat?.id ?? null : null;
    useEffect(() => {
        if (!botDmId || !botDm) return;
        publishPickerDirectory(botDmId, botDmDirectory(botDmId, user?.user_id ? { id: user.user_id, name: user.username ?? '' } : null, { id: botDm.botUserId, name: botDm.name }));
    }, [botDmId, botDm?.botUserId, botDm?.name, user?.user_id, user?.username]);
    const appCommands = useCommandComposer({
        serverId: activeChannel?.server_id ?? null,
        channelId: activeChannel?.channel_id ?? (botDm ? activeChat?.id ?? null : null),
        dm: !!botDm,
        text: inputText,
        clearText: () => setInputText(''),
        anchorEl: composerEl,
        focusInput: () => inputRef.current?.focus(),
        setText: (text) => {
            setInputText(text);
            // The box keeps its old caret (the start, after being cleared): put it at the end.
            setTimeout(() => inputRef.current?.setSelection(text.length), 0);
        },
        lastOwnMessageId: () => findLastOwnMessage(messages, { myUserId: user?.user_id, myDeviceIds })?.id ?? null,
        // In a bot DM the only people a command can name are the two in it.
        lists: botDm ? { members: [...(user?.user_id ? [{ id: user.user_id, name: user.username ?? '' }] : []), { id: botDm.botUserId, name: botDm.name }], roles: [], channels: [] } : appPickerLists,
    });
    /** How many OTHER members a server channel has, for the "Everyone is typing"
     *  line. Server channels only (DMs and groups don't hand ChatPane a roster). */
    const liveReadReceipts = useReadReceipts(receiptsKey);
    const readReceipts: Record<string, number> = receiptsKey ? (liveReadReceipts as Record<string, number>) : (readReceiptsProp ?? NO_RECEIPTS);
    const typingRoomOthers = useMemo(
        () => (activeChannel ? (mentionAudienceCount(mentionMembers, everyoneAudienceFilter, user?.user_id) ?? 0) : undefined),
        [activeChannel, mentionMembers, everyoneAudienceFilter, user?.user_id],
    );
    /** Role IDs the current viewer holds in the active server channel — used to
     *  detect role-mention highlights without an extra API call (piggy-backs on
     *  the roster the member list already keeps live). */
    const myRoleIdsKey = mentionView.myRoleIds.join(',');
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const myServerRoleIds = useMemo(() => new Set<string>(mentionView.myRoleIds), [myRoleIdsKey]);
    // Moderation Phase 3b: server rules, evaluated in this device's WASM engine. Pre-send as you type (150 ms idle debounce) and again
    // on send; incoming messages when they are rendered. Everything with logic is in hooks/useServerRules.ts + utils/rules/*.
    useEffect(() => { if (activeChannel) noteServerChannels(activeChannel.server_id, [activeChannel.channel_id]); }, [activeChannel?.server_id, activeChannel?.channel_id]);
    // The mentions the draft will carry, derived exactly as the send path derives them (display `@name` -> wire tokens -> entries), so a
    // mention-spam rule blocks BEFORE send, consistent with what the receiver counts (hooks/useReceiverRules.ts ruleMentionsFromContent).
    // Without this the engine saw a draft with no mentions and the rule only ever fired on the receiving side.
    const composerMentions = useMemo(() => {
        if (!isServerChannel || !inputText.includes('@')) return undefined;
        try { return ruleMentionsFromContent(extractMentionsFromText(buildWireText(inputText, mentionView.tokenMap))); } catch { return undefined; }
    }, [isServerChannel, inputText, mentionView.tokenMap]);
    // Name / type / size of the files staged to send, so a "Block risky files" rule stops the send BEFORE the upload (names never leave the device).
    const composerAttachments = useMemo(
        () => (isServerChannel && stagedFiles.length > 0 ? stagedFiles.map(f => ({ name: f.name, mime: f.type, size: f.size })) : undefined),
        [isServerChannel, stagedFiles],
    );
    const composerRules = useComposerRules({
        serverId: rulesServerId, channelId: activeChannel?.channel_id ?? null, text: inputText, userId: user?.user_id ?? null,
        roleIds: mentionView.myRoleIds, memberJoinedAt: myJoinedAt, mentions: composerMentions, attachments: composerAttachments, enabled: isServerChannel && !!activeChannel && !editingId,
    });
    const blockedByRules = composerRules.blocked;
    // A link the server's filters stop is never fetched or previewed (owner 2026-12-02); the calm note and the text stay as they are.
    const blockedByLinkRule = composerRules.note?.linkBlocked === true;
    const linkPreviews = useComposerEmbeds(
        inputText,
        hasUrlInInput && !blockedByEmbed && !blockedByLinkRule && linkPreviewsEnabled() && (appChat?.link_previews ?? true) && typeof window !== 'undefined' && !!window.electronAPI?.unfurlLink,
    );
    // The SENDER's roles for receiver-side exemptions come from the member store, never the viewer's own roles.
    const senderRoleIds = useCallback((uid: string) => {
        const m = rulesRoster?.members.find(x => x.user_id === uid);
        return m ? (Array.isArray(m.role_ids) ? m.role_ids : []) : undefined;
    }, [rulesRoster]);
    const senderFacts = useCallback((uid: string) => {
        const m = rulesRoster?.members.find(x => x.user_id === uid);
        return m ? memberFacts(m) : undefined;
    }, [rulesRoster]);
    const receiverRules = useReceiverRules({
        serverId: rulesServerId, channelId: activeChannel?.channel_id ?? null, userId: user?.user_id ?? null, senderRoleIds, senderFacts,
        enabled: isServerChannel && !!activeChannel,
        flag: (cid, mid) => { if (rulesServerId) flagMessageForMods(rulesServerId, cid, mid); },
    });
    // Map: display-label → full wire token. Updated whenever mentionMembers/mentionRoles load.
    // Used by buildWireText to substitute @label → <@type:id:label> just before sending.
    const mentionTokenMapRef = useRef<Record<string, string>>({});
    // Keep the send-time lookup in step with the live roster (server channels
    // only — DM/group chats seed this ref themselves from their participants).
    useEffect(() => {
        if (activeChannel) mentionTokenMapRef.current = mentionView.tokenMap;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeChannel?.server_id, mentionView.tokenMap]);
    // Map: display form (":name:", colons included) → full wire token
    // (<:name:id>). Same purpose/shape as mentionTokenMapRef, one level
    // simpler: no need to rebuild it on data load — an entry is registered
    // right when a custom emoji is picked (autocomplete or the full picker),
    // and buildEmojiWireText only ever substitutes exactly what was picked.
    // A hand-typed ":name:" that was never selected stays plain text, same
    // "gracefully degrades, no data loss" rule buildWireText documents.
    const emojiTokenMapRef = useRef<Record<string, string>>({});
    // Display text -> wire text, the ONE place the composer's `@name` / `:name:`
    // become tokens (the big-room check and the real send must agree). Mentions,
    // then emoji the person PICKED (emojiTokenMapRef), then emoji they merely
    // TYPED - resolved from My Emojis and this channel's server so `:name:` +
    // Enter sends the emoji exactly as picking it would. Order and ambiguity
    // rules: utils/composerEmojiShortcodes.ts.
    const toWireText = (display: string): string => {
        const have = new Set(personalEmojis().store.ids());
        return composerToWire(
            display,
            { mentions: mentionTokenMapRef.current, picked: emojiTokenMapRef.current },
            {
                personal: myEmojiEntries.filter(e => have.has(e.id)),
                server: serverEmojis,
                // Safety net for a complete standard `:name:` that was pasted or
                // never converted live (utils/composerShortcodeTyping).
                nativeLookup: t => lookupNativeShortcode(getNativeShortcodeIndex(), t),
            },
        );
    };
    // Typing the closing colon of a complete known name converts it in the box.
    const convertTypedShortcode = useComposerShortcodes({ serverEmojis, myEmojiEntries, emojiTokenMapRef });
    // A pick is remembered per conversation: a `:name:` picked in one server
    // must never leak into another chat's send (stale-token bug), and the
    // composer's draft survives a switch as plain `:name:` text, which the
    // typed-shortcode pass above resolves fresh.
    useEffect(() => { emojiTokenMapRef.current = {}; }, [draftConvKey]);
    // ── #channel links (utils/channelRefs.ts) ──────────────────────────────
    // The `#` picker: same popover + keys as `@`, server channels only. The
    // textarea keeps the readable `#name`; channelRefMapRef (name -> id) is
    // what becomes `channel_refs` at send time — registered on pick, seeded
    // from the message on edit, pruned to the names still in the text.
    const [channelSuggestions, setChannelSuggestions] = useState<ChannelCandidate[]>([]);
    const [channelQueryRange, setChannelQueryRange] = useState<{ start: number; end: number } | null>(null);
    const [selectedChannelIdx, setSelectedChannelIdx] = useState(0);
    const channelRefMapRef = useRef<Record<string, string>>({});
    /** Channels this reader can view in the active server, or null while the
     *  list has not loaded (or in a DM, where `#` links do not exist). */
    const linkServerId = activeChannel?.server_id ?? null;    const linkChannelsRaw = useMemo<LinkableChannel[] | null>(
        () => (linkServerId && serverChannels && serverChannels.length > 0
            ? linkableChannels(serverChannels, linkServerId)
            : null),
        [linkServerId, serverChannels],
    );
    const linkChannels = useShallowStable(linkChannelsRaw);
    const channelCandidates = useMemo(
        () => (linkServerId ? buildChannelCandidates(serverChannels, serverCategories, linkServerId) : []),
        [linkServerId, serverChannels, serverCategories],
    );
    // The message right-click menu — canonical ContextMenu primitive (portals
    // to body, viewport-clamped, own outside-click/Escape/keyboard-nav
    // handling). msgCtxOpenIdRef remembers which row opened it purely so
    // focus can return there once it closes (see the effect below) — a
    // right-click does not reliably move focus on every platform, so
    // handleContextMenu focuses the row explicitly on open.
    const msgContextMenu = useContextMenu();
    const msgCtxOpenIdRef = useRef<string | null>(null);
    useEffect(() => {
        if (msgContextMenu.isOpen || !msgCtxOpenIdRef.current) return;
        const id = msgCtxOpenIdRef.current;
        msgCtxOpenIdRef.current = null;
        // The menu unmounts ~290ms after a pick (flash + exit animation), AFTER an
        // action like Reply has already focused the composer. Returning focus
        // unconditionally stole it back, so only do it if focus was left homeless.
        // In place: a plain focus() scrolled a tall (formatted) row's top into
        // view, so saving / pinning from this menu jumped the feed.
        const row = document.getElementById(`msg-${id}`);
        if (shouldReturnFocusToRow(document.activeElement, row)) focusRowInPlace(row);
    }, [msgContextMenu.isOpen]);
    // Ticker forces a re-render every 30s so "will be deleted in Xh" badges count down.
    const [nowTick, setNowTick] = useState(0);
    useEffect(() => {
        // Re-renders every row that draws a relative time, so it never runs while
        // the window is hidden or minimised; one catch-up tick when it comes back.
        const id = setInterval(() => { if (!document.hidden) setNowTick(t => t + 1); }, 30_000);
        const onVisible = () => { if (!document.hidden) setNowTick(t => t + 1); };
        document.addEventListener('visibilitychange', onVisible);
        return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
    }, []);
    // The key-help popover is portaled to document.body (fixed-positioned off
    // the trigger button's rect), so the trigger and the panel don't share a
    // DOM subtree — use the predicate form so clicking either counts as "inside".
    useDismissOnOutsideClick(
        (target: Node) => !!(keyHelpButtonRef.current?.contains(target) || keyHelpPopoverRef.current?.contains(target)),
        showKeyHelpPopover,
        () => setShowKeyHelpPopover(false),
    );
    // Auto-dismiss once the key arrives — don't leave a stale explanation
    // open for a channel that's no longer waiting on anything.
    useEffect(() => {
        if (!keyMissing) setShowKeyHelpPopover(false);
    }, [keyMissing]);


    // (More-menu dismissal lives inside useContextMenu — no extra wiring.)

    // Check friendship status for DMs
    useEffect(() => {
        if (!token || activeChat?.type !== 'dm' || !activeChat?.other_user_id) {
            setIsFriend(true); // group chats always allow messaging
            return;
        }
        if (!affordances.friendshipLookup) {
            // Your own self chat: friendship does not apply (and there is no row to look up).
            setIsFriend(true);
            setFriendStatus('accepted');
            return;
        }
        axios.get(apiUrl`/friends/status/${activeChat.other_user_id}`, {
            headers: { Authorization: `Bearer ${token}` }
        }).then(res => {
            setIsFriend(res.data.status === 'accepted');
            setFriendStatus(res.data.status);
        }).catch(() => {
            setIsFriend(true); // fail open
            setFriendStatus('accepted');
        });
    }, [token, activeChat?.id, activeChat?.other_user_id, activeChat?.type, affordances.friendshipLookup]);

    // Re-check friendship status when a friend:removed WS event arrives for this chat
    useEffect(() => {
        if (!friendRemovedEvent || activeChat?.type !== 'dm' || !activeChat?.other_user_id) return;
        const isRelevant =
            friendRemovedEvent.removed_by === activeChat.other_user_id ||
            friendRemovedEvent.other_user_id === activeChat.other_user_id;
        if (isRelevant) setIsFriend(false);
    }, [friendRemovedEvent, activeChat?.other_user_id, activeChat?.type]);

    // userId -> username / avatar maps, identity cache and avatar warm-up from
    // a roster. Runs on every roster CHANGE (effect below), not just on channel
    // switch: a member who joins while the server is open must resolve to a
    // name and avatar in the message list the moment they speak.
    const syncRosterIdentities = useCallback((roster: Roster) => {
        const mRes = { data: roster.members as unknown as unknown[] };
        const members: Array<{ user_id: string; username: string; discriminator: number | null }> =
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            (mRes.data as any[]).map((m: any) => ({ user_id: m.user_id, username: m.username, discriminator: m.discriminator ?? null }));

        // Populate the userId → username AND userId → avatar maps so message
        // rendering can resolve both sender names and avatars. Without these,
        // server channel messages fall back to truncated user-IDs and the
        // generic fallback avatar — these maps are only otherwise populated
        // by the DM device-list path which doesn't fire for server channels.
        // PERF: unchanged maps keep their identity — these feed every
        // message row's dependency token (MemoRow), and on a channel switch
        // within a server they are usually already populated (identity
        // cache / previous fetch), so a fresh copy re-rendered every row.
        setUserIdToUsername(prev => {
            let next: Record<string, string> | null = null;
            for (const m of members) {
                if (m.user_id && m.username && prev[m.user_id] !== m.username) (next ??= { ...prev })[m.user_id] = m.username;
            }
            return next ?? prev;
        });
        rememberIdentities(mRes.data as Array<{ user_id?: string | null; avatar_url?: string | null; username?: string | null }>);
        setUserIdToAvatar(prev => {
            let next: Record<string, string> | null = null;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            for (const m of mRes.data as any[]) {
                // Avatar can be null/empty for users who haven't set one — only
                // overwrite when we have an actual attachment id. EncryptedAvatar
                // handles the null case with its fallback initial.
                if (m.user_id && m.avatar_url && prev[m.user_id] !== m.avatar_url) (next ??= { ...prev })[m.user_id] = m.avatar_url;
            }
            return next ?? prev;
        });

        // Pre-warm the avatar memory cache for every member. NOT awaited:
        // this used to sit inside the loading gate, so the first channel
        // opened in a server each session held its messages behind a
        // spinner until every member avatar had finished two REST calls and
        // a decrypt, or until the 5 s timeout — seconds of stall to buy a
        // fallback-icon flash. useAvatarWarming warms these in the
        // background ahead of time, and the flash it was avoiding is a
        // 180 ms cross-fade inside an identically-sized box (see
        // EncryptedAvatar), so the trade was the wrong way round. This
        // still runs, it just no longer blocks the paint.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
        const avatarIds = (mRes.data as any[]).map((m: any) => m.avatar_url).filter(Boolean);
        // BACKGROUND lane, not foreground: a big server has thousands of members and most never post in this
        // channel. As foreground work this queue competed with the pictures actually on screen for the request
        // gate and the load slots, which is how chat avatars took ages (owner 2026-12-18). The rows on screen load
        // through the hook, ahead of this; this still fills the cache behind them, paced, and from disk for free.
        if (token) void preloadAvatarsBackground(avatarIds, token);
    }, [token]);
    const liveMentionRoster = useServerRoster(activeChannel?.server_id);
    // userId -> gradient end colour for author names (gradient role colours).
    // Role ICONS are deliberately NOT shown in chat (owner 2026-11-22).
    const memberRoleSecondary = useMemo(
        () => (activeChannel && liveMentionRoster
            ? buildMemberRoleSecondary(liveMentionRoster.members, liveMentionRoster.roles)
            : NO_ROLE_SECONDARY),
        [activeChannel, liveMentionRoster],
    );
    useEffect(() => {
        if (activeChannel && liveMentionRoster) syncRosterIdentities(liveMentionRoster);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [liveMentionRoster, syncRosterIdentities]);

    // Fetch server members + roles for @mention autocomplete when in channel mode.
    useEffect(() => {
        if (!token || !activeChannel) {
            mentionTokenMapRef.current = {};
            return;
        }
        const sid = activeChannel.server_id;
        // Gate message rendering on the first fetch for this server so the user
        // never sees "Unknown User". Subsequent channel switches within the same
        // server skip the gate because the maps are already populated.
        const isFirstFetch = !fetchedServerIds.current.has(sid);
        if (isFirstFetch) setMembersFetching(true);
        // The roster comes from the shared roster cache (the same one the
        // server panel renders from): a cached server applies immediately —
        // which also lifts the first-fetch gate in the same tick — and the
        // revalidation below only re-applies if something changed. It also
        // means a channel switch no longer re-requests members + roles when the
        // panel (or the previous channel) fetched them seconds ago, and a cold
        // open shares ONE request pair with the panel instead of making its own.
        const applyRoster = (roster: Roster) => {
            syncRosterIdentities(roster);
            fetchedServerIds.current.add(sid);
            if (isFirstFetch) setMembersFetching(false);
        };
        const cachedRoster = peekRoster(sid);
        if (cachedRoster) applyRoster(cachedRoster);
        refreshRoster(sid, token).then(roster => {
            if (roster && roster !== cachedRoster) applyRoster(roster);
            else if (!roster && isFirstFetch) setMembersFetching(false);
        }).catch(() => {
            if (isFirstFetch) setMembersFetching(false);
        });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the channel id only; activeChannel and syncRosterIdentities change identity per render, so re-running would refetch the roster on every render
    }, [token, activeChannel?.channel_id]);

    const applyCallStatuses = useCallback((statuses: Record<string, CallStatusEntry>) => {
        setCallDurations(prev => {
            const next = mergeCallStatuses(prev, statuses);
            if (next !== prev) callDurationsRef.current = next;
            return next;
        });
    }, []);

    // Bulk fetch Call Durations for UI History rendering
    useEffect(() => {
        if (!token || !activeChat || messages.length === 0) return;
        
        const fetchDurations = async () => {
            const callIds = Array.from(new Set(messages
                .filter(m => m.content?.type === 'call_key' && m.content?.call_id)
                .map(m => m.content!.call_id)));
            
            const missingOrActiveIds = callIds.filter(id => {
                const cstate = callDurationsRef.current[id];
                return !cstate || cstate.active;
            });
            
            if (missingOrActiveIds.length === 0) return;

            try {
                const res = await axios.post(`${API_BASE}/calls/bulk_status`, { session_ids: missingOrActiveIds }, {
                    headers: { Authorization: `Bearer ${token}` }
                });
                
                applyCallStatuses(res.data);
            } catch {
                // Silently fails polling
            }
        };
        fetchDurations();
    // Depends on activeChat's IDENTITY, not the object: server channels pass a
    // synthetic activeChat, and any caller building that inline would re-fire
    // this POST on every one of its renders. Nothing below reads a field other
    // than the id (via the guard above), so the id is the whole dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [messages, token, activeChat?.id]);

    // Poll the server while any call is marked active (the running clock itself
    // is LiveCallDuration's).
    useActiveCallStatusPoll(token, callDurationsRef, applyCallStatuses);

    // Call-key rotation used to live here (initiator-only, 10 minutes, tied to
    // this pane being mounted on the call's conversation). It moved to
    // hooks/useCallKeySharing.ts: the initiator rotates while connected, else
    // the connected participant with the lowest user id, from the Dashboard
    // level so it survives navigation and the initiator leaving.

    useEffect(() => {
        // Fetch all my device IDs to correctly align "isMe" bubbles for multi-device sync
        if (token) {
            axios.get(`${API_BASE}/devices`, {
                headers: { Authorization: `Bearer ${token}` }
            }).then(res => {
                if (Array.isArray(res.data)) {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
                    const ids = res.data.map((d: any) => d.device_id);
                    setMyDeviceIds(prev => setIfChanged(prev, [...ids, deviceId as string]));
                }
            }).catch(e => console.error('Failed to resolve personal devices', e));
        }
    }, [token, user?.user_id, deviceId]);

    // Build deviceId → username map for the active conversation
    useEffect(() => {
        // A server channel's id is not a conversation id: the roster route 403s for it.
        if (!token || !deviceId || !activeChat?.id || botDm || !hasConversationDeviceRoster({ id: activeChat.id, type: activeChat.type })) return;
        const cid = activeChat.id;
        const isFirstFetch = !fetchedChatIds.current.has(cid);
        // Gate message rendering on first visit to this DM/group so the user
        // never sees "Unknown User" or a missing avatar on initial load.
        if (isFirstFetch) setChatLoading(true);
        axios.get(apiUrl`/conversations/${cid}/devices`, {
            headers: { Authorization: `Bearer ${token}`, 'x-device-id': deviceId }
        }).then(async (res) => {
            if (Array.isArray(res.data)) {
                const deviceMap: Record<string, string> = {};
                const avatarMap: Record<string, string> = {};
                const userMap: Record<string, string> = {};
                const userAvatarMap: Record<string, string> = {};
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
                res.data.forEach((d: any) => {
                    deviceMap[d.device_id] = d.username;
                    avatarMap[d.device_id] = d.avatar_url;
                    // Multiple devices per user — last write wins, which is fine
                    if (d.user_id) {
                        userMap[d.user_id] = d.username;
                        userAvatarMap[d.user_id] = d.avatar_url;
                    }
                });
                // Merged, not replaced: all four maps are seeded from the
                // session peer-identity cache at mount, so a wholesale replace
                // would throw away every id and name this pane did not just
                // fetch and reintroduce the fallback flash for anyone the lazy
                // resolver had already filled in. The fresh response still wins
                // per key, so a changed avatar or handle corrects here.
                rememberIdentities(res.data as Array<{ user_id?: string | null; device_id?: string | null; avatar_url?: string | null; username?: string | null }>);
                // Replaced, not merged — this one IS the per-conversation scope.
                setConversationUserIds(new Set(Object.keys(userMap)));
                // Same identity when nothing changed (see renderMemo.mergeIfChanged).
                setDeviceToUsername(prev => mergeIfChanged(prev, deviceMap));
                setUserIdToUsername(prev => mergeIfChanged(prev, userMap));
                setDeviceToAvatar(prev => mergeIfChanged(prev, avatarMap));
                setUserIdToAvatar(prev => mergeIfChanged(prev, userAvatarMap));
                // Pre-populate mention token map for DM / group chats so that
                // @username text gets converted to wire tokens even when the
                // user doesn't explicitly pick from the autocomplete dropdown.
                // Server channels do the same thing via the members useEffect above.
                const mentionMap: Record<string, string> = {
                    everyone: '@everyone',
                    here: '@here',
                };
                for (const [uid, uname] of Object.entries(userMap)) {
                    if (uid && uname) mentionMap[uname] = `<@u:${uid}:${uname}>`;
                }
                mentionTokenMapRef.current = mentionMap;

                // Pre-warm the avatar memory cache. NOT awaited — see the same
                // change on the server-members effect above. Holding the gate
                // here cost the first open of every DM in a session however
                // long two REST calls and a decrypt per participant took; the
                // warmer covers these ahead of time and a cold one now
                // cross-fades in rather than blocking the message list.
                if (isFirstFetch) {
                    const avatarIds = res.data
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
                        .map((d: any) => d.avatar_url)
                        .filter(Boolean);
                    void preloadAvatars(avatarIds, token);
                    fetchedChatIds.current.add(cid);
                }
            }
            if (isFirstFetch) setChatLoading(false);
        }).catch(() => {
            if (isFirstFetch) setChatLoading(false);
        });
    }, [token, deviceId, activeChat?.id, activeChat?.type]); // eslint-disable-line react-hooks/exhaustive-deps -- botDm is fixed per chat id
    useEffect(() => {
        if (!botDm) return;
        setUserIdToUsername(prev => mergeIfChanged(prev, { [botDm.botUserId]: botDm.name, ...(user?.user_id ? { [user.user_id]: user.username ?? '' } : {}) }));
    }, [botDm?.botUserId, botDm?.name, user?.user_id, user?.username]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Lazy username/avatar resolver ────────────────────────────────────────
    // Catches the case where a message arrives from a user we haven't already
    // hydrated via the channel-members fetch or the conversation-devices fetch.
    // Without this, the message bubble falls back to a truncated id; with this,
    // we fire a one-time GET /v1/auth/users/:userId for the missing user and
    // patch both userIdToUsername + userIdToAvatar so every existing bubble
    // re-renders with the real name and avatar.
    //
    // Dedupe via inFlightUserFetches ref (concurrent renders won't double-fire)
    // and failedUserFetches ref (404s / deleted accounts won't retry every render).
    useEffect(() => {
        if (!token || !messages.length) return;
        const missing = new Set<string>();
        for (const msg of messages) {
            // A member-event row ("X left the server.") names a user who may
            // never have spoken - and has often just LEFT, so they are no
            // longer in the roster. A current server sends who they are WITH
            // the row (no lookup needed); only ids it did not identify (an
            // older server) are resolved here like a sender.
            const uids = isMemberEventContent(msg.content)
                ? memberEventIdsToResolve(msg.content)
                : (msg.sender_user_id ? [msg.sender_user_id] : []);
            // A claimed imported author (phase 3) shows as the claimant, who may
            // not be a member here: resolve them like a sender.
            const claimant = msg.import_mark?.claimed_user_id;
            if (typeof claimant === 'string' && claimant) uids.push(claimant);
            for (const uid of uids) {
                if (userIdToUsername[uid]) continue;
                if (inFlightUserFetches.current.has(uid)) continue;
                if (failedUserFetches.current.has(uid)) continue;
                const wait = userFetchRetry.current.get(uid);
                if (wait && wait.at > Date.now()) continue;
                missing.add(uid);
            }
        }
        if (missing.size === 0) return;
        for (const uid of missing) inFlightUserFetches.current.add(uid);
        // Fire one request per missing user. Could batch later if it becomes
        // a hot path — typical conversations have <50 unique senders.
        for (const uid of missing) {
            // Background lane of profileCache: ONE shared budget + concurrency cap,
            // a global pause on 429, and the result lands in the profile cache so
            // the card opens from it. (Direct axios.get here used to spend the
            // route's whole 60/min and 429 the card the user then opened.)
            fetchProfileForDisplay(uid, token).then(data => {
                userFetchRetry.current.delete(uid);
                if (data && data.username) {
                    rememberUserName(uid, data.username);
                    setUserIdToUsername(prev => ({ ...prev, [uid]: data.username }));
                    if (data.avatar_url) {
                        rememberUserAvatarId(uid, data.avatar_url);
                        setUserIdToAvatar(prev => ({ ...prev, [uid]: data.avatar_url as string }));
                    }
                } else {
                    // Endpoint returned null (deleted account / not found).
                    failedUserFetches.current.add(uid);
                }
            }).catch((err: unknown) => {
                // Only "no such user" is final. A 429 / busy, a 5xx or being
                // offline is retried after a delay - it used to be cached as
                // gone, which is how live accounts read "A former member".
                const gone = err instanceof ProfileUnavailableError ? err.reason === 'gone' : classifyUserLookupFailure(err) === 'gone';
                if (gone) {
                    failedUserFetches.current.add(uid);
                    userFetchRetry.current.delete(uid);
                    return;
                }
                const attempt = (userFetchRetry.current.get(uid)?.attempt ?? -1) + 1;
                const delay = userLookupRetryDelayMs(err, attempt);
                userFetchRetry.current.set(uid, { at: Date.now() + delay, attempt });
                setTimeout(() => setUserFetchRetryTick(t => t + 1), delay + 50);
            }).finally(() => {
                inFlightUserFetches.current.delete(uid);
            });
        }
    }, [messages, token, userIdToUsername, userFetchRetryTick]);

    // Real-time avatar refresh for the maps that drive message-bubble author
    // avatars. The maps above are populated ONCE per chat-load fetch — without
    // this listener every existing bubble showing a peer's avatar stays on
    // their old image until the user navigates away and back. Patches both
    // userIdToAvatar (per-user) and walks deviceToAvatar (which is keyed on
    // device_id but ultimately resolves to the same human's avatar across
    // every device they own — we can't know which devices belong to which
    // user without the conversation/devices payload, so we just refetch it
    // when an avatar changes for a user we have an entry for. Cheap.).
    useEffect(() => {
        if (!avatarUpdatedEvent || !activeChat?.id || !token || !deviceId) return;
        const { user_id, avatar_url: newAttachmentId } = avatarUpdatedEvent;
        const hasRoster = !botDm && hasConversationDeviceRoster({ id: activeChat.id, type: activeChat.type });

        // Patch the per-user map immediately (cheap, synchronous). The session
        // cache is patched too, or the next remount would seed the stale id
        // straight back over the top of this.
        rememberUserAvatarId(user_id, newAttachmentId);
        setUserIdToAvatar(prev =>
            (user_id in prev) || prev[user_id] !== newAttachmentId
                ? { ...prev, [user_id]: newAttachmentId }
                : prev
        );

        // Refetch the device → avatar map so message bubbles keyed by
        // sender_device_id pick up the new avatar too. The endpoint returns
        // a small JSON list (one row per device); cost is negligible.
        // Channels have no conversation roster (it would 403); the per-user
        // patch above already covers them.
        if (!hasRoster) return;
        axios.get(apiUrl`/conversations/${activeChat.id}/devices`, {
            headers: { Authorization: `Bearer ${token}`, 'x-device-id': deviceId },
        }).then(res => {
            if (!Array.isArray(res.data)) return;
            const avatarMap: Record<string, string> = {};
            const userAvatarMap: Record<string, string> = {};
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
            res.data.forEach((d: any) => {
                avatarMap[d.device_id] = d.avatar_url;
                if (d.user_id) userAvatarMap[d.user_id] = d.avatar_url;
            });
            rememberIdentities(res.data as Array<{ user_id?: string | null; device_id?: string | null; avatar_url?: string | null; username?: string | null }>);
            setDeviceToAvatar(prev => mergeIfChanged(prev, avatarMap));
            setUserIdToAvatar(prev => mergeIfChanged(prev, userAvatarMap));
        }).catch(() => { /* not fatal — userIdToAvatar patch above still applied */ });
    }, [avatarUpdatedEvent, activeChat?.id, activeChat?.type, token, deviceId]);

    // Pagination resets automatically inside useMessagePagination when activeChat.id changes.

    // Auto-focus input after send — guarded so it never fires on first mount
    useEffect(() => {
        if (!sending && hasSentOnce.current) inputRef.current?.focus();
    }, [sending]);

    // true  = new content should keep the view pinned to the bottom.
    // false = user has scrolled up; stop following until they return.
    const followBottomRef = useRef(true);
    const isAtBottomRef   = useRef(true);
    const trimTimerRef    = useRef<number | null>(null);
    const paginationRef   = useRef(pagination);
    paginationRef.current = pagination;
    useEffect(() => () => { if (trimTimerRef.current !== null) window.clearTimeout(trimTimerRef.current); }, []);
    const [showScrollBtn, setShowScrollBtnState] = useState(false);
    // Called on EVERY scroll event (checkBottom), almost always with the value it already has. React only skips a
    // same-value set cheaply while the pane has no other update pending; during a scroll it usually has one (a
    // window page, a late image), so each of those calls re-ran the whole ChatPane body and bailed out after it:
    // 11 of 26 pane renders in 8,000 px of feed-bench scrolling. The ref makes a same-value call free.
    const showScrollBtnRef = useRef(false);
    const setShowScrollBtn = useCallback((v: boolean) => {
        if (showScrollBtnRef.current === v) return;
        showScrollBtnRef.current = v;
        setShowScrollBtnState(v);
    }, []);

    // ── Unseen messages while scrolled up (the top NewMessagesBar) ────────────
    // Ids of rows that landed at the end of the feed while the reader was
    // scrolled up, in arrival order, tagged with the chat they belong to (so a
    // chat switch drops them by derivation, before any effect runs). The bar's
    // count is how many of them are still in the list (a deleted one stops
    // counting); clicking it jumps to the first. Decision + counting rules:
    // utils/feedScrollDecision.ts (shouldFollow / countsAsUnseen / appendedRows).
    const [unseenState, setUnseenState] = useState<{ chat: string | null; ids: string[] }>({ chat: null, ids: [] });
    const clearUnseen = useCallback(() => {
        setUnseenState(s => (s.ids.length ? { chat: null, ids: [] } : s));
    }, []);
    // The last row before the latest change (per chat), so a commit can tell
    // rows APPENDED at the end apart from history inserted above.
    const lastRowMarkRef = useRef<{ chat: string | null; mark: LastRowMark | null }>({ chat: null, mark: null });

    // ── Reading anchor: hold the row being read still while scrolled up ───────
    // The feed disables Chromium's own scroll anchoring (overflow-anchor: none,
    // see the feed element), so nothing used to compensate when content above
    // the reader changed height: an image decoding, a link card arriving, an
    // edit or a reaction on a row above. This is that compensation, done by
    // hand: the first visible row and its offset from the feed's top edge,
    // re-captured on every user scroll, and re-measured after every commit and
    // every content resize; scrollTop is corrected by exactly its drift.
    // Inactive while following the bottom (the bottom snaps own that case).
    const readAnchorRef = useRef<{ msgId: string; top: number } | null>(null);

    // Tracks the last scrollTop value we personally set or confirmed (via a snap,
    // a layout effect, or an onScroll event). Used to detect user-initiated scrolls
    // synchronously inside useLayoutEffect, before the async onScroll event fires.
    const lastKnownScrollTopRef = useRef(0);
    // Records the scrollTop at the moment of our last deliberate snap-to-bottom.
    // Unlike lastKnownScrollTopRef this is NEVER updated by onScroll — only by
    // our own snaps. This makes it a stable baseline for the RAF comparison:
    // if el.scrollTop has moved more than 30 px below it, the user scrolled away.
    const lastSnapBottomRef = useRef(0);
    // Guards against scheduling multiple concurrent RAF snaps for objectUrls updates.
    const snapScheduledRef = useRef(false);

    // ── In-place-edit viewport anchor ─────────────────────────────────────────
    // Set by the submit handler when a bare text edit is dispatched while the
    // user is scrolled up. Holds the edited row's top edge relative to the feed
    // viewport, measured BEFORE the edit commits; the layout effect further down
    // re-measures that same row afterwards and corrects scrollTop by the drift,
    // so the row the user was looking at does not move even when the edit makes
    // it taller/shorter or the composer's "Editing Message" strip unmounts.
    // The row carries `id={`msg-${msg.id}`}` and a stable React key (its
    // identity, utils/messageEntrance.ts), so it is the same DOM node before
    // and after an edit — no remount to fight.
    const editAnchorRef = useRef<{ msgId: string; rowTop: number } | null>(null);
    const findMsgRow = (msgId: string): HTMLElement | null => {
        const el = feedRef.current;
        if (!el) return null;
        try { return el.querySelector<HTMLElement>(`#msg-${CSS.escape(msgId)}`); }
        catch { return null; }
    };
    const captureEditAnchor = (msgId: string) => {
        const el = feedRef.current;
        const row = findMsgRow(msgId);
        if (!el || !row) { editAnchorRef.current = null; return; }
        editAnchorRef.current = {
            msgId,
            rowTop: row.getBoundingClientRect().top - el.getBoundingClientRect().top,
        };
    };

    // ── Reveal new messages with a FLIP slide ─────────────────────────────────
    // When a message is appended the feed must end up scrolled to the bottom, but
    // we don't want the existing text to *jump* up to make room. We use the FLIP
    // technique: snap scrollTop to the final bottom instantly (Last), then offset
    // the message column DOWN by exactly how far it shifted (Invert) so it looks
    // unchanged, then transition that offset to zero (Play) — the column slides up
    // smoothly into place and the new message rises into view from the bottom.
    // This is immune to scroll-anchoring / row-height / overflow quirks because
    // the motion is a transform on the content, not an animated scroll.
    const contentRef = useRef<HTMLDivElement>(null);
    const flipCleanupRef = useRef<(() => void) | null>(null);
    // Content height at the last reveal, so we can measure how much a new message
    // grew the column — works whether the feed scrolls (overflow) or just makes
    // room by shrinking the mt-auto margin (short list), unlike a scrollTop delta.
    const lastSeenScrollHeightRef = useRef(0);
    const revealNewMessage = useCallback(() => {
        const el = feedRef.current;
        const c = contentRef.current;
        if (!el) return;
        const delta = el.scrollHeight - lastSeenScrollHeightRef.current; // column growth
        lastSeenScrollHeightRef.current = el.scrollHeight;
        // Land on the true bottom immediately (final state) for the overflow case.
        const newBottom = el.scrollHeight - el.clientHeight;
        el.scrollTop = el.scrollHeight;
        lastKnownScrollTopRef.current = newBottom;
        lastSnapBottomRef.current = newBottom;
        // Only FLIP for a sane, on-screen-sized growth (skip giant images / pagination / first paint).
        if (!c || delta <= 2 || delta >= el.clientHeight) return;
        if (flipCleanupRef.current) flipCleanupRef.current();
        // The column is promoted to its own compositor layer ONLY while it slides.
        // It used to carry `will-change: transform` permanently, and Chromium never
        // gives a will-change:transform layer LCD (ClearType/subpixel) text
        // antialiasing - it falls back to greyscale, so all chat text looked soft.
        // Every style set here is cleared in onEnd, leaving the text in the opaque
        // pane's own layer where it gets subpixel AA again.
        c.style.willChange = 'transform';
        c.style.transition = 'none';
        c.style.transform = `translateY(${delta}px)`;
        void c.offsetHeight; // force reflow so the invert paints before we play
        c.style.transition = 'transform .42s cubic-bezier(.22, 1, .36, 1)';
        c.style.transform = 'translateY(0)';
        const onEnd = (e?: TransitionEvent) => {
            // transitionend bubbles: a row's own hover/background transition must
            // not end the column's slide early.
            if (e && (e.target !== c || e.propertyName !== 'transform')) return;
            c.style.transition = '';
            c.style.transform = '';
            c.style.willChange = '';
            c.removeEventListener('transitionend', onEnd);
            flipCleanupRef.current = null;
        };
        c.addEventListener('transitionend', onEnd);
        flipCleanupRef.current = () => onEnd();
    }, []);
    useEffect(() => () => { if (flipCleanupRef.current) flipCleanupRef.current(); }, []);

    // ── Dynamic composer clearance ────────────────────────────────────────────
    // The composer floats absolutely over the feed, so the feed needs a bottom
    // spacer tall enough that the last message clears it. A fixed spacer wastes
    // space for a one-line composer and is too short when staged files / a reply
    // strip inflate it — so measure the composer and size the spacer to match.
    const composerWrapRef = useRef<HTMLDivElement>(null);
    const [composerH, setComposerH] = useState(64);
    useEffect(() => {
        const node = composerWrapRef.current;
        if (!node || typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(() => setComposerH(node.offsetHeight));
        ro.observe(node);
        setComposerH(node.offsetHeight);
        return () => ro.disconnect();
    }, [activeChat?.id, activeChannel?.channel_id]);

    // Recompute "are we at the bottom?" on every scroll event.
    // Simple distance check — no direction tracking needed (that caused races with
    // the old RAF loop updating prevScrollTopRef from its own scrollTop mutations).
    // `programmatic`: this scroll event is the echo of a scrollTop we set
    // ourselves (a correction or a snap), not the reader moving.
    const checkBottom = (programmatic = false) => {
        const el = feedRef.current;
        if (!el) return;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        // More than 120 px from bottom → user scrolled away, stop following.
        // Within 60 px → user is at (or returned to) the bottom, re-engage.
        // (utils/feedScrollDecision.ts followAfterScroll — hysteresis between.)
        const wasFollowing = followBottomRef.current;
        // A window that stops short of the newest row has its DOM bottom somewhere in the history: being at THAT
        // is not being at the present (the end is extended as the reader nears it, see maintainFeedWindow).
        const bounded = paginationRef.current.hasNewer;
        followBottomRef.current = bounded ? false : followAfterScroll(wasFollowing, dist);
        isAtBottomRef.current = !bounded && dist < 120;
        setShowScrollBtn(dist > 1500 || bounded);
        if (wasFollowing && !followBottomRef.current) {
            // Scrolled away: stop the default window following new messages, so
            // one arriving cannot push a row off the top of the window (and the
            // reader's place with it).
            pagination.freeze();
        }
        if (!followBottomRef.current || pagination.visibleCount <= TRIM_ABOVE_ROWS) {
            if (trimTimerRef.current !== null) { window.clearTimeout(trimTimerRef.current); trimTimerRef.current = null; }
        } else if (trimTimerRef.current === null && !chatSearch.trim()) {
            // Back at the bottom with a long window mounted: once the feed has
            // been still for a moment, drop the rows far above (the window
            // returns to the newest page). Nothing on screen moves: the rows
            // removed are above the reader, and the feed is re-pinned below.
            trimTimerRef.current = window.setTimeout(() => {
                trimTimerRef.current = null;
                const feed = feedRef.current;
                if (!feed || !followBottomRef.current) return;
                if (feed.scrollHeight - feed.scrollTop - feed.clientHeight > 8) return;
                paginationRef.current.release();
                requestAnimationFrame(() => requestAnimationFrame(() => {
                    const f = feedRef.current;
                    if (f && followBottomRef.current) f.scrollTop = f.scrollHeight;
                }));
            }, 900);
        }
        if (followBottomRef.current) {
            // Back at the bottom: everything is seen, and the FLIP reveal's
            // baseline is the feed as it is now (not as it was before the
            // reader scrolled away, which would animate all the growth since).
            readAnchorRef.current = null;
            lastSeenScrollHeightRef.current = el.scrollHeight;
            clearUnseen();
        } else if (programmatic && readAnchorRef.current) {
            // Our own correction's echo arrives a frame later, and the layout
            // may have changed again in between (an image decoding). Capturing
            // here would adopt that uncorrected layout as "where the reader
            // is"; correct against the anchor we already hold instead.
            holdReadAnchor();
        } else {
            captureReadAnchor();
        }
    };

    /**
     * Keep the mounted window near the reader (window past the reader's reach is un-mounted; see utils/feedWindow).
     * Below: another page is mounted as the reader nears the window's end (instant, rows land under the fold, nothing
     * above moves). Far rows above and below go after the feed has been still for a moment; the rows removed above
     * shift what is under the reader, so the reading anchor is re-captured first and holdReadAnchor (every commit)
     * puts the row back exactly where it was.
     */
    const windowTrimTimerRef = useRef<number | null>(null);
    const maintainFeedWindow = () => {
        const el = feedRef.current;
        if (!el || chatSearch.trim()) return;
        if (paginationRef.current.hasNewer && needsMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight, el.clientHeight)) {
            paginationRef.current.loadNewer();
        }
        // A throttle, not a debounce: a reader who never stops scrolling must still get the far rows released.
        if (windowTrimTimerRef.current === null) windowTrimTimerRef.current = window.setTimeout(trimFeedWindow, 250);
    };
    const trimFeedWindow = () => {
        windowTrimTimerRef.current = null;
        const el = feedRef.current;
        if (!el || chatSearch.trim() || followBottomRef.current) return;
        // Something else owns the viewport right now (a jump, its smooth scroll, the FLIP slide): try again shortly.
        if (pendingScrollMsgIdRef.current || feedNow() < jumpScrollUntilRef.current || flipCleanupRef.current) {
            windowTrimTimerRef.current = window.setTimeout(trimFeedWindow, 400);
            return;
        }
        // Mid-flick: the trim's commit would land in the scroll; take it in the next pause (bounded, see deferTrim).
        if (deferTrim(feedNow() - lastReaderScrollAtRef.current, paginationRef.current.visibleCount)) {
            windowTrimTimerRef.current = window.setTimeout(trimFeedWindow, 250);
            return;
        }
        const fr = el.getBoundingClientRect();
        const boxes = Array.from(el.querySelectorAll<HTMLElement>('[id^="msg-"]')).map(row => {
            const r = row.getBoundingClientRect();
            return { id: row.id.slice(4), top: r.top - fr.top, bottom: r.bottom - fr.top };
        });
        const { aboveId, belowId } = feedTrims(boxes, el.clientHeight);
        if (!aboveId && !belowId) return;
        // Fresh anchor either way: the commit's hold-the-reader pass would otherwise measure against the last scroll
        // EVENT's position and undo whatever the reader scrolled since (rows removed below move nothing).
        captureReadAnchor();
        if (aboveId) paginationRef.current.trimAbove(aboveId);
        if (belowId) paginationRef.current.trimBelow(belowId);
    };
    useEffect(() => () => { if (windowTrimTimerRef.current !== null) window.clearTimeout(windowTrimTimerRef.current); }, []);


    /**
     * Remember the row being read and its offset from the feed's top edge: the
     * first row that STARTS inside the viewport. Not the first one merely
     * peeking in at the top: that row is cut off, so it is not what the reader
     * is reading, and if it is the one that changes (its image decoding) its
     * top edge stays put while everything visible below it moves. A row taller
     * than the whole viewport is the only one in view, so it is the fallback.
     */
    const captureReadAnchor = () => {
        const feed = feedRef.current;
        if (!feed) return;
        const fr = feed.getBoundingClientRect();
        let peeking: { msgId: string; top: number } | null = null;
        for (const row of Array.from(feed.querySelectorAll<HTMLElement>('[id^="msg-"]'))) {
            const r = row.getBoundingClientRect();
            if (r.bottom <= fr.top) continue;
            if (r.top >= fr.top && r.top < fr.bottom) {
                readAnchorRef.current = { msgId: row.id.slice(4), top: r.top - fr.top };
                return;
            }
            if (!peeking) peeking = { msgId: row.id.slice(4), top: r.top - fr.top };
            if (r.top >= fr.bottom) break;
        }
        readAnchorRef.current = peeking;
    };

    /**
     * Idle warm-up of the next page (utils/feedWindow shouldWarm). Mounting a history page is one long block on a slow
     * PC (20 rich rows: render, DOM, layout), and it used to start only when the reader hit the window's edge, i.e. in
     * the middle of their scroll. Once the feed has been still for FEED_WARM_QUIET_MS within 1.5 screens of an edge,
     * the next page is mounted in idle time, so it is already there when the reader scrolls on. A reader who never
     * pauses still gets the page at the edge, exactly as before. Rows land above the reader through the same
     * load-earlier correction as the edge path, so nothing on screen moves.
     */
    const warmTimerRef = useRef<number | null>(null);
    const warmIdleRef = useRef<number | null>(null);
    const warmNow = () => {
        const el = feedRef.current;
        const p = paginationRef.current;
        if (!el || chatSearch.trim() || keyWait.holdList || followBottomRef.current) return;
        // Something else owns the viewport (a jump, its smooth scroll, the FLIP slide): it gets the next pause.
        if (pendingScrollMsgIdRef.current || feedNow() < jumpScrollUntilRef.current || flipCleanupRef.current) return;
        if (p.hasMore && preservedScrollHeightRef.current === null && shouldWarm(el.scrollTop, el.clientHeight)) {
            captureReadAnchor();
            preservedScrollHeightRef.current = el.scrollHeight;
            p.loadMore();
        } else if (p.hasNewer && shouldWarm(el.scrollHeight - el.scrollTop - el.clientHeight, el.clientHeight)) {
            p.loadNewer();
        }
    };
    // The timers below run the LATEST warmNow (this render's chatSearch / keyWait), not the one they were armed with.
    const warmNowRef = useRef(warmNow);
    useLayoutEffect(() => { warmNowRef.current = warmNow; });
    const cancelWarm = () => {
        if (warmTimerRef.current !== null) { window.clearTimeout(warmTimerRef.current); warmTimerRef.current = null; }
        if (warmIdleRef.current !== null) {
            if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(warmIdleRef.current);
            else window.clearTimeout(warmIdleRef.current);
            warmIdleRef.current = null;
        }
    };
    /** (Re)start the quiet timer: called on every scroll and after every window change, so warm-ups chain through a long pause. */
    const scheduleWarm = () => {
        cancelWarm();
        warmTimerRef.current = window.setTimeout(() => {
            warmTimerRef.current = null;
            const run = () => { warmIdleRef.current = null; warmNowRef.current(); };
            warmIdleRef.current = typeof window.requestIdleCallback === 'function'
                ? window.requestIdleCallback(run, { timeout: 2000 })
                : window.setTimeout(run, 0);
        }, FEED_WARM_QUIET_MS);
    };
    useEffect(() => cancelWarm, []);

    /**
     * Correct scrollTop so the reading-anchor row sits exactly where it was.
     * Yields to everything that owns the viewport on purpose: following the
     * bottom, a jump-to-message (and its smooth scroll), and the FLIP slide
     * (a transform the row's measured position includes while it plays).
     */
    const holdReadAnchor = () => {
        const el = feedRef.current;
        const anchor = readAnchorRef.current;
        if (!el || !anchor) return;
        if (followBottomRef.current || pendingScrollMsgIdRef.current) return;
        if (feedNow() < jumpScrollUntilRef.current || flipCleanupRef.current) return;
        const row = findMsgRow(anchor.msgId);
        if (!row) { captureReadAnchor(); return; }     // the row left the list: re-anchor, don't guess
        const feedTop = el.getBoundingClientRect().top;
        const next = correctedScrollTop({
            scrollTop:    el.scrollTop,
            maxScrollTop: el.scrollHeight - el.clientHeight,
            rowTopBefore: anchor.top,
            rowTopAfter:  row.getBoundingClientRect().top - feedTop,
        });
        if (next !== el.scrollTop) {
            el.scrollTop = next;
            lastKnownScrollTopRef.current = el.scrollTop;
        }
        // Where it really is now (a clamped correction could not go all the way).
        anchor.top = row.getBoundingClientRect().top - feedTop;
    };

    // ── Snap to bottom on chat switch ────────────────────────────────────────
    // Fires exactly once per chat, not on every messages update.
    useEffect(() => {
        // Cancel any RAF snap that was scheduled for the previous chat so it
        // can't misfire with a stale topAtSchedule baseline.
        snapScheduledRef.current = false;
        const el = feedRef.current;
        if (!el) return;
        el.scrollTop                  = el.scrollHeight;
        lastKnownScrollTopRef.current = el.scrollHeight - el.clientHeight;
        lastSnapBottomRef.current     = el.scrollHeight - el.clientHeight;
        lastSeenScrollHeightRef.current = el.scrollHeight;
        followBottomRef.current       = true;
        isAtBottomRef.current         = true;
        readAnchorRef.current         = null;
        setShowScrollBtn(false);
        clearUnseen();
    }, [activeChat?.id, clearUnseen, setShowScrollBtn]);

    // ── Snap to bottom after loading gate lifts ───────────────────────────────
    // chatLoading / membersFetching block message rendering while avatars
    // preload. The activeChat?.id snap above fires while the feed is empty
    // (scrollHeight tiny). When the gate drops, messages render below the fold
    // but scrollTop stays at 0. This effect detects the false→true→false
    // transition and re-snaps once messages are in the DOM.
    const wasLoadingRef = useRef(false);
    useLayoutEffect(() => {
        // The key-wait layer holds the list back like a loading gate: when it
        // hands over, the list mounts and snaps to the bottom before paint.
        const isLoading = chatLoading || membersFetching || messagesFetching || keyWait.holdList;
        if (isLoading) { wasLoadingRef.current = true; return; }
        if (!wasLoadingRef.current) return;
        wasLoadingRef.current = false;
        const el = feedRef.current;
        if (!el) return;
        el.scrollTop                  = el.scrollHeight;
        lastKnownScrollTopRef.current = el.scrollHeight - el.clientHeight;
        lastSnapBottomRef.current     = el.scrollHeight - el.clientHeight;
        lastSeenScrollHeightRef.current = el.scrollHeight;
        followBottomRef.current       = true;
        isAtBottomRef.current         = true;
        readAnchorRef.current         = null;
        setShowScrollBtn(false);
        clearUnseen();
    }, [chatLoading, membersFetching, messagesFetching, keyWait.holdList, clearUnseen, setShowScrollBtn]);

    // ── A new row landed at the end: follow it, or hold and count it ─────────
    // This effect used to be "snap to bottom on every new message (any
    // sender)": it re-engaged followBottomRef and ran the FLIP reveal for
    // EVERY new last row, so a reader scrolled up in history was dragged to
    // the bottom whenever anyone posted or a member joined (owner, 2026-11-26:
    // "it jumps you down to the bottom … just have a small thing that says
    // jump to new message … at the top"). Now (utils/feedScrollDecision.ts):
    //   - the reader's OWN send follows to the bottom, wherever they were;
    //   - anything else follows only a reader who was already following;
    //   - otherwise the viewport does not move (the window is frozen and the
    //     reading anchor holds the row being read), and the new rows that
    //     count as messages feed the top NewMessagesBar.
    // Keyed on the last message's stable IDENTITY (utils/messageEntrance.ts)
    // so it does not re-run when the array reference changes for unrelated
    // reasons (edits, reactions, attachment-key resolution) — nor when the
    // SAME message is confirmed, swaps its client id for the server's, takes
    // the server's time, or is re-sorted. On a chat switch the gate only
    // records (the chat-switch effect above is the canonical snap-on-mount).
    const [revealGate] = useState<RevealGate>(createRevealGate);
    const rowIsMine = (m: { sender_user_id?: string | null; sender_device_id?: string | null }): boolean =>
        m.sender_user_id ? m.sender_user_id === user?.user_id : myDeviceIds.has(m.sender_device_id ?? '');
    useLayoutEffect(() => {
        const chatId = activeChat?.id ?? null;
        const last = messages[messages.length - 1];
        const lastMsgKey = last ? messageRowKey(last, deviceId, 'no-id') : null;
        const prev = lastRowMarkRef.current;
        const prevMark = prev.chat === chatId ? prev.mark : null;
        lastRowMarkRef.current = {
            chat: chatId,
            mark: last && lastMsgKey ? { key: lastMsgKey, ts: typeof last.timestamp === 'number' ? last.timestamp : Date.parse(last.timestamp ?? '') } : null,
        };
        if (!revealGate.check(chatId, lastMsgKey)) return;

        const el = feedRef.current;
        if (!el) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
        const arrived = appendedRows<any>(messages, prevMark, (m) => messageRowKey(m, deviceId, 'no-id'));
        // An own send from THIS device (its optimistic row or its echo). A row
        // from my other device is mine for counting, but I did not just send it here.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
        const ownSend = (arrived.length ? arrived : [last]).some((m: any) => m?.sender_device_id === deviceId);
        const cause = ownSend ? 'own-send' : last?.content?.type === 'system' ? 'system-row' : 'incoming-message';
        if (shouldFollow({ cause, wasFollowing: followBottomRef.current })) {
            followBottomRef.current       = true;
            isAtBottomRef.current         = true;
            readAnchorRef.current         = null;
            setShowScrollBtn(false);
            clearUnseen();
            // FLIP slide-up to reveal the new message instead of snapping.
            revealNewMessage();
            return;
        }
        // Scrolled up: stay put, count what arrived.
        const fresh = arrived
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
            .filter((m: any) => typeof m?.id === 'string' && countsAsUnseen(m, rowIsMine(m)))
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
            .map((m: any) => m.id as string);
        if (fresh.length) {
            setUnseenState(s => {
                const base = s.chat === chatId ? s.ids : [];
                const add = fresh.filter(id => !base.includes(id));
                return add.length ? { chat: chatId, ids: [...base, ...add] } : s;
            });
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [messages, activeChat?.id]);

    // The bar's view of the unseen ids: only those still in the list (a deleted
    // or hidden row stops counting), in feed order for "the first one".
    const unseenView = useMemo(() => {
        const chatId = activeChat?.id ?? null;
        if (unseenState.chat !== chatId || unseenState.ids.length === 0) return null;
        const want = new Set(unseenState.ids);
        let count = 0;
        let first: { id: string; ms: number } | null = null;
        for (const m of messages) {
            if (!want.has(m.id)) continue;
            if (m.content?.type === 'system' && hiddenSystemRowIds.includes(m.id)) continue;
            count++;
            if (!first) first = { id: m.id, ms: typeof m.timestamp === 'number' ? m.timestamp : Date.parse(m.timestamp ?? '') };
        }
        return count ? { count, first: first! } : null;
    }, [unseenState, messages, activeChat?.id, hiddenSystemRowIds]);
    const newMessagesText = unseenView
        ? newMessagesLabel(unseenView.count, unseenView.first.ms, ms => formatHourMinute(new Date(ms)))
        : null;

    /** "Jump to present": straight to the bottom, following again. */
    const jumpToPresent = () => {
        // The newest page only: whatever was mounted between the reader and the present is not needed for a snap.
        paginationRef.current.release();
        followBottomRef.current = true;
        isAtBottomRef.current   = true;
        readAnchorRef.current   = null;
        setShowScrollBtn(false);
        clearUnseen();
        const el = feedRef.current;
        if (el) {
            el.scrollTop                  = el.scrollHeight;
            lastKnownScrollTopRef.current = el.scrollHeight - el.clientHeight;
            lastSnapBottomRef.current     = el.scrollHeight - el.clientHeight;
            lastSeenScrollHeightRef.current = el.scrollHeight;
        }
    };

    /**
     * The bar's "Jump": to the FIRST unseen message, placed just under the top
     * edge, so the reader reads what they missed in order. When everything new
     * fits on screen, that position is past the end of the feed and the
     * scroll lands on the bottom, which re-engages following (checkBottom).
     * Jumping straight to the bottom instead would skip past the earliest
     * unseen messages whenever more than a screenful arrived.
     */
    const jumpToFirstUnseen = () => {
        const el = feedRef.current;
        const id = unseenView?.first.id;
        clearUnseen();
        const row = id ? findMsgRow(id) : null;
        if (!el || !row) { jumpToPresent(); return; }
        const max = el.scrollHeight - el.clientHeight;
        const target = el.scrollTop + (row.getBoundingClientRect().top - el.getBoundingClientRect().top) - 12;
        if (target >= max - 1) { jumpToPresent(); }
        else {
            readAnchorRef.current = null;          // re-captured by the scroll's own events
            const reduce = prefersReducedMotion();
            // The smooth scroll owns the viewport while it runs.
            if (!reduce) jumpScrollUntilRef.current = feedNow() + 700;
            el.scrollTo({ top: Math.max(0, target), behavior: reduce ? 'auto' : 'smooth' });
        }
        row.classList.remove('cl-newmsg-landed');
        void row.offsetWidth;                       // restart the wash if it is still playing
        row.classList.add('cl-newmsg-landed');
        window.setTimeout(() => row.classList.remove('cl-newmsg-landed'), 1500);
        // The bar unmounts on click; land keyboard focus in the composer (where
        // the reader replies from) rather than on <body>.
        inputRef.current?.focus();
    };

    // Following the newest rows (an own send, a jump to present, scrolling back down) needs the window to reach
    // them: drop its end bound, then the pinned-bottom effects below snap onto the real bottom.
    useLayoutEffect(() => {
        if (followBottomRef.current && paginationRef.current.hasNewer) paginationRef.current.releaseEnd();
    });

    // After a jump or a trim the window may be longer than it needs to be and no scroll event follows.
    useEffect(() => { maintainFeedWindow(); scheduleWarm(); }, [pagination.startIdx, pagination.endIdx]);   // eslint-disable-line react-hooks/exhaustive-deps

    // ── Follow-bottom: synchronous snap for new messages ─────────────────────
    // Fires when the message poll delivers new content (~every 5 s). Polls are
    // infrequent, so the race window with the compositor's scroll delivery is
    // tiny. We also check scrollTop directly to catch any in-flight user scroll
    // that hasn't reached onScroll yet.
    useLayoutEffect(() => {
        const el = feedRef.current;
        if (!el) return;
        const currentTop = el.scrollTop;
        // If scrollTop decreased the user has started scrolling up; sync the ref
        // before onScroll arrives so we don't snap them back.
        if (currentTop < lastKnownScrollTopRef.current - 10) {
            followBottomRef.current = false;
            isAtBottomRef.current   = false;
        }
        lastKnownScrollTopRef.current = currentTop;
        if (!followBottomRef.current) return;
        el.scrollTop                  = el.scrollHeight;
        lastKnownScrollTopRef.current = el.scrollHeight - el.clientHeight;
        lastSnapBottomRef.current     = el.scrollHeight - el.clientHeight;
    }, [pagination.displayed]);

    // ── Follow-bottom: RAF-deferred snap for attachment decryption ────────────
    // objectUrls can change dozens of times in rapid succession when a chat with
    // many images is first opened. During that burst the compositor thread is
    // simultaneously processing the user's scroll gestures, but it hasn't yet
    // delivered the updated scrollTop to the main thread — so reading el.scrollTop
    // inside a synchronous useLayoutEffect still shows "bottom" even though the
    // user is already scrolling away. Deferring to requestAnimationFrame gives the
    // compositor one full frame to commit the user's position before we decide
    // whether to snap.
    //
    // Baseline: lastSnapBottomRef — the scrollTop at our LAST deliberate snap.
    // It is NEVER updated by scroll events, only by our own snaps. This means:
    //   • If the user scrolled away (el.scrollTop shrank from lastSnapBottomRef)
    //     the comparison catches it regardless of when the layout effect ran.
    //   • If content grew (scrollHeight grew, scrollTop unchanged)
    //     el.scrollTop == lastSnapBottomRef → comparison misses → we snap. ✓
    // Previous approach used topAtSchedule (current scrollTop at commit time),
    // which fails whenever the user has already scrolled before the effect runs.
    useLayoutEffect(() => {
        if (!followBottomRef.current || snapScheduledRef.current) return;
        snapScheduledRef.current = true;
        requestAnimationFrame(() => {
            snapScheduledRef.current = false;
            const el = feedRef.current;
            if (!el || !followBottomRef.current) return;
            // After one frame the compositor has committed the user's scrollTop.
            // Compare against the last position WE set (lastSnapBottomRef), not
            // against what was current when the layout effect ran.
            if (el.scrollTop < lastSnapBottomRef.current - 30) {
                followBottomRef.current       = false;
                isAtBottomRef.current         = false;
                lastKnownScrollTopRef.current = el.scrollTop;
                return;
            }
            el.scrollTop                  = el.scrollHeight;
            lastKnownScrollTopRef.current = el.scrollHeight - el.clientHeight;
            lastSnapBottomRef.current     = el.scrollHeight - el.clientHeight;
        });
    }, [objectUrls]);

    // Also catch image natural-height layout that happens after React's paint
    // (blob URLs are in memory so they load fast, but the browser still sizes
    // them asynchronously). The 'load' event fires when the image is fully sized.
    // onLoad is async (browser event), so followBottomRef is already correct by
    // then — no race to worry about here.
    useEffect(() => {
        const el = feedRef.current;
        if (!el) return;
        const onLoad = () => {
            const feedEl = feedRef.current;
            if (!feedEl || !followBottomRef.current) return;
            feedEl.scrollTop              = feedEl.scrollHeight;
            lastKnownScrollTopRef.current = feedEl.scrollHeight - feedEl.clientHeight;
            lastSnapBottomRef.current     = feedEl.scrollHeight - feedEl.clientHeight;
        };
        el.addEventListener('load', onLoad, true); // capture so we catch img load
        return () => el.removeEventListener('load', onLoad, true);
    }, []);

    // PERF: which attachments get decrypted into object URLs. It used to be
    // every attachment in the conversation's whole loaded history on every
    // open (a DM's full local history, a channel's every loaded page) — each
    // one an IndexedDB read + AES-GCM decrypt + a resident decrypted blob +
    // a pane re-render, for rows nobody could see. Now: the rows on screen,
    // one page above them (so scrolling up finds them ready — media is still
    // auto-loaded, just a page ahead instead of all at once), and pinned
    // messages (the pinned panel shows them). The rest still get their
    // ENCRYPTED bytes cached locally in the background, exactly as before, so
    // they survive the server's attachment sweep; they're decrypted when
    // scrolled near.
    const stablePinnedMsgIds = useShallowStable(pinnedMsgIds);
    const decryptScope = useMemo(() => {
        // The mounted window plus a page each side (a bounded window leaves rows below it unmounted too).
        const start = Math.max(0, pagination.startIdx - MESSAGE_PAGE_SIZE);
        const end = Math.min(messages.length, pagination.endIdx + MESSAGE_PAGE_SIZE);
        if (start === 0 && end === messages.length) return { inScope: messages, outOfScope: [] as typeof messages };
        const pinned = new Set(stablePinnedMsgIds);
        const inScope: typeof messages = [];
        const outOfScope: typeof messages = [];
        for (let i = 0; i < messages.length; i++) {
            const m = messages[i];
            if (i >= start && i < end) { inScope.push(m); continue; }
            if (m?.content?.type !== 'attachment') continue;
            (pinned.has(m.id) ? inScope : outOfScope).push(m);
        }
        return { inScope, outOfScope };
    }, [messages, pagination.startIdx, pagination.endIdx, stablePinnedMsgIds]);

    useEffect(() => {
        for (const msg of decryptScope.outOfScope) {
            const c = msg?.content as AttachmentRef | undefined;
            if (c?.attachment_id && token) backgroundCacheEncryptedAttachment(c.attachment_id, token);
        }
    }, [decryptScope, token]);

    useEffect(() => {
        // Auto-decrypt attachments when messages arrive.
        // Large files (>50MB): decrypt automatically on FIRST view, manual on revisit.
        const SEEN_KEY = 'cipherline_seen_large_attachments';
        const getSeenSet = (): Set<string> => {
            try { return new Set(JSON.parse(secureLocalStore.getItem(SEEN_KEY) || '[]')); } catch { return new Set(); }
        };
        const markSeen = (attachmentId: string) => {
            const s = getSeenSet(); s.add(attachmentId);
            secureLocalStore.setItem(SEEN_KEY, JSON.stringify([...s]));
        };

        // Hydrate the per-user "known-removed" attachment set so messages whose
        // attachments have already been swept render the gray placeholder
        // without hitting the API for another 404.
        const removedAttSet = user?.user_id ? getRemovedAttachmentIds(user.user_id) : new Set<string>();
        if (removedAttSet.size > 0) {
            setRemovedAttachmentMsgIds(prev => {
                let next: Set<string> | null = null;
                for (const msg of messages) {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                    const c = msg?.content as any;
                    if (c?.type === 'attachment' && c.attachment_id && removedAttSet.has(c.attachment_id) && !prev.has(msg.id)) {
                        if (!next) next = new Set(prev);
                        next.add(msg.id);
                    }
                }
                return next ?? prev;
            });
        }

        // Newest first: the bottom of the feed is what is on screen, so it takes
        // the decrypt slots first (see attachmentDecryptSlots).
        [...decryptScope.inScope].reverse().forEach(async (msg) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            const content = msg.content as any;
            const msgId: string = msg.id;
            // Skip attachments we already know the server doesn't have. Saves a
            // pointless 404 round-trip on every render after the first one.
            if (content?.type === 'attachment' && content.attachment_id && removedAttSet.has(content.attachment_id)) {
                return;
            }
            if (
                content.type === 'attachment' &&
                !objectUrls[msgId] &&
                !pendingObjectUrlsRef.current?.[msgId] &&
                !heldMediaRef.current.has(msgId) &&
                !manualDecryptIds.has(msgId) &&
                !autoDecryptingRef.current.has(msgId) &&
                !decryptErrors[msgId] &&
                !removedAttachmentMsgIds.has(msgId)
            ) {
                // Already decrypted this session (this chat earlier, or another
                // pane): no IndexedDB read, no decrypt, no flash of a spinner.
                const cachedUrl = content.attachment_id ? acquireDecryptedMedia(content.attachment_id) : null;
                if (cachedUrl) {
                    if (!paneMountedRef.current) { releaseDecryptedMedia(content.attachment_id); return; }
                    heldMediaRef.current.set(msgId, content.attachment_id);
                    queueObjectUrl(msgId, cachedUrl);
                    return;
                }
                if (isLocalAttachmentId(content.attachment_id)) return; // not uploaded yet: nothing to fetch
                const isLarge = content.byte_size >= LARGE_FILE_BYTES;
                if (isLarge) {
                    const seenBefore = getSeenSet().has(content.attachment_id);
                    if (seenBefore) {
                        setManualDecryptIds(prev => new Set([...prev, msgId]));
                        return;
                    }
                    // First time — mark as seen NOW (before async) so re-runs skip it
                    if (content.attachment_id) markSeen(content.attachment_id);
                }
                autoDecryptingRef.current.add(msgId);
                try {
                    await attachmentDecryptSlots.run(false, () => trackActivity('attachment:decrypt', async () => {
                        // Left this chat while queued: don't spend the slot (and
                        // a large file still counts as never viewed).
                        if (!paneMountedRef.current) {
                            if (isLarge && content.attachment_id) {
                                const s = getSeenSet(); s.delete(content.attachment_id);
                                secureLocalStore.setItem(SEEN_KEY, JSON.stringify([...s]));
                            }
                            return;
                        }
                        // Local copy first, a damaged one is dropped and refetched; a
                        // fetched copy is cached only once it decrypts (attachmentOpen).
                        const decryptedBlob = await fetchAndDecryptAttachment(content, token!, API_BASE, { fresh: autoRetryFresh.current.delete(msgId) });
                        if (content.attachment_id) {
                            const objUrl = putDecryptedMediaBlob(content.attachment_id, decryptedBlob);
                            if (!paneMountedRef.current) { releaseDecryptedMedia(content.attachment_id); return; }
                            heldMediaRef.current.set(msgId, content.attachment_id);
                            queueObjectUrl(msgId, objUrl);
                        }
                    }));
                } catch (err) {
                    console.error('Failed to decrypt and render attachment', err);
                    // If large file failed after marking seen, unmark it so user can retry manually
                    if (isLarge && content.attachment_id) {
                        const s = getSeenSet(); s.delete(content.attachment_id);
                        secureLocalStore.setItem(SEEN_KEY, JSON.stringify([...s]));
                    }
                    // 404 = the attachment has been deleted (local retention
                    // sweep OR server-side 14d MinIO sweep), on either the
                    // metadata or the blob leg — see isAttachmentGone.
                    // Treat as "no longer available" — subtle gray placeholder,
                    // no red error, no Retry button. Persist the attachment_id
                    // so subsequent renders skip the fetch entirely.
                    const is404 = isAttachmentGone(err);
                    if (is404) {
                        if (user?.user_id && content.attachment_id) {
                            markAttachmentRemoved(user.user_id, content.attachment_id);
                        }
                        setRemovedAttachmentMsgIds(prev => {
                            const n = new Set(prev); n.add(msgId); return n;
                        });
                    } else if (isLarge) {
                        // Large file genuine failure: fall back to the manual
                        // "Decrypt & View" button (less alarming than a red card).
                        setManualDecryptIds(prev => new Set([...prev, msgId]));
                    } else {
                        // One silent automatic retry (fresh copy) before the red card:
                        // a first failure right after sign-in is often transient.
                        if (!autoRetried.current.has(msgId) && !(err instanceof AttachmentDownloadError && err.code === 'aborted')) {
                            autoRetried.current.add(msgId);
                            autoRetryFresh.current.add(msgId);
                            setTimeout(() => setDecryptRetryTick(n => n + 1), 1500);
                            return;
                        }
                        const { code, message } = describeAttachmentFailure(err);
                        reportBeta('key_decrypt_failed', { scope: 'attachment', reason: code });
                        setDecryptErrors(prev => ({ ...prev, [msgId]: { code, message } }));
                    }
                } finally {
                    autoDecryptingRef.current.delete(msgId);
                }
            }
        });
    }, [messages, decryptScope, token, objectUrls, manualDecryptIds, decryptErrors, removedAttachmentMsgIds, user?.user_id, queueObjectUrl, decryptRetryTick]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    const decryptManual = async (msg: any) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
        const content = msg.content as any;
        const msgId = msg.id;

        // Clear any prior error so the error card disappears while we retry.
        setDecryptErrors(prev => {
            if (!prev[msgId]) return prev;
            const n = { ...prev }; delete n[msgId]; return n;
        });

        // Set up an AbortController so the user can cancel a stuck download.
        const aborter = new AbortController();
        decryptAbortRef.current.set(msgId, aborter);

        setDecryptingIds(prev => ({ ...prev, [msgId]: 0 }));
        try {
            // Local copy first (a damaged one is dropped and refetched); Retry
            // (fresh) always downloads again. Download is bounded by hard timeouts.
            const decryptedBlob = await fetchAndDecryptAttachment(content, token!, API_BASE, {
                fresh: manualFresh.current.delete(msgId),
                onFetching: () => setDecryptingIds(prev => ({ ...prev, [msgId]: 5 })),
                download: {
                    signal: aborter.signal,
                    onProgress: (pct) => {
                        // Reserve the last 10% for the decrypt step.
                        setDecryptingIds(prev => ({ ...prev, [msgId]: Math.min(90, Math.round(pct * 0.9)) }));
                    },
                },
            });

            // 4. Create object URL and clean up
            setDecryptingIds(prev => ({ ...prev, [msgId]: 100 }));
            adoptAttachmentUrl(msgId, content.attachment_id, putDecryptedMediaBlob(content.attachment_id, decryptedBlob));
            setManualDecryptIds(prev => { const n = new Set(prev); n.delete(msgId); return n; });
            setDecryptingIds(prev => { const n = { ...prev }; delete n[msgId]; return n; });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (err: any) {
            console.error('Manual decrypt failed', err);
            setDecryptingIds(prev => { const n = { ...prev }; delete n[msgId]; return n; });

            // Aborted = user clicked Cancel. Drop them back to the manual button
            // (no error card), since they explicitly stopped it.
            if (err instanceof AttachmentDownloadError && err.code === 'aborted') {
                setManualDecryptIds(prev => new Set([...prev, msgId]));
                return;
            }

            // 404 = retention/server-side delete — render gray "no longer
            // available" placeholder instead of the alarming red card.
            const is404 = isAttachmentGone(err);
            if (is404) {
                if (user?.user_id && content.attachment_id) {
                    markAttachmentRemoved(user.user_id, content.attachment_id);
                }
                setRemovedAttachmentMsgIds(prev => {
                    const n = new Set(prev); n.add(msgId); return n;
                });
                return;
            }

            // Surface a structured error in the UI. The error card replaces the
            // alert() that was here before — it's persistent until the user clicks
            // Retry, and it tells them WHY ("Download timed out", "HTTP 404", …).
            const { code, message } = describeAttachmentFailure(err);
            reportBeta('key_decrypt_failed', { scope: 'attachment', reason: code });
            setDecryptErrors(prev => ({ ...prev, [msgId]: { code, message } }));
        } finally {
            decryptAbortRef.current.delete(msgId);
        }
    };

    /** Cancel an in-flight manual decrypt. Re-adds the row to manualDecryptIds
     *  so the "Decrypt & View" button reappears. */
    const cancelDecrypt = (msgId: string) => {
        const a = decryptAbortRef.current.get(msgId);
        if (a) a.abort();
        decryptAbortRef.current.delete(msgId);
        setDecryptingIds(prev => { const n = { ...prev }; delete n[msgId]; return n; });
        setManualDecryptIds(prev => new Set([...prev, msgId]));
    };

    /** Retry after an error card was shown. Clears the error and re-runs the
     *  appropriate path: small files re-enter the auto-decrypt useEffect via
     *  the message list; large files go back to manual decrypt. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    const retryDecrypt = (msg: any) => {
        const msgId = msg.id;
        setDecryptErrors(prev => {
            const n = { ...prev }; delete n[msgId]; return n;
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
        const content = msg.content as any;
        const isLarge = content?.byte_size >= LARGE_FILE_BYTES;
        autoRetried.current.delete(msgId); // a user Retry earns a fresh silent retry too
        if (isLarge) {
            // Manual decrypt path.
            manualFresh.current.add(msgId);
            decryptManual(msg);
        } else {
            autoRetryFresh.current.add(msgId); // Retry means "download it again", not "re-read the same local copy"
        }
        // Small files: clearing decryptErrors above is enough — the auto-decrypt
        // useEffect's dep array includes decryptErrors, so it re-runs and tries again.
    };

    /**
     * Fire-and-forget: download the encrypted ciphertext and put it in IndexedDB.
     * Called whenever the user marks an attachment Saved (from every save entry
     * point). Idempotent — no-op if already cached. Safe to run in parallel with
     * decrypt flows; they all read the cache as source of truth.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    const ensureAttachmentCached = async (msg: any) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
        const content = msg?.content as any;
        const attId = content?.attachment_id;
        if (!attId || content?.type !== 'attachment') return;
        try {
            if (await hasEncryptedAttachment(attId)) return;
            const blob = await downloadEncryptedAttachment(attId, token!, API_BASE);
            await putEncryptedAttachment(attId, blob);
        } catch (e) {
            console.warn('[save] background cache fetch failed — attachment may still be on server for now', e);
        }
    };

    /**
     * Every change in the composer box (components/composer/RichComposer).
     * `val` is the message text (formatting as syntax — what is sent and
     * drafted); `plain` is what the box shows and `caret` an offset in it. The
     * suggestion menus read the PLAIN text, so a formatting marker never hides
     * an `@` / `#` / `:` in front of the caret.
     */
    const handleComposerChange = (val: string, { plain, caret }: { plain: string; caret: number }) => {
        setInputText(val);
        setOffLine(null);
        if (suppressTriggersRef.current) return;

        // Write-then-erase egg: remember the longest this draft ever got, and
        // when it collapses back to empty, count that as one erase.
        if (val.length === 0) {
            if (draftHighWater.current >= DRAFT_MIN_CHARS) {
                draftErases.current += 1;
                if (draftErases.current >= DRAFT_ERASED_AT) {
                    recordEggFound('draft-erased');
                    flashPlaceholder(pickRotating(DRAFT_ERASED_POOL, draftErases.current - DRAFT_ERASED_AT));
                }
            }
            draftHighWater.current = 0;
        } else if (val.length > draftHighWater.current) {
            draftHighWater.current = val.length;
        }

        // ALL CAPS detection — 6+ consecutive uppercase-only letters
        const loud = /[A-Z]{6,}/.test(plain) && plain !== plain.toLowerCase();
        setLoudInput(loud);
        if (loud) recordEggFound('caps-inflate');
        // Something to send now: the disabled-send reaction (if any) is moot.
        if (val.trim()) {
            spamTrackerRef.current.reset();
            if (spamReaction) { window.clearTimeout(spamTimerRef.current); setSpamReaction(null); }
        }

        // ── :emoji: autocomplete detection ────────────────────────────────────
        const cursor = caret;
        // Inside inline code or a code block nothing is a mention, emoji or channel.
        const inCode = inputRef.current?.caretInCode() ?? false;
        const before = inCode ? '' : plain.slice(0, cursor);
        // The closing colon of a complete `:name:` turns it into the emoji right here.
        if (!inCode) convertTypedShortcode(plain, cursor, inputRef.current);
        // Match a lone colon followed by 2+ word chars with no space since it
        const triggerMatch = before.match(/:([a-z0-9_+-]{2,})$/i);
        if (triggerMatch) {
            const query = triggerMatch[1];
            const results = searchEmojiWithCustom(query, serverEmojis, myEmojiEntries, {
                availablePersonalIds: new Set(personalEmojis().store.ids()),
            });
            if (results.length > 0) {
                setEmojiSuggestions(results);
                setEmojiQueryRange({ start: cursor - triggerMatch[0].length, end: cursor });
                setSelectedSuggestionIdx(0);
            } else {
                setEmojiSuggestions([]);
                setEmojiQueryRange(null);
            }
        } else {
            setEmojiSuggestions([]);
            setEmojiQueryRange(null);
        }

        // ── @mention autocomplete detection ─────────────────────────────────
        // Match `@` preceded by start-of-string or whitespace (lookbehind so
        // the space isn't consumed), followed by 0–32 chars that are NOT another
        // `@`, a newline, or `>`.  Allowing spaces in the query keeps the dropdown
        // open while the user types multi-word role / user names like "Server Admin".
        // A second `@` in the text closes off the current query automatically.
        const mentionMatch = before.match(/(?:^|(?<=[\s\n]))@([^@\n>]{0,32})$/);
        if (mentionMatch && !emojiQueryRange) {
            const query = mentionMatch[1].toLowerCase().trimEnd(); // trim trailing spaces before filtering
            const triggerStart = cursor - mentionMatch[0].length; // mentionMatch[0] starts with @
            const triggerEnd = cursor;

            // Build candidate list:
            // 1. @everyone / @here — gated by MENTION_EVERYONE in server channels
            //    (DMs/groups have no concept; canMention is permissive there).
            const specials: MentionSuggestion[] = canMention
                ? [
                    { type: 'everyone', id: 'everyone', label: 'everyone' },
                    { type: 'here',     id: 'here',     label: 'here' },
                ]
                : [];
            // 2. Members (from channel fetch or from DM/group userIdToUsername map)
            const memberCandidates: MentionSuggestion[] = (
                activeChannel
                    ? mentionMembers.map(m => ({
                        type: 'user' as const, id: m.user_id, label: m.username,
                        avatarId: userIdToAvatar[m.user_id] ?? null,
                        discriminator: m.discriminator,
                        nickname: serverMemberNicknames?.[m.user_id] ?? null,
                    }))
                    : Object.entries(userIdToUsername)
                        // Scoped to THIS conversation's participants, which is
                        // load-bearing rather than cosmetic. `userIdToUsername`
                        // is seeded from the session peer-identity cache so
                        // author names survive a remount, which means it holds
                        // everyone this session has resolved anywhere. Reading
                        // it wholesale here would offer a DM's @-autocomplete
                        // people who are not in the DM — both a mention token
                        // for a non-participant and a readout, from inside one
                        // conversation, of who else the account has been
                        // talking to. Name lookups elsewhere are all keyed by a
                        // sender id already present in the message list, so
                        // this is the only consumer that needs the scope.
                        .filter(([uid]) => uid !== user?.user_id && conversationUserIds.has(uid))
                        .map(([uid, un]) => ({
                            type: 'user' as const, id: uid, label: un,
                            avatarId: userIdToAvatar[uid] ?? null,
                        }))
            );
            // 3. Roles (channel mode only)
            const roleCandidates: MentionSuggestion[] = activeChannel
                ? mentionRoles.map(r => ({
                    type: 'role' as const,
                    id: r.role_id,
                    label: r.name,
                    color: r.color !== -1 ? `#${((r.color >>> 0) & 0xFFFFFF).toString(16).padStart(6, '0')}` : undefined,
                }))
                : [];

            const all: MentionSuggestion[] = [...specials, ...memberCandidates, ...roleCandidates];
            // Matches username OR server nickname; prefix hits before substring
            // hits (see utils/mentionSuggestions.ts).
            const filtered = rankMentionCandidates(all, query, 10);

            if (filtered.length > 0) {
                setMentionSuggestions(filtered);
                setMentionQueryRange({ start: triggerStart, end: triggerEnd });
                setSelectedMentionIdx(0);
            } else {
                setMentionSuggestions([]);
                setMentionQueryRange(null);
            }
        } else {
            setMentionSuggestions([]);
            setMentionQueryRange(null);
        }

        // ── #channel autocomplete detection (server channels only) ─────────
        // Trigger rules live in utils/channelRefs.detectChannelTrigger (mirror
        // the `@` rule above, plus: not inside code, not `# heading`). DMs and
        // groups have no channel list, so `#` stays plain text there.
        const channelTrigger = activeChannel ? detectChannelTrigger(before) : null;
        const channelMatches = channelTrigger ? rankChannelCandidates(channelCandidates, channelTrigger.query, 10) : [];
        if (channelTrigger && channelMatches.length > 0) {
            setChannelSuggestions(channelMatches);
            setChannelQueryRange({ start: channelTrigger.start, end: cursor });
            setSelectedChannelIdx(0);
            // `@bob #me` would otherwise leave an @ query open behind it.
            setMentionSuggestions([]);
            setMentionQueryRange(null);
        } else {
            setChannelSuggestions([]);
            setChannelQueryRange(null);
        }

        sendTypingEvent('typing:start', activeChat.id);
        // DM/group: claim this message's recipients now, while it is being
        // typed, so Enter goes straight to encrypt + POST.
        if (!botDm) if (!activeChannel && bundleReady) primeRecipients(activeChat.id);

        if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = setTimeout(() => {
            sendTypingEvent('typing:stop', activeChat.id);
        }, 3000);
    };

    const insertEmojiSuggestion = (suggestion: EmojiSuggestion) => {
        if (!emojiQueryRange) return;
        // Custom-server-emoji suggestion: insert the clean ":name:" form (not
        // the wire token — that would put a raw UUID in the textarea) and
        // register the substitution buildEmojiWireText applies at send time.
        // Same "clean display + token map" split insertMentionSuggestion
        // already uses for @mentions, for the same reason.
        const displayText = suggestion.custom || suggestion.personal ? `:${suggestion.name}:` : suggestion.native;
        if (suggestion.custom || suggestion.personal) {
            emojiTokenMapRef.current[displayText] = `<:${suggestion.name}:${suggestion.id}>`;
        }
        setEmojiSuggestions([]);
        setEmojiQueryRange(null);
        // The range is in the box's plain text; the box keeps the style around it.
        replaceInComposer(emojiQueryRange.start, emojiQueryRange.end, displayText);
    };

    /** Put a picked suggestion into the box as one undoable edit, caret after it, without reopening a menu. */
    const replaceInComposer = (start: number, end: number, text: string) => {
        const ed = inputRef.current;
        if (!ed) return;
        suppressTriggersRef.current = true;
        try { ed.replaceRange(start, end, text); } finally { suppressTriggersRef.current = false; }
        ed.focus();
    };
    /** `text` + one space over [start, end), swallowing the spaces already after it. */
    const replaceWithSpaced = (start: number, end: number, text: string) => {
        const plain = inputRef.current?.getPlain() ?? '';
        let e = end;
        while (plain[e] === ' ') e++;
        replaceInComposer(start, e, `${text} `);
    };

    const insertMentionSuggestion = (suggestion: MentionSuggestion) => {
        if (!mentionQueryRange) return;
        // What the user sees in the textarea: just @label (clean, no ID clutter)
        const displayToken = suggestion.type === 'everyone' ? '@everyone'
            : suggestion.type === 'here'    ? '@here'
            : `@${suggestion.label}`;
        // Also keep the wire-format token in the map so buildWireText can substitute later
        if (suggestion.type === 'user') {
            mentionTokenMapRef.current[suggestion.label] = `<@u:${suggestion.id}:${suggestion.label}>`;
        } else if (suggestion.type === 'role') {
            mentionTokenMapRef.current[suggestion.label] = `<@r:${suggestion.id}:${mentionTokenLabel(suggestion.label)}>`;
        }
        setMentionSuggestions([]);
        setMentionQueryRange(null);
        // Always one space after the token.
        replaceWithSpaced(mentionQueryRange.start, mentionQueryRange.end, displayToken);
    };

    const insertChannelSuggestion = (candidate: ChannelCandidate) => {
        if (!channelQueryRange) return;
        // The textarea shows the readable `#name` (which is also exactly what
        // goes on the wire); the id rides in channel_refs at send time.
        const name = candidate.channel.name;
        const displayToken = `#${name}`;
        channelRefMapRef.current[name] = candidate.channel.channel_id;
        setChannelSuggestions([]);
        setChannelQueryRange(null);
        replaceWithSpaced(channelQueryRange.start, channelQueryRange.end, displayToken);
    };

    /**
     * Filter out any files that exceed the hard 10 GB cap. Alerts the user
     * once per reject and returns only the files that are small enough to
     * actually upload. Called from every file ingestion path (picker, drag-
     * drop, paste) so no single ingestion site can bypass the limit.
     */
    const filterUploadableFiles = (files: File[]): File[] => {
        const ok: File[] = [];
        const tooBig: string[] = [];
        for (const f of files) {
            if (f.size > maxUploadBytes) tooBig.push(f.name);
            else ok.push(f);
        }
        if (tooBig.length) {
            if (isFreeTier) {
                // Show the Pro explainer so the user can act on it.
                promptUpgrade('upload', freeTierTooLargeDetail(tooBig));
            } else {
                // Paid users hit the hard 2 GB ceiling — a toast is sufficient.
                const cap = `${(maxUploadBytes / 1024 / 1024 / 1024).toFixed(0)} GB`;
                const names = tooBig.length === 1 ? `"${tooBig[0]}"` : tooBig.join('\n');
                toast.push({
                    kind: 'error',
                    title: i18n.t('{count, plural, one {File too large} other {# files too large}}', { count: tooBig.length }),
                    message: i18n.t('{count, plural, one {{names} exceeds the {cap} upload limit and won\'t be attached.} other {These files exceed the {cap} upload limit and won\'t be attached:\n{names}}}', { names, cap, count: tooBig.length }),
                });
            }
        }
        return ok;
    };

    // A file a member shared here from an app (§32) is attached like a dropped one; they press Send.
    useEffect(() => takeSharedFiles(activeChannel?.channel_id, (files) => {
        if (!canAttach) { toast.push({ kind: 'warning', title: i18n.t('No permission'), message: i18n.t('You don\'t have permission to attach files in this channel.') }); return; }
        const ok = allowedFiles(files);
        if (ok.length) setStagedFiles(prev => [...prev, ...ok]);
    }), [activeChannel?.channel_id, canAttach, appChat?.files, appChat?.pictures]); // eslint-disable-line react-hooks/exhaustive-deps

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = allowedFiles(Array.from(e.target.files || []));
        if (files.length === 0) {
            if (fileInputRef.current) fileInputRef.current.value = '';
            return;
        }
        setStagedFiles(prev => [...prev, ...files]);
        if (fileInputRef.current) fileInputRef.current.value = '';
        setTimeout(() => inputRef.current?.focus(), 0);
    };

    const handleDragEnter = (e: React.DragEvent) => {
        e.preventDefault();
        // Don't show the drop overlay if the user lacks ATTACH_FILES — drop will
        // be rejected anyway; pretending you can accept the file is dishonest UX.
        if (!canAttach) return;
        dragCounterRef.current += 1;
        if (dragCounterRef.current === 1) setIsDragOver(true);
    };

    const handleDragLeave = (e: React.DragEvent) => {
        e.preventDefault();
        if (!canAttach) return;
        dragCounterRef.current -= 1;
        if (dragCounterRef.current === 0) setIsDragOver(false);
    };

    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        dragCounterRef.current = 0;
        setIsDragOver(false);
        // Permission gate — server enforces too (P8a), but blocking client-side
        // gives a clean toast instead of a 403 mid-upload.
        if (!canAttach) {
            toast.push(postBlockRef.current ? { kind: 'info', title: i18n.t('Not sent'), message: postBlockRef.current } : {
                kind: 'warning',
                title: i18n.t('No permission'),
                message: i18n.t('You don\'t have permission to attach files in this channel.'),
            });
            return;
        }
        const files = allowedFiles(Array.from(e.dataTransfer.files));
        if (files.length === 0) return;
        setStagedFiles(prev => [...prev, ...files]);
        setTimeout(() => inputRef.current?.focus(), 0);
    };

    /** A formatting-bar button or shortcut, applied to the composer's selection (RichComposer.applyFormat). */
    const runFormatAction = (action: FormatAction) => {
        const ed = inputRef.current;
        if (!ed || sending || cooldownSecs > 0 || !canSend) return;
        ed.applyFormat(action);
        ed.focus();
    };

    /**
     * "Format" on the paste prompt: swap the pasted range (plain-text offsets
     * in the box) for its formatted form — Markdown shown formatted, or code
     * in a code block — if it is still intact. One undoable step.
     */
    const formatPastedMarkdown = () => {
        const p = mdPaste;
        setMdPaste(null);
        const ed = inputRef.current;
        if (!p || !ed || ed.getPlain().slice(p.start, p.start + p.inserted.length) !== p.inserted) return;
        const end = p.start + p.inserted.length;
        if (p.offer.kind === 'code') ed.replaceWithCodeBlock(p.start, end, p.offer.lang);
        else ed.replaceWithWire(p.start, end, p.offer.wire);
        ed.focus();
    };

    // The prompt belongs to that exact pasted text: it goes away once the text
    // is edited, deleted or sent.
    useEffect(() => {
        if (!mdPaste) return;
        const plain = inputRef.current?.getPlain() ?? '';
        const here = plain.slice(mdPaste.start, mdPaste.start + mdPaste.inserted.length) === mdPaste.inserted;
        if (!mdPaste.landed) { if (here) setMdPaste({ ...mdPaste, landed: true }); }
        else if (!here) setMdPaste(null);
    }, [inputText, mdPaste]);

    /**
     * A paste into the composer, before the box inserts it. The box reads
     * text/plain ONLY (pasted HTML can never bring markup or styles in), and
     * calls this first: files are staged here (true = handled, nothing is
     * typed); a text paste gets its length warnings.
     */
    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>, text: string): boolean => {
        const raw = Array.from(e.clipboardData.files);
        if (raw.length > 0) {
            if (!canAttach) {
                toast.push(postBlockRef.current ? { kind: 'info', title: i18n.t('Not sent'), message: postBlockRef.current } : {
                    kind: 'warning',
                    title: i18n.t('No permission'),
                    message: i18n.t('You don\'t have permission to attach files in this channel.'),
                });
                return true;
            }
            const files = allowedFiles(raw);
            if (files.length > 0) setStagedFiles(prev => [...prev, ...files]);
            return true;
        }
        // Warn if the clipboard plus the current text would exceed the cap
        // (the box cuts a paste to fit).
        if (text && inputText.length + text.length > MAX_TEXT_MESSAGE_LENGTH) {
            const fits = Math.max(0, MAX_TEXT_MESSAGE_LENGTH - inputText.length);
            toast.push({
                kind: 'warning',
                title: i18n.t('Paste truncated'),
                message: i18n.t('Messages are capped at {MAX_TEXT_MESSAGE_LENGTH} characters. Only the first {fits} of your paste were kept.', { MAX_TEXT_MESSAGE_LENGTH: MAX_TEXT_MESSAGE_LENGTH.toLocaleString(), fits: fits.toLocaleString() }),
            });
        } else if (text && claimBigPasteChip(text.length)) {
            // Once per session, for a long paste that fits: a short chip. Reads
            // the paste's LENGTH only (and never on the truncation path, which
            // already has its own toast).
            setPasteChip(i18n.tDynamic(BIG_PASTE_LINES[Math.floor(Date.now() / 1000) % BIG_PASTE_LINES.length]));
            funLater(() => setPasteChip(null), 2700);
        }
        return false;
    };

    /**
     * After a text paste went in (as literal text): offer to format it —
     * a web page / Word / Excel paste with its formatting or as a table,
     * Markdown from elsewhere (ChatGPT, GitHub…) or our own syntax shown
     * formatted, or code as a code block (utils/formatting/composerPaste).
     * Only when the whole paste went in: a cut paste is not that text any more.
     */
    const handlePasted = (start: number, inserted: string, original: string, html: string | null) => {
        let offer = inserted === original.replace(/\r\n?/g, '\n') ? composerPastePrompt(original, html) : null;
        // The formatted version must still fit the message cap (it can be longer than the plain paste).
        if (offer && offer.kind !== 'code' && inputText.length - inserted.length + offer.wire.length > MAX_TEXT_MESSAGE_LENGTH) offer = null;
        if (offer) setMdPaste({ start, inserted, source: original, offer, landed: true });
        else setMdPaste(null);
    };

    const removeStagedFile = (idx: number) => {
        setStagedFiles(prev => prev.filter((_, i) => i !== idx));
        // Attach-then-unattach egg: pick a file, change your mind, repeat —
        // and the paperclip shrugs. Visual only, no line: the shrug is the
        // whole joke, so it doesn't need words (rule 1). Counter is reset by a
        // successful send, so it only fires on genuine back-and-forth.
        attachRemovals.current += 1;
        if (attachRemovals.current === ATTACH_SHRUG_AT) {
            recordEggFound('paperclip-shrug');
            const el = clipRef.current;
            if (el && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
                el.classList.remove('cmp-shrug');
                void el.getBoundingClientRect();
                el.classList.add('cmp-shrug');
                window.setTimeout(() => el.classList.remove('cmp-shrug'), 550);
            }
        }
    };

    /**
     * Encrypt one file and upload the ciphertext; resolves what its message
     * needs (the attachment id and the file key). Nothing is posted here: the
     * message itself goes through the delivery lane (sendAttachmentInstant).
     * `onPct`: 0 = encrypting, 1-45 encrypt progress (when the main process
     * reports it), then the upload up to 100.
     */
    const encryptAndUploadFile = async (
        file: File,
        target: { channelId: string } | { conversationId: string },
        onPct: (pct: number) => void,
    ): Promise<{ attachmentId: string; keyB64: string; ivB64: string }> => {
        onPct(0);
        let keyB64: string;
        let ivB64: string;
        let encryptedSize: number;
        let encryptedBlob: Blob | null = null;
        let tempPath: string | null = null;

        // Attempt to get the disk path so the main process can stream-read the file
        // via Node.js (bypasses Electron's Blob API which fails for large files).
        // webUtils.getPathForFile returns '' for in-memory / clipboard files.
        let filePath = '';
        try { filePath = window.electronAPI?.getPathForFile?.(file) ?? ''; } catch { /* ignore */ }

        // Track whether we got live encryption-progress events so the upload bar
        // can continue from 46 % instead of jumping from 0.
        let encryptProgressReceived = false;

        if (filePath) {
            // PRIMARY: Node.js fs stream in main process — reliable for any file size.
            // file.arrayBuffer() / file.slice().arrayBuffer() both go through Chromium's
            // sandboxed Blob reader which throws NotReadableError above ~2 GB.
            // Node.js reads directly via the OS and has no such limit.
            const unsubEncrypt = window.electronAPI!.onEncryptProgress(({ encrypted, total }) => {
                encryptProgressReceived = true;
                // Map encryption progress to 1–45 % (> 0 switches the UI to show the bar).
                onPct(Math.max(1, Math.round((encrypted / total) * 45)));
            });
            try {
                const enc = await window.electronAPI!.encryptFileToTemp(filePath);
                keyB64        = enc.keyB64;
                ivB64         = enc.ivB64;
                encryptedSize = enc.encryptedSize;
                tempPath      = enc.tempPath;
            } finally {
                unsubEncrypt?.();
            }
        } else if (file.size > LARGE_FILE_THRESHOLD) {
            // SECONDARY: chunk-based IPC encryption — for large files without a
            // disk path. Sends 16 MB slices to the main process; only one chunk
            // lives in the V8 heap at a time so there is no OOM risk regardless
            // of file size. Returns a temp path, so the upload uses streamUpload.
            const enc = await chunkEncryptFile(file, (encrypted, total) => {
                encryptProgressReceived = true;
                onPct(Math.max(1, Math.round((encrypted / total) * 45)));
            });
            keyB64        = enc.keyB64;
            ivB64         = enc.ivB64;
            encryptedSize = enc.encryptedSize;
            tempPath      = enc.tempPath;
        } else {
            // FALLBACK: in-renderer WebCrypto via file.arrayBuffer().
            // Works for File objects (not Blob slices!) up to ~1.5 GB on 64-bit.
            const key = await generateAesGcmKey();
            const enc = await encryptBlob(file, key);
            encryptedBlob = enc.encryptedBlob;
            ivB64         = enc.ivB64;
            keyB64        = await exportKeyToBase64(key);
            encryptedSize = encryptedBlob.size;
        }

        // Map 0–1 upload fraction to the display percentage.
        // If encryption emitted progress (0–45 %) continue from 46 %;
        // otherwise the bar starts at 1 % and runs to 100 %.
        const uploadPct = (fraction: number) =>
            encryptProgressReceived
                ? Math.round(46 + fraction * 54)
                : Math.max(1, Math.round(fraction * 100));

        try {
            // channel_id tells the service this is a server-channel attachment (it
            // verifies membership and stores it under channels/<channelId>/<id>).
            const initRes = await axios.post(`${API_BASE}/attachments/initiate`, buildAttachmentInitiateBody({
                ...target,
                sizeBytes: encryptedSize,
                mimeType: file.type || 'application/octet-stream',
            }), { headers: { Authorization: `Bearer ${token}` }, timeout: ATTACHMENT_INITIATE_TIMEOUT_MS });

            if (tempPath) {
                // Stream the encrypted temp file through the main process.
                // The ciphertext never enters the V8 heap.
                const unsubProgress = window.electronAPI!.onUploadProgress(({ uploaded, total }) => onPct(uploadPct(uploaded / total)));
                try {
                    await window.electronAPI!.streamUpload({
                        url: initRes.data.upload_url,
                        filePath: tempPath,
                        contentType: file.type || 'application/octet-stream',
                        size: encryptedSize,
                    });
                } finally {
                    unsubProgress?.();
                }
            } else {
                await new Promise<void>((resolve, reject) => {
                    const xhr = new XMLHttpRequest();
                    xhr.open('PUT', initRes.data.upload_url);
                    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
                    // A stalled upload holds this chat's send lane: give up once it
                    // has made no progress for a while (Retry starts it again).
                    let stall: ReturnType<typeof setTimeout> | null = null;
                    const armStall = () => {
                        if (stall) clearTimeout(stall);
                        stall = setTimeout(() => xhr.abort(), ATTACHMENT_STALL_TIMEOUT_MS);
                    };
                    const done = () => { if (stall) clearTimeout(stall); };
                    xhr.upload.onprogress = (e) => {
                        armStall();
                        if (e.lengthComputable) onPct(uploadPct(e.loaded / e.total));
                    };
                    xhr.onload = () => {
                        done();
                        if (xhr.status < 400) resolve();
                        else reject(new Error(`Upload failed: HTTP ${xhr.status}`));
                    };
                    xhr.onerror = () => { done(); reject(new Error('Upload network error')); };
                    xhr.onabort = () => { done(); reject(new Error('Upload stalled')); };
                    armStall();
                    xhr.send(encryptedBlob!);
                });
            }
            onPct(100);
            return { attachmentId: initRes.data.attachment_id, keyB64, ivB64 };
        } finally {
            if (tempPath) {
                try { await window.electronAPI!.deleteFile(tempPath); } catch { /* best-effort */ }
            }
        }
    };

    /**
     * Never throws; says what became of the action (a delete's follow-ups need to know):
     *  - 'sent': it reached the server;
     *  - 'already-gone': a delete of a row the server no longer has, dropped here too;
     *  - 'failed': nothing changed and the user has NOT been told;
     *  - 'failed-told': nothing changed and the key toast below already said so.
     */
    const dispatchAction = async (content: ClientContent): Promise<'sent' | 'already-gone' | 'failed' | 'failed-told'> => {
        if (!bundleReady) { console.warn('[E2EE] Dispatch blocked — key bundle not synced yet'); return 'failed'; }
        try {
            await sendClientContent(content);
            return 'sent';
        } catch (err) {
            // A delete of a row the server no longer has (an import author's rows
            // were hard-deleted, someone else removed it, it expired): this device's
            // copy is stale. Drop it the way a successful own delete does and say
            // nothing; not 'sent', so follow-ups that need the delete to have
            // reached the server (moderator copy) do not run.
            if (activeChannel && isDeleteTargetAlreadyGone(err, content)) {
                const targetId = (content as { target_id?: string }).target_id;
                if (targetId) {
                    onChannelMessageSent?.({
                        id: content.client_msg_id ?? targetId,
                        content,
                        sender_device_id: deviceId,
                        sender_user_id: user?.user_id ?? null,
                        timestamp: new Date().toISOString(),
                        conversation_id: activeChannel.channel_id,
                    });
                }
                return 'already-gone';
            }
            console.error('Failed to dispatch action:', err);
            // An edit / delete / reaction refused because this device's key is
            // behind the channel's (409 STALE_EPOCH), or never arrived: start
            // fetching it and say so — this used to fail silently.
            const msg = err instanceof Error ? err.message : String(err);
            if (activeChannel && (isStaleEpochError(err) || /No channel key|Channel key for epoch/.test(msg))) {
                reportStaleEpochRefused(err, content.type);
                onChannelKeyMissing?.(activeChannel.server_id, activeChannel.channel_id);
                toast.push({ kind: 'error', title: i18n.t('Not sent'), message: i18n.t('This channel’s newest encryption key hasn’t reached this device yet. Try again in a moment.') });
                return 'failed-told';
            }
            return 'failed';
        }
    };

    /**
     * Encrypt and send one ClientContent to the active chat or channel — the
     * same path every message takes (per-device envelopes for a DM/group, the
     * Sender Key for a channel). Throws on failure so a caller can surface it;
     * `dispatchAction` above is the fire-and-forget wrapper.
     *
     * `opts` is for callers that own their failure UI (reactions): `bounded`
     * puts the same 20 s ceiling on the POST as a message send and waits out a
     * 429 the same way (deliveryQueue.withRateLimitRetry); `signal` lets the
     * caller abandon a stuck attempt on Retry.
     */
    const sendClientContent = async (content: ClientContent, opts?: { bounded?: boolean; signal?: AbortSignal; replyChannelId?: string }) => {
        if (!bundleReady) throw new Error('Your encryption keys are still syncing. Try again in a moment.');
        if (!content.client_msg_id) {
            content.client_msg_id = crypto.randomUUID();
        }

        // Never overtake a message still queued for this conversation: an
        // edit, delete or reaction aimed at it would reach people first and
        // find nothing to act on.
        await deliveryQueue.idle(activeChannel ? deliveryKey('channel', activeChannel.channel_id) : deliveryKey('dm', activeChat.id));

        // Channel branch: encrypt once with the channel's Sender Key,
        // POST to /channels/:id/messages. Server validates action perms
        // (delete-others requires MANAGE_MESSAGES, edit must be self).
        if (activeChannel) {
            // Backstop for every channel post that is not a delete (a GIF, a poll, a reaction, an edit...): the rules gate / hold refuses
            // here too, so a path that forgot its own check cannot post. The caller's failure UI shows the reason.
            if (content.type !== 'delete' && postBlockRef.current) throw new Error(postBlockRef.current);
            const channelId = activeChannel.channel_id;
            const franked = await frankForSend(await serializeForSend(content, personalEmojis().store), { contextKind: 'channel', contextId: channelId, senderUserId: user?.user_id, senderDeviceId: deviceId });
            const { epoch, nonce_b64, ciphertext_b64, signature_b64 } =
                await window.electronAPI!.encryptChannelMessage(franked.contentJson, channelId, { user_id: user?.user_id, device_id: deviceId });

            // Build action metadata so the server can perm-gate without
            // reading the ciphertext. Only sent for action types — normal
            // messages omit these and the server treats them as posts.
            const body: Record<string, unknown> = {
                sender_device_id: deviceId,
                epoch,
                nonce_b64,
                ciphertext_b64,
                signature_b64,
            };
            // A message / edit that sets a card style says so in plaintext so
            // the API can check STYLE_MESSAGES (the mentions_everyone pattern);
            // readers render the style only on a row the server accepted.
            if (cardStyledFlag(content)) body.styled = true;
            // A cross-channel reply (a sticker picked while the reply follows the user) is declared for the server
            // to check, exactly like a text one. Same-channel stickers keep today's body.
            const replyTo = (content as { reply_to_id?: unknown }).reply_to_id;
            if (opts?.replyChannelId && typeof replyTo === 'string') {
                body.reply_to_id = replyTo;
                body.reply_to_channel_id = opts.replyChannelId;
            }
            if (content.type === 'edit' || content.type === 'delete' || content.type === 'reaction') {
                body.action_type = content.type;
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                body.action_target_id = (content as any).target_id;
            }

            const postChannel = () => axios.post(apiUrl`/channels/${channelId}/messages`,
                body, {
                    headers: { Authorization: `Bearer ${token}`, 'x-device-id': deviceId, ...frankingHeaders(franked) },
                    ...(opts?.bounded ? { timeout: SEND_POST_TIMEOUT_MS } : {}),
                    ...(opts?.signal ? { signal: opts.signal } : {}),
                });
            let resp;
            try {
                resp = await (opts?.bounded ? withRateLimitRetry(postChannel) : postChannel());
            } catch (postErr) {
                // The server never registered this epoch: it is a key this device minted and kept (an older
                // build, or a lost registration). Drop our copy so the next send uses the registered key.
                const refusal = unregisteredEpochRefusal(postErr);
                if (refusal && refusal.latestEpoch !== null && epoch > refusal.latestEpoch) {
                    await window.electronAPI?.discardChannelKey(channelId, epoch).catch(() => undefined);
                    if (activeChannel) onChannelKeyMissing?.(activeChannel.server_id, channelId);
                }
                throw postErr;
            }

            onChannelMessageSent?.({
                id: resp.data.id ?? content.client_msg_id!,
                content,
                sender_device_id: deviceId,
                sender_user_id: resp.data.sender_user_id ?? null,
                // The server's time, so it sorts where everyone else sees it.
                timestamp: resp.data?.created_at ? clampFutureTimestamp(String(resp.data.created_at)) : new Date().toISOString(),
                conversation_id: channelId,
                ...replyWireFields(resp.data),
            });
            return;
        }

        // Conversation branch (DM/group): per-recipient envelopes. Recipients
        // (one claimed one-time prekey per device) come from the bundle primed
        // while typing when there is one — single use either way.
        const devices = await takeRecipients(activeChat.id);
        // RC-2: address exactly the devices that got wrapped.
        const franked = await frankForSend(await serializeForSend(content, personalEmojis().store), { contextKind: 'dm', contextId: activeChat.id, senderUserId: user?.user_id, senderDeviceId: deviceId });
        const { ciphertext_b64, recipient_device_ids } = await encryptAndAddress(franked.contentJson, user!.user_id, devices, deviceId ?? undefined, activeChat.id);
        const postDm = () => axios.post(`${API_BASE}/messages/send`, {
            conversation_id: activeChat.id,
            recipient_device_ids,
            envelope_type: 'signal_chat',
            ciphertext_b64,
            sent_at_client: new Date().toISOString()
        }, {
            headers: { Authorization: `Bearer ${token}`, 'x-device-id': deviceId, ...frankingHeaders(franked), ...notifyHintHeaders(content) },
            ...(opts?.bounded ? { timeout: SEND_POST_TIMEOUT_MS } : {}),
            ...(opts?.signal ? { signal: opts.signal } : {}),
        });
        const sendRes = await (opts?.bounded ? withRateLimitRetry(postDm) : postDm());
        const serverTs = typeof sendRes.data?.received_at_server === 'string' ? sendRes.data.received_at_server as string : undefined;

        onMessageSent({
            id: content.client_msg_id!,
            content,
            sender_device_id: deviceId,
            timestamp: serverTs ? clampFutureTimestamp(serverTs) : new Date().toISOString(),
            ...(serverTs ? { server_ts: serverTs } : {}),
            conversation_id: activeChat.id
        });
    };

    /**
     * Send a KLIPY GIF as a `klipy_gif` REFERENCE — the slug and the one
     * rendition picked, inside the normal E2EE envelope. Nothing is uploaded;
     * each recipient's client loads the media from KLIPY if (and only if) that
     * recipient has opted in. Re-validated against the shared contract first so
     * this client can never put a non-KLIPY URL on the wire.
     */
    /** Does this chat's server rule refuse explicit pictures at send (Block)? Always false outside a server channel. */
    const explicitSendBlocked = (): boolean => !!activeChannel && sendIsBlocked({
        scope: 'server',
        serverForcesBlur: explicitView.serverForcesBlur?.(activeChannel.server_id, activeChannel.channel_id) ?? false,
        serverBlocks: explicitView.serverBlocksExplicit?.(activeChannel.server_id, activeChannel.channel_id) ?? false,
    });

    /** Put a GIF or sticker in the feed now, marked 'sending'; the caller then hands it to enqueueDelivery. */
    const showSendingRow = (content: ClientContent) => {
        const row = { id: content.client_msg_id!, content, sender_device_id: deviceId, timestamp: new Date().toISOString(), send_state: 'sending' as const };
        if (activeChannel) onChannelMessageSent?.({ ...row, sender_user_id: user?.user_id ?? null, conversation_id: activeChannel.channel_id });
        else onMessageSent({ ...row, conversation_id: activeChat.id });
        sendTimestamps.current.push(Date.now()); // the composer's rate limiter counts it NOW, like an instant text send
        requestAnimationFrame(() => revealNewMessage());
    };

    // INSTANT, like a sticker: the GIF is in the feed the moment it is picked. The sender-side explicit label (which can take seconds on a
    // first send), the encryption and the POST run behind it. All of that used to be awaited with nothing on screen.
    const handleSendKlipyGif = async (ref: KlipyGifRef) => {
        if (activeChannel && refusePost()) return;
        const clean = parseKlipyGifRef(ref);
        if (!clean) throw new Error('That GIF could not be sent.');
        if (!bundleReady) throw new Error('Your encryption keys are still syncing. Try again in a moment.');
        const content: ClientContent = {
            client_msg_id: crypto.randomUUID(),
            type: 'klipy_gif',
            slug: clean.slug,
            media: clean.media,
            ...(clean.title ? { title: clean.title } : {}),
        };
        // The sender's device labels the GIF once, before it goes out (D3a); receivers never classify. KLIPY media is already loaded by this
        // client for the picker, so this reads the same rendition. A load that fails sends no label.
        const finalize = async (): Promise<ClientContent | null> => {
            const label = await explicitLabelForKey(`klipy:${clean.slug}`, async () => (await fetch(clean.media.url)).blob());
            if (label === 'explicit' && explicitSendBlocked()) {
                toast.push({ kind: 'warning', title: i18n.t('Not sent'), message: blockedUploadMessage(['That GIF']) });
                return null;
            }
            return label ? { ...content, explicit: label } as ClientContent : content;
        };
        showSendingRow(content);
        enqueueDelivery(activeChannel
            ? { kind: 'channel', conversationId: activeChannel.channel_id, serverId: activeChannel.server_id, content, finalize }
            : { kind: 'dm', conversationId: activeChat.id, content, finalize });
    };

    /**
     * Send a GIF from the device library (utils/gifSend.ts). Instant too: the row is drawn from the bytes in hand under a placeholder
     * attachment id, and the encrypt + upload run inside the delivery job.
     */
    const handleSendLibraryGif = async (file: File) => {
        if (!bundleReady) throw new Error('Your encryption keys are still syncing. Try again in a moment.');
        if (!token) throw new Error('Not signed in');
        const content = pendingGifContent(crypto.randomUUID(), file);
        const clientMsgId = content.client_msg_id!;
        const target = activeChannel ? { channelId: activeChannel.channel_id } : { conversationId: activeChat.id };
        const localId = (content as { attachment_id: string }).attachment_id;
        adoptAttachmentUrl(clientMsgId, localId, putDecryptedMediaBlob(localId, file));
        let sentAttachmentId: string | null = null;
        const refused = () => {
            toast.push({ kind: 'warning', title: i18n.t('Not sent'), message: blockedUploadMessage(['That GIF']) });
            pendingGifUploads.delete(clientMsgId);
            return null;
        };
        const finalize = async (): Promise<ClientContent | null> => {
            const labelP = explicitLabelField(file);
            // A Block server refuses before the bytes leave this device; elsewhere the label and the upload run together.
            if (explicitSendBlocked() && (await labelP).explicit === 'explicit') return refused();
            const uploaded = await uploadGif(content, file, target, { apiBase: API_BASE, token, post: (url, body, config) => axios.post(url, body, config) });
            sentAttachmentId = (uploaded as { attachment_id: string }).attachment_id;
            adoptAttachmentUrl(clientMsgId, sentAttachmentId, putDecryptedMediaBlob(sentAttachmentId, file));
            pendingGifUploads.delete(clientMsgId);
            return { ...uploaded, ...(await labelP) } as ClientContent;
        };
        pendingGifUploads.set(clientMsgId, finalize);
        // A channel row takes the server's id once posted: hand it the same picture first, so it never flashes a loading box.
        const onPosted = (rowId: string) => {
            if (sentAttachmentId) adoptAttachmentUrl(rowId, sentAttachmentId, putDecryptedMediaBlob(sentAttachmentId, file));
        };
        showSendingRow(content);
        enqueueDelivery(activeChannel
            ? { kind: 'channel', conversationId: activeChannel.channel_id, serverId: activeChannel.server_id, content, finalize, onPosted }
            : { kind: 'dm', conversationId: activeChat.id, content, finalize });
    };

    /**
     * Send a picked / pasted / dropped file, or a voice message, INSTANTLY
     * (utils/attachmentSend.ts): the row is in the feed at once, drawn from the
     * bytes in hand under a placeholder attachment id, with its upload progress
     * on it. The explicit label (Block servers refuse an explicit picture
     * before any byte leaves this device), the encryption, the upload and the
     * POST run behind it in this chat's delivery lane, so order is kept. A
     * failure leaves the row in place with the red "!" and Retry / Delete.
     */
    const sendAttachmentInstant = (file: File, extra?: { voice?: VoiceNoteMeta }) => {
        if (!token) throw new Error('Not signed in');
        const base = pendingGifContent(crypto.randomUUID(), file);
        const content = (extra?.voice ? { ...base, voice: extra.voice } : base) as ClientContent;
        const clientMsgId = content.client_msg_id!;
        const kind: 'dm' | 'channel' = activeChannel ? 'channel' : 'dm';
        const conversationId = activeChannel ? activeChannel.channel_id : activeChat.id;
        const target = activeChannel ? { channelId: activeChannel.channel_id } : { conversationId: activeChat.id };
        const convKey = deliveryKey(kind, conversationId);
        const localId = (content as { attachment_id: string }).attachment_id;
        adoptAttachmentUrl(clientMsgId, localId, putDecryptedMediaBlob(localId, file));
        beginUploadLabel(clientMsgId, file.name);
        let sentAttachmentId: string | null = null;
        const finalize = async (): Promise<ClientContent | null> => {
            setRowUploadProgress(clientMsgId, convKey, 0);
            try {
                const labelP = explicitLabelField(file);
                // A Block server refuses an explicit picture before the bytes leave this device.
                if (explicitSendBlocked() && (await labelP).explicit === 'explicit') {
                    toast.push({ kind: 'warning', title: i18n.t('Not sent'), message: i18n.t('"{name}" can\'t be sent here: this server doesn\'t allow explicit images.', { name: safeDisplayFilename(file.name) }) });
                    pendingGifUploads.delete(clientMsgId);
                    return null;
                }
                const up = await runUploadInTurn(() => trackActivity('upload:send', () =>
                    encryptAndUploadFile(file, target, (pct) => setRowUploadProgress(clientMsgId, convKey, pct))));
                sentAttachmentId = up.attachmentId;
                adoptAttachmentUrl(clientMsgId, up.attachmentId, putDecryptedMediaBlob(up.attachmentId, file));
                // Message franking: the plaintext file's SHA-256 rides inside the encrypted content.
                const sha = await hashFileForCommitment(file);
                pendingGifUploads.delete(clientMsgId);
                return {
                    ...content,
                    attachment_id: up.attachmentId,
                    file_key_b64: up.keyB64,
                    file_nonce_b64: up.ivB64,
                    ...(sha ? { content_sha256_b64: sha } : {}),
                    ...(await labelP),
                } as ClientContent;
            } catch (err) {
                // The upload limit and the size cap come with plain words from the server: show them in full
                // (the row's own reason is short, utils/pendingSend.ts sendFailureReason).
                const quota = uploadQuotaRefusal(err);
                const refusal = (err as { response?: { data?: { code?: unknown; message?: unknown } } })?.response?.data;
                if (quota) toast.push({ kind: 'error', title: quota.title, message: quota.message });
                else if ((refusal?.code === 'file_too_large' || refusal?.code === 'upgrade_required') && typeof refusal.message === 'string') {
                    toast.push({ kind: 'error', title: i18n.t('File too large'), message: refusal.message });
                }
                throw err;
            } finally {
                clearUploadProgress(clientMsgId);
            }
        };
        // Retry runs the whole upload again (memory only: after a restart the file is picked again).
        pendingGifUploads.set(clientMsgId, finalize);
        // A channel row takes the server's id once posted: hand it the same picture first, so it never flashes a loading box.
        const onPosted = (rowId: string) => {
            if (sentAttachmentId) adoptAttachmentUrl(rowId, sentAttachmentId, putDecryptedMediaBlob(sentAttachmentId, file));
        };
        showSendingRow(content);
        enqueueDelivery(activeChannel
            ? { kind: 'channel', conversationId, serverId: activeChannel.server_id, content, finalize, onPosted }
            : { kind: 'dm', conversationId, content, finalize });
    };

    /**
     * Send a sticker (utils/stickers/wire.ts): a text message whose `text` is
     * the `[Sticker: name]` fallback and whose `sticker` field the reader draws.
     * A server sticker inside ITS OWN server's channel travels as a reference
     * (every member can resolve it); anywhere else (a DM, a group, another
     * server) it is sent as personal bytes so a recipient who is not a member
     * still sees it. A personal sticker's bytes are added at encryption time.
     *
     * INSTANT, like plain text: the sticker is in the feed (marked 'sending')
     * the moment it is picked, and the sender-side explicit label, the
     * encryption and the POST run behind it through the same ordered lane
     * (enqueueDelivery). The label used to be awaited first, with nothing on
     * screen: measured (harness/sticker-send-bench.mjs) at 0.7-1.3 s for the
     * first sticker of a session on WASM and 7-9 s on the CPU fallback, then
     * 0.12-0.16 s (WASM) / ~3 s (CPU) per frame, up to 3 frames for an
     * animated one, all before the upload of the bytes even started.
     */
    const handleSendSticker = async (pick: StickerPick) => {
        if (activeChannel && refusePost()) return;
        if (!bundleReady) throw new Error('Your encryption keys are still syncing. Try again in a moment.');
        let ref: StickerRef;
        if (pick.kind === 'personal') {
            ref = { source: 'personal', id: pick.entry.id, name: pick.entry.name, mime: pick.entry.mime, animated: pick.entry.animated };
        } else if (activeChannel?.server_id === pick.sticker.server_id) {
            ref = { source: 'server', id: pick.sticker.sticker_id, name: pick.sticker.name, server_id: pick.sticker.server_id };
        } else {
            if (!token) throw new Error('Not signed in');
            const asPersonal = await serverStickerAsPersonal(pick.sticker.server_id, pick.sticker.sticker_id, pick.sticker.name, token);
            if (!asPersonal) throw new Error('That sticker could not be loaded. Try again.');
            ref = asPersonal;
        }
        const replyTo = replyTargetId;
        const content = { client_msg_id: crypto.randomUUID(), ...(buildStickerContent(ref, replyTo) as ClientContent) } as ClientContent;
        const clientMsgId = content.client_msg_id!;
        // The sender's device labels the sticker once (D3a); receivers never classify. A Block server refuses an 'explicit' one
        // (the shown row is then taken back). Runs inside the delivery job, so it never holds the row back.
        const finalize = async (): Promise<ClientContent | null> => {
            const stickerLabel = await explicitLabelForKey(`sticker:${ref.source}:${ref.id}`, async () => {
                const bytes = await stickerBytes(ref, token);
                return bytes ? new Blob([bytes as BlobPart], { type: ref.mime ?? 'image/webp' }) : null;
            });
            if (stickerLabel === 'explicit' && explicitSendBlocked()) {
                toast.push({ kind: 'warning', title: i18n.t('Not sent'), message: blockedUploadMessage(['That sticker']) });
                return null;
            }
            // Unlabelled = the same object, so the shown row is not patched.
            return stickerLabel ? { ...content, ...(stickerLabel ? { explicit: stickerLabel } : {}) } as ClientContent : content;
        };
        if (activeChannel) {
            onChannelMessageSent?.({
                id: clientMsgId,
                content,
                sender_device_id: deviceId,
                sender_user_id: user?.user_id ?? null,
                timestamp: new Date().toISOString(),
                conversation_id: activeChannel.channel_id,
                send_state: 'sending',
                ...replyChannelField,
            });
        } else {
            onMessageSent({ id: clientMsgId, content, sender_device_id: deviceId, timestamp: new Date().toISOString(), conversation_id: activeChat.id, send_state: 'sending' });
        }
        sendTimestamps.current.push(Date.now()); // the composer's rate limiter counts it NOW, like an instant text send
        if (replyTo) setReplyingId(null);
        requestAnimationFrame(() => revealNewMessage());
        enqueueDelivery(activeChannel
            ? { kind: 'channel', conversationId: activeChannel.channel_id, serverId: activeChannel.server_id, content, replyChannelId: crossReply?.channelId, finalize }
            : { kind: 'dm', conversationId: activeChat.id, content, finalize });
        rememberRecentSticker(pick.kind === 'personal'
            ? { source: 'personal', id: pick.entry.id, name: pick.entry.name }
            : { source: 'server', id: pick.sticker.sticker_id, name: pick.sticker.name, server_id: pick.sticker.server_id });
    };

    /**
     * Send the user's OWN contact verification code into this DM as a
     * `safety_number` embed, so the other side can compare it with one click
     * instead of transcribing forty characters.
     *
     * Safe to put on the wire: the code is a hash of PUBLIC identity keys, so
     * it discloses nothing the key directory does not already serve to anyone
     * who asks. What it deliberately does NOT carry is any claim about the
     * outcome — the recipient recomputes the expectation from its own copy of
     * the keys (see utils/safetyNumberEmbed.ts). Same envelope path as every
     * other DM message; the server stays a blind relay and learns nothing new.
     */
    const handleSendSafetyNumber = useCallback(async (code: string, deviceCount: number) => {
        if (!activeChat?.id || !user?.user_id || !deviceId || !token) {
            throw new Error('Not ready to send');
        }
        const safeUUID = crypto.randomUUID();
        const content: ClientContent = {
            client_msg_id: safeUUID,
            type: 'safety_number',
            user_id: user.user_id,
            code,
            device_count: deviceCount,
        };
        // claim_otp=1 for per-message forward secrecy, exactly as the composer does.
        const devicesRes = await axios.get(apiUrl`/conversations/${activeChat.id}/devices?claim_otp=1`, {
            headers: { Authorization: `Bearer ${token}`, 'x-device-id': deviceId },
        });
        if (!Array.isArray(devicesRes.data)) {
            throw new Error(`[E2EE] /conversations/${activeChat.id}/devices returned ${typeof devicesRes.data} instead of array`);
        }
        const devs = devicesRes.data as { device_id: string; spk_pub_b64: string }[];
        guardDmRecipients(user.user_id, activeChat.id, devs);
        const { ciphertext_b64, recipient_device_ids } =
            await encryptAndAddress(JSON.stringify(content), user.user_id, devs, deviceId ?? undefined, activeChat.id);
        await axios.post(`${API_BASE}/messages/send`, {
            conversation_id: activeChat.id,
            recipient_device_ids,
            envelope_type: 'signal_chat',
            ciphertext_b64,
            sent_at_client: new Date().toISOString(),
        }, { headers: { Authorization: `Bearer ${token}`, 'x-device-id': deviceId } });

        onMessageSent({
            id: safeUUID,
            content,
            sender_device_id: deviceId,
            // Carried explicitly so the optimistic bubble renders as "yours"
            // through the same envelope-sender path a received one uses,
            // rather than through a device-id fallback.
            sender_user_id: user.user_id,
            timestamp: new Date().toISOString(),
            conversation_id: activeChat.id,
        });
    }, [activeChat, user, deviceId, token, onMessageSent]);

    /**
     * "Share mine back" on a received safety-code card: only ever a click. Same
     * code, same gate and same send as the modal's Send button. If the gate
     * withholds the code, the modal is where the user can see why and fix it.
     */
    const handleShareSafetyCodeBack = useCallback(async (): Promise<ShareOwnCodeOutcome> => {
        const outcome = await shareOwnContactCode({
            myUserId,
            myDeviceId: deviceId,
            token,
            getLocalIdentity: async () => window.electronAPI?.getLocalIdentity() ?? null,
            send: handleSendSafetyNumber,
        });
        if (outcome === 'needs_review') setSafetyModalOpen(true);
        return outcome;
    }, [myUserId, deviceId, token, handleSendSafetyNumber, setSafetyModalOpen]);

    // Structural fact for the self-fan moment (utils/moments.ts): is a row yours.
    // "Own" for the mod-copy rule: the sender, or the verified claimant of an imported row (their delete is not a moderator removal).
    const isOwnRow = (m: { sender_user_id?: string | null; sender_device_id?: string | null }) =>
        (m.sender_user_id ? m.sender_user_id === user?.user_id : myDeviceIds.has(m.sender_device_id ?? ''))
        || isClaimantOfImportedRow(m as Parameters<typeof isClaimantOfImportedRow>[0], user?.user_id);
    const selfReactTimes = useRef<number[]>([]);
    // "Say hi" starters (utils/sayHi.ts): a new member's first line in a server, until they have posted anything.
    const newHere = isServerChannel && isNewHere(myJoinedAt);
    const postedHere = newHere && messages.some(isOwnRow);
    useEffect(() => { if (postedHere && user?.user_id) finishSayHi(user.user_id); }, [postedHere, user?.user_id]);
    const offerSayHi = newHere && !appChat && canSend && !postedHere && !messagesFetching && !editingId && !pendingReply
        && inputText === '' && stagedFiles.length === 0 && cooldownSecs === 0;

    /** Actually send the delete. Never call this directly from a UI affordance —
     *  go through `requestDelete` so the confirmation policy applies. */
    const performDelete = async (msgId: string) => {
        if (botDm) { removeAppDmMessages(botDm.appId, [msgId]); return; }
        // Removed confirm() as native dialogs in Electron break window focus hooks
        const target = messages.find(m => m.id === msgId);
        // A client-only join/leave line: nothing exists server-side, so hide it
        // from this user's view (persisted per account) instead of sending a delete.
        if (systemRowDeleteMode(target, { canManageMessages, isServerChannel }) === 'local') {
            const uid = user?.user_id;
            if (uid) {
                const next = addHiddenSystemRow(hiddenSystemRowIds, msgId);
                setHiddenSystemRowIds(next);
                secureLocalStore.setItem(`cipherline_hidden_system_rows_${uid}`, JSON.stringify(next));
            }
            return;
        }
        const outcome = await dispatchAction({ type: 'delete', target_id: msgId });
        // The message is still there: say so (once), and leave its file alone.
        if (outcome === 'failed' || outcome === 'failed-told') {
            if (outcome === 'failed') toast.push({ kind: 'error', title: i18n.t('Message not deleted'), message: i18n.t('Try again in a moment.'), key: 'message-delete-failed' });
            return;
        }
        // Moderator copy of removed messages (decision D4, option 2): ONLY when a moderator just removed somebody ELSE's message in a covered
        // channel. This device holds the text right now (it is on screen), so it re-encrypts it into the mod-log channel itself: the server only
        // ever sees ciphertext. A member's own delete, a DM, and an uncovered channel all end in `copyRemovedMessage` returning 'skipped'.
        if (outcome === 'sent' && target && activeChannel && token && deviceId) {
            const copy = await copyRemovedMessageDetailed({
                facts: {
                    status: modCopy, isServerChannel, canManageMessages, isOwnMessage: isOwnRow(target),
                    // A bot / webhook post's row holds only its envelope (the opened body lives in the apps store), so there is
                    // no member message to copy into the mod log; the removal itself is still audited server-side.
                    isRealMessage: !(target as { system_event?: unknown }).system_event && !isAppRowContent(target.content),
                },
                content: target.content,
                authorName: senderDisplayName(target, {
                    inServerChannel: true, nicknames: serverMemberNicknames, userIdToUsername, deviceToUsername,
                    myUserId: user?.user_id, myUsername: user?.username, myDeviceIds,
                }),
                channelName: activeChannel.name,
                moderatorName: user?.username ?? 'A moderator',
                sentAtMs: Date.parse(String((target as { timestamp?: unknown }).timestamp ?? '')) || null,
            }, realCopyDeps({
                token, deviceId, userId: user?.user_id ?? null,
                // A mod log nobody has posted in yet has no key: mint it (or request it) through the ordinary channel-key path first,
                // so the first copy is written instead of silently failing.
                ensureChannelKey: (modLogChannelId) => ensureHiddenChannelKey(activeChannel.server_id, modLogChannelId),
            }));
            // Persistent (durationMs 0): a moderator must not miss that the copy they expected was not kept.
            if (copy.outcome === 'failed') toast.push({ kind: 'error', title: i18n.t('Removed, but not logged'), message: describeCopyFailure(copy.reason), durationMs: 0, key: 'mod-copy-failed' });
        }
        // An explicit delete is the ONE place the server copy of a file goes.
        // Retention sweeps are per-device and local-only (Dashboard), so the
        // file stays available to the user's other devices and to recipients
        // until someone deliberately deletes the message. Only reached when the
        // message is gone (deleted now, or already), so a failed delete never
        // leaves a message pointing at a missing file. Best effort: the server
        // authorises (uploader, or a group owner/admin) and its 14-day sweep is
        // the backstop.
        const attachmentId = attachmentToDeleteWithMessage(target);
        if (attachmentId && token) {
            axios.delete(apiUrl`/attachments/${attachmentId}`, { headers: { Authorization: `Bearer ${token}` } })
                .catch(() => { /* not ours to delete, already gone, or offline: the server sweep covers it */ });
        }
    };

    /**
     * The single funnel every delete affordance goes through. Shows the
     * confirmation unless the activation bypassed it (Shift held — see
     * shouldConfirmMessageDelete for why that works from the keyboard too).
     */
    const requestDelete = (msg: { id: string }, activation: DeleteActivation, isOwnMessage: boolean) => {
        if (!shouldConfirmMessageDelete(activation)) {
            performDelete(msg.id);
            return;
        }
        setPendingDelete({
            msgId: msg.id,
            copy: buildDeleteConfirmCopy({
                isOwnMessage,
                localOnly: !!botDm || systemRowDeleteMode(messages.find(m => m.id === msg.id), { canManageMessages, isServerChannel }) === 'local',
                keepsCopyDays: !isOwnMessage && modCopy.covered && modCopy.copy_to_channel_id && canManageMessages ? modCopy.retention_days : null,
            }),
        });
    };

    /**
     * Centre a painted message row in the feed and flash it. Returns false when
     * the row isn't in the DOM. Smooth-scrolls, then re-measures once the
     * scroll has had time to land and corrects instantly if the row moved
     * (rows above it decrypting, images sizing in) so a long jump still ends
     * ON the message. Scroll-to-top loading is held off while it runs.
     */
    const centreMessageRow = useCallback((id: string): boolean => {
        const feedEl = feedRef.current;
        if (!feedEl) return false;
        const rowEl = () => document.getElementById(`msg-${id}`);
        const msgEl = rowEl();
        if (!msgEl) return false;

        // Disengage auto-follow so the layout effect won't snap us back.
        followBottomRef.current = false;
        isAtBottomRef.current   = false;
        setShowScrollBtn(true);
        jumpScrollUntilRef.current = Date.now() + 1500;

        // Scroll the feed container directly — more reliable than scrollIntoView
        // which walks all scrollable ancestors and can hit the wrong container.
        const offCentre = (el: HTMLElement) => {
            const feedRect = feedEl.getBoundingClientRect();
            const msgRect  = el.getBoundingClientRect();
            return msgRect.top - feedRect.top - (feedRect.height - msgRect.height) / 2;
        };
        feedEl.scrollTo({ top: Math.max(0, feedEl.scrollTop + offCentre(msgEl)), behavior: 'smooth' });
        for (const ms of [700, 1300]) {
            setTimeout(() => {
                const el = rowEl();
                const feed = feedRef.current;
                if (!el || !feed || followBottomRef.current) return; // left, or the reader went back to the bottom
                const off = offCentre(el);
                if (Math.abs(off) > 24) feed.scrollTo({ top: Math.max(0, feed.scrollTop + off), behavior: 'auto' });
            }, ms);
        }

        setHighlightedMsgId(id);
        setTimeout(() => setHighlightedMsgId(prev => (prev === id ? null : prev)), 1800);
        return true;
    }, [setShowScrollBtn]);

    /** Scroll the feed to centre a message row by id, flash it, expand pagination if needed. */
    const jumpToMessage = useCallback((targetId: string) => {
        // Resolve ID: also try matching content.client_msg_id for group-chat cross-device
        // compatibility (recipients may store the same message under a different envelope_id).
        const resolvedId = (() => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
            const byId = messages.find((m: any) => m.id === targetId);
            if (byId) return byId.id as string;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
            const byClient = messages.find((m: any) => m.content?.client_msg_id === targetId);
            return (byClient?.id as string | undefined) ?? targetId;
        })();

        const doScroll = (id: string): boolean => centreMessageRow(id);

        if (doScroll(resolvedId)) return;

        // Not loaded at all (a server channel's history arrives a page at a
        // time): ask Dashboard for the page AROUND it. The effect below
        // finishes the jump once the row is in `messages`.
        if (isServerChannel && channelId && onLoadMessageContext
            && !messages.some((m: { id?: string }) => m.id === resolvedId)) {
            pendingJumpRef.current = resolvedId;
            void onLoadMessageContext(channelId, resolvedId).then(ok => {
                if (ok || pendingJumpRef.current !== resolvedId) return;
                pendingJumpRef.current = null;
                toast.push({ kind: 'info', title: i18n.t('Message unavailable'), message: i18n.t('That message is no longer available in this channel.') });
            });
            return;
        }

        // Not in the DOM yet — expand pagination window; the effect below will
        // fire once the new rows are painted.
        pendingScrollMsgIdRef.current = resolvedId;
        pagination.ensureVisible(resolvedId);
        // Retry after a short delay in case ensureVisible triggers a render that
        // isn't fully committed to the DOM by the time the effect runs.
        setTimeout(() => {
            const pending = pendingScrollMsgIdRef.current;
            if (!pending) return; // already handled by the effect below
            if (doScroll(pending)) pendingScrollMsgIdRef.current = null;
        }, 200);
    }, [pagination, messages, isServerChannel, channelId, onLoadMessageContext, toast, centreMessageRow]);

    // "Search in chat" shows only the matching messages. A click on one leaves the
    // filter and lands on that message in the full conversation (loading the page
    // around it when it is far up), flashing it.
    const searchJumpIdRef = useRef<string | null>(null);
    const onFeedClickWhileSearching = (e: React.MouseEvent<HTMLDivElement>) => {
        if (!chatSearch.trim() || !onClearChatSearch) return;
        const target = e.target as HTMLElement;
        if (target.closest('a,button,input,textarea,video,audio,img,canvas,[role="button"],[contenteditable="true"]')) return;
        if (window.getSelection()?.toString()) return; // the reader is selecting text to copy
        const row = target.closest<HTMLElement>('[id^="msg-"]');
        if (!row) return;
        searchJumpIdRef.current = row.id.slice(4);
        onClearChatSearch();
    };
    useEffect(() => {
        const id = searchJumpIdRef.current;
        if (!id || chatSearch.trim()) return;
        searchJumpIdRef.current = null;
        // Next frame: the unfiltered feed has to commit before the row can be centred.
        const raf = requestAnimationFrame(() => jumpToMessage(id));
        return () => cancelAnimationFrame(raf);
    }, [chatSearch, jumpToMessage]);

    // Keep the jumpToMessage function accessible to Dashboard (for call-overlay jump).
    useEffect(() => {
        if (jumpToMessageRef) jumpToMessageRef.current = jumpToMessage;
    }, [jumpToMessage, jumpToMessageRef]);

    // ── Cross-channel replies (utils/crossChannelReply.ts) ─────────────────────
    /** Click on a cross-channel quote (or the chip's channel name): check the original is still there for this
     *  reader, then open its channel at it (Dashboard queues the jump; this pane remounts there). The quote spins
     *  meanwhile (`opening`); a failure says why. Rows reach it through `rowLive` (always the latest). */
    const openCrossReply = (sourceChannelId: string, messageId: string) => {
        void crossReplies?.open(sourceChannelId, messageId).then(res => {
            if (res !== 'ok') toast.push({ kind: res === 'error' ? 'error' : 'info', ...crossJumpFailureToast(res) });
        });
    };
    const retryCrossReply = (sourceChannelId: string, messageId: string) => crossReplies?.request(sourceChannelId, messageId);
    // Resolve the originals this channel's cross-channel replies quote: one fetch per source channel, once each. A
    // reply whose original the reader cannot see carries no channel and is never fetched.
    useEffect(() => {
        if (!crossReplies || !channelId) return;
        for (const m of messages as Array<{ content?: { reply_to_id?: unknown }; reply_to_channel_id?: unknown; reply_unavailable?: unknown }>) {
            const rid = m?.content?.reply_to_id;
            if (typeof rid !== 'string') continue;
            const src = replySourceOf(m, channelId);
            if (src.kind !== 'cross') continue;
            if (!(serverChannels ?? []).some(c => c.channel_id === src.channelId)) continue; // gone from the list: no access
            if (crossReplies.lookup(src.channelId, rid).status === 'idle') crossReplies.request(src.channelId, rid);
        }
    }, [messages, crossReplies, channelId, serverChannels]);
    // A jump Dashboard queued for this channel (the click on a cross-channel quote): load the page around the
    // original (the same machinery a pin / search hit uses), then centre and flash it. Consumed once.
    const consumedJumpRef = useRef<number | null>(null);
    useEffect(() => {
        if (!pendingJump || pendingJump.channelId !== channelId || consumedJumpRef.current === pendingJump.seq) return;
        if (messagesFetching) return; // the channel's own first page first, so the landing scroll does not undo the jump
        consumedJumpRef.current = pendingJump.seq;
        onPendingJumpConsumed?.(pendingJump.seq);
        const id = pendingJump.messageId;
        const load = onLoadMessageContext && channelId ? onLoadMessageContext(channelId, id).catch(() => false) : Promise.resolve(false);
        void load.then(() => jumpToMessage(id));
        // jumpToMessage changes with `messages`; the seq guard above makes a re-run a no-op.
    }, [pendingJump, channelId, messagesFetching, onLoadMessageContext, onPendingJumpConsumed, jumpToMessage]);

    // The page around a jumped-to message has landed: finish the jump.
    useEffect(() => {
        const id = pendingJumpRef.current;
        if (!id || !messages.some((m: { id?: string }) => m.id === id)) return;
        pendingJumpRef.current = null;
        jumpToMessage(id);
    }, [messages, jumpToMessage]);

    // After pagination expands (new rows painted), complete a pending jump.
    useEffect(() => {
        const id = pendingScrollMsgIdRef.current;
        if (!id) return;
        if (centreMessageRow(id)) pendingScrollMsgIdRef.current = null;
    }, [pagination.displayed, centreMessageRow]);

    // ── Instant reactions (utils/pendingReactions.ts) ──────────────────────────
    // A click changes the chip at once; the E2EE `reaction` message is sent
    // behind it (same POST ceiling and 429 handling as a message send), and a
    // failure turns the chip red with Retry / Remove. The overlay lives in a
    // module-level store, never in the stored messages.
    const reactionsVersion = usePendingReactions();
    /** Ids this device's reaction can be stored under: server channels key it by
     *  user_id (plus device_id as a fallback), DMs/groups by device_id. */
    const reactionMineKeys: string[] = activeChannel
        ? [user?.user_id, deviceId].filter((x): x is string => !!x)
        : (deviceId ? [deviceId] : []);
    /** The id an optimistic add is shown under. */
    const reactionSelfId: string = (activeChannel ? user?.user_id : deviceId) ?? '';
    const reactionConvKey = activeChannel
        ? `${deviceId ?? ''}:channel:${activeChannel.channel_id}`
        : `${deviceId ?? ''}:dm:${activeChat.id}`;

    /** One delivery attempt of a reaction, bound to THIS conversation. */
    const sendReactionFor = (msgId: string, emoji: string): ReactionSend => async (intent, signal) => {
        const channel = activeChannel;
        try {
            await sendClientContent({ type: 'reaction', target_id: msgId, emoji, action: intent }, { bounded: true, signal });
            // A bot's own post: hand the reaction to that bot, sealed to it (appsClient.handOffReaction decides; any
            // other message is never handed). Best effort: the reaction itself has landed.
            if (channel && appRowView(channel.channel_id, msgId)?.raw.app) {
                void handOffReaction({ channelId: channel.channel_id, serverId: channel.server_id ?? null, messageId: msgId, emoji, action: intent });
            }
        } catch (err) {
            if (!signal.aborted) console.error('Failed to send reaction:', err instanceof Error ? `${err.name}: ${err.message}` : String(err));
            // This device's channel key is behind: start fetching it so Retry can work.
            const m = err instanceof Error ? err.message : String(err);
            if (channel && (isStaleEpochError(err) || /No channel key|Channel key for epoch/.test(m))) {
                onChannelKeyMissing?.(channel.server_id, channel.channel_id);
            }
            throw err;
        }
    };

    const handleReact = (msgId: string, emoji: string, currentHasIt: boolean) => {
        // Moment: ten reactions to your OWN messages in two minutes. Which
        // message is yours is the only fact used (never the emoji's target text).
        if (!currentHasIt) {
            const target = messages.find(m => m.id === msgId);
            if (target && isOwnRow(target)) {
                const r = selfReact(selfReactTimes.current);
                selfReactTimes.current = r.times;
                if (r.fire) requestMoment('self-fan');
            }
        }
        reactionStore.toggle({ convKey: reactionConvKey, msgId, emoji, baseHas: currentHasIt, send: sendReactionFor(msgId, emoji) });
        setShowEmojiPicker(null);
    };

    /** Retry a red chip: same reaction, a fresh attempt. */
    const retryReaction = (key: string, msgId: string, emoji: string) => {
        reactionStore.retry(key, sendReactionFor(msgId, emoji));
    };

    // Fold the confirmed state (HTTP response, WS echo, history) into the overlay.
    useEffect(() => {
        if (!reactionStore.hasEntries(reactionConvKey)) return;
        const byId = new Map<string, { reactions?: Record<string, unknown> }>();
        for (const m of messages as Array<{ id?: string; reactions?: Record<string, unknown> }>) if (m?.id) byId.set(m.id, m);
        reactionStore.reconcile(reactionConvKey, (msgId, emoji) => {
            const m = byId.get(msgId);
            if (!m) return undefined;
            const ids = Array.isArray(m.reactions?.[emoji]) ? m.reactions![emoji] as string[] : [];
            return ids.some(id => reactionMineKeys.includes(id));
        });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reactionMineKeys is derived from user/deviceId/activeChannel
    }, [messages, reactionsVersion, reactionConvKey]);

    /** The latest handleSendAll (a send that converts a pending shortcut first re-enters through it after a flush). */
    const sendAllRef = useRef<(e?: React.FormEvent, opts?: { everyoneConfirmed?: boolean }) => Promise<void>>(async () => {});

    /** Whatever was in the composer when an edit was opened, restored on cancel. */
    const preEditDraftRef = useRef<string>('');
    /** Set by startEdit: put the caret at the end of the composer once the
     *  edited text is committed. Every edit entry point (hover Edit, context
     *  menu, Up-arrow) goes through startEdit, so they all get it. */
    const caretToEndRef = useRef(false);
    useLayoutEffect(() => {
        const ta = inputRef.current;
        if (!ta) return;
        if (caretToEndRef.current) {
            caretToEndRef.current = false;
            restoreCaretRef.current = false;
            ta.placeCaretAtEnd();
        } else if (restoreCaretRef.current) {
            // A restored draft: caret at its end and the box sized to it, but
            // without taking focus — the pane may open with focus elsewhere.
            restoreCaretRef.current = false;
            ta.placeCaretAtEnd({ focus: false });
        }
    });

    // ── Draft persistence ────────────────────────────────────────────────────
    // Save the composer text as it changes (debounced inside the store), except
    // while an edit is open: the box then holds the EDITED message, not a
    // draft, and the real draft is parked in preEditDraftRef (it is already in
    // the store from before the edit began). Sending / emptying the box writes
    // '' which removes the draft. Writing is a no-op when the text equals what
    // is stored — so the draft just restored on mount is never written back —
    // and while the account's records are cold (see composerDrafts.ts).
    useEffect(() => {
        if (!draftUserId || !draftConvKey || editingId) return;
        composerDrafts.set(draftUserId, draftConvKey, inputText, activeChannel?.server_id);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- server_id is immutable for a channel
    }, [inputText, editingId, draftUserId, draftConvKey]);
    // Leaving the conversation (unmount) pushes a pending debounced write out.
    useEffect(() => () => composerDrafts.flush(), []);
    // Opened while the account's records were still cold (an explicit sign-in
    // lands here before they decrypt): pick the draft up once they are
    // readable, unless the user has already started typing.
    useEffect(() => {
        if (!draftUserId || !draftConvKey || secureLocalStore.isAccountReady(draftUserId)) return;
        let cancelled = false;
        void composerDrafts.whenReady().then(() => {
            if (cancelled) return;
            const saved = composerDrafts.get(draftUserId, draftConvKey);
            if (!saved) return;
            restoreCaretRef.current = true;
            setInputText(prev => (prev === '' ? saved : prev));
        }, () => { /* stays empty */ });
        return () => { cancelled = true; };
    }, [draftUserId, draftConvKey]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    const startEdit = (msg: any) => {
        // Opening an edit replaces the composer contents; hold the draft so
        // Escape / Cancel can hand it back instead of silently eating it.
        if (!editingId) {
            preEditDraftRef.current = inputText;
            preEditFontRef.current = composerFont;
            preEditCardRef.current = cardOverride;
        }
        // The edit shows the message's own card style; it is kept unless changed.
        {
            const own = cardStyleOfContent(msg.content);
            setCardOverride(own ? { style: own } : null);
            setEditCardTouched(false);
        }
        // The edit shows (and keeps, unless changed) the message's own font; a
        // whole-message `size` loads as a size span over all of its text.
        setComposerFont(messageFontOf(msg.content));
        setEditingId(msg.id);
        setReplyingId(null);
        // The composer speaks DISPLAY text (`@name`, `:party:`); the stored
        // message is WIRE text (`<@u:ID:name>`, `<:party:ID>`). Loading the
        // wire form straight in put the raw token in front of the user and
        // made them edit around it. Convert for display, and seed the token
        // maps first so `buildWireText` can put every untouched mention back
        // exactly as it was on save — see tokenMapsFromWireText.
        const rawText = msg.content.text || '';
        const seeds = tokenMapsFromWireText(rawText);
        mentionTokenMapRef.current = { ...mentionTokenMapRef.current, ...seeds.mentions };
        emojiTokenMapRef.current   = { ...emojiTokenMapRef.current, ...seeds.emojis };
        // Same round-trip for #channel links: an untouched `#name` keeps its
        // link on save instead of silently becoming plain text.
        channelRefMapRef.current   = { ...channelRefMapRef.current, ...channelRefNameMap(msg.content.channel_refs) };
        setInputText(applyMessageSize(mentionsToDisplayText(rawText), messageSizeOf(msg.content)));
        // Caret to the END of the message being edited, box scrolled there.
        // The layout effect above does it once React has committed the new
        // value (placing it from a bare timer raced the commit, and a focus()
        // on the not-yet-updated textarea left the caret at the start). The
        // timer is only the backstop for a no-op state change (re-opening the
        // edit already showing), where nothing re-renders to run that effect.
        caretToEndRef.current = true;
        setTimeout(() => {
            if (!caretToEndRef.current) return;
            caretToEndRef.current = false;
            inputRef.current?.placeCaretAtEnd();
        }, 0);
    };

    /** Start replying to a message. Replying never throws away what was typed —
     *  it used to blank the composer, silently eating a draft. If an EDIT is
     *  open its text goes (it is not a draft) and the draft held for the edit
     *  comes back. */
    const beginReply = (id: string) => {
        if (!canStartReply) return;   // nowhere to send a reply from here
        if (editingId) {
            setEditingId(null);
            setInputText(preEditDraftRef.current);
            preEditDraftRef.current = '';
            setComposerFont(preEditFontRef.current);
            setCardOverride(preEditCardRef.current);
            setEditCardTouched(false);
        }
        setReplyingId(id);
        if (canReplyHere) setTimeout(() => inputRef.current?.focus(), 0);
    };

    /** Abandon the in-progress edit, restore the pre-edit draft, refocus the composer. */
    const cancelEdit = () => {
        const draft = preEditDraftRef.current;
        preEditDraftRef.current = '';
        setEditingId(null);
        setInputText(draft);
        setComposerFont(preEditFontRef.current);
        setCardOverride(preEditCardRef.current);
        setEditCardTouched(false);
        // Caret to the end of the restored draft rather than wherever the
        // edited text left it.
        setTimeout(() => inputRef.current?.placeCaretAtEnd(), 0);
    };

    // Escape backs out of an edit wherever focus is — the composer handler
    // below only saw it while the textarea itself was focused, so clicking the
    // message list and pressing Esc did nothing. The suggestion popups register
    // after the edit starts, so an open popup is on top and closes first.
    useEscape(() => cancelEdit(), !!editingId);
    useEscape(() => { setMentionSuggestions([]); setMentionQueryRange(null); }, mentionSuggestions.length > 0);
    useEscape(() => { setChannelSuggestions([]); setChannelQueryRange(null); }, channelSuggestions.length > 0);
    useEscape(() => { setEmojiSuggestions([]); setEmojiQueryRange(null); }, emojiSuggestions.length > 0);
    // TASK 2: reply mode had no Escape-to-cancel before (Discord does this).
    // Doesn't touch the typed draft — only clears which message is quoted.
    useEscape(() => { setReplyingId(null); setTimeout(() => inputRef.current?.focus(), 0); }, !!replyingId || !!crossReply);

    // ── Instant-send delivery (utils/pendingSend.ts, utils/deliveryQueue.ts) ──
    /** Recipient devices for a DM/group send, fresh from the server.
     *  claim_otp=1 consumes a one-time prekey per recipient device
     *  (per-message forward secrecy), so every result is single-use. */
    const fetchConversationDevices = async (conversationId: string): Promise<RecipientDevice[]> => {
        const raw = await trackActivity('send:devices', () => axios.get(apiUrl`/conversations/${conversationId}/devices?claim_otp=1`, {
            headers: { Authorization: `Bearer ${token}`, 'x-device-id': deviceId }
        }).then(r => r.data));
        if (!Array.isArray(raw)) {
            throw new Error(`[E2EE] /conversations/${conversationId}/devices returned ${typeof raw} instead of array`);
        }
        return raw;
    };

    /** Start claiming the NEXT message's recipients while it is still being
     *  typed, so Enter does not wait a round trip for them
     *  (utils/recipientBundles.ts — single use, bounded age). */
    const primeRecipients = (conversationId: string) => {
        recipientBundles.prime(recipientBundleKey(deviceId, conversationId), () => fetchConversationDevices(conversationId));
    };
    /** This send's recipients: the bundle primed while typing, else a fresh claim. */
    // C-01: a DM to a verified contact is held while the roster lists a device of
    // theirs you never verified (utils/newDeviceHold.ts). DMs only; groups pass.
    const takeRecipients = (conversationId: string): Promise<RecipientDevice[]> =>
        recipientBundles.take(recipientBundleKey(deviceId, conversationId), () => fetchConversationDevices(conversationId))
            .then(devs => { guardDmRecipients(user?.user_id ?? '', conversationId, devs); return devs; });

    /** `replyChannelId`: a cross-channel reply's source, declared in the POST body (never in the content). */
    type DeliveryJob = {
        kind: 'dm' | 'channel'; conversationId: string; serverId?: string; content: ClientContent; replyChannelId?: string; rulesVersion?: number;
        /** Work that must finish before encryption but must NOT hold the shown row back (a sticker's
         *  sender-side explicit label). Runs at once, inside this job's PREPARE, so the job keeps its
         *  place in the lane. Resolves the content to send (the row is patched to it when it differs),
         *  or null = refused: the row is taken back and nothing is sent. */
        finalize?: () => Promise<ClientContent | null>;
        /** Channel only: the server's row id, just before the shown row takes it. */
        onPosted?: (rowId: string) => void;
    };
    /** One delivery lane per conversation, shared by every ChatPane mount. */
    const deliveryKey = (kind: 'dm' | 'channel', conversationId: string) => `${deviceId ?? ''}:${kind}:${conversationId}`;

    /** Deliver a message that is already in the feed: encrypt (overlapping the
     *  previous message's POST), then POST strictly after it, then mark it
     *  delivered — taking the server's id (channel) and the server's time, which
     *  moves it to the position every other member sees — or failed. Never
     *  throws: a failure belongs to the message, not to the composer. */
    const enqueueDelivery = (job: DeliveryJob): void => {
        const clientMsgId = job.content.client_msg_id;
        if (!clientMsgId) return;
        const headers = { Authorization: `Bearer ${token}`, 'x-device-id': deviceId };
        // Personal emojis' bytes are added here, at the last moment, so the in-feed
        // copy and the retry queue never carry them.
        const finalContentP: Promise<ClientContent | null> = job.finalize ? job.finalize() : Promise.resolve(job.content);
        const contentJsonP: Promise<string | null> = finalContentP.then(c => {
            if (c === null) {
                // Refused before anything left this device: take the shown row back (local only).
                markCancelled(clientMsgId);
                discardUnsent({ id: clientMsgId, content: job.content });
                return null;
            }
            if (c !== job.content) onPatchSentMessage?.(job.kind, job.conversationId, clientMsgId, { content: c });
            return serializeForSend(c, personalEmojis().store);
        });
        // Beta diagnostics: msg_pending_stuck if this is still unsettled in 30 s.
        let sendFailed = false;
        watchPendingSend(() => sendFailed || wasDelivered(clientMsgId) || wasCancelled(clientMsgId), { kind: job.kind });
        const fail = (err: unknown) => {
            sendFailed = true;
            reportBeta('msg_send_failed', sendFailureDetail(err, job.kind));
            reportStaleEpochRefused(err, 'send');
            console.error('Failed to send:', err instanceof Error ? `${err.name}: ${err.message}` : String(err), err);
            onPatchSentMessage?.(job.kind, job.conversationId, clientMsgId, { send_state: 'failed', send_error: sendFailureReason(err) });
            if (job.kind === 'channel') syncSlowmodeFromError(err, job.conversationId);
            const msg = err instanceof Error ? err.message : String(err);
            // This device hasn't got the channel's Sender Key: start fetching it
            // so a Retry can succeed.
            if (job.kind === 'channel' && job.serverId && (/No channel key|Channel key for epoch/.test(msg) || isStaleEpochError(err))) {
                onChannelKeyMissing?.(job.serverId, job.conversationId);
            }
        };
        if (job.kind === 'channel') {
            const c = job.content as { text?: string; reply_to_id?: string; mentions?: { type: string }[] };
            const mentionsEveryone = (c.mentions ?? []).some(m => m.type === 'everyone' || m.type === 'here');
            const containsUrl = /https?:\/\/[^\s<>"{}|\\^`[\]]+/.test(c.text ?? '');
            void deliveryQueue.enqueue(deliveryKey('channel', job.conversationId), {
                prepare: async () => {
                    const contentJson = await contentJsonP;
                    if (contentJson === null) return null; // refused (finalize): nothing to send
                    const franked = await frankForSend(contentJson, { contextKind: 'channel', contextId: job.conversationId, senderUserId: user?.user_id, senderDeviceId: deviceId });
                    const enc = await trackActivity('send:encrypt', () => window.electronAPI!.encryptChannelMessage(franked.contentJson, job.conversationId, { user_id: user?.user_id, device_id: deviceId }));
                    // The commitment travels beside the ciphertext, in the POST header.
                    return { ...enc, franked };
                },
                post: async (prepared) => {
                    if (!prepared) return;
                    const { epoch, nonce_b64, ciphertext_b64, signature_b64, franked } = prepared;
                    // The commitment rides in a header; `headers` is this job's own object.
                    Object.assign(headers, frankingHeaders(franked));
                    // An earlier attempt already landed (late) or the user discarded it.
                    if (wasDelivered(clientMsgId) || wasCancelled(clientMsgId)) return;
                    // A 429 waits out the server's window and tries again (the
                    // limit is respected, never exceeded) instead of failing.
                    const resp = await trackActivity('send:post', () => withRateLimitRetry(() => axios.post(apiUrl`/channels/${job.conversationId}/messages`, markRulesChecked({
                        sender_device_id: deviceId,
                        epoch,
                        nonce_b64,
                        ciphertext_b64,
                        signature_b64,
                        ...(c.reply_to_id ? { reply_to_id: c.reply_to_id, ...(job.replyChannelId ? { reply_to_channel_id: job.replyChannelId } : {}) } : {}),
                        ...(mentionsEveryone ? { mentions_everyone: true } : {}),
                        ...(containsUrl ? { contains_url: true } : {}),
                        ...(cardStyledFlag(c) ? { styled: true } : {}),
                    }, job.rulesVersion), { headers, timeout: SEND_POST_TIMEOUT_MS })));
                    markDelivered(clientMsgId);
                    if (!isSelfChat) noteAchievementMessage(job.serverId ?? null); // achievements: local counters only
                    if (resp.data?.id) job.onPosted?.(resp.data.id);
                    onPatchSentMessage?.('channel', job.conversationId, clientMsgId, {
                        send_state: null,
                        id: resp.data?.id,
                        sender_user_id: resp.data?.sender_user_id ?? undefined,
                        // The server's created_at — what every other member sorts
                        // this message by — replaces this device's compose time.
                        timestamp: resp.data?.created_at ? clampFutureTimestamp(String(resp.data.created_at)) : undefined,
                    });
                },
                fail,
            });
        } else {
            void deliveryQueue.enqueue(deliveryKey('dm', job.conversationId), {
                prepare: async () => {
                    const contentJson = await contentJsonP;
                    if (contentJson === null) return null; // refused (finalize): no recipients claimed, nothing sent
                    const devices = await takeRecipients(job.conversationId);
                    // RC-2: address exactly the devices that got wrapped.
                    const franked = await frankForSend(contentJson, { contextKind: 'dm', contextId: job.conversationId, senderUserId: user?.user_id, senderDeviceId: deviceId });
                    const enc = await trackActivity('send:encrypt', () => encryptAndAddress(franked.contentJson, user!.user_id, devices, deviceId ?? undefined, job.conversationId));
                    // The commitment travels beside the ciphertext, in the POST header.
                    return { ...enc, franked };
                },
                post: async (prepared) => {
                    if (!prepared) return;
                    const { ciphertext_b64, recipient_device_ids, franked } = prepared;
                    Object.assign(headers, frankingHeaders(franked), notifyHintHeaders(job.content));
                    if (wasDelivered(clientMsgId) || wasCancelled(clientMsgId)) return;
                    const resp = await trackActivity('send:post', () => withRateLimitRetry(() => axios.post(`${API_BASE}/messages/send`, {
                        conversation_id: job.conversationId,
                        recipient_device_ids,
                        envelope_type: 'signal_chat',
                        ciphertext_b64,
                        sent_at_client: new Date().toISOString()
                    }, { headers, timeout: SEND_POST_TIMEOUT_MS })));
                    // The server's received_at_server: the ordering key (and time)
                    // every recipient gets for this message. An older API does not
                    // return it; the row then simply stays where it is.
                    const serverTs = typeof resp.data?.received_at_server === 'string' ? resp.data.received_at_server : undefined;
                    const partial = backlogPartialNotice(resp.data);
                    if (partial) toast.push({ kind: 'info', ...partial });
                    markDelivered(clientMsgId);
                    if (!isSelfChat) noteAchievementMessage(null); // achievements: local counters only
                    onPatchSentMessage?.('dm', job.conversationId, clientMsgId, serverTs
                        ? { send_state: null, server_ts: serverTs, timestamp: clampFutureTimestamp(serverTs) }
                        : { send_state: null });
                },
                fail,
            });
        }
    };

    /** Retry a failed message: same content, same client_msg_id (so a copy the
     *  server did get, with only the reply lost, dedupes on every receiver). */
    const retrySend = (msg: { id: string; content?: unknown }) => {
        const content = msg.content as ClientContent | undefined;
        const clientMsgId = content?.client_msg_id;
        if (!content || !clientMsgId) return;
        const kind: 'dm' | 'channel' = activeChannel ? 'channel' : 'dm';
        const conversationId = activeChannel ? activeChannel.channel_id : activeChat.id;
        // An attachment (or library GIF) whose upload never finished still names its placeholder: run the upload again, never send the placeholder.
        const unfinished = isLocalAttachmentId((content as { attachment_id?: unknown }).attachment_id);
        const reupload = unfinished ? pendingGifUploads.get(clientMsgId) : undefined;
        if (unfinished && !reupload) {
            // The bytes are gone (the app was restarted): only the user can pick the file again.
            if ((content as { mime?: unknown }).mime === 'image/gif') toast.push({ kind: 'warning', title: i18n.t('Couldn\'t send GIF'), message: i18n.t('Please pick the GIF again.') });
            else toast.push({ kind: 'warning', title: i18n.t('Couldn\'t send file'), message: i18n.t('Please attach the file again.') });
            return;
        }
        // Back to pending: the "!" hides and the 10 s clock starts over.
        clearCancelled(clientMsgId);
        sendClock.restart(clientMsgId);
        onPatchSentMessage?.(kind, conversationId, clientMsgId, { send_state: 'sending' });
        // A cross-channel reply's own copy carries its source (set when it was sent), so a retry declares it again.
        const replyChannelId = kind === 'channel' ? replyWireFields(msg as { reply_to_channel_id?: unknown }).reply_to_channel_id : undefined;
        const send = (rulesVersion?: number) =>
            enqueueDelivery({ kind, conversationId, serverId: activeChannel?.server_id, content, ...(reupload ? { finalize: reupload } : {}), ...(replyChannelId ? { replyChannelId } : {}), ...(rulesVersion !== undefined ? { rulesVersion } : {}) });
        // The server rules may have changed since it was first checked (a 409 RULESET_STALE is exactly that): a retried text message is
        // checked again, the way the composer checks it, and declares the version that checked it (see markRulesChecked).
        const c = content as { type?: unknown; text?: unknown; mentions?: unknown; sticker?: unknown };
        if (kind !== 'channel' || !activeChannel || c.type !== 'text' || typeof c.text !== 'string' || c.sticker !== undefined) { send(); return; }
        const roles = mentionView.myRoleIds;
        void checkTextForSend(activeChannel.server_id, conversationId, mentionsToDisplayText(c.text), ruleMentionsFromContent(c.mentions),
            { user_id: user?.user_id ?? undefined, ...(roles ? { roles: [...roles] } : {}) })
            .catch(() => null)
            .then((r) => {
                if (r?.note) {
                    onPatchSentMessage?.(kind, conversationId, clientMsgId, { send_state: 'failed', send_error: r.note.text });
                    toast.push({ kind: 'warning', title: r.note.kind === 'update' ? i18n.t('Update Cipherline to chat here') : i18n.t('Message not sent'), message: r.note.text });
                    return;
                }
                send(r?.version);
            });
    };

    /** Delete a message that never reached anyone — local only, nothing to tell the server. */
    const discardUnsent = (msg: { id: string; content?: unknown }) => {
        // An attempt still waiting its turn in the queue must not send it after all.
        const cid = (msg.content as { client_msg_id?: string } | undefined)?.client_msg_id;
        if (cid) markCancelled(cid);
        const del = {
            id: `unsend-${msg.id}`,
            content: { type: 'delete', target_id: msg.id } as unknown as ClientContent,
            sender_device_id: deviceId,
            timestamp: new Date().toISOString(),
        };
        if (activeChannel) onChannelMessageSent?.({ ...del, conversation_id: activeChannel.channel_id });
        else onMessageSent({ ...del, conversation_id: activeChat.id });
    };

    /**
     * The `embeds` for a message about to be sent / saved (packages/shared
     * link-embeds.ts): the composer's ready previews (waiting at most
     * `deadlineMs` for ones still building), thumbnails inline or uploaded
     * as encrypted attachments, checked with the reader's own validator. An
     * EDIT keeps the original's preview for a link whose new one is not ready
     * (or when previews are off), and drops the ones whose link is gone or that
     * were removed with ×. Never throws: a failure sends no preview.
     */
    const outgoingLinkEmbeds = async (wireText: string, editTargetId: string | null, onLate?: (urls: string[]) => void, deadlineMs: number = SEND_DEADLINE_MS): Promise<LinkEmbed[]> => {
        try {
            const urls = embedUrlsOf(wireText);
            if (urls.length === 0) return [];
            const upload = token
                ? createThumbUploader({ token, apiBase: API_BASE, ...(activeChannel ? { channelId: activeChannel.channel_id } : { conversationId: activeChat.id }) })
                : null;
            const built = await takeAndFinalize(wireText, linkPreviews.take, upload, deadlineMs, editTargetId ? undefined : onLate);
            if (!editTargetId) return built;
            const original = messages.find(m => m.id === editTargetId)?.content;
            const kept = sanitizeLinkEmbeds(original?.embeds, urls);
            const merged = urls
                .map(u => built.find(e => e.url === u) ?? (linkPreviews.isDismissed(u) ? undefined : kept.find(e => e.url === u)))
                .filter((e): e is LinkEmbed => !!e);
            return sanitizeLinkEmbeds(merged, urls);
        } catch {
            return [];
        }
    };

    /**
     * A preview that was not ready at send (a slow page, or a page snapshot
     * still being taken) is ATTACHED to the sent message when it arrives,
     * within LATE_EMBED_WAIT_MS: an embeds-only edit (same text, refs, font
     * and size; `embeds_only: true`) that readers do not mark "(edited)"
     * (link-embeds.ts isEmbedsOnlyEdit). Carries on when the person leaves the
     * chat (this pane unmounts): the row is read from the app's store and the
     * edit goes through this pane's last send, still aimed at its own chat.
     * Given up when the message was edited / deleted / had a preview removed
     * meanwhile, never delivered, or nothing better came. Never throws, never
     * toasts.
     */
    const lateEmbedCtxRef = useRef<{ convKey: string; send: (c: ClientContent) => Promise<void> } | null>(null);
    useLayoutEffect(() => {
        lateEmbedCtxRef.current = {
            convKey: activeChannel ? `c:${activeChannel.channel_id}` : `d:${activeChat.id}`,
            send: (c) => sendClientContent(c),
        };
    });
    const attachLateEmbeds = async (job: LateAttachJob & { convKey: string; clientMsgId: string }) => {
        try {
            await runLateAttach(job, {
                awaitFinal: awaitFinalPreview,
                finalize: finalizeEmbeds,
                findRow: () => sentRowIn(readThread(job.convKey.startsWith('c:') ? 'channel' : 'dm', job.convKey.slice(2)), job.clientMsgId),
                send: async (edit) => {
                    const ctx = lateEmbedCtxRef.current;
                    if (!ctx || ctx.convKey !== job.convKey) return;
                    await ctx.send(edit as ClientContent);
                },
            });
        } catch (err) {
            console.warn('[embeds] late preview not attached:', err instanceof Error ? err.message : String(err));
        }
    };

    /** Own message: "Remove embed" — an edit with the same text, font, size and links, minus that preview. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- message rows are untyped REST/WS payloads (tracked typing debt)
    const removeLinkEmbed = (msg: { id: string; content: any }, url: string) => {
        const c = msg.content;
        if (!c || c.type !== 'text') return;
        const rest = sanitizeLinkEmbeds(c.embeds, embedUrlsOf(String(c.text ?? ''))).filter(e => e.url !== url);
        void dispatchAction({
            type: 'edit', target_id: msg.id, text: c.text,
            ...(Array.isArray(c.channel_refs) && c.channel_refs.length > 0 ? { channel_refs: c.channel_refs } : {}),
            ...fontField(messageFontOf(c)), ...sizeField(messageSizeOf(c)),
            embeds: rest,
        });
    };

    /** A DM with a bot goes through the bot store, not the message queue. A failed send stays in the feed with
     *  Try again / Discard (AppDmContent). */
    const sendToBotDm = (draft: string) => {
        const text = toWireText(draft).trim();
        if (!botDm?.ready || !text) return;
        setInputText('');
        emojiTokenMapRef.current = {};
        followBottomRef.current = true;
        void sendAppDm(botDm.appId, text);
    };

    const handleSendAll = async (e?: React.FormEvent, opts?: { everyoneConfirmed?: boolean }) => {
        e?.preventDefault();
        // A shortcut typed right up to the send (`**bold**` then Enter) converts
        // first, like Slack; the send then runs on the converted text.
        if (inputRef.current?.commitPending()) {
            flushSync(() => {});
            return sendAllRef.current(undefined, opts);
        }
        // Text size (utils/formatting/richWire extractUniformSize): ONE size for
        // the whole message goes out as the per-message `size` field with clean
        // text (what older clients render best); mixed sizes stay [small] /
        // [large] spans in the text, with no field.
        const sized = extractUniformSize(inputText);
        if (botDm) { sendToBotDm(sized.text); return; }
        if (!bundleReady) { toast.push({ kind: 'info', title: i18n.t('Please Wait'), message: i18n.t('Establishing secure session — please wait a moment') }); return; }
        if (sending || (stagedFiles.length === 0 && !inputText.trim())) {
            if (!sending && stagedFiles.length === 0 && !inputText.trim()) {
                // Empty send egg — every 3rd poke crashes the icon + cycles placeholder
                emptySendRef.current += 1;
                if (emptySendRef.current >= 3) {
                    emptySendRef.current = 0;
                    recordEggFound('plane-crash');
                    playIco(sendIcoRef.current, 'play-crash', true);
                    const idx = emptySendPlaceholder.current % EMPTY_SEND_POOL.length;
                    emptySendPlaceholder.current += 1;
                    flashPlaceholder(EMPTY_SEND_POOL[idx]);
                }
            }
            return;
        }
        if (inputText.length > MAX_TEXT_MESSAGE_LENGTH) {
            toast.push({
                kind: 'warning',
                title: i18n.t('Message too long'),
                message: i18n.t('Messages are capped at {MAX_TEXT_MESSAGE_LENGTH} characters. This one is {count}.', { MAX_TEXT_MESSAGE_LENGTH: MAX_TEXT_MESSAGE_LENGTH.toLocaleString(), count: inputText.length.toLocaleString() }),
            });
            return;
        }

        // Explicit-image handling happens on the sender's device, once (D3a), inside each file's instant send (sendAttachmentInstant):
        // in a server whose rule is Block, a picture the model labels 'explicit' is taken back before any byte leaves this device;
        // everywhere else it is sent WITH its label, and viewers blur or block by their own setting.

        // Server rules (moderation Phase 3b): re-check at the moment of sending, never trusting the debounced hint. A blocked message
        // is never sent and its text stays in the composer.
        // The message is judged as typed AND as it will arrive (the wire text shown the way receivers and a moderator's automod device
        // read it), and the POST declares exactly the version that judged it (markRulesChecked): a Block-rule hit at the declared version
        // is then proof the sender's app skipped this check (utils/rules/automodVerdict.ts), never a race with a rules update.
        let checkedRulesVersion: number | undefined;
        if (isServerChannel && !editingId) {
            await composerRules.ready();
            let ruleNote = composerRules.check(inputText);
            if (!ruleNote && inputText.trim()) {
                try { ruleNote = composerRules.check(mentionsToDisplayText(toWireText(sized.text))); } catch { /* the typed text was checked */ }
            }
            if (ruleNote) {
                toast.push({ kind: 'warning', title: ruleNote.kind === 'update' ? i18n.t('Update Cipherline to chat here') : i18n.t('Message not sent'), message: ruleNote.text });
                return;
            }
            checkedRulesVersion = composerRules.version();
            // Feeds the repeated-message rule (a fingerprint of this message, never its text).
            if (activeChannel && user?.user_id) noteMessageForRules(activeChannel.server_id, activeChannel.channel_id, user.user_id, inputText, composerMentions);
        }

        // ── Rate-limit check ────────────────────────────────────────────────
        // Plain text is NOT refused here: it goes into the per-conversation delivery queue, which sends in order and
        // waits out the server's `message` window on a 429 (withRateLimitRetry), so a quick burst just lands a moment
        // later. Refusing it locally (5 per 5 s - stricter than the server's 5 per 3 s) only showed "That was a lot at
        // once" in ordinary fast chatting. Files and edits are sent directly and awaited, so they keep the local limit.
        const queuedText = !editingId && stagedFiles.length === 0 && inputText.trim().length > 0;
        const delay = queuedText ? 0 : getRateLimitDelay();
        if (delay > 0) {
            startCooldown(delay);
            return;
        }
        // Slowmode: not yet (an edit is not a new message and goes through).
        if (activeChannel && !editingId && slowmodeSecs > 0 && !slowmodeExempt) {
            const left = slowmodeLeftMs(slowUserId, activeChannel.channel_id);
            if (left > 0) {
                setSlowLeftMs(left);
                setSlowNudge(n => n + 1);
                return;
            }
        }
        // ────────────────────────────────────────────────────────────────────

        // ── Big-room @everyone / @here: ask first ───────────────────────────
        // Same parse the channel send does below (display text → wire tokens →
        // mention entries); only the mention TYPES and the roster COUNT are
        // looked at. A user without MENTION_EVERYONE never sees the dialog —
        // the permission refusal further down still answers them. Nothing has
        // been touched yet, so returning here leaves the draft exactly as typed;
        // "Send to everyone" re-enters with everyoneConfirmed. Enter-to-send and
        // the send button both arrive here.
        let bigRoomMass: 'everyone' | 'here' | null = null;
        if (activeChannel && !editingId && inputText.trim()) {
            try {
                const wire = toWireText(sized.text);
                const parsed = extractInviteCode(wire.trim()) ? [] : extractMentionsFromText(wire);
                // Only the people who can SEE this channel, not the whole server.
                const memberCount = mentionAudienceCount(mentionMembers, everyoneAudienceFilter, user?.user_id);
                if (needsEveryoneConfirm({
                    mentions: parsed, memberCount, isServerChannel, canMention,
                    isEdit: false, alreadyConfirmed: !!opts?.everyoneConfirmed,
                })) {
                    setEveryoneAsk({ kind: massMentionOf(parsed) ?? 'everyone', count: memberCount ?? 0 });
                    return;
                }
                if (canMention && isBigRoom(memberCount)) bigRoomMass = massMentionOf(parsed);
            } catch { /* the check never blocks a send on its own */ }
        }

        // ── Does this submit get to move the viewport? ───────────────────────
        // This one handler serves both "send new content" and "submit an edit to
        // a message that already exists". Only the first is allowed to drag the
        // feed to the bottom: an edit is reached by scrolling UP, and snapping
        // down on submit threw the user away from what they were reading.
        // Decision logic + rationale: utils/feedScrollDecision.ts.
        const submitKind = classifySubmit({ editingId, stagedFileCount: stagedFiles.length });
        const viewportAction = decideViewportAction({
            kind: submitKind,
            wasAtBottom: isAtBottomRef.current,
        });
        const keepViewport = viewportAction === 'preserve-anchor';
        // Measure the edited row BEFORE anything commits; the layout effect
        // further down restores it once the new text (and the unmounting
        // "Editing Message" strip) have changed the feed's layout.
        if (keepViewport && editingId) captureEditAnchor(editingId);
        else editAnchorRef.current = null;

        // Paper-plane fly on a real send (the flat send button has no kit pressAnim).
        playIco(sendIcoRef.current, 'play-send');
        if (!editingId) runSendTouches();
        hasSentOnce.current = true;
        // Moment: your first note to yourself (once ever; reads nothing but "is this your own chat").
        if (isSelfChat && !editingId) requestMoment('note-to-self');
        if (!keepViewport) followBottomRef.current = true;   // follow down when the user sends
        setSending(true);
        if (activeChannel && !editingId) noteSlowmodeSend();

        // ── Plain text is INSTANT ────────────────────────────────────────────
        // A text-only send is put in the feed (marked 'sending') and the
        // composer is cleared the moment the content is built; the devices
        // fetch → encrypt → POST happens behind it, in order, through
        // enqueueDelivery. A failure never takes the message back: it stays in
        // the feed marked "Not delivered" with Retry / Delete
        // (utils/pendingSend.ts). Files are instant the same way
        // (sendAttachmentInstant): each is in the feed at once with its upload
        // progress, and the text typed with them follows them in the lane.
        // Only an edit keeps the original, awaited flow.
        const filesToSend = stagedFiles;
        for (const file of filesToSend) sendAttachmentInstant(file);
        if (filesToSend.length > 0) setStagedFiles([]);
        // The card style this message carries (validated, under the byte cap),
        // captured before the composer resets the one-message override.
        const outgoingCard = cardGate.allowed ? cardOverride : null;
        const textOnly = !editingId && inputText.trim().length > 0;
        // `as` cast: assigned inside a closure, which TypeScript's flow analysis
        // does not see, so it would narrow it to false in the finally.
        let earlyReleased = false as boolean;
        const releaseComposerEarly = (countsAsSend = true) => {
            earlyReleased = true;
            if (countsAsSend) sendTimestamps.current.push(Date.now()); // the rate limiter counts it NOW, not after the round trip
            emojiTokenMapRef.current = {}; // picks belong to the message just sent
            setInputText('');
            // Left the chat while the preview was being waited for: the pane is gone and
            // cannot clear its saved draft itself, so the sent text would come back.
            if (draftUserId && draftConvKey && composerDrafts.get(draftUserId, draftConvKey) === inputText) {
                composerDrafts.clear(draftUserId, draftConvKey);
            }
            // Nothing sticks after a send: the next message starts at the
            // default font and size, with no style switched on, and the
            // card back on the saved style (a one-message override is spent).
            setComposerFont(null);
            setCardOverride(null);
            setLoudInput(false);
            emptySendRef.current = 0;
            draftHighWater.current = 0;
            draftErases.current = 0;
            attachRemovals.current = 0;
            setReplyingId(null);
            if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
            sendTypingEvent('typing:stop', activeChat.id);
            setSending(false);
            if (!keepViewport) {
                requestAnimationFrame(() => revealNewMessage());
            }
        };
        // Files only: they are already in the feed and on their way.
        if (!editingId && !inputText.trim()) { releaseComposerEarly(false); return; }
        try {
            // An awaited send (an edit) first lets every message already
            // queued for this conversation go out: it must not overtake them,
            // or an edit could reach people before the message it edits.
            if (!textOnly) {
                await deliveryQueue.idle(activeChannel ? deliveryKey('channel', activeChannel.channel_id) : deliveryKey('dm', activeChat.id));
            }
            // DM/group recipients are resolved PER MESSAGE (takeRecipients),
            // never once per send and shared: each resolution claims one
            // one-time prekey per recipient device, and the recipient deletes
            // that prekey after the first message that used it — so a second
            // file (or the text after a file) encrypted to the same claim was
            // undecryptable for every recipient. Channel sends use the Sender
            // Key and need no recipient list.

            // Send or Edit text if present
            if (inputText.trim()) {
                // Transform display text (@label) → wire tokens (<@type:id:label>) before sending.
                // For channel mode we have a full label→token map; for DM/group mode the map is
                // populated with @everyone/@here only (no member list needed there).
                const wireText = toWireText(sized.text);
                // #channel links: server channels only, and only the picked /
                // seeded names still present in the final text.
                const channelRefs = activeChannel ? collectChannelRefs(wireText, channelRefMapRef.current) : [];
                // Sender-built link previews (see outgoingLinkEmbeds). Plain text is
                // shown at once and held back from DELIVERY until its preview is ready
                // (heldPreview, below); an edit or a send with files waits here, briefly.
                // A preview still coming after that is attached later (attachLateEmbeds).
                let lateUrls: string[] = [];
                const holdForPreview = textOnly && embedUrlsOf(wireText).length > 0 && !extractInviteCode(wireText.trim());
                // Started before linkPreviews.reset() below, which forgets the × dismissals.
                const heldEmbedsP = holdForPreview ? outgoingLinkEmbeds(wireText, null, (u) => { lateUrls = u; }, HELD_SEND_DEADLINE_MS) : null;
                const linkEmbeds = holdForPreview ? [] : await outgoingLinkEmbeds(wireText, editingId, (u) => { lateUrls = u; });
                let sentTextClientId: string | null = null;
                const embedsField = linkEmbeds.length > 0 ? { embeds: linkEmbeds } : {};
                linkPreviews.reset();
                const attachLate = (clientMsgId: string, sentEmbeds: LinkEmbed[]) => {
                    if (lateUrls.length === 0) return;
                    void attachLateEmbeds({
                        convKey: activeChannel ? `c:${activeChannel.channel_id}` : `d:${activeChat.id}`,
                        clientMsgId,
                        text: wireText,
                        sent: sentEmbeds,
                        late: lateUrls,
                        upload: token ? createThumbUploader({ token, apiBase: API_BASE, ...(activeChannel ? { channelId: activeChannel.channel_id } : { conversationId: activeChat.id }) }) : null,
                    });
                };
                /** The delivery's `finalize`: the row already in the feed gets its preview before it is encrypted. */
                const heldPreview = (content: ClientContent) => heldEmbedsP
                    ? async (): Promise<ClientContent> => {
                        const embeds = await heldEmbedsP;
                        attachLate(content.client_msg_id!, embeds);
                        return embeds.length > 0 ? { ...content, embeds } as ClientContent : content;
                    }
                    : undefined;
                if (editingId) {
                    // Edit path is the same regardless of conversation type —
                    // dispatchAction internally branches on `activeChannel`
                    // and routes through the channel Sender Key + the channel
                    // edit endpoint when applicable. An edit carries its
                    // complete channel_refs (none = the field is omitted).
                    // An edit always states its embeds (rebuilt; [] = none), so readers drop stale ones.
                    await dispatchAction({ type: 'edit', target_id: editingId, text: wireText, ...(channelRefs.length > 0 ? { channel_refs: channelRefs } : {}), ...fontField(composerFont), ...sizeField(sized.size), ...cardStyleEditField(editCardTouched, outgoingCard), embeds: linkEmbeds });
                    setEditingId(null);
                } else if (activeChannel) {
                    // ── Sender Keys channel message path ──────────────────────────────
                    // One ciphertext, encrypted with the shared channel key. No per-
                    // recipient envelopes needed — the key was distributed separately.
                    const safeUUID = crypto.randomUUID();
                    // If the entire message is a bare Cipherline invite URL, send it as a
                    // typed `server_invite` so recipients see the rich embed immediately.
                    const bareInviteCode = extractInviteCode(wireText.trim());
                    const mentions = bareInviteCode ? [] : extractMentionsFromText(wireText);
                    // Tell the API whether this message has an @everyone / @here so it can set
                    // mentions_everyone on the WS event without decrypting the ciphertext.
                    const mentionsEveryone = mentions.some(m => m.type === 'everyone' || m.type === 'here');
                    // P7g: block send entirely if the user lacks MENTION_EVERYONE.
                    // The mention dropdown already hides @everyone/@here when canMention
                    // is false, but a user could still type the token by hand.
                    // Returning here jumps to the outer finally, which clears `sending`.
                    if (mentionsEveryone && !canMention) {
                        toast.push({
                            kind: 'error',
                            title: i18n.t('No permission'),
                            message: i18n.t('You don\'t have permission to mention @everyone in this channel.'),
                        });
                        return;
                    }
                    // Moment: @everyone into a server that is only you. Given the parsed
                    // mention TYPES and a roster count — never the message text.
                    const mentionMo = mentionMoment(mentions, {
                        me: user?.user_id,
                        othersInServer: mentionMembers.length ? mentionMembers.filter(m => m.user_id !== user?.user_id).length : null,
                    });
                    if (mentionMo) requestMoment(mentionMo, { serverId: activeChannel?.server_id ?? null });
                    // P7d-API: detect URL presence; server enforces EMBED_LINKS (P8b).
                    // We pre-disable the send button in the UI but also flag here so
                    // a tampered client can't bypass the API check by skipping the field.
                    const containsUrl = /https?:\/\/[^\s<>"{}|\\^`[\]]+/.test(wireText);
                    // Same belt-and-suspenders pattern as the @everyone guard above:
                    // the send button is disabled when blockedByEmbed is true, but the
                    // Enter-to-send keyboard path bypasses that. Without this check
                    // we'd let the request fly, get a 403 back, and surface a popup
                    // that locks the chat until dismissed.
                    if (isServerChannel && !canEmbed && containsUrl) {
                        toast.push({
                            kind: 'warning',
                            title: i18n.t('No link permission'),
                            message: i18n.t('Your message contains a URL but you don\'t have permission to send links in this channel. Remove the URL to send.'),
                        });
                        return;
                    }
                    if (!bareInviteCode) sentTextClientId = safeUUID;
                    const msgContent: ClientContent = bareInviteCode
                        ? { client_msg_id: safeUUID, type: 'server_invite', code: bareInviteCode }
                        : { client_msg_id: safeUUID, type: 'text', text: wireText, ...(replyTargetId ? { reply_to_id: replyTargetId } : {}), ...(mentions.length > 0 ? { mentions } : {}), ...(channelRefs.length > 0 ? { channel_refs: channelRefs } : {}), ...fontField(composerFont), ...sizeField(sized.size), ...cardStyleSendField(outgoingCard), ...embedsField };
                    // Big room + @everyone/@here (confirmed above): this row lands
                    // with an impact instead of the usual entrance.
                    if (bigRoomMass && mentionsEveryone) impactSlot.arm(ownRowKey(safeUUID));
                    if (textOnly) {
                        // Shown NOW under its client id; delivery swaps in the
                        // server id (or marks it failed) — see enqueueDelivery.
                        onChannelMessageSent?.({
                            id: safeUUID,
                            content: msgContent,
                            sender_device_id: deviceId,
                            sender_user_id: user?.user_id ?? null,
                            timestamp: new Date().toISOString(),
                            conversation_id: activeChannel.channel_id,
                            send_state: 'sending',
                            // The sender's own copy knows where its original lives (it was just picked there).
                            ...replyChannelField,
                        });
                        releaseComposerEarly();
                        enqueueDelivery({ kind: 'channel', conversationId: activeChannel.channel_id, serverId: activeChannel.server_id, content: msgContent, replyChannelId: crossReply?.channelId, rulesVersion: checkedRulesVersion, finalize: heldPreview(msgContent) });
                    } else {
                    const franked = await frankForSend(await serializeForSend(msgContent, personalEmojis().store), { contextKind: 'channel', contextId: activeChannel.channel_id, senderUserId: user?.user_id, senderDeviceId: deviceId });
                    const { epoch, nonce_b64, ciphertext_b64: channelCt, signature_b64 } =
                        await trackActivity('send:encrypt', () => window.electronAPI!.encryptChannelMessage(franked.contentJson, activeChannel.channel_id, { user_id: user?.user_id, device_id: deviceId }));
                    const resp = await trackActivity('send:post', () => axios.post(apiUrl`/channels/${activeChannel.channel_id}/messages`, markRulesChecked({
                        sender_device_id: deviceId,
                        epoch,
                        nonce_b64,
                        ciphertext_b64: channelCt,
                        signature_b64,
                        ...(replyTargetId ? { reply_to_id: replyTargetId, ...replyChannelField } : {}),
                        ...(mentionsEveryone ? { mentions_everyone: true } : {}),
                        ...(containsUrl ? { contains_url: true } : {}),
                        ...(cardStyledFlag(msgContent) ? { styled: true } : {}),
                    }, checkedRulesVersion), { headers: { Authorization: `Bearer ${token}`, 'x-device-id': deviceId, ...frankingHeaders(franked) } }));
                    // Optimistic append for the sender's own view.
                    // id = server DB row id so the WS dedup check can match it.
                    // content.client_msg_id = safeUUID as secondary dedup key.
                    onChannelMessageSent?.({
                        id: resp.data.id ?? safeUUID,
                        content: msgContent,
                        sender_device_id: deviceId,
                        sender_user_id: resp.data.sender_user_id ?? null,
                        // The server's time, so it sorts where everyone else sees it.
                        timestamp: resp.data?.created_at ? clampFutureTimestamp(String(resp.data.created_at)) : new Date().toISOString(),
                        conversation_id: activeChannel.channel_id,
                        ...replyWireFields(resp.data),
                    });
                    }
                } else {
                    const safeUUID = crypto.randomUUID();
                    // If the entire message is a bare Cipherline invite URL, send it as a
                    // typed `server_invite` so the recipient sees the rich embed.
                    const bareInviteCode = extractInviteCode(wireText.trim());
                    const mentions = bareInviteCode ? [] : extractMentionsFromText(wireText);
                    // Moment: @yourself in a DM / group — the parsed mention types only.
                    const dmMentionMo = mentionMoment(mentions, { me: user?.user_id, othersInServer: null });
                    if (dmMentionMo) requestMoment(dmMentionMo);
                    if (!bareInviteCode) sentTextClientId = safeUUID;
                    const content: ClientContent = bareInviteCode
                        ? { client_msg_id: safeUUID, type: 'server_invite', code: bareInviteCode }
                        : { client_msg_id: safeUUID, type: 'text', text: wireText, ...(replyingId ? { reply_to_id: replyingId } : {}), ...(mentions.length > 0 ? { mentions } : {}), ...fontField(composerFont), ...sizeField(sized.size), ...cardStyleSendField(outgoingCard), ...embedsField };
                    const sentMsg = {
                        id: content.client_msg_id!,
                        content,
                        sender_device_id: deviceId,
                        timestamp: new Date().toISOString(),
                        conversation_id: activeChat.id
                    };
                    if (textOnly) {
                        // Shown (and the composer freed) NOW. The id is the client_msg_id the
                        // post-send append always used, so nothing is swapped when it lands.
                        onMessageSent({ ...sentMsg, send_state: 'sending' });
                        releaseComposerEarly();
                        enqueueDelivery({ kind: 'dm', conversationId: activeChat.id, content, finalize: heldPreview(content) });
                    } else {
                        // Its own recipients — never the files' (see takeRecipients above).
                        const devices = await takeRecipients(activeChat.id);
                        // RC-2: address exactly the devices that got wrapped.
                        const franked = await frankForSend(await serializeForSend(content, personalEmojis().store), { contextKind: 'dm', contextId: activeChat.id, senderUserId: user?.user_id, senderDeviceId: deviceId });
                        const { ciphertext_b64, recipient_device_ids } = await trackActivity('send:encrypt', async () => encryptAndAddress(franked.contentJson, user!.user_id, devices, deviceId ?? undefined, activeChat.id));
                        const sendRes = await trackActivity('send:post', () => axios.post(`${API_BASE}/messages/send`, {
                            conversation_id: activeChat.id,
                            recipient_device_ids,
                            envelope_type: 'signal_chat',
                            ciphertext_b64,
                            sent_at_client: new Date().toISOString()
                        }, { headers: { Authorization: `Bearer ${token}`, 'x-device-id': deviceId, ...frankingHeaders(franked) } }));
                        const serverTs = typeof sendRes.data?.received_at_server === 'string' ? sendRes.data.received_at_server as string : undefined;
                        onMessageSent(serverTs ? { ...sentMsg, server_ts: serverTs, timestamp: clampFutureTimestamp(serverTs) } : sentMsg);
                    }
                }
                // A held send attaches its own late preview, from heldPreview.
                if (!editingId && !heldEmbedsP && sentTextClientId) attachLate(sentTextClientId, linkEmbeds);

                if (!earlyReleased) {
                    // A finished EDIT hands the box back to the draft that was in
                    // it before the edit began (cancelEdit does the same); every
                    // other send leaves it empty.
                    const resumeDraft = editingId ? preEditDraftRef.current : '';
                    if (editingId) preEditDraftRef.current = '';
                    emojiTokenMapRef.current = {}; // picks belong to the message just sent
                    setInputText(resumeDraft);
                    // Nothing sticks after a send. Saving an edit hands back the
                    // draft's own font: the edited message's never carries over
                    // to the next one.
                    setComposerFont(editingId ? preEditFontRef.current : null);
                    setCardOverride(editingId ? preEditCardRef.current : null);
                    setEditCardTouched(false);
                    setLoudInput(false);
                    emptySendRef.current = 0;
                    // A send empties the field too, but it isn't second-guessing —
                    // clear the write-then-erase state so it never counts, and so
                    // an erase streak doesn't survive a message actually going out.
                    draftHighWater.current = 0;
                    draftErases.current = 0;
                    attachRemovals.current = 0;
                    setReplyingId(null);
                    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
                    sendTypingEvent('typing:stop', activeChat.id);
                }
                // Fly the send icon again on success of an AWAITED send (files,
                // an edit), which can take seconds. An instant text send already
                // flew it on submit, in this same tick — a second call there
                // was only swallowed by playIco's busy guard.
                if (!earlyReleased) playIco(sendIcoRef.current, 'play-send');
            }

            // Record successful send for rate-limit sliding window
            if (!earlyReleased) sendTimestamps.current.push(Date.now());

        } catch (err) {
            // Only the awaited flows (edits, files) land here: an instant text
            // send reports its own failure on the message (enqueueDelivery).
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            const status = (err as any)?.response?.status as number | undefined;
            if (activeChannel && !editingId) syncSlowmodeFromError(err, activeChannel.channel_id);
            if (isSlowmodeError(err)) {
                // Slowmode, not the throttler: say so, with the time (a toast, as
                // the draft / staged files were already consumed by this flow).
                toast.push({
                    kind: 'warning',
                    title: i18n.t('Slowmode is on'),
                    message: i18n.t('You can send another message in {countdown}.', { countdown: formatCountdown(slowmodeRetryMs(err) ?? 0) }),
                });
                return;
            }
            if (status === 429) {
                // Server-side rate limit hit — sync the client cooldown so the
                // UI disables the input until the window expires.
                const retryAfterSecs = parseInt(
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                    (err as any).response.headers?.['retry-after'] ?? '3', 10
                );
                startCooldown(retryAfterSecs * 1000);
                return;
            }
            const errMsg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
            console.error('Failed to send:', errMsg, err);
            reportBeta('msg_send_failed', { ...sendFailureDetail(err, activeChannel ? 'channel' : 'dm'), flow: 'awaited' });
            reportStaleEpochRefused(err, 'send_awaited');
            // Use the toast system — non-blocking, dismissable, and doesn't
            // freeze further sends behind a modal click. 403s get a friendlier
            // permission-specific message; everything else falls back to a
            // generic "couldn't send" toast.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            const serverMsg = (err as any)?.response?.data?.message as string | undefined;
            if (/No channel key|Channel key for epoch/.test(errMsg) || isStaleEpochError(err)) {
                // e2ee-engine threw before any network call — this device
                // hasn't received the channel's Sender Key yet.
                toast.push({
                    kind: 'error',
                    title: i18n.t('Channel key not received yet'),
                    message: i18n.t('Your device is still waiting for this channel\'s encryption key — it arrives automatically once another member is online.'),
                });
                if (activeChannel) onChannelKeyMissing?.(activeChannel.server_id, activeChannel.channel_id);
            } else if (uploadQuotaRefusal(err)) {
                // The account's rolling upload limit (not a failure of the send path):
                // say so in plain words; text and smaller files still go through.
                const q = uploadQuotaRefusal(err)!;
                toast.push({ kind: 'error', title: q.title, message: q.message });
            } else if (status === 403) {
                toast.push({
                    kind: 'error',
                    title: i18n.t('No permission'),
                    message: serverMsg || i18n.t('You don\'t have permission to perform that action in this channel.'),
                });
            } else {
                toast.push({
                    kind: 'error',
                    title: i18n.t('Send failed'),
                    message: serverMsg || i18n.t('Failed to send one or more items.'),
                });
            }
        } finally {
            setSending(false);
            // Follow to bottom after sending NEW content — the user expects to
            // see their message. Use the smooth slide (not an instant snap) so
            // the feed glides up to reveal it. The new-message layout effect will
            // also fire and re-target, which is fine — revealNewMessage is
            // idempotent.
            //
            // Skipped entirely for an in-place edit made while scrolled up:
            // revealNewMessage() assigns `el.scrollTop = el.scrollHeight`, and
            // running it here unconditionally was the reported bug. The edited
            // row is held still by the anchor layout effect instead.
            if (!keepViewport && !earlyReleased) {
                followBottomRef.current = true;
                isAtBottomRef.current   = true;
                setShowScrollBtn(false);
                // The new-message layout effect runs the FLIP reveal; this is a
                // fallback in case the optimistic append already committed.
                requestAnimationFrame(() => revealNewMessage());
            }
            setTimeout(() => inputRef.current?.focus(), 0);
        }
    };
    // The "Mention everyone?" dialog answers after its exit animation, a render
    // or two later — it must re-enter the CURRENT send handler, not the one
    // that was live when it opened.
    const handleSendAllRef = useRef<typeof handleSendAll | null>(null);
    useEffect(() => { handleSendAllRef.current = handleSendAll; });
    // sendAllRef: a LAYOUT effect, which flushSync runs synchronously, so it is
    // the current handler right after the flushSync in handleSendAll.
    useLayoutEffect(() => { sendAllRef.current = handleSendAll; });

    const [pendingCallMode, setPendingCallMode] = useState<boolean | null>(null);

    // ── Voice notes (docs/plans/voice-notes.md) ─────────────────────────────
    // The mic next to Send opens VoiceRecorderBar over the composer; the take is
    // sent through the SAME attachment pipeline as any file (both paths above),
    // with `voice: { duration_ms, waveform_b64 }` inside the encrypted content.
    // Off while this device is in any call (DM call, voice channel, huddle): two
    // mic captures would fight over echo cancelling.
    const [voiceOpen, setVoiceOpen] = useState(false);
    const inAnyCall = useSyncExternalStore(subscribeActiveCall, getHasActiveCall) || !!activeCall;
    const closeVoice = useCallback(() => {
        setVoiceOpen(false);
        setTimeout(() => inputRef.current?.focus(), 0);
    }, []);
    const sendVoiceNote = async (take: VoiceTake): Promise<void> => {
        if (!bundleReady) throw new Error('Establishing a secure session. Try again in a moment.');
        if (!canSend || !canAttach) throw new Error('You can’t send voice messages here.');
        const wait = getRateLimitDelay();
        if (wait > 0) {
            startCooldown(wait);
            throw new Error(`Slow down a little. Try again in ${Math.ceil(wait / 1000)} s.`);
        }
        if (activeChannel && slowmodeSecs > 0 && !slowmodeExempt) {
            const left = slowmodeLeftMs(slowUserId, activeChannel.channel_id);
            if (left > 0) {
                setSlowLeftMs(left);
                setSlowNudge(n => n + 1);
                throw new Error(`Slowmode is on. You can send again in ${formatCountdown(left)}.`);
            }
        }
        const file = voiceTakeFile(take);
        // Server rules (a "Block risky files" rule, say) judge the voice note on its own, before the upload.
        if (isServerChannel && activeChannel) {
            await composerRules.ready();
            const note = composerRules.check('', { attachments: [{ name: file.name, mime: file.type, size: file.size }] });
            if (note) throw new Error(note.text || 'A server rule stops this message.');
        }
        const voice = voiceMetaOf(take);
        // INSTANT, like any attachment: the voice message is in the feed at once with its upload
        // progress; a failure stays on it (red "!", Retry / Delete) instead of holding the recorder.
        followBottomRef.current = true;
        if (activeChannel) noteSlowmodeSend();
        sendAttachmentInstant(file, { voice });
        hasSentOnce.current = true;
    };

    const handleStartCall = async (videoEnabled: boolean, _e?: React.MouseEvent<HTMLButtonElement>) => {
        if (sending) return;

        if (activeCall && activeCall.conversation_id !== activeChat.id) {
            setPendingCallMode(videoEnabled);
            return;
        }

        await executeStartCall(videoEnabled);
    };

    const executeStartCall = async (videoEnabled: boolean) => {
        if (!bundleReady) { toast.push({ kind: 'info', title: i18n.t('Please Wait'), message: i18n.t('Establishing secure session — please wait a moment') }); return; }
        setSending(true);
        // Optimistic flag — fires Dashboard's panel transition immediately so
        // the user sees the call section appear (with a "Connecting…"
        // placeholder) without waiting for the API round-trip.
        onStartingCallChange?.(true);

        try {
            // Three independent steps, run together rather than back to back
            // (instant join — they used to be two serial round trips plus the
            // key generation in front of the call appearing). The device fetch
            // still happens on every start exactly as before, so one-time
            // prekey consumption is unchanged.
            const [keyR, devicesR, initR] = await Promise.allSettled([
                // 1. Generate local E2EE session key for zero-knowledge LiveKit routing
                generateCallKey(),
                // 2. claim_otp=1: consume a one-time prekey per recipient device (per-message forward secrecy)
                axios.get(apiUrl`/conversations/${activeChat.id}/devices?claim_otp=1`, {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        'x-device-id': deviceId
                    }
                }),
                // 3. Initiate backend call orchestrator to get LiveKit JWT Auth token
                axios.post(`${API_BASE}/calls/start`,
                    { conversation_id: activeChat.id },
                    { headers: { Authorization: `Bearer ${token}` } }
                ),
            ]);
            if (keyR.status === 'rejected' || devicesR.status === 'rejected' || initR.status === 'rejected') {
                // Run serially, a failed key/device step meant /calls/start was
                // never sent. Now it may already have created a session that is
                // ringing the other side with no key coming — end it.
                if (initR.status === 'fulfilled' && !initR.value.data?.joined && initR.value.data?.session_id) {
                    axios.post(apiUrl`/calls/${initR.value.data.session_id}/end`, {}, { headers: { Authorization: `Bearer ${token}` } })
                        .catch(() => { /* best-effort */ });
                }
                throw keyR.status === 'rejected' ? keyR.reason
                    : devicesR.status === 'rejected' ? devicesR.reason
                    : (initR as PromiseRejectedResult).reason;
            }
            const callKey = keyR.value;
            const devicesRes = devicesR.value;
            const initRes = initR.value;

            // If the server merged this start into an EXISTING session
            // (advisory-lock path), the original caller already broadcast a
            // call_key message. Find it in the local messages array rather
            // than reading it from the server (which no longer returns it).
            const joined = !!initRes.data.joined;
            // F11: from the vetted call-key store only (getCallKey). A stored
            // `call_key` message row is NOT evidence the key was accepted.
            const joinedKey = joined
                ? (getCallKey?.(activeChat.id, initRes.data.session_id) ?? '')
                : '';
            const sessionKey = joined ? joinedKey : callKey;

            if (!joined) {
                // 4. Construct E2EE payload text map conveying the AES key
                const content: ClientContent = {
                    type: 'call_key',
                    call_id: initRes.data.session_id,
                    epoch: 1,
                    e2ee_key_b64: callKey,
                    key_id: 'initial',
                    rotates_at: new Date(Date.now() + 10 * 60000).toISOString()
                };
                // C-01, call flavour: unverified new devices of a verified contact are left out of the
                // broadcast, never fatal to the call (utils/newDeviceHold.callKeyRecipients).
                const callDevices = callKeyRecipients(
                    user!.user_id, activeChat.id, devicesRes.data as { device_id: string; spk_pub_b64: string }[],
                ).send;
                if (callDevices.length > 0) {
                    // RC-2: address exactly the devices that got wrapped.
                    const { ciphertext_b64, recipient_device_ids } = await encryptAndAddress(JSON.stringify(content), user!.user_id, callDevices, deviceId ?? undefined, activeChat.id);

                    // 5. Post Envelope
                    await axios.post(`${API_BASE}/messages/send`, {
                        conversation_id: activeChat.id,
                        recipient_device_ids,
                        envelope_type: 'signal_chat',
                        ciphertext_b64,
                        sent_at_client: new Date().toISOString()
                    }, {
                        headers: {
                            Authorization: `Bearer ${token}`,
                            'x-device-id': deviceId
                        }
                    });
                }

                // Must be a UUID: the read-receipt effect sends whatever the
                // LAST message's id is as `last_read_message_id`, and the WS
                // gateway's MessageReadEventDto pins that field to @IsUUID()
                // — a `local-<ts>` id is dropped server-side, silently
                // stalling read receipts for this conversation until the next
                // real message. The four sibling onMessageSent call sites all
                // use content.client_msg_id (a safeUUID); this call_key path
                // has no client_msg_id, so mint one the same way.
                const localMsgId = crypto.randomUUID();
                onMessageSent({
                    id: localMsgId,
                    content: content,
                    sender_device_id: deviceId,
                    timestamp: new Date().toISOString(),
                    conversation_id: activeChat.id
                });
            } else {
                console.log(`[ChatPane] startCall merged into existing session ${initRes.data.session_id} — skipping call_key broadcast.`);
            }

            console.log(`[ChatPane] Transitioning to LiveKit call. Session: ${initRes.data.session_id}, URL: ${initRes.data.livekit_url}, Mode: sfu, Joined: ${joined}`);

            if (!initRes.data.livekit_url) {
                toast.push({ kind: 'error', title: i18n.t('Call Error'), message: i18n.t('The server did not return a LiveKit connection URL. Check API configuration.') });
                setSending(false);
                onStartingCallChange?.(false);
                return;
            }

            onCallChange({
                id: initRes.data.session_id,
                conversation_id: activeChat.id,
                livekit_url: initRes.data.livekit_url,
                livekit_token: initRes.data.livekit_token || '',
                e2ee_key_b64: sessionKey,
                videoByDefault: videoEnabled,
                mode: 'sfu',
                isInitiator: !joined
            });

        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (err: any) {
            console.error('Failed to start LiveKit session', err);
            const msg = err.response?.data?.message || err.message || i18n.t('Unknown error');
            toast.push({ kind: 'error', title: i18n.t('Call Failed'), message: i18n.t('Could not start call. Error: {msg}', { msg }) });
            // Clear optimistic flag so the panel falls back to out-of-call layout.
            onStartingCallChange?.(false);
        } finally {
            setSending(false);
        }
    };

    // Removed duplicate activeBanner polling; now handled globally in Dashboard.tsx

    // Imported reactions (utils/importedReactions.ts): load each import's
    // author -> claimant map once, and re-render when a claim changes.
    const [, setReactorClaimsTick] = useState(0);
    useEffect(() => subscribeReactorClaims(() => setReactorClaimsTick(t => t + 1)), []);
    // Chat search: the matches are worked out once per (messages, query), not on every render, and only the newest
    // SEARCH_PAGE are mounted (a common word in a long channel used to mount every match at once).
    const searchQuery = chatSearch.trim();
    const [searchLimit, setSearchLimit] = useState(SEARCH_PAGE);
    useEffect(() => { setSearchLimit(SEARCH_PAGE); }, [searchQuery]);
    useEffect(() => { if (!searchQuery) clearSearchTextCache(); }, [searchQuery]);
    const searchMatches = useMemo(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
        () => (searchQuery ? messages.filter((m: any) => typeof m.content?.text === 'string' && messageTextMatches(m.content.text, chatSearch)) : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- chatSearch only matters through its trimmed form
        [messages, searchQuery],
    );
    const searchHidden = searchMatches ? Math.max(0, searchMatches.length - searchLimit) : 0;
    const displayMessages = (searchMatches
        ? (searchHidden > 0 ? searchMatches.slice(-searchLimit) : searchMatches)
        : pagination.displayed
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    ).filter((m: any) =>
        // Expired/removed attachments vanish entirely rather than leaving a
        // placeholder row. An 'attachment' message carries no text (see the
        // ClientContent union), so hiding the whole row drops nothing else.
        // Known-removed ids are hydrated from localStorage on chat open, so
        // these never even flash before disappearing; a newly-detected 404
        // marks the id and the next render filters it out.
        !(m.content?.type === 'attachment' && removedAttachmentMsgIds.has(m.id))
        && !(m.content?.type === 'system' && hiddenSystemRowIds.includes(m.id)),
    );
    /** Voice notes: each one's next CONSECUTIVE voice note in this feed (the row right
     *  below it; control rows are not rows), started when it ends (VoiceNotePlayer). */
    const nextVoiceKey: Record<string, string> = {};
    {
        let prevVoiceId: string | null = null;
        for (const m of displayMessages) {
            const t = m?.content?.type;
            if (typeof t === 'string' && CONTROL_TYPES.has(t)) continue;
            const isVoice = t === 'attachment' && !!voiceNoteOf(m.content);
            if (isVoice && prevVoiceId) nextVoiceKey[prevVoiceId] = m.id;
            prevVoiceId = isVoice ? m.id : null;
        }
    }
    /** Consecutive "waiting on this channel's key" rows render as ONE compact
     *  row (count on the run's first row, 0 = hidden), never across a
     *  history-gap marker (utils/channelKeyWait.ts keyMissingRuns). */
    const keyRuns = isServerChannel
        ? keyMissingRuns(displayMessages, id => gapByRowId.has(id))
        : NO_KEY_RUNS;

    // Preserve scroll position when loading earlier messages (visibleCount grows).
    useLayoutEffect(() => {
        const el = feedRef.current;
        if (el && preservedScrollHeightRef.current !== null) {
            const delta = el.scrollHeight - preservedScrollHeightRef.current;
            if (delta > 0) {
                el.scrollTop += delta;
                // Keep lastKnownScrollTopRef in sync so the follow-bottom effect
                // doesn't misinterpret this programmatic scrollTop increase as a snap.
                lastKnownScrollTopRef.current = el.scrollTop;
            }
            preservedScrollHeightRef.current = null;
        }
    }, [pagination.visibleCount]);

    // ── Hold the reader's row still while a history gap fills ────────────────
    // A gap fill lands rows in the middle of the window (after a jump, or the
    // "older history" page once its anchor row is on screen). Rows landing
    // ABOVE the row the reader is looking at would push it down; rows below
    // it don't move it. So rather than guess from heights, re-measure that one
    // row (captured by captureFillAnchor, refreshed on every user scroll) on
    // each commit and correct scrollTop by exactly its drift. Runs after the
    // local "load earlier" preservation above, so it only ever sees what that
    // one didn't already correct.
    useLayoutEffect(() => {
        const anchor = fillAnchorRef.current;
        const el = feedRef.current;
        if (!anchor || !el) return;
        if (followBottomRef.current || pendingScrollMsgIdRef.current) return;
        const row = findMsgRow(anchor.msgId);
        if (!row) return;
        const top = row.getBoundingClientRect().top - el.getBoundingClientRect().top;
        const next = correctedScrollTop({
            scrollTop:    el.scrollTop,
            maxScrollTop: el.scrollHeight - el.clientHeight,
            rowTopBefore: anchor.top,
            rowTopAfter:  top,
        });
        if (next === el.scrollTop) return;
        el.scrollTop = next;
        lastKnownScrollTopRef.current = el.scrollTop;
    }, [messages, pagination.displayed]);

    // ── Hold the edited message still when an in-place edit commits ───────────
    // Preserving raw scrollTop is not enough: the new text can be taller or
    // shorter than the old, which shifts every row below it (and, if the edited
    // row is above the viewport, every row in view). So we anchor on the EDITED
    // ROW itself — captured at submit time in handleSendAll, re-measured here
    // once the new content has laid out — and correct scrollTop by its drift.
    //
    // Declared after the "new row landed at the end" layout effect on purpose:
    // React runs layout effects in declaration order, so this one sees the
    // final scrollTop. It yields to that effect via the followBottomRef guard:
    // if something in the same commit legitimately pinned the bottom (an own
    // send, or new content while the reader was following), the bottom wins
    // and the anchor is dropped rather than scrolling the user back up.
    useLayoutEffect(() => {
        const anchor = editAnchorRef.current;
        if (!anchor) return;
        editAnchorRef.current = null;               // single-shot
        if (followBottomRef.current) return;        // something legitimately pinned the bottom
        if (pendingScrollMsgIdRef.current) return;  // a jump-to-message owns the viewport
        const el = feedRef.current;
        const row = findMsgRow(anchor.msgId);
        if (!el || !row) return;               // edited row scrolled out of the window / deleted
        const next = correctedScrollTop({
            scrollTop:     el.scrollTop,
            maxScrollTop:  el.scrollHeight - el.clientHeight,
            rowTopBefore:  anchor.rowTop,
            rowTopAfter:   row.getBoundingClientRect().top - el.getBoundingClientRect().top,
        });
        if (next === el.scrollTop) return;
        el.scrollTop = next;
        // Keep the follow-bottom bookkeeping honest about where the feed is, so
        // the next poll's layout effect doesn't read this as the user scrolling.
        lastKnownScrollTopRef.current = el.scrollTop;
    }, [messages]);

    // ── Hold the reading anchor on every commit while scrolled up ────────────
    // No dependency list on purpose: any commit can move rows above the reader
    // (a row's text, an embed, a reaction strip, a save mark, a key-wait row
    // resolving). Declared after the gap-fill, load-earlier and edit-anchor
    // corrections, so it runs last and only ever sees what they did not
    // already correct (a corrected row reads as zero drift). Cheap: one row
    // lookup and two rect reads, and nothing at all while following.
    useLayoutEffect(() => { holdReadAnchor(); });

    // ...and on every size change that happens outside a commit: an image or
    // video finishing decoding, a link card's thumbnail, a font swap. The
    // observer fires after layout and before paint, so the correction lands in
    // the same frame as the growth and the reader never sees the row move.
    useEffect(() => {
        const content = contentRef.current;
        if (!content || typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(() => {
            holdReadAnchor();
            const el = feedRef.current;
            if (!el) return;
            // Every growth counts as seen. Otherwise the next new message's slide (revealNewMessage) measures a
            // bot card or private reply that grew earlier as part of itself, and the whole chat jumps down first.
            lastSeenScrollHeightRef.current = el.scrollHeight;
            // Following the bottom while a row grows with no new message (a bot post opening, a status card edit):
            // keep the end in view IN THIS FRAME (the observer runs before paint; a frame later is a visible jump),
            // unless the reader scrolled away.
            if (!followBottomRef.current) return;
            if (!stillPinned(el.scrollTop, lastSnapBottomRef.current, el.scrollHeight - el.clientHeight)) return;
            el.scrollTop                  = el.scrollHeight;
            lastKnownScrollTopRef.current = el.scrollHeight - el.clientHeight;
            lastSnapBottomRef.current     = el.scrollHeight - el.clientHeight;
        });
        ro.observe(content);
        return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeChat?.id]);

    const handleAddReaction = (msgId: string, emoji: string) => {
        const msg = messages.find(m => m.id === msgId);
        // Member-event lines take no reactions, by any entry point (the server refuses too). Bot / webhook posts
        // (local system-typed app rows) do.
        if (msg?.content?.type === 'system' && !isAppRowContent(msg.content)) return;
        const ids = Array.isArray(msg?.reactions?.[emoji]) ? msg!.reactions![emoji] as string[] : [];
        // Shared with the pill's own `hasMine` — see isMyReaction for why
        // these must not be two separate expressions.
        const currentHasIt = isMyReaction(ids, user?.user_id, myDeviceIds);
        // Mark HERE, in the one funnel every add path goes through, not at the
        // individual call sites. Reacting from the EMOJI PICKER creates a
        // brand-new pill, which has no previous render to diff against and so
        // relies entirely on this mark to animate on mount. Marking only at the
        // pill's own onClick meant clicking an existing reaction animated while
        // picking a new one silently did not — the exact asymmetry reported.
        // Context menus and any future entry point get it for free now.
        rxnLog('add/remove ->', `${msgId}:${emoji}`, 'currentHasIt =', currentHasIt);
        markLocalReactionToggle(`${msgId}:${emoji}`);
        handleReact(msgId, emoji, currentHasIt);
    };

    /**
     * Right-click message menu. Builds the item list once, at click time —
     * same pattern as the header's "More options" menu (moreMenu) above, and
     * for the same reason: everything context-aware (ownership, permissions,
     * save/pin state) needs to be current at the moment of the click, not
     * whenever this component last rendered.
     *
     * Gating for Reply/Edit/React/Delete goes through messageMenuGating.ts —
     * the SAME functions the hover action bar effectively encodes inline —
     * so the two menus cannot silently disagree about what's allowed. Pin
     * goes through the shared `canPinInThisChat` computed once above.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    /** The "Apps" row of a message's menu (contract §40). */
    const chatForApps = (): ChatForApps => ({
            messages,
            objectUrls,
            myUserId: user?.user_id ?? myUserId,
            authorOf: (m) => {
                const imported = importedAuthorView(m as never);
                if (imported?.kind === 'unclaimed') return { userId: null, name: imported.name };
                const userId = imported?.kind === 'claimed' ? imported.userId : m.sender_user_id ?? null;
                return { userId, name: senderDisplayName({ ...m, sender_user_id: userId } as never, {
                    inServerChannel: true, nicknames: serverMemberNicknames, userIdToUsername, deviceToUsername,
                    myUserId: user?.user_id, myUsername: user?.username, myDeviceIds,
                }) };
            },
            expiresAt: (m) => {
                if (serverSavedIds.includes(m.id!) || pinnedMsgIds.includes(m.id!)) return null;
                const sent = typeof m.timestamp === 'number' ? m.timestamp : Date.parse(m.timestamp || '');
                const att = m.content?.type === 'attachment' ? m.content.attachment_id as string : undefined;
                return att ? getEffectiveAttachExpiryAt(att, sent) : getEffectiveMsgExpiryAt(m.id!, sent, m.content?.type === 'klipy_gif');
            },
            notice: (words) => toast.push({ kind: 'info', message: words }),
        });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
    const appsRow = (msg: any) => appsForMessage(msg, chatForApps());

    const botMenu = useBotContextMenu(activeChannel?.server_id, activeChannel && activeChannel.kind === 'text' ? activeChannel.channel_id : null);

    /** Right-click on a bot's or webhook's post: the apps that take a message, and the bots' message commands. */
    const openAppPostMenu = (e: React.MouseEvent, channelId: string, rowId: string) => {
        const view = appRowView(channelId, rowId);
        if (!view?.body || (window.getSelection()?.toString() ?? '')) return;
        const author = view.raw.app?.bot_user_id ?? view.raw.webhook_id;
        const botRows = botMenu.messageRows(user?.user_id ?? '', sharedMessage(rowId, author, view.body.content, view.body.embeds));
        const chat = chatForApps();
        // The post's words live in the apps store, not in the message list. Gone from either: nothing is handed over.
        const rowNow = (list: Parameters<typeof postRow>[2]) => postRow(channelId, rowId, list);
        const row = rowNow(messages);
        const postChat = { ...chat, authorOf: () => ({ userId: view.raw.app?.bot_user_id ?? null, name: view.raw.app?.name ?? view.body?.authorName ?? view.raw.webhook?.name ?? i18n.t('Webhook') }), expiresAt: () => null };
        const own = row ? withBotRows(appsForMessage(row, postChat, rowNow), botRows) : withBotRows(null, botRows);
        const coming = row ? appsLater(row, postChat, rowNow) : null;
        // Nothing to show yet, but the apps are on their way: a waiting row, filled in when they arrive.
        const item: ContextMenuItem | null = own ?? (coming ? { icon: <AppWindow />, label: i18n.t('Apps'), disabled: true, onSelect: () => {} } : null);
        // The bot that wrote it can be messaged from its post, friend or not (a webhook is not a bot).
        const botId = view.raw.app?.bot_user_id;
        noteBot(botId, { application_id: view.raw.app?.id, name: view.raw.app?.name });
        const message: ContextMenuItem[] = botId && botOf(botId) && canOfferBotMessage()
            ? [{ icon: <MessageSquare />, label: i18n.t('Message'), onSelect: () => { messageIfBot(botId); } }]
            : [];
        const copy: ContextMenuItem[] = botId ? [copyUserIdItem(botId, (message) => toast.push({ kind: 'error', message }))] : [];
        if (!item) {
            if (message.length || copy.length) msgContextMenu.open(e, [...message, ...copy]);
            return;
        }
        const items = [...message, ...copy, item];
        msgContextMenu.open(e, items);
        void coming?.then((next) => msgContextMenu.updateItems(withAppsRow(items, item, withBotRows(next, botRows), null), items));
    };

    /** A bot's or webhook's post as a message an app can be handed; undefined once it is deleted. */
    const postRow = (channelId: string, rowId: string, list: Array<{ id?: string }>) => {
        const view = appRowView(channelId, rowId);
        if (!view?.body || view.raw.deleted || !list.some((m) => m.id === rowId)) return undefined;
        const words = [view.body.content, ...view.body.embeds.flatMap((x) => [x.title, x.description])].filter(Boolean).join('\n');
        return { id: rowId, timestamp: view.raw.created_at, sender_user_id: view.raw.app?.bot_user_id ?? null, content: { type: 'text', text: words } };
    };

    const handleContextMenu = (e: React.MouseEvent, msg: any) => {
        e.preventDefault();
        // Right-click does not reliably move focus on every platform; focus
        // the row explicitly so there's something sane to return focus to
        // when the menu closes (see the isOpen-watching effect above).
        focusRowInPlace(e.currentTarget);
        msgCtxOpenIdRef.current = msg.id ?? null;

        const isAttachment = msg.content?.type === 'attachment';
        const attId: string | undefined = isAttachment ? msg.content?.attachment_id : undefined;
        const isTextLike = isTextLikeMessageType(msg.content?.type) || (msg.content?.type === 'app_dm' && !!msg.content.text);
        // A KLIPY GIF is a reference, not text or a file — it gets its own
        // copy/save items below (and not "Copy Text").
        const isKlipyGif = msg.content?.type === 'klipy_gif';
        const klipyRef = isKlipyGif ? parseKlipyGifRef(msg.content) : null;
        // A sticker rides a text message (utils/stickers/wire.ts): never edited,
        // no "Copy Text" (its text is only the fallback), "Add to My stickers" instead.
        const stickerRef = stickerRefOf(msg.content);
        const isStickerMsg = !!stickerRef;
        const isMe = msg.sender_user_id
            ? msg.sender_user_id === user?.user_id
            : myDeviceIds.has(msg.sender_device_id);
        // Phase 3: the Discord-verified claimant of an imported row may delete it
        // (the server allows it too); never edit it.
        const claimedView = importedAuthorView(msg);
        const isClaimant = !!user?.user_id && claimedView?.kind === 'claimed' && claimedView.userId === user.user_id;

        const sentMs = typeof msg.timestamp === 'number' ? msg.timestamp : Date.parse(msg.timestamp || '');
        const sentMsSafe = Number.isFinite(sentMs) ? sentMs : Date.now();
        // Server-saved messages never expire — same rule as the bubble's own
        // countdown (see `isServerSaved` in the message render).
        const isServerSaved = serverSavedIds.includes(msg.id);
        // A pinned message is kept forever by the retention sweep (pin = save),
        // so it must not advertise a deletion time either. The bubble already
        // hides its badge for pinned messages; this is the right-click menu's
        // status row, which used to say "Deletes in N days" about one the
        // sweep would never delete.
        const isPinnedForExpiry = pinnedMsgIds.includes(msg.id);
        const expiryAt = (isServerSaved || isPinnedForExpiry) ? null : (attId
            ? getEffectiveAttachExpiryAt(attId, sentMsSafe)
            : (isTextLike ? getEffectiveMsgExpiryAt(msg.id, sentMsSafe, msg.content?.type === 'klipy_gif') : null));
        const remainingMs = expiryAt ? expiryAt - Date.now() : null;
        let deletionText: string | null = null;
        if (remainingMs !== null) {
            if (remainingMs <= 0) {
                deletionText = 'Deletion pending';
            } else {
                const hrs  = Math.max(1, Math.round(remainingMs / (60 * 60 * 1000)));
                const days = Math.round(hrs / 24);
                deletionText = hrs < 24
                    ? `Deletes in ${hrs} hour${hrs !== 1 ? 's' : ''}`
                    : `Deletes in ${days} day${days !== 1 ? 's' : ''}`;
            }
        }

        const saved = isAttachment
            ? (attId ? isEffectiveAttachSaved(attId) : false)
            : (isTextLike ? isEffectiveMsgSaved(msg.id, msg.content?.type === 'klipy_gif') : false);
        const isPinned = pinnedMsgIds.includes(msg.id);

        const canReact = !botDm && (isServerChannel ? canReactServer : (isFriend || activeChat?.type === 'group'));
        const gateCtx = {
            isChannelMessage: isServerChannel,
            canManageMessages,
            isOwnMessage: isMe,
            // Imported history is never editable, not even by the importer (plan B4.1).
            isTextMessage: msg.content?.type === 'text' && !msg.import_mark && !isStickerMsg,
            canCompose: canComposeInThisChat && !botDm,
            canReact,
            // D6: a timed-out member may delete their own message but not edit it.
            timedOut: earlyComposerState.kind === 'timeout',
        };

        // Groups are joined with a single divider each, and an empty group
        // contributes nothing — keeps the menu from ever showing two dividers
        // in a row just because one group's items were all gated out.
        const groups: ContextMenuItem[][] = [];

        // ── Status row — deletion countdown or saved badge, info only ───────
        if (isServerSaved) {
            groups.push([{ custom: (
                <div className="px-1 py-0.5 text-[11px] text-cl-glow-text/80 select-none flex items-center gap-1.5">
                    <Archive className="w-3 h-3" strokeWidth={2} />
                    {(isPinned ? i18n.t('Saved to server · pinned') : i18n.t('Saved to server'))}
                </div>
            ) }]);
        } else if (deletionText) {
            groups.push([{ custom: (
                <div className="px-1 py-0.5 text-[11px] text-cl-glow-text/70 select-none">{deletionText}</div>
            ) }]);
        } else if (isPinned) {
            groups.push([{ custom: (
                <div className="px-1 py-0.5 text-[11px] text-cl-lume-text/70 select-none flex items-center gap-1.5">
                    <Save className="w-3 h-3" strokeWidth={2} />
                    {i18n.t('Pinned · kept on this device')}</div>
            ) }]);
        } else if (saved) {
            groups.push([{ custom: (
                <div className="px-1 py-0.5 text-[11px] text-cl-lume-text/70 select-none flex items-center gap-1.5">
                    <Save className="w-3 h-3" strokeWidth={2} />
                    {i18n.t('Saved')}</div>
            ) }]);
        }

        // ── Quick reactions — fixed set + "more" opening the full picker ────
        if (canReactToMessage(gateCtx)) {
            groups.push([{ custom: (
                <div className="flex items-center gap-1">
                    {QUICK_REACTION_EMOJIS.map(emoji => (
                        <button
                            key={emoji}
                            type="button"
                            className="w-7 h-7 flex items-center justify-center rounded-md text-[16px] leading-none hover:bg-white/10 transition-colors"
                            onClick={() => { handleAddReaction(msg.id, emoji); msgContextMenu.close(); }}
                            aria-label={i18n.t('React with {emoji}', { emoji })}
                        >
                            {emoji}
                        </button>
                    ))}
                    <button
                        type="button"
                        className="w-7 h-7 flex items-center justify-center rounded-md text-cl-faint hover:bg-white/10 hover:text-cl-lume-text transition-colors"
                        onClick={() => {
                            const rowEl = document.getElementById(`msg-${msg.id}`);
                            setShowEmojiPicker(msg.id);
                            setReactionPickerAnchor(rowEl);
                            msgContextMenu.close();
                        }}
                        aria-label={i18n.t('More reactions')}
                        title={i18n.t('More reactions')}
                    >
                        <SmilePlus className="w-4 h-4" />
                    </button>
                </div>
            ) }]);
        }

        // ── Compose-adjacent actions ─────────────────────────────────────────
        const composeGroup: ContextMenuItem[] = [];
        if (canReplyToMessage(gateCtx) && canStartReply) {
            composeGroup.push({
                icon: <Reply />, label: i18n.t('Reply'),
                onSelect: () => beginReply(msg.id),
            });
        }
        if (canEditMessage(gateCtx)) {
            // "↑" hint only when THIS message is what the Up-arrow shortcut
            // would actually open — findLastEditableOwnMessage is the same
            // pure lookup the composer's own Up-arrow handler uses, so the
            // hint can never point at the wrong row.
            const isArrowUpTarget = findLastEditableOwnMessage(messages, {
                myUserId: user?.user_id ?? null,
                myDeviceIds,
            })?.id === msg.id;
            composeGroup.push({
                icon: <Edit2 />, label: i18n.t('Edit'),
                accessory: isArrowUpTarget ? '↑' : undefined,
                onSelect: () => startEdit(msg),
            });
            // Rules posts get updated: restyle a sent message (sent as an
            // edit carrying the new card style, same text).
            if (msg.content?.type === 'text' && cardGate.allowed) {
                composeGroup.push({
                    icon: <Palette />, label: cardStyleOfContent(msg.content) ? i18n.t('Edit style') : i18n.t('Add a style'),
                    onSelect: () => setCardDialog({ mode: 'restyle', msg }),
                });
            }
        }
        if (composeGroup.length) groups.push(composeGroup);

        // ── Copy / attachment utilities ──────────────────────────────────────
        const utilGroup: ContextMenuItem[] = [];
        if (stickerRef) {
            utilGroup.push(addToMyStickersItem(stickerRef, token, toast.push));
        }
        if (isTextLike && !isKlipyGif && !isStickerMsg) {
            utilGroup.push({
                icon: <Copy />, label: i18n.t('Copy Text'),
                onSelect: () => {
                    const text = displayTextOf(msg.content) ?? '';
                    writeToClipboard(text).catch(() =>
                        toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') }));
                },
            });
        }
        if (klipyRef) {
            // The KLIPY media URL — a public KLIPY CDN link, nothing of ours.
            utilGroup.push({
                icon: <LinkIcon />, label: i18n.t('Copy GIF link'),
                onSelect: () => writeToClipboard(klipyRef.media.url).catch(() =>
                    toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })),
            });
            const klipyFav = findKlipyFavorite(loadFavorites(), klipyRef.slug);
            utilGroup.push({
                icon: <Bookmark />, label: klipyFav ? i18n.t('Remove from favorites') : i18n.t('Favorite GIF'),
                onSelect: () => {
                    try {
                        if (klipyFav) void removeFavorite(klipyFav.id);
                        else addKlipyFavorite(klipyRef); // a reference only — no bytes
                    } catch (err) {
                        console.warn('[ChatPane] KLIPY GIF save failed', (err as Error)?.message);
                    }
                },
            });
        }
        // Card style: "Show plain" for this one message (session memory), only
        // when the message has a card this reader would otherwise see.
        if (cardStyleOfContent(msg.content) && cardModeFor(cardCtx, false) !== 'plain') {
            const plainNow = isShownPlain(msg.id);
            utilGroup.push({
                icon: <Square />, label: plainNow ? i18n.t('Show style') : i18n.t('Show plain'),
                onSelect: () => setShownPlain(msg.id, !plainNow),
            });
        }
        utilGroup.push({
            icon: <LinkIcon />, label: i18n.t('Copy Message ID'),
            onSelect: () => writeToClipboard(msg.id).catch(() =>
                toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })),
        });
        // Copy image: only an on-screen, decrypted/loaded local image (utils/copyImage.ts).
        const copyImageUrl = copyImageSourceFor({
            isAttachment: isAttachment && !!attId,
            attachmentUrl: objectUrls[msg.id] ?? null,
            attachmentMime: msg.content?.mime,
            embedUrl: embedImageUrlOf(e.target),
        });
        if (copyImageUrl) {
            utilGroup.push({
                icon: <ImageIcon />, label: i18n.t('Copy image'),
                onSelect: () => { void copyImageWithToast(copyImageUrl, toast); },
            });
        }
        if (isAttachment && attId && objectUrls[msg.id]) {
            utilGroup.push({
                icon: <Download />, label: i18n.t('Download'),
                onSelect: () => downloadAttachment(msg),
            });
        }
        const botShared = isServerChannel && isTextLike && !isKlipyGif && !isStickerMsg
            ? sharedMessage(msg.id, claimedView ? null : msg.sender_user_id ?? (isMe ? user?.user_id : null), displayTextOf(msg.content))
            : null;
        const botRows = botMenu.messageRows(user?.user_id ?? '', botShared);
        const appsItem = withBotRows(appsRow(msg), botRows);
        const beforeApps = utilGroup[utilGroup.length - 1];
        const appsComing = appsLater(msg, chatForApps());
        if (appsItem) utilGroup.push(appsItem);
        groups.push(utilGroup);

        // ── Author ────────────────────────────────────────────────────────────
        // Same target as clicking the sender's name in the header: your own
        // profile for "You", the sender's for anyone else.
        const nameTargetId = isMe ? (user?.user_id ?? null) : (msg.sender_user_id ?? null);
        const authorGroup: ContextMenuItem[] = [];
        // Bots have no profile (owner, 2026-12-28).
        if (!(botDm && !isMe) && nameTargetId && !botOf(nameTargetId) && (openProfileCtx || onOpenProfile)) {
            authorGroup.push({
                icon: <User />, label: i18n.t('View Profile'),
                onSelect: () => {
                    if (openProfileCtx) openProfileCtx(nameTargetId, { x: e.clientX, y: e.clientY }, serverProfileCtx);
                    else onOpenProfile!(nameTargetId);
                },
            });
        }
        // A bot is messaged in its own DM; no friendship needed.
        if (!botDm && !isMe && nameTargetId && botOf(nameTargetId) && canOfferBotMessage()) {
            authorGroup.push({ icon: <MessageSquare />, label: i18n.t('Message'), onSelect: () => { messageIfBot(nameTargetId); } });
        }
        // Server channels: managers change the author's roles right here —
        // "Roles ▸" opens the shared role picker as a hover flyout beside the
        // menu. MANAGE_ROLES/ADMINISTRATOR + at least one role below the
        // viewer's highest; the API enforces both.
        if (nameTargetId && activeChannel && rolePicker?.canAssignRoles(activeChannel.server_id)) {
            const authorName = (serverMemberNicknames?.[nameTargetId]) ?? userIdToUsername[nameTargetId] ?? undefined;
            authorGroup.push(rolesMenuItem({
                serverId: activeChannel.server_id,
                userId: nameTargetId,
                displayName: authorName,
            }));
        }
        // Server channels: the same Warn / Time out / Kick / Ban rows as the member list (one shared builder;
        // empty unless the viewer holds the permission and the author is another non-owner member).
        if (nameTargetId && !isMe && activeChannel && moderationMenu) {
            const authorName = (serverMemberNicknames?.[nameTargetId]) ?? userIdToUsername[nameTargetId] ?? 'this member';
            const modItems = moderationMenu.items(activeChannel.server_id, nameTargetId, authorName);
            // A group never starts with a divider (the menu draws one between groups).
            authorGroup.push(...(authorGroup.length ? modItems : modItems.slice(1)));
        }
        // Last in the group about the person; bots and yourself have an ID too.
        if (nameTargetId) authorGroup.push(copyUserIdItem(nameTargetId, (message) => toast.push({ kind: 'error', message })));
        if (authorGroup.length) groups.push(authorGroup);

        // Right-click on the sender's picture or name: the menu about the PERSON (Discord), with the bots' user commands.
        if (nameTargetId && isServerChannel && !claimedView && (e.target as HTMLElement).closest?.('[data-author-target]')) {
            const name = serverMemberNicknames?.[nameTargetId] ?? userIdToUsername[nameTargetId] ?? (isMe ? user?.username : undefined) ?? 'this member';
            const userApps = withBotRows(null, botMenu.userRows(nameTargetId, name));
            const person = userApps ? [...authorGroup, userApps] : authorGroup;
            if (person.length) { msgContextMenu.open(e, person, name); return; }
        }

        // ── Pin / Save ────────────────────────────────────────────────────────
        const pinSaveGroup: ContextMenuItem[] = [];
        if ((isTextLike || (isAttachment && attId)) && canPinInThisChat) {
            pinSaveGroup.push({
                icon: <Pin />, label: isPinned ? i18n.t('Unpin') : i18n.t('Pin'),
                onSelect: () => {
                    if (isPinned) {
                        onUnpinMessage(msg.id);
                    } else {
                        onPinMessage(msg.id);
                        if (!activeChannel) {
                            if (isTextLike) retention.saveMessage(msg.id);
                            else if (attId) { retention.saveAttachment(attId); ensureAttachmentCached(msg); }
                        }
                    }
                },
            });
        }
        // Save to server — its own action, next to Pin (SAVE_MESSAGES; channel
        // only). A pinned message is always saved and the API refuses to
        // unsave it, so it shows a disabled row that says why.
        const saveAction = (isTextLike || (isAttachment && attId)) ? serverSaveActionFor(msg.id) : 'hidden';
        if (saveAction === 'save') {
            pinSaveGroup.push({
                icon: <Archive />, label: i18n.t('Save to server'),
                onSelect: () => onServerSaveMessage?.(msg.id),
            });
        } else if (saveAction === 'unsave') {
            pinSaveGroup.push({
                icon: <Archive />, label: i18n.t('Remove from server'),
                onSelect: () => onServerUnsaveMessage?.(msg.id),
            });
        } else if (saveAction === 'pinned') {
            pinSaveGroup.push({
                icon: <Archive />, label: i18n.t('Saved (pinned)'), accessory: 'Unpin first',
                disabled: true,
                onSelect: () => { /* disabled — unpin first */ },
            });
        }
        if (isTextLike || (isAttachment && attId)) {
            pinSaveGroup.push({
                icon: <Save />, label: saved ? i18n.t('Remove from my saves') : i18n.t('Save for me'),
                onSelect: () => {
                    if (isTextLike) {
                        if (saved) retention.unsaveMessage(msg.id);
                        else retention.saveMessage(msg.id);
                    } else if (attId) {
                        if (saved) { retention.unsaveAttachment(attId); deleteEncryptedAttachment(attId); }
                        else { retention.saveAttachment(attId); ensureAttachmentCached(msg); }
                    }
                },
            });
        }
        if (pinSaveGroup.length) groups.push(pinSaveGroup);

        // ── Report — others' messages only; server also rejects self-reports ──
        if (onReport && (isTextLike || (isAttachment && attId)) && msg.sender_user_id && msg.sender_user_id !== myUserId) {
            // F4: the user id (signed, sender-trust-checked) names the sender;
            // the device id is the sender's own claim and only a fallback.
            const resolvedName = (activeChannel && serverMemberNicknames?.[msg.sender_user_id])
                ?? userIdToUsername[msg.sender_user_id]
                ?? deviceToUsername[msg.sender_device_id]
                ?? 'this user';
            const snippet = isKlipyGif
                ? `[KLIPY GIF${klipyRef?.title ? `: ${klipyRef.title}` : ''}${klipyRef ? ` — ${klipyRef.media.url}` : ''}]`
                // A sticker reports as its text + `<:name:id>` token, so its image goes
                // with the report (utils/stickers/wire.ts stickerReportText).
                : isStickerMsg
                ? (stickerReportText(msg.content) ?? '')
                : isTextLike
                ? (msg.content?.text ?? '')
                : voicePreviewText(msg.content)
                ? `[${voicePreviewText(msg.content)}, sent ${formatFullDateTime(sentMsSafe)}]`
                : `[Attachment: ${msg.content?.filename ?? 'file'}, sent ${formatFullDateTime(sentMsSafe)}]`;
            groups.push([{
                icon: <Flag />, label: i18n.t('Report Message'), danger: true,
                // The message row itself rides along (not just the excerpt) so the report
                // can carry its franking proof: the API then verifies the message instead of
                // trusting this client's text (utils/franking.ts).
                onSelect: () => onReport(msg.sender_user_id, resolvedName, snippet, {
                    content: msg.content, franking: msg.franking, sender_user_id: msg.sender_user_id, attachmentUrl: objectUrls[msg.id] ?? null,
                    // Server channel only: lets the report ALSO go to this server's moderators (metadata only).
                    ...(activeChannel && /^[0-9a-f-]{36}$/i.test(msg.id) ? {
                        id: msg.id, channelId: activeChannel.channel_id, serverId: activeChannel.server_id,
                        serverName: servers.find(sv => sv.server_id === activeChannel.server_id)?.name ?? null,
                    } : {}),
                }),
            }]);
        }

        // ── Delete — destructive, always last ────────────────────────────────
        // In a bot DM every message is only this device's copy, so either side's can be deleted here.
        if (canDeleteMessage({ ...gateCtx, canCompose: gateCtx.canCompose || !!botDm, isOwnMessage: isMe || isClaimant || !!botDm, isClaimant })) {
            groups.push([{
                icon: <Trash2 />, label: (isMe || isClaimant || botDm) ? i18n.t('Delete') : i18n.t('Delete (moderator)'), danger: true,
                onSelect: () => {
                    const activation: DeleteActivation = { entryPoint: 'contextmenu', shiftKey: false };
                    requestDelete(msg, activation, isMe || isClaimant || !!botDm);
                },
            }]);
        }

        const items: ContextMenuItem[] = [];
        groups.filter(g => g.length > 0).forEach((group, i) => {
            if (i > 0) items.push({ divider: true });
            items.push(...group);
        });

        msgContextMenu.open(e, items);
        void appsComing?.then((next) => msgContextMenu.updateItems(withAppsRow(items, appsItem, withBotRows(next, botRows), beforeApps), items));
    };

    /**
     * Right-click on a member joined / left / kicked / banned line. React (a
     * stored line, with ADD_REACTIONS) and Delete: a stored server line is
     * deleted for everyone and needs MANAGE_MESSAGES (the server enforces it);
     * a line drawn from the live push only (no stored row, the API's write flag
     * off) can only be removed from this user's view. No menu when there is
     * nothing to offer.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    const openMemberEventMenu = (e: React.MouseEvent, msg: any) => {
        const mode = systemRowDeleteMode(msg, { canManageMessages, isServerChannel });
        const items: ContextMenuItem[] = [];
        if (mode) {
            items.push({
                icon: <Trash2 />,
                label: systemRowDeleteLabel(mode),
                danger: true,
                onSelect: () => requestDelete(msg, { entryPoint: 'contextmenu', shiftKey: false }, false),
            });
        }
        if (items.length === 0) return;
        e.preventDefault();
        focusRowInPlace(e.currentTarget);
        msgCtxOpenIdRef.current = msg.id ?? null;
        msgContextMenu.open(e, items);
    };

    /** Right-click on a message that did not go through: Retry send / Discard
     *  under a "Message not delivered" header (utils/undeliveredSend.ts). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    const openUndeliveredMenu = (e: React.MouseEvent, msg: any) => {
        e.preventDefault();
        focusRowInPlace(e.currentTarget);
        msgCtxOpenIdRef.current = msg.id ?? null;
        const isText = msg.content?.type === 'text';
        const { title, items } = undeliveredMenu({
            onRetry: () => retrySend(msg),
            onDiscard: () => discardUnsent(msg),
            onCopyText: isText ? () => {
                writeToClipboard(displayTextOf(msg.content) ?? '').catch(() =>
                    toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') }));
            } : undefined,
            icons: { retry: <RotateCcw />, discard: <Trash2 />, copy: <Copy /> },
        });
        msgContextMenu.open(e, items, title);
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    const downloadAttachment = (msg: any) => {
        const url = objectUrls[msg.id];
        if (!url) return;
        // Safe save name + a confirmation for executables (executableDownloadGuard).
        void saveReceivedFile(url, msg.content?.filename);
    };

    // ── Message rows skip re-rendering when nothing they draw changed ──────────
    // PERF: this pane re-renders on every composer keystroke, on the 160 ms
    // hover timer, and on every Dashboard state change (presence, typing,
    // unread counts). Each of those used to re-run the whole row body for every
    // row on screen — mention/emoji/URL parsing, timestamp formatting, reply
    // lookups — even though no row had changed. Each row is now a MemoRow whose
    // deps are: the message, its neighbours (grouping/date divider), its own
    // per-row flags, and `rowGlobals` below — every pane-wide value a row
    // reads while rendering.
    //
    // A skipped row keeps its handlers from its last render. Handlers that act
    // on state OUTSIDE those deps (the context menu, edit, delete, reactions,
    // jump-to-reply, decrypt retries, parent callbacks, retention writes) are
    // shadowed inside the row by the stable stand-ins below, which always call
    // the latest committed version. Render-time helpers (isEffectiveMsgSaved,
    // expiry, serverSaveActionFor, ...) are used directly: everything they read
    // is in `rowGlobals`, so a change re-renders the row with fresh ones.
    const rowLive = useLiveCallbacks({
        decryptManual, cancelDecrypt, retryDecrypt, ensureAttachmentCached,
        requestDelete, startEdit, beginReply, handleAddReaction, handleContextMenu, jumpToMessage, handleMentionClick,
        openAppPostMenu, openUndeliveredMenu, retrySend, discardUnsent, onNavigateToChannel, retryReaction, openCrossReply, retryCrossReply,
        onKeyChangeResolved, onPinMessage, onUnpinMessage, onServerSaveMessage, onServerUnsaveMessage,
        onOpenProfile, onInviteJoin, onInviteCodeClick, handleShareSafetyCodeBack, removeLinkEmbed,
        saveMessage: retention.saveMessage, unsaveMessage: retention.unsaveMessage,
        saveAttachment: retention.saveAttachment, unsaveAttachment: retention.unsaveAttachment,
    });
    // Outer names for the two optional props whose PRESENCE a row reads at
    // render time (the row shadows the plain names with stand-ins).
    const onOpenProfileProp = onOpenProfile;
    const onInviteCodeClickProp = onInviteCodeClick;
    const hasNavigateToChannel = !!onNavigateToChannel;
    // Props Dashboard rebuilds on every render (`x || []`, `?? {}`) are kept
    // at one identity while their contents are equal.
    const stUser = useShallowStable(user);
    const stServerEmojis = useShallowStable(serverEmojis);
    const stActiveChat = useShallowStable(activeChat);
    const stKeyChangedSenders = useShallowStable(keyChangedSenders);
    const stSenderWarnings = useShallowStable(senderWarnings);
    const stServerSavedIds = useShallowStable(serverSavedIds);
    const stActiveChannel = useShallowStable(activeChannel);
    const stMemberRoleColors = useShallowStable(memberRoleColors);
    const stServerMemberNicknames = useShallowStable(serverMemberNicknames);
    // Imported history (plan B6.2 rule 6): the names an unclaimed imported
    // author must not pass for. Live member list, so a member who joins later
    // with the same name triggers the disambiguator too.
    const importCollisionNames = useMemo(() => (activeChannel
        ? [...Object.values(serverMemberNicknames ?? {}), ...Object.values(userIdToUsername ?? {})].filter((n): n is string => typeof n === 'string' && n.length > 0)
        : []), [activeChannel, serverMemberNicknames, userIdToUsername]);
    const [unclaimedCard, setUnclaimedCard] = useState<UnclaimedCardTarget | null>(null);
    const unclaimedReturnFocus = useRef<HTMLElement | null>(null);
    // Phase 3: the claim confirm dialog, opened from the card's claim slot.
    // Lives here (not in the card) because the card closes on any outside click.
    const [claimDialog, setClaimDialog] = useState<ClaimableAuthor | null>(null);
    const stServers = useShallowStable(servers);
    // Save / pin / personal-save state is PER ROW (utils/rowSaveState): the
    // id lists used to be pane-wide row deps, so saving or pinning ONE message
    // re-rendered every row on screen, and any row whose render was not
    // perfectly idempotent moved — the chat jumped on save (0.1.2-staging.245).
    // Each row's deps carry `rowSaveKey(...)` instead; only the rest of the
    // policy (periods, per-type defaults) stays pane-wide. The policy object
    // is rebuilt with fresh arrays whenever any channel's messages change
    // (Dashboard's channelRetention) — compare one level deeper.
    const stRetentionShared = useShallowStable(retentionShared(retention.policy), 2);
    const stRetentionPolicy = useShallowStable(retention.policy, 2);
    const rowSaveIndex = useMemo(
        () => buildRowSaveIndex(stServerSavedIds, stablePinnedMsgIds, stRetentionPolicy),
        [stServerSavedIds, stablePinnedMsgIds, stRetentionPolicy],
    );
    const hasServerSave = !!onServerSaveMessage;
    const hasServerUnsave = !!onServerUnsaveMessage;
    const hasOpenProfile = !!onOpenProfile;
    const hasInviteCodeClick = !!onInviteCodeClick;
    const hasKeyChangeResolved = !!onKeyChangeResolved;
    // `nowTick` (30 s) refreshes the time-relative strings a row draws
    // ("Today at", expiry countdowns) — the reason that ticker exists.
    const rowGlobals = [
        token, stUser, stServerEmojis, serverEmojisLoading, stActiveChat, stKeyChangedSenders, stSenderWarnings,
        stActiveChannel, stMemberRoleColors, stServerMemberNicknames,
        convType, stServers, showReadReceipts, myUserId, myDeviceIds, deviceToUsername, deviceToAvatar,
        userIdToUsername, userIdToAvatar, isFriend, myServerRoleIds, openProfileCtx, isServerChannel,
        noServerEmojiContext, canReactServer, canManageMessages, canPinInThisChat, canSaveMessages,
        hasServerSave, hasServerUnsave, hasOpenProfile, hasInviteCodeClick, hasKeyChangeResolved,
        stRetentionShared, channelMessageRetention, channelAttachmentRetention, resolveEmoji,
        mentionedUserIsKnown, nowTick, linkChannels, hasNavigateToChannel, activeTheme,
        importCollisionNames, canStartReply, appTextNames,
    ];
    // Reply quotes: one id/client-id index per `messages` change instead of
    // two linear scans of the whole conversation per reply row per render.
    // The red "!" on a message that has not been delivered (10 s unconfirmed, or
    // the queue reported a failure). Pending messages otherwise look sent.
    const isUndelivered = useUndeliveredSends(messages);
    // Where a bot's private replies and waiting commands show: a server channel, or the DM with that bot.
    const appFeedId = activeChannel?.channel_id ?? (botDm ? activeChat?.id ?? null : null);
    const privateItems = usePrivateItems(appFeedId);
    // A command in an empty chat still needs somewhere to show "thinking" and a private reply.
    const hasPrivateRows = !!appFeedId && (listPending(appFeedId).length > 0 || listEphemerals(appFeedId).length > 0);
    // Instant attachments: re-render as uploads move (utils/attachmentSend.ts).
    useUploadProgressVersion();
    const laneKeyHere = deliveryKey(activeChannel ? 'channel' : 'dm', activeChannel ? activeChannel.channel_id : activeChat.id);
    const replyLookup = useMemo(() => {
        const byId = new Map<string, (typeof messages)[number]>();
        const byClientId = new Map<string, (typeof messages)[number]>();
        for (const m of messages) {
            if (m?.id != null && !byId.has(m.id)) byId.set(m.id, m);
            const cid = m?.content?.client_msg_id;
            if (cid != null && !byClientId.has(cid)) byClientId.set(cid, m);
        }
        return { byId, byClientId };
    }, [messages]);
    // From `messages`, not `displayMessages`: a chat search must not make a
    // settled safety-code card offer "Share mine back" again.
    const settledSafetyCards = useMemo(() => settledSafetyCardIds(
        messages as { id: string; sender_user_id?: string | null; sender_device_id?: string | null; content?: { type?: string } | null }[],
        m => (m.sender_user_id ? m.sender_user_id === user?.user_id : myDeviceIds.has(m.sender_device_id ?? '')),
    ), [messages, user?.user_id, myDeviceIds]);

    // Attach + "Aa" (+ the style chip). Rendered before the text box normally; while a card preview
    // is on, on their own control line UNDER the card (composerCard below), so the card gets the
    // composer's full width like a message in the feed. DOM order = visual order = tab order.
    const composerLeftControls = (
        <>
            {canAttach && canSend && (!appChat || appChat.files || appChat.pictures) && (
                <button ref={clipRef} type="button" className="cmp-ico" onClick={() => fileInputRef.current?.click()} disabled={sending || cooldownSecs > 0} title={i18n.t('Attach File')}>
                    <Paperclip className="w-[18px] h-[18px]" />
                </button>
            )}

            {/* Formatting: "Aa" toggle + the bar it opens above the pill. */}
            {canSend && !botDm && (
                <FormatToolbar
                    open={formatBarOpen}
                    onOpenChange={setFormatBarOpen}
                    onAction={(a) => runFormatAction(a)}
                    active={composerFormats}
                    font={composerFont}
                    onFontChange={setComposerFont}
                    size={composerFormats?.size ?? null}
                    onSizeChange={(sz) => { inputRef.current?.applySize(sz); inputRef.current?.focus(); }}
                    focusComposer={() => inputRef.current?.focus()}
                    isMac={IS_MAC}
                    disabled={sending || cooldownSecs > 0}
                    card={cardGate.allowed ? {
                        label: cardStyleLabel(cardOverride?.style, cardLibrary.items),
                        preview: resolveCard(cardOverride?.style, 'static'),
                        onOpen: () => setCardDialog({ mode: 'compose' }),
                        onClear: () => { setCardOverride(null); if (editingId) setEditCardTouched(true); },
                    } : undefined}
                />
            )}
        </>
    );

    return (
        <div
            className="chat-pane-root flex flex-col h-full relative overflow-x-hidden min-w-0 w-full"
            // The feed's background. --nd-feed-* are registered in
            // styles/night-dive.css with these exact daylight values and turn
            // into a translucent tint over the night sea from 00:00 to 05:00.
            style={{ background: 'linear-gradient(180deg, var(--nd-feed-top, var(--cl-deep)) 0%, var(--nd-feed-bot, var(--cl-abyss)) 100%)' }}
            onDragEnter={handleDragEnter}
            onDragLeave={handleDragLeave}
            onDragOver={handleDragOver}
            onDrop={handleDrop}
        >
            {/* One-time "you can save a message" coach mark — first message you
                receive in a one-to-one DM that auto-deletes. Renders nothing
                otherwise (see SaveCoachMark / utils/saveCoachMark). */}
            <SaveCoachMark
                userId={user?.user_id}
                accountCreatedAt={user?.created_at}
                isOneToOneDm={!activeChannel && activeChat.type === 'dm' && !isSelfChat}
                retention={resolveChatMessageRetention(retention.policy, convType, channelMessageRetention)}
                messages={messages}
                myUserId={myUserId || user?.user_id}
                isSaved={(id) => isEffectiveMsgSaved(id)}
                onSave={(id) => retention.saveMessage(id)}
                windowActive={windowAttended}
            />
            {/* Drag-and-drop overlay */}
            {isDragOver && (
                <div className="absolute inset-0 z-[100] flex items-center justify-center">
                    <div className="absolute inset-0 bg-cl-lume/10 backdrop-blur-[1px] border-2 border-dashed border-cl-lume/60 rounded-xl" />
                    <div className="relative flex flex-col items-center gap-2 text-cl-lume-text">
                        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.8 }}>
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="17 8 12 3 7 8" />
                            <line x1="12" y1="3" x2="12" y2="15" />
                        </svg>
                        <span className="text-[15px] font-semibold" style={{ opacity: 0.85 }}>{i18n.t('Drop to attach')}</span>
                    </div>
                </div>
            )}
            {/* Chat Header — three modes:
                  - Server channel: Hash/emoji icon + name + truncated topic
                                    (click topic for full-text popup)
                  - DM: avatar + name + "Playing X" if applicable
                  - Group: avatar + name + "Group Chat" subtitle */}
            <div className={`${appChatHeader ? 'h-[44px] pl-3 pr-1.5' : 'h-[54px] px-4'} border-b border-cl-border bg-cl-deep flex flex-row items-center justify-between shrink-0 z-20 w-full`}>
                {activeChannel ? (
                    /* ── Server channel header ─────────────────────────── */
                    <div className={`flex items-center gap-3 min-w-0 ${appChatHeader ? 'flex-1' : 'max-w-[60%]'}`}>
                        {appChatHeader?.appId ? <AppTile appId={appChatHeader.appId} name={appChatHeader.name} size={28} /> : (
                        <div className={`${appChatHeader ? 'w-7 h-7 rounded-lg' : 'w-10 h-10 rounded-xl'} bg-cl-lume/10 border border-cl-lume/20 flex items-center justify-center shrink-0`}>
                            {activeChannel.icon_name ? (
                                <ChannelIconRenderer name={activeChannel.icon_name} size={20} className="text-cl-lume-text" />
                            ) : activeChannel.icon_emoji ? (
                                <span className="text-[18px] leading-none">{activeChannel.icon_emoji}</span>
                            ) : (
                                <Hash className="w-5 h-5 text-cl-lume-text" />
                            )}
                        </div>
                        )}
                        <div className="flex flex-col gap-0 min-w-0">
                            <h3 className="text-[var(--cl-text)] text-[15px] truncate leading-tight m-0 font-display flex items-center gap-1.5">
                                <span className="truncate cl-chan-headname">{activeChannel.kind === 'app' ? channelLabel(activeChannel) : activeChannel.name}</span>
                                {activeChannel.age_restricted && (
                                    <span className="cl-chan-chip shrink-0" title={i18n.t('Age-restricted channel (18+)')} data-testid="age-chip">18+</span>
                                )}
                                {slowmodeSecs > 0 && (
                                    <span
                                        className="cl-chan-chip shrink-0"
                                        title={(slowmodeExempt ? i18n.t('Slowmode: {slowmodeLabel} between messages (you are exempt)', { slowmodeLabel: slowmodeLabel(slowmodeSecs).toLowerCase() }) : i18n.t('Slowmode: {slowmodeLabel} between messages', { slowmodeLabel: slowmodeLabel(slowmodeSecs).toLowerCase() }))}
                                        data-testid="slowmode-chip-header"
                                    >
                                        <Clock className="w-2.5 h-2.5" aria-hidden="true" />{slowmodeShort(slowmodeSecs)}
                                    </span>
                                )}
                                <ChannelRulesChip serverId={rulesServerId} channelId={activeChannel.channel_id} />
                                <ModCopyChip status={modCopy} />
                            </h3>
                            {activeChannel.topic ? (
                                /* Deliberately a plain button, not ClButton. The kit's
                                   `.cap` hard-sets 15px/800 weight, 13px 25px padding, a
                                   surface fill and a 1.5px ring — and ClButton puts the
                                   `style` prop on its OUTER wrapper, so none of that can
                                   be overridden from here. The topic rendered as a chunky
                                   bubble that was bolder and larger than the channel name
                                   above it, inverting the hierarchy. */
                                <button
                                    type="button"
                                    onClick={() => setShowTopicDialog(true)}
                                    title={activeChannel.topic}
                                    className="cl-chan-topic"
                                >
                                    {activeChannel.topic}
                                </button>
                            ) : null}
                        </div>
                    </div>
                ) : (
                    /* ── DM / Group header ─────────────────────────────── */
                    <div
                        className={`flex items-center gap-3 max-w-[50%] ${!botDm && activeChat.type === 'dm' && activeChat.other_user_id && (openProfileCtx || onOpenProfile) ? 'cursor-pointer group/hdr' : ''}`}
                        onClick={(e) => {
                            if (botDm) return;
                            if (activeChat.type === 'dm' && activeChat.other_user_id) {
                                if (openProfileCtx) openProfileCtx(activeChat.other_user_id, { x: e.clientX, y: e.clientY });
                                else onOpenProfile?.(activeChat.other_user_id);
                            }
                        }}
                    >
                        {botDm ? (
                            <AppAvatar id={botDm.appId} name={botDm.name} size={32} image={botDm.icon} source={botDm.icon ? appIconSource(botDm.appId) : null} />
                        ) : (
                        <EncryptedAvatar
                            attachmentId={activeChat.avatar_url}
                            userId={activeChat.type === 'dm' ? activeChat.other_user_id : null}
                            isGroup={activeChat.type !== 'dm'}
                            token={token}
                            className="w-8 h-8 shrink-0"
                            fallbackSize={16}
                        />
                        )}
                        <div className="flex flex-col gap-0">
                            <h3 className={`text-[var(--cl-text)] text-[15.5px] truncate leading-tight m-0 font-display ${!botDm && activeChat.type === 'dm' && onOpenProfile ? 'group-hover/hdr:text-cl-lume-text transition-colors' : ''}`} style={{ fontWeight: 600 }}>
                                {activeChat.title || i18n.t('Unknown Chat')}
                            </h3>
                            {(() => {
                                const partnerStatus = activeChat.type === 'dm' && activeChat.other_user_id
                                    ? (friendStatuses?.[activeChat.other_user_id]?.status ?? 'offline')
                                    : 'offline';
                                const dmGame = activeChat.type === 'dm' && activeChat.other_user_id && partnerStatus !== 'offline'
                                    ? (friendStatuses?.[activeChat.other_user_id]?.current_game ?? null)
                                    : null;
                                if (dmGame) {
                                    return (
                                        <p className="text-[12px] text-cl-muted truncate leading-tight m-0 mt-0.5">
                                            {friendStatuses?.[activeChat.other_user_id!]?.current_game_detail?.app ? i18n.t('In {app}', { app: dmGame }) : i18n.t('Playing {dmGame}', { dmGame })}
                                        </p>
                                    );
                                }
                                if (activeChat.type !== 'dm') {
                                    return (
                                        <p className="text-[12px] text-cl-faint truncate leading-tight flex items-center gap-1.5 m-0 mt-0.5">
                                            {i18n.tx('<span></span>Group Chat', undefined, { span: (chunks) => <span className="w-1.5 h-1.5 rounded-full bg-cl-lume/70">{chunks}</span> })}</p>
                                    );
                                }
                                return null;
                            })()}
                        </div>
                        {/* Encryption lock — DS chat header LockStatus (lume).
                            Poking it repeatedly earns the escalation pool. */}
                        <span
                            className="shrink-0 flex cursor-pointer"
                            style={{ color: 'var(--cl-lume-text)' }}
                            title={i18n.t('End-to-end encrypted')}
                            onClick={pokeLock}
                        >
                            <Lock size={13} strokeWidth={2.4} />
                        </span>
                        {lockMsg && (
                            <span className="text-[11px] font-bold text-cl-lume-text fade-enter select-none shrink-0">
                                {lockMsg}
                            </span>
                        )}
                        {botDm && <AppTag kind="app" verified={botDm.verified} />}
                    </div>
                )}

                <div className="cl-hdr-actions flex items-center gap-0.5 relative">
                    {/* Phone/Video are DM/group-only — for server channels, calls
                        happen by joining a voice channel from the right-hand panel. */}
                    {!activeChannel && affordances.calls && (
                        <>
                            <ClButton
                                icon
                                onClick={(e: React.MouseEvent<HTMLButtonElement>) => handleStartCall(false, e)}
                                disabled={sending || (!isFriend && activeChat?.type === 'dm')}
                                tooltip={!isFriend && activeChat?.type === 'dm' ? i18n.t('You must be friends to call') : i18n.t('Start Audio Call')}
                                variant="ghost"
                            >
                                <Phone className="w-5 h-5" />
                            </ClButton>
                            <ClButton
                                icon
                                onClick={() => {
                                    if (isFreeTier) { promptUpgrade('video_call'); return; }
                                    handleStartCall(true);
                                }}
                                disabled={sending || (!isFriend && activeChat?.type === 'dm')}
                                tooltip={
                                    !isFriend && activeChat?.type === 'dm'
                                        ? i18n.t('You must be friends to call')
                                        : isFreeTier
                                        ? i18n.t('Video calls are an Ultra or Pro feature')
                                        : i18n.t('Start Video Call')
                                }
                                variant="ghost"
                                style={isFreeTier ? { opacity: 0.55 } : undefined}
                            >
                                <Video className="w-5 h-5" />
                            </ClButton>
                            {activeChat?.type === 'dm' && activeChat?.other_user_id && (() => {
                                // Same badge, same vocabulary, same tooltips as the incoming-call
                                // screen — see `contactTrust.ts`. This used to roll its own
                                // three-way icon/colour/tooltip off `getVerificationState`
                                // alone, which is how the header shield and the call badge
                                // came to disagree: a contact with 2 of 4 devices verified
                                // read as a flat "unverified" here while the call screen
                                // showed "Partly verified (2/4)". One derivation, one answer.
                                // Pins PLUS any device the directory publishes that the
                                // pins never recorded, counted as unverified. Without it
                                // a device added after verification that never sends
                                // (the "ghost device", docs/ghost-device.md) left this
                                // shield green while every send was wrapped to it.
                                const devices = contactTrustDevices(myUserId, activeChat.other_user_id);
                                const trust = deriveContactTrust({
                                    // The banner's warning state is per-conversation and already
                                    // carries the specific verdict; reuse it rather than
                                    // re-deriving a second opinion from the same store.
                                    verdict: keyChangedSenders?.has(activeChat.other_user_id)
                                        ? (senderWarnings[activeChat.other_user_id] ?? 'key_changed')
                                        : null,
                                    devices,
                                });
                                return (
                                    // The one-time "make sure it's really them" callout hangs off the
                                    // shield (SafetyVerifyHint renders nothing unless every rule holds).
                                    <span className="relative inline-flex">
                                        <TrustBadge
                                            trust={trust}
                                            displayName={activeChat.title || i18n.t('This contact')}
                                            size={20}
                                            onClick={() => setSafetyModalOpen(true)}
                                            className="px-2"
                                        />
                                        <SafetyVerifyHint
                                            userId={myUserId || user?.user_id}
                                            peerUserId={activeChat.other_user_id}
                                            peerName={activeChat.title || 'them'}
                                            isOneToOneDm={!activeChannel && activeChat.type === 'dm' && !isSelfChat}
                                            isSelfChat={isSelfChat}
                                            warningActive={!!keyChangedSenders?.has(activeChat.other_user_id)}
                                            messages={messages}
                                            isMine={isOwnRow as (m: never) => boolean}
                                            callActiveHere={!!activeCall && activeCall.conversation_id === activeChat.id}
                                            onCompare={() => setSafetyModalOpen(true)}
                                        />
                                    </span>
                                );
                            })()}
                        </>
                    )}

                    {pendingCallMode !== null && (
                        <div className="absolute top-12 right-12 w-64 bg-cl-surface border border-white/10 rounded-xl shadow-2xl p-4 z-50 fade-pop-enter">
                            <h3 className="text-sm font-bold text-white mb-2 m-0">{i18n.t('Leave Current Call?')}</h3>
                            <p className="text-xs text-cl-muted mb-4 m-0 leading-tight">{i18n.t('You are already in an active call. Do you want to leave it and start a new call here?')}</p>
                            {/* Centered under the text (owner: right-aligned read as off-center) —
                                intrinsic-width sm buttons, matching the Dashboard
                                twin and every other confirm in the app. */}
                            <div className="flex items-center justify-center" style={{ gap: 12 }}>
                                <ClButton size="sm" variant="ghost" onClick={() => setPendingCallMode(null)}>{i18n.t('Cancel')}</ClButton>
                                <ClButton size="sm" onClick={() => {
                                    const vid = pendingCallMode;
                                    setPendingCallMode(null);
                                    executeStartCall(vid);
                                }}>{i18n.t('Leave & Call')}</ClButton>
                            </div>
                        </div>
                    )}

                    {/* Server channels get a direct Pin button instead of the 3-dot
                        menu — the only server-specific action in the menu was pins,
                        so a dedicated button is cleaner and removes the dead DM/group
                        items that would otherwise appear. */}
                    {activeChannel ? (<>
                        <ClButton
                            icon
                            onClick={onTogglePinnedSidebar}
                            tooltip={pinnedSidebarExpanded ? i18n.t('Hide pinned messages') : i18n.t('Pinned messages')}
                            variant={pinnedSidebarExpanded ? 'primary' : 'ghost'}
                            active={pinnedSidebarExpanded}
                        >
                            <Pin className="w-5 h-5" />
                        </ClButton>
                        {headerSearch && (
                            <ChatHeaderSearch
                                channelId={activeChannel.channel_id}
                                // Same client-side search the panel's bar runs, over the
                                // messages already decrypted on this device.
                                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the loose message shape (see `messages`)
                                getMessages={() => messages.map((m: any) => ({
                                    id: m.id,
                                    sender_user_id: m.sender_user_id,
                                    sender_display_name: senderDisplayName(m, {
                                        inServerChannel: true, nicknames: serverMemberNicknames, userIdToUsername, deviceToUsername,
                                        myUserId: user?.user_id, myUsername: user?.username, myDeviceIds,
                                    }) ?? undefined,
                                    text: typeof m.content?.text === 'string' ? m.content.text : '',
                                    created_at: m.created_at,
                                }))}
                                onJumpToMessage={jumpToMessage}
                                onSearchOlder={isServerChannel ? async () => (await searchOlderRef?.current?.()) ?? 'none' : undefined}
                            />
                        )}
                        {appChatHeader ? (
                            <ClButton icon variant="ghost" onClick={appChatHeader.close} tooltip={i18n.t('Close this chat')} ariaLabel={i18n.t('Close this chat')}>
                                <X className="w-5 h-5" />
                            </ClButton>
                        ) : rightPanelToggle && (
                            <PanelToggleButton open={rightPanelToggle.open} onToggle={rightPanelToggle.onToggle} />
                        )}
                    </>) : (
                    /* 3-dot More menu — items built fresh on each open so all
                        the context-aware state (friendStatus, isMuted, pin counts,
                        sentFriendRequests) is current. The menu portals to body via
                        useContextMenu, so it's never clipped by the chat-pane's
                        overflow-hidden ancestors. */
                    <ClButton
                        icon
                        variant="ghost"
                        active={moreMenu.isOpen}
                        onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                            const otherId = activeChat.type === 'dm' ? activeChat.other_user_id : null;
                            const items: import('./primitives/ContextMenu').ContextMenuItem[] = [];

                            // Pinned Messages — in header menu for DMs/groups
                            items.push({
                                icon: <Pin />,
                                label: i18n.t('Pinned Messages'),
                                accessory: pinnedMsgIds.length > 0 ? `${pinnedMsgIds.length}` : undefined,
                                onSelect: () => {
                                    if (activeCall) onOpenPinnedCallOverlay();
                                    else onTogglePinnedSidebar();
                                },
                            });
                            items.push({ divider: true });

                            if (activeChat.type === 'group') {
                                items.push({ icon: <Settings />, label: i18n.t('Manage Group'), onSelect: () => setGroupSettingsOpen(true) });
                                items.push({
                                    icon: notifPref === 'none' ? <BellOff /> : notifPref === 'mentions' ? <BellDot /> : <Bell />,
                                    label: i18n.t('Notifications'),
                                    onSelect: () => {},
                                    submenu: [
                                        { icon: <Bell />, label: i18n.t('All Messages'), checked: notifPref === 'all', onSelect: () => { onSetNotifMode?.('all'); } },
                                        { icon: <BellDot />, label: i18n.t('@Mentions Only'), checked: notifPref === 'mentions', onSelect: () => { onSetNotifMode?.('mentions'); } },
                                        // Timed mute, shared with channels and the phones (utils/muteSync.ts).
                                        ...buildMuteItems(chatMute, activeChat.id, activeChat.type === 'group' ? 'Group' : 'Conversation'),
                                    ],
                                });
                                items.push({ divider: true });
                                items.push({
                                    icon: <LogOut />, label: i18n.t('Leave Group'), danger: true,
                                    onSelect: () => onCloseChatRequest?.(),
                                });
                            } else if (botDm) {
                                items.push(botDm.blocked
                                    ? { icon: <Ban />, label: i18n.t('Unblock'), onSelect: () => { void setAppDmBlocked(botDm.appId, false); } }
                                    : {
                                        icon: <Ban />, label: i18n.t('Block'), danger: true,
                                        onSelect: () => setFriendAction({ kind: 'block', userId: botDm.botUserId, username: botDm.name, onConfirm: async () => { await setAppDmBlocked(botDm.appId, true); } }),
                                    });
                                if (onReport) items.push({ icon: <Flag />, label: i18n.t('Report bot'), danger: true, onSelect: () => onReport(botDm.botUserId, botDm.name) });
                                items.push({ divider: true });
                                items.push(copyUserIdItem(botDm.botUserId, (message) => toast.push({ kind: 'error', message })));
                                items.push({ icon: <X />, label: i18n.t('Close DM'), onSelect: () => onCloseChatRequest?.() });
                            } else if (isSelfChat) {
                                // Your own chat: no profile / friend / block / report / group-add /
                                // notification entries — only pins (above) and closing it.
                                if (user?.user_id) items.push(copyUserIdItem(user.user_id, (message) => toast.push({ kind: 'error', message })));
                                items.push({
                                    icon: <X />, label: i18n.t('Close DM'),
                                    onSelect: () => onCloseChatRequest?.(),
                                });
                            } else {
                                // DM — branches by friend status
                                if (friendStatus === 'accepted') {
                                    items.push({
                                        icon: <User />, label: i18n.t('View Profile'),
                                        onSelect: () => {
                                            if (otherId) {
                                                if (openProfileCtx) openProfileCtx(otherId, { x: e.clientX, y: e.clientY });
                                                else onOpenProfile?.(otherId);
                                            }
                                        },
                                    });
                                    items.push({ icon: <Users />, label: i18n.t('Add to Group Chat'), onSelect: () => onAddToGroup?.() });
                                    items.push({ divider: true });
                                    items.push({
                                        icon: <UserMinus />, label: i18n.t('Remove Friend'),
                                        onSelect: () => {
                                            if (!otherId) return;
                                            setFriendAction({
                                                kind: 'unfriend', userId: otherId, username: activeChat.title || '',
                                                onConfirm: async () => {
                                                    try {
                                                        await axios.delete(apiUrl`/friends/${otherId}`, { headers: { Authorization: `Bearer ${token}` } });
                                                        setIsFriend(false);
                                                        setFriendStatus('none');
                                                    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
                                                    } catch (err: any) { toast.push({ kind: 'error', title: i18n.t('Remove Failed'), message: err?.response?.data?.message || i18n.t('Failed to remove friend.') }); }
                                                },
                                            });
                                        },
                                    });
                                } else if (friendStatus === 'blocked') {
                                    items.push({
                                        icon: <Ban />, label: i18n.t('Unblock'),
                                        onSelect: async () => {
                                            if (!otherId) return;
                                            try {
                                                await axios.post(`${API_BASE}/friends/unblock`, { target_id: otherId }, { headers: { Authorization: `Bearer ${token}` } });
                                                setFriendStatus('none');
                                            } catch { toast.push({ kind: 'error', title: i18n.t('Unblock Failed'), message: i18n.t('Failed to unblock') }); }
                                        },
                                    });
                                    if (otherId && sentFriendRequests.has(otherId)) {
                                        items.push({ icon: <User />, label: i18n.t('Pending…'), disabled: true, onSelect: () => {} });
                                    } else {
                                        items.push({
                                            icon: <UserPlus />, label: i18n.t('Add Friend'),
                                            onSelect: async () => {
                                                if (!otherId) return;
                                                try {
                                                    await axios.post(`${API_BASE}/friends/unblock`, { target_id: otherId }, { headers: { Authorization: `Bearer ${token}` } });
                                                    await sendFriendRequestToUser(otherId, token!);
                                                    nudges.notify({ kind: 'friend_request_sent' });
                                                    setSentFriendRequests(prev => new Set(prev).add(otherId));
                                                    setFriendStatus('pending');
                                                } catch (e) { toast.push({ kind: 'error', title: i18n.t('Friend request failed'), message: friendRequestErrorText(e) || i18n.t('Could not send friend request.') }); }
                                            },
                                        });
                                    }
                                } else if (friendStatus === 'pending' || (otherId && sentFriendRequests.has(otherId))) {
                                    items.push({ icon: <User />, label: i18n.t('Pending…'), disabled: true, onSelect: () => {} });
                                } else {
                                    items.push({
                                        icon: <UserPlus />, label: i18n.t('Add Friend'),
                                        onSelect: async () => {
                                            if (!otherId) return;
                                            try {
                                                await sendFriendRequestToUser(otherId, token!);
                                                nudges.notify({ kind: 'friend_request_sent' });
                                                setSentFriendRequests(prev => new Set(prev).add(otherId));
                                                setFriendStatus('pending');
                                            } catch (e) { toast.push({ kind: 'error', title: i18n.t('Friend request failed'), message: friendRequestErrorText(e) || i18n.t('Could not send friend request.') }); }
                                        },
                                    });
                                }

                                if (friendStatus !== 'blocked') {
                                    items.push({
                                        icon: <Ban />, label: i18n.t('Block'), danger: true,
                                        onSelect: () => {
                                            if (!otherId) return;
                                            setFriendAction({
                                                kind: 'block', userId: otherId, username: activeChat.title || '',
                                                onConfirm: async () => {
                                                    try {
                                                        await axios.post(`${API_BASE}/friends/block`, { target_id: otherId }, { headers: { Authorization: `Bearer ${token}` } });
                                                        setIsFriend(false);
                                                        setFriendStatus('blocked');
                                                    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
                                                    } catch (err: any) { toast.push({ kind: 'error', title: i18n.t('Block Failed'), message: err?.response?.data?.message || i18n.t('Failed to block user.') }); }
                                                },
                                            });
                                        },
                                    });
                                }

                                // Report — independent of block status (you can still
                                // report someone you've already blocked) and independent
                                // of friend status. This is the DM's own "..." menu, not
                                // a specific message, so there's no snippet to attach —
                                // same as every other user-level (not message-level)
                                // report entry point in the app.
                                if (onReport && otherId) {
                                    items.push({
                                        icon: <Flag />, label: i18n.t('Report User'), danger: true,
                                        onSelect: () => onReport(otherId, activeChat.title || 'this user'),
                                    });
                                }

                                items.push({
                                    icon: notifPref === 'none' ? <BellOff /> : notifPref === 'mentions' ? <BellDot /> : <Bell />,
                                    label: i18n.t('Notifications'),
                                    onSelect: () => {},
                                    submenu: [
                                        { icon: <Bell />, label: i18n.t('All Messages'), checked: notifPref === 'all', onSelect: () => { onSetNotifMode?.('all'); } },
                                        { icon: <BellDot />, label: i18n.t('@Mentions Only'), checked: notifPref === 'mentions', onSelect: () => { onSetNotifMode?.('mentions'); } },
                                        // Timed mute, shared with channels and the phones (utils/muteSync.ts).
                                        ...buildMuteItems(chatMute, activeChat.id, activeChat.type === 'group' ? 'Group' : 'Conversation'),
                                    ],
                                });
                                if (otherId) items.push(copyUserIdItem(otherId, (message) => toast.push({ kind: 'error', message })));
                                items.push({ divider: true });
                                items.push({
                                    icon: <X />, label: i18n.t('Close DM'),
                                    onSelect: () => onCloseChatRequest?.(),
                                });
                            }

                            moreMenu.open(e, items, activeChat.title);
                        }}
                        tooltip={i18n.t('More options')}
                    >
                        <MoreVertical className="w-5 h-5" />
                    </ClButton>
                    )}
                </div>
            </div>
            {/* Lockdown (SafetyHost publishes it): moderators get the red bar with Moderation + End lockdown. Members are told once (owner's
                UX round 2026-12-02, mark 29): when the bar in the message box's place says it, nothing shows up here. */}
            {isServerChannel && modLockdown && rulesServerId && (
                <LockdownStrip serverId={rulesServerId} serverName={rulesServerName} until={modLockdown.until}
                    saidBelow={earlyComposerState.kind === 'lockdown' || earlyComposerState.kind === 'paused'} />
            )}

            {/* Portal target for the More menu — rendered at the end so it
                doesn't get clipped by chat-pane overflow. */}
            {moreMenu.menu}

            {/* Channel topic full-text popup — only ever shown when activeChannel
                is set and the topic is non-empty (the trigger button is gated
                the same way). */}
            {showTopicDialog && activeChannel && activeChannel.topic && (
                <ChannelTopicDialog
                    channelName={activeChannel.name}
                    topic={activeChannel.topic}
                    iconEmoji={activeChannel.icon_emoji}
                    iconName={activeChannel.icon_name}
                    onClose={() => setShowTopicDialog(false)}
                />
            )}

            {/* Incoming Call Banner removed - Handled globally in Dashboard */}

            {/* C2: identity-key-change warning (warn-but-show). Surfaced when a DM
                contact's pinned identity key changed since first-seen.
                Compact pill + hover/focus tooltip — see UnverifiedDeviceBanner
                for why this isn't the paragraph-sized version it used to be. */}
            {activeChat?.type === 'dm' && activeChat?.other_user_id && keyChangedSenders?.has(activeChat.other_user_id) && (() => {
                // F1: the verdict decides the wording. 'unattributed' and
                // 'unrecognized_verified' are NOT "they probably reinstalled" —
                // they are the shapes a sender-identity forgery actually takes,
                // and the copy must not talk the user out of noticing.
                const verdict: SenderVerdict = senderWarnings[activeChat.other_user_id!] ?? 'key_changed';
                const name = activeChat.title || 'This contact';
                return (
                    <UnverifiedDeviceBanner
                        verdict={verdict}
                        displayName={name}
                        onVerify={() => setSafetyModalOpen(true)}
                    />
                );
            })()}

            {activeChannel && <ChannelInfoStrip serverId={activeChannel.server_id} channelId={activeChannel.channel_id} token={token} myUserId={user?.user_id ?? null} messages={messages} perms={channelPermissions} />}
            {activeChannel && <ChannelRoleMenus serverId={activeChannel.server_id} channelId={activeChannel.channel_id} token={token} />}

            {/* Messages Scroll Area — wrapped so the key-wait layer can sit over
                exactly the feed (header and composer stay usable). */}
            <div className="relative flex-1 min-h-0 flex flex-col min-w-0">
            <div
                ref={feedRef}
                data-chat-feed=""
                onClick={onFeedClickWhileSearching}
                title={chatSearch.trim() && onClearChatSearch ? i18n.t('Click a result to jump to it in the conversation') : undefined}
                onScroll={() => {
                    const el = feedRef.current;
                    // Every scrollTop this component sets is recorded in
                    // lastKnownScrollTopRef, so an event that lands exactly there is
                    // the echo of our own write (a reader's scroll always moves it).
                    const programmatic = !!el && Math.abs(el.scrollTop - lastKnownScrollTopRef.current) < 1;
                    // Sync lastKnownScrollTopRef on every scroll so the layout effect
                    // comparison stays accurate between React commit phases.
                    if (el) {
                        if (el.scrollTop !== lastKnownScrollTopRef.current) {
                            lastScrollDirRef.current = el.scrollTop < lastKnownScrollTopRef.current ? 'up' : 'down';
                        }
                        lastKnownScrollTopRef.current = el.scrollTop;
                        // The reader moved: a gap fill in flight holds the row
                        // they are looking at NOW, not where it was at the start.
                        const anchor = fillAnchorRef.current;
                        const row = anchor ? findMsgRow(anchor.msgId) : null;
                        if (anchor && row) anchor.top = row.getBoundingClientRect().top - el.getBoundingClientRect().top;
                    }
                    if (!programmatic) lastReaderScrollAtRef.current = feedNow();
                    checkBottom(programmatic);
                    maintainFeedWindow();
                    scheduleWarm();
                    if (el && el.scrollTop < 80 && !chatSearch.trim() && Date.now() >= jumpScrollUntilRef.current) {
                        if (pagination.hasMore) {
                            preservedScrollHeightRef.current = el.scrollHeight;
                            pagination.loadMore();
                        } else if (topGap) {
                            // Also driven by the gap row's IntersectionObserver;
                            // fillGap ignores a second call while one is running.
                            void fillGap(topGap, 'auto');
                        }
                    }
                }}
                className="flex-1 overflow-y-auto overflow-x-hidden pl-6 pr-2 py-5 flex flex-col min-w-0"
                // Disable Chromium scroll anchoring: it auto-adjusts scrollTop the
                // instant a row is inserted, which steals the distance our slide-up
                // animation needs (start would already equal the new bottom).
                style={{ overflowAnchor: 'none' }}
            >
                {/* Pagination: "load earlier" indicator at the top of the feed */}
                {pagination.hasMore && !chatSearch.trim() && !keyWait.holdList && (
                    <ClButton
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                            const el = feedRef.current;
                            if (el) preservedScrollHeightRef.current = el.scrollHeight;
                            pagination.loadMore();
                        }}
                        style={{ alignSelf: 'center', marginBottom: 12, fontSize: 11, borderRadius: 999, padding: '6px 12px' }}
                    >
                        {i18n.t('Load earlier messages ({count} older)', { count: messages.length - pagination.visibleCount })}</ClButton>
                )}

                {/* Local window exhausted and the server has nothing older: the
                    start of the channel. (Older server history, when there is
                    some, is the gap row rendered above the first message.) */}
                {isServerChannel && historyStart && !pagination.hasMore && !chatSearch.trim() && messages.length > 0 && !keyWait.holdList && (
                    <div className="text-center text-[11px] select-none" style={{ color: 'var(--cl-faint)', margin: '4px 0 14px' }}>
                        {(activeChannel?.kind === 'app' ? i18n.t('This is the beginning of the {app} chat.', { app: activeChannel.name }) : activeChannel?.name ? i18n.t('This is the beginning of #{activeChannelName}.', { activeChannelName: activeChannel.name }) : i18n.t('This is the beginning of this channel.'))}</div>
                )}

                {/* Search runs over the messages loaded on this device (they are
                    end-to-end encrypted; the server cannot search them). Offer
                    to pull in the next older page while a search is open. */}
                {searchHidden > 0 && (
                    <div className="flex items-center justify-center gap-2 select-none" style={{ margin: '0 0 12px' }}>
                        <span className="text-[11px]" style={{ color: 'var(--cl-faint)' }}>
                            {i18n.t('Showing the newest {shown} of {total} matches.', { shown: searchLimit, total: searchMatches?.length ?? 0 })}
                        </span>
                        <ClButton variant="ghost" size="sm" onClick={() => setSearchLimit(n => n + SEARCH_PAGE)} style={{ fontSize: 11, borderRadius: 999, padding: '6px 12px' }}>
                            {i18n.t('Show more')}</ClButton>
                    </div>
                )}
                {isServerChannel && chatSearch.trim() && !keyWait.holdList && (
                    <div className="flex items-center justify-center gap-2 select-none" style={{ margin: '0 0 12px' }}>
                        <span className="text-[11px]" style={{ color: 'var(--cl-faint)' }}>
                            {(historyStart && historyGaps.length === 0 ? i18n.t('Searched the whole channel.') : i18n.t('Searching loaded messages only.'))}
                        </span>
                        {olderHistoryGap && (
                            <ClButton
                                variant="ghost"
                                size="sm"
                                loading={fillingGapKey === olderHistoryGap.key}
                                onClick={() => { void fillGap(olderHistoryGap, 'click'); }}
                                style={{ fontSize: 11, borderRadius: 999, padding: '6px 12px' }}
                            >
                                {i18n.t('Search older messages')}</ClButton>
                        )}
                    </div>
                )}

                {/* No permanent will-change here: see revealNewMessage. A will-change:
                    transform layer loses ClearType/subpixel text, which made every
                    message read soft next to Discord. */}
                <div ref={contentRef} className="flex flex-col flex-1">
                {/* Messages already in hand ALWAYS win over the loading gate, even
                    while membersFetching/chatLoading/messagesFetching is still true.
                    This pane remounts on every conversation switch (keyed by
                    activeChat.id / activeChannel.channel_id in Dashboard), which
                    resets chatLoading's "first fetch" ref — so revisiting an
                    already-loaded, already-cached conversation re-ran the
                    device/username fetch and re-armed this loading gate every
                    single time, hiding the already-rendered message list behind
                    the spinner for its duration and back again: the reported
                    "messages, then nothing, then back" flash. The lazy
                    username/avatar resolver effect elsewhere in this file already
                    patches in any names that arrive after this paint, so there's
                    no correctness reason to hide content we already have just
                    because a supplementary fetch hasn't resolved yet. */}
                {keyWait.holdList ? null : messages.length === 0 && !hasPrivateRows ? (
                    (membersFetching || chatLoading || messagesFetching) ? (
                        <div className="flex-1 flex items-center justify-center">
                            <div className="w-5 h-5 border-2 border-white/20 border-t-primary rounded-full animate-spin" />
                        </div>
                    ) : (
                        // The app's highest-traffic empty surface — every brand-new
                        // DM and every fresh channel lands here. It used to be a
                        // grey padlock over "Messages are end-to-end encrypted.";
                        // the fact moves into the subline and the mascot carries
                        // the moment. No CTA: the composer is directly below and
                        // already focused, so a button would be a second route to
                        // one keystroke away.
                        <div className="flex-1 flex items-center justify-center">
                            <MascotEmpty size={56} {...(isServerChannel && activeChannel && !composerReplaced && channelPermissions !== undefined && !(channelPermissions & Permissions.SEND_MESSAGES)
                                // A read-only channel (#rules, #announcements, a role picker): "First message sets the tone" invited a newcomer to
                                // post where they cannot, right above "You can't send messages here".
                                ? { title: activeChannel.kind === 'app' ? i18n.t('No messages yet') : i18n.t('Nothing posted in #{activeChannelName} yet', { activeChannelName: activeChannel.name }), sub: i18n.t('Only staff can post in this channel.') }
                                : emptyChatCopy)} />
                        </div>
                    )
                ) : (
                    // mt-auto sticks a short message list to the BOTTOM (just above the
                    // composer) so a near-empty chat doesn't cling to the top with a big
                    // gap. When the list overflows, the auto margin collapses to 0 and
                    // normal scrolling resumes — unlike justify-end, this never clips the
                    // top out of scroll reach.
                    <div className={keyWait.handoff ? 'flex flex-col mt-auto ckw-list-in' : 'flex flex-col mt-auto'}>
                    {/* ── Read receipt "Seen" indicator pre-computation ─────────
                        Only shown in DMs. Find the other user's last read timestamp,
                        then walk back from the end to find the last sent (isMe) message
                        whose send time falls at or before that timestamp. */}
                    {(() => {
                        const otherUserReadAt: number | undefined = convType === 'dm' && readReceipts
                            ? Object.entries(readReceipts).find(([uid]) => uid !== user?.user_id)?.[1]
                            : undefined;
                        const lastSeenMsgIndex: number = otherUserReadAt !== undefined
                            ? (() => {
                                for (let i = displayMessages.length - 1; i >= 0; i--) {
                                    const m = displayMessages[i];
                                    const isMineCheck = m.sender_user_id
                                        ? m.sender_user_id === user?.user_id
                                        : myDeviceIds.has(m.sender_device_id);
                                    if (!isMineCheck) continue;
                                    const mTs = typeof m.timestamp === 'number'
                                        ? m.timestamp
                                        : Date.parse(m.timestamp || '');
                                    if (Number.isFinite(mTs) && mTs <= otherUserReadAt) return i;
                                }
                                return -1;
                            })()
                            : -1;

                        // ── Decide which messages get the entrance animation ──────
                        // First populated render: seed the seen-set, animate nothing
                        // (no cascade on chat open). Afterwards, a not-yet-seen message
                        // animates only if it's at/after the newest timestamp we've seen
                        // (appended live), so paginated-in older messages stay still.
                        // Rows are keyed by their stable identity (client_msg_id for
                        // this device's own sends), so confirming a send, adopting the
                        // server id and re-sorting by server time all update the SAME
                        // row — never unmount it and mount a fresh one that would play
                        // its entrance again. A row that is entering keeps entering
                        // until its onAnimationEnd calls finish(). utils/messageEntrance.ts.
                        const rowKeys = assignRowKeys(displayMessages, deviceId);
                        const enteringKeys = entrance.decide(displayMessages, rowKeys);

                        // Grouping input for each row, in one forward pass: the
                        // nearest earlier non-system message, or null when that
                        // is a call bar (same rule as `prev` inside the row).
                        const groupPrev: Array<(typeof displayMessages)[number] | null> = new Array(displayMessages.length);
                        {
                            let lastNonSystem: (typeof displayMessages)[number] | null = null;
                            for (let i = 0; i < displayMessages.length; i++) {
                                groupPrev[i] = lastNonSystem && lastNonSystem.content?.type !== 'call_key' ? lastNonSystem : null;
                                if (displayMessages[i]?.content?.type !== 'system') lastNonSystem = displayMessages[i];
                            }
                        }
                        const dayDivider = (ms: number) => {
                            const d   = new Date(ms);
                            const now = new Date();
                            const yday = new Date(now); yday.setDate(now.getDate() - 1);
                            const diffDays = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
                            // Cached formatters — see utils/messageTimeFormat.
                            const label = d.toDateString() === now.toDateString() ? i18n.t('Today')
                                : d.toDateString() === yday.toDateString() ? i18n.t('Yesterday')
                                : diffDays < 7 ? formatWeekdayShortMonthDay(d)
                                : diffDays < 365 ? formatWeekdayLongMonthDay(d)
                                : formatLongMonthDayYear(d);
                            return (
                                <div className="flex items-center gap-3 my-4 px-4 select-none">
                                    <div className="flex-1 h-px bg-white/[0.06]" />
                                    <span className="text-[11px] text-cl-faint font-medium tracking-wide whitespace-nowrap px-1">{label}</span>
                                    <div className="flex-1 h-px bg-white/[0.06]" />
                                </div>
                            );
                        };
                        // Rows only this member sees sit at their own time, not under
                        // everything sent after them (utils/apps/privatePlacement).
                        const placedPrivate = chatSearch.trim() ? new Map<number, PrivateItem[]>() : placePrivate(
                            displayMessages.map((m) => ({
                                ms: displayTimeMs(m),
                                visible: keyRuns.get(m.id) !== 0 && !CONTROL_TYPES.has(m.content?.type ?? ''),
                                sending: m.send_state === 'sending',
                            })),
                            privateItems,
                        );
                        const placedIds = new Set([...placedPrivate.values()].flat().map((i) => i.id));
                        const rowEls = displayMessages.map((msg, index) => {
                        // Inside a collapsed run of key pills: the run's first
                        // row stands for it (keyRuns above).
                        const keyRun = keyRuns.get(msg.id);
                        if (keyRun === 0) return null;
                        const rowKey = rowKeys[index];
                        const entering = enteringKeys.has(rowKey);
                        // Own just-sent big-room @everyone/@here: lands with an impact
                        // (only as its entrance, so only on its first render).
                        const impacting = impactSlot.isImpacting(rowKey, entering);
                        const replyToId = msg.content?.reply_to_id;
                        // The quoted message, found by index (was two scans of
                        // the whole conversation per reply row per render).
                        const replyTarget = replyToId
                            ? (replyLookup.byId.get(replyToId) || replyLookup.byClientId.get(replyToId))
                            : undefined;
                        // Cross-channel reply (utils/crossChannelReply.ts): where its original lives, as the
                        // server told THIS reader, and how far this device got resolving it.
                        const replySrc = replyToId && isServerChannel ? replySourceOf(msg, channelId) : SAME_CHANNEL_REPLY;
                        const crossLook = replySrc.kind === 'cross' && crossReplies ? crossReplies.lookup(replySrc.channelId, replyToId) : null;
                        const crossSrcChannel = replySrc.kind === 'cross' ? (serverChannels ?? []).find(c => c.channel_id === replySrc.channelId) ?? null : null;
                        const crossOpening = replySrc.kind === 'cross' && !!crossReplies?.opening.has(`${replySrc.channelId}:${replyToId}`);
                        const callId: string | undefined = msg.content?.type === 'call_key' ? msg.content.call_id : undefined;
                        const rowCall = callId ? callDurations[callId] : undefined;
                        const privateLastMs = placedPrivate.get(index)?.at(-1)?.at;
                        // A 'sending' row waiting on an upload that is still moving is not stuck: no red "!" yet.
                        const undelivered = isUndelivered(msg) && !(msg.send_state === 'sending' && uploadHoldsLane(laneKeyHere));
                        // This message's pending / failed reactions: the array's
                        // identity changes only when one of THEM does.
                        const pendingRx = reactionStore.forMessage(reactionConvKey, msg.id);
                        // Bots' reactions on this message (same object until one changes).
                        const botRx = isServerChannel && channelId ? botReactionsFor(channelId, msg.id) : null;
                        const rowDeps = [
                            ...rowGlobals, msg, index > 0 ? displayMessages[index - 1] : null, groupPrev[index], undelivered, pendingRx, botRx,
                            index === lastSeenMsgIndex, entering,
                            hoveredMsgId === msg.id, highlightedMsgId === msg.id,
                            showEmojiPicker === msg.id ? (reactionPickerAnchor ?? 'open') : null,
                            objectUrls[msg.id], decryptErrors[msg.id], decryptingIds[msg.id], manualDecryptIds.has(msg.id),
                            replyTarget, rowCall, keyRun,
                            replySrc.kind, crossLook?.status, crossLook?.target, crossSrcChannel, crossOpening,
                            settledSafetyCards.has(msg.id), privateLastMs,
                            // This message's own saved / pinned / personal-save state.
                            rowSaveKey(rowSaveIndex, msg.id, msg.content?.type === 'attachment' ? msg.content.attachment_id : undefined),
                            // "Hidden by this server's rules": new rules re-judge the row; "Show" re-draws this one.
                            receiverRules.stamp, receiverRules.isRevealed(msg.id),
                        ];
                        return (
                        <MemoRow key={rowKey} deps={rowDeps} render={() => {
                        // Handlers that act on state outside this row's deps →
                        // stable stand-ins (see rowLive).
                        const {
                            decryptManual, cancelDecrypt, retryDecrypt, ensureAttachmentCached,
                            requestDelete, startEdit, beginReply, handleAddReaction, handleContextMenu, jumpToMessage, handleMentionClick,
                            openAppPostMenu, openUndeliveredMenu, retrySend, discardUnsent, retryReaction,
                            onPinMessage, onUnpinMessage, onKeyChangeResolved, onServerSaveMessage, onServerUnsaveMessage,
                            onInviteJoin, handleShareSafetyCodeBack: shareSafetyCodeBack, removeLinkEmbed,
                        } = rowLive;
                        const retention = {
                            saveMessage: rowLive.saveMessage, unsaveMessage: rowLive.unsaveMessage,
                            saveAttachment: rowLive.saveAttachment, unsaveAttachment: rowLive.unsaveAttachment,
                        };
                        const onOpenProfile = onOpenProfileProp ? rowLive.onOpenProfile : undefined;
                        const onInviteCodeClick = onInviteCodeClickProp ? rowLive.onInviteCodeClick : undefined;
                        const navigateToChannel = hasNavigateToChannel ? rowLive.onNavigateToChannel : undefined;
                        const isMe = msg.sender_user_id
                            ? msg.sender_user_id === user?.user_id
                            : myDeviceIds.has(msg.sender_device_id);
                        // Confirmed reactions with this device's pending / failed
                        // ones laid over them (utils/pendingReactions.ts).
                        // Imported reactions under the live ones (verified rows only; B6.2 for reactors).
                        const rxBlock = msg.import_mark ? verifiedBlockOf(msg) : null;
                        if (rxBlock?.reactions?.length && emojiServerId) ensureReactorClaims(token, emojiServerId, msg.import_mark.import_id);
                        const rxMerged = rxBlock?.reactions?.length
                            ? mergeImportedReactions(msg.reactions, rxBlock, reactorClaimsFor(msg.import_mark.import_id))
                            : null;
                        const rxBase = rxMerged ? rxMerged.reactions : msg.reactions;
                        const rxView = applyPendingReactions(botRx ? mergeBotReactions(rxBase, botRx) : rxBase, pendingRx, reactionMineKeys, reactionSelfId);

                        // ── Imported history (plan B6.2) ───────────────────────
                        // Non-null ONLY for a row the server marked as imported whose
                        // content matches the mark. Everything else is its real sender.
                        const imported = importedAuthorView(msg, importCollisionNames);

                        // ── Shared timestamp for this message ─────────────────
                        // `msgMs` = the server time: what retention counts from.
                        // `shownMs` = what the row DISPLAYS: the original time for
                        // imported history (D17), else the same.
                        const msgMs = typeof msg.timestamp === 'number' ? msg.timestamp : Date.parse(msg.timestamp || '');
                        const shownMs = imported ? displayTimeMs(msg) : msgMs;
                        // Hover time for the centred system / call pills (utils/systemRowTime),
                        // owner 2026-11-18. Shown INSIDE the pill on row hover or keyboard focus
                        // ("Mara joined · Today at 3:42 PM"), so it can never be clipped at the
                        // narrowest chat pane the way a label beside the pill would. The pill's
                        // title carries the full date.
                        // Only system lines and call bars show it (the branches below): a full date+time format per
                        // ordinary row was ~5 % of a history page's mount at 4x CPU.
                        const sysTime = msg.content?.type === 'system' || msg.content?.type === 'call_key' ? systemRowTime(msgMs) : null;
                        const SysTimeLabel = sysTime ? (
                            <span
                                data-system-row-time
                                className="hidden group-hover:inline group-focus-within:inline group-focus:inline whitespace-nowrap tabular-nums opacity-70"
                            >
                                · {sysTime.label}
                            </span>
                        ) : null;

                        // ── Date divider helpers ──────────────────────────────
                        // Find the previous non-system, non-call_key message for date comparison.
                        const prevAny = index > 0 ? displayMessages[index - 1] : null;
                        const prevAnyMs = privateLastMs ?? (prevAny ? displayTimeMs(prevAny) : 0);
                        const showDateDivider = Number.isFinite(shownMs) && (
                            (index === 0 && privateLastMs === undefined) ||
                            !Number.isFinite(prevAnyMs) ||
                            new Date(shownMs).toDateString() !== new Date(prevAnyMs).toDateString()
                        );
                        const DateDivider = showDateDivider ? dayDivider(shownMs) : null;

                        // The confirmed + pending reaction chips under a row. Member-event
                        // system rows ("X joined the server.") never get these.
                        const reactionChips = () => (
                            rxView.reactions && Object.keys(rxView.reactions).length > 0 && (
                                        <div className="flex flex-wrap gap-1.5 mt-1.5">
                                            {Object.entries(rxView.reactions).map(([emoji, deviceIds]) => {
                                                const ids = Array.isArray(deviceIds) ? deviceIds as string[] : [];
                                                const count = ids.length;
                                                // In server channels reactions are keyed by user_id;
                                                // in DMs/groups they may be device_id.  Check both.
                                                const hasMine = isMyReaction(ids, user?.user_id, myDeviceIds);
                                                const rxFailure = rxView.failures[emoji];
                                                // For server channels: gate by ADD_REACTIONS perm.
                                                // For DMs/groups: gate by friendship/group membership.
                                                const canReact = isServerChannel
                                                    ? canReactServer
                                                    : (isFriend || activeChat?.type === 'group');
                                                const reactorBots: boolean[] = ids.map(id => !!botRx?.[emoji]?.includes(id));
                                                const reactorNames: string[] = ids.map((id, i) => {
                                                    // A bot: its app's name (with the BOT tag in the list), never "app".
                                                    if (reactorBots[i]) return botReactorName(id) ?? userIdToUsername[id] ?? i18n.t('Bot');
                                                    if (rxMerged && rxMerged.names[id] !== undefined) {
                                                        const claimant = rxMerged.claimed[id];
                                                        if (claimant) return claimant === user?.user_id ? (user?.username ?? 'You') : (userIdToUsername[claimant] ?? rxMerged.names[id]);
                                                        return rxMerged.names[id];
                                                    }
                                                    if (id === user?.user_id || myDeviceIds.has(id)) return user?.username ?? 'You';
                                                    // Prefer user-id map (server channels), fall back to device-id map (DMs).
                                                    // Final fallback is "Unknown" — never the raw id.
                                                    return userIdToUsername[id] ?? deviceToUsername[id] ?? 'Unknown';
                                                });
                                                return count > 0 && (
                                                    <ReactionPill
                                                        key={emoji}
                                                        emoji={emoji}
                                                        animKey={`${msg.id}:${emoji}`}
                                                        msgId={msg.id}
                                                        count={count}
                                                        hasMine={hasMine}
                                                        canReact={canReact}
                                                        resolveEmoji={resolveEmoji}
                                                        token={token}
                                                        emojisLoading={serverEmojisLoading}
                                                        noServerContext={noServerEmojiContext}
                                                        failure={rxFailure ? {
                                                            kind: rxFailure.kind,
                                                            reason: rxFailure.reason,
                                                            onRetry: () => retryReaction(rxFailure.key, msg.id, emoji),
                                                            onDiscard: () => reactionStore.discard(rxFailure.key),
                                                        } : null}
                                                        onClick={() => {
                                                            // Always dismiss tooltip on click — if this was the last
                                                            // reaction the button disappears and onMouseLeave never fires.
                                                            if (reactionHoverTimer.current) clearTimeout(reactionHoverTimer.current);
                                                            setReactionTooltip(null);
                                                            // handleAddReaction marks the key itself, so every
                                                            // entry point (pill, picker, context menu) behaves the
                                                            // same — nothing to do here beyond dispatching.
                                                            if (canReact) handleAddReaction(msg.id, emoji);
                                                        }}
                                                        onHoverStart={(rect) => {
                                                            reactionHoverTimer.current = setTimeout(() => {
                                                                setReactionTooltip({ emoji, names: reactorNames, bots: reactorBots, rect });
                                                            }, 400);
                                                        }}
                                                        onHoverEnd={() => {
                                                            if (reactionHoverTimer.current) clearTimeout(reactionHoverTimer.current);
                                                            setReactionTooltip(null);
                                                        }}
                                                        onContextMenuShow={(rect) => {
                                                            setReactionTooltip({ emoji, names: reactorNames, bots: reactorBots, rect });
                                                        }}
                                                    />
                                                );
                                            })}
                                        </div>
                                    )
                        );

                        // ── System messages: event bar ────────────────────────
                        // Two variants of `type: 'system'`:
                        //   1. Plain text events (joined/left/kicked) — rendered as
                        //      the usual divider pill with the supplied text.
                        //   2. `kind: 'encrypted'` placeholder, set by Dashboard's
                        //      catch handler when channel-message decryption fails
                        //      (typically because the Sender Key for the message's
                        //      epoch hasn't been distributed to this device yet).
                        //      Previously fell into the same render branch but with
                        //      no text, producing the "lines with nothing in them"
                        //      bug: just the divider rules and an empty pill.
                        // Bot platform T8: a bot / webhook post. Drawn by AppMessageRow from the apps store (opened + verified in main).
                        if (isAppRowContent(msg.content)) {
                            return (
                                <React.Fragment key={rowKey}>
                                    {DateDivider}
                                    <AppMessageRow
                                        channelId={msg.content.raw.channel_id}
                                        rowId={msg.id}
                                        onContextMenu={(e) => openAppPostMenu(e, (msg.content as AppRowContent).raw.channel_id, msg.id)}
                                        hiddenByRule={(p) => receiverRules.isHidden({ id: msg.id, from_app: true, sender_user_id: p.botUserId, timestamp: p.createdAt, content: { type: 'text', text: p.text } })}
                                        onShowHidden={() => receiverRules.reveal(msg.id)}
                                        serverId={activeChannel?.server_id ?? null}
                                        cardCtx={cardCtx}
                                        names={appTextNames}
                                        timeLabel={(ms) => {
                                            const d = new Date(ms);
                                            return d.toDateString() === new Date().toDateString() ? i18n.t('Today at {time}', { time: formatHourMinute(d) }) : `${formatNumericDate(d)} ${formatHourMinute(d)}`;
                                        }}
                                        // Reported as the bot account with the shown text, AND to this server's moderators (bot gap 12: the
                                        // message ref carries the row id, so they can find and remove the post). Proof (franking) for bot
                                        // posts is not attached yet: the opened body's kf stays inside the apps store.
                                        onReport={onReport && msg.content.raw.app ? (r) => {
                                            if (!r.botUserId) return;
                                            const raw = (msg.content as AppRowContent).raw;
                                            onReport(r.botUserId, r.appName, r.snippet, {
                                                sender_user_id: r.botUserId,
                                                ...(activeChannel && /^[0-9a-f-]{36}$/i.test(r.messageId) ? {
                                                    id: r.messageId, channelId: raw.channel_id, serverId: activeChannel.server_id,
                                                    serverName: servers.find(sv => sv.server_id === activeChannel.server_id)?.name ?? null,
                                                } : {}),
                                            });
                                        } : undefined}
                                        // Bot gap 12: a moderator removes a bot or webhook post with the ordinary delete marker; the server
                                        // empties the row and tells every member (channel:app_message_delete), phones included.
                                        onDelete={isServerChannel && canDeleteMessage({ canCompose: canComposeInThisChat, isOwnMessage: false, canManageMessages })
                                            ? (a) => requestDelete(msg, { entryPoint: a.keyboard ? 'msgbar-keyboard' : 'msgbar-mouse', shiftKey: a.shiftKey }, false)
                                            : undefined}
                                        // Reactions (contract 9.5.b): members react like on any message; on a bot's own post
                                        // the reaction is also handed to that bot (sendReactionFor).
                                        reactions={reactionChips() || null}
                                        onReact={canReactServer ? (el) => { setShowEmojiPicker(msg.id); setReactionPickerAnchor(el); } : undefined}
                                    />
                                    {showEmojiPicker === msg.id && reactionPickerAnchor && (
                                        <EmojiPickerPopover
                                            anchorEl={reactionPickerAnchor}
                                            customEmojis={serverEmojis}
                                            serverContext={!!emojiServerId}
                                            token={token}
                                            onEmojiSelect={(emoji) => {
                                                const key = emojiSelectionToToken(emoji);
                                                if (key) handleAddReaction(msg.id, key);
                                                setShowEmojiPicker(null);
                                                setReactionPickerAnchor(null);
                                            }}
                                            onClose={() => { pickerJustClosedRef.current = true; setShowEmojiPicker(null); setReactionPickerAnchor(null); }}
                                        />
                                    )}
                                </React.Fragment>
                            );
                        }
                        if (msg.content?.type === 'system') {
                            // Member joined / left / kicked / banned: a persisted history
                            // row (utils/systemMessages.ts). The server stores ids only and
                            // attaches who they are when it serves the row; the text is built
                            // HERE (memberEventName): a deleted account reads "Deleted user".
                            // Replies and edits are refused (by the server too); a moderator
                            // with MANAGE_MESSAGES can delete the line.
                            if (isMemberEventContent(msg.content)) {
                                const ev = msg.content;
                                // Join / leave: a welcome card with the member's avatar and one of a
                                // large pool of lines, picked by the row id (components/MemberWelcomeRow,
                                // utils/welcomeLines). Who it is: the current member list first (a
                                // rename shows through), then the identity the server sent with the
                                // row (someone who has since LEFT), then "Deleted user" / "A former member".
                                if (ev.event === 'member_join' || ev.event === 'member_leave') {
                                    const uid = ev.subject_user_id;
                                    const person = ev.subject ?? null;
                                    const welcomeName = memberEventName(ev, 'subject', id => userIdToUsername[id]);
                                    return (
                                        <React.Fragment key={rowKey}>
                                            {DateDivider}
                                            <div
                                                id={`msg-${msg.id}`}
                                                data-system-row="member-event"
                                                className="group my-1.5 pl-3 pr-4"
                                                tabIndex={-1}
                                                aria-label={`${welcomeLineText(String(msg.id), ev.event === 'member_join' ? 'join' : 'leave', welcomeName, !uid)}${sysTime ? `, ${sysTime.label}` : ''}`}
                                                // Owner, 2026-11-08: delete is on right-click only.
                                                onContextMenu={(e) => openMemberEventMenu(e, msg)}
                                            >
                                                <MemberWelcomeRow
                                                    rowId={String(msg.id)}
                                                    kind={ev.event === 'member_join' ? 'join' : 'leave'}
                                                    userId={uid}
                                                    name={welcomeName}
                                                    avatarId={(uid && userIdToAvatar[uid]) || person?.avatar_url || null}
                                                    token={token}
                                                    timeLabel={sysTime?.label ?? null}
                                                    timeTitle={sysTime?.full}
                                                    onOpenProfile={uid && (openProfileCtx || onOpenProfile)
                                                        ? (anchor) => { if (openProfileCtx) openProfileCtx(uid, anchor, serverProfileCtx); else onOpenProfile!(uid); }
                                                        : undefined}
                                                    bypassFriendGate={isServerChannel}
                                                />
                                            </div>
                                        </React.Fragment>
                                    );
                                }
                                if (ev.event === 'server_boost' && activeChannel && token) {
                                    const booster = memberEventName(ev, 'subject', id => userIdToUsername[id]);
                                    return (
                                        <React.Fragment key={rowKey}>
                                            {DateDivider}
                                            <div id={`msg-${msg.id}`} data-system-row="member-event" className="group my-2 px-4" tabIndex={-1}
                                                onContextMenu={(e) => openMemberEventMenu(e, msg)}>
                                                <BoostAnnouncement serverId={activeChannel.server_id} token={token} name={booster} timeLabel={sysTime?.label ?? null} />
                                            </div>
                                        </React.Fragment>
                                    );
                                }
                                const text = memberEventText(ev, id => userIdToUsername[id]);
                                const isJoin = ev.event === 'member_join';
                                const SysIcon = isJoin ? UserPlus : UserMinus;
                                // No reactions on these lines (owner, 2026-11-11; the server
                                // refuses them too). Existing reaction data is never rendered.
                                return (
                                    <React.Fragment key={rowKey}>
                                        {DateDivider}
                                        <div
                                            id={`msg-${msg.id}`}
                                            data-system-row="member-event"
                                            className="group my-2 px-4"
                                            tabIndex={-1}
                                            // Owner, 2026-11-08: delete is on right-click only
                                            // (no hover trash button). A stored line is deleted
                                            // for everyone (MANAGE_MESSAGES, server-enforced).
                                            onContextMenu={(e) => openMemberEventMenu(e, msg)}
                                        >
                                            <div className="flex items-center gap-3 select-none">
                                                <div className="flex-1 h-px bg-white/[0.05]" />
                                                <div data-member-event-pill title={sysTime?.full} className={`flex min-w-0 max-w-full items-center gap-1.5 px-3 py-1 rounded-full border cl-sys-text font-medium ${
                                                    isJoin ? 'bg-blue-500/[0.07] border-blue-500/20 text-blue-400/80'
                                                           : 'bg-white/[0.03] border-white/[0.06] text-cl-faint'
                                                }`}>
                                                    <SysIcon className="w-3 h-3 flex-shrink-0" />
                                                    <span className="min-w-0 [overflow-wrap:anywhere]">{text}{SysTimeLabel && <> {SysTimeLabel}</>}</span>
                                                </div>
                                                <div className="flex-1 h-px bg-white/[0.05]" />
                                            </div>
                                        </div>
                                    </React.Fragment>
                                );
                            }
                            // DM placeholder (Message integrity §2, utils/dmInbound.ts):
                            // an envelope arrived that this device could not decrypt
                            // or show. It is permanent — the server's copy is gone
                            // once acked — so, unlike the channel variant below, it
                            // does not promise to resolve.
                            const systemRow = msg.content as { kind?: unknown; data?: { reason?: unknown } };
                            if (systemRow.kind === UNDECRYPTABLE_KIND) {
                                return (
                                    <React.Fragment key={rowKey}>
                                        {DateDivider}
                                        <div className="flex items-center gap-3 my-2 px-4 select-none" role="note">
                                            <div className="flex-1 h-px bg-white/[0.05]" />
                                            <div className="flex items-center gap-1.5 px-3 py-1 rounded-full border border-cl-glow/20 bg-cl-glow/[0.05] text-cl-glow-text/70 cl-sys-text font-medium">
                                                <Lock className="w-3 h-3 flex-shrink-0" />
                                                <span>{placeholderText(systemRow.data?.reason)}</span>
                                            </div>
                                            <div className="flex-1 h-px bg-white/[0.05]" />
                                        </div>
                                    </React.Fragment>
                                );
                            }
                            // Encrypted-placeholder branch — render a clear lock
                            // indicator so the user understands the message exists
                            // but couldn't be decrypted. Will resolve into real
                            // content once the channel key is delivered + a re-pull
                            // happens (Ctrl+R or channel switch + back).
                            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                            if ((msg.content as any).kind === 'encrypted') {
                                return (
                                    <React.Fragment key={rowKey}>
                                        {DateDivider}
                                        <div className="flex items-center gap-3 my-2 px-4 select-none">
                                            <div className="flex-1 h-px bg-white/[0.05]" />
                                            <div className="flex items-center gap-1.5 px-3 py-1 rounded-full border border-cl-glow/20 bg-cl-glow/[0.05] text-cl-glow-text/70 cl-sys-text font-medium">
                                                <Lock className="w-3 h-3 flex-shrink-0" />
                                                {/* Says WHY (utils/channelDecryptFailure.ts): only a missing
                                                    key is "waiting"; an unverifiable sender or a key withheld
                                                    by permission says so instead. A run of waiting rows is
                                                    one row with a count (keyRuns). */}
                                                <span>{keyRun ? keyMissingRunLabel(keyRun) : placeholderLabel(placeholderReason(msg))}</span>
                                            </div>
                                            <div className="flex-1 h-px bg-white/[0.05]" />
                                        </div>
                                    </React.Fragment>
                                );
                            }

                            const sysText  = (msg.content.text as string) || '';
                            const isJoin   = /joined|added/i.test(sysText);
                            const isLeave  = /left|removed|kicked/i.test(sysText);
                            const SysIcon  = isJoin ? UserPlus : isLeave ? UserMinus : null;
                            return (
                                <React.Fragment key={rowKey}>
                                    {DateDivider}
                                    <div className="group flex items-center gap-3 my-2 px-4 select-none">
                                        <div className="flex-1 h-px bg-white/[0.05]" />
                                        <div title={sysTime?.full} className={`flex min-w-0 max-w-full items-center gap-1.5 px-3 py-1 rounded-full border cl-sys-text font-medium ${
                                            isJoin  ? 'bg-blue-500/[0.07] border-blue-500/20 text-blue-400/80' :
                                            isLeave ? 'bg-white/[0.03] border-white/[0.06] text-cl-faint' :
                                                      'bg-white/[0.03] border-white/[0.06] text-cl-faint'
                                        }`}>
                                            {SysIcon && <SysIcon className="w-3 h-3 flex-shrink-0" />}
                                            <span className="min-w-0 [overflow-wrap:anywhere]">{sysText}{SysTimeLabel && <> {SysTimeLabel}</>}</span>
                                        </div>
                                        <button
                                            type="button"
                                            aria-label={i18n.t('Remove from my view')}
                                            title={i18n.t('Remove from my view')}
                                            className="w-5 h-5 flex items-center justify-center rounded text-cl-faint opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-red-400 transition-opacity"
                                            onClick={(e) => requestDelete(msg, { entryPoint: e.detail === 0 ? 'msgbar-keyboard' : 'msgbar-mouse', shiftKey: e.shiftKey }, true)}
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                        <div className="flex-1 h-px bg-white/[0.05]" />
                                    </div>
                                </React.Fragment>
                            );
                        }

                        // ── Call messages: full-width bar ─────────────────────
                        if (msg.content?.type === 'call_key') {
                            const callId    = msg.content.call_id!;
                            const callState = callDurations[callId];
                            const active    = callState?.active ?? false;
                            const callerName = isMe ? (user?.username ?? 'You') : ((msg.sender_user_id ? userIdToUsername[msg.sender_user_id] : deviceToUsername[msg.sender_device_id]) || 'Someone');
                            return (
                                <React.Fragment key={rowKey}>
                                    {DateDivider}
                                    <div className="group flex items-center gap-3 my-2 px-4 select-none" data-system-row="call">
                                        <div className="flex-1 h-px bg-white/[0.05]" />
                                        <div title={sysTime?.full} className={`flex min-w-0 max-w-full items-center gap-2 px-3 py-1 rounded-full border cl-sys-text font-medium ${
                                            active
                                                ? 'bg-cl-ok/[0.08] border-cl-ok/20 text-cl-ok-text'
                                                : 'bg-white/[0.03] border-white/[0.06] text-cl-faint'
                                        }`}>
                                            <PhoneCall className={`w-3 h-3 flex-shrink-0 ${active ? 'text-cl-ok-text' : 'text-cl-faint'}`} />
                                            {active ? (
                                                <>
                                                    <span>{i18n.t('{callerName} started a call', { callerName })}</span>
                                                    <span className="opacity-50">·</span>
                                                    {/* Seconds since the message's timestamp. */}
                                                    <LiveCallDuration startMs={msgMs} />
                                                </>
                                            ) : callState ? (
                                                <>
                                                    <span>{i18n.t('Call ended')}</span>
                                                    <span className="opacity-50">·</span>
                                                    <span className="font-mono tabular-nums">{formatCallClock(callState.duration)}</span>
                                                </>
                                            ) : (
                                                <span className="min-w-0 [overflow-wrap:anywhere]">{i18n.t('{callerName} started a call', { callerName })}</span>
                                            )}
                                            {SysTimeLabel && <span className="min-w-0">{SysTimeLabel}</span>}
                                        </div>
                                        <div className="flex-1 h-px bg-white/[0.05]" />
                                    </div>
                                </React.Fragment>
                            );
                        }

                        // Consecutive-message grouping: if the message directly above is from the
                        // same sender within 30 minutes, hide the avatar/name/timestamp header.
                        // A system row ("X joined the server", a call starting) or the call bar is a
                        // hard visual break: the next message always shows its full header, so it
                        // never looks like a headless line under the notice (utils/messageGrouping).
                        // A private row in between is a visual break too.
                        const prev = privateLastMs === undefined ? groupPredecessor(displayMessages, index) : null;
                        const prevMs = prev ? displayTimeMs(prev) : 0;
                        // Imported authors group by their own ref: two people imported
                        // by one device are two people, and never the importer.
                        const sameSender = !!prev
                            && authorGroupKey(prev) === authorGroupKey(msg)
                            && Number.isFinite(shownMs) && Number.isFinite(prevMs)
                            && (shownMs - prevMs) >= 0
                            && (shownMs - prevMs) < 30 * 60 * 1000;
                        const showHeader = !sameSender;

                        // Save/retention state for this message (text, server_invite, or attachment).
                        const isAttachment = msg.content?.type === 'attachment';
                        const attId: string | undefined = isAttachment ? msg.content?.attachment_id : undefined;
                        // server_invite messages are treated the same as text for all retention
                        // operations (save, expiry, pin, react, delete timer display).
                        // klipy_gif counts too: the GIF is hosted on KLIPY but the MESSAGE is
                        // ours, so it saves, expires, pins and shows its countdown like text —
                        // otherwise a chat's text would age out and leave a wall of GIFs.
                        const isTextLike = isTextLikeMessageType(msg.content?.type);
                        // `saved` = effective saved state (considers per-channel retention override).
                        const saved = isAttachment
                            ? (attId ? isEffectiveAttachSaved(attId) : false)
                            : (isTextLike ? isEffectiveMsgSaved(msg.id, msg.content?.type === 'klipy_gif') : false);
                        // `showAccentBar` = only show the gutter accent for timed-retention users —
                        // users with "save forever" policy don't need the accent since everything
                        // is saved by default.
                        // Deletion time computation.
                        // `inlineBadge`  — short form shown in the header (< 24 h only, urgent).
                        // `compactExpiry`— short form shown inline in grouped messages on hover
                        //                  (any finite expiry): "1w", "3d", "23h".
                        // `deletionText` — verbose form for the right-click menu info row and
                        //                  tooltip on the inline badge.
                        const sentMs = Number.isFinite(msgMs) ? msgMs : Date.now();
                        // Server-saved messages are stored permanently on the server —
                        // local retention policy does not apply, so no deletion timer is shown.
                        const isServerSaved = serverSavedIds.includes(msg.id);
                        const expiryAt = isServerSaved ? null : (isAttachment && attId
                            ? getEffectiveAttachExpiryAt(attId, sentMs)
                            : (isTextLike ? getEffectiveMsgExpiryAt(msg.id, sentMs, msg.content?.type === 'klipy_gif') : null));
                        let inlineBadge: string | null = null;
                        let compactExpiry: string | null = null;
                        let deletionText: string | null = null;
                        if (expiryAt !== null) {
                            const remainingMs = expiryAt - Date.now();
                            if (remainingMs <= 0) {
                                inlineBadge = '!';
                                compactExpiry = '!';
                                deletionText = 'Deletion pending';
                            } else {
                                const totalHrs  = remainingMs / (60 * 60 * 1000);
                                const totalDays = remainingMs / (24 * 60 * 60 * 1000);
                                const hrs  = Math.max(1, Math.round(totalHrs));
                                const days = Math.max(1, Math.round(totalDays));
                                const wks  = Math.round(totalDays / 7);
                                const mos  = Math.round(totalDays / 30);
                                // Compact label covers all ranges
                                if (totalHrs < 24)      compactExpiry = `${hrs}h`;
                                else if (totalDays < 7) compactExpiry = `${days}d`;
                                else if (totalDays < 60) compactExpiry = `${Math.max(1, wks)}w`;
                                else                     compactExpiry = `${Math.max(1, mos)}mo`;
                                // Verbose for tooltips / right-click menu
                                deletionText = totalHrs < 24
                                    ? `Deletes in ${hrs} hour${hrs !== 1 ? 's' : ''}`
                                    : `Deletes in ${days} day${days !== 1 ? 's' : ''}`;
                                // Badge in header: always show for any finite expiry
                                inlineBadge = compactExpiry;
                            }
                        }

                        // Username + avatar resolution.
                        // Priority for server channels: server nickname > device username > account username
                        // Final fallback is "Unknown User" — never the raw user/device id.
                        // The lazy-resolver effect (useEffect on `messages`) fires a
                        // /v1/auth/users/:id fetch for any sender_user_id we don't have
                        // yet, so this fallback is transient — it resolves to the real
                        // username within ~one round-trip if the user account exists.
                        // F4: name and avatar come from the sender's USER id when
                        // the row has one. `sender_device_id` is chosen by the
                        // sender, so resolving it first let a group member show
                        // under another member's name and avatar.
                        const nameCtx = {
                            inServerChannel: !!activeChannel, nicknames: serverMemberNicknames,
                            userIdToUsername, deviceToUsername,
                            myUserId: user?.user_id, myUsername: user?.username, myDeviceIds,
                        };
                        // A claimed imported author (phase 3) shows as that Cipherline
                        // user; the server never sets a claim in phase 2.
                        const claimedId = imported?.kind === 'claimed' ? imported.userId : null;
                        const isClaimantRow = !!claimedId && claimedId === user?.user_id;
                        const resolvedName = senderDisplayName(msg, nameCtx);
                        const resolvedAvatar = claimedId
                            ? userIdToAvatar[claimedId]
                            : isMe
                            ? (user?.avatar_url || undefined)
                            : (msg.sender_user_id
                                ? userIdToAvatar[msg.sender_user_id]
                                : deviceToAvatar[msg.sender_device_id]);
                        const openUnclaimed = imported?.kind === 'unclaimed'
                            ? (e: React.MouseEvent<HTMLElement>) => {
                                e.stopPropagation();
                                unclaimedReturnFocus.current = e.currentTarget;
                                setUnclaimedCard({
                                    authorRef: imported.authorRef, name: imported.name, username: imported.username,
                                    avatar: imported.avatar, authorKind: imported.authorKind, x: e.clientX, y: e.clientY,
                                });
                            }
                            : null;

                        // Smart timestamp
                        const smartTimestamp = (() => {
                            const d = new Date(shownMs || Date.now());
                            const now = new Date();
                            const isToday = d.getDate() === now.getDate() && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
                            const yesterday = new Date(now);
                            yesterday.setDate(now.getDate() - 1);
                            const isYesterday = d.getDate() === yesterday.getDate() && d.getMonth() === yesterday.getMonth() && d.getFullYear() === yesterday.getFullYear();
                            // Cached formatter — this ran per row per render (see utils/messageTimeFormat).
                            const timeStr = formatHourMinute(d);
                            if (isToday) return i18n.t('Today at {time}', { time: timeStr });
                            if (isYesterday) return i18n.t('Yesterday at {time}', { time: timeStr });
                            return `${formatNumericDate(d)} ${timeStr}`;
                        })();

                        // Row click toggles save/unsave.
                        // For text messages: anywhere on the row except interactive children.
                        // For attachments: clicking blank space (not the image/video itself) saves it.
                        //
                        // Two new guards prevent the row click from firing when the user
                        // really wanted to do something else:
                        //
                        //   (a) Active text selection — if `window.getSelection()` reports
                        //       any non-empty selection, the user just finished dragging to
                        //       highlight text; the click is the trailing edge of that drag,
                        //       not an intent to save. Without this, "select text in a
                        //       message" would also save the message.
                        //
                        //   (b) Drag distance — if the pointer moved meaningfully between
                        //       mousedown and mouseup, treat it as a drag (e.g. starting a
                        //       text selection that didn't end up selecting because the
                        //       user only crossed a single character). Threshold matches
                        //       ImageLightbox's DRAG_THRESHOLD (4 px).
                        const onRowClick = (e: React.MouseEvent) => {
                            // If a picker was just dismissed by this same click, ignore it.
                            if (pickerJustClosedRef.current) { pickerJustClosedRef.current = false; return; }
                            // No mousedown was recorded on this row — the click started
                            // somewhere else (e.g. dismissing a context menu from another
                            // pane). Treat it as a ghost click and do nothing.
                            if (!rowMouseDownRef.current) return;
                            // Guard (a): user is highlighting text in this row.
                            const sel = typeof window !== 'undefined' ? window.getSelection() : null;
                            if (sel && sel.toString().length > 0) return;
                            // Guard (b): the click came from a drag, not a tap.
                            const start = rowMouseDownRef.current;
                            if (Math.abs(e.clientX - start.x) > 4 || Math.abs(e.clientY - start.y) > 4) {
                                rowMouseDownRef.current = null;
                                return;
                            }
                            const activationClick = !!start.activation;
                            rowMouseDownRef.current = null;
                            // Guard (c): this click only focused the app (owner, 2026-11-11) - the next one saves.
                            if (activationClick) return;
                            const target = e.target as HTMLElement;
                            if (target.closest('button, a, input, textarea, video, audio, img, canvas')) return;
                            if (isTextLike) {
                                if (isEffectiveMsgSaved(msg.id, msg.content?.type === 'klipy_gif')) retention.unsaveMessage(msg.id);
                                else retention.saveMessage(msg.id);
                            } else if (msg.content?.type === 'attachment' && attId) {
                                if (isEffectiveAttachSaved(attId)) {
                                    retention.unsaveAttachment(attId);
                                    deleteEncryptedAttachment(attId);
                                } else {
                                    retention.saveAttachment(attId);
                                    ensureAttachmentCached(msg);
                                }
                            }
                        };
                        // Capture mousedown coords so onRowClick above can detect drags.
                        const onRowMouseDown = (e: React.MouseEvent) => {
                            // Flag the press for the row's onFocus. Focus is dispatched
                            // synchronously inside this same mousedown, so clearing it on a
                            // 0ms timer is enough and needs no mouseup listener.
                            rowPointerPressRef.current = true;
                            setTimeout(() => { rowPointerPressRef.current = false; }, 0);
                            if (e.button !== 0) return;
                            // A click that only brings the window to the front never saves (utils/windowActivationClick.ts).
                            rowMouseDownRef.current = { x: e.clientX, y: e.clientY, activation: mousedownIsActivationClick() };
                        };

                        // Highlight row if this message mentions the current user.
                        // All mention types (everyone, direct, role) highlight regardless
                        // of who sent the message — including messages you sent yourself
                        // (self-mentions, @everyone you sent, roles you belong to).
                        const msgText = msg.content?.type === 'text' ? (msg.content.text ?? '') : '';
                        const mentionsMe = !imported && !!(
                            msgText && (
                                // @everyone / @here
                                msgText.includes('@everyone') || msgText.includes('@here')
                                // Direct user mention token (matches you as sender OR receiver)
                                || (!!user?.user_id && msgText.includes(`<@u:${user.user_id}:`))
                                // Role mention for any role you belong to
                                || messageTextMentionsRole(msgText, myServerRoleIds)
                            )
                        );

                        const authorUserId = claimedId
                            ? claimedId
                            : isMe
                            ? (user?.user_id ?? null)
                            : (msg.sender_user_id ?? null);
                        const avatarEl = showHeader && imported?.kind === 'unclaimed' ? (
                            <ImportedAuthorAvatar
                                authorRef={imported.authorRef}
                                name={imported.name}
                                avatar={imported.avatar}
                                token={token}
                                className="cl-msg-av mt-0.5 ring-1 ring-white/5 shadow-sm"
                                onClick={openUnclaimed ?? undefined}
                            />
                        ) : showHeader && botDm && !isMe ? (
                            <span className="contents" data-author-target="">
                                <AppAvatar id={botDm.appId} name={botDm.name} size={40} className="cl-msg-av shrink-0 mt-0.5" image={botDm.icon} source={botDm.icon ? appIconSource(botDm.appId) : null} />
                            </span>
                        ) : showHeader ? (
                            // `contents`: no box of its own; it only marks the right-click target.
                            <span className="contents" data-author-target="">
                            <AuthorHoverAvatar
                                // Plays while the pointer is on this message's author NAME too.
                                hoverKey={msg.id}
                                attachmentId={resolvedAvatar}
                                userId={authorUserId}
                                token={token}
                                className="cl-msg-av w-10 h-10 shrink-0 mt-0.5 ring-1 ring-white/5 shadow-sm"
                                fallbackSize={24}
                                bypassFriendGate={isServerChannel}
                            />
                            </span>
                        ) : (
                            // Compact density shows the send time in this gutter on hover (CSS ::before
                            // reads data-t, so it is never part of a copy or selection).
                            <div className="cl-msg-gutter w-10 shrink-0" data-t={Number.isFinite(shownMs) ? formatClockShort(shownMs) : ''} aria-hidden="true" />
                        );

                        return (
                            <React.Fragment key={rowKey}>
                            {DateDivider}
                            <div
                                id={`msg-${msg.id}`}
                                className={`cl-msg-row group relative flex gap-3 py-0.5 pr-2 pl-3 ${showHeader ? 'cl-msg-row--head' : ''} ${
                                    mentionsMe ? '' : 'hover:bg-white/[0.015]'
                                } ${highlightedMsgId === msg.id ? 'msg-reply-highlight' : ''} ${(isTextLike || (msg.content?.type === 'attachment' && attId)) ? 'cursor-pointer' : ''} ${
                                    entering ? (impacting ? 'cl-msg-enter-impact' : isMe ? 'cl-msg-enter-sent' : 'cl-msg-enter-recv') : ''
                                }`}
                                onAnimationStart={impacting ? (e) => {
                                    // The landing: the feed takes the hit (not under reduced
                                    // motion — that variant's animation has another name).
                                    if (e.target === e.currentTarget && e.animationName === 'cl-msg-in-impact') nudgeFeed(e.currentTarget);
                                } : undefined}
                                onAnimationEnd={(e) => {
                                    // Mark seen + strip the class once the entrance finishes so the
                                    // lingering transform can't establish a containing block under
                                    // the hover menu. Guard so child animations don't trigger this.
                                    if (e.target === e.currentTarget && e.animationName.startsWith('cl-msg-in')) {
                                        entrance.finish(rowKey);
                                        e.currentTarget.classList.remove('cl-msg-enter-sent', 'cl-msg-enter-recv', 'cl-msg-enter-impact');
                                        // The impact is spent: it can never apply to this row (or any) again.
                                        impactSlot.spend(rowKey);
                                    }
                                }}
                                onMouseEnter={() => {
                                    // Cancel any in-flight leave timer so re-entering the row
                                    // after a graze doesn't flicker the action bar.
                                    if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
                                    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
                                    hoverTimeoutRef.current = setTimeout(() => setHoveredMsgId(msg.id), 160);
                                }}
                                onMouseLeave={() => {
                                    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
                                    // Short grace period so a pointer that grazes out of the row
                                    // (a 1px seam between rows, a scrollbar drag) and straight back
                                    // doesn't collapse the bar. The bar is a DOM child of the row
                                    // (MsgActionBar), so reaching it never leaves the row.
                                    if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
                                    hoverLeaveTimerRef.current = setTimeout(() => setHoveredMsgId(null), 200);
                                }}
                                // A message that never reached the server has nothing to
                                // react to, pin, edit or reply to yet. Once it is flagged
                                // undelivered its menu is Retry send / Discard; while it is
                                // merely still sending there is no menu.
                                onContextMenu={(e) => {
                                    if (isUnconfirmedSend(msg)) {
                                        if (undelivered) openUndeliveredMenu(e, msg); else e.preventDefault();
                                        return;
                                    }
                                    handleContextMenu(e, msg);
                                }}
                                onMouseDown={onRowMouseDown}
                                onClick={onRowClick}
                                // The action bar only mounts while the row is "hovered", which
                                // made Delete (and every other action) mouse-only — there was no
                                // keyboard route to it at all. Putting the row in the tab order
                                // and treating focus like hover gives one: Tab to the row, Tab
                                // again into the bar, Enter to confirm-delete or Shift+Enter to
                                // bypass. React's onFocus/onBlur are focusin/focusout, so they
                                // also fire as focus moves between the row and the bar inside
                                // it; the 0ms blur timer is cancelled by the immediately
                                // following focus so the bar doesn't flicker shut mid-Tab.
                                tabIndex={0}
                                onFocus={(e) => {
                                    // A mouse press on the row body now focuses it too (it is
                                    // tabbable), and pinning the bar on THAT would leave it stuck
                                    // open after the mouse moved away — hover already owns that
                                    // case. Focus landing on a DESCENDANT always re-arms, mouse
                                    // included: the onBlur below fires during a msgbar button's
                                    // mousedown and would otherwise unmount the button before its
                                    // click ever dispatched.
                                    if (rowPointerPressRef.current && e.target === e.currentTarget) return;
                                    if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
                                    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
                                    setHoveredMsgId(msg.id);
                                }}
                                onBlur={() => {
                                    if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
                                    hoverLeaveTimerRef.current = setTimeout(() => setHoveredMsgId(null), 0);
                                }}
                            >
                                {impacting && <ImpactFx />}
                                {/* Mention highlight — rendered first so it sits behind all content.
                                    Rounded overlay slightly inset from the row edges so the corners
                                    are visible.  group-hover darkens it without moving any content. */}
                                {mentionsMe && (
                                    <div className="absolute inset-0 mx-1 rounded-md bg-cl-glow/[0.08] group-hover:bg-cl-glow/[0.13] pointer-events-none" />
                                )}
                                {/* Discord-style: avatar always on the left, regardless of author. */}
                                {avatarEl}

                                <div className="cl-msg-col relative flex flex-col min-w-0 flex-1">

                                    {/* Grouped message gutter — floats in the avatar gutter to the left.
                                        Server-saved and pinned icons are always visible; compact expiry
                                        and local-save icon remain hover-only. */}
                                    {!showHeader && (isServerSaved || pinnedMsgIds.includes(msg.id) || saved || compactExpiry) && (
                                        <span className="cl-msg-gutter-icons absolute top-1/2 -translate-y-1/2 flex items-center gap-0.5 pointer-events-none right-full pr-2">
                                            {isServerSaved && (
                                                <span className="inline-flex shrink-0" title={i18n.t('Saved to server')}>
                                                    <Archive className="w-2.5 h-2.5 text-cl-glow-text" />
                                                </span>
                                            )}
                                            {/* Pin icon. In a channel every pinned message is also
                                                server-saved, so a pinned channel message shows BOTH
                                                icons — amber archive (saved) + pin — which is what
                                                tells it apart from a message that is only saved.
                                                DM/group: the local pin's only indicator. */}
                                            {pinnedMsgIds.includes(msg.id) && (
                                                <span className="inline-flex shrink-0" title={i18n.t('Pinned')}>
                                                    <Pin className="w-2.5 h-2.5 text-white/40" />
                                                </span>
                                            )}
                                            {/* Expiry / save indicators are suppressed when the message is
                                                pinned — the pin icon is the only persistent status shown.
                                                The save state is surfaced in the hover action menu instead. */}
                                            {!pinnedMsgIds.includes(msg.id) && (saved || compactExpiry) && (
                                                <span className={saved
                                                    ? 'flex items-center opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-[opacity,visibility] duration-150'
                                                    // The expiry label is read by screen readers (aria-label): keep it in the tree.
                                                    : 'flex items-center opacity-0 group-hover:opacity-100 transition-opacity duration-150'}>
                                                    {saved ? (
                                                        <span className="cl-row-save-glyph w-3 h-3 text-cl-muted" aria-hidden="true" />
                                                    ) : (
                                                        <ChromeText className="text-[10px] text-cl-glow-text/70 whitespace-nowrap" text={compactExpiry!} label={deletionText ?? undefined} />
                                                    )}
                                                </span>
                                            )}
                                        </span>
                                    )}

                                    {showHeader && (() => {
                                        // Click target: own profile for "You", sender's profile for others.
                                        // An unclaimed imported author is never a profile link: it opens
                                        // the "Not on Cipherline yet" card instead (plan B6.2 rule 5).
                                        const nameTargetId = claimedId ?? (isMe ? (user?.user_id ?? null) : (msg.sender_user_id ?? null));
                                        const botName = !!botDm && !isMe;
                                        const nameClickable = !openUnclaimed && !!nameTargetId && !botName && !botOf(nameTargetId) && !!(openProfileCtx || onOpenProfile);
                                        return (
                                        <div className="cl-msg-head flex items-baseline gap-2 mb-0.5">
                                            {openUnclaimed ? (
                                                <span className="inline-flex items-baseline gap-1 min-w-0">
                                                    <button
                                                        type="button"
                                                        data-imported-author-name
                                                        className="text-[14px] font-semibold leading-tight cursor-pointer hover:underline bg-transparent border-0 p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cl-glow)] rounded-sm"
                                                        style={{ color: 'var(--cl-bright)' }}
                                                        onClick={openUnclaimed}
                                                    >
                                                        {resolvedName}
                                                    </button>
                                                    {imported?.kind === 'unclaimed' && imported.suffix && (
                                                        <span data-imported-author-suffix className="text-[12px] text-cl-faint leading-tight whitespace-nowrap">· {imported.suffix}</span>
                                                    )}
                                                </span>
                                            ) : (
                                            <span
                                                {...(() => {
                                                    const uid = msg.sender_user_id;
                                                    const ns = roleNameStyle(uid ? memberRoleColors?.[uid] : null, uid ? memberRoleSecondary[uid] : null, 'var(--cl-bright)', activeTheme);
                                                    return {
                                                        className: `text-[14px] font-semibold leading-tight ${nameClickable ? 'cursor-pointer hover:brightness-125 transition-[filter]' : ''} ${ns.className ?? ''}`,
                                                        style: ns.style,
                                                    };
                                                })()}
                                                data-author-target=""
                                                // Hovering the name plays this message's animated avatar.
                                                onMouseEnter={() => enterAuthorName(msg.id)}
                                                onMouseLeave={() => leaveAuthorName(msg.id)}
                                                // Press = the open, one event early: start the
                                                // profile + images now; the click joins them.
                                                onPointerDown={nameClickable ? (e) => {
                                                    if (e.button === 0) scheduleProfilePrefetch(nameTargetId, token, { immediate: true });
                                                } : undefined}
                                                onClick={nameClickable ? (e) => {
                                                    e.stopPropagation();
                                                    if (openProfileCtx) openProfileCtx(nameTargetId!, { x: e.clientX, y: e.clientY }, serverProfileCtx);
                                                    else onOpenProfile!(nameTargetId!);
                                                } : undefined}
                                            >
                                                {resolvedName}
                                            </span>
                                            )}
                                            <span className="text-[11px] text-cl-faint leading-tight">
                                                {smartTimestamp}
                                            </span>
                                            {(msg.edited || imported?.edited) && (
                                                <ChromeText className="text-[10px] text-cl-faint italic" text="(edited)" label="edited" />
                                            )}
                                            {/* Saved to server (amber) — channel only. Pinned or not. */}
                                            {isServerSaved && (
                                                <span className="inline-flex shrink-0" title={i18n.t('Saved to server')}>
                                                    <Archive className="w-2.5 h-2.5 text-cl-glow-text" />
                                                </span>
                                            )}
                                            {/* Pinned — channel (shared, and always also saved, so it
                                                sits next to the amber icon) or DM/group (local). */}
                                            {pinnedMsgIds.includes(msg.id) && (
                                                <span className="inline-flex shrink-0" title={i18n.t('Pinned')}>
                                                    <Pin className="w-2.5 h-2.5 text-white/40" />
                                                </span>
                                            )}
                                            {/* Urgency badge (<24h) or saved icon — suppressed on pinned messages
                                                (pin icon is the sole persistent indicator; save state surfaces
                                                in the hover action menu). For non-pinned messages: mutually
                                                exclusive pair, hover-only. */}
                                            {!pinnedMsgIds.includes(msg.id) && (inlineBadge && deletionText ? (
                                                <span className="relative group/cd inline-flex items-center cursor-default opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                                                    {/* ChromeText: painted from a data attribute so the badge and its
                                                        tooltip are never part of a drag-selection / copy. */}
                                                    <ChromeText className="text-[10px] text-cl-glow-text/70 tabular-nums font-medium" text={`· ${inlineBadge}`} label={deletionText} />
                                                    <ChromeText className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 px-2 py-1 text-[11px] bg-cl-deep border border-white/10 rounded-md text-cl-text whitespace-nowrap opacity-0 group-hover/cd:opacity-100 transition-opacity duration-150 z-50 shadow-lg" text={deletionText} />
                                                </span>
                                            ) : saved ? (
                                                // `invisible` as well as opacity 0: a hidden row icon still cost paint
                                                // and layer work on every scroll frame (decorative, aria-hidden). Visibility
                                                // is transitioned too, so the 150 ms fade-out is unchanged.
                                                <span className="cl-row-save-glyph w-3 h-3 text-cl-muted shrink-0 self-center translate-y-px opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-[opacity,visibility] duration-150" aria-hidden="true" />
                                            ) : null)}
                                        </div>
                                        );
                                    })()}

                                    {/* Reply quote preview — click to jump to the original message */}
                                    {/* Like mobile (owner, 2026-11-16): who sent the original on
                                        top, then one line of it. No name while the original isn't
                                        loaded: "Original message" says nothing about who. */}
                                    {msg.content?.reply_to_id && replySrc.kind === 'same' && (() => {
                                        const replyLine = replyQuoteLine(replyTarget?.content, c => previewSnippet(toPlainText(c.text)));
                                        // The same line with its custom emoji left as tokens, so the quote draws them.
                                        const replyDrawn = replyQuoteLine(replyTarget?.content, c => previewSnippet(toPlainText(c.text, { tokens: 'keep' })));
                                        const replyWho = replyTarget ? senderDisplayName(replyTarget, nameCtx) : null;
                                        return (
                                            <div
                                                onClick={(e) => { e.stopPropagation(); jumpToMessage(msg.content.reply_to_id); }}
                                                data-testid="reply-quote"
                                                aria-label={i18n.t('Reply to {count}: {replyLine}', { count: replyWho ?? 'a message', replyLine })}
                                                style={{ fontSize: msgTextPx(12) }}
                                                className="flex flex-col gap-0.5 px-2 py-1.5 rounded-lg mb-1 opacity-80 border-l-2 border-cl-lume/50 bg-white/[0.03] w-fit max-w-full min-w-0 overflow-hidden cursor-pointer hover:bg-white/[0.06] hover:opacity-95 transition-colors"
                                            >
                                                {replyWho && (
                                                    <span data-testid="reply-quote-author" style={{ fontSize: msgTextPx(11) }} className="font-bold leading-tight text-cl-lume-text truncate">{replyWho}</span>
                                                )}
                                                <span className="leading-snug text-cl-text truncate"><ConversationPreviewText text={replyDrawn} /></span>
                                            </div>
                                        );
                                    })()}
                                    {msg.content?.reply_to_id && replySrc.kind !== 'same' && (() => {
                                        // Cross-channel (or hidden) original: components/CrossChannelReply.tsx.
                                        const target = crossLook?.target;
                                        const view = crossQuoteView({
                                            source: replySrc,
                                            channel: crossSrcChannel,
                                            status: crossLook?.status ?? 'idle',
                                            opening: crossOpening,
                                            target: target ?? null,
                                            author: target ? senderDisplayName(target as Parameters<typeof senderDisplayName>[0], nameCtx) : null,
                                            lineOf: c => replyQuoteLine(c as Parameters<typeof replyQuoteLine>[0], cc => previewSnippet(toPlainText(cc.text))),
                                        });
                                        if (!view) return null;
                                        const srcId = replySrc.kind === 'cross' ? replySrc.channelId : '';
                                        return (
                                            <CrossReplyQuote
                                                view={view}
                                                onOpen={() => rowLive.openCrossReply(srcId, msg.content.reply_to_id)}
                                                onRetry={() => rowLive.retryCrossReply(srcId, msg.content.reply_to_id)}
                                            />
                                        );
                                    })()}

                                    {/* Body */}
                                    {stickerRefOf(msg.content) ? (
                                        // A sticker: drawn large with no text and no card chrome
                                        // (components/stickers/StickerMessage.tsx). Its `text` is only
                                        // the fallback an older client shows.
                                        <StickerMessage sticker={stickerRefOf(msg.content)!} token={token} explicitLabel={explicitLabelOf(msg.content)} explicitKey={msg.id} />
                                    ) : msg.content?.type === 'text' && receiverRules.isHidden(msg) ? (
                                        <HiddenByRule reason={receiverRules.isHidden(msg)?.reasonText ?? null} onShow={() => receiverRules.reveal(msg.id)} />
                                    ) : msg.content?.type === 'text' ? (
                                        <>
                                            {/* A bare Cipherline invite / theme URL: its card below replaces the text.
                                                A bare PICTURE link keeps its text, hidden by CSS only while its
                                                picture really shows (utils/formatting/bareMediaLink.ts): a failed,
                                                pending or blocked embed never leaves an empty row. */}
                                            {(() => {
                                                const sourceText: string = typeof msg.content.text === 'string' ? msg.content.text : '';
                                                // Bare invite / theme URLs that get a card below are not shown as
                                                // text (a masked link stays). Display only: copy / edit /
                                                // quote keep `msg.content.text`. Everything below (long-
                                                // message collapse, jumbo emoji) sees this post-removal text.
                                                // An imported Discord row drops a quote that only repeats its own link
                                                // (a Tenor gifv, utils/discordImport/urlEcho.ts), so a GIF link shows as the GIF.
                                                const rawText: string = stripBareCardLinks(msg.import_mark ? stripImportUrlEcho(sourceText) : sourceText);
                                                const trimmed = rawText.trim();
                                                const inviteOnly = sourceText.trim() !== '' && trimmed === '';
                                                if (inviteOnly) return null;
                                                // An undelivered message keeps its text (its "!" lives there).
                                                const bareMedia = !undelivered && isBareMediaLinkMessage(rawText, msg.content.embeds);

                                                // Past LONG_MESSAGE_THRESHOLD the body is collapsed behind
                                                // an expand / full-screen footer (components/LongMessage).
                                                const longMsg = isLongMessage(rawText);
                                                // Scale up emoji-only messages based on count.
                                                const emojiOnly = !longMsg && isEmojiOnly(trimmed);
                                                // A custom-emoji token can't render as a bare glyph, so an
                                                // emoji-only message that contains one needs the dedicated
                                                // jumbo renderer instead of the raw-text fast path below.
                                                const hasCustomToken = emojiOnly && trimmed.includes('<:');
                                                // The sender's message size (validated allowlist, capped;
                                                // utils/formatting/messageSize.ts). Jumbo emoji ignore it.
                                                const msgSize = messageSizeOf(msg.content);
                                                // Accessibility → Message text size feeds the body through one CSS
                                                // var (utils/a11y/messageTextSize.ts); 15px when unset.
                                                let fontSize = messageBodyFontSize(sizeScaleFor(msgSize));
                                                let lineHeight: string | number = MESSAGE_BODY_LINE_HEIGHT;
                                                if (emojiOnly) {
                                                    const n = countEmojis(trimmed);
                                                    if (n <= 3)      { fontSize = msgTextEm(3);   lineHeight = 1.1; }
                                                    else if (n <= 5) { fontSize = msgTextEm(2);   lineHeight = 1.15; }
                                                    else if (n <= 8) { fontSize = msgTextEm(1.5); lineHeight = 1.2; }
                                                }

                                                // One renderer for the row, the collapsed preview, the
                                                // inline expansion and the full-screen reader, so all four
                                                // format identically.
                                                const channelRefs = isServerChannel && msg.content.channel_refs
                                                    ? sanitizeChannelRefs(msg.content.channel_refs)
                                                    : null;
                                                // Formatting (components/formatting/FormattedText): the
                                                // parser splits the text into formatted runs and hands every
                                                // plain run back here, so mentions, custom emoji, #channel
                                                // links, invites and URL linkify all work inside formatting.
                                                // Code shows tokens as `@name`; a masked link's label is text
                                                // only (never a second, nested link).
                                                const renderLeaf = (leaf: string, _key: string, ctx: { inLink: boolean }): React.ReactNode => (ctx.inLink
                                                    ? mentionsToDisplayText(leaf)
                                                    : renderTextWithMentions(leaf, user?.user_id ?? null, memberRoleColors, onInviteCodeClick, resolveEmoji, token, serverEmojisLoading, noServerEmojiContext, mentionedUserIsKnown, handleMentionClick,
                                                        // #channel links: server channels only, refs validated
                                                        // (sender-controlled), resolved by id against what this
                                                        // reader can see (utils/channelRefs.ts).
                                                        channelRefs
                                                            ? {
                                                                spans: findChannelRefSpans(leaf, channelRefs),
                                                                renderRef: (ref, key) => (
                                                                    <ChannelRefPill key={key} channelRef={ref} visibleChannels={linkChannels} onNavigate={navigateToChannel} />
                                                                ),
                                                            }
                                                            : undefined));
                                                // A long message's collapsed preview is a cut of the text:
                                                // a ``` fence the cut left open is closed for display.
                                                const renderBody = (t: string) => renderFormatted(t, {
                                                    renderLeaf,
                                                    codeText: mentionsToDisplayText,
                                                    truncated: t.length < rawText.length,
                                                });

                                                // The sender's card style (packages/shared/card-style.ts):
                                                // re-validated here, rendered only from the validated
                                                // object, in THIS reader's effective mode. The card wraps
                                                // the body only: the name row, reply quote, embeds,
                                                // reactions and the hover toolbar stay outside it.
                                                const card = resolveMessageCard(msg.content, cardModeFor(cardCtx, isShownPlain(msg.id)));
                                                const cardColor = cardTextColor(card);
                                                const body = (
                                                    <MessageCard resolved={card}>
                                                    <div
                                                        // Clips sideways only (styles/formatting.css .cl-msg-body):
                                                        // an inline emoji's top drawing above the first line is not cut.
                                                        className={MESSAGE_BODY_CLASS}
                                                        // Ctrl+C over a shortened link copies its full URL.
                                                        onCopy={handleMessageCopy}
                                                        // The sender's message font (validated allowlist; bundled faces only).
                                                        data-msg-font={messageFontOf(msg.content) ?? undefined}
                                                        data-msg-size={!emojiOnly && msgSize ? msgSize : undefined}
                                                        style={{
                                                            fontSize, lineHeight, wordBreak: 'break-word', fontFamily: fontStackFor(messageFontOf(msg.content)),
                                                            ...(!emojiOnly && msgSize ? { ['--cl-msg-scale' as string]: String(sizeScaleFor(msgSize)) } : {}),
                                                            ...(cardColor ? { color: cardColor } : {}),
                                                        }}
                                                    >
                                                        {longMsg
                                                            ? (
                                                                <LongMessageBody
                                                                    id={msg.id}
                                                                    text={rawText}
                                                                    renderText={renderBody}
                                                                    // Formatting-aware collapsed preview: cut on the parsed
                                                                    // tree, never leaving a fence / spoiler / list open.
                                                                    renderPreview={(t) => renderFormattedPreview(t, { renderLeaf, codeText: mentionsToDisplayText })}
                                                                    renderDeps={[
                                                                        user?.user_id ?? null, memberRoleColors, onInviteCodeClick, resolveEmoji, token,
                                                                        serverEmojisLoading, noServerEmojiContext, mentionedUserIsKnown, handleMentionClick,
                                                                        msg.content.channel_refs, linkChannels, navigateToChannel,
                                                                    ]}
                                                                    // Only the head matters to the cut, so only scan the head: spans
                                                                    // found in a prefix are the same spans the full text has there.
                                                                    protectedSpans={channelRefs ? findChannelRefSpans(rawText.slice(0, 1500), channelRefs) : undefined}
                                                                    senderName={resolvedName}
                                                                    timestamp={smartTimestamp}
                                                                    edited={!!msg.edited && !showHeader}
                                                                />
                                                            )
                                                            : emojiOnly
                                                                ? (hasCustomToken ? renderJumboContent(trimmed, resolveEmoji, token, serverEmojisLoading, noServerEmojiContext) : trimmed)
                                                                : renderBody(rawText)}
                                                        {msg.edited && !showHeader && !longMsg && (
                                                            <ChromeText className="text-[10px] opacity-40 ml-2 italic" text="(edited)" label="edited" />
                                                        )}
                                                        {undelivered && (
                                                            <UndeliveredIndicator
                                                                reason={msg.send_state === 'failed' ? msg.send_error : undefined}
                                                                onRetry={() => retrySend(msg)}
                                                                onDiscard={() => discardUnsent(msg)}
                                                            />
                                                        )}
                                                    </div>
                                                    </MessageCard>
                                                );
                                                return bareMedia ? <div className="cl-bare-media-text">{body}</div> : body;
                                            })()}
                                            {/* URL embeds — invite cards, YouTube / video players, images, or generic link card */}
                                            {(() => {
                                                const text: string = msg.content.text ?? '';
                                                // Bare URLs + masked-link destinations; never a URL in
                                                // code, in a spoiler, or written as <url> (utils/formatting/plainText).
                                                const allUrls = embedUrlsOf(text);
                                                // Previews the SENDER built inside the encrypted message, validated
                                                // against the links THIS reader finds in the text (a forged one for a
                                                // link that isn't there is ignored). A link without one keeps today's
                                                // local embed (the first three, as before). Theme and invite links are
                                                // always drawn locally, before any sender preview is considered.
                                                const sent = senderEmbedsFor(text, msg.content.embeds, allUrls);
                                                const unique = allUrls.slice(0, sent.length > 0 ? 5 : 3);
                                                if (unique.length === 0) return null;
                                                let localCount = 0;
                                                return (
                                                    <EmbedPlaybackContext.Provider value={embedPlaybackScope}>
                                                    <div className="cl-embed-row flex flex-col gap-1 w-full items-start">
                                                        {unique.map((u, i) => {
                                                            // A theme link renders from its own fragment, on this device:
                                                            // decided first, so it never reaches the image / link fetchers.
                                                            // An app link: a chip drawn from its own fragment; only a click opens the app (contract §9.5).
                                                            if (embedKindOf(u) === 'applink') return <AppLinkChip key={i} url={u} token={token} currentServerId={activeChannel?.server_id ?? null} />;
                                                            if (embedKindOf(u) === 'theme') return <ThemeLinkEmbed key={i} url={u} />;
                                                            const code = inviteCodeFromUrl(u);
                                                            if (code) {
                                                                rememberInviteSecretFromUrl(code, u);
                                                                return (
                                                                    <ServerInviteEmbed
                                                                        key={i}
                                                                        code={code} mine={isMe}
                                                                        token={token}
                                                                        servers={servers}
                                                                        onJoin={(serverId, serverName) => onInviteJoin?.(serverId, serverName)}
                                                                        onOpenInvite={onInviteCodeClick}
                                                                    />
                                                                );
                                                            }
                                                            const fromSender = sent.find(e => e.url === u);
                                                            if (fromSender) {
                                                                return (
                                                                    <SenderEmbed
                                                                        key={i}
                                                                        embed={fromSender}
                                                                        onRemove={isMe && !undelivered ? () => removeLinkEmbed(msg, u) : undefined}
                                                                    />
                                                                );
                                                            }
                                                            if (++localCount > 3) return null;
                                                            return <MessageEmbed key={i} url={u} />;
                                                        })}
                                                    </div>
                                                    </EmbedPlaybackContext.Provider>
                                                );
                                            })()}
                                            {isMe && !undelivered && receiverRules.hiddenFromOthers(msg) && <HiddenFromOthersNote />}
                                        </>
                                    ) : msg.content?.type === 'attachment' ? (
                                        <div className="flex flex-col w-full items-start">
                                            {/* Removed/expired attachments are filtered out of
                                                displayMessages entirely (the row disappears), so
                                                there's no "no longer available" placeholder branch
                                                here anymore. */}
                                            {decryptErrors[msg.id] ? (
                                                /* ── Decrypt failure card ─────────────────────────
                                                   Genuine errors only — timeouts, network, key issues.
                                                   404 (retention delete) is handled by the placeholder
                                                   above so users don't see alarming red cards for
                                                   intentional deletions. */
                                                <div className="flex items-start gap-3 p-3.5 bg-cl-flash/[0.08] border border-cl-flash/25 rounded-xl min-w-[260px] max-w-[360px]">
                                                    <div className="w-7 h-7 rounded-lg bg-cl-flash/15 border border-cl-flash/25 flex items-center justify-center shrink-0 mt-0.5">
                                                        <AlertTriangle className="w-3.5 h-3.5 text-cl-flash-text" />
                                                    </div>
                                                    <div className="flex-1 min-w-0">
                                                        <p className="text-[12px] font-semibold text-cl-text leading-tight truncate">
                                                            {voiceNoteOf(msg.content) ? i18n.t('Couldn’t load this voice message') : i18n.t('Couldn\'t decrypt {safeDisplayFilename}', { safeDisplayFilename: safeDisplayFilename(msg.content.filename) })}
                                                        </p>
                                                        <p className="text-[11px] text-cl-flash-text/70 mt-0.5 leading-snug">
                                                            {decryptErrors[msg.id].message}
                                                        </p>
                                                        <ClButton
                                                            size="sm"
                                                            variant="ghost"
                                                            onClick={() => retryDecrypt(msg)}
                                                            style={{ marginTop: 8 }}
                                                        >
                                                            <RotateCcw size={11} /> {' '}{i18n.t('Retry')}</ClButton>
                                                    </div>
                                                </div>
                                            ) : decryptingIds[msg.id] !== undefined && voiceNoteOf(msg.content) ? (
                                                /* A voice note shows its own bubble while it downloads: the
                                                   waveform is already known, the play button rings the progress. */
                                                <FileViewer
                                                    objectUrl={null}
                                                    filename={msg.content.filename}
                                                    mime={msg.content.mime}
                                                    voice={voiceNoteOf(msg.content)}
                                                    voiceKey={msg.id}
                                                    voiceOwn={isMe}
                                                    voiceProgress={decryptingIds[msg.id]}
                                                />
                                            ) : decryptingIds[msg.id] !== undefined ? (
                                                <div className="flex items-center gap-3 p-3 bg-white/5 rounded-xl min-w-[260px]">
                                                    <Clock className="w-5 h-5 text-white/50 animate-pulse shrink-0" />
                                                    <div className="flex-1 flex flex-col gap-1.5 min-w-0">
                                                        <span className="text-[12px] opacity-90 truncate">{safeDisplayFilename(msg.content.filename)}</span>
                                                        <div className="w-full h-1 bg-white/10 rounded-full overflow-hidden">
                                                            <div className="h-full bg-cl-lume transition-[width] duration-200" style={{ width: `${decryptingIds[msg.id]}%` }} />
                                                        </div>
                                                    </div>
                                                    {/* Cancel — bails out of a stuck download. */}
                                                    <ClButton
                                                        icon
                                                        size="sm"
                                                        variant="ghost"
                                                        onClick={() => cancelDecrypt(msg.id)}
                                                        tooltip={i18n.t('Cancel')}
                                                    >
                                                        <X size={12} />
                                                    </ClButton>
                                                </div>
                                            ) : manualDecryptIds.has(msg.id) ? (
                                                <div className="flex flex-col gap-3 p-4 bg-white/5 rounded-xl">
                                                    <div className="flex items-center gap-3">
                                                        <Lock className="w-6 h-6 text-cl-lume-text" />
                                                        <div className="flex flex-col">
                                                            <span className="text-[13px] font-semibold">{safeDisplayFilename(msg.content.filename)}</span>
                                                            <span className="text-[11px] opacity-50">{i18n.t('Large file encrypted')}</span>
                                                        </div>
                                                    </div>
                                                    <ClButton fullWidth size="sm" onClick={() => decryptManual(msg)}>
                                                        {i18n.t('Decrypt & View')}</ClButton>
                                                </div>
                                            ) : (() => {
                                                const viewer = (
                                                    <FileViewer
                                                        objectUrl={objectUrls[msg.id] ?? null}
                                                        filename={msg.content.filename}
                                                        mime={msg.content.mime}
                                                        explicitLabel={explicitLabelOf(msg.content)}
                                                        explicitKey={msg.id}
                                                        voice={voiceNoteOf(msg.content)}
                                                        voiceKey={msg.id}
                                                        voiceOwn={isMe}
                                                        voiceNextKey={nextVoiceKey[msg.id] ?? null}
                                                    />
                                                );
                                                // Instant send: still uploading → its progress over it (utils/attachmentSend.ts).
                                                const upPct = msg.send_state === 'sending' ? uploadProgressOf(msg.content.client_msg_id) : null;
                                                if (upPct === null) return viewer;
                                                return (
                                                    <div className="relative max-w-full" data-uploading="">
                                                        {viewer}
                                                        <UploadProgressOverlay pct={upPct} label={uploadLabels[msg.content.client_msg_id ?? ''] ?? i18n.tDynamic(ENCRYPTING_POOL[0])} />
                                                    </div>
                                                );
                                            })()}
                                        </div>
                                    ) : msg.content?.type === 'call_key' ? (
                                        <div className="inline-flex items-center gap-2 py-2 px-3 bg-white/5 rounded-xl text-[12px] opacity-80 border border-white/5 w-fit">
                                            <PhoneCall className="w-4 h-4 text-cl-lume-text" />
                                            <div className="flex flex-col">
                                                <span>{isMe ? (user?.username ?? i18n.t('You')) : (msg.sender_user_id ? userIdToUsername[msg.sender_user_id] : deviceToUsername[msg.sender_device_id]) || i18n.t('Someone')} {' '}{i18n.t('started a call.')}</span>
                                                {callDurations[msg.content.call_id!] && (
                                                    <span className="text-[10px] opacity-60 font-semibold mt-0.5 text-cl-lume-text">
                                                        {(callDurations[msg.content.call_id!].active ? i18n.t('Call in progress...') : i18n.t('Call ended • {floor}m {count}s', { floor: Math.floor(callDurations[msg.content.call_id!].duration / 60), count: callDurations[msg.content.call_id!].duration % 60 }))}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    ) : msg.content?.type === 'klipy_gif' ? (
                                        // Validated inside the embed (sender-controlled URL);
                                        // loads nothing unless this user opted in or taps.
                                        <ExplicitGuard label={explicitLabelOf(msg.content)} cacheKey={msg.id} surface="media" noun="GIF" style={{ borderRadius: 12 }}><KlipyGifEmbed content={msg.content} /></ExplicitGuard>
                                    ) : msg.content?.type === 'card' ? (
                                        // Plain text only; links go through the leaving-Cipherline gate; an invalid card shows its fallback text.
                                        // The channel's PINNED card is already drawn in full by the strip: here it is one line.
                                        pinnedCard && pinnedCard.message_id === msg.id
                                            ? <PinnedCardStub content={msg.content} position={pinnedCard.position} />
                                            : <InfoCardView content={msg.content} server={activeChannel ? { serverId: activeChannel.server_id, token: token ?? null } : undefined} />
                                    ) : msg.content?.type === 'server_invite' ? (
                                        <ServerInviteEmbed
                                            code={msg.content.code}
                                            token={token}
                                            mine={isMe}
                                            servers={servers}
                                            onJoin={(serverId, serverName) => onInviteJoin?.(serverId, serverName)}
                                            onOpenInvite={onInviteCodeClick}
                                        />
                                    ) : (msg.content as { type?: string } | undefined)?.type === 'miniapp_card' ? (
                                        // In-chat app card (miniapps/cards): re-validated by the view; the button opens the app channel.
                                        <MiniappCardView
                                            content={msg.content} serverId={activeChannel?.server_id ?? null}
                                            player={{
                                                mine: isMe,
                                                name: (isMe ? user?.username : (msg.sender_user_id ? userIdToUsername[msg.sender_user_id] : deviceToUsername[msg.sender_device_id])) || i18n.t('Someone'),
                                                avatar: msg.sender_user_id ? <EncryptedAvatar attachmentId={userIdToAvatar[msg.sender_user_id] ?? null} userId={msg.sender_user_id} token={token} className="w-5 h-5" fallbackSize={11} bypassFriendGate disableClickProfile /> : undefined,
                                            }}
                                            // In a DM or group chat, someone outside the game's server gets its invite (owner 2026-12-20).
                                            renderInvite={(code, app) => <ServerInviteEmbed code={code} app={app} mine={isMe} token={token} servers={servers} onJoin={(serverId, serverName) => onInviteJoin?.(serverId, serverName)} onOpenInvite={onInviteCodeClick} />}
                                        />
                                    ) : msg.content?.type === 'pro_gift' ? (
                                        // Gift id only; the card fetches the gift's real state from
                                        // the buyer/recipient-only API read (contentValidation.ts
                                        // already refused a malformed id).
                                        <GiftCardEmbed
                                            giftId={msg.content.gift_id}
                                            isMine={isMe}
                                            senderName={
                                                isMe
                                                    ? (user?.username ?? 'You')
                                                    : (userIdToUsername[msg.sender_user_id ?? '']
                                                        || deviceToUsername[msg.sender_device_id]
                                                        || activeChat.title
                                                        || 'A friend')
                                            }
                                        />
                                    ) : msg.content?.type === 'app_dm' ? (
                                        <AppDmContent appId={msg.content.appId} messageId={msg.id} state={msg.content.state} cardCtx={cardCtx} plain={isShownPlain(msg.id)} />
                                    ) : msg.content?.type === 'safety_number' ? (() => {
                                        // Re-validated here, not trusted: a row stored before the
                                        // content boundary checked this variant (or by any other
                                        // path) reaches the renderer as-is, and a non-string code
                                        // used to throw inside the embed and take the whole app to
                                        // the root error screen (utils/contentValidation.ts).
                                        const sn = parseSafetyNumberContent(msg.content);
                                        if (!sn) {
                                            return (
                                                <span className="inline-flex items-center gap-1.5 text-[12px] text-cl-faint italic" role="note">
                                                    <Lock className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
                                                    {placeholderText('malformed')}
                                                </span>
                                            );
                                        }
                                        return (
                                        <SafetyNumberEmbed
                                            code={sn.code}
                                            claimedUserId={sn.claimedUserId}
                                            deviceCount={sn.deviceCount}
                                            // The verdict's subject comes from the ENVELOPE, never from
                                            // the payload — `msg.sender_user_id` is what the transport
                                            // says actually sent this. `content.user_id` is handed over
                                            // separately so the embed can report a disagreement between
                                            // the two rather than silently resolve it.
                                            senderUserId={
                                                msg.sender_user_id
                                                ?? (myDeviceIds.has(msg.sender_device_id) ? myUserId : null)
                                            }
                                            myUserId={myUserId}
                                            senderName={
                                                isMe
                                                    ? (user?.username ?? 'You')
                                                    : (userIdToUsername[msg.sender_user_id ?? '']
                                                        || deviceToUsername[msg.sender_device_id]
                                                        || activeChat.title
                                                        || 'them')
                                            }
                                            token={token}
                                            onVerified={uid => onKeyChangeResolved?.(uid)}
                                            // Same source as the header shield above, so the
                                            // embed's resting claim and the badge six inches
                                            // away cannot disagree about how bad things are.
                                            contactVerdict={
                                                msg.sender_user_id
                                                && keyChangedSenders?.has(msg.sender_user_id)
                                                    ? (senderWarnings[msg.sender_user_id] ?? 'key_changed')
                                                    : null
                                            }
                                            // 1:1 only, the same limit as the modal's Send: a safety
                                            // code commits to one account, so it needs one other party.
                                            onShareBack={activeChat.type === 'dm' ? shareSafetyCodeBack : undefined}
                                            alreadySharedBack={settledSafetyCards.has(msg.id)}
                                        />
                                        );
                                    })() : (
                                        <span className="opacity-30 italic text-[12px]">{i18n.t('Unsupported message variant')}</span>
                                    )}

                                    {/* Reactions row — bigger, thinner border, tooltip of reactors. */}
                                    {reactionChips()}

                                    {/* Instant send: a message that did not go through keeps its
                                        place in the feed and carries a red "!" (UndeliveredIndicator
                                        → Retry / Discard). For a text message the "!" sits at the end
                                        of its text (above); this is the home for a body that renders
                                        no text node — a bare image link, an invite card. */}
                                    {undelivered && (() => {
                                        const t = String(msg.content?.text ?? '').trim();
                                        // A bare picture link keeps its text while undelivered (bareMediaLink.ts).
                                        const textShown = msg.content?.type === 'text'
                                            && !(t !== '' && stripBareCardLinks(t).trim() === '');
                                        return textShown ? null : (
                                            <div className="mt-1">
                                                <UndeliveredIndicator
                                                    reason={msg.send_state === 'failed' ? msg.send_error : undefined}
                                                    onRetry={() => retrySend(msg)}
                                                    onDiscard={() => discardUnsent(msg)}
                                                />
                                            </div>
                                        );
                                    })()}
                                </div>

                                {/* Discord-style: no right-side avatar — every row is left-aligned. */}

                                {/* Floating action menu — a descendant of the row, pinned top-right and centred on
                                    the row's top edge (MsgActionBar / `.msgbar-inline`): half inside, half
                                    poking out above, so the pointer reaches it without leaving the row.
                                    For server channels the menu always shows (Reply/Edit/Delete work regardless
                                    of reaction permission). For DMs/groups it requires friendship/membership. */}
                                {hoveredMsgId === msg.id && !isUnconfirmedSend(msg) && (isServerChannel || isFriend || activeChat?.type === 'group') && (
                                    <MsgActionBar
                                        onPointerEnterBar={() => {
                                            // Pointer reached the bar — cancel any pending hide. The bar
                                            // is a DOM child of the row (even its half that lies over the
                                            // previous message), so the row's own onMouseLeave (200 ms
                                            // grace) is the only thing that closes it; there is no
                                            // bar-level leave timer (it hid the bar when the pointer
                                            // slid back onto the same message).
                                            if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
                                        }}
                                    >
                                        {/* React button — hidden when ADD_REACTIONS is denied on this channel */}
                                        {/* Paused (timeout / hold): react and reply stay in the bar, focusable, and say when they come back. */}
                                        {modPause && (isServerChannel ? canReactServer : (isFriend || activeChat?.type === 'group')) && (
                                            <MsgBarBtn icon={<SmilePlus />} label={modPause.react} disabled onClick={() => undefined} />
                                        )}
                                        {modPause && canStartReply && (
                                            <MsgBarBtn icon={<Reply style={{ transform: 'translateY(-1px)' }} />} label={modPause.reply} disabled onClick={() => undefined} />
                                        )}
                                        {/* D6: a timeout still lets you delete your OWN messages (not edit them), so Delete stays in the bar. */}
                                        {earlyComposerState.kind === 'timeout' && (isMe || isClaimantRow) && (
                                            <MsgBarBtn
                                                icon={<Trash2 />}
                                                label={i18n.t('Delete — Shift to skip prompt')}
                                                danger
                                                onClick={(e) => requestDelete(msg, { entryPoint: e.detail === 0 ? 'msgbar-keyboard' : 'msgbar-mouse', shiftKey: e.shiftKey }, true)}
                                            />
                                        )}
                                        <div style={{ display: modPause ? 'none' : 'contents' }}>
                                        {/* React button — hidden when ADD_REACTIONS is denied on this channel */}
                                        {!botDm && (isServerChannel ? canReactServer : (isFriend || activeChat?.type === 'group')) && (
                                            <MsgBarBtn
                                                icon={<SmilePlus />}
                                                label={i18n.t('React')}
                                                onClick={(e) => { setShowEmojiPicker(msg.id); setReactionPickerAnchor(e.currentTarget); }}
                                            />
                                        )}
                                        {canStartReply && (
                                            <MsgBarBtn
                                                icon={<Reply style={{ transform: 'translateY(-1px)' }} /* optical nudge: the short, bottom-heavy arrow reads ~1px low (owner 2026-11-16, measured) */ />}
                                                label={i18n.t('Reply')}
                                                onClick={() => beginReply(msg.id)}
                                            />
                                        )}
                                        </div>
                                        {/* Pin.
                                            Channel: SERVER-BACKED and shared with everyone in the
                                            server. Requires MANAGE_MESSAGES (the API enforces the
                                            same), keeps the message out of the retention sweep, and
                                            counts toward the server's storage quota. There used to be
                                            a separate amber "Server Save" button here that hit this
                                            exact endpoint while Pin only wrote a client-only
                                            bookmark — two buttons, one of which silently did nothing
                                            for anyone else. Pin is now the single affordance and
                                            Server Save is gone.
                                            DM/group: still a local bookmark; there is no shared-pin
                                            concept for an E2EE DM, so nothing to sync. */}
                                        {(isTextLike || (msg.content?.type === 'attachment' && attId)) &&
                                         canPinInThisChat && (
                                            <MsgBarBtn
                                                icon={<Pin />}
                                                label={
                                                    pinnedMsgIds.includes(msg.id)
                                                        ? (activeChannel ? i18n.t('Unpin — stays saved to the server') : i18n.t('Unpin'))
                                                        : activeChannel
                                                            ? i18n.t('Pin — visible to everyone, also saves it to the server')
                                                            : i18n.t('Pin')
                                                }
                                                active={pinnedMsgIds.includes(msg.id)}
                                                warm={!!activeChannel}
                                                onClick={() => {
                                                    const isPinned = pinnedMsgIds.includes(msg.id);
                                                    if (isPinned) {
                                                        onUnpinMessage(msg.id);
                                                    } else {
                                                        onPinMessage(msg.id);
                                                        if (!activeChannel) {
                                                            // DM: also save to retention for offline access
                                                            if (isTextLike) retention.saveMessage(msg.id);
                                                            else if (msg.content?.type === 'attachment' && attId) {
                                                                retention.saveAttachment(attId);
                                                                ensureAttachmentCached(msg);
                                                            }
                                                        }
                                                    }
                                                    setHoveredMsgId(null);
                                                }}
                                            />
                                        )}
                                        {/* Save to server — channel only, SAVE_MESSAGES. Its own
                                            action next to Pin: a saved message never expires and
                                            counts toward server storage, but is not pinned. Every
                                            pinned message is saved and can't be unsaved until it is
                                            unpinned, so a pinned one shows a disabled "Saved (pinned)"
                                            whose tooltip says so. Gating shared with the context menu
                                            via serverSaveActionFor → messageMenuGating. */}
                                        {(isTextLike || (msg.content?.type === 'attachment' && attId)) && (() => {
                                            const action = serverSaveActionFor(msg.id);
                                            if (action === 'hidden') return null;
                                            if (action === 'pinned') {
                                                return (
                                                    <MsgBarBtn
                                                        icon={<Archive />}
                                                        label={i18n.t('Saved (pinned) — Unpin first to remove it from the server')}
                                                        active
                                                        warm
                                                        disabled
                                                        onClick={() => { /* disabled — unpin first */ }}
                                                    />
                                                );
                                            }
                                            const isSaved = action === 'unsave';
                                            return (
                                                <MsgBarBtn
                                                    icon={<Archive />}
                                                    label={isSaved
                                                        ? i18n.t('Remove from server — it will be deleted 30 days after it was sent')
                                                        : i18n.t('Save to server — keep it permanently instead of deleting it after 30 days')}
                                                    active={isSaved}
                                                    warm
                                                    onClick={() => {
                                                        if (isSaved) onServerUnsaveMessage?.(msg.id);
                                                        else onServerSaveMessage?.(msg.id);
                                                        setHoveredMsgId(null);
                                                    }}
                                                />
                                            );
                                        })()}
                                        {/* Save / unsave — text, invite, and attachment messages.
                                            `saved` ALONE drives the active state/stroke — this is
                                            the personal "Save for me" (retention-exemption) action,
                                            distinct from Pin and from the channel "Save to server"
                                            button above, which has its own icon/active state now
                                            (SAVE_MESSAGES). Used to also key off
                                            `pinnedMsgIds.includes(msg.id)` so a pinned message showed
                                            as saved here too; that's redundant now, not a behaviour
                                            change to drop: pinning a DM/group message ALSO calls
                                            retention.saveMessage()/saveAttachment() (both at the local
                                            click site above and in Dashboard.tsx's incoming-pin-op
                                            sync, which does the same for a pin that arrived from
                                            another device — "a pin means save-forever"), so `saved`
                                            already reflects a DM pin. For a channel, pinning does NOT
                                            imply this personal save (the `if (!activeChannel)` guard
                                            above skips it) — but the channel case now has its own
                                            "Save to server" button/state, so this one no longer needs
                                            to borrow the pin state to communicate that. */}
                                        {(isTextLike || (msg.content?.type === 'attachment' && attId)) && (
                                            <MsgBarBtn
                                                icon={<Save strokeWidth={saved ? 2.5 : 2} />}
                                                label={saved ? i18n.t('Remove from my saves') : i18n.t('Save for me')}
                                                active={saved}
                                                onClick={() => {
                                                    if (isTextLike) {
                                                        if (saved) retention.unsaveMessage(msg.id); else retention.saveMessage(msg.id);
                                                    } else if (attId) {
                                                        if (saved) {
                                                            retention.unsaveAttachment(attId);
                                                            deleteEncryptedAttachment(attId);
                                                        } else {
                                                            retention.saveAttachment(attId);
                                                            ensureAttachmentCached(msg);
                                                        }
                                                    }
                                                }}
                                            />
                                        )}
                                        {/* D6: no Edit during a timeout (the server answers 403 TIMED_OUT_CANNOT_EDIT either way). */}
                                        {isMe && !modPause && !botDm && msg.content?.type === 'text' && !msg.import_mark && !msg.content.sticker && (
                                            <MsgBarBtn icon={<Edit2 />} label={i18n.t('Edit')} onClick={() => startEdit(msg)} />
                                        )}
                                        {/* During a timeout the dedicated Delete above already covers your own message: never render a second one. */}
                                        {(isMe || isClaimantRow || (canManageMessages && !isMe)) && !(modPause && (isMe || isClaimantRow)) && (
                                            <MsgBarBtn
                                                icon={<Trash2 />}
                                                label={(isMe || isClaimantRow) ? i18n.t('Delete — Shift to skip prompt') : i18n.t('Delete (moderator) — Shift to skip prompt')}
                                                danger
                                                onClick={(e) => {
                                                    // `detail === 0` is how the DOM distinguishes a click
                                                    // the browser synthesised from Enter/Space on a focused
                                                    // button from a real pointer click. Recorded so the
                                                    // policy table can see both paths; `shiftKey` is set on
                                                    // BOTH, which is what makes the bypass keyboard-reachable.
                                                    const activation: DeleteActivation = {
                                                        entryPoint: e.detail === 0 ? 'msgbar-keyboard' : 'msgbar-mouse',
                                                        shiftKey: e.shiftKey,
                                                    };
                                                    requestDelete(msg, activation, isMe || isClaimantRow);
                                                }}
                                            />
                                        )}
                                    </MsgActionBar>
                                )}

                                {/* Full emoji picker — reaction mode (portal, above anchor button) */}
                                {showEmojiPicker === msg.id && reactionPickerAnchor && (
                                    <EmojiPickerPopover
                                        anchorEl={reactionPickerAnchor}
                                        customEmojis={serverEmojis}
                                        serverContext={!!emojiServerId}
                                        token={token}
                                        otherServers={servers}
                                        currentServerId={emojiServerId}
                                        onEmojiSelect={(emoji) => {
                                            const key = emojiSelectionToToken(emoji);
                                            if (key) handleAddReaction(msg.id, key);
                                            setShowEmojiPicker(null);
                                            setReactionPickerAnchor(null);
                                        }}
                                        onClose={() => { pickerJustClosedRef.current = true; setShowEmojiPicker(null); setReactionPickerAnchor(null); }}
                                    />
                                )}
                            {/* Read receipt — INSIDE the message's own content column, as its
                                last child, so it trails the message the way `(edited)` does
                                rather than floating at the far right edge of the pane.
                                Previously this was a sibling AFTER the row with
                                `justify-end`, which pinned it to the pane's right margin and
                                left it visually detached from the message it describes.
                                Placing it in the column also means it inherits the same left
                                offset as the text and the reactions automatically, and works
                                for EVERY message variant — the column wraps text,
                                attachments and invites alike, so this needs no per-type
                                branch. `lastSeenMsgIndex` is already scoped to your own
                                messages in a DM, so it can only ever appear where it makes
                                sense. */}
                            {index === lastSeenMsgIndex && showReadReceipts && (
                                <span className="text-[11px] text-cl-faint select-none mt-0.5">{i18n.t('Seen')}</span>
                            )}
                            </div>
                            </React.Fragment>
                        );
                        }} />
                        );
                        });
                        // Each group of private rows, with a date line wherever it starts a new day.
                        const privateEls = new Map<number, React.ReactNode>();
                        for (const [i, items] of placedPrivate) {
                            if (!appFeedId) break;
                            const rowDayBefore = i > 0 ? new Date(displayTimeMs(displayMessages[i - 1])).toDateString() : '';
                            let dayBefore = rowDayBefore;
                            const days: PrivateItem[][] = [];
                            for (const item of items) {
                                const day = new Date(item.at).toDateString();
                                if (day !== dayBefore || !days.length) days.push([item]);
                                else days[days.length - 1].push(item);
                                dayBefore = day;
                            }
                            privateEls.set(i, (
                                <React.Fragment key={`private:${items[0].id}`}>
                                    {days.map((group, n) => (
                                        <React.Fragment key={group[0].id}>
                                            {(n > 0 || new Date(group[0].at).toDateString() !== rowDayBefore) && dayDivider(group[0].at)}
                                            <AppPrivateRows items={group} channelId={appFeedId!} serverId={activeChannel?.server_id ?? null} names={appTextNames} />
                                        </React.Fragment>
                                    ))}
                                </React.Fragment>
                            ));
                        }
                        return (
                            <>
                                {withHistoryGaps(rowEls, displayMessages, privateEls)}
                                {appFeedId && <AppChannelTail channelId={appFeedId} serverId={activeChannel?.server_id ?? null} names={appTextNames} placed={placedIds} />}
                            </>
                        );
                    })()}
                    </div>
                )}
                </div>
                <div className="shrink-0" style={{ height: composerH + 16 }} />
            </div>
            {(keyWait.phase === 'shown' || keyWait.phase === 'exiting') && (
                <ChannelKeyWait
                    phase={keyWait.phase}
                    stage={keyWait.stage}
                    reduced={keyWait.reduced}
                    bottomInset={composerH + 16}
                />
            )}
            {keyWait.banner && !chatSearch.trim() && (
                <ChannelKeyWaitBanner
                    waitingCount={keyWait.waitingCount}
                    onRetry={onRetryChannelKeys && activeChannel
                        ? () => onRetryChannelKeys(activeChannel.server_id, activeChannel.channel_id)
                        : undefined}
                />
            )}
            {/* "3 new messages since 3:42 PM — Jump" / "You're viewing older
                messages — Jump to present": top of the feed, inside the feed's
                own wrapper so it never covers the header or the banners above. */}
            <NewMessagesBar
                newLabel={newMessagesText}
                farFromBottom={showScrollBtn}
                onJumpToNew={jumpToFirstUnseen}
                onJumpToPresent={jumpToPresent}
            />
            </div>

            {/* Right-click message menu — portalled to body by the shared
                ContextMenu primitive (see handleContextMenu above for the
                item-building logic). */}
            {msgContextMenu.menu}

            {/* (The old top-centre "Jump to latest" pill is NewMessagesBar's
                "older messages" state now, inside the feed wrapper above.) */}

            {/* Input Controller - Floating */}
            <div ref={composerWrapRef} className="absolute bottom-4 left-4 right-4 shrink-0 flex flex-col pointer-events-none z-50">
                {!isFriend && activeChat?.type === 'dm' ? (
                    <div className="flex items-center justify-center gap-3 py-4 px-6 bg-cl-surface border border-white/[0.06] rounded-xl text-center pointer-events-auto shadow-2xl">
                        <UserMinus className="w-4 h-4 text-cl-faint shrink-0" />
                        <p className="text-[13px] text-cl-faint">
                            {i18n.tx('You are no longer friends with <span>{activeChatTitle}</span>. Send a friend request to message again.', { activeChatTitle: activeChat.title }, { span: (chunks) => <span className="text-cl-muted font-medium">{chunks}</span> })}</p>
                    </div>
                ) : (
                    <div className="flex flex-col gap-2 pointer-events-auto">
                        <TypingLine typingKey={typingKey} fixed={typingUsersProp} userIdToUsername={userIdToUsername} roomOthers={typingRoomOthers} />

                        {editingId && (
                            <div className="flex items-center justify-between px-3 py-2 bg-cl-surface border border-cl-lume/30 rounded-[14px] relative">
                                <div className="flex items-center gap-2 text-[13px]">
                                    <Edit2 className="w-4 h-4 text-cl-lume-text" />
                                    <span className="font-semibold text-cl-lume-text">{i18n.t('Editing Message')}</span>
                                </div>
                                <ClButton variant="ghost" size="sm" onClick={cancelEdit} style={{ fontSize: 12 }}>{i18n.t('✕ Cancel')}</ClButton>
                            </div>
                        )}
                        {/* Cross-channel reply: the reply picked in another channel of this server follows the user here
                            (utils/crossChannelReply.ts). Also drawn in the source channel itself when the user cannot post
                            there (an announcements channel): the reply waits for a channel that takes it. */}
                        {(crossReply || (replyingId && !canReplyHere && pendingReply)) && (() => {
                            const r = (crossReply ?? pendingReply)!;
                            const src = (serverChannels ?? []).find(c => c.channel_id === r.channelId);
                            return (
                                <CrossReplyChip
                                    reply={r}
                                    channelName={src ? channelLabel(src) : null}
                                    canSendHere={!!crossReply && canReplyHere}
                                    onCancel={() => { setReplyingId(null); if (canReplyHere) setTimeout(() => inputRef.current?.focus(), 0); }}
                                    onJumpToSource={() => (crossReply ? openCrossReply(r.channelId, r.messageId) : jumpToMessage(r.messageId))}
                                />
                            );
                        })()}
                        {replyingId && canReplyHere && (() => {
                            const replyTarget = messages.find(m => m.id === replyingId);
                            const replyVoice  = voiceNoteOf(replyTarget?.content);
                            const replyText   = previewSnippet(toPlainText(replyTarget?.content?.text)) || (replyTarget?.content?.type === 'attachment' ? safeDisplayFilename(replyTarget?.content?.filename) : i18n.t('Message'));
                            return (
                                <div className="flex items-center justify-between px-3 py-2 bg-cl-surface border border-[var(--cl-border)] rounded-[14px] relative min-w-0">
                                    <div className="flex items-center gap-2 text-[13px] min-w-0 overflow-hidden">
                                        <CornerUpLeft className="w-4 h-4 text-cl-muted shrink-0" />
                                        <span className="text-cl-muted shrink-0">{i18n.t('Replying to')}</span>
                                        <span className="font-semibold text-cl-text truncate">{replyVoice ? <VoiceNoteLabel durationMs={replyVoice.durationMs} /> : <ConversationPreviewText text={previewSnippet(toPlainText(replyTarget?.content?.text, { tokens: 'keep' })) || replyText} />}</span>
                                    </div>
                                    <ClButton variant="ghost" size="sm" onClick={() => setReplyingId(null)} style={{ fontSize: 12, gap: 4, flexShrink: 0, marginLeft: 12 }}>
                                        <span>✕</span><span>{i18n.t('Cancel')}</span>
                                    </ClButton>
                                </div>
                            );
                        })()}

                        {/* Composer — DS DesktopChatColumn: the input row is a compact
                            cl-surface pill. Staged files / cooldown / embed notices ride
                            ABOVE it as their own strips. The all-caps "loud" egg warms the
                            pill to glow + inflates it; 3× empty send crashes the plane and
                            quips the placeholder. The big-room @everyone confirm, the impact
                            landing, the disabled-send spam reaction and the small send-time
                            touches are docs/personality.md → "Composer touches (2026-10-20)". */}
                        {/* Member experience: private notices, then the bar / gate that takes the composer's place. */}
                        <TimelineNotices notices={shownTimeline} onDismiss={(id) => memberStateStore.update(st => dismissTimeline(st, id))} onRules={rulesAccept.card ? () => setRulesDialogOpen(true) : undefined} />
                        {/* The rules wait as ONE line here; the rules and the agree button are on the Server guide page (UX round 2026-12-02). */}
                        {earlyComposerState.kind === 'rules' && rulesAccept.card && rulesServerId && (
                            <RulesGateLine changed={earlyComposerState.changed} onOpen={() => { openServerPage({ serverId: rulesServerId, page: 'guide', focus: 'rules' }); }} />
                        )}
                        {(earlyComposerState.kind === 'timeout' || earlyComposerState.kind === 'hold' || earlyComposerState.kind === 'lockdown' || earlyComposerState.kind === 'paused' || earlyComposerState.kind === 'update') && (
                            <ComposerStateBar state={earlyComposerState} channelName={activeChannel?.name ?? ''} appChat={activeChannel?.kind === 'app'} totalMs={timeoutTotalMs} serverId={rulesServerId} serverName={rulesServerName}
                                actions={{
                                    onRules: rulesAccept.card ? () => setRulesDialogOpen(true) : undefined,
                                    onUpdate: () => { void window.electronAPI?.checkForUpdatesNow?.(); toast.push({ kind: 'info', title: i18n.tDynamic(UPDATE_TITLE), message: i18n.t('Checking for an update…') }); },
                                }} />
                        )}
                        <RulesDialog open={rulesDialogOpen} onClose={() => setRulesDialogOpen(false)} serverName={rulesServerName} rules={rulesAccept.card?.rules ?? []} />
                        <div className={`flex flex-col gap-1.5 relative z-10 w-full ${!canSend ? 'opacity-70' : ''}`} style={composerReplaced ? { display: 'none' } : undefined} data-composer-hidden={composerReplaced ? '' : undefined}>
                            {appCommands.element}
                            {stagedFiles.length > 0 && (
                                <div className="flex gap-2.5 flex-wrap px-0.5 pb-0.5">
                                    {stagedFiles.map((f, i) => {
                                        const isImage = f.type.startsWith('image/');
                                        const isVideo = f.type.startsWith('video/');
                                        const isMedia = isImage || isVideo;
                                        // getOrCreateStagedUrl returns the SAME blob URL on every re-render
                                        // for the same File object — progress updates no longer reload the video.
                                        const objUrl = getOrCreateStagedUrl(f);
                                        // Local object URL of a File the user picked; validated explicitly so only a blob: URL reaches the element.
                                        const stagedSrc = safeBlobUrl(objUrl);
                                        const closeBtn = (
                                            <button
                                                type="button"
                                                onClick={(e: React.MouseEvent) => { e.preventDefault(); removeStagedFile(i); }}
                                                title={i18n.t('Remove')}
                                                className="absolute top-1.5 right-1.5 z-20 flex items-center justify-center w-[22px] h-[22px] rounded-full bg-pure-black/55 text-pure-white/80 opacity-0 group-hover:opacity-100 transition-all duration-150 hover:bg-pure-black/75 hover:text-pure-white active:scale-90"
                                                style={{ backdropFilter: 'blur(6px)' }}
                                            >
                                                <X className="w-3.5 h-3.5" strokeWidth={2.6} />
                                            </button>
                                        );

                                        if (isMedia) {
                                            return (
                                                <div key={i} className="group relative overflow-hidden rounded-2xl border border-white/10 bg-white/[0.04] shadow-[0_2px_8px_rgba(0,0,0,.25)]" style={{ width: 100, height: 100 }}>
                                                    {isVideo ? (
                                                        <video src={stagedSrc ? `${stagedSrc}#t=0.001` : undefined} className="w-full h-full object-cover" preload="metadata" />
                                                    ) : (
                                                        <img src={stagedSrc} alt={f.name} className="w-full h-full object-cover" />
                                                    )}
                                                    {isVideo && (
                                                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                                                            <div className="flex items-center justify-center w-9 h-9 rounded-full bg-pure-black/45" style={{ backdropFilter: 'blur(6px)' }}>
                                                                <Play className="w-4 h-4 text-white fill-white ml-[1px]" />
                                                            </div>
                                                        </div>
                                                    )}
                                                    {/* bottom scrim + size */}
                                                    <div className="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-black/65 to-transparent pointer-events-none" />
                                                    <span className="absolute bottom-1.5 left-2 text-[9.5px] font-semibold tracking-wide text-white/85 pointer-events-none">{formatStagedSize(f.size)}</span>
                                                    {closeBtn}
                                                </div>
                                            );
                                        }

                                        return (
                                            <div key={i} className="group relative flex flex-col justify-between overflow-hidden rounded-2xl border border-white/10 bg-cl-deep p-3 shadow-[0_2px_8px_rgba(0,0,0,.25)]" style={{ width: 158, height: 100 }}>
                                                <div className="flex items-center justify-center w-9 h-9 rounded-xl shrink-0" style={{ background: 'var(--cl-lume-tint)' }}>
                                                    <FileText className="w-[18px] h-[18px] text-cl-lume-text" />
                                                </div>
                                                <div className="min-w-0">
                                                    <p className="text-[12px] font-semibold text-white/90 truncate leading-tight">{f.name}</p>
                                                    <p className="text-[10px] text-white/40 mt-0.5">{formatStagedSize(f.size)}</p>
                                                </div>
                                                {closeBtn}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            {/* Slowmode: a calm hint above the live composer; the draft stays editable, Send's ring counts down. */}
                            {activeChannel && slowLeftMs > 0 && <SlowmodeHint channelName={activeChannel.name} appChat={activeChannel.kind === 'app'} leftMs={slowLeftMs} />}

                            {/* Rate-limit warning strip */}
                            {cooldownSecs > 0 && (
                                <div className="ms ms-hint" role="status" aria-live="polite" data-testid="ms-hint-ratelimit">
                                    <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
                                    <div><b>{i18n.t('That was a lot at once.')}</b> <span className="ms-hint__tail">{i18n.t('Try again in {cooldownSecs} s.', { cooldownSecs })}</span></div>
                                </div>
                            )}

                            {/* EMBED_LINKS denial warning — visible when the input contains a URL
                                but the user lacks the permission for this channel. Styled as a
                                soft amber notice (same visual language as the cooldown strip
                                above) rather than a hard red error — this is a soft block, not
                                a failure, and removing the URL clears it. */}
                            {/* A blocked draft: a Wait-toned hint; the text stays in the box (utils/modState). */}
                            {composerRules.note?.kind === 'blocked' && <BlockedHint text={composerRules.note.text} />}
                            {composerRules.note && composerRules.note.kind !== 'blocked' && (
                                <ComposerRulesNote
                                    note={composerRules.note.kind === 'lists' && rulesHold.slow && rulesHold.text ? { ...composerRules.note, slow: true, text: rulesHold.text } : composerRules.note}
                                    onRetry={rulesHold.retry}
                                    retrying={rulesHold.retrying}
                                />
                            )}
                            {blockedByEmbed && (
                                <div className="mx-2 mb-1 px-3 py-2 rounded-xl bg-cl-glow/[0.08] border border-cl-glow/20 flex items-center gap-2.5">
                                    <Lock className="w-3.5 h-3.5 text-cl-glow-text/80 shrink-0" />
                                    <div className="flex-1 min-w-0 leading-tight">
                                        <p className="text-[11.5px] font-semibold text-cl-glow-text">{i18n.t('No link permission')}</p>
                                        <p className="text-[10.5px] text-cl-glow-text/55 mt-0.5">
                                            {i18n.t('You can\'t send links in this channel. Remove the URL to send your message.')}</p>
                                    </div>
                                </div>
                            )}

                            {/* Link previews being built for this message, each with an × (useComposerEmbeds). */}
                            <ComposerEmbedPreviews embeds={linkPreviews} />

                            {/* Big paste (once per session): a short chip, then gone. */}
                            {pasteChip && <div className="cmp-chip" aria-hidden="true" data-paste-chip="">{pasteChip}</div>}

                            {/* Pasted Markdown: offer to convert it (utils/formatting/markdownPaste). */}
                            {mdPaste?.landed && (
                                <MarkdownPastePrompt
                                    kind={mdPaste.offer.kind}
                                    lang={mdPaste.offer.kind === 'code' ? mdPaste.offer.lang : null}
                                    onFormat={formatPastedMarkdown}
                                    onKeep={() => setMdPaste(null)}
                                />
                            )}

                            {offLine && (
                                <div className="ms ms-hint" role="status" data-testid="app-chat-off">
                                    <Info className="w-4 h-4 shrink-0" aria-hidden="true" />
                                    <div><span className="ms-hint__tail">{offLine.text}</span></div>
                                </div>
                            )}

                            {offerSayHi && user?.user_id && (
                                <SayHiStarters key={user.user_id} userId={user.user_id} onPick={text => { setInputText(text); setTimeout(() => inputRef.current?.focus(), 0); }} />
                            )}

                            <form
                                ref={composerFormRef}
                                onSubmit={handleSendAll}
                                className="cl-composer"
                                data-tight={composerTight || undefined}
                                data-words={(composerTight && inputText.trim() !== '') || undefined}
                                data-card-preview={composerCard ? '' : undefined}
                                style={{
                                    position: 'relative',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    // The composer FLOATS over the feed (absolute, bottom-4), so its own
                                    // fill is the only thing hiding scrolled messages. The disabled look
                                    // (key-wait / cooling-off / no SEND_MESSAGES) must therefore be OPAQUE:
                                    // a bare rgba(255,255,255,.02) let message text show straight through.
                                    // Dimmed tint layered over a solid base keeps the look, loses the leak.
                                    background: !canSend
                                        ? 'linear-gradient(rgb(var(--cl-bright-rgb) / .02), rgb(var(--cl-bright-rgb) / .02)), var(--cl-deep)'
                                        : 'var(--cl-composer-bg, var(--cl-surface))',
                                    border: `1.5px solid ${
                                        !canSend ? 'rgb(var(--cl-bright-rgb) / .05)'
                                            : loudInput ? 'var(--cl-glow)'
                                                : composerFocused ? 'var(--cl-lume-ui)'
                                                    : 'var(--cl-composer-edge, var(--cl-border))'
                                    }`,
                                    borderRadius: 26,
                                    // A card preview gets its own first line: a little more room
                                    // inside the pill's rounded corners.
                                    padding: composerCard ? '10px 8px 6px 10px' : '6px 6px 6px 8px',
                                    boxShadow: loudInput
                                        ? '0 0 16px rgba(255,201,77,.28)'
                                        // Dark: today's black lift; Light: the website's warm one.
                                        : 'var(--cl-shadow-composer)',
                                    transition: 'border-color .18s ease',
                                    transform: loudInput ? 'scale(1.012)' : 'none',
                                }}
                            >
                                {composerRipple > 0 && <ComposerRipple key={composerRipple} />}
                                {voiceOpen && (
                                    <VoiceRecorderBar
                                        onSend={sendVoiceNote}
                                        onClose={closeVoice}
                                        onNotice={(text) => toast.push({ kind: 'info', message: text })}
                                        inCall={inAnyCall}
                                    />
                                )}
                                <input type="file" multiple ref={fileInputRef} className="hidden" onChange={(e) => { if (!canAttach) return; handleFileSelect(e); }} />

                                {/* Attach + "Aa" (+ the style chip): before the box normally; on the control
                                    line UNDER the card while a card preview is on (composerLeftControls). */}
                                {!composerCard && composerLeftControls}

                                {unclaimedCard && (
                                    <UnclaimedAuthorCard
                                        target={unclaimedCard}
                                        token={token}
                                        onClose={() => { setUnclaimedCard(null); unclaimedReturnFocus.current?.focus?.(); }}
                                        claimSlot={unclaimedCard.authorKind === 'user' && activeChannel ? (
                                            <ClaimSlot
                                                token={token}
                                                serverId={activeChannel.server_id}
                                                authorRef={unclaimedCard.authorRef}
                                                onClaim={(a) => { setUnclaimedCard(null); setClaimDialog(a); }}
                                            />
                                        ) : undefined}
                                    />
                                )}
                                {claimDialog && (
                                    <ClaimImportDialog
                                        open
                                        mode="claim"
                                        author={claimDialog}
                                        token={token}
                                        channelName={(cid) => { const c = serverChannels?.find(x => x.channel_id === cid); return c ? channelLabel(c) : null; }}
                                        onOpenMessage={requestOpenImportedMessage}
                                        onClose={() => { setClaimDialog(null); unclaimedReturnFocus.current?.focus?.(); }}
                                    />
                                )}
                                {cardDialog && <CardStyleDialog
                                    open
                                    title={cardDialog?.mode === 'restyle' ? (cardStyleOfContent(cardDialog.msg.content) ? i18n.t('Edit style') : i18n.t('Add a style')) : i18n.t('Style this message')}
                                    applyLabel={cardDialog?.mode === 'restyle' ? 'Save style' : 'Use for this message'}
                                    initial={cardDialog?.mode === 'restyle' ? cardStyleOfContent(cardDialog.msg.content) : (cardOverride?.style ?? null)}
                                    previewText={cardDialog?.mode === 'restyle' ? mentionsToDisplayText(String(cardDialog.msg.content?.text ?? '')) : inputText}
                                    previewName={user?.username ?? 'You'}
                                    previewFont={fontStackFor(cardDialog?.mode === 'restyle' ? messageFontOf(cardDialog.msg.content) : composerFont)}
                                    library={cardLibrary}
                                    onClose={() => setCardDialog(null)}
                                    onApply={(style) => {
                                        const d = cardDialog;
                                        setCardDialog(null);
                                        if (d?.mode === 'restyle') {
                                            // Same text, font, size and links; only the card changes.
                                            const c = d.msg.content;
                                            void dispatchAction({
                                                type: 'edit', target_id: d.msg.id, text: c.text,
                                                ...(Array.isArray(c.channel_refs) && c.channel_refs.length > 0 ? { channel_refs: c.channel_refs } : {}),
                                                ...fontField(messageFontOf(c)), ...sizeField(messageSizeOf(c)),
                                                ...cardStyleEditField(true, style ? { style } : null),
                                            });
                                            return;
                                        }
                                        setCardOverride(style ? { style } : null);
                                        if (editingId) setEditCardTouched(true);
                                        setTimeout(() => inputRef.current?.focus(), 0);
                                    }}
                                />}
                                {/* The live card preview (ComposerCardSurface): always mounted, so
                                    applying or removing a style never remounts the box. */}
                                <ComposerCardSurface resolved={composerCard} columnWidth={composerCardColumnW}>
                                <RichComposer
                                    placeholder={
                                        flashedPlaceholder ?? (keyMissing
                                            ? (channelKeyCoolingOff
                                                ? i18n.t('Couldn\'t install channel key — retrying automatically…')
                                                : i18n.t('Waiting for channel keys — they arrive automatically…'))
                                            : rulesAccept.needsAccept
                                                ? i18n.t('Accept the rules above to chat')
                                            : botDm && !botDm.ready
                                                ? (botDm.blocked ? i18n.t('You blocked {bot}. It can not message you, and you can not message it.', { bot: botDm.name }) : botDm.error ? appDmErrorText(botDm.error, botDm.name) : i18n.t('Opening…'))
                                            : !canSend
                                                ? i18n.t('You can\'t send messages here')
                                                : stagedFiles.length > 0
                                                    ? i18n.t('Add a caption…')
                                                    : botDm ? i18n.t('Message {bot}', { bot: botDm.name }) : isSelfChat ? i18n.t('Message yourself…') : (lateNightPlaceholder ?? i18n.t('Message…')))
                                    }
                                    ariaLabel={editingId ? i18n.t('Edit message') : i18n.t('Message')}
                                    value={inputText}
                                    onChange={handleComposerChange}
                                    onFocus={() => setComposerFocused(true)}
                                    onBlur={() => { setComposerFocused(false); lastComposerBlurRef.current = Date.now(); }}
                                    onPaste={handlePaste}
                                    onPasted={handlePasted}
                                    onFormats={setComposerFormats}
                                    onElement={setComposerEl}
                                    disabled={sending || cooldownSecs > 0 || !canSend}
                                    ref={inputRef}
                                    dataFont={composerFont ?? undefined}
                                    fontFamily={fontStackFor(composerFont)}
                                    autoFocus
                                    maxLength={MAX_TEXT_MESSAGE_LENGTH}
                                    className={`flex-1 min-w-0 bg-transparent font-medium ${cooldownSecs > 0 ? 'text-white/30' : 'text-white/90'}`}
                                    // Inside a card preview the text takes the posted body's size,
                                    // line-height and (readable) card colour (composerTextStyle).
                                    style={composerTextStyle(cooldownSecs > 0 ? null : composerCard, { padding: '2px 4px' })}
                                    onKeyDown={(e) => {
                                        // An IME composition owns every key until it commits.
                                        if (e.nativeEvent.isComposing) return;
                                        if (appCommands.handleKey(e)) return;
                                        if (channelSuggestions.length > 0) {
                                            if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedChannelIdx(i => nextSuggestionIndex(i, channelSuggestions.length, 'up')); return; }
                                            if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedChannelIdx(i => nextSuggestionIndex(i, channelSuggestions.length, 'down')); return; }
                                            if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); insertChannelSuggestion(channelSuggestions[selectedChannelIdx]); return; }
                                        }
                                        if (mentionSuggestions.length > 0) {
                                            if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedMentionIdx(i => nextSuggestionIndex(i, mentionSuggestions.length, 'up')); return; }
                                            if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedMentionIdx(i => nextSuggestionIndex(i, mentionSuggestions.length, 'down')); return; }
                                            if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); insertMentionSuggestion(mentionSuggestions[selectedMentionIdx]); return; }
                                        }
                                        if (emojiSuggestions.length > 0) {
                                            if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedSuggestionIdx(i => nextSuggestionIndex(i, emojiSuggestions.length, 'up')); return; }
                                            if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedSuggestionIdx(i => nextSuggestionIndex(i, emojiSuggestions.length, 'down')); return; }
                                            if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); insertEmojiSuggestion(emojiSuggestions[selectedSuggestionIdx]); return; }
                                        }
                                        // Formatting shortcuts (Ctrl/Cmd+B/I/U/E/K, +Shift+X/C) —
                                        // the same edits the formatting bar's buttons make.
                                        const fmtAction = shortcutAction(e, IS_MAC);
                                        if (fmtAction) {
                                            e.preventDefault();
                                            runFormatAction(fmtAction);
                                            return;
                                        }
                                        // Shift+Enter: a list continues (an empty item ends it), a
                                        // quote / code block continues, ``` starts a code block,
                                        // anything else is a new line. Enter alone always sends
                                        // (below). RichComposer.newline / richDoc.newlineAt.
                                        if (e.key === 'Enter' && e.shiftKey) {
                                            e.preventDefault();
                                            inputRef.current?.newline();
                                            return;
                                        }
                                        // Up on an empty composer edits your last message
                                        // (Discord/Slack/iMessage convention). Every guard
                                        // lives in shouldOpenEditorOnArrowUp — when it says no
                                        // we fall through WITHOUT preventDefault so the
                                        // textarea keeps Up as an ordinary caret key. The two
                                        // suggestion-menu blocks above already claimed Up and
                                        // returned, so reaching here means no menu is open.
                                        if (e.key === 'ArrowUp') {
                                            if (botDm) return; // a sent bot DM message can not be edited
                                            const ed = inputRef.current;
                                            const edSel = ed?.getSelection() ?? { start: 0, end: 0 };
                                            const candidate = findLastEditableOwnMessage(messages, {
                                                myUserId: user?.user_id,
                                                myDeviceIds,
                                            });
                                            const arrowCtx = {
                                                composerText: ed?.getPlain() ?? inputText,
                                                selectionStart: edSel.start,
                                                selectionEnd: edSel.end,
                                                isEditing: !!editingId,
                                                isReplying: !!replyTargetId,
                                                hasOpenSuggestions: mentionSuggestions.length > 0 || emojiSuggestions.length > 0,
                                                stagedFileCount: stagedFiles.length,
                                                modifiers: {
                                                    shiftKey: e.shiftKey, ctrlKey: e.ctrlKey,
                                                    altKey: e.altKey, metaKey: e.metaKey,
                                                },
                                                hasEditableCandidate: !!candidate,
                                            };
                                            const open = shouldOpenEditorOnArrowUp(arrowCtx);
                                            if (open && candidate) {
                                                e.preventDefault();
                                                startEdit(candidate);
                                            } else if (!candidate && !e.repeat && canSend
                                                && shouldOpenEditorOnArrowUp({ ...arrowCtx, hasEditableCandidate: true })) {
                                                // Every other condition says "edit your last
                                                // message" — there just isn't one. Shrug.
                                                shrugNothingToEdit();
                                            }
                                            return;
                                        }
                                        // ``` + Enter opens a code block instead of sending.
                                        if (e.key === 'Enter' && !e.shiftKey && inputRef.current?.enterShortcut()) { e.preventDefault(); return; }
                                        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSendAll(e); }
                                    }}
                                />
                                </ComposerCardSurface>

                                {emojiSuggestions.length > 0 && composerEl && (
                                    <SuggestionMenu
                                        anchorEl={composerEl}
                                        sectionLabel="Emoji"
                                        selectedIndex={selectedSuggestionIdx}
                                        items={emojiSuggestions.map((s): SuggestionMenuItem => ({
                                            key: s.id,
                                            icon: s.personal ? (
                                                <PersonalEmojiImage id={s.id} name={s.name} saveable={false} className="w-5 h-5" />
                                            ) : s.custom ? (
                                                <EmojiImage
                                                    name={s.name}
                                                    serverId={emojiServerId}
                                                    attachmentId={s.custom.attachmentId}
                                                    keyB64={s.custom.keyB64}
                                                    nonceB64={s.custom.nonceB64}
                                                    token={token}
                                                    className="w-5 h-5"
                                                />
                                            ) : (
                                                <span className="text-[16px] leading-none">{s.native}</span>
                                            ),
                                            // Always the underscore shortcode: `:red_heart:`, never ":red heart:".
                                            label: `:${s.shortcode ?? toShortcode(s.name)}:`,
                                            hint: s.personal ? i18n.t('My Emojis') : s.custom ? resolveCustomEmojiHint(emojiServerId, servers) : undefined,
                                            onSelect: () => insertEmojiSuggestion(s),
                                        }))}
                                    />
                                )}

                                {channelSuggestions.length > 0 && composerEl && (
                                    // Same menu shell and keys as @mentions. Only channels this
                                    // reader can VIEW are ever candidates (buildChannelCandidates).
                                    <SuggestionMenu
                                        anchorEl={composerEl}
                                        sectionLabel="Channels"
                                        selectedIndex={selectedChannelIdx}
                                        items={channelSuggestions.map((c): SuggestionMenuItem => ({
                                            key: `ch-${c.channel.channel_id}`,
                                            icon: c.group === 'call' ? (
                                                <Volume2 className="w-4 h-4 text-cl-faint" aria-hidden="true" />
                                            ) : c.channel.icon_name ? (
                                                <ChannelIconRenderer name={c.channel.icon_name} size={16} className="text-cl-faint" />
                                            ) : c.channel.icon_emoji ? (
                                                <span className="text-[14px] leading-none">{c.channel.icon_emoji}</span>
                                            ) : (
                                                <Hash className="w-4 h-4 text-cl-faint" aria-hidden="true" />
                                            ),
                                            label: c.channel.name,
                                            title: c.channel.topic ? `#${c.channel.name} - ${c.channel.topic}` : `#${c.channel.name}`,
                                            hint: c.categoryName ?? (c.group === 'call' ? i18n.t('Calls') : undefined),
                                            onSelect: () => insertChannelSuggestion(c),
                                        }))}
                                    />
                                )}

                                {mentionSuggestions.length > 0 && composerEl && (() => {
                                    // Two members can share a display name — usernames aren't
                                    // globally unique, only (username, discriminator) is (see
                                    // packages/shared/user.ts), and a nickname can equal someone
                                    // else's username — so two rows can otherwise render as
                                    // identical, unusable "@Dawson" / "@Dawson".
                                    // describeMentionUserRow shows the nickname as the primary
                                    // label with the username beside it, and adds the
                                    // discriminator ONLY to rows that would still look alike,
                                    // among the `user` rows currently visible in this list.
                                    return (
                                    <SuggestionMenu
                                        anchorEl={composerEl}
                                        sectionLabel="Members"
                                        selectedIndex={selectedMentionIdx}
                                        items={mentionSuggestions.map((s): SuggestionMenuItem => {
                                            const isSpecial = s.type === 'everyone' || s.type === 'here';
                                            const isRole = s.type === 'role';
                                            const userText = s.type === 'user' ? describeMentionUserRow(s, mentionSuggestions) : null;
                                            const hint = isSpecial
                                                ? (s.type === 'everyone' ? i18n.t('Notify all members') : i18n.t('Notify online members'))
                                                : isRole
                                                    ? i18n.t('Role')
                                                    : userText?.secondary;
                                            return {
                                                key: `${s.type}-${s.id}`,
                                                icon: isSpecial ? (
                                                    <span className="w-5 h-5 rounded-full bg-cl-lume/20 flex items-center justify-center shrink-0 text-[11px] font-bold text-cl-lume-text">@</span>
                                                ) : isRole ? (
                                                    <span className="w-5 h-5 rounded-full flex items-center justify-center shrink-0" style={{ background: s.color ? `${s.color}33` : 'rgba(255,255,255,0.08)' }}>
                                                        <span className="w-2 h-2 rounded-full" style={{ background: s.color ?? 'rgba(255,255,255,0.4)' }} />
                                                    </span>
                                                ) : (
                                                    // Real encrypted avatar when present; when the user
                                                    // has none, EncryptedAvatar's own fallback (deterministic
                                                    // userColor() backdrop + person-glyph) kicks in — the
                                                    // same fallback every other member row in the app uses
                                                    // (ServerContextPanel, ParticipantCard), so a user without
                                                    // an avatar looks identical here and everywhere else.
                                                    // Decorative only in this dropdown (disableClickProfile)
                                                    // so clicking it inserts the mention instead of opening
                                                    // a profile. bypassFriendGate matches every other
                                                    // member-list row: you already share a server/conversation
                                                    // with this person.
                                                    <EncryptedAvatar
                                                        attachmentId={s.avatarId ?? null}
                                                        userId={s.id}
                                                        token={token}
                                                        className="w-5 h-5"
                                                        fallbackSize={11}
                                                        bypassFriendGate
                                                        disableClickProfile
                                                    />
                                                ),
                                                label: `@${userText ? userText.primary : s.label}`,
                                                hint,
                                                onSelect: () => insertMentionSuggestion(s),
                                            };
                                        })}
                                    />
                                    );
                                })()}

                                {composerCard && <div className="cmp-preview-controls">{composerLeftControls}</div>}
                                <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                                    {keyMissing && (
                                        <button
                                            ref={keyHelpButtonRef}
                                            type="button"
                                            className="cmp-ico"
                                            onClick={() => setShowKeyHelpPopover(v => !v)}
                                            title={i18n.t('Why can\'t I send yet?')}
                                        >
                                            <HelpCircle className="w-[18px] h-[18px]" />
                                        </button>
                                    )}
                                    {showKeyHelpPopover && keyHelpButtonRef.current && createPortal(
                                        (() => {
                                            const r = keyHelpButtonRef.current!.getBoundingClientRect();
                                            return (
                                                <div
                                                    ref={keyHelpPopoverRef}
                                                    style={{
                                                        position: 'fixed',
                                                        bottom: window.innerHeight - r.top + 8,
                                                        right: window.innerWidth - r.right,
                                                        zIndex: 9999,
                                                        width: 280,
                                                    }}
                                                    className="bg-cl-raise border border-white/[0.08] rounded-xl p-3 shadow-2xl"
                                                >
                                                    <div className="flex items-center gap-2 mb-1.5">
                                                        <Lock className="w-3.5 h-3.5 text-cl-lume-text shrink-0" />
                                                        <span className="text-[12.5px] font-semibold text-cl-text">
                                                            {(channelKeyCoolingOff ? i18n.t('Couldn\'t install channel key') : i18n.t('Waiting for channel keys'))}
                                                        </span>
                                                    </div>
                                                    {channelKeyCoolingOff ? (
                                                        <p className="text-[11.5px] leading-relaxed text-white/60">
                                                            {i18n.t('The key arrived but couldn\'t be installed after a few tries — usually a temporary hiccup on the sending device\'s end. Cipherline will automatically request it again shortly; no action needed.')}</p>
                                                    ) : (
                                                    <p className="text-[11.5px] leading-relaxed text-white/60">
                                                        {i18n.t('This channel is end-to-end encrypted with a key only members\' devices hold — the server never sees it. Your device hasn\'t received it yet, which happens if you\'re new here, just joined, or were just given access to this channel.')}</p>
                                                    )}
                                                    {!channelKeyCoolingOff && (
                                                    <p className="text-[11.5px] leading-relaxed text-white/60 mt-1.5">
                                                        {i18n.t('No action needed — another member\'s device delivers it automatically the moment it\'s online, and sending unlocks right away.')}</p>
                                                    )}
                                                </div>
                                            );
                                        })(),
                                        document.body
                                    )}
                                    {canAttach && canSend && (appChat?.gifs ?? true) && (
                                        <button
                                            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                                            ref={gifButtonRef as any}
                                            type="button"
                                            className="cmp-ico cmp-extra"
                                            onClick={() => {
                                                if (!showGifPicker) {
                                                    setGifAnchorRect(gifButtonRef.current?.getBoundingClientRect() ?? null);
                                                    warmSendClassifier(); // so the first GIF's label does not start with a cold model load
                                                }
                                                setShowGifPicker(v => !v);
                                                setShowInputEmojiPicker(false);
                                            }}
                                            disabled={sending || cooldownSecs > 0}
                                            title="GIF"
                                            style={{ fontSize: 11.5, fontWeight: 800, letterSpacing: '-0.02em' }}
                                        >GIF</button>
                                    )}
                                    {showGifPicker && (appChat?.gifs ?? true) && (
                                        <GifPicker
                                            anchorRect={gifAnchorRect}
                                            onGifSelect={async (file) => {
                                                setShowGifPicker(false);
                                                followBottomRef.current = true;
                                                try {
                                                    await handleSendLibraryGif(file);
                                                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
                                                } catch (err: any) {
                                                    // This used to be a bare console.error, so every failure mode
                                                    // (upload rejected, size cap, no channel key, offline) looked
                                                    // identical from the user's side: the picker closes and nothing
                                                    // happens. Surface the real reason — a GIF send is a normal
                                                    // message send and deserves the same feedback as one.
                                                    console.error('[GifPicker] Failed to send GIF:', err);
                                                    toast.push({
                                                        kind: 'error',
                                                        title: i18n.t('Couldn\'t send GIF'),
                                                        message: err?.response?.data?.message || err?.message || i18n.t('The upload failed. Please try again.'),
                                                    });
                                                }
                                            }}
                                            onKlipySelect={async (ref) => {
                                                setShowGifPicker(false);
                                                followBottomRef.current = true;
                                                try {
                                                    await handleSendKlipyGif(ref);
                                                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
                                                } catch (err: any) {
                                                    console.error('[GifPicker] Failed to send KLIPY GIF:', err?.message);
                                                    toast.push({
                                                        kind: 'error',
                                                        title: i18n.t('Couldn\'t send GIF'),
                                                        message: err?.response?.data?.message || err?.message || i18n.t('Please try again.'),
                                                    });
                                                }
                                            }}
                                            onClose={() => { pickerJustClosedRef.current = true; setShowGifPicker(false); }}
                                        />
                                    )}
                                    {canSend && !botDm && !postBlockReason && (appChat?.stickers ?? true) && (
                                        <button
                                            ref={stickerButtonRef}
                                            type="button"
                                            className="cmp-ico cmp-extra"
                                            onClick={() => {
                                                // Opening it: load the label model now, while the user browses, so
                                                // the first sticker's label does not start with a cold model load.
                                                if (!stickerAnchorRect) warmSendClassifier();
                                                setStickerAnchorRect(r => (r ? null : stickerButtonRef.current?.getBoundingClientRect() ?? null));
                                                setShowGifPicker(false);
                                                setShowInputEmojiPicker(false);
                                            }}
                                            disabled={sending || cooldownSecs > 0}
                                            title={i18n.t('Stickers')}
                                            aria-label={i18n.t('Stickers')}
                                            aria-haspopup="dialog"
                                            aria-expanded={!!stickerAnchorRect}
                                        >
                                            <StickerIcon className="w-[18px] h-[18px]" />
                                        </button>
                                    )}
                                    {stickerAnchorRect && (
                                        <StickerPicker
                                            anchorRect={stickerAnchorRect}
                                            token={token}
                                            currentServerId={activeChannel?.server_id ?? null}
                                            servers={servers}
                                            onPick={async (pick) => {
                                                setStickerAnchorRect(null);
                                                followBottomRef.current = true;
                                                try {
                                                    await handleSendSticker(pick);
                                                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / Error); read defensively
                                                } catch (err: any) {
                                                    console.error('[StickerPicker] Failed to send sticker:', err?.message);
                                                    toast.push({
                                                        kind: 'error',
                                                        title: i18n.t('Couldn\'t send sticker'),
                                                        message: err?.response?.data?.message || err?.message || i18n.t('Please try again.'),
                                                    });
                                                }
                                                requestAnimationFrame(() => inputRef.current?.focus());
                                            }}
                                            onClose={() => { pickerJustClosedRef.current = true; setStickerAnchorRect(null); }}
                                        />
                                    )}
                                    {canSend && (
                                        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                                        <button ref={emojiButtonRef as any} type="button" className="cmp-ico" onClick={() => { setShowInputEmojiPicker(v => !v); setShowGifPicker(false); setStickerAnchorRect(null); }} disabled={sending || cooldownSecs > 0} title={i18n.t('Emoji')}>
                                            <Smile className="w-[18px] h-[18px]" />
                                        </button>
                                    )}
                                    {showInputEmojiPicker && (
                                        <EmojiPickerPopover
                                            anchorEl={emojiButtonRef.current}
                                            customEmojis={serverEmojis}
                                            serverContext={!!emojiServerId}
                                            token={token}
                                            otherServers={servers}
                                            currentServerId={emojiServerId}
                                            onEmojiSelect={(emoji) => {
                                                // Same clean-display-form rule as insertEmojiSuggestion: a
                                                // custom pick inserts ":name:" and registers the wire-token
                                                // substitution, rather than putting a raw UUID in the box.
                                                // The name is its underscore shortcode (a name stored before the
                                                // underscore rule never reaches the box with a space or dash).
                                                const pickedName = emoji.name ? toShortcode(emoji.name) : '';
                                                const displayText = emoji.native ?? (emoji.id && pickedName ? `:${pickedName}:` : null);
                                                if (!displayText) { setShowInputEmojiPicker(false); return; }
                                                if (!emoji.native && emoji.id && pickedName) {
                                                    emojiTokenMapRef.current[displayText] = `<:${pickedName}:${emoji.id}>`;
                                                }
                                                const ed = inputRef.current;
                                                if (ed) {
                                                    suppressTriggersRef.current = true;
                                                    try { ed.insertAtSelection(displayText); } finally { suppressTriggersRef.current = false; }
                                                    requestAnimationFrame(() => ed.focus());
                                                } else {
                                                    setInputText(prev => prev + displayText);
                                                }
                                                setShowInputEmojiPicker(false);
                                            }}
                                            onClose={() => { pickerJustClosedRef.current = true; setShowInputEmojiPicker(false); }}
                                        />
                                    )}
                                    {canSend && canAttach && !editingId && (appChat?.voice ?? true) && (() => {
                                        // Voice note: just left of Send. Same gates as the attach button
                                        // (ATTACH_FILES, can send, not mid-send / cooldown), plus: not in a
                                        // call on this device, not while slowmode is counting down. The
                                        // server rules judge the recording itself at send time.
                                        const why = inAnyCall ? 'You’re in a call. Voice messages are off until it ends.'
                                            : (activeChannel && slowLeftMs > 0) ? 'Slowmode is on. Wait for the timer.'
                                            : cooldownSecs > 0 ? 'Slow down a little.'
                                            : !bundleReady ? 'Establishing a secure session…'
                                            : null;
                                        return (
                                            <button
                                                type="button"
                                                className="cmp-ico cmp-mic cmp-extra"
                                                onClick={() => { if (!why && !sending) { setShowGifPicker(false); setShowInputEmojiPicker(false); setStickerAnchorRect(null); setVoiceOpen(true); } }}
                                                aria-disabled={why || sending ? true : undefined}
                                                disabled={voiceOpen}
                                                title={why ?? i18n.t('Record a voice message')}
                                                aria-label={why ? i18n.t('Record a voice message ({why})', { why }) : i18n.t('Record a voice message')}
                                                data-testid="composer-mic"
                                            >
                                                <Mic className="w-[18px] h-[18px]" />
                                            </button>
                                        );
                                    })()}
                                    {canSend && (() => {
                                        if (activeChannel && slowLeftMs > 0) return (
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: 40, height: 34, flexShrink: 0 }} data-testid="slowmode-chip">
                                                <SendRing leftMs={slowLeftMs} totalMs={Math.max(slowmodeSecs * 1000, slowLeftMs)} />
                                            </div>
                                        );
                                        if (cooldownSecs > 0) return (
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 34, height: 34, color: 'rgb(251,191,36)', fontWeight: 800, fontSize: 13, flexShrink: 0 }}>
                                                {cooldownSecs}
                                            </div>
                                        );
                                        // Greyed out because there is simply nothing to send: the
                                        // button stays CLICKABLE (aria-disabled, type=button — it can
                                        // never submit) so a mash of clicks can get a reaction
                                        // (onDisabledSendClick). Every other disabled reason (sending,
                                        // a blocked link) is a real `disabled`.
                                        const emptyOnly = !blockedByEmbed && !blockedByRules && !sending && !stagedFiles.length && !inputText.trim();
                                        const isDisabled = blockedByEmbed || blockedByRules || sending || emptyOnly;
                                        const counter = charCounter(inputText.length, MAX_TEXT_MESSAGE_LENGTH);
                                        const sulking = spamReaction?.stage === 'sulk' || spamReaction?.stage === 'keys';
                                        return (
                                            <>
                                                {counter && (
                                                    <span
                                                        className={`cmp-counter ${counter.full ? 'is-full' : counter.remaining <= MAX_TEXT_MESSAGE_LENGTH * 0.02 ? 'is-near' : ''}`}
                                                        aria-hidden="true"
                                                        data-char-counter=""
                                                    >
                                                        {(counter.full ? i18n.t('Limit reached') : i18n.t('{remaining} left', { remaining: counter.remaining.toLocaleString('en-US') }))}
                                                    </span>
                                                )}
                                                <span className="sr-only" role="status">{(counter?.full ? i18n.t('Character limit reached') : '')}</span>
                                                <span className="cmp-send-wrap">
                                                    {sendChime > 0 && <SendChime key={sendChime} />}
                                                    {spamReaction && <SendSpamReaction key={spamReaction.n} stage={spamReaction.stage} line={spamReaction.line} />}
                                                    <button
                                                        type={emptyOnly ? 'button' : 'submit'}
                                                        disabled={isDisabled && !emptyOnly}
                                                        aria-disabled={emptyOnly ? true : undefined}
                                                        onClick={emptyOnly ? onDisabledSendClick : undefined}
                                                        className={`cl-send-btn${spamReaction?.stage === 'wobble' ? ' spam-wobble' : ''}${sulking ? ' spam-sulk' : ''}`}
                                                        title={blockedByRules ? (composerRules.note?.text ?? i18n.t('A server rule stops this message.')) : blockedByEmbed ? i18n.t('Remove the URL to send.') : i18n.t('Send')}
                                                        aria-label={i18n.t('Send')}
                                                    >
                                                        <Send ref={sendIcoRef as React.Ref<SVGSVGElement>} className="cl-ico w-[17px] h-[17px]" style={{ marginRight: 1, marginTop: 1 }} />
                                                    </button>
                                                </span>
                                            </>
                                        );
                                    })()}
                                </div>
                            </form>
                        </div>
                    </div>
                )}
            </div>

            <SafetyVerificationModal
                isOpen={safetyModalOpen}
                onClose={() => setSafetyModalOpen(false)}
                myUserId={myUserId}
                myDeviceId={deviceId}
                remoteUserId={activeChat.other_user_id || ''}
                remoteUsername={activeChat.title || 'User'}
                token={token}
                onResolved={() => { if (activeChat.other_user_id) onKeyChangeResolved?.(activeChat.other_user_id); }}
                // Only offered on a real 1:1 conversation — a safety code
                // commits to ONE account's key set, so "send it here" is only
                // meaningful where there is a single other party to compare it.
                onSendCode={activeChat.type === 'dm' ? handleSendSafetyNumber : undefined}
                // Drives the modal's explicit "Dismiss this warning" action.
                // Now that a warning survives a restart, that action is what
                // guarantees the user can never be stranded with one — the
                // modal's other resolutions all need a live key fetch that is
                // unavailable offline, and absent by definition for the
                // `unattributed` verdict.
                activeWarning={
                    activeChat.other_user_id && keyChangedSenders?.has(activeChat.other_user_id)
                        ? (senderWarnings[activeChat.other_user_id] ?? 'key_changed')
                        : null
                }
            />

            {groupSettingsOpen && activeChat.type === 'group' && (
                <GroupSettingsModal
                    conversationId={activeChat.id}
                    conversationTitle={activeChat.title || 'Group Chat'}
                    avatarUrl={activeChat.avatar_url}
                    onClose={() => setGroupSettingsOpen(false)}
                    onGroupLeft={() => {
                        setGroupSettingsOpen(false);
                        window.location.reload();
                    }}
                />
            )}

            {/* Block / remove-friend confirmation (DM header menu). */}
            {friendAction && (
                <FriendActionDialog
                    kind={friendAction.kind}
                    userId={friendAction.userId}
                    username={friendAction.username}
                    token={token}
                    onConfirm={friendAction.onConfirm}
                    onClose={() => setFriendAction(null)}
                />
            )}


            {/* Big-room @everyone / @here: asked before the send (handleSendAll).
                Cancel leaves the draft exactly as typed and hands focus back to
                the composer; "Send to everyone" re-enters the send, confirmed. */}
            {everyoneAsk && (
                <EveryoneConfirmDialog
                    kind={everyoneAsk.kind}
                    memberCount={everyoneAsk.count}
                    onCancel={() => {
                        setEveryoneAsk(null);
                        window.setTimeout(() => inputRef.current?.focus(), 0);
                    }}
                    onConfirm={() => {
                        setEveryoneAsk(null);
                        void handleSendAllRef.current?.(undefined, { everyoneConfirmed: true });
                    }}
                />
            )}

            {/* Message-delete confirmation. No message → the compact, centred
                yes/no layout. */}
            {pendingDelete && (
                <ConfirmDialog
                    title={pendingDelete.copy.title}
                    confirmLabel={pendingDelete.copy.confirmLabel}
                    hint={<><span className="dlg-kbd" aria-hidden="true"><ArrowBigUp size={12} strokeWidth={2.4} /></span>{pendingDelete.copy.hint}</>}
                    onConfirm={() => { performDelete(pendingDelete.msgId); setPendingDelete(null); }}
                    onCancel={() => setPendingDelete(null)}
                />
            )}

            {/* Reaction "who reacted" tooltip — portal so it's never clipped */}
            {reactionTooltip && (
                <ReactorsTooltip
                    tip={reactionTooltip}
                    glyph={renderReactionGlyph(reactionTooltip.emoji, resolveEmoji, token, serverEmojisLoading, noServerEmojiContext)}
                />
            )}

            {/* Portal: render the pinned panel into the Pane 4 target div in Dashboard.
                This keeps all ChatPane state (objectUrls, deviceToUsername, etc.) available
                while placing the panel visually inside the right-hand context sidebar.
                Works during calls too — the pinned panel appears above the call video/members.

                Gated on `pinnedPanelMounted`, not `pinnedSidebarExpanded` directly, so the
                panel stays portalled for its exit animation (see the state machine above).
                While open, `pinnedPanelElementRef` is refreshed with live props every render;
                once closing starts we stop refreshing it and instead clone the last live
                element with `closing: true` — the fade-out shows exactly what the user had
                open (same scroll position, same in-progress search) rather than snapping to
                whatever the now-closed parent's live props became. */}
            {pinnedPanelMounted && (() => {
                const root = document.getElementById('pinned-panel-root');
                if (pinnedSidebarExpanded) {
                    pinnedPanelElementRef.current = (
                        <PinnedMessagesPanel
                            messages={messages}
                            pinnedMsgIds={pinnedMsgIds}
                            objectUrls={objectUrls}
                            searchQuery={pinnedSearchQuery}
                            onJumpTo={(id) => { onTogglePinnedSidebar(); jumpToMessage(id); }}
                            onUnpin={(id) => onUnpinMessage(id)}
                            /* Channel: server-shared pin, requires MANAGE_MESSAGES — same
                               gate as the Pin/Unpin button in the hover toolbar and context
                               menu above. DM/group: a local bookmark anyone can toggle.
                               canPinInThisChat (canPinMessage, messageMenuGating.ts) is the
                               single source of truth for this exact rule — reuse it instead
                               of re-deriving it inline a third time. */
                            canUnpin={canPinInThisChat}
                            onClose={onTogglePinnedSidebar}
                            deviceToUsername={deviceToUsername}
                            userIdToUsername={userIdToUsername}
                            deviceToAvatar={deviceToAvatar}
                            userIdToAvatar={userIdToAvatar}
                            myDeviceIds={myDeviceIds}
                            token={token}
                            isInline
                            onReport={onReport ? (uid, uname, snippet, message) => onReport(uid, uname, snippet, message && activeChannel && message.id && /^[0-9a-f-]{36}$/i.test(message.id)
                                // A pinned message in a server channel: the report can ALSO reach this server's moderators, exactly like
                                // "Report Message" on the message itself (it used to go to Cipherline's team only).
                                ? { ...message, channelId: activeChannel.channel_id, serverId: activeChannel.server_id, serverName: servers.find(sv => sv.server_id === activeChannel.server_id)?.name ?? null }
                                : message) : undefined}
                            closing={false}
                        />
                    );
                }
                if (!root || !pinnedPanelElementRef.current) return null;
                const element = pinnedSidebarExpanded
                    ? pinnedPanelElementRef.current
                    : React.cloneElement(pinnedPanelElementRef.current, { closing: true });
                return createPortal(element, root);
            })()}
        </div>
    );
};

export default ChatPane;
