// MUST stay the first import: it names the app before anything can resolve a path, which is what fixes the
// userData folder (electron/app-identity.ts; the 2026-12-02 "desktop" folder incident).
import './app-identity-init';
import { app, crashReporter, BrowserWindow, Notification, ipcMain, desktopCapturer, session, dialog, net, powerMonitor, shell, globalShortcut, Menu, MenuItem, clipboard, nativeImage, systemPreferences, screen, sharedTexture, powerSaveBlocker } from 'electron';
// clmedia:// (link-embed media streaming, electron/media-embed/media-protocol.ts).
import { protocol } from 'electron';
import {
  createHdrShareController, decideHdrShare, parseHdrDisplays, parseHdrSharePref, parseNumberEnv,
  screenIndexFromSourceId, type HdrNative, type SharedTextureLike,
} from './hdr-share';
import * as http from 'http';
import * as https from 'https';
import { assertPublicHttpUrl, assertRemoteImageUrlShape, pinnedLookup } from './net-guard';
import { appOriginsFor, decidePermissionCheck, decidePermissionRequest } from './permission-policy';
import { isPathInside } from './path-containment';
import { isImmutableAsset, etagFor, etagMatches, IMMUTABLE as CACHE_IMMUTABLE, REVALIDATE as CACHE_REVALIDATE } from './static-cache';
import { writePrivatePage } from './private-page-file';
import { parseInviteUrl, parseInviteSecretFromUrl, parseReferralUrl, parseThemeDeepLink, parseDiscoverUrl, extractDeepLinkFromArgv, externalUrlToOpen } from './deep-link';
import { createAppLinkOpener } from './miniapps/app-links';
import { decideSmokeTestMode } from './smoke-mode';
import { stripDebugSwitches } from './debug-switches';
import { installSmokeReporter } from './smoke-report';
import {
  decideUpdateSurvivalMode, hasUserDataDirArg, installUpdateSurvivalHook, readUpdateSurvivalProbe, readUpdateSurvivalRoot, UPDATE_SURVIVAL_PORT,
} from './update-survival';
import { assertRendererPath, parsePickedDirs, PICKED_DIRS_STORE_KEY, type RendererFsOp } from './fs-confinement';
import { devUploadTrustedCas } from './dev-upload-tls';
import type { AppUpdater } from 'electron-updater';
import * as path from 'path';
import * as fs from 'fs';
import { findInstalledNext, commandPointsAt, commandFor } from './protocol-owner';
import { execFile, spawn as spawnChild } from 'child_process';
import { collectAudioOutputFacts } from './audio-output-facts';
import * as os from 'os';
import * as nodeCrypto from 'crypto';
import { signRuleSetBytes } from './ruleset-sign';
import { getLocalIdentityPub, migrateSpkPubIfMissing, ensureSignalIdentity, signIdentityMessage, signIdentityDigest, retainedSignedPrekeyPrivs, generateRotationBundle, lowestHeldOtpId, type StatusAwareRotationOptions } from './signal-identity';
import { SpkCandidateOrder } from './spk-candidates';
import { appCrypto, registerAppCryptoIpc } from './app-crypto-ipc';
import { MediaSessionReader } from './media-session';
import { MediaWatcher, parseWatchOpts, describeRead, describeWatch } from './media-watch';
import { MusicPresenceProbe } from './music-detect';
import { detectCurrentGame, getCurrentGameCached, getRunningProcessList, setCustomGames, setIgnoredProcesses, resetHeuristicSessions, nextGamePollDelayMs, GAME_POLL_MS, GAME_POLL_SETTLE_MS, getSteamAppId, peekDetectedGame, gameNameForProcess, isProcessIgnored, isGameNameIgnored, type DetectedGame } from './game-detector';
import { RpcIpcServer } from './rpc-ipc-server';
import { rpcAppName, isKnownRpcGameName } from './rpc-app-names';
import { gameNameKey, type RpcPresence } from './rpc-activity';
import { mergeGameActivity, activityKey, processNameForPid, senderAlias, HeldHintTracker, RpcListenerGate, type GameActivity } from './rich-presence';
import { GameArtResolver, type ImageLike } from './game-art';
import { secureStore } from './storage';
import { resetChannelReplayForNewKey } from './channel-replay';
import { PROXY_SETTINGS_FILENAME, PROXY_PASSWORD_KEY, PROXY_CALLS_NOTE, DEFAULT_PROXY, readProxyFile, writeProxyFile, validateProxyConfig, proxySwitches, proxyActive, proxyNeedsRelay, proxyServerUrl, isValidProxySecret, type ProxyConfig } from './proxy-settings';
import { startSocksRelay, socks5Connect, SocksHttpsAgent, type Upstream } from './proxy-relay';
import { showKeyringNotice } from './keyring-notice';
import { keyringPreflight } from './keyring-preflight';
import { busctlExec } from './keyring-bus';
import { probeWallet } from './keyring-probe';
import { AUTO_RETRY_ARG, shouldWatchWallet, startWalletWatcher, type WalletWatcher } from './keyring-autoretry';
import { OSCRYPT_REPAIR_RELAUNCH_ARG, shouldRelaunchAfterOsCryptRepair } from './oscrypt-duplicate-repair';
import { keyringNoticeGuard } from './keyring-notice-guard';
import { readPin, writePin, decidePasswordStore, backendToPin, nextBackendToTry, withTryArgs } from './keyring-backend-pin';
import { clearMarker, readBootId, readMarker, shouldPreannounce, writeMarker } from './keyring-marker';
import { registerDiscordImportIpc } from './discord-import/ipc';
import { registerLinkEmbedIpc } from './media-embed/ipc';
import { attachHtmlFullscreen, type HtmlFullscreenHandle } from './html-fullscreen';
import { createCallPopout, type CallPopoutHost } from './call-popout';
import { approveAtPayPal, isPayPalStartUrl } from './paypal-window';
import { createPaymentWindows } from './payment-windows';
import { popoutMay } from './call-popout-policy';
import { MediaRegistry, CLMEDIA_SCHEME } from './media-embed/media-registry';
import { createClmediaHandler } from './media-embed/media-protocol';
import { youTubePlayerReferer } from './media-embed/youtube-referer';
import { registerUnfurlIpc } from './unfurl/ipc';
import { createPageSnapshotter } from './unfurl/page-snapshot';
import { createQuitGuard, shouldAskBeforeClose } from './discord-import/quit-guard';
import { KEYRING_ACTION_CHANNEL, KEYRING_RETRY_COOLDOWN_MS, KEYRING_STATUS_CHANNEL, parseKeyringAction, relaunchOptions } from './keyring-ipc';
import { getStorageBootState } from './storage-boot';
import { registerStorageLocationIpc } from './storage-location-ipc';
import { StoreSafety } from './store-safety';
import { registerStoreSafetyIpc } from './store-safety-ipc';
import { shouldShowKeyProtectionNotice, keyProtectionNoticeToken } from './key-protection';
import { KvCrypto } from './kv-crypto';
import { isRendererSecureKey, filterRendererSecureKeys } from './secure-store-policy';
import {
  deriveRecoveryApprovalKeypair, approvalDecisionMessage, linkApproveMessage,
  recoveryCommitMessage, recoveryProofMessage,
} from './device-approval-keys';
import { createRecoveryKeyGate } from './recovery-key-gate';
import { createVaultGate, type VaultConfirmKind } from './vault-reset-gate';
import { createApprovalSignGate, approvalQuestion } from './device-approval-sign-gate';
import { startOAuth, getAccessToken, revokeTokens, getLinkedAccount, getCachedFolderId, setCachedFolderId } from './googleDriveAuth';
import { createDriveApi } from './drive-api';
import { checkUploadUrl, devUploadHosts } from './upload-host-policy';
import { createCaptureConsent, describePrompt, isCaptureSourceId, type ConsentPrompt } from './capture-consent';
import { isPortalSourceId, portalCaptureVideo, PORTAL_SOURCE_NAME } from './portal-source';
import { createPortalPicks, planPortalPick, pickFromListing } from './portal-pick';
import { createAppAudio, authorizeAppStart } from './app-audio';
import { createQuickShareForegroundStore, hasForegroundCandidate, resolveForegroundSource } from './quick-share-foreground';
import { uploadFileResumable, downloadFileToPath, request as driveRequest } from './driveTransfer';
import { effectiveDisplayHz } from './wayland-refresh';
import { showAnnotationOverlay, hideAnnotationOverlay, pushAnnotationOverlayDelta, setAnnotationOverlayNative, setAnnotationOverlayEndedListener, annotationOverlayPrecheck, getWaylandDisplayRefresh, type OverlayDelta, type OverlayShowResult } from './annotation-overlay';
import { thumbnailJpegDataUrl } from './thumbnailDataUrl';
import { createDesktopSourcesBroker, DESKTOP_SOURCES_TIMEOUT_MS } from './desktop-sources';
import { parseAttributionClipboard, parseAttributionArgv } from './attribution-link';
import {
  showNotification,
  closeAllNotifications,
  registerNotificationReplyBridge,
  markRendererReplyListenerLost,
} from './notifications';
import { setBadgeCount, flashTaskbar, applyWindowsCallOverlay } from './badge';
import { lockPageZoom, setIntendedZoomFactor, resetZoomToIntended } from './page-zoom-lock';
import { createUiScaleController, isUiScaleStep, UI_SCALE_STORE_KEY, type UiScaleController, type UiScaleState } from './ui-scale';
import { setupTray, updateTrayMenu, getTray, setTrayCallState, setTrayQuitConfirm } from './tray';
import type { TrayMenuState } from './tray';
import { THEME_STORE_KEY, bootPalette, isBootThemePreference, type BootPalette } from './theme-boot';
import { callPopoutChromeFor, titleBarOverlayFor } from './window-chrome';
import { NIGHT_DIVE_CHANNEL, createNightDiveState, titleBarColoursFor } from './night-dive-chrome';
import {
  CUSTOM_THEME_PREF, THEME_CUSTOM_STORE_KEY, createWindowThemePreview, paletteForState, parseCustomBootPayload,
  readDeviceThemeStateWithCustom, type CustomAwareThemeState,
} from './theme-custom-boot';

/** A preference (and custom-theme copy) set this session: kept in memory too, so a locked store still shows it. */
let sessionThemePref: string | null = null;
let sessionThemeCustom: string | null = null;

/** The device's theme: the stored preference, `system` resolved with nativeTheme, `custom` with its stored copy. */
function deviceThemeState(): CustomAwareThemeState {
  const systemDark = (() => { try { return nativeTheme.shouldUseDarkColors; } catch { return true; } })();
  // `system` picks High contrast when the OS asks for more contrast: Windows
  // High Contrast (forced colours) or macOS Increase contrast (theme-boot.ts).
  const systemMoreContrast = (() => {
    try { return nativeTheme.shouldUseHighContrastColors || nativeTheme.inForcedColorsMode === true; } catch { return false; }
  })();
  if (sessionThemePref) return readDeviceThemeStateWithCustom(() => sessionThemePref, () => sessionThemeCustom, systemDark, systemMoreContrast);
  return readDeviceThemeStateWithCustom(() => secureStore.get(THEME_STORE_KEY), () => secureStore.get(THEME_CUSTOM_STORE_KEY), systemDark, systemMoreContrast);
}

/**
 * The renderer's night dive (00:00-05:00 in plain Dark darkens the app's title
 * bar): memory only, reset on every page load. The caption overlay follows it
 * (electron/night-dive-chrome.ts has the why and the colour).
 */
const nightDive = createNightDiveState();

/** Window background + the native caption overlay (Windows and Linux; electron/window-chrome.ts). */
function paintWindowColors(colors: BootPalette): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try { mainWindow.setBackgroundColor(colors.windowBackground); } catch { /* tearing down */ }
  const overlay = titleBarOverlayFor(process.platform, titleBarColoursFor(colors, nightDive.active()));
  if (overlay) {
    try { mainWindow.setTitleBarOverlay(overlay); } catch { /* no overlay */ }
  }
  callPopoutHost?.repaint();
}

/**
 * A live theme PREVIEW (renderer: src/theme/engine.ts startThemePreview).
 * Memory only and never stored: theme:preview paints it, theme:preview-end and
 * any page (re)load drop it and repaint the device's real theme. While it is up
 * a real theme change still updates the store and the renderer, but leaves the
 * window colours on the preview.
 */
const windowThemePreview = createWindowThemePreview(paintWindowColors, () => paletteForState(deviceThemeState(), bootPalette));

/** Repaint the device's real theme colours, unless a live preview owns the window. */
function repaintWindowColors(): void {
  if (!windowThemePreview.active()) paintWindowColors(paletteForState(deviceThemeState(), bootPalette));
}

/** Repaint what main owns (window background, Windows caption overlay) and tell the renderer. */
function paintWindowTheme(state: CustomAwareThemeState): void {
  if (!windowThemePreview.active()) paintWindowColors(paletteForState(state, bootPalette));
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try { mainWindow.webContents.send('theme:changed', state); } catch { /* tearing down */ }
}

import {
  loginItemTarget,
  electronLoginItemQuery,
  electronLoginItemSettings,
  interpretElectronLoginItem,
  windowsLoginItemNeedsRetrofit,
  leftoverWindowsLaunchItemNames,
  xdgAutostartPath,
  interpretXdgEntry,
  shouldApplyLoginDefault,
  wasLaunchedAtLogin,
  keepLoginWindowUnmapped,
  shouldStartMinimized,
  shouldHideToTrayOnClose,
  resolveBoolPref,
  encodeBoolPref,
  DEFAULT_START_MINIMIZED,
  DEFAULT_MINIMIZE_TO_TRAY,
  type LoginItemTarget,
  type LoginItemState,
} from './login-item';
import { setXdgAutostart, reconcileXdgAutostart } from './linux-autostart';
import { ensureMainDesktopEntry, MAIN_DESKTOP_FILE } from './linux-identity';
import { encryptForDevices, validateConversationId, decryptWithRetainedSpks, encryptChannelMessage, decryptChannelMessage, flushReplayCache, type DevicePub } from './e2ee-engine';
import { setChannelKey, getChannelKey, getLatestEpoch, getLatestEpochRotatesAt, isValidChannelId, listChannelEpochs, exportAllChannelKeys, installTransferredChannelKeys, rotateChannelKey, pruneOldKeys, getChannelKeyFingerprint, listChannelEpochFingerprints, discardChannelKey, discardChannelKeyIfFingerprint, setProtectedEpochs } from './channel-keys';
import { makeHistoryLink, openHistoryLink, makeInviteCopy, openInviteCopy, fingerprintOfKey } from './key-links';
import { deriveFromAnchor, makeInviteAnchor, openInviteAnchor, newInviteSecret } from './server-key';
import { installerSplashHtml } from './installer-splash';
import { shouldGiveUpOnCrashLoop } from './crashLoopPolicy';
import { CrashStrikeStore } from './crash-strike';
import { newestDumpSignature, pruneDumps } from './crash-dumps';
import { watchLinuxScreenLock } from './linux-screensaver';
import { showAndFocusWindow } from './window-focus';
import {
  FOCUS_ENDPOINT,
  isTrustedHandoffRequest,
  decodeHandoffBody,
  handoffResponseBody,
  handOffToRunningInstance,
  isExpectedLoopbackHost,
  MAX_HANDOFF_BODY,
} from './instance-handoff';
import {
  onUpdateAvailable,
  onDownloadProgress,
  onUpdateDownloaded,
  onUpdateNotAvailable,
  onUpdateError,
  onInstallError,
  classifyUpdateError,
  classifyInstallError,
  linuxPackageKind,
  debDownloadUrl,
  isUpdateInFlight,
  updaterErrorDetail,
  toDiagnosticDetail,
  parseUpdaterCacheDirName,
  pendingUpdateCacheDir,
  pickDownloadUrl,
  UPDATE_BASE_URL,
  RETRY_DELAYS_MS,
  type LinuxPackageKind,
  type UpdateState as UpdateStateT,
  type UpdateFileInfo as UpdateFileInfoT,
} from './updater-state';
import { UpdateCheckScheduler, type CheckReason } from './update-check-scheduler';
import { UpdateInstallCoordinator, INSTALL_ATTEMPT_FILE, INSTALL_WATCHDOG_MS } from './update-install';
import { UpdateQuitGate, canStartInstall, closeMayBeVetoed } from './update-quit';
import { checkMacInstallLocation, macInstallProblemText } from './mac-install-location';
import { ApplyingUpdatePopup } from './update-applying';
import { isNextHandoverUpdate, runHandover, clearLeftoverExport, feedChannelFor, releaseChannelOf, EXPORT_FILE as NEXT_HANDOVER_FILE, ATTEMPTS_FILE as NEXT_HANDOVER_ATTEMPTS_FILE } from './next-handover';
import { openApplyingUpdateWindow } from './applying-update-window';
import { createAuthenticodeVerifier } from './authenticode-verify';
import { UPDATE_MANIFEST_PUBLIC_KEYS, REQUIRE_MANIFEST_SIG, type ManifestChannel } from './update-manifest-keys';
import { isManifestSignatureRequired, ManifestVerificationError } from './update-manifest-signature';
import { createMainErrorHandler, networkErrorCode, updaterErrorCode } from './net-error';
import { createHandledUpdateCheck } from './update-check';
import { withManifestSignatureCheck, describeManifestReport, type GenericProviderCtor } from './signed-update-provider';
import {
  decideGlobalShortcutMode, statusAfterPortalSetup, sanitizeDesktopName, withPortalResult,
  type GlobalShortcutStatus, type PortalProbeResult,
} from './global-shortcut-mode';
import { buildGlobalShortcutsReport, type GlobalShortcutSyncRecord } from './global-shortcut-report';
import { probeGlobalShortcutsPortal } from './global-shortcut-portal';
import {
  WaylandGlobalShortcuts, buildPortalShortcuts, acceleratorToPortalTrigger, ACTION_DESCRIPTIONS, ensureDesktopEntry, dbusSessionBus, cleanupLegacyKdeComponent, PORTAL_APP_ID,
} from './wayland-global-shortcuts';
import { validateGlobalShortcutMap } from './global-shortcut-payload';
import { GlobalHoldKeyWatcher, ForegroundElevationMonitor, holdKeyBackend, holdKeySupport, supportFromResult, backendName, isHoldSlot, comboToAccelerator, HOLD_SLOTS, type HoldSlot, type GlobalPttResult } from './global-ptt';
import { isTrustedSenderUrl, channelRequiresSenderCheck } from './ipc-guard';
import { CLAPP_PRIVILEGED_SCHEME, installMiniapps } from './miniapps/register';
import { APP_BLINK_FEATURE } from './miniapps/member-input';
import { validateClipboardPng } from './clipboard-image';
import {
  buildChromiumMediaSwitches, captureLogSwitches, expectedScreenCapturer, captureFpsCeiling, isNativeWaylandClient, capturesViaPortal, portalRestoreMode,
  windowsBuildFromRelease, parseCaptureTimingLog, validateCaptureTimingWindow, summarizeGpuDevices,
  decideAutoScreenCapturer, linuxSessionInfo, gpuTopologyFromInfo, parseGpuTopologyHint, serializeGpuTopologyHint,
  resolveCapturedDisplayHz, GPU_TOPOLOGY_FILENAME, GPU_TOPOLOGY_MAX_BYTES,
  pickerEnumeration, parseSourcesHelperFailure, serializeSourcesHelperFailure,
  SOURCES_HELPER_FAILURE_FILENAME, SOURCES_HELPER_FAILURE_MAX_BYTES,
} from './capture-flags';
import { createSourcesHelperClient, launchSourcesHelper } from './sources-helper-client';
import { SOURCES_HELPER_FLAG, type ListedSource } from './sources-helper-protocol';
import {
  STARTUP_FLAGS_FILENAME, CAPTURE_LOG_FILENAME, CAPTURE_LOG_MAX_BYTES, DEFAULT_STARTUP_FLAGS,
  readStartupFlagsFile, writeStartupFlagsFile, resolveStartupFlags, validateStartupFlagsPatch,
  prepareCaptureLogFiles, enforceCaptureLogCap,
} from './startup-flags';
import { freezeMonitor, DETAIL_RE as FREEZE_DETAIL_RE } from './freeze-monitor';
import { totalMemoryMb, shouldCaptureMemHigh, writeMemHigh, takeMemHigh, fitRow, MEM_HIGH_FILE } from './memory-high';
import { startMainLoopDiagnostics } from './main-loop-diagnostics';
import { startStallStackWatch } from './stall-stack';
import {
  validateCallMediaActive, CallPriorityBooster, PRIORITY_REAPPLY_MS,
} from './gaming-video-mode';
import { GPU_PREFERENCE_MARKER_FILENAME, HIGH_PERFORMANCE_GPU_SWITCH, activeGpuVendor, ensureHighPerformancePreference, highPerformanceGpuSwitches } from './hybrid-gpu';
import { launchThrottleSwitches, validateShareActive, validateCameraActive, applyGamingSetting, ShareBoostController, PowerThrottleOptOut, GpuSchedulingBoost, boostProcFromMetric, type SharePowerReport, type GpuSchedReport } from './share-boost';
import {
  validateForegroundRequest, describeForeground, foregroundAnswerWithoutAddon,
} from './share-foreground';
import { chromiumLoopbackAudioMode } from './share-platform';
import { warnIfAppImageUnsandboxed } from './linux-sandbox';
import {
  decideLinuxHwEncode, parseLinuxHwEncodeMode, LINUX_HW_ENCODE_ENV, LINUX_HW_ENCODE_LEDGER_FILENAME,
  readLinuxHwEncodeLedgerFile, writeLinuxHwEncodeLedgerFile, clearLinuxHwEncodeLedgerFile,
  recordLinuxHwEncodeFailure, isLinuxHwEncodeLockedOut, isLinuxHwEncodeFailureKind, activeLedgerEntries, LinuxHwEncodeFailureGate, isGpuCrashForHwEncode,
  type LinuxHwEncodeFailureKind,
} from './linux-video-encode';
import {
  decideLinuxHwDecode, parseLinuxHwDecodeMode, probeLinuxGpus, LINUX_HW_DECODE_ENV, LINUX_HW_DECODE_LEDGER_FILENAME,
  readLinuxHwDecodeLedgerFile, writeLinuxHwDecodeLedgerFile, clearLinuxHwDecodeLedgerFile,
  recordLinuxHwDecodeFailure, isLinuxHwDecodeLockedOut, activeDecodeLedgerEntries, LinuxHwDecodeFailureGate, isGpuCrashForHwDecode,
} from './linux-video-decode';
import { computeNvidiaVaapiStatus, installNvidiaVaapiDriver, type NvidiaVaapiStatus } from './nvidia-vaapi-install';
import { computeVideoEncodeDriverStatus, detectEncodeGap, installVideoEncodeDriver, runListVa, NONE_ENCODE_STATUS, type EncodeGap, type VideoEncodeDriverStatus } from './video-encode-driver';
import { parseScreenSourceIndex, parseWindowSourceHandle, cleanRect, cleanWindowInfo, type WindowInfo } from './annotation-overlay-target';
import { PowerCoordinator, type PowerSignal } from './power-events';
import { wireWindowDiagnostics, summarizeAppMetrics, summarizeGpuFeatureStatus, describeChildProcessGone } from './lifecycle-diagnostics';
import {
  GpuRestartLedger, gpuRestartFromChildGone, gpuCrashSignature, parseGpuRecoveryReport,
  GPU_RESTARTED_CHANNEL, GPU_RECOVERY_OUTCOME_CHANNEL,
} from './gpu-restart';
import { powChallengeToHash } from './pow-challenge';
import {
  PendingCrashStore, mainScrubber, parseSignatures, buildSystemInfo,
  reportChannel, validateReportFile, defaultReportFileName, UNCLEAN_EXIT_MARKER_FILE,
  isOsSessionEndExit,
  type GpuInfoLike, type CrashInfoLike,
} from './diagnostics';
import { AddonOffload } from './addon-offload';
import { MainWatchdog, FREEZE_RECORD_FILE, crashFromFreezeRecord, parseFreezeRecord, isSlowQuitRecord } from './freeze-evidence';
import { PrevSessionWriter, PREV_SESSION_FILE, consumePreviousSessionFile } from './previous-session';
import { classifyEnvNow, deadSessionFrom } from './unclean-exit-classify';
import { UncleanLedgerStore, UNCLEAN_LEDGER_FILE, judgeUncleanExit, suppressedCounts, withDismissed, withReviewed } from './unclean-exit-ledger';
import { SessionLifecycle, crashRecordFor, type CrashEvent, type QuitTrigger } from './session-lifecycle';
import { beginLinkSession, bindLinkSession, openActiveLinkSession, endLinkSession, sealLinkGrant, type LinkGrantPayload } from './link-grant';
import { createNearBridge, NEAR_ACTIONS } from './near-bridge';
import { sweepNearSpool } from './near-spool';
import { createNearTrail } from './near-diag';
import { resolveNearHelper } from './near-helper-path';
import { resolveWinHelper } from './win-helper-path';
import { WinHelperClient } from './win-helper';
import { setWinHelperBinary, setWinSys, winHelperBinary, winSys } from './win-sys';
import { applyAvatarKey } from './avatar-key-policy';
import { isNativeShareEncoderEnabled } from './native-share-encoder';
import { registerNativeShareIpc } from './native-share-ipc';
import { resolveNativeShareHelper, allowNativeShareTestBackend } from './native-share-helper-path';
import { MessageChannelMain, utilityProcess } from 'electron';
// Settings → Appearance → Theme → Sync with system (theme-boot.ts).
import { nativeTheme } from 'electron';
import { registerAudioEngineIpc, type AudioEngineController } from './audio-engine-ipc';
import { installRenumberBridge } from './renumber-bridge';
import {
  STAGING_VERIFIER, verifyPassword, isAcceptablePasswordInput, createAttemptLimiter,
  readUnlockFileSync, removeUnlockFile, UNLOCK_FILENAME, PREVIEW_UNLOCK_FILENAME,
  STAGING_UNLOCK_STORE_KEY, PREVIEW_UNLOCK_STORE_KEY, serializeUnlockMarker, resolveRememberedUnlock,
  resolveStagingLockMode, decideSetChannel, STAGING_LOCKED_ERROR,
  type StagingLockStatus, type StagingUnlockResult,
} from './staging-lock';
import { installStdioGuard } from './stdio-guard';
import { CALL_SERVER_CSP_CONNECT } from './call-server-hosts';

// First statement after the imports: a broken stdout/stderr pipe (app launched from a terminal that
// closed) must never become an uncaught `write EPIPE` that kills the main process.
installStdioGuard();

// ── MED-3: ONE dev/prod switch, anchored to app.isPackaged ─────────────────
//
// Every dev-vs-prod security decision in this file used to key off the
// presence of `VITE_DEV_SERVER_URL`: IPC sender trust, navigation pinning,
// redirect pinning, the CSP's `unsafe-eval`/`unsafe-inline`, upload TLS
// verification (since replaced by a verifying dev trust store), the updater, and DevTools.
// Setting a user-level environment variable on Windows needs no elevation, so
// one `setx VITE_DEV_SERVER_URL ...` turned all six off at once in a shipped
// build. `app.isPackaged` cannot be set from the environment — it is derived
// from the executable Electron is running as — so it is the only honest
// answer to "is this a real install?".
//
// The rule now: a relaxation requires BOTH a non-packaged build AND (where the
// relaxation is about talking to the dev server) the dev URL. Reading
// `process.env.VITE_DEV_SERVER_URL` anywhere else in this file is a bug —
// use `DEV_SERVER_URL`.
//
// Dev workflow is unchanged: `npm run dev:windows` runs `electron .`
// unpackaged, so `app.isPackaged` is false and `DEV_SERVER_URL` is exactly the
// env value it has always been. What changed is only the packaged case, where
// the variable is now ignored.
const IS_PACKAGED = app.isPackaged;

// Windows: every question the app asks the OS (running programs, window state, Now Playing, update signature, the per-app GPU
// preference) is answered by ONE signed Rust helper, win-helper.exe (apps/desktop-host/win-helper), never by PowerShell, cmd,
// tasklist, wmic or reg.exe: a hidden script host is what behavioural security engines call malware. Missing / crashed helper =
// "nothing detected" (fail soft; the update-signature check fails CLOSED instead, see authenticode-verify.ts).
const winHelperClient = process.platform === 'win32' ? new WinHelperClient() : null;
if (process.platform === 'win32') {
  setWinHelperBinary(() => resolveWinHelper({
    isPackaged: IS_PACKAGED,
    envHelper: process.env.CIPHERLINE_WIN_HELPER,
    resourcesPath: process.resourcesPath,
    devTargetDir: path.join(__dirname, '../../desktop-host/win-helper/target'),
    // an empty file is never a helper (scripts/build-win-helper.sh packages nothing when the build failed)
    exists: (p) => { try { return fs.statSync(p).size > 0; } catch { return false; } },
  })?.path ?? null);
  setWinSys(winHelperClient);
  app.on('will-quit', () => winHelperClient?.stop());
}
const DEV_SERVER_URL: string | undefined =
  IS_PACKAGED ? undefined : (process.env.VITE_DEV_SERVER_URL || undefined);
// E-7: the env var alone does not select smoke mode in a packaged build — see
// smoke-mode.ts. storage.ts makes the same decision with the same function.
const IS_SMOKE_TEST = decideSmokeTestMode(process.env, process.argv, IS_PACKAGED);
// First mark of the start-up timeline (Cipherline Next logs the same name): the main module body is running.
freezeMonitor.event('startup:main', Math.round(process.uptime() * 1000), 'ms since process start');
// E-6: a packaged build ignores --remote-debugging-port/-pipe (and --inspect*);
// the CI smoke run reports through smoke-report.ts instead. See debug-switches.ts.
stripDebugSwitches(app.commandLine, IS_PACKAGED);
if (IS_SMOKE_TEST) installSmokeReporter(app);
// CI update-survival gate (update-survival.ts, scripts/update-survival-test.mjs):
// the REAL startup path against a scratch profile, reporting whether the
// encrypted store opened. Unlike smoke mode it keeps safeStorage, the crash
// reporter and the session marker live; it only switches off what would reach
// outside the scratch profile (updater, protocol handler, login item, Linux
// desktop entry, the real client's loopback port). Needs the env var AND
// `--cipherline-update-survival` AND a scratch location (`--user-data-dir=`,
// or CIPHERLINE_UPDATE_SURVIVAL_ROOT for a profile resolved like a real install).
// installUpdateSurvivalHook resolves no path here: this runs before the app is named.
const UPDATE_SURVIVAL_PHASE = decideUpdateSurvivalMode(process.env, process.argv, IS_PACKAGED);
const IS_UPDATE_SURVIVAL = UPDATE_SURVIVAL_PHASE !== null;
const updateSurvivalHook = UPDATE_SURVIVAL_PHASE
  ? installUpdateSurvivalHook(
      app, UPDATE_SURVIVAL_PHASE, readUpdateSurvivalProbe(process.env),
      readUpdateSurvivalRoot(process.env), hasUserDataDirArg(process.argv),
    )
  : null;
// The updater only exists in a real install. Previously each of the four
// updater call sites made this decision for itself off the dev URL, and they
// had already drifted (`set-channel` and `quit-and-install` checked only the
// dev URL; the registration block and `check-now` also checked the smoke
// test). One constant, used by all of them.
const UPDATER_ENABLED = IS_PACKAGED && !IS_SMOKE_TEST && !IS_UPDATE_SURVIVAL;

// electron-updater is loaded on first use, never at startup. Requiring it
// (js-yaml, semver, fs-extra, builder-util-runtime, …) is synchronous and was
// measured at ~350 ms on the dev box — spent at module load, before
// app.ready, on the critical path to the window appearing, in every build
// including dev and the smoke test where it is never used at all. The proxy
// keeps every `autoUpdater.x` call site as it was.
let loadedAutoUpdater: AppUpdater | null = null;
const loadAutoUpdater = (): AppUpdater => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (!loadedAutoUpdater) loadedAutoUpdater = (require('electron-updater') as typeof import('electron-updater')).autoUpdater;
  return loadedAutoUpdater;
};
const autoUpdater = new Proxy({} as AppUpdater, {
  get: (_t, prop) => {
    const u = loadAutoUpdater();
    const v = Reflect.get(u, prop, u);
    return typeof v === 'function' ? v.bind(u) : v;
  },
  set: (_t, prop, value) => Reflect.set(loadAutoUpdater(), prop, value),
});

// Native per-app audio capture: WASAPI ApplicationLoopback on Windows
// (src-native/audio_capture.cc), ScreenCaptureKit on macOS 13+
// (src-native/audio_capture_mac.mm), PipeWire on Linux (src-native/audio_capture_linux.cc,
// libpipewire dlopen()ed at run time). Same addon name and JS surface on all three;
// where the addon is missing or unsupported the renderer falls back to Chromium loopback
// (not on Linux: there the share goes ahead without audio, see sharePlatformSupport.ts).
// Loaded inside app.whenReady() — see below — so that Electron's COM apartment and
// audio subsystems are fully initialized before mmdevapi.dll is pulled in.
let audioCaptureAddon: {
  // macOS and Linux: false below macOS 13 / without a usable PipeWire (the addon still loads). The Windows
  // addon has no such export — being loaded is being supported.
  isSupported?(): boolean;
  getPidFromSourceId(sourceId: string): number | null;
  // Linux only (PipeWire): the applications playing audio right now, one entry per application, with
  // the process tree of `ownPid` (Cipherline) left out. Optional: an addon built before it lacks it.
  // electron/app-audio.ts validates whatever comes back and turns it into handles.
  listApps?(ownPid: number): unknown;
  startCapture(
    pid: number,
    // 'app' (Linux Wayland window share): audio of ONE application, named by the 4th argument
    // (a key main took from listApps() - never from the renderer). `pid` is then Cipherline's own
    // and is still excluded.
    mode: 'include' | 'exclude' | 'app',
    // Either a normal PCM chunk, or one of two one-shot, terminal signals:
    // { processExited: true } (Phase K — the include-target quit; see
    // audio_capture.cc's IsProcessAlive) and, macOS only, { failed: true, … }
    // (Screen Recording not granted, ScreenCaptureKit stopped, target not found) and, Linux only,
    // reason "unavailable" / "unsupported" (the PipeWire daemon went away / is not there).
    callback: (chunk:
      | { sampleRate: number; channels: number; data: Buffer }
      | { processExited: true }
      | { failed: true; reason: string; message: string }) => void,
    appKey?: string,
  ): void;
  stopCapture(): void;
  // Screen-share boost probes (src-native/share_power.cc). Optional: an addon
  // built before they existed lacks them, and every non-Windows build returns
  // no-op values. electron/share-boost.ts and share-foreground.ts validate
  // whatever comes back.
  setProcessPowerThrottling?(pid: number, enabled: boolean): unknown;
  setTimerResolution?(ms: number, on: boolean): unknown;
  setGpuSchedulingPriority?(pid: number, level: number): unknown;
  getGpuSchedulingPriority?(pid: number): unknown;
  getForegroundInfo?(): unknown;
  getWindowExe?(hwnd: string): unknown;
  getWindowInfo?(hwnd: string): unknown;
  getScreenRectFromDeviceIndex?(index: number): unknown;
  // System-wide key-held watcher for push-to-talk (src-native/key_state.cc, Windows + Linux X11). electron/global-ptt.ts.
  watchKeys?(slot: number, groups: number[][], callback: (down: boolean) => void): boolean;
  stopWatchingKeys?(slot?: number): void;
  getForegroundElevation?(): unknown;
  // Speakers-or-headphones facts (src-native/audio_output_kind.cc, Windows + macOS). Optional like the others.
  getAudioOutputEndpoints?(): unknown;
} & HdrNative | null = null;

/**
 * Linux: the addon's isSupported() / listApps() wait on the PipeWire daemon, so
 * they run in a worker thread with a deadline (electron/addon-offload.ts) and
 * main only ever reads the cached answer. null until the addon has loaded, or
 * when it could not be loaded in a worker (then the old direct call is used).
 */
let pipewireOffload: AddonOffload | null = null;

/** True when the native addon is loaded AND this OS can actually run it. */
let lastNativeAudioAnswer: boolean | null = null;
function noteNativeAudioAnswer(answer: boolean): boolean {
  // A change of answer, once per change (a boolean and the platform: nothing else). Without it a report
  // could not say whether the addon ever answered "yes", or only stopped saying it mid-session.
  if (answer !== lastNativeAudioAnswer) {
    lastNativeAudioAnswer = answer;
    console.log(`[Main/Audio] native audio capture is ${answer ? 'available' : 'NOT available'} (platform=${process.platform})`);
  }
  return answer;
}
function nativeAudioCaptureAvailable(): boolean {
  if (!audioCaptureAddon) return false;
  // Never blocks: the cached answer (a refresh runs in the background when it is stale).
  if (pipewireOffload?.usable) return noteNativeAudioAnswer(pipewireOffload.supportedNow() === true);
  const answer = audioCaptureAddon.isSupported ? audioCaptureAddon.isSupported() : true;
  return noteNativeAudioAnswer(answer);
}
/** Same answer for async callers: waits (bounded) for a fresh probe instead of trusting a stale "no". */
async function nativeAudioCaptureReady(): Promise<boolean> {
  if (!audioCaptureAddon) return false;
  if (pipewireOffload?.usable) {
    const v = await pipewireOffload.isSupported();
    if (pipewireOffload.usable) return noteNativeAudioAnswer(v);
  }
  return nativeAudioCaptureAvailable();
}

// ── Crash / issue reporter: pending crash records (electron/diagnostics.ts) ──
// Records are JS-level only (error name, scrubbed message + stack, process
// type, Electron's reason enum, exit code) — no minidumps, no crashReporter.
// Held in memory until SecureStore is ready, then persisted ENCRYPTED under
// 'diag_pending_crashes' (excluded from backups — see backupRegistry.ts). The
// renderer offers to send them on the next boot; nothing is uploaded from here.
const pendingCrashes = new PendingCrashStore();
const safeOsUsername = (): string | undefined => {
  try { return os.userInfo().username || undefined; } catch { return undefined; }
};
let diagScrubberCache: ReturnType<typeof mainScrubber> | null = null;
const diagScrubber = () => (diagScrubberCache ??= mainScrubber(os.homedir(), safeOsUsername()));
// Unclean-exit detector + "is this a crash or a quit?" — electron/session-lifecycle.ts.
// A marker in userData is written once this instance is definitely the live
// one (it won the loopback port — see createWindow) and removed the moment a
// quit is ASKED FOR (before-quit, OS session-end / shutdown, Restart & install,
// relaunch), not at will-quit: the updater's installer force-kills a slow
// quit. Found at the next launch → 'unclean_exit'. Once a quit is asked for,
// teardown deaths and exceptions are not crashes. Packaged builds only (a dev
// session killed with Ctrl+C would otherwise prompt every launch);
// CIPHERLINE_DIAG_UNCLEAN_EXIT=1 opts a dev run in. Never under the smoke
// test — no startup disk writes there (CLAUDE.md, smoke-test trap).
const SESSION_MARKER_ENABLED = !IS_SMOKE_TEST && (IS_PACKAGED || process.env.CIPHERLINE_DIAG_UNCLEAN_EXIT === '1');
const sessionLifecycle = new SessionLifecycle({
  markerEnabled: SESSION_MARKER_ENABLED,
  fs,
  markerPath: () => path.join(app.getPath('userData'), UNCLEAN_EXIT_MARKER_FILE),
  appVersion: () => app.getVersion(),
  now: () => Date.now(),
});
/** Every crash signal goes through here; crashRecordFor decides. */
const recordCrash = (event: CrashEvent): void => {
  // A crash handler must never throw — that would turn one crash into two.
  try {
    pendingCrashes.add(crashRecordFor(event, sessionLifecycle.ignoresCrashes, {
      now: Date.now(), appVersion: app.getVersion(), scrubber: diagScrubber,
      cameraLive: () => cameraLiveActive || callMediaActive,
    }));
  } catch (e) { console.error('[Main] could not record crash:', e); }
};
/** This instance is THE live one: judge the previous session, arm ours. */
// Prompt rate limit + counts of suppressed unclean exits (electron/unclean-exit-ledger.ts):
// a tiny plain JSON in userData, only timestamps / counts / class names.
// Renderer 0xC000001D containment (electron/crash-strike.ts) + local-only minidumps
// (electron/crash-dumps.ts): Crashpad writes dumps under crashDumps and NOTHING uploads them.
const crashStrike = new CrashStrikeStore(fs, () => path.join(app.getPath('userData'), 'camera-hw-crash-strike.json'), SESSION_MARKER_ENABLED);
if (SESSION_MARKER_ENABLED) {
  try {
    crashReporter.start({ uploadToServer: false, submitURL: '', compress: true, ignoreSystemCrashHandler: false });
    pruneDumps(fs, app.getPath('crashDumps'), Date.now(), path.join);
  } catch (e) { console.error('[Main] crashReporter unavailable:', e); }
}
const uncleanLedger = new UncleanLedgerStore(fs, () => path.join(app.getPath('userData'), UNCLEAN_LEDGER_FILE), SESSION_MARKER_ENABLED);
const startSessionMarker = (): void => {
  try {
    const leftover = sessionLifecycle.start();
    // A freeze record outranks the plain unclean exit: it says WHAT hung (and
    // survives a quit request, which drops the marker). electron/freeze-evidence.ts.
    const freeze = startFreezeEvidence();
    const crash = freeze.crash ?? leftover;
    // What the dead session was doing (electron/previous-session.ts): attached
    // to the record only if it is THE SAME session; the file is consumed
    // either way, BEFORE this session's writer can overwrite it.
    const expectedStart = freeze.crash ? freeze.startedAt : (leftover ? Date.parse(leftover.occurred_at) : null);
    const prev = consumePreviousSession(Number.isFinite(expectedStart) ? expectedStart : null);
    // Is this really "Cipherline crashed"? (electron/unclean-exit-classify.ts) An
    // installer replacing the app, an OS restart and an external kill of an idle
    // hidden app are counted locally and never offered; a real candidate is kept
    // and prompts at most once a day (unclean-exit-ledger.ts).
    if (crash && crash.kind === 'unclean_exit' && SESSION_MARKER_ENABLED) {
      const verdict = judgeUncleanExit(uncleanLedger, deadSessionFrom(crash, prev, Number.isFinite(expectedStart) ? expectedStart : null, !!freeze.crash, freeze.slowQuit), classifyEnvNow({
        now: Date.now(), platform: process.platform, execPath: process.execPath, env: process.env,
        stat: (p) => { try { return fs.statSync(p); } catch { return null; } },
        uptimeSeconds: os.uptime(), currentVersion: app.getVersion(),
      }));
      console.log(`[Main] unclean exit of the previous session: ${verdict.action === 'suppress' ? `suppressed (${verdict.cls}: ${verdict.reason})` : `kept (${verdict.reason}${verdict.seen ? `, not prompting: ${verdict.why}` : ''})`}`);
      if (verdict.action === 'keep') pendingCrashes.add(crash, prev, verdict.seen);
    } else {
      pendingCrashes.add(crash, prev);
    }
    startPrevSessionWriter();
  } catch (e) { console.error('[Main] session marker:', e); }
};
// Previous-session evidence (electron/previous-session.ts): the newest perf-log
// rows + a few booleans of THIS session, kept in userData by main (throttled,
// atomic) while the unclean-exit marker is armed, so an `unclean_exit` report can
// say what the dead session was doing. Same gates as the marker: packaged (or
// opted in), never the smoke test (no startup disk writes), only THE live instance.
let prevSessionWriter: PrevSessionWriter | null = null;
let prevSessionConsumed = false;
const prevSessionFile = (): string => path.join(app.getPath('userData'), PREV_SESSION_FILE);
/** Read + delete the previous session's file; the record to attach, or null. Once per process. */
const consumePreviousSession = (expectedStartedAt: number | null) => {
  if (!SESSION_MARKER_ENABLED || prevSessionConsumed) return null;
  prevSessionConsumed = true;
  return consumePreviousSessionFile(fs, prevSessionFile(), expectedStartedAt, app.getVersion(), Date.now(), diagScrubber);
};
const startPrevSessionWriter = (): void => {
  if (!SESSION_MARKER_ENABLED || prevSessionWriter) return;
  try {
    const w = new PrevSessionWriter({
      fs, file: prevSessionFile(), version: app.getVersion(), now: () => Date.now(),
      entries: () => freezeMonitor.snapshot(),
      state: () => {
        const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
        return {
          in_call: callMediaActive, sharing: sharingActive, camera_live: cameraLiveActive,
          ...(win ? { window_visible: win.isVisible() && !win.isMinimized(), window_focused: win.isFocused() } : {}),
        };
      },
      isArmed: () => sessionLifecycle.armed,
      scrubber: diagScrubber,
      onLog: (m) => console.warn(m),
    }, true);
    w.start();
    prevSessionWriter = w;
  } catch (e) { console.error('[Main] previous-session evidence:', e); }
};
// Freeze evidence (electron/freeze-evidence.ts): a watchdog thread keeps a tiny
// record on disk WHILE the app is hung (main blocked > 6 s, or the renderer
// unresponsive), so a kill — SIGTERM from the taskbar, SIGKILL — cannot take the
// evidence with it. Same gates as the quit marker: packaged (or opted in), never
// the smoke test (no startup disk writes), and only THE live instance.
let mainWatchdog: MainWatchdog | null = null;
/** Consume the previous session's freeze record, then start this session's watchdog. */
const startFreezeEvidence = (): { crash: CrashInfoLike | null; startedAt: number | null; slowQuit: boolean } => {
  if (!SESSION_MARKER_ENABLED || mainWatchdog) return { crash: null, startedAt: null, slowQuit: false };
  const file = path.join(app.getPath('userData'), FREEZE_RECORD_FILE);
  let previous: CrashInfoLike | null = null;
  let previousStartedAt: number | null = null;
  let previousSlowQuit = false;
  try {
    let text: string | null = null;
    try { text = fs.readFileSync(file, 'utf8'); } catch { text = null; }
    previous = crashFromFreezeRecord(text, Date.now(), app.getVersion());
    if (previous && text !== null) {
      const rec = parseFreezeRecord(text);
      previousStartedAt = rec?.started_at ?? null;
      previousSlowQuit = !!rec && isSlowQuitRecord(rec);
    }
    if (text !== null) { try { fs.unlinkSync(file); } catch { /* already gone */ } }
  } catch { /* evidence only */ }
  try {
    const wd = new MainWatchdog({ fs, file, version: app.getVersion(), onLog: (m) => console.warn(m) }, true);
    wd.start();
    freezeMonitor.inflightHook = wd.board;
    const ctxTimer = setInterval(() => {
      wd.setContext(freezeMonitor.recentActivityLabels(), { in_call: callMediaActive, sharing: sharingActive, camera_live: cameraLiveActive });
    }, 2000);
    ctxTimer.unref?.();
    mainWatchdog = wd;
  } catch (e) { console.error('[Main] freeze evidence:', e); }
  return { crash: previous, startedAt: previousStartedAt, slowQuit: previousSlowQuit };
};
/** A quit was asked for — the marker goes now, synchronously. */
const beginQuit = (trigger: QuitTrigger): void => {
  setIsQuitting(true);
  try { sessionLifecycle.beginQuit(trigger); } catch { /* never block a quit */ }
  try { mainWatchdog?.noteQuit(); } catch { /* evidence only */ }
};
/**
 * How long a negotiated-but-unconfirmed shutdown ('query-session-end') keeps
 * the marker off and crash events silenced. Windows follows a unanimous yes
 * with session-end within moments; this only has to outlast a user deciding
 * about another app's "save your work?" prompt, and a cancelled shutdown
 * loses nothing worse than a crash being unreported for this long.
 */
const SESSION_END_SUSPECT_MS = 60_000;
let sessionEndResumeTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * A child/renderer process died of the Windows log-off exit code
 * (STATUS_DLL_INIT_FAILED_LOGOFF): the user's session IS ending, and that
 * cannot be cancelled. Same as session-end, and it can arrive first.
 */
const noteOsSessionEndExit = (details: unknown): void => {
  if (isOsSessionEndExit(details)) beginQuit('session-end');
};

// A GPU process death (electron/gpu-restart.ts): Chromium starts a new one by
// itself, but a call's hardware decoders / encoders and camera capture can be
// left dead. Tell the renderer so it can recover the call's video. Not while
// quitting (teardown kills the GPU process too). Never throws.
const gpuRestarts = new GpuRestartLedger();
const signalGpuRestart = (details: unknown): void => {
  try {
    const payload = gpuRestartFromChildGone(details, gpuRestarts.next(), isQuitting);
    if (!payload) return;
    // Which pending crash record this is, so the renderer's answer can mark
    // it handled. Same builder the crash reporter used a moment ago.
    gpuRestarts.issued(payload.seq, gpuCrashSignature(details, Date.now(), app.getVersion()));
    console.warn(`[Main] GPU process gone (${payload.reason}, exit ${payload.exit_code}${payload.ctx_lost ? ' = context lost' : ''}) — restart #${payload.seq}, telling the renderer`);
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(GPU_RESTARTED_CHANNEL, payload);
    }
  } catch (e) { console.error('[Main] GPU restart signal failed:', e); }
};

// Catch any main-process crash before Electron's own error handling swallows it.
//
// A Chromium network failure (`net::ERR_HTTP2_PROTOCOL_ERROR`, …) that nothing
// caught is NOT a crash — the app is alive and the network comes back. It is
// logged as a `net:*` event in the Performance log instead of becoming a
// "Cipherline closed unexpectedly" record on the next boot (1.0.20, user
// 1998a718). Anything else is recorded exactly as before. electron/net-error.ts
// holds the (deliberately narrow) classification.
const mainErrorDeps = {
  record: (thrown: unknown, origin: 'uncaughtException' | 'unhandledRejection') =>
    recordCrash({ source: 'main-exception', thrown, origin }),
  event: (name: string, ms: number, detail: string) => freezeMonitor.event(name, ms, detail),
  log: (level: 'warn' | 'error', line: string, thrown: unknown) => (level === 'warn' ? console.warn : console.error)(line, thrown),
};
process.on('uncaughtException', createMainErrorHandler('uncaughtException', mainErrorDeps));
process.on('unhandledRejection', createMainErrorHandler('unhandledRejection', mainErrorDeps));

/**
 * `win.loadURL()` / `loadFile()` return a promise that REJECTS with the same
 * failure the window's `did-fail-load` listener already handles (retry with
 * backoff, then the one "Load Failure" dialog) — `ERR_CONNECTION_REFUSED (-102)
 * loading '…'`, `ERR_ABORTED (-3)` when a navigation is superseded. Calling it
 * bare left a second, unhandled copy of every such failure, i.e. a recorded
 * crash. Use this for every load whose promise nothing awaits.
 */
const loadHandled = (what: string, load: Promise<void>): void => {
  load.catch((e: unknown) => {
    const code = networkErrorCode(e);
    console.warn(`[Main] ${what} failed (handled by did-fail-load): ${code ?? (e as Error)?.message ?? e}`);
    if (code) freezeMonitor.event('net:load-failed', 0, `code=${code}`);
  });
};

// Dev mode: treat the Vite dev server origin as a secure context so that
// window.crypto.subtle (WebCrypto) is available over plain HTTP.
// Only activates in an unpackaged build with a dev server (see DEV_SERVER_URL
// above) — a packaged build is unaffected no matter what the environment says.
const devUrl = DEV_SERVER_URL;
if (devUrl) {
  app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', devUrl);
}

// The app's name ("Cipherline") and Windows AppUserModelId are set by the FIRST import,
// ./app-identity-init. They can't be set here: anything above this line that resolves a path
// (crashReporter.start, app.getPath) would already have fixed userData under the package
// name "desktop".

// Suppress Chromium-native error spam.
//
// In dev we get a constant stream of `socket_manager.cc(147)] Failed to
// resolve address for stun.l.google.com errorcode: -105` — Chromium's
// internal WebRTC stack does periodic STUN connectivity probes via its
// built-in async DNS resolver, which can fail even when Windows nslookup
// resolves the same hostname fine (Chromium uses its own DoH/async resolver
// rather than the OS stub on a code path we can't override from JS).
//
// What we tried that didn't work:
//   • `rtcConfig.iceServers = []` on the LiveKit Room (REMOVED 2026-12-20: it also threw away the SFU TURN list) — affects our
//     RTCPeerConnection but not Chromium's internal probes
//   • `--force-fieldtrials=WebRTC-StunProbe/Disabled/` — doesn't gate this
//     code path
//   • Hooking `process.stderr.write` in the main process — only catches
//     the main process; the noise comes from a Chromium child process
//     (renderer/utility) whose stderr Chromium pipes directly to the
//     terminal, bypassing any Node-level intercept
//
// The probes don't affect Cipherline calls — LiveKit's SFU delivers its
// own ICE candidates over the signaling WS, and on the LAN dev box the
// media goes direct to `node_ip:7881/7882`. Calls work; the lines are
// pure noise.
//
// `--log-level=3` tells Chromium to only emit FATAL log entries — drops
// the INFO/WARNING/ERROR Chromium-internal lines (where this STUN noise
// lives) but does NOT touch our app's `console.log` / `console.error` /
// `console.warn` calls — those go through V8 and the renderer DevTools
// console regardless of this flag. So application-level logging is
// unaffected; only Chromium's own native logging is suppressed.
//
// This stays on even with the opt-in capture-timing log below: that log is
// made of --vmodule VLOGs, which bypass the minimum severity, and keeping
// the minimum at FATAL is exactly what keeps renderer console output and
// URLs OUT of the log file (measured — see captureLogSwitches).
app.commandLine.appendSwitch('log-level', '3');

// Linux: keep using the wallet backend that wrapped store.key (electron/keyring-backend-pin.ts). Chromium re-picks it
// every launch from the desktop environment; a launch that picks another backend cannot unwrap the key and the
// person lands on the recovery-key screen. Before `ready`, like every Chromium switch.
if (process.platform === 'linux') {
  try {
    const pw = decidePasswordStore({ platform: process.platform, argv: process.argv, pin: readPin(app.getPath('userData')) });
    if (pw) { app.commandLine.appendSwitch('password-store', pw); console.log(`[keyring] wallet backend fixed to ${pw}`); }
  } catch { /* no pin = Chromium's own choice, as before */ }
}

// ── Startup flags (Settings → Advanced → screen capture) ─────────────────
// The two capture test switches below are Chromium command-line switches,
// so they must be known NOW, before app.ready — when SecureStore/safeStorage
// is not yet usable. They live in a small non-secret JSON file instead
// (<userData>/startup-flags.json, see ./startup-flags.ts), written only via
// the `app:set-startup-flags` IPC and applied on the next launch.
// Precedence: env var > file > default. The smoke test never reads or
// writes the file, so a stale file on a CI runner cannot change what the
// gate measures.
const USER_DATA_DIR = app.getPath('userData');
const STARTUP_FLAGS_PATH = path.join(USER_DATA_DIR, STARTUP_FLAGS_FILENAME);
const STARTUP_FLAGS = resolveStartupFlags({
  file: IS_SMOKE_TEST ? { ...DEFAULT_STARTUP_FLAGS } : readStartupFlagsFile(STARTUP_FLAGS_PATH),
  env: {
    CIPHERLINE_SCREEN_CAPTURER: process.env.CIPHERLINE_SCREEN_CAPTURER,
    CIPHERLINE_CAPTURE_LOG: process.env.CIPHERLINE_CAPTURE_LOG,
    CIPHERLINE_LINUX_HW_ENCODE: process.env.CIPHERLINE_LINUX_HW_ENCODE,
    CIPHERLINE_LINUX_HW_DECODE: process.env.CIPHERLINE_LINUX_HW_DECODE,
  },
  packaged: IS_PACKAGED,
});
const CAPTURE_LOG_ENABLED = STARTUP_FLAGS.captureLog;

// ── Linux hardware video encode (VA-API): launch decision + failure ledger ─
// Decided HERE, before app.ready, because AcceleratedVideoEncoder is a Chromium
// feature read once at startup. ON by default; off by CIPHERLINE_LINUX_HW_ENCODE=0,
// the Settings -> Advanced toggle (startup-flags.json), --disable-gpu /
// --disable-accelerated-video-encode, or when earlier launches on this app
// version recorded repeated hardware-encoder failures (linux-video-encode.ts).
// The smoke test uses the defaults like every other flag: it never reads the
// ledger, so a stale file on a runner cannot change what the gate measures.
// ── Optional SOCKS5 proxy (Settings -> Advanced -> Network proxy; proxy-settings.ts) ──────────────────────────
// OFF by default. Read here, before app.ready, because it becomes Chromium switches (applied on the next launch).
// With it on, a launch routes the renderer through the proxy or reaches nothing: there is no direct fallback.
const PROXY_PATH = path.join(USER_DATA_DIR, PROXY_SETTINGS_FILENAME);
const PROXY_AT_LAUNCH: ProxyConfig = IS_SMOKE_TEST ? { ...DEFAULT_PROXY } : readProxyFile(PROXY_PATH);
for (const [name, value] of proxySwitches(PROXY_AT_LAUNCH)) { if (value !== undefined) app.commandLine.appendSwitch(name, value); else app.commandLine.appendSwitch(name); }
// Electron has no launch switch for WebRTC's UDP (the one above is Chrome-only): every page gets the policy as it is made.
if (proxyActive(PROXY_AT_LAUNCH)) app.on('web-contents-created', (_e, wc) => wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'));
let proxyRelayHandle: { port: number; close: () => void } | null = null;
let proxyUpstream: Upstream | null = null;
const readProxyPassword = (): string => { try { return secureStore.get(PROXY_PASSWORD_KEY) ?? ''; } catch { return ''; } };
/** Called first in app.ready, before any window: finishes what the switches started (login relay, Node requests, fetch). */
async function startProxyRuntime(): Promise<void> {
  if (!proxyActive(PROXY_AT_LAUNCH)) return;
  const up: Upstream = { host: PROXY_AT_LAUNCH.host, port: PROXY_AT_LAUNCH.port, username: PROXY_AT_LAUNCH.username || undefined, password: PROXY_AT_LAUNCH.username ? readProxyPassword() : undefined };
  proxyUpstream = up;
  try {
    if (proxyNeedsRelay(PROXY_AT_LAUNCH)) {
      proxyRelayHandle = await startSocksRelay(up);
      await session.defaultSession.setProxy({ proxyRules: proxyServerUrl('127.0.0.1', proxyRelayHandle.port), proxyBypassRules: '<local>' });
    }
  } catch (e) {
    // Stay closed: the dead-port rule from the switches keeps everything off the wire.
    console.error('[Proxy] could not start the login relay; network stays blocked:', e instanceof Error ? e.message : e);
  }
  // Main-process requests: Node https (uploads, link embeds, Drive) and the global fetch must not go out directly.
  // The real module object (an `import *` namespace is a copy under CommonJS output, so assigning on it would change nothing).
  (require('https') as { globalAgent: https.Agent }).globalAgent = new SocksHttpsAgent(up) as unknown as https.Agent;
  globalThis.fetch = ((input: Parameters<typeof net.fetch>[0], init?: Parameters<typeof net.fetch>[1]) => net.fetch(input, init)) as typeof fetch;
  console.log('[Proxy] SOCKS5 proxy ON for this launch (' + (proxyRelayHandle ? 'with login' : 'no login') + '); calls are TCP-only');
}
app.on('will-quit', () => { proxyRelayHandle?.close(); });
const proxyState = () => {
  const saved = IS_SMOKE_TEST ? { ...DEFAULT_PROXY } : readProxyFile(PROXY_PATH);
  return { saved, active: PROXY_AT_LAUNCH, hasPassword: !!readProxyPassword(), restartNeeded: JSON.stringify(saved) !== JSON.stringify(PROXY_AT_LAUNCH) || passwordChangedSinceLaunch, callsNote: PROXY_CALLS_NOTE };
};
let passwordChangedSinceLaunch = false;

const LINUX_HW_ENCODE_LEDGER_PATH = path.join(USER_DATA_DIR, LINUX_HW_ENCODE_LEDGER_FILENAME);
const LINUX_HW_ENCODE = decideLinuxHwEncode({
  platform: process.platform,
  mode: parseLinuxHwEncodeMode(process.env[LINUX_HW_ENCODE_ENV]),
  setting: STARTUP_FLAGS.linuxHwEncode,
  hasSwitch: (name) => app.commandLine.hasSwitch(name),
  ledger: IS_SMOKE_TEST || process.platform !== 'linux' ? null : readLinuxHwEncodeLedgerFile(LINUX_HW_ENCODE_LEDGER_PATH),
  appVersion: app.getVersion(),
  now: Date.now(),
});
/** One ledger entry per launch, however many symptoms the renderer / the GPU process report. */
const linuxHwFailureGate = new LinuxHwEncodeFailureGate();
function recordLinuxHwEncodeFailureNow(kind: LinuxHwEncodeFailureKind): void {
  if (IS_SMOKE_TEST || !linuxHwFailureGate.accept(LINUX_HW_ENCODE.enable, kind)) return;
  const next = recordLinuxHwEncodeFailure(readLinuxHwEncodeLedgerFile(LINUX_HW_ENCODE_LEDGER_PATH), { at: Date.now(), version: app.getVersion(), kind });
  writeLinuxHwEncodeLedgerFile(LINUX_HW_ENCODE_LEDGER_PATH, next);
  freezeMonitor.event('linux_hw_encode:failure', 0, `kind=${kind} launches=${activeLedgerEntries(next, app.getVersion(), Date.now()).length}`);
  console.warn(`[Main] Linux hardware video encode failure recorded (${kind}); ${activeLedgerEntries(next, app.getVersion(), Date.now()).length} launch(es) on this version`);
}

// ── Linux hardware video DECODE (VA-API): launch decision + failure ledger ─
// Chromium has AcceleratedVideoDecodeLinuxGL on by default, so Intel/AMD already decode in hardware;
// NVIDIA needs its own opt-in feature + nvidia-vaapi-driver + LIBVA_DRIVER_NAME (all decided in linux-video-decode.ts).
// Decided HERE, before app.ready: the features and the libva env are read once by the GPU process at spawn.
// The smoke test uses defaults and never reads the ledger or probes the machine.
const LINUX_HW_DECODE_LEDGER_PATH = path.join(USER_DATA_DIR, LINUX_HW_DECODE_LEDGER_FILENAME);
const LINUX_HW_DECODE = decideLinuxHwDecode({
  platform: process.platform,
  mode: parseLinuxHwDecodeMode(process.env[LINUX_HW_DECODE_ENV]),
  setting: STARTUP_FLAGS.linuxHwDecode,
  hasSwitch: (name) => app.commandLine.hasSwitch(name),
  probe: IS_SMOKE_TEST || process.platform !== 'linux' ? null : probeLinuxGpus(process.env),
  env: process.env,
  ledger: IS_SMOKE_TEST || process.platform !== 'linux' ? null : readLinuxHwDecodeLedgerFile(LINUX_HW_DECODE_LEDGER_PATH),
  appVersion: app.getVersion(),
  now: Date.now(),
});
// Child processes (the GPU process) inherit process.env: set what libva needs now, never over a user's own value.
for (const [k, v] of Object.entries(LINUX_HW_DECODE.env)) if (process.env[k] === undefined) process.env[k] = v;
for (const [name, value] of LINUX_HW_DECODE.switches) { if (value) app.commandLine.appendSwitch(name, value); else app.commandLine.appendSwitch(name); }
const linuxHwDecodeFailureGate = new LinuxHwDecodeFailureGate();
function recordLinuxHwDecodeFailureNow(): void {
  if (IS_SMOKE_TEST || !linuxHwDecodeFailureGate.accept(LINUX_HW_DECODE.enable)) return;
  const next = recordLinuxHwDecodeFailure(readLinuxHwDecodeLedgerFile(LINUX_HW_DECODE_LEDGER_PATH), { at: Date.now(), version: app.getVersion(), kind: 'gpu_crash' });
  writeLinuxHwDecodeLedgerFile(LINUX_HW_DECODE_LEDGER_PATH, next);
  freezeMonitor.event('linux_hw_decode:failure', 0, `kind=gpu_crash launches=${activeDecodeLedgerEntries(next, app.getVersion(), Date.now()).length}`);
}

// ── Staging lock (Settings → Advanced → Update channel; staging builds) ──
// A password gate on pre-release access, owned HERE rather than in the
// renderer: main verifies the password, holds the unlocked state, and
// `updater:set-channel` refuses 'staging' while locked. The renderer's unlock
// screen and prompt are UX on top. A deterrent, not a security boundary —
// see the header of ./staging-lock.ts for exactly why.
//
// Never under the smoke test (resolveStagingLockMode returns not-enforced, so
// there is no file read here and no write ever happens for it), and never in
// an unpackaged build unless CIPHERLINE_STAGING_LOCK_PREVIEW=1 asks for a
// preview — which a packaged build ignores. The unlock is remembered in the
// encrypted SecureStore (a marker bound to the current password verifier),
// so it is only known once the store is ready: `stagingUnlocked` starts
// LOCKED and is settled by loadRememberedStagingUnlock() at the storeReady
// barrier, before any staging-lock IPC handler exists or the window opens.
// Any problem reading it means "locked" and never blocks startup.
const STAGING_LOCK = resolveStagingLockMode({
  packaged: IS_PACKAGED,
  smokeTest: IS_SMOKE_TEST,
  version: app.getVersion(),
  previewEnv: process.env.CIPHERLINE_STAGING_LOCK_PREVIEW,
});
/** Legacy plaintext unlock file — read once to migrate, then deleted. */
const STAGING_UNLOCK_PATH = path.join(
  USER_DATA_DIR, STAGING_LOCK.preview ? PREVIEW_UNLOCK_FILENAME : UNLOCK_FILENAME,
);
const STAGING_UNLOCK_KEY = STAGING_LOCK.preview ? PREVIEW_UNLOCK_STORE_KEY : STAGING_UNLOCK_STORE_KEY;
let stagingUnlocked = !STAGING_LOCK.enforced;
const stagingAttempts = createAttemptLimiter();
const stagingLockStatus = (): StagingLockStatus => ({
  enforced: STAGING_LOCK.enforced,
  isStagingBuild: STAGING_LOCK.isStagingBuild,
  unlocked: isStagingUnlocked(),
  retryAfterMs: stagingAttempts.retryAfterMs(),
});

// The remembered unlock lives in SecureStore. Every touch of it below is
// gated on stagingStoreUsable(): never under the smoke test (its store is
// pathless — a write there failed every staging build once, see CLAUDE.md /
// the smoke-test SecureStore trap), never before init, never while the
// keystore is locked (get() is null and set() throws there).
function stagingStoreUsable(): boolean {
  return STAGING_LOCK.enforced && !IS_SMOKE_TEST && secureStore.status() === 'ok';
}

function readStagingMarker(): string | null {
  if (!stagingStoreUsable()) return null;
  try { return secureStore.get(STAGING_UNLOCK_KEY); } catch { return null; }
}

/**
 * Called once, at the storeReady barrier (before the staging-lock IPC
 * handlers are registered and before the window exists). Settles
 * `stagingUnlocked` from the marker; a legacy plaintext file from an older
 * build is accepted only while the verifier is unchanged, copied into the
 * store, and deleted once the store write is on disk.
 */
function loadRememberedStagingUnlock(): void {
  if (!STAGING_LOCK.enforced || IS_SMOKE_TEST) return;
  const legacyFileValid = readUnlockFileSync(STAGING_UNLOCK_PATH);
  const r = resolveRememberedUnlock({
    enforced: true, marker: readStagingMarker(), legacyFileValid, verifier: STAGING_VERIFIER,
  });
  stagingUnlocked = r.unlocked;
  if (r.source === 'marker') {
    // Leftover from a migration interrupted after the store write.
    if (legacyFileValid) removeUnlockFile(STAGING_UNLOCK_PATH);
  } else if (r.source === 'legacy-file' && stagingStoreUsable()) {
    void rememberStagingUnlock().then((ok) => { if (ok) removeUnlockFile(STAGING_UNLOCK_PATH); });
  }
  console.log('[Main/StagingLock] remembered unlock:', r.source);
}

/** Write the marker (bound to the current verifier) and wait for it to reach disk. */
async function rememberStagingUnlock(): Promise<boolean> {
  if (!stagingStoreUsable()) return false;
  try {
    secureStore.set(STAGING_UNLOCK_KEY, serializeUnlockMarker(STAGING_VERIFIER, Date.now()));
    await secureStore.whenDurable();
    return true;
  } catch (e) {
    console.warn('[Main/StagingLock] could not remember the unlock:', (e as NodeJS.ErrnoException)?.code ?? 'error');
    return false;
  }
}

function forgetStagingUnlock(): void {
  if (stagingStoreUsable()) {
    try { secureStore.delete(STAGING_UNLOCK_KEY); } catch { /* reported by the store */ }
  }
  removeUnlockFile(STAGING_UNLOCK_PATH);
}

/**
 * The live answer. While locked it re-reads the marker, so a keystore that
 * was locked at boot and recovered later (StorageLockedScreen) is honoured
 * without a relaunch. Only a VALID marker for the current verifier unlocks.
 */
function isStagingUnlocked(): boolean {
  if (!stagingUnlocked && stagingStoreUsable()) {
    stagingUnlocked = resolveRememberedUnlock({
      enforced: true, marker: readStagingMarker(), legacyFileValid: false, verifier: STAGING_VERIFIER,
    }).unlocked;
  }
  return stagingUnlocked;
}
// Frame timings only (see captureLogSwitches); ≤ CAPTURE_LOG_MAX_BYTES, with
// the previous launch's copy kept alongside as capture-debug.prev.log. On
// Windows: %APPDATA%\Cipherline\capture-debug.log.
const CAPTURE_LOG_FILE = path.join(USER_DATA_DIR, CAPTURE_LOG_FILENAME);

// ── Screen capture + hardware encode (Chromium media switches) ───────────
// The full source-cited explanation lives in ./capture-flags.ts. In short:
//
//  • Chromium caps desktop capture at half a core: the next grab is
//    scheduled max(2 × last grab's duration, 1/requested fps) after the last
//    one (desktop_capture_device.cc, kDefaultMaximumCpuConsumptionPercentage
//    = 50). That is the ~52 fps ceiling on a 1440p screen share, whatever the
//    encoder or codec. This app used to append
//    `webrtc-max-cpu-consumption-percentage=100` to lift it; Chromium 150 has
//    no such switch (measured: Chromium logs max_cpu_consumption_percentage=
//    50 with or without it), so it is gone rather than left looking like a fix.
//  • What we CAN pick is the OS capturer (most of that per-grab duration):
//    Settings → Advanced → Screen capture method (or, overriding it,
//    CIPHERLINE_SCREEN_CAPTURER=dxgi|wgc) forces DXGI Desktop Duplication or
//    Windows.Graphics.Capture for screens. Automatic = DXGI on Windows 11
//    24H2+, except on a hybrid-GPU machine, before we know the GPU layout,
//    or after the out-of-process picker failed, where it is WGC with DXGI
//    disabled (before 24H2: Chromium's own DXGI) — measured on the owner's
//    Win11 26200 box: DXGI grab 3.6 ms vs WGC ≈9.7 ms at 1440p, and
//    Chromium's 2×-grab rule turns 9.7 ms into a ~52 fps ceiling. Whenever
//    DXGI is enabled here, the share picker lists sources in a helper
//    process with DXGI disabled (PICKER_ENUMERATION) — never on main. The
//    GPU layout comes from the previous launch (gpu-topology.json), because
//    this switch must be set before Chromium can report GPUs. Full rationale
//    and DXGI failure modes: decideAutoScreenCapturer in ./capture-flags.ts.
//  • PlatformH264CbpEncoding (Windows): lets Chromium use a hardware encoder
//    for the H.264 profile LiveKit actually negotiates (Constrained
//    Baseline). Without it every LiveKit H.264 share on Windows was OpenH264.
//  • Settings → Advanced → Capture timing log (or, in an unpackaged build,
//    CIPHERLINE_CAPTURE_LOG=1/0): Chromium writes its per-frame capture
//    timing to <userData>/capture-debug.log, which the stream-stats overlay
//    reads back — the direct measurement of the throttle.
//
// Chromium keeps only the LAST value of a repeated switch, so every
// enable/disable-features entry must go through this one call.
const SCREEN_CAPTURER_PREF = STARTUP_FLAGS.screenCapturer;
const GPU_TOPOLOGY_PATH = path.join(USER_DATA_DIR, GPU_TOPOLOGY_FILENAME);
/** GPU layout from the previous launch; null on the first launch / smoke test. */
const GPU_TOPOLOGY_AT_START = (() => {
  if (IS_SMOKE_TEST || process.platform !== 'win32') return null;
  try {
    const st = fs.statSync(GPU_TOPOLOGY_PATH);
    if (st.size > GPU_TOPOLOGY_MAX_BYTES) return null;
    return parseGpuTopologyHint(fs.readFileSync(GPU_TOPOLOGY_PATH, 'utf8'));
  } catch {
    return null;
  }
})();
// "The out-of-process picker could not start" on a previous launch of this
// version → Automatic falls back to WGC (see decideAutoScreenCapturer).
const SOURCES_HELPER_FAILURE_PATH = path.join(USER_DATA_DIR, SOURCES_HELPER_FAILURE_FILENAME);
const SOURCES_HELPER_FAILED_AT_START = (() => {
  if (IS_SMOKE_TEST || process.platform !== 'win32') return false;
  try {
    const st = fs.statSync(SOURCES_HELPER_FAILURE_PATH);
    if (st.size > SOURCES_HELPER_FAILURE_MAX_BYTES) return false;
    return parseSourcesHelperFailure(fs.readFileSync(SOURCES_HELPER_FAILURE_PATH, 'utf8'), app.getVersion());
  } catch {
    return false;
  }
})();
const AUTO_CAPTURER = decideAutoScreenCapturer({
  platform: process.platform,
  windowsBuild: process.platform === 'win32' ? windowsBuildFromRelease(os.release()) : null,
  gpu: GPU_TOPOLOGY_AT_START,
  helperFailed: SOURCES_HELPER_FAILED_AT_START,
});
// Where desktopCapturer.getSources() runs: in a helper process whenever DXGI
// is enabled in THIS process (the picker must never initialise DXGI on the
// main thread — the 2026-10-07 freeze), in-process otherwise. The env knob
// exists to exercise the helper on non-Windows harnesses; unpackaged only.
const PICKER_ENUMERATION = pickerEnumeration({
  platform: process.platform,
  pref: SCREEN_CAPTURER_PREF,
  autoBackend: AUTO_CAPTURER.backend,
  forceHelper: !IS_PACKAGED && process.env.CIPHERLINE_SOURCES_HELPER === '1',
});
// "Prioritize calls and screen share while gaming" (Settings → Voice & Video,
// ON by default), launch-time half: keep Chromium from backgrounding/occlusion-throttling the app when a
// fullscreen game covers it. See ./gaming-video-mode.ts. Its disable-features
// entry is MERGED into the one media list below, never appended on its own.
const GAMING_VIDEO_AT_LAUNCH = STARTUP_FLAGS.gamingVideo;
// Runtime half: ABOVE_NORMAL process priority for every Cipherline process
// while (setting on) AND (a call is running), Windows only, restored to each
// process's own previous priority afterwards. Follows the SAVED setting, so
// turning it on or off takes effect immediately (no restart). The renderer
// reports the call via `call:set-media-active`; a renderer reload or crash
// ends the "call" here too (see createWindow).
const callPriority = new CallPriorityBooster({
  platform: process.platform,
  listPids: () => app.getAppMetrics().map(m => m.pid),
  // With the process type, so the GPU process can go to HIGH while a share is live.
  listProcesses: () => app.getAppMetrics().map(m => ({ pid: m.pid, type: m.type })),
  getPriority: (pid) => os.getPriority(pid),
  setPriority: (pid, priority) => os.setPriority(pid, priority),
  // Performance log: the priorities a share really got (event `share:priority`).
  report: (detail) => freezeMonitor.event('share:priority', 0, detail),
});
// Screen-share boost: priority (GPU HIGH, the rest ABOVE_NORMAL) + a
// prevent-app-suspension power request while (setting on) AND (a share is
// live). Runtime half follows the SAVED setting at once; renderer reports the
// share via `share:set-active`; a reload / crash / quit ends it (see below).
const sharePriority = new ShareBoostController(callPriority, {
  start: (type) => powerSaveBlocker.start(type),
  stop: (id) => powerSaveBlocker.stop(id),
  isStarted: (id) => powerSaveBlocker.isStarted(id),
}, new PowerThrottleOptOut({
  // Windows 11 power throttling (EcoQoS + timer-resolution coalescing) for a
  // process whose windows are not in front: opted OUT for the main, GPU and
  // renderer processes while a share is live, handed back after. The addon
  // loads after app.whenReady(), so it is read on every use.
  platform: process.platform,
  native: () => audioCaptureAddon,
  listProcesses: () => app.getAppMetrics().map(boostProcFromMetric),
  selfPid: process.pid,
  report: (r) => sendSharePower(r),
}), new GpuSchedulingBoost({
  // The WDDM GPU scheduling class (D3DKMT, via the addon): Windows boosts the
  // FOREGROUND process's GPU work, so a game in front starves the capture copy
  // (main process) and the encode (GPU process). REALTIME if allowed, else HIGH.
  platform: process.platform,
  native: () => audioCaptureAddon,
  listProcesses: () => app.getAppMetrics().map(boostProcFromMetric),
  selfPid: process.pid,
  report: (r) => sendShareGpuSched(r),
}));
// Every apply / re-apply / restore, to the renderer, which logs it as the
// `share_power` call event (the call event log lives there, in memory only).
// Numbers and enums only.
function sendSharePower(r: SharePowerReport): void {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('share:power', r);
  } catch { /* window closing - diagnostics only */ }
}
// Same, for the GPU scheduling class: the `share_gpu_sched` call event.
function sendShareGpuSched(r: GpuSchedReport): void {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('share:gpu-sched', r);
  } catch { /* window closing - diagnostics only */ }
}
const SHARE_THROTTLE_REAPPLY_MS = 4_000;
let shareThrottleTimer: ReturnType<typeof setInterval> | null = null;
let callPriorityTimer: ReturnType<typeof setInterval> | null = null;
// Mirror of "the renderer says a call is live" for main-process decisions
// (the updater never installs under an active call). Every place that ends a
// call (reload, crash, navigation) already goes through syncCallPriority.
let callMediaActive = false;
// Same idea for the freeze record's state flags (freeze-evidence.ts).
let sharingActive = false;
let cameraLiveActive = false;
const syncCallPriority = (change: { enabled?: boolean; inCall?: boolean; sharing?: boolean; cameraLive?: boolean }) => {
  // ONE setting drives the call-time boost AND the screen-share boost.
  if (change.enabled !== undefined) applyGamingSetting(change.enabled, callPriority, sharePriority);
  if (change.inCall !== undefined) { callPriority.setInCall(change.inCall); callMediaActive = change.inCall; }
  if (change.sharing !== undefined) { sharePriority.setSharing(change.sharing); sharingActive = change.sharing; }
  if (change.cameraLive !== undefined) cameraLiveActive = change.cameraLive;
  if (change.inCall !== undefined || change.sharing !== undefined || change.cameraLive !== undefined) prevSessionWriter?.notable();
  // Our camera published: the webcam's (Video Capture) process gets the throttle opt-out + GPU class with NO share running.
  if (change.cameraLive !== undefined) sharePriority.setCameraLive(change.cameraLive);
  if (callPriority.active && !callPriorityTimer) {
    callPriorityTimer = setInterval(() => callPriority.tick(), PRIORITY_REAPPLY_MS);
    callPriorityTimer.unref?.();
  } else if (!callPriority.active && callPriorityTimer) {
    clearInterval(callPriorityTimer);
    callPriorityTimer = null;
  }
  // The power-throttling opt-out follows processes that appear mid-share (a
  // restarted GPU process, a reloaded renderer) on a shorter beat than the
  // priority re-apply: a new process is throttled from its first second.
  if (sharePriority.throttleActive && !shareThrottleTimer) {
    shareThrottleTimer = setInterval(() => sharePriority.tickThrottle(), SHARE_THROTTLE_REAPPLY_MS);
    shareThrottleTimer.unref?.();
  } else if (!sharePriority.throttleActive && shareThrottleTimer) {
    clearInterval(shareThrottleTimer);
    shareThrottleTimer = null;
  }
};
syncCallPriority({ enabled: GAMING_VIDEO_AT_LAUNCH });
{
  const gamingSwitches = launchThrottleSwitches(GAMING_VIDEO_AT_LAUNCH, process.platform);
  for (const name of gamingSwitches.switches) app.commandLine.appendSwitch(name);
  for (const name of highPerformanceGpuSwitches(GAMING_VIDEO_AT_LAUNCH, process.platform, GPU_TOPOLOGY_AT_START)) app.commandLine.appendSwitch(name);
  // Linux hardware video encode (VA-API): decided above (LINUX_HW_ENCODE), merged
  // into the one --enable-features list here.
  const linuxHwEncode = LINUX_HW_ENCODE;
  const media = buildChromiumMediaSwitches(process.platform, SCREEN_CAPTURER_PREF, AUTO_CAPTURER.backend, linuxHwEncode.features);
  media.disableFeatures.push(...gamingSwitches.disableFeatures);
  // Linux hardware video decode: features decided above (LINUX_HW_DECODE), merged into the same two lists.
  for (const f of LINUX_HW_DECODE.enableFeatures) if (!media.enableFeatures.includes(f)) media.enableFeatures.push(f);
  for (const f of LINUX_HW_DECODE.disableFeatures) if (!media.disableFeatures.includes(f)) media.disableFeatures.push(f);
  if (GAMING_VIDEO_AT_LAUNCH) {
    console.log(`[Main] Prioritize-while-gaming switches ON at launch: ${[...gamingSwitches.switches, ...gamingSwitches.disableFeatures.map(f => `disable-features=${f}`)].join(', ')}`);
  }
  if (media.enableFeatures.length) {
    app.commandLine.appendSwitch('enable-features', media.enableFeatures.join(','));
  }
  if (media.disableFeatures.length) {
    app.commandLine.appendSwitch('disable-features', media.disableFeatures.join(','));
  }
  for (const [name, value] of captureLogSwitches(CAPTURE_LOG_ENABLED, CAPTURE_LOG_FILE, { packaged: IS_PACKAGED })) {
    app.commandLine.appendSwitch(name, value);
  }
  // Off: delete any stale log. On: keep last launch's as .prev (if within the
  // cap) and start empty, so the overlay only ever parses this run's capture.
  // Never throws. Skipped under the smoke test (it never enables the log).
  if (!IS_SMOKE_TEST) prepareCaptureLogFiles(USER_DATA_DIR, CAPTURE_LOG_ENABLED);
  if (CAPTURE_LOG_ENABLED) {
    // Chromium has no size limit of its own on this file and appends for as
    // long as a share runs; hold it under the cap.
    setInterval(() => { void enforceCaptureLogCap(CAPTURE_LOG_FILE); }, 15_000).unref();
    console.log(`[Main] Capture-timing log ON (${STARTUP_FLAGS.source.captureLog}) → ${CAPTURE_LOG_FILE}`);
  }
  // In the Performance log too, so a diagnostics report says which capturer
  // (and whether DXGI was in the process at all) without a console.
  freezeMonitor.event('capture:switches', 0,
    `pref=${SCREEN_CAPTURER_PREF} auto=${AUTO_CAPTURER.backend} enable=${media.enableFeatures.join(',') || '-'} disable=${media.disableFeatures.join(',') || '-'} picker=${PICKER_ENUMERATION}${SOURCES_HELPER_FAILED_AT_START ? ' helper-failed-last-launch' : ''}${process.platform === 'linux' ? ` linux_hw_encode=${linuxHwEncode.reason} linux_hw_decode=${LINUX_HW_DECODE.reason} gpus=${LINUX_HW_DECODE.gpus || '-'} nvidia_decode=${LINUX_HW_DECODE.nvidia}` : ''}`);
  if (linuxHwEncode.enable) console.log(`[Main] Linux hardware video encode requested at launch (${linuxHwEncode.reason}): enable-features=${linuxHwEncode.features.join(',')}`);
  if (SCREEN_CAPTURER_PREF !== 'auto') {
    console.log(`[Main] Screen capturer forced: ${SCREEN_CAPTURER_PREF} (${STARTUP_FLAGS.source.screenCapturer})`);
  } else if (process.platform === 'win32') {
    console.log(`[Main] Screen capturer auto: ${AUTO_CAPTURER.backend} (${AUTO_CAPTURER.why})`);
  }
}

// ── Linux screen share (Wayland) ─────────────────────────────────────────
//
// This is the fix for "screen share brings up a Chrome-looking picker
// instead of Cipherline's own, and it doesn't actually work after you
// choose something": that picker isn't ours. setDisplayMediaRequestHandler
// below (search for it) intercepts getDisplayMedia and shows our own
// ScreenSharePickerModal via 'show-screenshare-picker' — the exact same
// code path Windows uses. On a Wayland session, two things were missing
// for it to work the same way there:
//
//   1. Without --ozone-platform-hint, Electron runs as an X11 client under
//      XWayland rather than a native Wayland client. desktopCapturer then
//      uses the legacy X11 capture backend, which can enumerate windows
//      that belong to XWayland but generally can't produce real frames for
//      native Wayland surfaces — sources may LIST, but the resulting stream
//      is blank/frozen. That's "I select one and it doesn't work."
//   2. Without WebRTCPipeWireCapturer, Chromium's PipeWire-backed capturer
//      (the thing that talks to the xdg-desktop-portal ScreenCast portal
//      and is what actually captures Wayland surface content) isn't
//      guaranteed on. When it's off, Chromium can silently fall back to
//      its OWN built-in getDisplayMedia picker instead of ever reaching
//      setDisplayMediaRequestHandler — which is the literal "Chrome-looking
//      selector" being reported: it's Chromium's picker, not Cipherline's.
//
// Together these make desktopCapturer.getSources() return real,
// screenshottable Wayland sources, keep getDisplayMedia routed through our
// own handler, and let Windows and Linux go through the identical picker
// and IPC flow from here on.
//
// Linux-only: Ozone is a Linux windowing concept and Chromium ignores both
// switches elsewhere, but scoping explicitly avoids any surprise on a
// platform where nothing here is relevant. Under X11 (not Wayland) this
// is a no-op — Ozone auto-detects and stays on the X11 backend, matching
// today's already-working behavior.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  // The `WebRTCPipeWireCapturer` feature still goes in with the other media
  // features above (buildChromiumMediaSwitches) — a second 'enable-features'
  // append here would replace that list rather than add to it — but Chromium
  // 150 has no such feature any more: the capturer is picked by the Ozone
  // platform alone, i.e. by the hint above (see capture-flags.ts).
}

let mainWindow: BrowserWindow | null = null;
/** Set once the near bridge exists: the page that drives an own-device transfer was reloaded or died (see `NearBridge.rendererLost`). */
let nearRendererLost: (() => boolean) | null = null;

// ── Interface size (Settings → Accessibility; electron/ui-scale.ts) ─────────
// Main window only. Created on first use, after the SecureStore barrier (the
// first use is createWindow, which runs after it); a locked/unavailable store
// reads as the default and a write that fails applies for this session only.
/** The call in a window of its own: the one window the app's page may open (electron/call-popout.ts). */
let callPopoutHost: CallPopoutHost | null = null;
const CALL_POPOUT_FILE = () => path.join(app.getPath('userData'), 'call-popout.json');
let paymentWindowsHost: ReturnType<typeof createPaymentWindows> | null = null;
function paymentWindows() {
  return (paymentWindowsHost ??= createPaymentWindows(ipcMain));
}

function callPopout(): CallPopoutHost {
  callPopoutHost ??= createCallPopout({
    ipcMain,
    other: (r) => paymentWindows().popup(r),
    displays: () => screen.getAllDisplays(),
    displayFor: (r) => screen.getDisplayMatching(r),
    chrome: () => {
      const colors = paletteForState(deviceThemeState(), bootPalette);
      return {
        ...callPopoutChromeFor(process.platform, titleBarColoursFor(colors, nightDive.active())),
        backgroundColor: colors.windowBackground,
      };
    },
    fullscreen: (win) => attachHtmlFullscreen(win, {
      displayBoundsFor: (b) => screen.getDisplayMatching(b).bounds,
      defer: (fn, ms) => { setTimeout(fn, ms); },
    }),
    lockZoom: (wc) => lockPageZoom(wc, { scalable: true, onShortcut: (action) => { uiScale().step(mainWindow, action); } }),
    zoom: (wc) => { resetZoomToIntended(wc); },
    read: () => JSON.parse(fs.readFileSync(CALL_POPOUT_FILE(), 'utf8')),
    write: (p) => { fs.writeFileSync(CALL_POPOUT_FILE(), JSON.stringify(p)); },
    log: (line) => console.log(line),
  });
  return callPopoutHost;
}

let uiScaleCtl: UiScaleController | null = null;
function uiScale(): UiScaleController {
  if (!uiScaleCtl) {
    uiScaleCtl = createUiScaleController({
      readStored: () => { try { return secureStore.get(UI_SCALE_STORE_KEY); } catch { return null; } },
      writeStored: (v) => { secureStore.set('uiScale', v); },
      workAreaFor: (bounds) => screen.getDisplayMatching(bounds).workArea,
      applyZoomFactor: (factor) => {
        setIntendedZoomFactor(factor);
        if (mainWindow && !mainWindow.isDestroyed()) resetZoomToIntended(mainWindow.webContents);
        callPopoutHost?.rezoom();
      },
      notify: (state: UiScaleState) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ui-scale:changed', state);
      },
    });
  }
  return uiScaleCtl;
}

// The apps a Linux Wayland window share can take audio from: the handles main issued for the
// addon's list, and the rules for starting one. See app-audio.ts. Ends with the share, like the grant.
const appAudio = createAppAudio();

// Who may start a screen / window capture, and under what silent conditions
// audio may follow. See capture-consent.ts: our picker mints a one-time grant,
// the capture presents it, and a SCREEN/WINDOW capture without a valid grant
// gets this native (non-renderer-forgeable) dialog. Audio never gets a dialog.
const captureConsent = createCaptureConsent({
  confirm: async (prompt: ConsentPrompt): Promise<boolean> => {
    const text = describePrompt(prompt);
    const opts: Electron.MessageBoxOptions = {
      type: 'warning',
      // "Don't allow" is index 0 AND the default AND the dismiss result, so a
      // stray Enter, a synthetic key event or closing the dialog all deny.
      buttons: ["Don't allow", 'Allow'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Cipherline',
      message: text.message,
      detail: text.detail,
    };
    const { response } = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, opts)
      : await dialog.showMessageBox(opts);
    return response === 1;
  },
});

// HDR screen shares (electron/hdr-share.ts): `CIPHERLINE_HDR_SHARE` = off
// (DEFAULT since 2026-10-24 - unverified native path, see parseHdrSharePref)
// | auto (our tone-mapped capture for a screen in HDR mode) | force (also
// for an SDR screen - exercises the whole pipeline on any PC).
const HDR_SHARE_PREF = parseHdrSharePref(process.env.CIPHERLINE_HDR_SHARE);
const hdrShare = createHdrShareController({
  // Resolved lazily: the addon loads after app.whenReady().
  native: {
    hdrCaptureStart: (o, cb) => audioCaptureAddon?.hdrCaptureStart?.(o, cb),
    hdrCaptureRelease: (slot, generation) => audioCaptureAddon?.hdrCaptureRelease?.(slot, generation),
    hdrCaptureStop: () => audioCaptureAddon?.hdrCaptureStop?.(),
    hdrCaptureStats: () => audioCaptureAddon?.hdrCaptureStats?.(),
  },
  sharedTexture: sharedTexture as unknown as SharedTextureLike,
  notifyEnded: (target, sessionId, reason) => {
    try {
      const frame = target as Electron.WebFrameMain;
      if (!frame.isDestroyed()) frame.send('share:hdr-ended', sessionId, reason);
    } catch { /* the window is gone */ }
  },
  log: (m) => console.log(m),
});

// Quick Screen Share: what was in front at the moment of the key press
// (quick-share-foreground.ts). Captured HERE, in the shortcut callback, before
// Cipherline or the renderer can take focus; the renderer never supplies it.
const quickShareForeground = createQuickShareForegroundStore();

/**
 * Every OS-delivered global-shortcut press (Electron's globalShortcut AND the
 * KDE path) goes through here: it is trusted input for capture-consent.ts, and
 * for the Quick Screen Share action it also records the foreground window.
 * Windows only - elsewhere the capture is "unknown" and the renderer falls back
 * to its game / primary-screen choice (no cheap foreground-window API in the
 * addon on macOS, none on Linux/Wayland: share-platform.ts).
 */
function noteGlobalShortcutPress(actionId: string): void {
  captureConsent.notePresence(null); // an OS-delivered key press, not renderer code
  if (actionId !== 'quick-screenshare') return;
  let raw: unknown = null;
  if (process.platform === 'win32' && audioCaptureAddon && typeof audioCaptureAddon.getForegroundInfo === 'function') {
    try { raw = audioCaptureAddon.getForegroundInfo(); } catch { raw = null; }
  }
  quickShareForeground.capture(raw);
}

// Fixed port (not 0/random) so the renderer's origin is stable across launches.
// Random ports would give a different origin every run, wiping localStorage
// (auth tokens, keys) and IndexedDB (message/attachment caches) each time —
// Chromium keys per-origin storage on full host+port.
//
// Module scope rather than local to createWindow because a *second* launch also
// needs it: when this port is already bound, that second instance talks to the
// running one over it (see handOffToRunningInstance) instead of failing.
//
// The smoke test is the one deliberate exception. It is a throwaway launch that
// only checks the renderer paints — it has no local data whose origin needs
// preserving. And on a machine that is BOTH a CI runner and someone's test PC
// (a normal setup here), the fixed port would be held by their own running
// client, so the build would fail with a bare "no window" timeout that names
// nothing about the real cause. A separate port keeps a running client and a
// build from colliding.
// The update-survival gate gets its own port for the same reason (42919).
const CIPHERLINE_PROD_PORT = IS_SMOKE_TEST ? 42918 : IS_UPDATE_SURVIVAL ? UPDATE_SURVIVAL_PORT : 42917;
// The safe copy of the page's database (store-safety.ts). Made on first use:
// the profile folder is only decided once storage-boot.ts has run.
let storeSafetyInstance: StoreSafety | null = null;
const storeSafety = (): StoreSafety => (storeSafetyInstance ??= new StoreSafety({
  profile: app.getPath('userData'),
  origin: DEV_SERVER_URL ?? `http://127.0.0.1:${CIPHERLINE_PROD_PORT}`,
  log: (line) => console.log(`[StoreSafety] ${line}`),
}));
app.on('will-quit', () => storeSafetyInstance?.noteNow());
// Set to true before calling app.quit() so the minimize-to-tray close intercept
// lets the quit go through rather than just hiding the window.
// Wrapped in an object so tray.ts callbacks can read the latest value by reference.
// Both `isQuitting` and `isQuittingRef.value` must be kept in sync.
let isQuitting = false;
// "An import is running — quit anyway?" (discord-import/quit-guard.ts): the
// renderer reports a background Discord import; the window's real close and the
// tray's Quit ask first. Asked before a quit starts, never from before-quit.
const discordImportQuitGuard = createQuitGuard((opts) => (mainWindow && !mainWindow.isDestroyed()
  ? dialog.showMessageBox(mainWindow, opts)
  : dialog.showMessageBox(opts)));
let closeConfirmedWhileImporting = false;
setTrayQuitConfirm(() => discordImportQuitGuard.confirmQuit());
// When close-to-tray last hid the window (0 = not hidden that way), and the
// updater's reaction to it being shown again (set once the updater block runs).
let trayHiddenAt = 0;
let onWindowReopened: ((hiddenForMs: number) => void) | null = null;
const isQuittingRef = { value: false };
// An update install owns the next quit (update-quit.ts): no close handler may veto it.
const updateQuit = new UpdateQuitGate();
function setIsQuitting(v: boolean) { isQuitting = v; isQuittingRef.value = v; }

// Current tray menu state — kept in sync by IPC pushes from the renderer.
let trayState: TrayMenuState = { unreadCount: 0, dndActive: false, dndManual: false, status: 'online' };

/** Create or destroy the system-tray icon depending on the `enabled` flag.
 *  Delegates to tray.ts which owns the full menu logic. */
function updateTray(enabled: boolean): void {
  if (!mainWindow) return;
  setupTray(enabled, mainWindow, isQuittingRef, trayState);
}

// ── Start at login (Windows / macOS / Linux) ─────────────────────────────────
// The decisions live in ./login-item.ts (pure, unit tested); these wrappers
// only perform the Electron / filesystem calls. Every read and every write is
// built from the SAME `loginItemTarget()` — reading with different path/args
// than the item was written with is what made the toggle snap back OFF.

function currentLoginItemTarget(): LoginItemTarget {
  return loginItemTarget({
    platform: process.platform,
    isPackaged: IS_PACKAGED,
    execPath: process.execPath,
    appImage: process.env.APPIMAGE,
    portableExecutable: process.env.PORTABLE_EXECUTABLE_FILE,
  });
}

function xdgAutostartFile(): string {
  return xdgAutostartPath(os.homedir(), process.env.XDG_CONFIG_HOME);
}

function readXdgAutostart(): string | null {
  try { return fs.readFileSync(xdgAutostartFile(), 'utf8'); } catch { return null; }
}

function readLoginItemState(target: LoginItemTarget = currentLoginItemTarget()): LoginItemState {
  switch (target.kind) {
    case 'windows':
    case 'mac':
      return interpretElectronLoginItem(target, app.getLoginItemSettings(electronLoginItemQuery(target)));
    case 'xdg':
      return { supported: true, enabled: interpretXdgEntry(readXdgAutostart()).enabled, needsApproval: false };
    default:
      return { supported: false, enabled: false, needsApproval: false };
  }
}

function writeLoginItem(enabled: boolean, target: LoginItemTarget = currentLoginItemTarget()): void {
  switch (target.kind) {
    case 'windows': {
      app.setLoginItemSettings(electronLoginItemSettings(target, enabled));
      if (!enabled) {
        // An entry for this exe under another value name (an older build's
        // default AppUserModelId) survives the by-name delete and would keep
        // launching the app — and keep the toggle reading ON.
        const after = app.getLoginItemSettings(electronLoginItemQuery(target));
        for (const name of leftoverWindowsLaunchItemNames(after.launchItems, target.path)) {
          app.setLoginItemSettings({ openAtLogin: false, path: target.path, name });
        }
      }
      return;
    }
    case 'mac':
      app.setLoginItemSettings(electronLoginItemSettings(target, enabled));
      return;
    case 'xdg':
      setXdgAutostart(fs, path.dirname(xdgAutostartFile()), target.exec, enabled);
      return;
    default:
      return;
  }
}

// ── Window geometry persistence ───────────────────────────────────────────────
// Saves/restores window size, position and maximised state across launches.
// Uses a plain JSON file in the Electron userData directory (no encryption
// needed — geometry isn't sensitive). Sidebar widths are already persisted as
// ratios in the renderer's localStorage; only the OS-level window state is
// handled here.
interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized: boolean;
}

const WINDOW_STATE_FILE = () =>
  path.join(app.getPath('userData'), 'window-state.json');

/**
 * Read the last saved state; returns sane defaults on any error.
 *
 * This naturally satisfies both geometry requirements without branching on
 * install-vs-update:
 *  - First install — no window-state.json exists yet, so we fall through to
 *    `defaults`: 1280×720 (Discord's first-launch size), no x/y so Electron
 *    centres it on the primary display.
 *  - Update / normal launch — window-state.json lives in userData, which
 *    survives updates, so the geometry the user left the window at (saved on
 *    every move/resize and on close, i.e. right before the update applied on
 *    quit) is restored verbatim.
 */
function loadWindowState(): WindowState {
  const defaults: WindowState = { width: 1280, height: 720, isMaximized: false };
  try {
    const raw = fs.readFileSync(WINDOW_STATE_FILE(), 'utf8');
    const saved = JSON.parse(raw) as Partial<WindowState>;

    const width  = typeof saved.width  === 'number' && saved.width  >= 800  ? saved.width  : defaults.width;
    const height = typeof saved.height === 'number' && saved.height >= 560  ? saved.height : defaults.height;

    // Verify the saved position is still on a connected display.
    // If the user has disconnected/rearranged monitors we fall back to centred
    // rather than opening in an invisible off-screen position.
    if (typeof saved.x === 'number' && typeof saved.y === 'number') {
      const displays = screen.getAllDisplays();
      const onScreen = displays.some(d => {
        const { x, y, width: dw, height: dh } = d.workArea;
        // Require at least a 100×100 portion of the window to be visible.
        const wRight  = saved.x! + width;
        const wBottom = saved.y! + height;
        return (
          wRight  > x + 100 &&
          saved.x! < x + dw - 100 &&
          wBottom > y + 100 &&
          saved.y! < y + dh - 100
        );
      });
      if (onScreen) {
        return { x: saved.x, y: saved.y, width, height, isMaximized: !!saved.isMaximized };
      }
    }

    // Position unknown or off-screen — let the OS centre the window.
    return { width, height, isMaximized: !!saved.isMaximized };
  } catch {
    return defaults;
  }
}

/** Write the current window state to disk. Call on move/resize/close. */
function saveWindowState(win: BrowserWindow): void {
  if (!win || win.isDestroyed()) return;
  const isMaximized = win.isMaximized();
  // getNormalBounds returns the restored (un-maximised) size/position so we
  // remember the sensible size even when the user closes while maximised.
  const { x, y, width, height } = win.getNormalBounds();
  const state: WindowState = { x, y, width, height, isMaximized };
  try { fs.writeFileSync(WINDOW_STATE_FILE(), JSON.stringify(state)); } catch { /* best-effort filesystem operation; failure is non-fatal */ }
}

/** This process serves dist/ on CIPHERLINE_PROD_PORT (set once, never cleared). */
let prodServerListening = false;

// `unmapped`: a Linux login launch with "start minimized" never maps the window (login-item.ts
// keepLoginWindowUnmapped); it is built hidden and mapped by the first raise (second launch, tray).
async function createWindow(csp: string, startHidden = false, unmapped = false) {
  // NOT here: the unclean-exit marker is taken over only once this instance
  // has won the loopback port below (startSessionMarker). A second launch that
  // slipped past the single-instance lock gets this far, then hands off and
  // app.exit(0)s — it used to report the RUNNING instance's marker as an
  // unclean exit and leave its own behind.
  const savedState = loadWindowState();
  // Interface size: the first paint is already at the chosen (display-clamped) scale.
  const initialZoom = uiScale().factorFor({
    x: savedState.x ?? 0, y: savedState.y ?? 0, width: savedState.width, height: savedState.height,
  });
  // The device's theme (electron/theme-boot.ts): the window's own background
  // and the Windows caption overlay are painted before the renderer exists, so
  // they come from the stored theme id, read here before the window is made.
  const themeColors = paletteForState(deviceThemeState(), bootPalette);

  mainWindow = new BrowserWindow({
    // Explicit, not left to fall back: index.html's own <title> takes over
    // once the page finishes loading anyway (Electron applies the loaded
    // document's <title> over this option), so this only matters for the
    // brief pre-load window — but set it for real rather than relying on
    // that fallback chain, which is exactly what let the npm workspace name
    // ("desktop") leak into the Windows taskbar hover tooltip before.
    title: 'Cipherline',
    // When the installer splash is showing, the main window is built up behind
    // it and only revealed once startup work completes (see finalizeInstaller).
    show: !startHidden && !unmapped,
    x: savedState.x,
    y: savedState.y,
    width: savedState.width,
    height: savedState.height,
    // Floor sized so the 4-pane layout never cramps/wraps: rail (68) + chat
    // list (~264) + a comfortable chat column (~400) + context panel (~250) +
    // resize handles. Below this the chat column would squeeze and text wraps.
    minWidth: 1000,
    // 720 keeps the tall sign-up form from clipping; the auth screen also
    // scrolls as a safety net below this.
    minHeight: 720,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Renderer sandbox: load-bearing per CLAUDE.md ("never weaken"). Set
      // explicitly so a future preload edit can't silently drop the sandbox.
      sandbox: true,
      // Settings → Accessibility → Interface size (electron/ui-scale.ts).
      zoomFactor: initialZoom,
      // Disable Chromium's background throttling: when the window is hidden or
      // minimized, Chromium normally freezes timers (including our 15s WS
      // heartbeat) and suspends network I/O (ERR_NETWORK_IO_SUSPENDED). That
      // kills the WebSocket, forces a reconnect loop that itself stalls while
      // backgrounded, and results in the "slow messages / had to restart to
      // receive" / flaky typing indicators the user reported. A messaging app
      // needs identical fidelity foreground vs background — no reason to keep
      // the default here.
      backgroundThrottling: false,
      // Spell check is on by default in Electron, but explicit is clearer.
      // The actual suggestion menu is wired below via webContents.on('context-menu').
      spellcheck: true,
    },
    // frame:false removes the OS titlebar entirely on Windows/Linux.
    // On macOS, titleBarStyle:'hiddenInset' keeps the native traffic lights.
    frame: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    // Native window-controls overlay on Windows AND Linux (macOS keeps its
    // traffic lights). Colours match the app's top drag bar — `bg-cl-abyss`
    // with cl-text glyphs (theme-boot.ts) and the same 34px height — so the
    // min/maximise/close buttons blend into the titlebar.
    //
    // Linux used Dashboard.tsx's HTML <WindowControls> instead, and they broke
    // twice: a fixed drag strip stacked over them swallowed every click (the
    // 1.0.23 report from Arch KDE Wayland), and they only existed in the
    // Dashboard bar, so the sign-in screen and full-window surfaces had no
    // window buttons at all. The overlay is hit-tested by the browser process,
    // above any page drag region. Why, and how it was verified:
    // electron/window-chrome.ts.
    //
    // Never draw both: `navigator.windowControlsOverlay.visible` in the
    // renderer is the ground truth for whether this overlay is on screen, and
    // the HTML fallback draws only while it is false (src/utils/windowControls.ts).
    // (2026-08: enabling the overlay on Linux WITHOUT that check stacked the
    // two sets of buttons — the stray dash beside the minimise button.)
    titleBarOverlay: titleBarOverlayFor(process.platform, themeColors.titleBar),
    // NOT transparent, deliberately. Windows 11's DWM rounds the corners of
    // an opaque frameless window by itself, so transparency buys nothing
    // visible here — while a transparent window has documented costs on
    // Windows (Electron's "Transparent windows" limitations: not resizable
    // the native way, no maximize via the system menu / title-bar
    // double-click) and composites per-pixel alpha in DWM on every frame.
    // backgroundColor below paints the window before the renderer does.
    transparent: false,
    backgroundColor: themeColors.windowBackground,
  });

  // HIGH-17: Enable screen-capture protection immediately on window creation
  // as a transient safe-by-default state for the brief window before the
  // renderer mounts and pushes the user's actual, persisted preference via
  // win:set-content-protection (usePrivacySettings.ts — default OFF, opt-in
  // via Settings → Privacy & Safety; see the comment near that IPC handler
  // below). Users who've opted IN keep protection continuously (their
  // persisted `true` is what gets pushed); users who haven't will see it
  // flip off within milliseconds of launch. This comment previously claimed
  // "Default is always ON," which contradicted the renderer's actual
  // steady-state default (OFF) — corrected here, no behavior change.
  try { mainWindow.setContentProtection(true); } catch { /* older Electron */ }

  // Restore maximised state AFTER the window is created so minWidth/minHeight
  // are already applied and the window chrome is fully initialised. When the
  // installer splash is up the window is still hidden — maximising a hidden
  // window can be dropped on show(), so defer it to finalizeInstaller (which
  // maximises right after revealing the window) instead.
  if (savedState.isMaximized) {
    if (startHidden) pendingMainMaximize = true;
    else if (unmapped) {
      // Maximising a hidden window can be dropped on show(): apply it when the first raise maps it.
      const w = mainWindow;
      w.once('show', () => { if (!w.isDestroyed()) w.maximize(); });
    } else mainWindow.maximize();
  }

  // Persist window geometry on move/resize (debounced to avoid hammering disk
  // during live dragging) and immediately on close so the last position is
  // always captured even if the app is force-quit.
  let _saveStateTimer: ReturnType<typeof setTimeout> | null = null;
  // A page's fullscreen request (a video's button, YouTube's, the call overlay)
  // is real OS fullscreen over the whole display, and leaving it restores the
  // exact previous window state (electron/html-fullscreen.ts).
  const htmlFullscreen: HtmlFullscreenHandle = attachHtmlFullscreen(mainWindow, {
    displayBoundsFor: (b) => screen.getDisplayMatching(b).bounds,
    defer: (fn, ms) => { setTimeout(fn, ms); },
    log: (line) => console.log(line),
  });
  const debouncedSaveState = () => {
    // Never persist the fullscreen size as the window's own.
    if (htmlFullscreen.active() || mainWindow?.isFullScreen()) return;
    if (_saveStateTimer) clearTimeout(_saveStateTimer);
    _saveStateTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow);
      _saveStateTimer = null;
    }, 600);
  };
  mainWindow.on('resize', debouncedSaveState);
  mainWindow.on('move',   debouncedSaveState);
  // P2-ELEC-8: register AFTER mainWindow is assigned so they're not no-ops.
  mainWindow.on('maximize',   () => mainWindow?.webContents.send('win:maximized', true));
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('win:maximized', false));
  // OS-level window focus / attention pushes for the renderer (P2-ELEC-8 again:
  // these were registered in the IPC block before this window existed, so
  // they were no-ops — see the note there). Bound to THIS window, which also
  // covers a window re-created after a renderer crash.
  //  - focus: the renderer's DOM 'focus' is unreliable when switching back
  //    from another native app; BrowserWindow 'focus' fires unconditionally.
  //  - blur / minimize / hide: Continuity's "definitely not attentive"
  //    signals (useRealtime.ts sends an off-cycle presence:heartbeat
  //    {active:false} on each). 'minimize' and 'hide' get their own push
  //    because some window managers don't blur on minimise, and close-to-tray
  //    hides without blurring.
  //  - minimize / hide / focus also drive the renderer's idle-motion gate
  //    (src/utils/idleMotion.ts): with backgroundThrottling:false the page is
  //    never told it is hidden, so this is the only way it learns to stop
  //    decorative animation while nobody can see it.
  {
    const win = mainWindow;
    const push = (channel: string) => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel);
    };
    win.on('focus', () => push('window:focus'));
    win.on('blur', () => push('window:blur'));
    win.on('minimize', () => push('window:minimize'));
    // Guarded (push): 'hide' can also fire while a window is being torn down.
    win.on('hide', () => push('window:hide'));
    // "Closed it, then reopened it" with close-to-tray: the process never
    // quit, so the updater gets its chance here (update-install.ts, 'reopen').
    win.on('show', () => {
      const at = trayHiddenAt;
      trayHiddenAt = 0;
      if (at && onWindowReopened) onWindowReopened(Date.now() - at);
    });
  }
  // Also flush immediately on close so a quick quit doesn't miss the last resize.
  // When minimize-to-tray is enabled and the user isn't explicitly quitting,
  // intercept the close and hide the window to the tray instead.
  // Windows force-shutdown / restart / log-off: the OS ends the session
  // without a normal quit. That is a clean end, not a crash — drop the
  // unclean-exit marker (powerMonitor 'shutdown' covers macOS/Linux).
  // Also lets the close through: with minimize-to-tray on (the default), a
  // close that hides instead of closing must never stall a log-off.
  mainWindow.on('session-end', () => beginQuit('session-end'));
  // Windows is NEGOTIATING a shutdown / restart / log-off (WM_QUERYENDSESSION).
  // It can still be cancelled, so this is not a quit (the window must keep
  // hiding to the tray), but Windows kills the child processes next and may
  // end this one without ever dispatching session-end: drop the marker and
  // stop counting deaths now; re-arm if the session is still here afterwards.
  // No preventDefault: we never hold up the OS.
  mainWindow.on('query-session-end', () => {
    sessionLifecycle.suspectSessionEnd();
    if (sessionEndResumeTimer) clearTimeout(sessionEndResumeTimer);
    sessionEndResumeTimer = setTimeout(() => {
      sessionEndResumeTimer = null;
      sessionLifecycle.resumeAfterSuspectedEnd();
    }, SESSION_END_SUSPECT_MS);
    sessionEndResumeTimer.unref?.();
  });
  mainWindow.on('close', (e) => {
    if (_saveStateTimer) { clearTimeout(_saveStateTimer); _saveStateTimer = null; }
    saveWindowState(mainWindow!);
    // secureStore.get() now THROWS if the store never initialized (it used to
    // return a null that callers could not tell from "never set"). That is the
    // behaviour we want everywhere else, but an exception thrown out of a
    // 'close' handler would leave the user with a window they cannot close.
    // Read defensively here and treat any failure as "tray disabled", which is
    // the safe default: the window closes.
    let minimizeToTray = false;
    try { minimizeToTray = resolveBoolPref(secureStore.get('minimizeToTray'), DEFAULT_MINIMIZE_TO_TRAY); } catch { /* store unavailable */ }
    // Only hide when a tray icon really exists — otherwise (tray creation
    // failed, or the store was unreadable at boot so no tray was made) the
    // window would vanish with no way back but relaunching.
    const vetoable = closeMayBeVetoed({ updateQuitActive: updateQuit.active, isQuitting });
    const hidesToTray = vetoable && shouldHideToTrayOnClose({ isQuitting, minimizeToTray, trayExists: getTray() !== null });
    if (!vetoable) {
      // Quitting (for an update or otherwise): the close goes through; never hide or ask.
    } else if (hidesToTray) {
      e.preventDefault();
      mainWindow?.hide();
      trayHiddenAt = Date.now();
    } else if (shouldAskBeforeClose({ isQuitting, hidesToTray, importRunning: discordImportQuitGuard.isRunning(), confirmed: closeConfirmedWhileImporting })) {
      // A real close while a Discord import runs: ask, then close again on "Quit anyway".
      e.preventDefault();
      const win = mainWindow;
      void discordImportQuitGuard.confirmQuit().then((go) => {
        if (!go || !win || win.isDestroyed()) return;
        closeConfirmedWhileImporting = true;
        win.close();
      });
    }
  });
  // A reload / crash of the renderer ends its import: nothing to ask about any more.
  // (Its own listeners on a local: the crash / quit wiring tests read the first `mainWindow.webContents.on('render-process-gone'`.)
  const importWc = mainWindow.webContents;
  importWc.on('did-navigate', () => discordImportQuitGuard.setRunning(false));
  importWc.on('render-process-gone', () => discordImportQuitGuard.setRunning(false));

  // Screen-capture protection: blanks Cipherline's window in OS-level
  // screenshots + screen recordings where the platform honours the flag
  // (Windows: full coverage; macOS: screenshots only, recordings bypass).
  // User-controllable via Settings → Privacy & Safety. Default OFF — the
  // renderer pushes the persisted preference up on startup via the
  // win:set-content-protection IPC once AuthContext mounts.

  // Interface size: raise the minimum / grow the window for the stored scale
  // FIRST (ui-scale.ts rule 5), then lock zoom to that factor. Accidental zoom
  // (Ctrl+wheel, pinch) stays blocked; Ctrl/Cmd + = / - / 0 step the setting.
  uiScale().apply(mainWindow, 'init');
  lockPageZoom(mainWindow.webContents, {
    scalable: true,
    onShortcut: (action) => { uiScale().step(mainWindow, action); },
  });
  {
    // A different display can hold a different maximum (rule 4): re-check
    // after a move or a display change; the controller only reports changes.
    const win = mainWindow;
    let t: ReturnType<typeof setTimeout> | null = null;
    const recheck = () => {
      if (t) clearTimeout(t);
      t = setTimeout(() => { t = null; if (!win.isDestroyed()) uiScale().apply(win, 'display'); }, 300);
    };
    win.on('moved', recheck);
    screen.on('display-metrics-changed', recheck);
    screen.on('display-added', recheck);
    screen.on('display-removed', recheck);
    win.once('closed', () => {
      if (t) clearTimeout(t);
      screen.removeListener('display-metrics-changed', recheck);
      screen.removeListener('display-added', recheck);
      screen.removeListener('display-removed', recheck);
    });
  }

  // CRIT-8: Block all renderer navigations away from the app origin.
  // Prevents HTML injection → external page load → full node privilege escalation.
  // One exception, by a one-time ticket: the empty page the call is drawn into (call-popout.ts sets the window-open rule).
  callPopout().attach(mainWindow);
  // A bank's sign-in and a redirect method's page (payment-windows.ts).
  paymentWindows().attach(mainWindow);
  mainWindow.webContents.on('will-navigate', (event, url) => {
    let parsed: URL;
    try { parsed = new URL(url); } catch { event.preventDefault(); return; }
    const devUrl = DEV_SERVER_URL;
    if (devUrl) {
      const devParsed = new URL(devUrl);
      if (parsed.host !== devParsed.host) event.preventDefault();
    } else {
      // L1: check full origin (scheme+host+port) — any other port on 127.0.0.1 is not our app
      if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || parsed.port !== '42917') event.preventDefault();
    }
  });
  mainWindow.webContents.on('will-redirect', (event, url) => {
    let parsed: URL;
    try { parsed = new URL(url); } catch { event.preventDefault(); return; }
    const devUrl = DEV_SERVER_URL;
    if (devUrl) {
      const devParsed = new URL(devUrl);
      if (parsed.host !== devParsed.host) event.preventDefault();
    } else {
      // L1: check full origin (scheme+host+port) — any other port on 127.0.0.1 is not our app
      if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || parsed.port !== '42917') event.preventDefault();
    }
  });

  // Real user input, as seen by the browser process. 'input-event' is emitted
  // for input the OS delivered to this window (mouse buttons, keys, touch) and
  // is unreachable from page JavaScript - a synthetic dispatchEvent()/click()
  // never produces one. It is what lets a capture grant mean "the user just
  // chose this" (capture-consent.ts); mouse-move / wheel / hover do not count.
  const REAL_INPUT_TYPES = new Set(['mouseDown', 'mouseUp', 'keyDown', 'rawKeyDown', 'touchStart', 'touchEnd', 'gestureTap', 'gestureTapDown']);
  const mainContentsId = mainWindow.webContents.id;
  mainWindow.webContents.on('input-event', (_event, input) => {
    if (REAL_INPUT_TYPES.has(input.type)) captureConsent.notePresence(mainContentsId);
  });
  mainWindow.webContents.once('destroyed', () => {
    captureConsent.forgetSender(mainContentsId);
    hdrShare.stop('renderer_gone');
    appAudio.forgetSender(mainContentsId);
  });

  // HIGH-16: DevTools in dev only. In production, block the shortcut and close
  // DevTools if somehow opened (e.g. via remote debugging).
  if (DEV_SERVER_URL) {
    // P2-ELEC-23: Use a window-local shortcut (before-input-event) instead of
    // globalShortcut so Ctrl+Shift+I is only intercepted while Cipherline is
    // focused — not stolen from other apps (e.g. browser DevTools).
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.key !== 'I' || !input.shift) return;
      const isMod = process.platform === 'darwin' ? input.meta : input.control;
      if (!isMod) return;
      event.preventDefault();
      if (mainWindow?.webContents.isDevToolsOpened()) {
        mainWindow.webContents.closeDevTools();
      } else {
        mainWindow?.webContents.openDevTools();
      }
    });
  } else if (!IS_SMOKE_TEST) {
    // In CI smoke test, leave DevTools open so Playwright's CDP can attach.
    mainWindow.webContents.on('devtools-opened', () => {
      mainWindow?.webContents.closeDevTools();
    });
  }

  const url = DEV_SERVER_URL;
  console.log('[Main] VITE_DEV_SERVER_URL:', url || '(not set)');
  
  if (url) {
    // Dev: no port to win — the single-instance lock is the only gate.
    startSessionMarker();
    console.log(`[Main] Attempting to load URL: ${url}`);
    await storeSafety().prepare();
    if (mainWindow.isDestroyed()) return;
    loadHandled('loadURL', mainWindow.loadURL(url));
    // Dev only (this branch never runs packaged). DevTools no longer opens by
    // itself: measured with the freeze harness against the Tier-1 dev setup,
    // an open DevTools roughly doubled the app's own freezes (time to
    // interactive 22.8 s vs 13-14.7 s; worst renderer stall 5.3 s vs 1.8-2.6 s;
    // main-process stalls 6.5 s total vs 1.5 s) — DevTools instruments every
    // DOM mutation and retains every logged object. Ctrl+Shift+I still opens
    // it, and CIPHERLINE_DEVTOOLS=1 restores the old always-open behaviour.
    if (process.env.CIPHERLINE_DEVTOOLS === '1') mainWindow.webContents.openDevTools();
  } else if (prodServerListening) {
    // macOS re-creating the window (Dock click after the last window closed):
    // this process already serves the port. Binding it again would hit
    // EADDRINUSE, "hand off" to ITSELF and app.exit(0) — the app silently
    // vanished, skipping the quit, so the next launch said it had crashed.
    loadHandled('loadURL', mainWindow.loadURL(`http://127.0.0.1:${CIPHERLINE_PROD_PORT}/`));
  } else {
    // Production — serve the bundled dist/ folder via a local HTTP server on a
    // random loopback port.  This gives the renderer an http://127.0.0.1:PORT
    // origin instead of the null origin produced by file://, which fixes
    // third-party embeds (YouTube, etc.) that reject null-origin parent pages.
    const distDir = path.join(__dirname, '../dist');
    const MIME: Record<string, string> = {
      '.html': 'text/html', '.js': 'application/javascript',
      '.css': 'text/css',   '.json': 'application/json',
      '.png': 'image/png',  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
      '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
      '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
      '.wav': 'audio/wav',  '.mp3': 'audio/mpeg',  '.webp': 'image/webp',
    };
    const prodServer = http.createServer((req, res) => {
      // DNS-rebinding guard: answer only requests addressed to our exact
      // loopback origin (instance-handoff.ts isExpectedLoopbackHost).
      if (!isExpectedLoopbackHost(req.headers.host, CIPHERLINE_PROD_PORT)) {
        res.writeHead(421); res.end(); return;
      }
      const urlPath = (req.url || '/').split('?')[0];

      // ── Second-instance handoff ────────────────────────────────────────────
      // A second launch can't bind this port, so it POSTs here instead: we come
      // to the front, take any deep link it was carrying, and it exits silently.
      // Checked BEFORE the SPA fallback below, which would otherwise answer
      // this path with index.html.
      //
      // Reachable only from loopback (listen() binds 127.0.0.1), but a web page
      // in any browser on this machine can also reach loopback, so: POST-only,
      // and rejected outright if the request carries the headers a browser
      // always attaches to a cross-site request. Our own second instance sends
      // neither. The capability behind it is "raise a window and hand over a
      // cipherline:// URL", which any local process already has via the
      // registered protocol handler — this adds no new authority, and the invite
      // it can deliver still lands on a modal the user has to accept.
      if (urlPath === FOCUS_ENDPOINT) {
        if (!isTrustedHandoffRequest(req.method, req.headers as Record<string, unknown>)) {
          res.writeHead(403); res.end(); return;
        }
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (chunk) => {
          body += chunk;
          if (body.length > MAX_HANDOFF_BODY) { body = ''; req.destroy(); }
        });
        req.on('end', () => {
          showAndFocusWindow(mainWindow);
          const deepLink = decodeHandoffBody(body);
          const themeCode = deepLink ? parseThemeDeepLink(deepLink) : null;
          const discoverSlug = deepLink ? parseDiscoverUrl(deepLink) : null;
          if (themeCode) sendDeepLinkTheme(themeCode);
          else if (discoverSlug) sendDeepLinkDiscover(discoverSlug);
          else if (deepLink) {
            const inviteCode = parseInviteLink(deepLink);
            if (inviteCode) sendDeepLinkInvite(inviteCode);
            else {
              const refCode = parseReferralUrl(deepLink);
              if (refCode) sendDeepLinkRef(refCode);
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(handoffResponseBody());
        });
        return;
      }

      const requested = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
      // Path-traversal guard. NOT `requested.startsWith(distDir)`: with no
      // trailing separator that lets a sibling like `<distDir>-evil/x` through.
      // This is the same rule as isPathInside() in ./path-containment (relative
      // path must neither climb out with '..' nor be absolute), written INLINE
      // on purpose: static analysis only recognises the check when it sits
      // directly in front of the file access it protects (wrapping it in a
      // helper hides it), and this handler is the one place reachable by a
      // request from outside the process. path-containment.test.ts pins both
      // spellings to the same verdicts.
      const relToDist = path.relative(distDir, requested);
      if (relToDist.startsWith('..') || path.isAbsolute(relToDist)) { res.writeHead(403); res.end(); return; }
      // SPA fallback — any path that isn't a real file serves index.html
      const abs = (!fs.existsSync(requested) || fs.statSync(requested).isDirectory())
        ? path.join(distDir, 'index.html')
        : requested;
      const ext  = path.extname(abs).toLowerCase();
      const mime = MIME[ext] || 'application/octet-stream';
      // Cache rules (static-cache.ts): hashed build files immutable, the rest revalidated by ETag, so Chromium can
      // keep each script's compiled code between launches instead of re-parsing the bundle every start.
      let etag: string | undefined;
      try { etag = etagFor(fs.statSync(abs)); } catch { /* vanished: the read below ends this response */ }
      // Set CSP directly on every response from our local server. This is the
      // primary CSP mechanism in production — no dependency on onHeadersReceived.
      const headers: Record<string, string> = {
        'Content-Type': mime,
        'Content-Security-Policy': csp,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': isImmutableAsset(distDir, abs) ? CACHE_IMMUTABLE : CACHE_REVALIDATE,
      };
      if (etag) headers.ETag = etag;
      if (etag && etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      res.writeHead(200, headers);
      // An 'error' with no listener is an uncaughtException in main (no JS
      // stack, recorded as a crash): a file that vanished between the
      // existsSync above and this open (an update replacing the bundle, an
      // ejected/translocated volume) must only end this one response.
      const body = fs.createReadStream(abs);
      body.on('error', (err: NodeJS.ErrnoException) => {
        console.warn(`[Main] static server could not read an app file (${err.code ?? 'error'})`);
        res.destroy();
      });
      body.pipe(res);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          prodServer.removeListener('error', onError);
          reject(err);
        };
        prodServer.once('error', onError);
        prodServer.listen(CIPHERLINE_PROD_PORT, '127.0.0.1', () => {
          prodServer.removeListener('error', onError);
          resolve();
        });
      });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
    } catch (err: any) {
      if (IS_SMOKE_TEST) {
        // In CI smoke test, dialogs would block forever — log and exit instead.
        // Name EADDRINUSE explicitly: the smoke test's only symptom is "no
        // window within 30s", so without this the actual cause never reaches
        // the build log.
        if (err?.code === 'EADDRINUSE') {
          console.error(
            `[Main] smoke test could not bind port ${CIPHERLINE_PROD_PORT} — something else is already using it. ` +
            `If this machine also runs a Cipherline client, that client is on 42917 and should not conflict; ` +
            `check for a stale smoke-test process.`
          );
        } else {
          console.error('[Main] HTTP server failed in smoke test:', err?.message || err);
        }
        app.exit(1);
        return;
      }
      if (err?.code === 'EADDRINUSE') {
        // Almost certainly another Cipherline. Hand this launch over to it —
        // raise its window, pass along any deep link — and disappear without a
        // word. This is what the user wanted by double-clicking the icon.
        const handedOff = await handOffToRunningInstance(CIPHERLINE_PROD_PORT, extractDeepLinkFromArgv(process.argv));
        if (handedOff) {
          console.log('[Main] port held by a running Cipherline — focused it and exiting quietly');
          app.exit(0);
          return;
        }
        // Nothing of ours answered, so the port belongs to some other program.
        // Telling the user "Cipherline is already running" here would be a lie
        // and would send them hunting for a process that doesn't exist.
        dialog.showErrorBox(
          'Cipherline can’t start',
          `Another program on this computer is using port ${CIPHERLINE_PROD_PORT}, which Cipherline needs.\n\n` +
          `Close that program and try again. Cipherline uses a fixed port so your messages and keys stay ` +
          `readable between launches — moving to a different one would lock you out of your own local data.`
        );
      } else {
        dialog.showErrorBox('Failed to start Cipherline', `Internal HTTP server error: ${err?.message || err}`);
      }
      app.quit();
      return;
    }
    console.log(`[Main] Serving dist/ on http://127.0.0.1:${CIPHERLINE_PROD_PORT}/`);
    prodServerListening = true;
    // This instance holds the port, so it IS the live one: take over the
    // unclean-exit marker (once per launch).
    startSessionMarker();
    // Before the page can open its database: a damaged one would be deleted.
    await storeSafety().prepare();
    if (mainWindow.isDestroyed()) return;
    loadHandled('loadURL', mainWindow.loadURL(`http://127.0.0.1:${CIPHERLINE_PROD_PORT}/`));
  }

  // Diagnostic listeners
  //
  // did-fail-load fires for FAR more than "the app is broken": every iframe on
  // the page reports through it too, as does any load Chromium cancels or
  // deliberately refuses, and any blip in connectivity. Waking from sleep tears
  // down in-flight requests with ERR_NETWORK_CHANGED (-21), so a modal here
  // meant the Stripe checkout iframe reconnecting after a wake threw a blocking
  // "Load Failure" box at the user about something that isn't their problem and
  // that they can't act on.
  //
  // Benign codes, never worth a dialog:
  //   -3  ERR_ABORTED             — a navigation superseded or cancelled before
  //                                 it finished. Fires on ordinary in-app
  //                                 navigation and on subframe teardown.
  //   -20 ERR_BLOCKED_BY_CLIENT
  //   -27 ERR_BLOCKED_BY_RESPONSE — something the app's own CSP or navigation
  //                                 guard deliberately refused. Working as
  //                                 designed.
  //
  // The one failure genuinely worth interrupting someone over is the app SHELL
  // failing in the main frame — that leaves a blank window with no way out.
  // Even then, try to recover before saying anything: a wake-time blip should
  // heal itself, per the no-manual-refresh goal.
  const BENIGN_ERROR_CODES = new Set([-3, -20, -27]);
  const appShellUrl = url || `http://127.0.0.1:${CIPHERLINE_PROD_PORT}/`;
  const SHELL_RETRY_LIMIT = 5;
  let shellRetries = 0;

  mainWindow.webContents.on('did-finish-load', () => { shellRetries = 0; });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (BENIGN_ERROR_CODES.has(errorCode)) return;

    if (!isMainFrame) {
      console.warn(`[Main] subframe failed to load (ignored): ${validatedURL} — ${errorDescription} (${errorCode})`);
      return;
    }

    console.error(`[Main] Failed to load URL: ${validatedURL}`);
    console.error(`[Main] Error: ${errorDescription} (${errorCode})`);

    // A main-frame navigation somewhere other than our own shell is not a
    // startup failure — nothing to interrupt the user about.
    if (!validatedURL.startsWith(appShellUrl)) return;

    if (shellRetries < SHELL_RETRY_LIMIT) {
      const delay = Math.min(500 * 2 ** shellRetries, 8000);
      shellRetries += 1;
      console.warn(`[Main] shell load failed — retry ${shellRetries}/${SHELL_RETRY_LIMIT} in ${delay}ms`);
      setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        loadHandled('shell reload', mainWindow.loadURL(appShellUrl));
      }, delay);
      return;
    }

    // Out of retries: the window is blank and staying that way, so this one
    // does warrant telling the user. (Skipped under the smoke test, where a
    // modal would block the build forever.)
    if (!IS_SMOKE_TEST) {
      dialog.showErrorBox('Load Failure', `Failed to load ${validatedURL}\nError: ${errorDescription} (${errorCode})`);
    }
  });

  // ── Renderer crash recovery ────────────────────────────────────────────
  // Reliability-audit fix: this used to be log + a blocking dialog with NO
  // recovery at all — the user had to manually relaunch the whole app and
  // manually re-navigate/rejoin anything (including a call) from scratch.
  //
  // Recovery is reload-in-place (`webContents.reload()`), not a full window
  // recreate via createWindow(). render-process-gone means the renderer
  // process died — the BrowserWindow shell and its webContents are still
  // alive, so reload() is the minimal, canonical fix: it reuses the exact
  // same window/webContents object and every listener already attached to
  // it (this handler included), with none of a recreate's extra surface
  // (new window bounds/focus/tray-association wiring, reassigning the
  // module-level `mainWindow` reference, redoing whatever depends on it).
  //
  // The reload itself is deferred (setTimeout, not called synchronously
  // from inside this event callback) — a documented Electron footgun:
  // calling loadURL/reload synchronously from inside render-process-gone
  // has caused whole-app crashes on some Electron versions.
  //
  // Crash-loop guard: a crash-on-load bug would otherwise reload forever in
  // a tight loop. Track recent crash timestamps and give up (falling back
  // to the pre-fix dialog) after too many in too short a window, rather
  // than looping indefinitely.
  const recentCrashTimestamps: number[] = [];
  const CRASH_LOOP_WINDOW_MS = 60_000;
  const CRASH_LOOP_THRESHOLD = 3;

  // A renderer that is gone or has navigated (reload) has no call any more:
  // put the gaming-video priority boost back now rather than waiting for a
  // `call:set-media-active false` that will never come.
  mainWindow.webContents.on('did-navigate', () => syncCallPriority({ inCall: false, sharing: false, cameraLive: false }));
  // a reloaded / recovered page has no transfer runner any more: end the engine's session instead of leaving the other device waiting
  mainWindow.webContents.on('did-navigate', () => { try { nearRendererLost?.(); } catch { /* best effort */ } });
  // A reloaded page has no share: nothing may keep capturing audio for it.
  mainWindow.webContents.on('did-navigate', () => {
    captureConsent.endShare(mainContentsId);
    appAudio.endShare(mainContentsId);
    try { audioCaptureAddon?.stopCapture(); } catch { /* addon already stopped */ }
  });
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error(`[Main] Renderer process gone: ${details.reason} (${details.exitCode})`);
    noteOsSessionEndExit(details);
    syncCallPriority({ inCall: false, sharing: false, cameraLive: false });
    hdrShare.stop('renderer_gone'); // its frames had nowhere to go
    captureConsent.endShare(mainContentsId);
    appAudio.endShare(mainContentsId);
    try { audioCaptureAddon?.stopCapture(); } catch { /* addon already stopped */ }
    // Crash reporter: a pending record the reloaded renderer offers to send.
    // Recording only — the recovery behaviour below is unchanged.
    recordCrash({ source: 'render-process-gone', details });
    // 0xC000001D: stop the camera from picking a hardware codec again (renderer asks via camera:hw-crash-strike),
    // and attach the minidump's code/module/offset to the perf log once Crashpad has written it.
    try {
      crashStrike.note(details.exitCode, Date.now());
      if (SESSION_MARKER_ENABLED) {
        const crashedAt = Date.now() - 5_000;
        setTimeout(() => {
          const sig = newestDumpSignature(fs, path.join(app.getPath('crashDumps'), 'reports'), crashedAt, path.join)
            ?? newestDumpSignature(fs, app.getPath('crashDumps'), crashedAt, path.join);
          freezeMonitor.event('crash:dump', 0, sig ?? 'none');
        }, 4_000).unref?.();
      }
    } catch { /* diagnostics only */ }
    // A transfer the page was driving ends NOW (not only when a reload navigates: the crash-loop guard below may not reload at all),
    // so the other device is told at once instead of waiting out its own timeout.
    try {
      if (nearRendererLost?.() && !sessionLifecycle.isQuitting) {
        // The recovery reload below comes back with no transfer UI, so say why it stopped. Nothing restarts the preparation by itself:
        // a transfer begins only from the holder's own "Send history" click.
        new Notification({ title: 'History transfer stopped', body: 'Cipherline ran out of memory while preparing your history. Nothing was changed. Start the transfer again from your other device.' }).show();
      }
    } catch { /* best effort */ }

    if (IS_SMOKE_TEST) return; // a dialog/reload loop would hang CI
    // Quitting: the renderer going away is the point — no reload, no dialog.
    if (sessionLifecycle.isQuitting) {
      console.log(`[Main] renderer gone during a quit (${sessionLifecycle.quitTrigger}) — not a crash, not recovered`);
      return;
    }

    const giveUp = shouldGiveUpOnCrashLoop(recentCrashTimestamps, Date.now(), CRASH_LOOP_WINDOW_MS, CRASH_LOOP_THRESHOLD);
    if (giveUp) {
      console.error(`[Main] ${recentCrashTimestamps.length} renderer crashes within ${CRASH_LOOP_WINDOW_MS}ms — giving up on auto-recovery`);
      dialog.showErrorBox('Renderer Process Gone', `Renderer process crashed or was killed.\nReason: ${details.reason}\nExit Code: ${details.exitCode}\n\nCipherline tried to recover automatically but the renderer kept crashing. Please restart the app.`);
      return;
    }

    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      console.warn('[Main] Reloading renderer after crash — any call in progress will need to be rejoined manually.');
      mainWindow.webContents.reload();
    }, 0);
  });
  // Deliberately out of scope: a one-click "rejoin call?" prompt after this
  // recovery reload. It would need a minimal {kind, id} descriptor persisted
  // outside the renderer (the reload wipes React state) plus wiring into
  // three different rejoin paths (DM/group call, voice channel, huddle),
  // each with its own join semantics. That's real surface area for a
  // reliability pass to add, not just harden — the reload itself (call
  // survives if audio/LiveKit's own reconnect logic holds; user manually
  // rejoins if not) is the safe, load-bearing fix. Tracked as a follow-up,
  // not done here.

  // ── Hung (not crashed) renderer detection ──────────────────────────────
  // A frozen main thread (a runaway synchronous loop, a pathological React
  // render) is a DIFFERENT failure mode from a crash — the renderer process
  // is alive, just not responding to input. Surfacing this matters
  // specifically for calls: the audio pipeline (AudioWorklets, the RNNoise/
  // AGC worklets) runs on the browser's dedicated real-time audio thread,
  // isolated from the main thread — a frozen UI does NOT necessarily mean a
  // frozen call. Auto-killing the renderer here would end a perfectly
  // working call over what might just be a UI hang; instead, tell the user
  // and let them decide whether to force a reload.
  mainWindow.webContents.on('unresponsive', () => {
    console.warn('[Main] Renderer unresponsive');
    mainWatchdog?.setRendererUnresponsive(true);
    prevSessionWriter?.notable();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('main:renderer-unresponsive');
    }
  });
  mainWindow.webContents.on('responsive', () => {
    console.log('[Main] Renderer responsive again');
    mainWatchdog?.setRendererUnresponsive(false);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('main:renderer-responsive');
    }
  });

  // Profiles from builds that ran a link-preview snapshot have spell check
  // saved as off (browser.enable_spellchecking=false). Nothing in the app lets
  // the user turn it off, so turn it back on at every launch.
  mainWindow.webContents.session.setSpellCheckerEnabled(true);

  // ── Right-click spell-check menu ─────────────────────────────────────
  // Chromium has spell check on by default but Electron doesn't ship a
  // suggestion menu — the user gets red squiggles under typos with no way
  // to fix them. Wire one up: when the user right-clicks inside any
  // editable element, build a context menu from `params.dictionarySuggestions`
  // (Chromium's top suggestions for the misspelled word at the cursor),
  // plus the standard cut/copy/paste actions for any selection.
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const menu = new Menu();

    // Spelling suggestions for an editable, misspelled word.
    if (params.misspelledWord && params.dictionarySuggestions.length > 0) {
      for (const suggestion of params.dictionarySuggestions) {
        menu.append(new MenuItem({
          label: suggestion,
          click: () => mainWindow?.webContents.replaceMisspelling(suggestion),
        }));
      }
      menu.append(new MenuItem({ type: 'separator' }));
      menu.append(new MenuItem({
        label: 'Add to dictionary',
        click: () => mainWindow?.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      }));
      menu.append(new MenuItem({ type: 'separator' }));
    }

    // Standard editing actions — only show when applicable.
    if (params.isEditable) {
      menu.append(new MenuItem({ label: 'Cut',   role: 'cut',   enabled: params.editFlags.canCut }));
      menu.append(new MenuItem({ label: 'Copy',  role: 'copy',  enabled: params.editFlags.canCopy }));
      menu.append(new MenuItem({ label: 'Paste', role: 'paste', enabled: params.editFlags.canPaste }));
      menu.append(new MenuItem({ label: 'Select All', role: 'selectAll' }));
    } else if (params.selectionText && params.selectionText.trim().length > 0) {
      menu.append(new MenuItem({
        label: 'Copy',
        click: () => clipboard.writeText(params.selectionText),
      }));
    }

    if (menu.items.length > 0) menu.popup({ window: mainWindow! });
  });

  // Performance log: window lifecycle, restore → first frame, hangs, crashes
  // (lifecycle-diagnostics.ts). `window:restored` is the renderer's single,
  // coalesced "I'm visible again" signal.
  windowDiagnostics?.dispose();
  const diag = wireWindowDiagnostics(mainWindow as unknown as Parameters<typeof wireWindowDiagnostics>[0], {
    monitor: freezeMonitor,
    sampleMetrics,
    onRestored: (p) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('window:restored', p);
      }
    },
  });
  windowDiagnostics = diag;
  // Same marks Cipherline Next logs (startup:window-built), so the two clients' Performance logs line up.
  freezeMonitor.event('startup:window-built', Math.round(process.uptime() * 1000), 'ms since process start');
  mainWindow.once('ready-to-show', () => {
    startupMark('ready-to-show');
  });
  mainWindow.webContents.once('did-finish-load', () => {
    startupMark('did-finish-load');
    // Write the compile cache entries made this launch (entry.ts) once things have settled; Node would
    // otherwise only write them at a clean exit, which a crash, a kill or an update restart never reaches.
    setTimeout(() => { try { (require('node:module') as { flushCompileCache?: () => void }).flushCompileCache?.(); } catch { /* none */ } }, 4000).unref();
    // One GPU feature snapshot per session, once things have settled.
    setTimeout(() => {
      try { freezeMonitor.event('gpu:features', 0, summarizeGpuFeatureStatus(app.getGPUFeatureStatus())); } catch { /* unavailable */ }
      sampleMetrics('startup', 0);
      // The previous session ended while memory was very high: say so once (memory-high.ts).
      const prev = takeMemHigh(fs, path.join(app.getPath('userData'), MEM_HIGH_FILE));
      if (prev) {
        freezeMonitor.event('mem:high_prev', 0, `up ${prev.upMin}min`);
        const r = fitRow(`prev-high: ${prev.row}`);
        if (r) freezeMonitor.metrics(r);
      }
    }, 5000).unref();
  });

  mainWindow.on('closed', () => {
    diag.dispose();
    if (windowDiagnostics === diag) windowDiagnostics = null;
    mainWindow = null;
    hideAnnotationOverlay();   // never outlive the window that drives it
  });
}

// ── Deep-link helpers ─────────────────────────────────────────────────────────

// parseInviteUrl / parseReferralUrl / extractDeepLinkFromArgv live in
// ./deep-link (validated code charset and length; unit-tested there).

/**
 * Cold-start / race-condition buffer: if the renderer hasn't mounted its
 * IPC listener yet when a deep-link URL arrives, we park the code here and
 * serve it via 'deep-link:get-pending' so App.tsx can pull it on startup.
 */
let pendingDeepLinkCode: string | null = null;
let pendingDeepLinkRef: string | null = null;
/** A `cipherline://theme#clth1.…` share code (shape-checked only), parked like the invite code. */
let pendingDeepLinkTheme: string | null = null;
let pendingDeepLinkDiscover: string | null = null;

/** Send a Discover page name to the renderer (opens that server's preview). Parked for the mount race, like themes. */
function sendDeepLinkDiscover(slug: string) {
  pendingDeepLinkDiscover = slug;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('deep-link:discover', slug);
}

/**
 * Send a theme share code to the renderer (the import preview; nothing is
 * saved or applied without the user). Parked too, for the mount race and for
 * a link opened before sign-in (the Dashboard pulls it once mounted).
 */
function sendDeepLinkTheme(code: string) {
  pendingDeepLinkTheme = code;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('deep-link:theme', code);
}

/**
 * Send the invite code to the renderer.
 * If the window exists the code is pushed immediately via IPC.
 * If it doesn't (or isn't ready yet) the code is stored in
 * pendingDeepLinkCode and the renderer pulls it via getPendingDeepLinkCode().
 */
// A `#k=` invite secret that arrived on a deep link is held here (memory only, 10 minutes, taken once) until the
// renderer asks for it by invite code after the person joins. It is never sent in the deep-link event, never logged.
const deepLinkInviteSecrets = new Map<string, { secret: string; until: number }>();
function parseInviteLink(url: unknown): string | null {
  const code = parseInviteUrl(url);
  const secret = code ? parseInviteSecretFromUrl(url) : null;
  if (code && secret) {
    for (const [c, v] of deepLinkInviteSecrets) if (v.until < Date.now()) deepLinkInviteSecrets.delete(c);
    if (deepLinkInviteSecrets.size < 20) deepLinkInviteSecrets.set(code, { secret, until: Date.now() + 10 * 60_000 });
  }
  return code;
}

function sendDeepLinkInvite(code: string) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('deep-link:invite', code);
    // Also stash so the renderer can recover it if the push arrives before
    // the IPC listener is registered (React useEffect timing race).
    pendingDeepLinkCode = code;
  } else {
    pendingDeepLinkCode = code;
  }
}

/**
 * Send a referral code to the renderer (pre-fills the register form).
 */
function sendDeepLinkRef(code: string) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('deep-link:ref', code);
    pendingDeepLinkRef = code;
  } else {
    pendingDeepLinkRef = code;
  }
}

// Verify that the IPC sender is our renderer (not a rogue frame injected via
// XSS or a malicious iframe). The decision itself lives in ./ipc-guard so it
// can be unit tested without Electron; this is the thin event-shaped adapter.
//
// You should not normally need to call this by hand — installIpcSenderGuard()
// below applies it to every ipcMain registration. The explicit calls left in
// the handlers are belt-and-braces, not the load-bearing control.
function isTrustedSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
    return isTrustedSenderUrl(event.senderFrame?.url, DEV_SERVER_URL, CIPHERLINE_PROD_PORT);
}

/**
 * MED-4/5 — make the sender check the DEFAULT, not something a handler author
 * has to remember.
 *
 * Wraps `ipcMain.handle` / `ipcMain.handleOnce` / `ipcMain.on` / `ipcMain.once`
 * so every channel registered from this point on is origin-checked before the
 * real listener ever sees the arguments. This is what stops HIGH-2
 * (`updater:set-channel` shipped with no check, surrounded by 77 handlers that
 * had one) from recurring: forgetting the line is now harmless, and skipping
 * the check deliberately means adding the channel to `UNGUARDED_IPC_CHANNELS`
 * in ipc-guard.ts — which is currently, and verifiably, empty.
 *
 * Installed at module scope, BEFORE this file's first `ipcMain.handle` call and
 * before any module that registers handlers inside a function called later
 * (electron/notifications.ts's `notif:reply-ready` is the only one), so the
 * coverage is total rather than "everything I remembered to move".
 *
 * Failure modes match what the hand-written checks did: `invoke` handlers throw
 * (the renderer's `invoke` promise rejects), fire-and-forget `on` listeners drop
 * the message silently — there is nobody to report an error to.
 *
 * `once`/`handleOnce` are wrapped too even though nothing uses them today, so
 * that reaching for one later is not an accidental hole. Note the one-shot is
 * consumed by a rejected message rather than re-armed: fail-closed (the
 * listener never runs) but not re-usable. If a real `once` consumer ever
 * appears, re-arm on rejection.
 */
// ── Freeze diagnostic (Settings → Advanced → Performance log) ────────────
// Main-process event-loop stalls plus renderer long tasks, with the activity
// that overlapped each one. In memory only; see electron/freeze-monitor.ts.
freezeMonitor.startLoopMonitor();
// GC pauses (named on the stall rows they overlap) and the loop-delay
// distribution (summarised on the metrics rows). See main-loop-diagnostics.ts.
const mainLoopDiagnostics = startMainLoopDiagnostics(freezeMonitor);
// Names the code that blocked main for 3 s or more (`main:stall-stack` event row). Idle cost: a 250 ms timestamp write
// and a worker that looks twice a second; the debugger is only touched during a stall. See electron/stall-stack.ts.
if (!IS_SMOKE_TEST) startStallStackWatch(freezeMonitor);

function installIpcSenderGuard(): void {
    const rawHandle = ipcMain.handle.bind(ipcMain);
    const rawHandleOnce = ipcMain.handleOnce.bind(ipcMain);
    const rawOn = ipcMain.on.bind(ipcMain);
    const rawOnce = ipcMain.once.bind(ipcMain);

    type InvokeListener = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    type SendListener = (event: Electron.IpcMainEvent, ...args: unknown[]) => void;

    const guardInvoke = (channel: string, listener: InvokeListener): InvokeListener => {
        if (!channelRequiresSenderCheck(channel)) return listener;
        return (event, ...args) => {
            if (!isTrustedSender(event)) {
                console.error(`[Main/IPC] rejected '${channel}' from untrusted sender: ${event.senderFrame?.url ?? '(no url)'}`);
                throw new Error('Untrusted IPC sender');
            }
            return listener(event, ...args);
        };
    };

    const guardSend = (channel: string, listener: SendListener): SendListener => {
        if (!channelRequiresSenderCheck(channel)) return listener;
        return (event, ...args) => {
            if (!isTrustedSender(event)) {
                console.error(`[Main/IPC] dropped '${channel}' from untrusted sender: ${event.senderFrame?.url ?? '(no url)'}`);
                return;
            }
            listener(event, ...args);
        };
    };

    // Every invoke is also a named activity for the freeze log, so a main-
    // process stall is reported as e.g. "ipc:securekv:open" rather than as an
    // anonymous gap. The label is the channel NAME only — never an argument.
    // `perf:*` is excluded so reading the log never shows up in it.
    const tracked = (channel: string, listener: InvokeListener): InvokeListener =>
        channel.startsWith('perf:')
            ? listener
            : (event, ...args) => freezeMonitor.track(`ipc:${channel}`, () => listener(event, ...args));
    // Fire-and-forget `send` channels too (win:*, game:*, annot-overlay:*):
    // they run on the same loop, and an untracked one could only ever show up
    // as "idle". Same rule — the channel name, never an argument.
    const trackedSend = (channel: string, listener: SendListener): SendListener =>
        channel.startsWith('perf:')
            ? listener
            : (event, ...args) => freezeMonitor.track(`ipc:${channel}`, () => listener(event, ...args));

    ipcMain.handle = ((channel: string, listener: InvokeListener) =>
        rawHandle(channel, tracked(channel, guardInvoke(channel, listener)))) as typeof ipcMain.handle;
    ipcMain.handleOnce = ((channel: string, listener: InvokeListener) =>
        rawHandleOnce(channel, tracked(channel, guardInvoke(channel, listener)))) as typeof ipcMain.handleOnce;
    ipcMain.on = ((channel: string, listener: SendListener) =>
        rawOn(channel, trackedSend(channel, guardSend(channel, listener)))) as typeof ipcMain.on;
    ipcMain.once = ((channel: string, listener: SendListener) =>
        rawOnce(channel, trackedSend(channel, guardSend(channel, listener)))) as typeof ipcMain.once;
}

installIpcSenderGuard();

// Freeze diagnostic IPC. Read-only for the log, plus a renderer → main push of
// the renderer's own long tasks (re-validated in recordFromRenderer: labels
// must match a strict pattern, so no data-derived string can be stored).
ipcMain.handle('perf:record', (_event, rows: unknown) => freezeMonitor.recordFromRenderer(rows));
ipcMain.handle('perf:get-log', () => freezeMonitor.snapshot());
ipcMain.handle('perf:clear', () => { freezeMonitor.clear(); });
// Call-engine breadcrumbs from the renderer (src/utils/crashBreadcrumbs.ts),
// kept HERE so an auto crash report built after a renderer crash still says
// what the call and the share were doing. Validated + rate-limited in
// FreezeMonitor.breadcrumb.
ipcMain.on('perf:breadcrumb', (_e, name: unknown, detail: unknown) => { freezeMonitor.breadcrumb(name, detail); });

// ── Crash / issue reporter IPC (electron/diagnostics.ts) ─────────────────
// Every channel is origin-checked by installIpcSenderGuard() above. Nothing
// here uploads anything: the renderer builds, scrubs, previews and sends the
// report itself through the authenticated API client.
//
/**
 * Electron's displays with `displayFrequency` filled from the compositor where Electron says 0
 * (Wayland: wl_output.mode via wayland-refresh.ts). Unchanged everywhere else and on any failure.
 */
async function displaysWithRealRefresh(): Promise<Electron.Display[]> {
  const displays = screen.getAllDisplays();
  if (process.platform !== 'linux' || displays.every(d => (d.displayFrequency ?? 0) > 0)) return displays;
  const wl = await getWaylandDisplayRefresh().catch(() => new Map<number, number>());
  if (wl.size === 0) return displays;
  return displays.map(d => ({ ...d, displayFrequency: effectiveDisplayHz(d.displayFrequency, d.id, wl) }));
}

// diag:get-system-info — SystemInfo for a report, plus { homeDir, osUsername }
// which the renderer uses ONLY as scrubber input (never placed in a payload).
// The last global-shortcut sync (set by keybinds:sync-global-shortcuts), for the report's system block.
let lastGlobalShortcutSync: GlobalShortcutSyncRecord | null = null;
ipcMain.handle('diag:get-system-info', async () => {
  let gpuInfo: GpuInfoLike | null = null;
  try { gpuInfo = await app.getGPUInfo('basic') as GpuInfoLike; } catch { gpuInfo = null; }
  let gpuFeatureStatus: Record<string, unknown> | null = null;
  try { gpuFeatureStatus = app.getGPUFeatureStatus() as unknown as Record<string, unknown>; } catch { /* unavailable */ }
  let stored: string | null = null;
  try { stored = secureStore.get('updateChannel'); } catch { /* store not ready */ }
  let displays: Electron.Display[] = [];
  let primaryId: number | null = null;
  try { displays = await displaysWithRealRefresh(); primaryId = screen.getPrimaryDisplay().id; } catch { /* headless */ }
  const system = buildSystemInfo({
    appVersion: app.getVersion(),
    versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    cpus: os.cpus(),
    totalMemBytes: os.totalmem(),
    gpuInfo,
    gpuFeatureStatus,
    displays,
    primaryDisplayId: primaryId,
    hardwareAcceleration: typeof app.isHardwareAccelerationEnabled === 'function' ? app.isHardwareAccelerationEnabled() : true,
    uptimeS: process.uptime(),
    channel: reportChannel(IS_PACKAGED, stored, app.getVersion()),
  });
  const linuxSession = linuxSessionInfo(process.platform, process.env, app.commandLine.getSwitchValue('ozone-platform'));
  const globalShortcuts = buildGlobalShortcutsReport(lastGlobalShortcutSync);
  const linuxHwDecode = process.platform === 'linux' ? {
    active: LINUX_HW_DECODE.enable, reason: LINUX_HW_DECODE.reason.slice(0, 120), nvidia: LINUX_HW_DECODE.nvidia, gpus: LINUX_HW_DECODE.gpus,
    libva_driver: process.env.LIBVA_DRIVER_NAME ? String(process.env.LIBVA_DRIVER_NAME).slice(0, 16) : null,
    hint: LINUX_HW_DECODE.hint?.kind ?? null, failure_this_launch: linuxHwDecodeFailureGate.hasRecorded,
  } : null;
  const withExtras = {
    ...system,
    ...(linuxSession ? { linux_session: linuxSession } : {}),
    ...(globalShortcuts ? { global_shortcuts: globalShortcuts } : {}),
    ...(linuxHwDecode ? { linux_hw_decode: linuxHwDecode } : {}),
  };
  return { system: withExtras, scrub: { homeDir: os.homedir(), osUsername: safeOsUsername() ?? null } };
});
ipcMain.handle('diag:get-pending-crashes', () => pendingCrashes.all());
// No argument = all; otherwise only the given signatures.
ipcMain.handle('diag:clear-pending-crashes', (_e, signatures: unknown) => { pendingCrashes.remove(parseSignatures(signatures)); });
ipcMain.handle('diag:mark-crashes-seen', (_e, signatures: unknown) => { pendingCrashes.markSeen(parseSignatures(signatures)); });
// The unclean-exit boot prompt was answered (electron/unclean-exit-ledger.ts): two
// "Not now" in a row mute unclean-exit prompts for 7 days. Only 'dismissed' /
// 'reviewed' are accepted; anything else is ignored.
ipcMain.handle('diag:unclean-prompt-outcome', (_e, outcome: unknown) => {
  if (!SESSION_MARKER_ENABLED) return;
  if (outcome === 'dismissed') uncleanLedger.update(l => withDismissed(l, Date.now()));
  else if (outcome === 'reviewed') uncleanLedger.update(l => withReviewed(l));
});
// How many unclean exits were NOT offered (installer_replaced / os_restart /
// external_kill_suspected), last 14 days, for the next report. Counts only.
ipcMain.handle('diag:get-suppressed-unclean', () => (SESSION_MARKER_ENABLED ? suppressedCounts(uncleanLedger.load(), Date.now()) : null));
// GPU process restart → renderer recovery (electron/gpu-restart.ts). The
// renderer answers what it did; a HANDLED restart's crash record is marked
// seen so the next launch does not say "closed unexpectedly" about an app
// that never closed. Strictly validated: anything malformed is rejected.
ipcMain.handle(GPU_RECOVERY_OUTCOME_CHANNEL, (_e, report: unknown) => {
  const r = parseGpuRecoveryReport(report);
  if (!r) throw new Error('invalid gpu recovery report');
  const sig = gpuRestarts.resolve(r.seq);
  console.log(`[Main] GPU restart #${r.seq}: renderer reports ${r.outcome}`);
  if (sig) pendingCrashes.markHandled(sig, r.outcome);
});
// The root React error boundary's last words. Untrusted strings, scrubbed
// again here with main's own scrubber before they are stored.
ipcMain.handle('diag:record-renderer-crash', (_e, payload: unknown) => {
  recordCrash({ source: 'renderer-report', payload });
});
// "Save to file": main owns the dialog and the path; the renderer supplies
// only the already-scrubbed report text, which is validated (string, ≤ 512 KiB,
// a JSON object) and written verbatim.
ipcMain.handle('diag:save-report', async (_e, category: unknown, content: unknown) => {
  const v = validateReportFile(category, content);
  if (!v.ok) throw new Error(`Invalid report: ${v.error}`);
  const opts: Electron.SaveDialogOptions = {
    title: 'Save diagnostic report',
    defaultPath: path.join(app.getPath('downloads'), defaultReportFileName(v.category, new Date())),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
  const startedAt = Date.now();
  const result = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showSaveDialog(mainWindow, opts)
    : await dialog.showSaveDialog(opts);
  let target = result.canceled ? undefined : result.filePath;
  // "Cancelled" in under a third of a second is not a person choosing: the dialog never showed.
  // Save to Downloads instead (same rule as Cipherline Next) rather than doing nothing.
  if (!target && Date.now() - startedAt < 350) target = opts.defaultPath;
  if (!target) return { status: 'cancelled' as const };
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await fs.promises.writeFile(target, v.text, { encoding: 'utf8', mode: 0o600 });
  return { status: 'saved' as const, path: target };
});

// ── Performance log: lifecycle + resources (see lifecycle-diagnostics.ts) ──
// Per-process CPU/memory, summed per process TYPE. Throttled so the restore /
// stall / periodic triggers can never stack up into their own load.
let lastMetricsAt = 0;
let lastMemHighAt = 0;
function sampleMetrics(why: string, minGapMs = 2000): void {
  const t = Date.now();
  if (t - lastMetricsAt < minGapMs) return;
  lastMetricsAt = t;
  try {
    const metrics = app.getAppMetrics();
    const row = `${why}: ${summarizeAppMetrics(metrics, process.memoryUsage())}`;
    // Memory very high: keep that row on disk so a report sent after a restart still has it (memory-high.ts).
    if (shouldCaptureMemHigh(totalMemoryMb(metrics), t, lastMemHighAt)
        && writeMemHigh(fs, path.join(app.getPath('userData'), MEM_HIGH_FILE), `${summarizeAppMetrics(metrics, process.memoryUsage())}`, process.uptime() / 60)) {
      lastMemHighAt = t;
      freezeMonitor.event('mem:high', 0, `up ${Math.round(process.uptime() / 60)}min`);
    }
    // Loop-delay + GC since the previous sample. Appended when the row stays
    // within DETAIL_RE's length cap, else its own row (metrics() drops a row
    // that fails the pattern, so never risk the resource summary on it).
    const loop = mainLoopDiagnostics.summary();
    const joined = loop ? `${row} | ${loop}` : row;
    if (FREEZE_DETAIL_RE.test(joined)) freezeMonitor.metrics(joined);
    else { freezeMonitor.metrics(row); if (loop) freezeMonitor.metrics(`${why}: ${loop}`); }
  } catch { /* before ready */ }
}
// After a long main stall, record what every process was doing right then.
let lastStallMetricsAt = 0;
freezeMonitor.onStall = (ms) => {
  if (ms < 1000 || Date.now() - lastStallMetricsAt < 5000) return;
  lastStallMetricsAt = Date.now();
  sampleMetrics('after-stall', 0);
  prevSessionWriter?.notable();
};
// "Run a 60-second freeze capture" (Settings → Advanced → Performance log):
// main stalls from 100 ms, metrics every 2 s, then back to normal.
let captureTimer: ReturnType<typeof setInterval> | null = null;
ipcMain.handle('perf:start-capture', (_e, ms: unknown) => {
  const dur = typeof ms === 'number' && Number.isFinite(ms) ? Math.min(Math.max(ms, 5000), 5 * 60_000) : 60_000;
  freezeMonitor.startCapture(dur);
  sampleMetrics('capture', 0);
  if (captureTimer) clearInterval(captureTimer);
  const until = Date.now() + dur;
  captureTimer = setInterval(() => {
    if (Date.now() >= until) {
      if (captureTimer) clearInterval(captureTimer);
      captureTimer = null;
      freezeMonitor.event('capture:end');
      sampleMetrics('capture', 0);
      return;
    }
    sampleMetrics('capture', 0);
  }, 2000);
});
// Restore → next painted frame: the preload answers main's ping after two
// animation frames (see preload.ts and wireWindowDiagnostics).
let windowDiagnostics: ReturnType<typeof wireWindowDiagnostics> | null = null;
ipcMain.on('perf:frame-pong', (_e, id: unknown) => {
  if (typeof id === 'number') windowDiagnostics?.onFramePong(id);
});

// One coalesced picture of sleep/lock/wake (see power-events.ts). The
// powerMonitor listeners are attached once the app is ready.
const power = new PowerCoordinator((p) => {
  freezeMonitor.event('power:resumed-notify', 0, `reason=${p.reason} asleep=${p.asleepMs ?? 'none'} locked=${p.lockedMs ?? 'none'}`);
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('power:resumed', p);
  }
});
power.onPhase((phase) => {
  if (phase === 'suspend') {
    freezeMonitor.pause();
    // Nothing written-behind may be lost to a battery dying in sleep.
    try { secureStore.flush(); } catch { /* logged by the store */ }
  } else {
    freezeMonitor.unpause();
    mainWatchdog?.resume();
  }
});
freezeMonitor.onClockJump = (ms) => power.noteClockJump(ms);

// Renderer pulls any pending deep-link code on startup — clears on first read.
ipcMain.handle('deep-link:get-pending', () => {
  const code = pendingDeepLinkCode;
  pendingDeepLinkCode = null;
  return code;
});

// Renderer pulls any pending referral code on startup — clears on first read.
ipcMain.handle('deep-link:get-pending-theme', () => {
  const code = pendingDeepLinkTheme;
  pendingDeepLinkTheme = null;
  return code;
});

ipcMain.handle('deep-link:get-pending-discover', () => {
  const slug = pendingDeepLinkDiscover;
  pendingDeepLinkDiscover = null;
  return slug;
});

ipcMain.handle('deep-link:get-pending-ref', () => {
  const code = pendingDeepLinkRef;
  pendingDeepLinkRef = null;
  return code;
});

// First-launch install hand-off. The referral / server-invite landing pages copy
// their own link to the clipboard when a visitor without Cipherline clicks "Get
// Cipherline"; the sign-in screen asks this ONCE per install whether such a link
// is waiting. The answer is only ever one of OUR links (strictly matched in
// attribution-link.ts) — never raw clipboard text — and the renderer shows it and
// asks before using it. Read-only: the clipboard is not modified. Like every
// handler here it passes the global IPC sender guard.
ipcMain.handle('attribution:peek-clipboard', () => {
  try {
    return parseAttributionClipboard(clipboard.readText());
  } catch {
    return null;
  }
});

// clmedia:// — inline video/image streaming for link embeds
// (electron/media-embed/media-protocol.ts). Electron requires custom schemes
// to be declared before the app is ready, and only once. `stream` lets
// <video> issue Range requests against it (start fast, seek); it does NOT
// bypass the CSP (media-src/img-src list `clmedia:` explicitly), gets no
// fetch() support (only media elements load it), and serves nothing but
// URLs the renderer registered through validated IPC. `corsEnabled` (2026-11-24,
// embeds-always-thumb) lets a `crossOrigin` <video> load it so the SENDER's
// frame grab can draw a frame onto a canvas; the handler answers CORS for the
// app's own renderer origin only (createClmediaHandler `allowOrigin`).
protocol.registerSchemesAsPrivileged([
  { scheme: CLMEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: false, corsEnabled: true, bypassCSP: false } },
  CLAPP_PRIVILEGED_SCHEME, // clapp:// — in-chat apps' frames (electron/miniapps/register.ts)
]);
// Apps (contract 4.6): lets an app's frame be refused `focus()`, so it cannot take the keyboard from the message box.
// It only ever refuses, and only sandboxed or opting-in frames.
app.commandLine.appendSwitch('enable-blink-features', APP_BLINK_FEATURE);

// Register as the default handler for the cipherline:// URI scheme.
// On macOS this must happen before app.whenReady.
//
// `process.defaultApp` is true only when launched unpackaged (`electron .`,
// i.e. `npm run dev:windows`) — in that mode the 1-arg form registers the
// bare `electron.exe` with NO app-path argument, so Windows has nothing to
// actually launch when the scheme is invoked (observed: the browser shows
// no protocol-handler prompt at all, not even a failed one, because nothing
// usable was ever registered). The 3-arg form makes the registry command
// `electron.exe <app-path> "%1"` instead, matching what a packaged build's
// single-exe registration does implicitly.
//
// Not under the update-survival gate: it runs builds from a temp dir on a
// shared runner, and would point the machine's cipherline:// handler at them.
// Windows with Cipherline Next installed: Next owns the scheme (electron/protocol-owner.ts). Electron
// never claims it back, and re-points the key at Next if its own installer just rewrote it.
const NEXT_EXE_PATH = process.platform === 'win32' && !IS_UPDATE_SURVIVAL ? findInstalledNext(process.env.LOCALAPPDATA) : null;
if (NEXT_EXE_PATH) {
  const key = 'HKCU\\Software\\Classes\\cipherline\\shell\\open\\command';
  execFile('reg', ['query', key, '/ve'], { windowsHide: true }, (err, out) => {
    const line = err ? null : String(out).split(/\r?\n/).find((l) => /REG_SZ/.test(l));
    const cmd = line ? line.replace(/^.*REG_SZ\s+/, '') : null;
    if (commandPointsAt(cmd, NEXT_EXE_PATH)) return;
    const want = commandFor(NEXT_EXE_PATH);
    execFile('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', want, '/f'], { windowsHide: true }, () => { /* best effort */ });
    execFile('reg', ['add', 'HKCU\\Software\\Classes\\cipherline', '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f'], { windowsHide: true }, () => { /* best effort */ });
  });
}
if (!IS_UPDATE_SURVIVAL && !NEXT_EXE_PATH) {
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('cipherline', process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient('cipherline');
  }
}

// macOS: the OS delivers the URL via open-url when the app is already running.
app.on('open-url', (event, url) => {
  event.preventDefault();
  const themeCode = parseThemeDeepLink(url);
  if (themeCode) { sendDeepLinkTheme(themeCode); return; }
  const discoverSlug = parseDiscoverUrl(url);
  if (discoverSlug) { sendDeepLinkDiscover(discoverSlug); return; }
  const inviteCode = parseInviteLink(url);
  if (inviteCode) { sendDeepLinkInvite(inviteCode); return; }
  const refCode = parseReferralUrl(url);
  if (refCode) sendDeepLinkRef(refCode);
});

// Single-instance lock — required because we bind the prod HTTP server to
// a fixed port. A second launch would collide on EADDRINUSE. Instead we
// quietly quit the second copy and focus the existing window.
// In CI smoke-test mode skip the lock entirely — there is only ever one
// instance and Electron's mutex can fail on fresh Windows runners, which
// makes requestSingleInstanceLock() return false and triggers app.quit()
// before app.ready fires, causing electron.launch() to time out.
const gotInstanceLock = IS_SMOKE_TEST
  ? true
  : app.requestSingleInstanceLock();
if (!gotInstanceLock) {
  process.stderr.write('[Main] single-instance lock not acquired — quitting\n');
  // app.quit() alone isn't enough here: it schedules the normal async quit
  // sequence, but app.whenReady().then(...) is registered later in this
  // same file (unconditionally) and can still fire before that sequence
  // completes — this losing instance would then race through startup and
  // hit the prod HTTP server's real EADDRINUSE port conflict. That path is no
  // longer user-visible (it now hands off and exits quietly — see
  // handOffToRunningInstance), but racing to it is still pure waste: the
  // primary's second-instance handler below has already raised the window.
  // app.exit() is a hard, synchronous stop — nothing after this line runs,
  // including that whenReady() callback.
  app.exit(0);
} else {
  app.on('second-instance', (_event, argv) => {
    // Windows/Linux: the URL is appended to argv by the OS.
    const url = extractDeepLinkFromArgv(argv);

    // Shared raise sequence — the plain restore/show/focus this used to do
    // leaves the window behind the foreground app on Windows, so a second
    // launch looked like it did nothing at all.
    showAndFocusWindow(mainWindow);

    if (url) {
      const themeCode = parseThemeDeepLink(url);
      if (themeCode) { sendDeepLinkTheme(themeCode); return; }
      const discoverSlug = parseDiscoverUrl(url);
      if (discoverSlug) { sendDeepLinkDiscover(discoverSlug); return; }
      const inviteCode = parseInviteLink(url);
      if (inviteCode) { sendDeepLinkInvite(inviteCode); return; }
      const refCode = parseReferralUrl(url);
      if (refCode) sendDeepLinkRef(refCode);
    }
  });
}

// ── Installer splash (first install / post-update only) ──────────────────
// A frameless window that plays the "Key Spinner" → "You're in." animation
// while the main window is built up hidden behind it. Shown only when the
// stored version marker differs from the running version (fresh install or
// update), never on a normal launch, and never under the CI smoke test.
// Driven entirely from the main process via executeJavaScript — no preload,
// so it keeps the secure sandbox defaults.
let installerSplash: BrowserWindow | null = null;
// "Applying update" popup held for ~1.8 s before an already-downloaded update is
// handed to the installer (update-applying.ts). Never under the smoke test; a
// window that cannot be created means the install runs immediately, as before.
const applyingUpdate = new ApplyingUpdatePopup({
  smokeTest: IS_SMOKE_TEST,
  open: openApplyingUpdateWindow,
  setTimer: (fn, ms) => { setTimeout(fn, ms); },
  log: (line) => console.warn(line),
});
let splashReady = false;       // splash webContents finished loading
let splashLatestPct = 0;       // highest target % seen (queued until ready)
let installerFinalized = false;
let pendingMainMaximize = false; // restore maximised state once the window is shown

function versionMarkerPath(): string {
  return path.join(app.getPath('userData'), '.cl-installed-version');
}

function markVersionInstalled(): void {
  try {
    fs.writeFileSync(versionMarkerPath(), app.getVersion(), 'utf8');
  } catch (e) {
    console.warn('[Installer] could not write version marker:', e);
  }
}

function createInstallerSplash(isUpdate: boolean): BrowserWindow {
  const splash = new BrowserWindow({
    width: 560,
    height: 600,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    // Transparent so the card's border-radius + box-shadow render against the
    // desktop instead of a hard-edged opaque rectangle.
    transparent: true,
    backgroundColor: '#00000000',
    center: true,
    title: 'Cipherline',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  splash.removeMenu();
  lockPageZoom(splash.webContents);
  const html = installerSplashHtml(app.getVersion(), isUpdate);
  // Write to a temp file so the page loads with a file:// origin — loading as a
  // data: URL gives it a null opaque origin, which Chromium blocks @import
  // requests from (Google Fonts never load, breaking the design).
  // E-8: a private mkdtemp directory (0700, exclusive 0600 file), not a
  // predictable name in the shared temp dir — see private-page-file.ts.
  const page = writePrivatePage('cl-splash', html);
  loadHandled('splash loadFile', splash.loadFile(page.filePath));
  splash.webContents.on('did-finish-load', () => {
    splashReady = true;
    splashSendProgress(splashLatestPct);
    page.cleanup();
  });
  splash.on('closed', () => page.cleanup());
  return splash;
}

function splashSendProgress(pct: number): void {
  splashLatestPct = Math.max(splashLatestPct, pct);
  if (!splashReady || !installerSplash || installerSplash.isDestroyed()) return;
  installerSplash.webContents
    .executeJavaScript(`window.clProgress && window.clProgress(${splashLatestPct})`)
    .catch(() => { /* window may be closing */ });
}

// The app is ready: reveal it now. (This used to play a completion animation,
// hold on "You're in." for 1 s and then grow the splash into the main window
// for another 0.4-0.7 s - about 1.5 s of waiting with nothing left to wait for,
// on every first launch after an install or update. Owner, 2026-11-19: no fake
// loading.)
function finalizeInstaller(): void {
  if (installerFinalized) return;
  installerFinalized = true;
  markVersionInstalled();
  if (mainWindow && !mainWindow.isDestroyed()) {
    // When launched from the stub installer, briefly pin the window to the
    // topmost Z-order (HWND_TOPMOST) so it appears above any existing
    // foreground app without needing SetForegroundWindow permission.
    // AllowSetForegroundWindow alone is insufficient because its grant is
    // revoked the moment the stub process exits and cedes the foreground.
    const fromStub = process.argv.includes('--fresh-install');
    if (fromStub) mainWindow.setAlwaysOnTop(true);
    mainWindow.show();
    // Re-assert the restored maximised state now that the window is visible
    // (maximise() applied while hidden can be dropped on show()).
    if (pendingMainMaximize) { mainWindow.maximize(); pendingMainMaximize = false; }
    mainWindow.focus();
    if (fromStub) setTimeout(() => mainWindow?.setAlwaysOnTop(false), 300);
  }
  if (installerSplash && !installerSplash.isDestroyed()) installerSplash.close();
  installerSplash = null;
}

// Gates finalization on the two real startup milestones (secure store ready +
// main-window renderer painted), with a minimum on-screen time so the
// completion animation always reads, and a safety timeout so a stuck milestone
// can never leave the user staring at the splash forever.
function makeInstallerGate() {
  const SAFETY_MS = 20_000;
  const done = { store: false, renderer: false };
  const armSafety = () => setTimeout(() => {
    console.warn('[Installer] safety timeout reached — finalizing splash');
    finalizeInstaller();
  }, SAFETY_MS);
  let safety = armSafety();
  const maybeFinish = () => {
    if (!done.store || !done.renderer) return;
    clearTimeout(safety);
    // Straight away: no minimum on-screen time (it was 1.9 s, which only ever
    // delayed a launch that was already ready).
    finalizeInstaller();
  };
  return {
    // The Linux wallet prompt is a HUMAN wait (a password, or KDE's wallet
    // creation wizard) and, now that we ask the wallet asynchronously, the
    // event loop keeps running through it: without this the 20 s timer fires
    // mid-wizard, finalizes the splash before the main window exists, and the
    // window is never revealed. The wait is bounded (keyring-probe.ts), and the
    // timer is re-armed as soon as the wallet has answered.
    holdSafety: () => { clearTimeout(safety); },
    releaseSafety: () => { if (!(done.store && done.renderer)) { clearTimeout(safety); safety = armSafety(); } },
    storeDone: () => { done.store = true; maybeFinish(); },
    rendererDone: () => { done.renderer = true; maybeFinish(); },
  };
}

// Use stderr here because stdout may be buffered and Playwright captures
// stderr synchronously — this confirms module loading completed.
process.stderr.write('[Main] module loaded — waiting for app.ready\n');
// Start-up marks, parity with Cipherline Next's startup:* rows: ms since the OS created the process,
// in the Performance log and as one `[Startup]` console line each (so a launch can be timed headless).
function startupMark(name: string): void {
  const ms = Math.round(process.uptime() * 1000);
  freezeMonitor.event('startup:' + name, ms, 'ms since process start');
  if (process.env.CIPHERLINE_STARTUP_TRACE) process.stderr.write(`[Startup] ${name} ${ms}\n`);
}
startupMark('main-loaded');

app.whenReady().then(async () => {
  process.stderr.write('[Main] app.ready fired\n');
  console.log('[Main] app ready — starting initialization');
  startupMark('app-ready');
  await startProxyRuntime();
  startupMark('proxy-ready');
  // An AppImage on a Linux that blocks its sandbox (Ubuntu 24.04+) is started with --no-sandbox by
  // electron-builder's AppRun, silently. Say so (never blocks startup; electron/linux-sandbox.ts).
  if (process.platform === 'linux') {
    const sandboxNoticeMarker = path.join(app.getPath('userData'), 'sandbox-notice-dismissed');
    void warnIfAppImageUnsandboxed({
      facts: {
        platform: process.platform, packaged: app.isPackaged, appImageEnv: process.env.APPIMAGE,
        noSandboxSwitch: app.commandLine.hasSwitch('no-sandbox'), smokeTest: !!process.env.CIPHERLINE_SMOKE_TEST,
      },
      suppressed: () => fs.existsSync(sandboxNoticeMarker),
      remember: () => fs.writeFileSync(sandboxNoticeMarker, '1'),
      copyToClipboard: (text) => clipboard.writeText(text),
      showMessageBox: (opts) => dialog.showMessageBox(opts),
      quit: () => app.quit(),
      log: (line) => console.warn(line),
    });
  }
  // GPU process death → the renderer recovers a call's video
  // (electron/gpu-restart.ts). Its own listener: recording the crash (below)
  // is unchanged and independent of it.
  app.on('child-process-gone', (_e, details) => signalGpuRestart(details));
  // A GPU / network / audio service process dying is invisible to the user
  // except as a freeze or a black window — record it (type + reason only).
  app.on('child-process-gone', (_e, details) => {
    // A log-off exit code is the OS ending the session: quit first, record after.
    noteOsSessionEndExit(details);
    freezeMonitor.event('process:gone', 0, describeChildProcessGone(details));
    sampleMetrics('process-gone', 0);
    // Crash reporter: GPU / Utility / … deaths with a crash reason only.
    recordCrash({ source: 'child-process-gone', details });
    // Linux hardware video encode: with the VA-API encoder feature on, the GPU process dying (a driver
    // that aborts inside libva takes it down, wherever the call came from) is evidence against it. One
    // ledger entry per launch; two such launches on one version keep the feature off afterwards.
    if (LINUX_HW_ENCODE.enable && isGpuCrashForHwEncode(details)) recordLinuxHwEncodeFailureNow('gpu_crash');
    // Same for hardware DECODE: a libva driver that aborts takes the GPU process down. One entry per launch.
    if (LINUX_HW_DECODE.enable && isGpuCrashForHwDecode(details)) recordLinuxHwDecodeFailureNow();
  });
  // macOS / Linux OS shutdown: a clean end of the session, not a crash.
  powerMonitor.on('shutdown', () => beginQuit('os-shutdown'));
  // Resource snapshot every 15 s while the window is on screen (nothing while
  // minimized / in the tray — the log is about what the user sees).
  setInterval(() => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
      sampleMetrics('periodic', 10_000);
    }
  }, 15_000).unref();
  // Remember the GPU layout for NEXT launch's Automatic screen capturer
  // (decideAutoScreenCapturer). Vendors + Chromium's hybrid flag only; the
  // file is rewritten only when the layout changed. Fire-and-forget: it can
  // never delay or fail startup.
  if (process.platform === 'win32' && !IS_SMOKE_TEST) {
    void app.getGPUInfo('basic').then(info => {
      const hint = gpuTopologyFromInfo(info, screen.getAllDisplays().some(d => d.internal));
      if (!hint) return;
      // A laptop with two GPUs: ask Windows for the faster one (./hybrid-gpu.ts), and
      // log the GPU really in use so a report shows whether it took.
      const markerPath = path.join(USER_DATA_DIR, GPU_PREFERENCE_MARKER_FILENAME);
      void ensureHighPerformancePreference({
        platform: process.platform,
        enabled: GAMING_VIDEO_AT_LAUNCH,
        topology: hint,
        exePath: process.execPath,
        markerExists: () => fs.existsSync(markerPath),
        writeMarker: () => fs.writeFileSync(markerPath, '', { mode: 0o600 }),
        preferenceExists: (exe) => winSys().gpuPreferenceExists(exe),
        setHighPerformance: (exe) => winSys().setHighPerformanceGpu(exe),
      }).then(async (outcome) => {
        if (outcome === 'skipped') return;
        let active = 'unknown';
        try { active = activeGpuVendor(await app.getGPUInfo('complete')); } catch { /* unknown */ }
        freezeMonitor.event('gpu:preference', 0, `outcome=${outcome} active=${active} switch=${app.commandLine.hasSwitch(HIGH_PERFORMANCE_GPU_SWITCH) ? 1 : 0}`);
      });
      const text = serializeGpuTopologyHint(hint);
      if (GPU_TOPOLOGY_AT_START && serializeGpuTopologyHint(GPU_TOPOLOGY_AT_START) === text) return;
      return fs.promises.writeFile(GPU_TOPOLOGY_PATH, text, { mode: 0o600 });
    }).catch(() => { /* next launch just keeps Chromium's default */ });
  }
  try {
  // ── Decide whether to play the installer splash ─────────────────────────
  // Show it on a fresh install or after an update (running version differs
  // from the marker written on the last successful boot), never on a normal
  // launch, and never under the CI smoke test (which grabs firstWindow() and
  // would screenshot/close the splash instead of the auth screen).
  const isSmokeTest = IS_SMOKE_TEST;
  let prevInstalledVersion = '';
  try { prevInstalledVersion = fs.readFileSync(versionMarkerPath(), 'utf8').trim(); } catch { /* no marker yet */ }
  let showInstaller = !isSmokeTest && prevInstalledVersion !== app.getVersion();
  let installerGate: ReturnType<typeof makeInstallerGate> | null = null;
  if (showInstaller) {
    try {
      // A populated marker means a prior version was installed → this is an
      // update; an empty marker means a fresh first install.
      installerSplash = createInstallerSplash(prevInstalledVersion !== '');
      installerGate = makeInstallerGate();
      splashSendProgress(8);
    } catch (e) {
      // If the splash can't be created, fall back to showing the app normally
      // rather than leaving the user with a permanently hidden window.
      console.warn('[Installer] splash creation failed — booting normally:', e);
      installerSplash = null;
      installerGate = null;
      showInstaller = false;
    }
  }

  // Load the native audio capture addon AFTER app.whenReady() so Electron's COM
  // apartment and Chromium audio subsystems are fully initialized first.
  // Loading it at module scope caused STATUS_BREAKPOINT crashes in dev mode because
  // mmdevapi.dll's DllMain ran before Chromium had set up its COM context.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- native addon (.node) is loaded lazily at runtime and cannot be an ES import
    audioCaptureAddon = require(path.join(__dirname, '../build/Release/audio_capture.node'));
    console.log('[Main] Native audio capture addon loaded successfully.');
    // The same addon carries the annotation overlay's display/window geometry
    // (src-native/window_geometry.cc on Windows, window_geometry_mac.mm on
    // macOS); an older build simply lacks it.
    setAnnotationOverlayNative(audioCaptureAddon);
    // Linux: PipeWire probes run off the main thread (see pipewireOffload above). Warm the answer now.
    if (process.platform === 'linux' && !IS_SMOKE_TEST) {
      try {
        pipewireOffload = new AddonOffload({
          addonPath: path.join(__dirname, '../build/Release/audio_capture.node'),
          makeWorker: (source, data) => {
            // eslint-disable-next-line @typescript-eslint/no-require-imports -- node built-in, Linux only
            const { Worker } = require('worker_threads') as typeof import('worker_threads');
            return new Worker(source, { eval: true, workerData: data }) as unknown as import('./addon-offload').OffloadWorker;
          },
          onEvent: (e) => freezeMonitor.event('audio:offload', 0, e.replace(/[^a-z0-9 _.:=,()-]/gi, '').slice(0, 60)),
        });
        void pipewireOffload.isSupported();
        app.on('will-quit', () => pipewireOffload?.dispose());
      } catch (err) { console.warn('[Main] PipeWire offload unavailable:', err instanceof Error ? err.message : err); pipewireOffload = null; }
    }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
  } catch (e: any) {
    const addonPath = path.join(__dirname, '../build/Release/audio_capture.node');
    console.warn(`[Main] Native audio capture addon NOT loaded — screenshare will fall back to Chromium loopback.`);
    console.warn(`[Main]   Path attempted: ${addonPath}`);
    console.warn(`[Main]   Reason: ${e.message}`);
    console.warn(`[Main]   Fix: run "npm run rebuild-native" (Windows MSVC, or Linux g++/make/python3) or "npm run rebuild-native:mac" (macOS, Xcode) inside apps/desktop/`);
  }

  // Kick off SecureStore initialization. It genuinely runs in the background
  // now: _doInitialize() awaits real yield points, so the main-process message
  // loop keeps pumping (splash animation, input, window work) between its
  // blocking phases instead of being held for the whole of it.
  //
  // It did NOT used to. The function was `async` with no `await` anywhere in
  // its body, so it ran to completion synchronously on this stack and only
  // handed back an already-settled promise — this comment previously claimed
  // "window creation is not gated on safeStorage.encryptString()", which was
  // the intention rather than the behaviour. The thread it blocked owns the
  // window HWND; that is what Windows renders as "(Not Responding)", and on a
  // first launch after install the splash is already up, so the freeze is what
  // the user watches. CI cannot catch this — _doInitialize() short-circuits on
  // CIPHERLINE_SMOKE_TEST, so the 30s smoke gate never runs the real path.
  //
  // What is still ordered: everything from the updater block down (it reads
  // `updateChannel`) waits on `storeReady` explicitly, so createWindow() is
  // reached in the same order as before — the difference is that the ~2200
  // lines of IPC registration between here and there now overlap with init
  // instead of following it, and the thread stays responsive throughout.
  //
  // SecureStore.initialize() is promise-idempotent, so signal-identity.ts
  // calling it again in migrateSpkPubIfMissing() gets the same in-flight promise.
  if (showInstaller) splashSendProgress(24);
  // Linux: the first safeStorage call can make the OS ask for the wallet
  // password, and it blocks this thread until the user answers. On Wayland that
  // also freezes Chromium's surface commits, so a window created just before the
  // call never maps. keyring-preflight.ts therefore asks the secret service
  // ASYNCHRONOUSLY over D-Bus first (busctl child process): a locked / missing
  // wallet gets its explanation put up and ON SCREEN before safeStorage runs; an
  // unlocked one shows nothing; KWallet with no wallet at all gets KDE's own
  // creation wizard opened (asynchronously) behind our notice. When the probe
  // cannot tell it falls back to the old behaviour (delayed notice, announced
  // once per boot: keyring-marker.ts). SecureStore calls this hook only on Linux
  // with a real keyring backend, never under the smoke test (it returns before
  // the call), and disposes the window the moment the call returns.
  secureStore.setKeyringProbeHook(async (backend) => {
    installerGate?.holdSafety();
    try {
      return await keyringPreflight(backend, {
        exec: busctlExec,
        showNotice: async (b, o) => {
          // Stack order: a window mapped LATER lands on top. The first-run /
          // update splash is created before the store opens, but under load it
          // can still be mid-load; if it maps after the notice it covers it
          // (seen at 800x600 on KDE). Give it a bounded moment to be up first.
          for (let i = 0; i < 24 && installerSplash && !installerSplash.isDestroyed() && !splashReady; i++) await new Promise<void>(r => setTimeout(r, 50));
          return showKeyringNotice(b, o);
        },
        legacyShouldAnnounce: () => shouldPreannounce(readBootId(), readMarker(app.getPath('userData'))),
        appId: app.getName(),
        log: (m) => console.log(m),
      });
    } finally {
      installerGate?.releaseSafety();
    }
  });
  let keyringWatcher: WalletWatcher | null = null;
  const storeReady = freezeMonitor.track('startup:securestore', () => secureStore.initialize());
  updateSurvivalHook?.attach(secureStore, storeReady);
  storeReady
    .then(() => {
      console.log('[Main] secureStore initialized');
      startupMark('store-ready');
      // Linux + Secret Service: safeStorage could not unwrap store.key, and the
      // duplicate-key repair (oscrypt-duplicate-repair.ts) then set aside the
      // keyring item(s) that cannot. safeStorage cached the wrong item for the
      // life of THIS process, so open again, once (the flag stops a second
      // relaunch); the next process finds only the item that opens the store.
      if (shouldRelaunchAfterOsCryptRepair({
        platform: process.platform, afterFailure: secureStore.osCryptRepair().afterFailure,
        storeStatus: secureStore.status(), argv: process.argv,
      })) {
        console.log('[keyring] a duplicate keyring key that cannot open this store was set aside: relaunching once to open it');
        app.relaunch(relaunchOptions(process.env, process.argv, [OSCRYPT_REPAIR_RELAUNCH_ARG]));
        app.quit();
        return;
      }
      // Linux: record which wallet backend opened store.key, so later launches use it; and when the wallet
      // answered but could not unwrap the key, try the other backends (one relaunch each) before the person is
      // shown the recovery-key screen. keyring-backend-pin.ts has the why.
      if (process.platform === 'linux' && !IS_SMOKE_TEST) {
        const pinNow = readPin(app.getPath('userData'));
        const kst = secureStore.keyringStatus().state;
        const toPin = backendToPin({ platform: process.platform, storeStatus: secureStore.status(), keyringState: kst, backend: secureStore.keyringBackend(), wrappedPrefix: secureStore.wrappedKeyPrefix() });
        if (toPin && writePin(app.getPath('userData'), toPin, pinNow)) console.log(`[keyring] recorded wallet backend ${toPin}`);
        const retry = nextBackendToTry({ platform: process.platform, storeStatus: secureStore.status(), keyringState: kst, backend: secureStore.keyringBackend(), wrappedPrefix: secureStore.wrappedKeyPrefix(), pin: pinNow, argv: process.argv });
        if (retry) {
          console.log(`[keyring] store.key did not open with ${secureStore.keyringBackend()}: relaunching with --password-store=${retry.next} (tried ${retry.tried.join(',')})`);
          app.relaunch(relaunchOptions(process.env, withTryArgs(process.argv, retry.next, retry.tried)));
          app.quit();
          return;
        }
      }
      // Linux wallet: remember that this boot's wallet answered (or forget it
      // when it did not), so the next launch knows whether to announce the prompt.
      if (process.platform === 'linux' && !IS_SMOKE_TEST) {
        const kr = secureStore.keyringStatus().state;
        if (kr === 'unlocked') writeMarker(app.getPath('userData'), readBootId());
        else if (kr === 'denied' || kr === 'no-service') clearMarker(app.getPath('userData'));
        // The wallet may be unlocked a moment after Chromium's 25 s deadline gave up. Watch
        // (read-only, no prompt, no writes) and reopen by ourselves once it is.
        if (shouldWatchWallet({ platform: process.platform, keyringState: kr, storeStatus: secureStore.status(), argv: process.argv })) {
          const backend = secureStore.keyringBackend();
          keyringWatcher = startWalletWatcher({
            probe: () => probeWallet(backend, busctlExec),
            stillLocked: () => secureStore.status() === 'locked',
            onUnlocked: () => {
              console.log('[keyring] the wallet is open now: reopening to unlock the store');
              app.relaunch(relaunchOptions(process.env, process.argv, [AUTO_RETRY_ARG]));
              app.quit();
            },
          });
        }
      }
      // Pending crash records go to the encrypted store from here on (and the
      // ones captured during startup are merged in). Not under the smoke test
      // (its store is pathless — CLAUDE.md), and not while locked. The
      // version drops unseen unclean exits of an older build — what pre-fix
      // builds recorded on the way through an update (isStaleUncleanExit).
      if (!IS_SMOKE_TEST && secureStore.status() === 'ok') {
        pendingCrashes.attach({
          read: () => secureStore.get('diag_pending_crashes'),
          write: (v) => secureStore.set('diag_pending_crashes', v),
          clear: () => secureStore.delete('diag_pending_crashes'),
        }, app.getVersion());
      }
      if (showInstaller) { splashSendProgress(58); installerGate?.storeDone(); }
    })
    .catch(err => {
      console.error('[Main] secureStore initialization failed:', err);
      // Don't strand the splash on a store failure — let renderer-ready drive it.
      if (showInstaller) installerGate?.storeDone();
    });

  // ── Content-Security-Policy ───────────────────────────────────────────
  // Strict CSP attached to every response the renderer receives. The
  // `connect-src` allowlist mirrors the three production subdomains plus
  // (in dev) the Vite dev server so HMR works. Any attempt by a supply-
  // chain attacker to exfiltrate to a third-party host is blocked at the
  // browser level.
  const devServer = DEV_SERVER_URL || '';
  const devWs = devServer.replace(/^http/, 'ws');
  const isDev = !!devServer;
  const scriptExtra = isDev ? " 'unsafe-eval' 'unsafe-inline'" : '';
  // constants.ts documents VITE_API_HOST as a supported override for pointing
  // the renderer's API_BASE somewhere other than the two hardcoded prod/
  // staging hosts below — e.g. `localhost:3005` to reach a docker-compose
  // stack running directly on this box instead of through Windows+Caddy.
  // Without this, that override is silently broken: the renderer resolves
  // the URL fine, but connect-src blocks the actual request. Restricted to
  // loopback targets only (never an arbitrary env-controlled host) and gated
  // on isDev like every other relaxation here, so this never reaches a
  // packaged build.
  const apiHostOverride = process.env.VITE_API_HOST || '';
  const apiExtra = isDev && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(apiHostOverride)
    ? ` http://${apiHostOverride} ws://${apiHostOverride}`
    : '';
  // The same local stack serves object storage on the loopback MinIO port (MINIO_PUBLIC_ENDPOINT=http://127.0.0.1:9000), which
  // file uploads (app files, attachments) PUT to with a presigned URL. Same loopback-only, isDev-only rule as above.
  const minioExtra = apiExtra ? ` http://${apiHostOverride.replace(/:\d+$/, '')}:9000` : '';
  const connectExtra = isDev ? ` ${devServer} ${devWs}${apiExtra}${minioExtra}` : '';
  // KLIPY GIF search (opt-in, off by default — src/utils/klipy.ts). EXACT
  // hosts only, never a wildcard: the API host for fetch (connect-src) and
  // KLIPY's three documented media hosts for <img> (img-src). No media-src —
  // only GIF/WebP renditions are used, and those render in <img>. Must match
  // KLIPY_API_HOST / KLIPY_MEDIA_HOSTS in packages/shared/klipy.ts; the test
  // src/utils/klipyHosts.test.ts pins both this list and that equality.
  const KLIPY_CSP_CONNECT = 'https://api.klipy.com';
  const KLIPY_CSP_IMG = 'https://static.klipy.com https://static1.klipy.com https://static2.klipy.com';
  const csp = [
    "default-src 'self'",
    // blob: needed for AudioWorklet modules — voiceProcessor.ts builds the
    // RNNoise + gate worklet sources into Blob URLs and loads them via
    // audioContext.audioWorklet.addModule(blobUrl), which Chromium classifies
    // as a script load. Without blob: here the worklets fail with
    // "AudioWorkletNode cannot be created: The node name 'rnnoise-worklet' is
    // not defined" because the module never loaded.
    //
    // 'wasm-unsafe-eval' is needed because rnnoise.worker.ts compiles a
    // WebAssembly module at runtime (WebAssembly.instantiate()) and Chromium
    // gates that behind script-src. Unlike 'unsafe-eval' this token only
    // enables WASM — it does NOT re-enable eval(), new Function(), or other
    // dynamic code-string execution. Safe and the documented minimum for WASM.
    // No Google origin here: Drive backups talk to the Drive REST API over
    // fetch (and from the main process), so nothing loads Google-hosted
    // script. If the Google Picker widget is ever brought back it needs
    // https://apis.google.com here AND docs/drive.google.com in frame-src below.
    // https://js.stripe.com — Stripe.js for the in-app Payment Element (card data
    // stays inside Stripe's iframe; we never see a PAN).
    // https://*.js.stripe.com — Stripe.js starts its element frames on sibling
    // origins (Stripe's CSP guide lists both); Link's UI is among them.
    // https://challenges.cloudflare.com — Turnstile widget script.
    `script-src 'self' blob: 'wasm-unsafe-eval' https://js.stripe.com https://*.js.stripe.com https://challenges.cloudflare.com${scriptExtra}`,
    // Tailwind + emoji-mart inject inline styles at runtime.
    // The brand fonts are bundled (src/styles/brand-fonts.css): no third-party style host.
    "style-src 'self' 'unsafe-inline'",
    // Prod endpoints: api (HTTPS + WSS), media (HTTPS), rtc (WSS + HTTPS).
    // rtc needs BOTH schemes: the WSS is the actual room connection, but
    // livekit-client's retry/reconnect path does an HTTP GET to
    // /rtc/v1/validate on the same host as a connectivity preflight before
    // re-opening the WebSocket. That call only fires on a RECONNECT, never on
    // a clean first connect — so a room that connects cleanly the first time
    // never exercises it, and this was invisible until a real reconnect
    // attempt hit it. Without https: here, that preflight was silently
    // blocked by this very policy, turning what should be an automatic
    // recovery from one dropped connection into a permanent "can't connect"
    // for the rest of the call.
    // blob: needed so FileViewer.tsx can fetch(objectUrl) to parse xlsx/mammoth
    // — Chromium classifies fetch() on a blob: URL as a connect-src check.
    // No Google origin: the renderer holds no Drive token and makes no Drive
    // REST call. Every Drive operation (folder lookup, backup stat/list/delete,
    // upload, download) runs in the main process behind purpose-specific IPC
    // (electron/drive-api.ts, driveTransfer.ts), so neither www.googleapis.com
    // nor *.googleapis.com (storage.googleapis.com accepts writes to any
    // public bucket) may appear here - connect-src stays a real exfiltration
    // boundary. Google OAuth runs in the system browser against a main-
    // process loopback listener (electron/googleDriveAuth.ts), so
    // accounts.google.com is not needed either. Tenor is gone (KLIPY).
    // api.stripe.com / m.stripe.network — Stripe.js client API + metrics for the
    // in-app Payment Element.
    // link.com / *.link.com — Link (card + Link is the desktop checkout's method
    // set): its authentication UI and API are served from Stripe-owned link.com
    // subdomains (Stripe's CSP guide, "Link").
    `connect-src 'self' blob: https://api.cipherline.chat wss://api.cipherline.chat https://api-staging.cipherline.chat wss://api-staging.cipherline.chat https://media.cipherline.chat https://ce156e0ba2f49f1b43f48866493871f5.r2.cloudflarestorage.com https://rtc.cipherline.chat wss://rtc.cipherline.chat ${CALL_SERVER_CSP_CONNECT} https://api.stripe.com https://m.stripe.network https://link.com https://*.link.com https://challenges.cloudflare.com ${KLIPY_CSP_CONNECT}${connectExtra}`,
    // Images: own attachments via media subdomain + Stripe brand glyphs.
    // No Google image hosts: they were for the Google Picker widget, which is
    // gone, and *.googleusercontent.com would let an <img> beacon reach
    // user-hosted content.
    // https://*.stripe.com — card-brand / Link glyphs in the Payment Element.
    // https://*.link.com — Link's own static assets.
    //
    // CORRECTION (this file, image-inline-display work): earlier revisions of
    // this policy carried `https://*.giphy.com https://*.tenor.com
    // https://media.tenor.com` on the theory that this img-src was what the
    // chat's "Load image" click-to-load card needed. That was wrong — verified
    // by reading the actual path: ChatPane.tsx's `ImageLinkEmbed` never puts a
    // remote URL in an `<img src>`. It calls `window.electronAPI.fetchBinary`
    // → IPC `net:fetch-binary` → `fetchImagePinned` below, which fetches with
    // Node `https.request` in THIS (main) process — a renderer-CSP-exempt
    // path — then hands the renderer a `data:`/base64 payload it turns into a
    // `blob:` object URL. The `<img>`/`<GifPlayer>` element only ever renders
    // that `blob:` URL, already covered by `blob:` above. So this img-src
    // directive was never in the loop for that flow, and the giphy/tenor
    // entries did nothing; removed rather than left as dead, misleading
    // allowlist entries. The real gate on which remote hosts get fetched
    // automatically (vs. requiring a click) is host-based and lives in
    // src/utils/imageHosts.ts + usePrivacySettings' `imageAutoLoad` — a CSP
    // change is neither necessary nor sufficient for it.
    // clmedia: — link-embed media streamed by the main process
    // (electron/media-embed/media-protocol.ts). Not an internet origin: it
    // serves only URLs the renderer registered over validated IPC, each one
    // SSRF-checked, cookie-less and type/size-capped, so listing it here does
    // not open img-src/media-src to arbitrary hosts.
    `img-src 'self' data: blob: clmedia: https://media.cipherline.chat https://ce156e0ba2f49f1b43f48866493871f5.r2.cloudflarestorage.com https://*.stripe.com https://*.link.com ${KLIPY_CSP_IMG}`,
    "media-src 'self' blob: clmedia:",
    "font-src 'self' data:",
    // Inline PDF preview uses <embed type="application/pdf" src="blob:…"> in
    // FileViewer.tsx. object-src governs <embed>/<object>; without blob: here
    // Chromium blocks the PDF plugin with a generic "blocked by CSP" error.
    "object-src 'self' blob:",
    // Some dynamic-import chunks (xlsx, mammoth, PDF.js if we switch) spawn
    // Web Workers from blob: URLs. Without worker-src this falls back to
    // script-src which doesn't include blob:, and the worker silently fails.
    "worker-src 'self' blob:",
    // youtube-nocookie.com for privacy-preserving YouTube embeds in chat messages.
    // clips.twitch.tv / player.twitch.tv / www.tiktok.com (link embeds phase 4): the
    // Twitch and TikTok players, mounted only when the viewer presses play, their URL
    // built by the renderer from {provider, id} (src/utils/linkEmbeds/players.ts
    // PLAYER_FRAME_ORIGINS mirrors these three exact origins; never a wildcard).
    // www.instagram.com (2026-12-05): a post's / reel's own embed page, built by the renderer
    // from the visible link's shortcode, mounted only on play; also in PLAYER_FRAME_ORIGINS.
    // open.spotify.com / w.soundcloud.com / embed.music.apple.com / bandcamp.com /
    // widget.deezer.com / embed.tidal.com (2026-12-08, music embeds): each service's official
    // embed player, built by the renderer from the visible link and mounted only when the viewer
    // presses play (src/utils/linkEmbeds/musicLinks.ts MUSIC_FRAME_ORIGINS mirrors these six
    // exact origins; never a wildcard). Audio players: not in the fullscreen list.
    // blob: because Chromium's built-in PDF viewer renders <embed type="application/pdf">
    // as a frame (even though <embed> is an object tag) — without blob: here, PDF
    // previews fail with "Refused to frame 'blob:…'" despite object-src allowing blob:.
    // docs/drive.google.com are NOT listed: nothing frames Google any more now
    // that the backup folder browser is our own UI rather than the Google
    // Picker widget, and accounts.google.com is not framed either: OAuth runs
    // in the system browser (electron/googleDriveAuth.ts).
    // js.stripe.com — Payment Element iframe; hooks.stripe.com — 3DS challenge frame.
    // *.js.stripe.com / link.com / *.link.com — sibling element frames and Link's
    // authentication UI. The one pop-up they need (a bank's sign-in) is let through
    // by payment-windows.ts.
    // https://cipherline.chat — the website-hosted Turnstile page (turnstile-embed.html)
    // the sign-up form embeds; Cloudflare rejects 127.0.0.1 as a widget hostname, so the
    // widget runs there (components/TurnstileFrame.tsx). challenges.cloudflare.com — the
    // widget's own iframe.
    "frame-src clapp: https://www.youtube-nocookie.com https://clips.twitch.tv https://player.twitch.tv https://www.tiktok.com https://player.vimeo.com https://streamable.com https://www.instagram.com https://open.spotify.com https://w.soundcloud.com https://embed.music.apple.com https://bandcamp.com https://widget.deezer.com https://embed.tidal.com blob: https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://link.com https://*.link.com https://challenges.cloudflare.com https://cipherline.chat",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');

  // Only inject the CSP onto our own app responses (Vite HTTP in dev,
  // local HTTP server in prod). We use <all_urls> as the filter and gate
  // on the URL inside the callback — Electron's webRequest does not support
  // port wildcards (http://127.0.0.1:*/*), so we can't express "any loopback
  // port" as a filter string. The explicit check is cheap and correct.
  const devOrigin = devServer.replace(/\/$/, '');
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ['<all_urls>'] },
    (details, callback) => {
      const isOwnUrl = isDev
        ? details.url.startsWith(devOrigin)
        : details.url.startsWith('http://127.0.0.1:');
      if (!isOwnUrl) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp],
          'X-Content-Type-Options': ['nosniff'],
          'Referrer-Policy': ['no-referrer'],
        },
      });
    },
  );

  // Pose as stock Chrome for YouTube requests. YouTube's embed player returns
  // error 153 ("video player configuration error") when it detects Electron or
  // non-standard Client Hints. Stripping just "Electron/X.X.X" wasn't enough —
  // YouTube also sniffs Sec-Ch-Ua and the full UA shape. We replace the UA
  // wholesale with a stock Chrome string matching Electron's underlying
  // Chromium major, and rewrite the Sec-Ch-Ua client hints to match.
  const chromeMajor = (process.versions.chrome || '').split('.')[0] || '134';
  // Match the masquerade UA to the actual host platform — YouTube cross-checks
  // UA, Sec-Ch-Ua-Platform, and TLS/JA3 fingerprints. A Windows UA on a macOS
  // host is more suspicious than a darwin UA on a darwin host.
  const uaPlatformTuple =
    process.platform === 'darwin'
      ? { ua: '(Macintosh; Intel Mac OS X 10_15_7)', hint: '"macOS"' }
      : process.platform === 'linux'
        ? { ua: '(X11; Linux x86_64)', hint: '"Linux"' }
        : { ua: '(Windows NT 10.0; Win64; x64)', hint: '"Windows"' };
  const stockChromeUA =
    `Mozilla/5.0 ${uaPlatformTuple.ua} AppleWebKit/537.36 (KHTML, like Gecko) ` +
    `Chrome/${chromeMajor}.0.0.0 Safari/537.36`;
  const stockSecChUa =
    `"Chromium";v="${chromeMajor}", "Not=A?Brand";v="24", "Google Chrome";v="${chromeMajor}"`;
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://*.youtube-nocookie.com/*', '*://*.youtube.com/*', '*://*.googlevideo.com/*', '*://*.ytimg.com/*'] },
    (details, callback) => {
      const headers = { ...details.requestHeaders };
      headers['User-Agent'] = stockChromeUA;
      if ('Sec-Ch-Ua' in headers) headers['Sec-Ch-Ua'] = stockSecChUa;
      if ('sec-ch-ua' in headers) headers['sec-ch-ua'] = stockSecChUa;
      if ('Sec-Ch-Ua-Mobile' in headers) headers['Sec-Ch-Ua-Mobile'] = '?0';
      if ('Sec-Ch-Ua-Platform' in headers) headers['Sec-Ch-Ua-Platform'] = uaPlatformTuple.hint;
      // The player refuses the app's bare-IP address: ./media-embed/youtube-referer.ts.
      const referer = details.resourceType === 'subFrame' ? youTubePlayerReferer(details.url, headers['Referer']) : null;
      if (referer) headers['Referer'] = referer;
      callback({ requestHeaders: headers });
    },
  );

  // Populate signed_prekey_pub if missing (upgrade from pre-E2EE builds).
  // Fire-and-forget: this awaits storeReady internally, so it runs only after
  // the store is initialized. The renderer needs SPK data only after login —
  // long after startup — so delaying this migration is harmless.
  migrateSpkPubIfMissing()
    .then(() => { if (showInstaller) splashSendProgress(72); })
    .catch(e => console.warn('[Main] SPK migration skipped:', e));

  // Window control IPC (used by custom React titlebar on Windows/Linux)
  ipcMain.on('win:minimize', () => mainWindow?.minimize());
  ipcMain.on('win:maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
  });
  ipcMain.on('win:close', () => mainWindow?.close());
  ipcMain.handle('win:is-maximized', () => mainWindow?.isMaximized() ?? false);
  // Screen-capture protection (privacy setting). Renderer pushes the
  // persisted preference on startup and whenever the toggle flips.
  ipcMain.on('win:set-content-protection', (_e, enabled: boolean) => {
    try { mainWindow?.setContentProtection(!!enabled); } catch { /* older Electron */ }
    callPopoutHost?.setContentProtection(!!enabled);
  });
  // NOTE: maximize/unmaximize event listeners are registered inside createWindow()
  // after mainWindow is assigned (P2-ELEC-8: optional-chain here would no-op on null).

  // ── System behavior settings ──────────────────────────────────────────────
  // "Start at login" is OS state (Windows Run key / macOS login item / Linux
  // XDG autostart file) — see readLoginItemState/writeLoginItem. "Start
  // minimized" and "minimize to tray" are SecureStore string flags. All three
  // default ON while nothing is stored (./login-item.ts).

  // Kept for older renderers: the plain boolean.
  ipcMain.handle('app:get-start-with-windows', () => readLoginItemState().enabled);
  ipcMain.handle('app:get-login-item-state', () => readLoginItemState());
  // Returns the state RE-READ from the OS after the write, so the toggle shows
  // what the OS actually has — never merely what was requested.
  ipcMain.handle('app:set-start-with-windows', (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('app:set-start-with-windows expects a boolean');
    const target = currentLoginItemTarget();
    if (target.kind !== 'unsupported') {
      try { writeLoginItem(enabled, target); }
      catch (err) { console.warn('[LoginItem] write failed:', err); }
    }
    return readLoginItemState(target);
  });

  ipcMain.handle('app:get-start-minimized', () => {
    // Means "minimized when auto-started at login" — manual launches always
    // show the window. Default ON; only an explicit 'false' disables it.
    return resolveBoolPref(secureStore.get('startMinimized'), DEFAULT_START_MINIMIZED);
  });
  ipcMain.handle('app:set-start-minimized', (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('app:set-start-minimized expects a boolean');
    secureStore.set('startMinimized', encodeBoolPref(enabled));
  });

  // Interface size — the whole renderer↔host contract for UI scale (also what
  // the Tauri host implements): get, set(step), and the 'ui-scale:changed' event.
  ipcMain.handle('ui-scale:get', () => uiScale().state('init'));
  ipcMain.handle('ui-scale:set', (_e, percent: unknown) => {
    if (!isUiScaleStep(percent)) throw new Error('ui-scale:set expects a UI scale step');
    return uiScale().set(mainWindow, percent);
  });

  // Theme (electron/theme-boot.ts host contract; the Tauri host implements the
  // same): the device's theme id, read before the first React render
  // (src/theme/engine.ts bootTheme) and by main before `new BrowserWindow`.
  // Settings → Appearance → Theme stores a preference: a built-in theme id
  // ('dark' | 'light' | 'midnight' | 'hc-dark' | 'hc-light') or 'system', or
  // 'custom' through theme:set-custom (theme-custom-boot.ts, below).
  // `system` follows nativeTheme live (below), High contrast included. The tray icon is NOT
  // themed on purpose: it sits on the OS taskbar, not on our window, and its
  // two-tone slash already reads on light and dark taskbars (tray.ts).
  ipcMain.handle('theme:get', (): CustomAwareThemeState => deviceThemeState());
  // The preload asks synchronously, before the page loads, so the first paint
  // (index.html's boot backdrop) is already in the stored theme.
  // A page (re)load also ends a live preview (renderer memory only): the
  // reloaded page boots in the stored theme, so the window must too.
  // The same (re)load also drops the night-dive caption colour (memory only):
  // the boot backdrop is the day navy, and the new page announces its own
  // state (src/hooks/useNightDive.ts useNightDiveTitleBarSync). Dropped FIRST,
  // so a preview's end repaints without it, and the window is painted once.
  ipcMain.on('theme:get-sync', (e) => {
    const nightDropped = nightDive.reset();
    if (!windowThemePreview.end() && nightDropped) repaintWindowColors();
    e.returnValue = deviceThemeState();
  });
  // Night dive (renderer -> main, fire-and-forget): exactly `true` / `false`
  // from the main window, anything else is dropped. Repaints only on a change
  // and never over a live preview (the preview's end repaints with it).
  ipcMain.on(NIGHT_DIVE_CHANNEL, (e, active: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || e.sender !== mainWindow.webContents) return;
    if (nightDive.set(active)) repaintWindowColors();
  });
  ipcMain.handle('theme:set', (_e, pref: unknown): CustomAwareThemeState => {
    if (!isBootThemePreference(pref)) throw new Error('theme:set expects a built-in theme id or system');
    try { secureStore.set(THEME_STORE_KEY, pref); } catch { /* store locked: this session only */ }
    sessionThemePref = pref;
    const state = deviceThemeState();
    paintWindowTheme(state);
    return state;
  });
  // A custom theme (src/theme/customTheme.ts; theme-custom-boot.ts): colours as
  // DATA, validated here (every value #rrggbb, every key known, small), never
  // CSS and never the theme's name. Stored device-level next to the preference.
  ipcMain.handle('theme:set-custom', (_e, payload: unknown): CustomAwareThemeState => {
    const custom = parseCustomBootPayload(payload);
    if (!custom) throw new Error('theme:set-custom expects a valid custom theme');
    const json = JSON.stringify(custom);
    try {
      secureStore.set(THEME_CUSTOM_STORE_KEY, json);
      secureStore.set(THEME_STORE_KEY, CUSTOM_THEME_PREF);
    } catch { /* store locked: this session only */ }
    sessionThemePref = CUSTOM_THEME_PREF;
    sessionThemeCustom = json;
    const state = deviceThemeState();
    paintWindowTheme(state);
    return state;
  });
  // Live preview (src/theme/engine.ts startThemePreview): paint the window
  // background / caption buttons from a custom theme payload (validated exactly
  // as theme:set-custom), STORING NOTHING - no SecureStore write, no session
  // preference, no theme:changed. Kept apart from theme:set on purpose.
  ipcMain.handle('theme:preview', (_e, payload: unknown): boolean => {
    if (!windowThemePreview.start(payload)) throw new Error('theme:preview expects a valid custom theme');
    return true;
  });
  ipcMain.handle('theme:preview-end', (): boolean => windowThemePreview.end());
  // Sync with system: the OS flipped light/dark (Windows "Choose your mode",
  // macOS appearance, GNOME/KDE colour scheme via the portal) or turned high
  // contrast on/off (Windows High Contrast, macOS Increase contrast).
  nativeTheme.on('updated', () => {
    const state = deviceThemeState();
    if (state.pref === 'system') paintWindowTheme(state);
  });

  ipcMain.handle('app:get-minimize-to-tray', () => {
    return resolveBoolPref(secureStore.get('minimizeToTray'), DEFAULT_MINIMIZE_TO_TRAY);
  });
  ipcMain.handle('app:set-minimize-to-tray', (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('app:set-minimize-to-tray expects a boolean');
    secureStore.set('minimizeToTray', encodeBoolPref(enabled));
    updateTray(enabled);
  });

  // navigator.clipboard.readText() in the renderer requires a browser-trust
  // user-gesture that Electron doesn't reliably grant on window-focus events.
  // Reading via the main-process clipboard module has no such restriction.
  ipcMain.handle('clipboard:read', () => { return clipboard.readText(); });
  ipcMain.handle('clipboard:write', (_event, text: string) => { clipboard.writeText(text); });
  // "Copy image": the renderer sends a PNG it already holds (a decrypted
  // attachment it is displaying). Validated as a plausibly sized PNG before it
  // reaches the native decoder; the bytes are never logged or sent anywhere.
  ipcMain.handle('clipboard:write-image', (_event, data: unknown) => {
    const png = validateClipboardPng(data);
    const image = nativeImage.createFromBuffer(png);
    if (image.isEmpty()) throw new Error('clipboard:write-image: image could not be decoded');
    clipboard.writeImage(image);
  });

  // ── Official-client attestation signer ──────────────────────────────────
  // The HMAC secret is injected into the official release build (CI →
  // electron-builder extraMetadata.clientAttestSecret), so it lives in the
  // packaged package.json, NOT the renderer bundle. Dev/forks have no secret →
  // returns null and the server (with CLIENT_ATTEST_SECRETS empty) doesn't care.
  // This is deterrence, not a guarantee — the secret is extractable from the
  // binary; the server still enforces all entitlements regardless of client.
  const ATTEST_SECRET: string = (() => {
    if (process.env.CLIENT_ATTEST_SECRET) return process.env.CLIENT_ATTEST_SECRET; // dev override
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- runtime read of the packaged package.json via CJS require (main process is compiled to CommonJS)
      const pkg = require(path.join(app.getAppPath(), 'package.json'));
      if (pkg && typeof pkg.clientAttestSecret === 'string') return pkg.clientAttestSecret;
    } catch { /* not packaged / no injected secret */ }
    return '';
  })();

  ipcMain.handle('attest:sign', () => {
    if (!ATTEST_SECRET) return null;
    const ts = Math.floor(Date.now() / 1000).toString();
    const sig = nodeCrypto.createHmac('sha256', ATTEST_SECRET).update(ts).digest('hex');
    return Buffer.from(`${ts}:${sig}`, 'utf8').toString('base64');
  });

  // ── Device-registration proof-of-possession ─────────────────────────────
  // Ensures the Signal identity exists, then signs the canonical register
  // message with the identity key. Returns the identity public key + signature
  // so the renderer can prove it owns this device (server dedupes/approves by
  // verified identity key, not the guessable hostname). null if signing fails.
  ipcMain.handle('crypto:device-register-proof', async (event, userId: string, proofTs: number) => {
    try {
      await ensureSignalIdentity(); // idempotent — generates on first run
      const identityPub = getLocalIdentityPub();
      if (!identityPub) return null;
      const msg = `cipherline-device-register:v1:${userId}:${identityPub}:${proofTs}`;
      const sig = signIdentityMessage(msg);
      if (!sig) return null;
      return { identityPub, sig };
    } catch (e) {
      console.error('[device-register-proof] failed', e);
      return null;
    }
  });

  // ── Device approval (DEVICE_APPROVAL_REQUIRED) ──────────────────────────
  // Every decision in the flow is an Ed25519 signature by THIS device's
  // identity key (or, for the recovery proof, by a key derived from a typed
  // recovery key). The `x-device-id` header proves nothing — a token thief can
  // read every device id on the account — so the server verifies these
  // against the identity key pinned on the device row. Message spellings live
  // in electron/device-approval-keys.ts (pinned to the API by its spec).
  //
  // Nothing secret crosses the bridge: only public keys and signatures go
  // out, and the typed recovery key comes IN once, is used for one signature
  // and is never stored (the renderer never saw it in decoded form either).

  /** This device's identity public key — for a QR-link session to advertise
   *  the key it will register with, before any account exists. */
  ipcMain.handle('crypto:identity-pub', async () => {
    try {
      await ensureSignalIdentity();
      return getLocalIdentityPub();
    } catch (e) {
      console.error('[identity-pub] failed', e);
      return null;
    }
  });

  // Approving another device (a decision signature, or a QR-link approval) is
  // gated on a main-process confirmation, exactly like the recovery-key reveal
  // (see device-approval-sign-gate.ts for the threat model and why the dialog
  // is shown by MAIN, before anything is signed). `deny` — also what "Cancel
  // reset" signs — is the safe direction and is never made to wait.
  const approvalSignGate = createApprovalSignGate({
    confirm: async (info) => {
      const opts: Electron.MessageBoxOptions = {
        type: 'warning',
        // Cancel is index 0 AND the default, so a stray Enter or a synthetic
        // key event dismisses rather than approves.
        buttons: ['Cancel', 'Approve'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: 'Approve new device',
        message: approvalQuestion(info),
        detail:
          'An approved device receives every new message and call key for your account, and can ask your other devices for your history.\n\n' +
          "Only approve a device you are setting up right now. If you didn't start this sign-in, choose Cancel.",
      };
      const { response } = mainWindow
        ? await dialog.showMessageBox(mainWindow, opts)
        : await dialog.showMessageBox(opts);
      return response === 1;
    },
    signDecision: async (a) => {
      await ensureSignalIdentity();
      const identityPub = getLocalIdentityPub();
      if (!identityPub) return null;
      const sig = signIdentityMessage(approvalDecisionMessage(a.userId, a.approverDeviceId, a.pendingDeviceId, a.pendingIdentityKeyB64, a.decision, a.ts));
      return sig ? { identityPub, sig } : null;
    },
    signLink: async (a) => {
      await ensureSignalIdentity();
      const identityPub = getLocalIdentityPub();
      if (!identityPub) return null;
      const sig = signIdentityMessage(linkApproveMessage(a.userId, a.approverDeviceId, a.linkId, a.newIdentityKeyB64, a.ts));
      return sig ? { identityPub, sig } : null;
    },
  });

  /** Approve/deny a pending device: sign the canonical decision message. An
   *  `approve` first shows the native confirmation (cancel → no signature);
   *  `display` is the pending request's name/platform, display-only. */
  ipcMain.handle('crypto:device-approval-sign', async (
    event, userId: string, approverDeviceId: string, pendingDeviceId: string,
    pendingIdentityKeyB64: string, decision: 'approve' | 'deny', ts: number,
    display?: { deviceName: string; platform: string },
  ) => {
    try {
      const res = await approvalSignGate.signDecision({ userId, approverDeviceId, pendingDeviceId, pendingIdentityKeyB64, decision, ts, display });
      return res.ok ? { identityPub: res.identityPub, sig: res.sig } : null;
    } catch (e) {
      console.error('[device-approval-sign] failed', e);
      return null;
    }
  });

  /** QR link (invite flow, this desktop approving a phone): sign the link
   *  approval so the session the phone claims registers an APPROVED device.
   *  Confirmed natively first, like an approve. */
  ipcMain.handle('crypto:link-approval-sign', async (
    event, userId: string, approverDeviceId: string, linkId: string, newIdentityKeyB64: string | null, ts: number,
  ) => {
    try {
      const res = await approvalSignGate.signLink({ userId, approverDeviceId, linkId, newIdentityKeyB64, ts });
      return res.ok ? { identityPub: res.identityPub, sig: res.sig } : null;
    } catch (e) {
      console.error('[link-approval-sign] failed', e);
      return null;
    }
  });

  /** Sign a server rule set (moderation Phase 3b). Only bytes carrying the rule-set domain prefix are signed
   *  (electron/ruleset-sign.ts); only the signature and the PUBLIC identity key leave main. */
  ipcMain.handle('crypto:ruleset-sign', async (_event, bytesB64: unknown) => {
    try {
      await ensureSignalIdentity();
      const res = signRuleSetBytes(bytesB64, { getIdentityPub: getLocalIdentityPub, signMessage: signIdentityMessage });
      return res.ok ? { identityPub: res.identityPub, sig: res.sig } : null;
    } catch (e) {
      console.error('[ruleset-sign] failed', e);
      return null;
    }
  });

  /** Publish this device's recovery commitment: the PUBLIC key derived from
   *  the local master key, signed by the identity key. Reads the master key
   *  in main only — nothing but the derived public key leaves. */
  ipcMain.handle('crypto:recovery-commitment', async (event, userId: string, deviceId: string, ts: number) => {
    try {
      await secureStore.initialize();
      if (secureStore.isLocked()) return null;
      const kp = secureStore.deriveRecoveryApprovalKeypair();
      if (!kp) return null;
      await ensureSignalIdentity();
      const identityPub = getLocalIdentityPub();
      if (!identityPub) return null;
      const sig = signIdentityMessage(recoveryCommitMessage(userId, deviceId, kp.pubB64, ts));
      return sig ? { recoveryPub: kp.pubB64, identityPub, sig } : null;
    } catch (e) {
      console.error('[recovery-commitment] failed', e);
      return null;
    }
  });

  /** The NEW device: derive from a TYPED recovery key and sign the proof.
   *  The typed key is used for exactly this and discarded. */
  ipcMain.handle('crypto:recovery-proof', async (
    event, typedKeyB64: string, userId: string, pendingDeviceId: string, pendingIdentityKeyB64: string, ts: number,
  ) => {
    try {
      if (typeof typedKeyB64 !== 'string') return null;
      const kp = deriveRecoveryApprovalKeypair(typedKeyB64);
      if (!kp) return null;
      const sig = kp.sign(recoveryProofMessage(userId, pendingDeviceId, pendingIdentityKeyB64, kp.pubB64, ts));
      return { recoveryPub: kp.pubB64, sig };
    } catch (e) {
      console.error('[recovery-proof] failed', e);
      return null;
    }
  });

  // ── Registration proof-of-work solver ───────────────────────────────────
  // Find a nonce whose sha256(challenge + ":" + nonce) has `difficulty` leading
  // zero bits. Runs in the main process (not the renderer) and yields between
  // batches so the UI and other IPC stay responsive. Returns the nonce string,
  // or null if disabled / no solution within the safety cap.
  //
  // What `challenge` is: AuthScreen passes the WHOLE challenge TOKEN it got
  // from the server, which is three dot-separated parts — `<ts>.<rand>.<hmac>`
  // (apps/api/src/auth/pow.util.ts `issueChallengeToken`). The server does NOT
  // hash over that. `verifyChallengeToken` strips the signature and returns the
  // inner `<ts>.<rand>`, and `meetsDifficulty` hashes over THAT two-part
  // prefix. This solver hashed the full three-part token, so every nonce it
  // produced failed verification — registration would have been impossible for
  // every desktop client, 100% of the time.
  //
  // It has never been seen because prod runs REGISTER_POW_DIFFICULTY=0 (the
  // solver is skipped entirely at 0). deploy/k8s/secrets.example.yaml shipped
  // "18", so the first operator to follow the example would have taken signup
  // down completely with nothing in the logs but silent PoW rejections.
  //
  // Normalising here rather than in AuthScreen keeps the fix in one place for
  // any future caller, and is a no-op for a token that is already the inner
  // challenge.
  ipcMain.handle('pow:solve', async (_e, token: string, difficulty: number) => {
    if (!token || typeof difficulty !== 'number' || difficulty <= 0) return null;
    const challenge = powChallengeToHash(token);
    const leadingZeroBits = (buf: Buffer): number => {
      let bits = 0;
      for (const byte of buf) {
        if (byte === 0) { bits += 8; continue; }
        bits += Math.clz32(byte) - 24; // leading zeros within this byte
        break;
      }
      return bits;
    };
    const BATCH = 20_000;
    const MAX_ITER = 80_000_000; // safety cap (~minutes at worst) to avoid hangs
    let nonce = 0;
    while (nonce < MAX_ITER) {
      for (let i = 0; i < BATCH; i++, nonce++) {
        const h = nodeCrypto.createHash('sha256').update(`${challenge}:${nonce}`).digest();
        if (leadingZeroBits(h) >= difficulty) return String(nonce);
      }
      await new Promise<void>(r => setImmediate(r)); // keep main responsive
    }
    return null;
  });

  // ── QR sign-in (link) — the NEW device's half ───────────────────────────
  // Full design + threat model: docs/QR-LINKING.md §2. The ephemeral X25519
  // private key never leaves this process (see link-grant.ts's module doc for
  // why) — the renderer only ever sees the PUBLIC key, a fingerprint to render
  // for comparison, and eventually the opened grant. There is deliberately no
  // handler that returns key material.
  //
  // `link:begin` mints the ephemeral keypair and, in the ordinary flow, is
  // called with the real `link_id` the server just issued — but the renderer
  // needs `ek_pub_b64` inside the POST body that CREATES that `link_id`, which
  // is a chicken-and-egg the server's session shape does not resolve for us.
  // Rather than reordering the wire protocol (which is out of scope here and
  // owned by link-grant.ts's contract), the renderer calls `link:begin('')` to
  // mint the key first, POSTs it, and then calls `link:bind` to attach the
  // real id to the session that is already in flight. `bindLinkSession` (added
  // in link-grant.ts) accepts the id exactly once — see that function's doc
  // for why a second bind throws rather than re-keying silently.
  ipcMain.handle('link:begin', (_e, linkId: string) => {
    return beginLinkSession(typeof linkId === 'string' ? linkId : '');
  });

  ipcMain.handle('link:bind', (_e, linkId: string) => {
    bindLinkSession(linkId);
  });

  // Opens the sealed grant for the CURRENT session and discards the ephemeral
  // key whether or not it succeeds (openActiveLinkSession's own contract).
  // Every failure here — bad envelope, wrong key, tampered ciphertext, wrong
  // link id — must reach the renderer as a plain rejection: there is no
  // partial or unsealed grant to fall back to (docs/QR-LINKING.md §2.10).
  ipcMain.handle('link:open', (_e, envelopeB64: string, linkId: string) => {
    return openActiveLinkSession(envelopeB64, linkId);
  });

  ipcMain.handle('link:end', () => {
    endLinkSession();
  });

  // ── Local history transfer between this account's own devices ("near" own-device role) ───────────────────────────────
  // The protocol runs in a small Rust helper process (apps/desktop-host/near-helper), a child of THIS process over stdio,
  // started on demand and stopped when idle. This file only wires it up; validation and the password gate are in
  // near-bridge.ts. ONLY the own-device transfer members are served (the proximity sign-in members are not registered, so
  // the preload answers them "not available"). `nearProbe` reports available only when the helper binary is present AND
  // starts, so a build without the helper keeps the app exactly as it was. Registered on win32 too (the helper has a Windows
  // build: Wi-Fi/Ethernet allow-list, no Bluetooth, password gate). Nothing here reaches a private address (the helper does all
  // LAN work; main only calls the public API for the step-up check): no net-guard exemption. The renderer only calls any of
  // this unconditionally: it is the only way history moves between devices (the server-relayed sync was removed 2026-11-24).
  {
    const nearHelperBin = () => resolveNearHelper({
      isPackaged: IS_PACKAGED,
      envHelper: process.env.CIPHERLINE_NEAR_HELPER,
      resourcesPath: process.resourcesPath,
      devTargetDir: path.join(__dirname, '../../desktop-host/near-helper/target'),
      // an empty file is never a helper (defence in depth: scripts/build-near-helper.sh packages nothing when the build failed)
      exists: (p) => { try { return fs.statSync(p).size > 0; } catch { return false; } },
    })?.path ?? null;
    const nearBridge = createNearBridge({
      resolveBinary: nearHelperBin,
      spawn: (cmd, args, o) => spawnChild(cmd, args, o),
      isPackaged: IS_PACKAGED,
      config: () => ({
        profile: path.join(app.getPath('userData'), 'near-helper'),
        stagingDir: path.join(app.getPath('userData'), 'backup-staging'),
        version: app.getVersion(),
        deviceLabel: (() => { try { return (os.hostname() || 'Desktop').slice(0, 64); } catch { return 'Desktop'; } })(),
        platform: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux',
      }),
      resolveReadable: (p) => rendererPath('backup-read', p),
      // the same two headers the renderer's axios stamps on every call (`utils/httpBootstrap.ts`); `verify-step-up` is behind both guards
      clientHeaders: () => {
        const h: Record<string, string> = { 'X-Cipherline-Version': app.getVersion() };
        if (ATTEST_SECRET) {
          const ts = Math.floor(Date.now() / 1000).toString();
          const sig = nodeCrypto.createHmac('sha256', ATTEST_SECRET).update(ts).digest('hex');
          h['X-Cipherline-Attest'] = Buffer.from(`${ts}:${sig}`, 'utf8').toString('base64');
        }
        return h;
      },
      http: async (method, url, headers, body) => {
        const res = await net.fetch(url, {
          method,
          headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
        let parsed: unknown = null;
        try { parsed = await res.json(); } catch { /* no body */ }
        return { status: res.status, body: parsed };
      },
      send: (channel, payload) => { try { mainWindow?.webContents.send(channel, payload); } catch { /* window gone */ } },
      log: (line) => console.warn(`[near] ${line}`),
      // the own-device transfer trail in "Report a problem" (perf_log `near:*` rows; counts and words only, see near-diag.ts)
      trail: createNearTrail({ event: (name, ms, detail) => freezeMonitor.event(name, ms, detail) }),
    });
    for (const action of NEAR_ACTIONS) {
      ipcMain.handle(`near:${action}`, (_e, ...args: unknown[]) => nearBridge.invoke(action, args));
    }
    ipcMain.handle('near:gate-submit', (_e, ticket: unknown, value: unknown) => nearBridge.gateSubmit(ticket, value));
    ipcMain.handle('near:trace', (_e, fields: unknown) => nearBridge.trace(fields));
    ipcMain.handle('near:gate-cancel', (_e, ticket: unknown) => nearBridge.gateCancel(ticket));
    // The page that drives a transfer is gone (crash, reload): end the engine's session AND remove the half-built spool it left.
    const nearSpoolDir = path.join(app.getPath('userData'), 'backup-staging');
    nearRendererLost = () => { const ended = nearBridge.rendererLost(); void sweepNearSpool(nearSpoolDir); return ended; };
    void sweepNearSpool(nearSpoolDir); // a crash that took the whole app down
    app.on('before-quit', () => nearBridge.shutdown());
  }

  // The MIRROR role — this desktop is the signed-in device approving a phone
  // that scanned its invite QR (Settings → Devices → "Sign in on your phone").
  // Seals the v2 grant (a claim secret, never a token) to the PHONE's
  // ephemeral public key. Only a token-free v2 payload is accepted here: the
  // renderer never holds a token pair for another device, and a v1-shaped
  // payload reaching this handler would mean something upstream is wrong.
  // Independent of the `link:begin` session above — approving a phone must
  // not disturb a sign-in QR this desktop might itself be showing.
  ipcMain.handle('link:seal', (_e, payload: LinkGrantPayload, ekPubB64: string, linkId: string) => {
    if (!payload || payload.type !== 'link_grant' || payload.v !== 2 || typeof payload.claim_secret !== 'string') {
      throw new Error('[LinkGrant] only a v2 (claim-secret) grant may be sealed from this desktop');
    }
    if (typeof ekPubB64 !== 'string' || typeof linkId !== 'string' || payload.link_id !== linkId) {
      throw new Error('[LinkGrant] refusing to seal a grant for a different link session');
    }
    return sealLinkGrant(payload, ekPubB64, linkId);
  });

  // window:focus / window:blur / window:minimize / window:hide pushes are
  // registered inside createWindow(), after mainWindow is assigned. They used
  // to live here, where — like maximize before P2-ELEC-8 — `mainWindow?.on`
  // ran before the window existed and silently registered nothing: none of
  // the four ever reached the renderer.

  // ── Notifications ──────────────────────────────────────────────────────────
  // Reply delivery handshake: the renderer announces when its reply listener is
  // bound so queued toast replies can be drained into it (see notifications.ts).
  registerNotificationReplyBridge(() => mainWindow);
  // A reloading renderer tears down its ipcRenderer listeners; treat the channel
  // as closed until it re-announces, or replies sent in the gap vanish.
  mainWindow?.webContents.on('did-start-navigation', (_e, _url, _isInPlace, isMainFrame) => {
    if (isMainFrame) markRendererReplyListenerLost();
  });

  ipcMain.handle('notif:show', (_e, payload) => {
    if (mainWindow) showNotification(mainWindow, payload);
  });
  ipcMain.handle('notif:set-badge', (_e, count: number, hasMention?: boolean) => {
    // hasMention is optional so an older renderer (count only) leaves the flag alone.
    if (mainWindow) setBadgeCount(mainWindow, count, typeof hasMention === 'boolean' ? hasMention : undefined);
  });
  ipcMain.handle('notif:flash-taskbar', () => {
    if (mainWindow) flashTaskbar(mainWindow);
  });
  ipcMain.handle('notif:close-all', () => {
    closeAllNotifications();
  });

  // ── Tray state push from renderer ──────────────────────────────────────────
  ipcMain.handle('tray:update-state', (_e, state: TrayMenuState) => {
    trayState = { ...trayState, ...state };
    if (mainWindow) updateTrayMenu(trayState, mainWindow, isQuittingRef);
    if (mainWindow) setBadgeCount(mainWindow, trayState.unreadCount, typeof state.hasMention === 'boolean' ? state.hasMention : undefined);
  });

  // Call + voice state — renderer pushes on every speaking/mute/deafen change.
  // Priority: deafened > muted > speaking > silent > unread > clean.
  ipcMain.handle('tray:call-speaking', (_e, inCall: boolean, isSpeaking: boolean, isMuted: boolean, isDeafened: boolean) => {
    setTrayCallState(inCall, isSpeaking, isMuted, isDeafened);
    // Update the Windows taskbar overlay (muted / deafened glyph; an @mention outranks both).
    // setTrayCallState runs first so getCallState() reflects the new values.
    if (mainWindow) applyWindowsCallOverlay(mainWindow);
  });

  ipcMain.handle('crypto:get-local-identity', () => {
    return getLocalIdentityPub();
  });

  // Generate (or load) the Signal identity and return the key bundle so the
  // renderer can POST it to /v1/keys/upload_bundle after device registration.
  // `opts.unclaimedPrekeyIds` (from GET /v1/keys/status) gates which held
  // one-time prekeys are re-offered — validated in ensureSignalIdentity, a
  // malformed value degrades to "no gate", never to anything wider. `is_new`
  // tells the renderer whether this call minted the identity.
  ipcMain.handle('crypto:ensure-identity-bundle', async (_event, deviceId: string, opts?: { unclaimedPrekeyIds?: unknown }) => {
    const unclaimedPrekeyIds = opts && typeof opts === 'object' ? opts.unclaimedPrekeyIds : undefined;
    const { isNew, bundle } = await ensureSignalIdentity({ unclaimedPrekeyIds });
    return { device_id: deviceId, is_new: isNew, ...bundle };
  });

  // The lowest one-time-prekey id this device still holds a private for — the
  // paging cursor the renderer passes to GET /v1/keys/status as `held_from`.
  // Read-only, and it exposes an integer, never key material.
  ipcMain.handle('keys:lowest-held-otp-id', async () => {
    await secureStore.initialize();
    return lowestHeldOtpId();
  });

  // Generate a rotation bundle (new SPK + 100 fresh OTPs) for background key
  // hygiene. The renderer uploads it via POST /v1/keys/upload_bundle.
  //
  // `opts` MUST be forwarded. This handler used to take no parameters and call
  // `generateRotationBundle()` bare, silently discarding everything the preload
  // sent — so `rotateSpk: false` never arrived and every OTP top-up also
  // rotated the signed prekey, which is precisely the superseded-key pile-up
  // the rotateSpk split exists to prevent (each retired SPK private is kept 35
  // days and tried on every decrypt). The prekey id lists added for the
  // one-time-prekey reuse fix travel the same channel, so the drop would have
  // silently disabled this fix too.
  //
  // `otpPoolLow` (a boolean) switches on the status-aware mode, which may
  // answer null — "nothing needs publishing" — see generateRotationBundle.
  ipcMain.handle('keys:get-rotation-bundle', async (_event, opts?: {
    rotateSpk?: boolean;
    unclaimedPrekeyIds?: number[];
    retiredPrekeyIds?: number[];
    otpPoolLow?: boolean;
  }) => {
    const options = (opts && typeof opts === 'object' ? opts : {}) as StatusAwareRotationOptions;
    return generateRotationBundle(options);
  });

  // --- E2EE Message Encryption ---
  // Encrypt a JSON content string for the given recipient devices.
  // Each device's signed prekey public key is used for ECIES key wrapping.
  //
  // Kept string-returning for backward compat with every existing caller —
  // encryptForDevices itself now returns { envelope_b64, wrapped_device_ids }
  // (RC-2/RC-5 fix), unwrapped here to .envelope_b64 only. New call sites
  // that need to know which devices actually got wrapped (so they store
  // recipient_device_ids for exactly those, not the full input list) use
  // crypto:encrypt-message-v2 below instead.
  ipcMain.handle('crypto:encrypt-message', async (event, contentJson: string, senderUserId: string, devices: DevicePub[], senderDeviceId?: string, conversationId?: string) => {
    if (!Array.isArray(devices)) {
      throw new TypeError(`crypto:encrypt-message: devices must be an array, got ${typeof devices} — value: ${JSON.stringify(devices)?.slice(0, 200)}`);
    }
    // I1(c): a channel or call key is never wrapped for an app (bot) device.
    const { allowed, refused } = appCrypto.refuseKeyWrapToAppDevice(contentJson, devices);
    if (refused.length && !allowed.length) throw new Error('[E2EE:APP_DEVICE_REFUSED] refusing to wrap a key for an app device');
    const result = await encryptForDevices(contentJson, senderUserId, allowed, senderDeviceId, validateConversationId(conversationId));
    return result.envelope_b64;
  });

  // v2: same encryption, but returns which devices actually got wrapped so
  // the renderer can address recipient_device_ids to exactly that set
  // instead of the full input list (RC-2 — the previous full-list behavior
  // is what let envelopes get stored for devices that were never actually
  // encrypted to, permanently undecryptable by construction).
  ipcMain.handle('crypto:encrypt-message-v2', async (event, contentJson: string, senderUserId: string, devices: DevicePub[], senderDeviceId?: string, conversationId?: string) => {
    if (!Array.isArray(devices)) {
      throw new TypeError(`crypto:encrypt-message-v2: devices must be an array, got ${typeof devices} — value: ${JSON.stringify(devices)?.slice(0, 200)}`);
    }
    // I1(c): a channel or call key is never wrapped for an app (bot) device; the refused ids are simply not in
    // wrapped_device_ids, so callers address only the devices that really got it.
    const { allowed, refused } = appCrypto.refuseKeyWrapToAppDevice(contentJson, devices);
    if (refused.length && !allowed.length) throw new Error('[E2EE:APP_DEVICE_REFUSED] refusing to wrap a key for an app device');
    return encryptForDevices(contentJson, senderUserId, allowed, senderDeviceId, validateConversationId(conversationId));
  });

  // Bot protocol v1 (apps): seal to bot devices, open replies and posts, drop-box keys. Off until the renderer
  // turns it on (server BOTS_ENABLED); see app-crypto-service.ts.
  registerAppCryptoIpc(ipcMain);

  // Decrypt a message envelope received from the server.
  // senderIdentityPubB64 is optional — when provided, the v:2 envelope
  // signature is verified against the sender's identity key (HIGH-6).
  //
  // RC-6: tries every retained signed prekey, not just the active one —
  // generateRotationBundle keeps old SPK privs specifically so in-flight
  // messages wrapped against a since-rotated SPK stay decryptable; this is
  // what actually uses them. Active id first (the common case), then the
  // rest by id descending (most-recently-rotated-away first).
  //
  // Main-thread cost is bounded by the keys actually TRIED, not by how many
  // are retained: ids come from the store's prefix index (not a scan of the
  // whole vault), each private is decrypted from the store only when its turn
  // comes, and the key that opened the previous envelope is tried right after
  // the active one (see spk-candidates.ts). The candidate SET is unchanged.
  const spkOrder = new SpkCandidateOrder();
  ipcMain.handle('crypto:decrypt-message', (event, ciphertextB64: string, myDeviceId: string) => {
    return decryptWithRetainedSpks(ciphertextB64, myDeviceId, spkOrder);
  });

  // --- Sender Keys — Channel Message Crypto ---
  // All channel key operations run in the main process where Node.js crypto
  // and SecureStore are available. The renderer calls these via the preload.

  // `sender` (G4) is bound into the ciphertext so receivers can reject a row
  // the server re-labelled. Only string ids are passed through; anything else
  // from the renderer degrades to "not bound", never to a throw.
  const optId = (v: unknown): string | undefined =>
    typeof v === 'string' && v.length > 0 && v.length <= 256 ? v : undefined;

  ipcMain.handle('channel:encrypt-message', (event, contentJson: string, channelId: string, sender?: { user_id?: unknown; device_id?: unknown }) => {
    return encryptChannelMessage(contentJson, channelId, {
      user_id: optId(sender?.user_id),
      device_id: optId(sender?.device_id),
    });
  });

  type ChannelDecryptIpc = {
    channel_id: string;
    epoch: number;
    nonce_b64: string;
    ciphertext_b64: string;
    signature_b64: string;
    sender_identity_pub_b64: string;
    message_id?: unknown;
    sender_user_id?: unknown;
    sender_device_id?: unknown;
    created_at?: unknown;
  };
  const decryptChannelIpc = (params: ChannelDecryptIpc) => decryptChannelMessage({
    channel_id: params.channel_id,
    epoch: params.epoch,
    nonce_b64: params.nonce_b64,
    ciphertext_b64: params.ciphertext_b64,
    signature_b64: params.signature_b64,
    sender_identity_pub_b64: params.sender_identity_pub_b64,
    message_id: optId(params.message_id),
    sender_user_id: optId(params.sender_user_id),
    sender_device_id: optId(params.sender_device_id),
    created_at: typeof params.created_at === 'string' && params.created_at.length <= 64 ? params.created_at : null,
  });

  ipcMain.handle('channel:decrypt-message', (event, params: ChannelDecryptIpc) => decryptChannelIpc(params));

  // A page of rows in ONE round trip (the renderer used to fire one invoke per row). Processed in array order, which
  // the caller sets oldest-first so a re-post can never claim the replay ledger ahead of the original. A bad row does
  // not fail the others: each slot is { ok: true, value } or { ok: false, error }.
  ipcMain.handle('channel:decrypt-messages', (event, rows: unknown) => {
    if (!Array.isArray(rows) || rows.length > 64) throw new Error('[E2EE:CHANNEL_MALFORMED] rows must be an array of at most 64');
    return rows.map((row: ChannelDecryptIpc) => {
      try { return { ok: true as const, value: decryptChannelIpc(row) }; }
      catch (err) { return { ok: false as const, error: err instanceof Error ? err.message : String(err) }; }
    });
  });

  // Vault writes are asynchronous: handlers that store key material reply
  // only once it is on disk, as they did when set() wrote synchronously.
  ipcMain.handle('channel:set-key', async (event, channelId: string, epoch: number, keyB64: string, rotatesAt: string, replaceIfFingerprintB64?: string) => {
    const result = setChannelKey(channelId, epoch, keyB64, new Date(rotatesAt), replaceIfFingerprintB64 ? { replaceIfFingerprintB64 } : undefined);
    await secureStore.whenDurable();
    return result;
  });

  // Own-device transfer (`keys:v1`): the holder reads every key it has, the receiver installs the epochs it lacks in one durable write.
  ipcMain.handle('channel:export-all-keys', () => exportAllChannelKeys());
  ipcMain.handle('channel:install-transferred-keys', async (_event, channels: unknown) => {
    if (!channels || typeof channels !== 'object') return { installed: 0, channels: [] as string[] };
    const result = installTransferredChannelKeys(channels as Parameters<typeof installTransferredChannelKeys>[0]);
    await secureStore.whenDurable();
    return result;
  });

  ipcMain.handle('channel:get-latest-epoch', (event, channelId: string) => {
    return getLatestEpoch(channelId);
  });

  ipcMain.handle('channel:get-latest-rotates-at', (_event, channelId: unknown) => {
    if (!isValidChannelId(channelId)) return null;
    return getLatestEpochRotatesAt(channelId);
  });

  ipcMain.handle('channel:list-epochs', (event, channelId: string) => {
    return listChannelEpochs(channelId);
  });

  // RC-10 / Phase 6: epochs a pin in this channel references, refreshed by
  // the renderer from GET /pinned-epochs (server open + hourly) so
  // pruneOldKeys never deletes the only local copy of a key a pin needs.
  ipcMain.handle('channel:set-protected-epochs', async (event, channelId: string, epochs: number[]) => {
    if (!Array.isArray(epochs)) {
      throw new TypeError(`channel:set-protected-epochs: epochs must be an array, got ${typeof epochs}`);
    }
    setProtectedEpochs(channelId, epochs);
    await secureStore.whenDurable();
  });

  // The returned key is about to be wrapped and handed to other members: it is
  // on this device's disk first.
  ipcMain.handle('channel:rotate-key', async (event, channelId: string, atEpoch?: number) => {
    const result = rotateChannelKey(channelId, atEpoch);
    await secureStore.whenDurable();
    return { epoch: result.epoch, keyB64: result.keyB64, rotatesAt: result.rotatesAt.toISOString() };
  });

  ipcMain.handle('channel:get-fingerprint', (event, channelId: string, epoch: number) => {
    return getChannelKeyFingerprint(channelId, epoch);
  });

  ipcMain.handle('channel:list-fingerprints', (event, channelId: string) => {
    return listChannelEpochFingerprints(channelId);
  });

  ipcMain.handle('channel:discard-key', async (event, channelId: string, epoch: number) => {
    discardChannelKey(channelId, epoch);
    await secureStore.whenDurable();
  });

  // Atomic "discard only if it is still MY key" (rotation loser): see discardChannelKeyIfFingerprint.
  ipcMain.handle('channel:discard-key-if-fingerprint', async (event, channelId: unknown, epoch: unknown, fingerprintB64: unknown) => {
    if (typeof channelId !== 'string' || !isValidChannelId(channelId)) return false;
    if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1) return false;
    if (typeof fingerprintB64 !== 'string' || fingerprintB64.length === 0 || fingerprintB64.length > 128) return false;
    const discarded = discardChannelKeyIfFingerprint(channelId, epoch, fingerprintB64);
    if (discarded) await secureStore.whenDurable();
    return discarded;
  });

  /**
   * Retrieve a stored channel key as a base64 string so the renderer can
   * encrypt it for distribution to a newly joined member.
   * Returns null if the epoch key is not in local storage.
   */
  ipcMain.handle('channel:get-key', (event, channelId: string, epoch: number) => {
    const buf = getChannelKey(channelId, epoch);
    if (!buf) return null;
    return buf.toString('base64');
  });

  // Key fast paths (electron/key-links.ts, docs/plans/invite-keys-pilot.md).
  // Locking and opening happen here so the renderer handles only locked
  // bytes; every opened key must match the server's fingerprint before it is
  // installed, and an install never overwrites a different key (setChannelKey).
  const kfpDate = (iso: unknown): Date => {
    const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? new Date(t) : new Date(Date.now() + 7 * 86_400_000);
  };
  const kfpEpoch = (e: unknown): e is number => typeof e === 'number' && Number.isSafeInteger(e) && e >= 1 && e <= 1_000_000;

  /** The link to store on `olderEpoch + 1`, or null when this device lacks either key. */
  ipcMain.handle('keylinks:make-history-link', (_event, channelId: unknown, olderEpoch: unknown) => {
    if (!isValidChannelId(channelId) || !kfpEpoch(olderEpoch)) return null;
    const older = getChannelKey(channelId, olderEpoch);
    const newer = getChannelKey(channelId, olderEpoch + 1);
    if (!older || !newer) return null;
    try { return makeHistoryLink(channelId, olderEpoch, older, newer); } catch { return null; }
  });

  /** Open the link stored on `olderEpoch + 1` and install `olderEpoch`. 'failed' = did not open or did not match. */
  ipcMain.handle('keylinks:open-history-link', async (_event, channelId: unknown, olderEpoch: unknown, linkB64: unknown, olderFingerprintB64: unknown, rotatesAtIso: unknown) => {
    if (!isValidChannelId(channelId) || !kfpEpoch(olderEpoch) || typeof linkB64 !== 'string' || typeof olderFingerprintB64 !== 'string') return 'failed';
    const newer = getChannelKey(channelId, olderEpoch + 1);
    if (!newer) return 'failed';
    const older = openHistoryLink(channelId, olderEpoch, newer, linkB64, olderFingerprintB64);
    if (!older) return 'failed';
    const r = setChannelKey(channelId, olderEpoch, older.toString('base64'), kfpDate(rotatesAtIso));
    older.fill(0);
    await secureStore.whenDurable();
    return r;
  });

  ipcMain.handle('keylinks:make-invite-copy', (_event, secret: unknown, code: unknown, channelId: unknown, epoch: unknown) => {
    if (typeof secret !== 'string' || typeof code !== 'string' || !isValidChannelId(channelId) || !kfpEpoch(epoch)) return null;
    const key = getChannelKey(channelId, epoch);
    if (!key) return null;
    try { return makeInviteCopy(secret, code, channelId, epoch, key); } catch { return null; }
  });

  ipcMain.handle('keylinks:open-invite-copy', async (_event, secret: unknown, code: unknown, channelId: unknown, epoch: unknown, copyB64: unknown, fingerprintB64: unknown, rotatesAtIso: unknown) => {
    if (typeof secret !== 'string' || typeof code !== 'string' || !isValidChannelId(channelId) || !kfpEpoch(epoch)
        || typeof copyB64 !== 'string' || typeof fingerprintB64 !== 'string') return 'failed';
    const key = openInviteCopy(secret, code, channelId, epoch, copyB64, fingerprintB64);
    if (!key) return 'failed';
    const r = setChannelKey(channelId, epoch, key.toString('base64'), kfpDate(rotatesAtIso));
    key.fill(0);
    await secureStore.whenDurable();
    return r;
  });

  // Server key (electron/server-key.ts, docs/plans/server-key-build.md). The server key is the anchor channel's own
  // key at one epoch, so nothing new is stored: these handlers derive from keys this device already holds. A derived
  // key is only ever installed when it matches the fingerprint the server arbitrated for that epoch.
  const skKey = (a: unknown, b: unknown, c: unknown, d: unknown): a is string =>
    isValidChannelId(a) && isValidChannelId(b) && isValidChannelId(c) && kfpEpoch(d);

  /** Mint the next epoch of `channelId` as a key derived from the anchor channel key. null = cannot (anchor key not held). */
  ipcMain.handle('serverkey:mint', async (_event, serverId: unknown, channelId: unknown, anchorChannelId: unknown, anchorEpoch: unknown, atEpoch?: unknown) => {
    if (!skKey(serverId, channelId, anchorChannelId, anchorEpoch)) return null;
    if (atEpoch !== undefined && !kfpEpoch(atEpoch)) return null;
    const anchor = getChannelKey(anchorChannelId as string, anchorEpoch as number);
    if (!anchor) return null;
    try {
      const r = rotateChannelKey(channelId as string, atEpoch as number | undefined, (e) => deriveFromAnchor(anchor, serverId as string, channelId as string, e));
      await secureStore.whenDurable();
      return { epoch: r.epoch, keyB64: r.keyB64, rotatesAt: r.rotatesAt.toISOString() };
    } catch { return null; } finally { anchor.fill(0); }
  });

  /** Derive and install `epoch` of `channelId` from the anchor epoch the server names. 'failed' = anchor not held or fingerprint mismatch. */
  ipcMain.handle('serverkey:derive-install', async (_event, serverId: unknown, channelId: unknown, epoch: unknown, anchorChannelId: unknown, anchorEpoch: unknown, fingerprintB64: unknown, rotatesAtIso: unknown) => {
    if (!skKey(serverId, channelId, anchorChannelId, anchorEpoch) || !kfpEpoch(epoch) || typeof fingerprintB64 !== 'string') return 'failed';
    if (channelId === anchorChannelId) return 'failed';
    const anchor = getChannelKey(anchorChannelId as string, anchorEpoch as number);
    if (!anchor) return 'failed';
    let key: Buffer | null = null;
    try {
      key = deriveFromAnchor(anchor, serverId as string, channelId as string, epoch as number);
      if (fingerprintOfKey(key) !== fingerprintB64) return 'failed';
      const r = setChannelKey(channelId as string, epoch as number, key.toString('base64'), kfpDate(rotatesAtIso));
      await secureStore.whenDurable();
      return r;
    } catch { return 'failed'; } finally { anchor.fill(0); key?.fill(0); }
  });

  /** A fresh `#k=` invite secret (32 random bytes, base64url). Generated here so it only ever comes from the main process CSPRNG. */
  ipcMain.handle('serverkey:take-deeplink-invite-secret', (_event, code: unknown) => {
    if (typeof code !== 'string') return null;
    const h = deepLinkInviteSecrets.get(code);
    deepLinkInviteSecrets.delete(code);
    return h && h.until > Date.now() ? h.secret : null;
  });
  ipcMain.handle('serverkey:new-invite-secret', () => newInviteSecret());

  ipcMain.handle('serverkey:make-invite-anchor', (_event, secret: unknown, code: unknown, serverId: unknown, anchorChannelId: unknown, anchorEpoch: unknown) => {
    if (typeof secret !== 'string' || typeof code !== 'string' || !skKey(serverId, anchorChannelId, anchorChannelId, anchorEpoch)) return null;
    const anchor = getChannelKey(anchorChannelId as string, anchorEpoch as number);
    if (!anchor) return null;
    try { return makeInviteAnchor(secret, code, serverId as string, anchorChannelId as string, anchorEpoch as number, anchor); } catch { return null; } finally { anchor.fill(0); }
  });

  ipcMain.handle('serverkey:open-invite-anchor', (_event, code: unknown, serverId: unknown, anchorChannelId: unknown, anchorEpoch: unknown, lockedB64: unknown) => {
    if (typeof code !== 'string' || typeof lockedB64 !== 'string' || !skKey(serverId, anchorChannelId, anchorChannelId, anchorEpoch)) return null;
    const anchor = getChannelKey(anchorChannelId as string, anchorEpoch as number);
    if (!anchor) return null;
    try { return openInviteAnchor(code, serverId as string, anchorChannelId as string, anchorEpoch as number, anchor, lockedB64); } catch { return null; } finally { anchor.fill(0); }
  });

  // Prune stale channel keys on startup (keys older than 30 days).
  //
  // Deferred behind storeReady, same fire-and-forget shape as
  // migrateSpkPubIfMissing() above. It enumerates secureStore.keys(), so
  // running it before init is not merely early — it reads an EMPTY keystore
  // and prunes nothing, silently, on every launch. That was invisible while
  // _doInitialize() was synchronous (the store was always ready by the time
  // this line ran); now that init really yields, this has to say so.
  // Housekeeping with no startup dependency, so nothing waits on it.
  storeReady
    .then(() => pruneOldKeys())
    .catch(err => console.warn('[Main] pruneOldKeys failed:', err));

  // --- Secure Storage IPC ---
  ipcMain.handle('secure:get-avatar-key', async (event, attachmentId) => {
    const data = secureStore.get(`avatar_key:${attachmentId}`);
    return data ? JSON.parse(data) : null;
  });

  // Sender-chosen ids reach this channel (profile_update / group_update), so
  // the policy — UUID id, exact key/nonce shapes, identical re-sends ignored,
  // global entry cap that refuses rather than evicts — is enforced HERE, in
  // main (electron/avatar-key-policy.ts). Resolves false for a refused write.
  ipcMain.handle('secure:set-avatar-key', async (event, attachmentId, keyB64, nonceB64) => {
    const outcome = applyAvatarKey(secureStore, attachmentId, keyB64, nonceB64);
    if (outcome === 'refused_invalid' || outcome === 'refused_full') {
      console.warn(`[Main] avatar key write refused (${outcome})`);
      return false;
    }
    if (outcome !== 'unchanged') await secureStore.whenDurable();
    return true;
  });

  // Enumerate every stored avatar key. Used by the encrypted-backup exporter
  // so a restore on a new install can re-hydrate avatar decryption keys.
  ipcMain.handle('secure:list-avatar-keys', async () => {
    const out: Record<string, { keyB64: string; nonceB64: string }> = {};
    for (const key of secureStore.keys()) {
      if (!key.startsWith('avatar_key:')) continue;
      const attId = key.slice('avatar_key:'.length);
      const raw = secureStore.get(key);
      if (!raw) continue;
      try { out[attId] = JSON.parse(raw); } catch { /* skip corrupt */ }
    }
    return out;
  });

  // ── Bulk SecureStore access from the renderer ─────────────────────────────
  //
  // These three channels are a NAMED, closed set (electron/secure-store-policy.ts),
  // not a generic key/value API. They used to take arbitrary key names, which
  // meant a renderer running attacker code could read the Signal identity
  // private key, every prekey and every channel key in a single `get-many`
  // call — and overwrite or delete them just as easily.
  //
  // `installIpcSenderGuard()` does not help with this, and the two controls
  // must not be confused: the guard decides WHO may call a channel and now
  // covers every one of them by construction. This list decides WHAT may
  // come back. The renderer passes the guard by definition — it IS our
  // renderer — and is precisely the compromised party in this threat model.
  //
  // Unknown names are dropped silently rather than throwing: a caller asking
  // for a key it isn't allowed to see already handles "absent" (that's what a
  // fresh install looks like), and failing the whole batch would turn a
  // single bad name into a broken backup export.
  //
  // `secure:get-backup-keys` / `set-backup-keys` / `clear-backup-keys` (which
  // returned the cached BEK/KEK derived key material to the renderer) and
  // `secure:list-by-prefix` (which returned EVERY key under a caller-supplied
  // prefix — `''` dumped the entire keystore) were removed with these: all
  // four had zero call sites, no preload bridge and no type declaration, and
  // the renderer consumer the backup-keys comment named
  // (src/utils/backupKeys.ts) has never existed. Dead privileged surface is
  // worth deleting, not allowlisting.

  // Batch SecureStore replacement — used by the restore importer. Writes
  // all entries in one save() to minimize crash window between half-applied
  // states.
  ipcMain.handle('secure:replace-many', async (event, entries: Record<string, string>) => {
    if (!entries || typeof entries !== 'object') return false;
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(entries)) {
      if (typeof v === 'string' && isRendererSecureKey(k)) filtered[k] = v;
    }
    secureStore.setMany(filtered); // one vault write, never half-applied (P2-ELEC-10)
    await secureStore.whenDurable();
    // A backup restore writes minimizeToTray through here — bring the tray
    // icon in line now rather than at the next launch, so the restored
    // "close to tray" choice has its icon (and an OFF removes it).
    if ('minimizeToTray' in filtered) {
      updateTray(resolveBoolPref(filtered.minimizeToTray, DEFAULT_MINIMIZE_TO_TRAY));
    }
    return true;
  });

  ipcMain.handle('secure:get-many', async (event, keys: string[]) => {
    if (!Array.isArray(keys)) return {};
    const out: Record<string, string | null> = {};
    for (const k of filterRendererSecureKeys(keys)) {
      out[k] = secureStore.get(k);
    }
    return out;
  });

  // P2-ELEC-24: Explicit key deletion (vs. storing '') so callers don't leave
  // stale empty-string entries in the encrypted keystore.
  ipcMain.handle('secure:delete-many', async (event, keys: string[]) => {
    if (!Array.isArray(keys)) return false;
    // One vault write for the whole list, not one per key.
    secureStore.batch(() => {
      for (const k of filterRendererSecureKeys(keys)) {
        secureStore.delete(k);
      }
    });
    await secureStore.whenDurable();
    return true;
  });

  // On-disk GIF library helpers — enumerate, read, and write the per-file
  // encrypted blobs under `userData/cipherline-gifs/`. Backup includes them
  // as base64; restore writes them back so the GIF picker works offline.
  const gifDir = () => path.join(app.getPath('userData'), 'cipherline-gifs');
  // Sanitise a renderer-supplied gif id to a confined path. path.join alone does
  // NOT stop traversal (`../../x`); basename + char-strip + resolved-prefix assert do.
  const safeGifPath = (id: string): string => {
    const safe = path.basename(String(id)).replace(/[^a-zA-Z0-9._-]/g, '_');
    const resolved = path.resolve(gifDir(), `${safe}.enc`);
    if (!isPathInside(gifDir(), resolved)) throw new Error('Invalid gif id');
    return resolved;
  };
  ipcMain.handle('fs:list-gif-files', async () => {
    try {
      const files = await fs.promises.readdir(gifDir());
      return files.filter(f => f.endsWith('.enc')).map(f => f.replace(/\.enc$/, ''));
    } catch { return []; }
  });
  ipcMain.handle('fs:read-gif-file', async (event, id: string) => {
    return await fs.promises.readFile(safeGifPath(id));
  });
  ipcMain.handle('fs:write-gif-file', async (event, id: string, data: Uint8Array) => {
    await fs.promises.mkdir(gifDir(), { recursive: true });
    await fs.promises.writeFile(safeGifPath(id), Buffer.from(data));
  });

  // ── Custom notification sounds ──────────────────────────────────────────────
  // User-uploaded .wav/.mp3/.ogg sounds live under userData/custom-sounds/.
  // The renderer references them by absolute file:// path in notification prefs.
  const customSoundsDir = () => path.join(app.getPath('userData'), 'custom-sounds');
  ipcMain.handle('fs:upload-custom-sound', async (event, filename: string, data: Uint8Array) => {
    await fs.promises.mkdir(customSoundsDir(), { recursive: true });
    // Sanitise the filename: strip path separators, enforce an audio extension.
    const safe = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!/\.(wav|mp3|ogg)$/i.test(safe)) throw new Error('Only .wav/.mp3/.ogg sounds are allowed');
    const dest = path.join(customSoundsDir(), safe);
    await fs.promises.writeFile(dest, Buffer.from(data));
    // Return a file:// URL the renderer can feed straight into <Audio src>.
    return { name: safe, file: `file://${dest}` };
  });
  ipcMain.handle('fs:list-custom-sounds', async () => {
    try {
      const files = await fs.promises.readdir(customSoundsDir());
      return files
        .filter(f => /\.(wav|mp3|ogg)$/i.test(f))
        .map(f => ({ name: f, file: `file://${path.join(customSoundsDir(), f)}` }));
    } catch { return []; }
  });
  // Bytes of one custom sound, for the encrypted backup. Confined to the
  // custom-sounds dir exactly like delete below.
  ipcMain.handle('fs:read-custom-sound', async (event, fileUrl: string) => {
    if (typeof fileUrl !== 'string' || !fileUrl) throw new Error('Invalid sound path');
    const p = fileUrl.startsWith('file://') ? fileUrl.slice(7) : fileUrl;
    const resolved = path.resolve(p);
    if (!isPathInside(customSoundsDir(), resolved)) throw new Error('Invalid sound path');
    return await fs.promises.readFile(resolved);
  });
  ipcMain.handle('fs:delete-custom-sound', async (event, fileUrl: string) => {
    try {
      const p = fileUrl.startsWith('file://') ? fileUrl.slice(7) : fileUrl;
      // Only allow deletes within the custom-sounds dir.
      const resolved = path.resolve(p);
      if (!isPathInside(customSoundsDir(), resolved)) return { ok: false };
      await fs.promises.unlink(resolved);
      return { ok: true };
    } catch { return { ok: false }; }
  });

  // --- Local ciphertext-at-rest master key ----------------------------------
  // Used by renderer/IndexedDB attachment cache (and future localStorage
  // wrapping) to defend against same-machine malware reading cached bytes.
  // The master key itself is wrapped with Electron's safeStorage (DPAPI on
  // Windows, Keychain on macOS, libsecret/kwallet on Linux) so a simple
  // "read the file" attack yields ciphertext only. Returns null if safeStorage
  // is unavailable — renderer gracefully falls back to unwrapped storage in
  // that case (with a warning logged).
  // Resolve the OS-wrapped local master key with a *discriminated* status so
  // callers can tell the three cases apart:
  //   'ok'     — key available (first-run generation also lands here).
  //   'absent' — no keystore on this platform (e.g. headless Linux). Callers
  //              degrade to unencrypted at-rest (TAG_RAW) and keep working.
  //   'locked' — a key file exists but cannot be unlocked (decrypt threw, or an
  //              unexpected read error). The file is PRESERVED and NO new key is
  //              generated; callers must NOT overwrite the existing ciphertext —
  //              they show a recovery path instead. This is the load-bearing
  //              guarantee that protects a user's encrypted history after a
  //              keyring reset / machine move.
  // The renderer's encrypted key/value store now shares ONE device master key
  // with SecureStore (which holds the Signal identity, avatar & backup keys), so
  // a single user-held recovery key unlocks everything at rest.
  // Returns the STATUS only. It used to return the key alongside it, for
  // `secure:get-local-master-key-ex`; that channel is gone and nothing needs
  // the bytes to answer this question, so the key is no longer materialised
  // on this path at all.
  async function resolveLocalMasterKey(): Promise<{ status: 'ok' | 'absent' | 'locked' }> {
    await secureStore.initialize();
    if (secureStore.isLocked()) return { status: 'locked' };
    if (secureStore.getMasterKeyB64()) return { status: 'ok' };
    // Should not happen (initialize yields a key unless locked), but never
    // fabricate a key — report locked so callers don't overwrite the store.
    return { status: 'locked' };
  }

  // Whether the device master key is available — WITHOUT handing it over.
  // Callers that only need to know "can this device decrypt its own data"
  // (e.g. a screen deciding whether to offer the recovery-key card)
  // must use this, not the -ex channel below: there is no reason to move
  // 32 bytes of key material across the bridge to answer a yes/no question.
  ipcMain.handle('secure:get-local-master-key-status', async () => {
    try {
      const res = await resolveLocalMasterKey();
      return { status: res.status };
    } catch (e) {
      console.error('[safeStorage] resolveLocalMasterKey threw', e);
      return { status: 'locked' };
    }
  });

  // ── Encrypted key/value store: crypto happens HERE, not in the renderer ───
  //
  // `secure:get-local-master-key-ex` used to live here and handed the renderer
  // the raw device master key. It is gone. The renderer now ships ciphertext
  // up and plaintext back down, and the master key never crosses the bridge.
  // See electron/kv-crypto.ts for the full rationale, including an explicit
  // account of what this does and does not buy.
  //
  // Why this shape rather than moving the STORE into main: the records live in
  // the renderer's IndexedDB, which main cannot read. Relocating them would be
  // a data migration of every user's entire local vault, and a migration that
  // half-completes lands boot on StorageLockedScreen — which a user with a
  // working account reads as "this app lost all my data" and may respond to by
  // reinstalling. Moving only the crypto reaches the same security outcome with
  // the on-disk format and location byte-identical, so there is nothing to
  // migrate and a revert is a code-only change.
  //
  // Both handlers are bulk: hydrate sends one batch for the boot-blocking tier
  // and one per deferred batch, and each flush sends one batch. That keeps the
  // round-trip count proportional to flushes rather than to key count.
  const kvCrypto = new KvCrypto({
    status: () => (secureStore.isLocked() ? 'locked' : 'ok'),
    keyBytes: () => {
      const b64 = secureStore.getMasterKeyB64();
      return b64 ? Buffer.from(b64, 'base64') : null;
    },
  }, {
    // E-2: never act as a decryption oracle for the keystore's own entries
    // (same key, same AES-GCM shape). See KvCrypto.open.
    reservedIvs: () => secureStore.entryIvs(),
    // Authenticated home for the one-shot legacy TAG_RAW migration flag.
    rawMigrationFlags: { get: (k) => secureStore.get(k), set: (k, v) => secureStore.set(k, v) },
  });

  /** Decrypt stored records. Per-record soft failure; see KvCrypto.open. */
  ipcMain.handle('securekv:open', async (_event, records: unknown) => {
    await secureStore.initialize();
    if (!Array.isArray(records)) return [];
    // Validate at the boundary rather than trusting the renderer's shape —
    // a malformed entry must not take down hydrate for the whole store.
    const clean = records.flatMap((r: unknown) => {
      if (!r || typeof r !== 'object') return [];
      const { k, o, b } = r as { k?: unknown; o?: unknown; b?: unknown };
      if (typeof k !== 'string') return [];
      if (o !== null && typeof o !== 'string') return [];
      if (!(b instanceof Uint8Array)) return [];
      return [{ k, o: o as string | null, b }];
    });
    try {
      return kvCrypto.open(clean);
    } catch (e) {
      console.error('[securekv] open threw', e);
      // Reject rather than answering null for every record: null means "this
      // one record is unreadable, skip it", and a whole batch of them would let
      // the renderer report the account as loaded with its records missing.
      throw e;
    }
  });

  /** Encrypt values for storage. Returns b: null per record on failure so the
   *  renderer re-queues that key instead of dropping the write. */
  ipcMain.handle('securekv:seal', async (_event, records: unknown) => {
    await secureStore.initialize();
    if (!Array.isArray(records)) return [];
    const clean = records.flatMap((r: unknown) => {
      if (!r || typeof r !== 'object') return [];
      const { k, o, v } = r as { k?: unknown; o?: unknown; v?: unknown };
      if (typeof k !== 'string' || typeof v !== 'string') return [];
      if (o !== null && typeof o !== 'string') return [];
      return [{ k, o: o as string | null, v }];
    });
    try {
      return kvCrypto.seal(clean);
    } catch (e) {
      console.error('[securekv] seal threw', e);
      return clean.map(r => ({ k: r.k, b: null }));
    }
  });

  // The ONE key still handed to the renderer, and deliberately not the master
  // key: HKDF(master, "cl-blob-cache"), scoped to the attachment/avatar blob
  // cache. attachmentCache wraps whole blobs up to the 2 GiB paid cap, so
  // routing them through IPC would copy every byte across the bridge twice.
  // HKDF is one-way, so this opens the blob cache and nothing else — not the
  // key/value store, not the Signal identity, not a single backup container.
  ipcMain.handle('secure:get-blob-cache-key', async () => {
    await secureStore.initialize();
    const key = kvCrypto.deriveBlobCacheKey();
    if (!key) return { status: secureStore.isLocked() ? 'locked' : 'absent' };
    return { status: 'ok', keyB64: key.toString('base64') };
  });

  // Phase 7 / device sprawl: whether THIS session's secure-store.json was
  // corrupt and had to be moved aside (distinct from 'locked' — the master
  // key unwrapped fine, only the DATA envelope was unreadable). The renderer
  // boot gate uses this to show a blocking screen instead of silently
  // proceeding into an app that's about to mint a brand-new device identity.
  ipcMain.handle('secure:get-corruption-status', async () => {
    await secureStore.initialize();
    return secureStore.corruptionInfo();
  });

  // G8: is the master key protected by a real OS keystore? On Linux without a
  // recognised keyring, safeStorage falls back to `basic_text` — a key
  // hard-coded in Chromium — which the store used to treat as real wrapping.
  // Returns the classification plus whether the one-time notice is still due.
  // Read-only: registering / calling this writes nothing, so it is safe at
  // startup (and under CIPHERLINE_SMOKE_TEST the level is 'unknown' → no notice).
  const KEYPROT_ACK_KEY = 'keyprot_notice_ack';
  ipcMain.handle('secure:get-key-protection', async () => {
    await secureStore.initialize();
    const p = secureStore.keyProtection();
    // A locked store cannot read the ack; say nothing rather than nag.
    const acked = secureStore.status() === 'ok' ? secureStore.get(KEYPROT_ACK_KEY) : null;
    const showNotice = secureStore.status() === 'ok' && shouldShowKeyProtectionNotice(p, acked);
    return { level: p.level, reason: p.reason, backend: p.backend, platform: p.platform, showNotice };
  });
  // Only ever called from the notice's dismiss button (a user action, never at
  // boot). Records the CURRENT state's token, so a different weak state later
  // shows the notice again.
  ipcMain.handle('secure:ack-key-protection-notice', async () => {
    await secureStore.initialize();
    if (secureStore.status() !== 'ok') return false;
    secureStore.set(KEYPROT_ACK_KEY, keyProtectionNoticeToken(secureStore.keyProtection()));
    return true;
  });

  // Settings → Storage → "Where your data is kept" (docs/plans/desktop-storage-location.md).
  // The renderer never sends a path: folders come from this dialog, and a move
  // starts only with the one-time token its preflight returned. The copy itself
  // runs in the storage shell after a relaunch, with this process gone.
  {
    const storageBoot = getStorageBootState();
    registerStorageLocationIpc({
      handle: (channel, fn) => ipcMain.handle(channel, fn),
      bootstrapDir: storageBoot?.bootstrapDir ?? app.getPath('userData'),
      currentDir: app.getPath('userData'),
      relocatedStoreId: storageBoot?.decision.kind === 'relocated' ? storageBoot.decision.storeId : null,
      platform: process.platform,
      pickFolder: async () => {
        const opts: Electron.OpenDialogOptions = {
          title: 'Choose where to keep your Cipherline data',
          buttonLabel: 'Choose folder',
          properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
        };
        const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
        return res.canceled ? null : (res.filePaths[0] ?? null);
      },
      pickExistingFolder: async () => {
        const opts: Electron.OpenDialogOptions = {
          title: 'Find your Cipherline data folder',
          buttonLabel: 'Use this folder',
          properties: ['openDirectory', 'dontAddToRecent'],
        };
        const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
        return res.canceled ? null : (res.filePaths[0] ?? null);
      },
      keyProtection: () => secureStore.keyProtection().level,
      relaunch: () => {
        try { secureStore.flush(); } catch { /* before-quit flushes too */ }
        // app.quit(), not app.exit(): the normal quit path (before-quit flushes, a
        // downloaded update still installs) must run, like every other user-asked relaunch.
        app.relaunch(relaunchOptions(process.env, process.argv));
        app.quit();
      },
      send: (channel, payload) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
      },
    });
  }

  registerStoreSafetyIpc({
    handle: (channel, fn) => ipcMain.handle(channel, fn),
    safety: storeSafety,
    showFolder: (dir) => { void shell.openPath(dir); },
  });

  // "Import from Discord" (structure only): the user's own Discord BOT token is
  // kept in SecureStore and used from THIS process only (electron/discord-import/).
  // The renderer never receives it back, and Cipherline's servers never see it.
  registerDiscordImportIpc(ipcMain, { store: secureStore, onRunningChange: (running) => discordImportQuitGuard.setRunning(running) });

  // Link embeds (docs/plans/embeds.md, electron/media-embed/): YouTube's
  // title for the click-to-play facade, and inline video (direct links and
  // clip pages such as Medal) streamed through clmedia://. Every fetch goes
  // through the SSRF-guarded, cookie-less, referrer-less path; the protocol
  // serves only URLs registered through these validated IPC channels.
  const mediaRegistry = new MediaRegistry();
  protocol.handle(CLMEDIA_SCHEME, createClmediaHandler(mediaRegistry, {
    log: IS_PACKAGED ? undefined : (line) => console.log(line),
    // The renderer's own origin only (the same check as the IPC sender guard).
    allowOrigin: (origin) => isTrustedSenderUrl(`${origin}/`, DEV_SERVER_URL, CIPHERLINE_PROD_PORT),
  }));
  registerLinkEmbedIpc(ipcMain, { registry: mediaRegistry });
  // In-chat apps ("miniapps", docs/plans/apps/contract.md): clapp:// frames, signed-release cache, sealing, guards.
  installMiniapps({
    isPackaged: IS_PACKAGED,
    rendererOrigins: () => appOriginsFor(DEV_SERVER_URL, CIPHERLINE_PROD_PORT),
    allowedApiOrigins: ['https://api.cipherline.chat', 'https://api-staging.cipherline.chat', ...(IS_PACKAGED ? [] : ['http://localhost:3005', 'http://127.0.0.1:3005'])],
    crypto: { getChannelKey, signDigest: signIdentityDigest },
    inbox: {
      store: secureStore, durable: () => secureStore.whenDurable(),
      identityPub: getLocalIdentityPub, sign: signIdentityDigest, signedPrekeys: retainedSignedPrekeyPrivs,
    },
    // The release record and bundle files are fetched from this process; without the version header the API's VersionGuard
    // treats the request as an outdated client and answers 426, so every app showed "did not start".
    clientHeaders: () => {
      const h: Record<string, string> = { 'X-Cipherline-Version': app.getVersion() };
      if (ATTEST_SECRET) {
        const ts = Math.floor(Date.now() / 1000).toString();
        const sig = nodeCrypto.createHmac('sha256', ATTEST_SECRET).update(ts).digest('hex');
        h['X-Cipherline-Attest'] = Buffer.from(`${ts}:${sig}`, 'utf8').toString('base64');
      }
      return h;
    },
    log: IS_PACKAGED ? undefined : (line) => console.log(line),
  });
  // Sender-side link previews (docs/plans/embeds.md phase 3, electron/unfurl/):
  // the SENDER's device visits a link it is about to send and returns a draft
  // preview + image bytes; the renderer re-encodes and encrypts the image and
  // puts the preview inside the E2EE message. Same guarded fetch path (https,
  // SSRF-checked + pinned per hop, no cookies / referrer, size + time caps).
  // A page that publishes no picture gets a SNAPSHOT, taken on this (the
  // sender's) device in a locked-down offscreen window with a fresh in-memory
  // session, every request through a guarded loopback proxy (no LAN, no
  // loopback, https only, request / byte caps), one at a time; only for URLs
  // the unfurler just read as a real page without a picture (page-snapshot.ts).
  const pageSnapshotter = createPageSnapshotter({
    BrowserWindow,
    fromPartition: (partition, options) => session.fromPartition(partition, options),
    log: IS_PACKAGED ? undefined : (line) => console.log(line),
  });
  registerUnfurlIpc(ipcMain, { log: IS_PACKAGED ? undefined : (line) => console.log(line), snapshotter: pageSnapshotter });

  // Linux wallet prompt (keyring-prompt.ts). What the system wallet did when the
  // first safeStorage call asked it to open: enums and flags only, no key
  // material. On Windows / macOS (and basic_text) it is `not-applicable`.
  ipcMain.handle(KEYRING_STATUS_CHANNEL, async () => {
    await secureStore.initialize();
    // `watching`: the wallet watcher is running, so the screen can say Cipherline will reopen by itself.
    return { ...secureStore.keyringStatus(), watching: keyringWatcher?.active() === true };
  });
  // "Try again". Chromium caches a refused wallet for the life of the process
  // (measured: a second call five seconds later is still refused and shows no
  // new dialog), so the only retry is a clean relaunch, which asks the wallet
  // again at startup. Validated strictly and rate-limited; it only does
  // anything when the wallet really was refused.
  let lastKeyringRetryAt = 0;
  ipcMain.handle(KEYRING_ACTION_CHANNEL, async (_event, payload: unknown) => {
    const parsed = parseKeyringAction(payload);
    if (!parsed) { console.warn('[secure] keyring-action refused: malformed payload'); return false; }
    await secureStore.initialize();
    if (secureStore.keyringStatus().state !== 'denied') return false;
    const t = Date.now();
    if (t - lastKeyringRetryAt < KEYRING_RETRY_COOLDOWN_MS) return false;
    lastKeyringRetryAt = t;
    // Whatever the vault still owes the disk goes out first (the degraded,
    // recovery-key session may hold unsaved changes).
    try { secureStore.flush(); } catch { /* best effort: before-quit flushes too */ }
    // app.quit(), not app.exit(): every quit path but the four fatal ones must
    // emit `quit` so a downloaded update still installs (auto-update-flow.wiring.test.ts).
    app.relaunch(relaunchOptions(process.env, process.argv));
    app.quit();
    return true;
  });

  // ── Recovery-key flows ────────────────────────────────────────────────────
  // Reveal the device master key so the user can store it in a password
  // manager. Gated on a main-process confirmation: see recovery-key-gate.ts
  // for what that buys, why nothing the renderer can assert would do, and why
  // onboarding gets no carve-out. The decision logic lives there so it is
  // covered by tests; this wires it to the real keystore and the real dialog.
  // Single place the raw master-key bytes are read for a recovery-key
  // reveal (the gated Settings path below; the ungated signup path that used
  // to share it is gone) — so there is still exactly one literal call site here regardless
  // of how many reveal channels exist (recovery-key-gate.test.ts pins the
  // total count of raw reads in this file; sharing this closure is what
  // keeps adding a second reveal path from silently doubling it).
  const readMasterKeyB64 = () => secureStore.getMasterKeyB64();

  const revealRecoveryKeyGated = createRecoveryKeyGate({
    isLocked: () => secureStore.isLocked(),
    getMasterKeyB64: readMasterKeyB64,
    confirm: async () => {
      const opts: Electron.MessageBoxOptions = {
        type: 'warning',
        // Cancel is index 0 AND the default, so a stray Enter or a synthetic
        // key event dismisses rather than approves.
        buttons: ['Cancel', 'Show key'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: 'Show recovery key',
        message: 'Show your recovery key?',
        detail:
          "Your recovery key decrypts everything Cipherline keeps on this device — your message history, settings and this device's identity — and every backup it has written. It never changes, so anyone who gets a copy keeps that access.\n\n" +
          'Only continue if you just asked to see it. Cipherline will never ask you to share it with anyone.',
      };
      const { response } = mainWindow
        ? await dialog.showMessageBox(mainWindow, opts)
        : await dialog.showMessageBox(opts);
      return response === 1;
    },
  });

  ipcMain.handle('secure:reveal-recovery-key', async () => {
    await secureStore.initialize();
    return revealRecoveryKeyGated();
  });

  // There is deliberately NO ungated reveal any more. The signup wizard's
  // separate no-dialog "signup" reveal channel (2026-09-20) went with the
  // wizard's recovery-key step when onboarding round 6 removed that step
  // (2026-10-05): the key is shown only from Settings, through the gate
  // above. See the UPDATE notice at the top of electron/recovery-key-gate.ts.

  // E-3: "unlock with recovery key" and "start fresh" both replace the master
  // key, so they are only available while the keystore is actually unusable
  // (locked / corrupt — the two boot screens that offer them), a factory reset
  // needs a main-process confirmation, and a recovery key that cannot be
  // checked against an existing entry needs one too. See vault-reset-gate.ts.
  const vaultConfirm = async (kind: VaultConfirmKind): Promise<boolean> => {
    const opts: Electron.MessageBoxOptions = kind === 'factory-reset'
      ? {
          type: 'warning',
          // Cancel is index 0 AND the default, so a stray Enter or a
          // synthetic key event dismisses rather than approves.
          buttons: ['Cancel', 'Erase and start fresh'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
          title: 'Start fresh',
          message: 'Erase all Cipherline data on this device?',
          detail:
            "This deletes this device's identity keys, settings and local message history. It cannot be undone; " +
            'anything in an encrypted backup can be restored afterwards.\n\nOnly continue if you just chose "Start fresh".',
        }
      : {
          type: 'warning',
          buttons: ['Cancel', 'Use this key'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
          title: 'Use recovery key',
          message: 'Use the recovery key you entered?',
          detail:
            "There is nothing on this device to check the key against, so Cipherline cannot confirm it is yours. Everything this device saves from now on will be encrypted with it.\n\n" +
            'Only continue if you just entered your own recovery key. Cipherline will never ask you to paste a key someone sent you.',
        };
    const { response } = mainWindow
      ? await dialog.showMessageBox(mainWindow, opts)
      : await dialog.showMessageBox(opts);
    return response === 1;
  };
  const vaultGate = createVaultGate({
    status: () => secureStore.status(),
    isCorrupt: () => secureStore.corruptionInfo() !== null,
    isEmpty: () => secureStore.entryCount() === 0,
    confirm: vaultConfirm,
    // The channel replay ledger's files were sealed under the old key: drop them with the vault (security review R2).
    factoryReset: () => { secureStore.factoryReset(); resetChannelReplayForNewKey(); },
    recoverWithKey: (k) => secureStore.recoverWithKey(k),
    walletDenied: () => secureStore.keyringStatus().state === 'denied',
  });

  // Adopt a user-supplied recovery key on a locked device. Validates against an
  // existing encrypted entry and re-wraps it with this device's keystore.
  ipcMain.handle('secure:recover-with-key', async (event, keyB64: string) => {
    await secureStore.initialize();
    const res = await vaultGate.recoverWithKey(keyB64);
    if (!res.ok) {
      if (res.reason !== 'wrong-key') console.warn('[secure] recover-with-key refused:', res.reason);
      return false;
    }
    // recoverWithKey may write a canary into an empty vault.
    await secureStore.whenDurable();
    // Both recovery paths replace the master key underneath a live KvCrypto.
    // Its cache self-heals on a key-fingerprint change, but drop it explicitly
    // too: a stale per-account subkey here fails every read AND every write for
    // that account, silently, until the next launch.
    kvCrypto.resetSubkeyCache();
    return true;
  });

  // Destroy all local secrets and re-key ("start fresh"). The renderer wipes
  // its encrypted IndexedDB separately — and only when this returns true.
  ipcMain.handle('secure:factory-reset', async () => {
    await secureStore.initialize();
    const res = await vaultGate.factoryReset();
    if (!res.ok) {
      console.warn('[secure] factory reset refused:', res.reason);
      return false;
    }
    kvCrypto.resetSubkeyCache();
    return true;
  });

  ipcMain.handle('system:get-idle-time', () => {
    return powerMonitor.getSystemIdleTime(); // seconds of system-wide idle
  });

  // --- File-system & dialog IPC (for backup/restore) ---
  // Dialogs open a native OS picker, so paths crossing the boundary are user-chosen.
  //
  // MED-6: what the user consented to is THIS FILE, not the folder it happens
  // to live in. `dialog:save` used to add `path.dirname()` of the chosen path
  // to the PERSISTED `userPickedDirs`, and the old userData-or-picked-dir check prefix-matched
  // recursively — so saving one recovery-key .txt to ~/Documents permanently
  // handed the renderer fs:read-file, fs:read-dir and fs:unlink over that whole
  // tree, forever, across restarts. Saving to the home directory or a Desktop
  // was a total confinement bypass.
  //
  // `dialog:open` already draws exactly this distinction (openDirectory → a
  // directory grant; a picked file → that file only, session-scoped, in
  // `userPickedFiles`). These two now follow that precedent: a save admits the
  // one path, for writes, for this launch only. Nothing here needs to persist —
  // the consumers (e.g. a recovery-key .txt save) write
  // immediately after the dialog returns. Durable directory grants still come
  // from `dialog:open`'s openDirectory flow, which is what the backup folder
  // actually uses.
  const userPickedSaveFiles = new Set<string>();
  const admitSaveTarget = (filePath: string): void => {
    // Store the same shape the fs confinement check (rendererPath) computes, so a file that
    // does not exist yet (resolveReal falls back to realpath(dir) + basename)
    // still matches on the write that follows.
    userPickedSaveFiles.add(normalizePath(resolveReal(path.resolve(filePath))));
  };

  ipcMain.handle('dialog:save', async (event, opts: Electron.SaveDialogOptions) => {
    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, opts)
      : await dialog.showSaveDialog(opts);
    // Admit the file the user chose — not its parent directory.
    if (!result.canceled && result.filePath) admitSaveTarget(result.filePath);
    return result;
  });
  // Combined save-dialog + write handler.  The file path stays inside the main
  // process — the renderer only sends data, never a path — so the fs confinement check
  // is not needed for this call's own write.
  ipcMain.handle('fs:save-file-as', async (event, opts: Electron.SaveDialogOptions, data: Uint8Array) => {
    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, opts)
      : await dialog.showSaveDialog(opts);
    if (result.canceled || !result.filePath) return { canceled: true };
    await fs.promises.mkdir(path.dirname(result.filePath), { recursive: true });
    await fs.promises.writeFile(result.filePath, Buffer.from(data));
    const stat = await fs.promises.stat(result.filePath);
    // Admit the same single path in case the caller later re-writes it via
    // fs:write-file (overwrite / backup follow-up) — again, the file, not the
    // directory.
    admitSaveTarget(result.filePath);
    return { canceled: false, filePath: result.filePath, size: stat.size };
  });

  // L3 / E-1: folders the user picked in the native directory dialog persist
  // across launches so the backup folder keeps working. They used to persist in
  // a plaintext `userData/picked-dirs.json` — inside the directory renderer fs
  // channels could write, so renderer code could author its own grant list.
  // They now live in SecureStore under a key the renderer cannot name
  // (secure-store-policy.ts), and the ONLY writer is dialog:open below, i.e.
  // a folder a human chose in an OS dialog. The legacy file is imported once
  // and deleted; renderer channels can no longer reach the top level of
  // userData at all (fs-confinement.ts), so it cannot be planted again.
  const legacyPickedDirsFile = path.join(app.getPath('userData'), 'picked-dirs.json');
  const userPickedDirs = new Set<string>();
  let pickedDirsLoad: Promise<void> | null = null;
  function persistPickedDirs(): void {
    try {
      if (secureStore.status() !== 'ok') return;
      secureStore.set(PICKED_DIRS_STORE_KEY, JSON.stringify([...userPickedDirs]));
    } catch (e) { console.warn('[fs] could not persist picked folders', e); }
  }
  function ensurePickedDirsLoaded(): Promise<void> {
    if (!pickedDirsLoad) {
      pickedDirsLoad = (async () => {
        await secureStore.initialize();
        if (secureStore.status() !== 'ok') {
          // Locked: nothing to read yet. Try again after a recovery.
          pickedDirsLoad = null;
          return;
        }
        let raw: string | null = null;
        try { raw = secureStore.get(PICKED_DIRS_STORE_KEY); } catch { raw = null; }
        if (raw === null) {
          let legacy: string[] = [];
          try { legacy = parsePickedDirs(fs.readFileSync(legacyPickedDirsFile, 'utf8')); } catch { /* none */ }
          for (const d of legacy) userPickedDirs.add(path.resolve(d));
          persistPickedDirs();
        } else {
          for (const d of parsePickedDirs(raw)) userPickedDirs.add(path.resolve(d));
        }
        try { fs.unlinkSync(legacyPickedDirsFile); } catch { /* absent */ }
      })();
    }
    return pickedDirsLoad;
  }

  // Session-only allowlist for fs:encrypt-to-temp (attachment uploads pick
  // arbitrary files anywhere on disk, e.g. ~/Downloads/photo.jpg — outside
  // both userData and userPickedDirs, so those checks don't apply here).
  // Populated ONLY by the preload's fs:register-resolved-path message, which
  // itself only fires when webUtils.getPathForFile() resolves a real native
  // File handle from an actual OS file-input/drag-drop event (electron/
  // preload.ts _cacheFile). A compromised renderer can call the exposed
  // encryptFileToTemp(path) with any string, but it cannot forge an entry
  // into this set — it can only cause a real file to be resolved by
  // supplying a File backed by a genuine OS handle, and getPathForFile
  // returns '' for anything else (in-memory/clipboard/synthesized Files).
  // Deliberately not persisted — this is a per-launch, per-pick trust
  // window, not a durable grant like userPickedDirs.
  const resolvedFilePaths = new Set<string>();
  function normalizePath(p: string): string {
    return process.platform === 'win32' ? p.toLowerCase() : p;
  }
  ipcMain.on('fs:register-resolved-path', (event, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath) return;
    try {
      resolvedFilePaths.add(normalizePath(fs.realpathSync(path.resolve(filePath))));
    } catch { /* file may be gone/inaccessible by the time this arrives — ignore */ }
  });
  function assertResolvedFilePath(filePath: string): void {
    let resolved: string;
    try { resolved = fs.realpathSync(path.resolve(filePath)); }
    catch { throw new Error('File not found'); }
    if (!resolvedFilePaths.has(normalizePath(resolved))) {
      throw new Error('Refusing to encrypt a path that was not resolved from a genuine file picker/drop this session');
    }
  }

  // fs:register-dir: re-admit previously persisted dirs on startup (e.g. restore backup path).
  // Refusing paths not in the persisted set is the key security invariant.
  ipcMain.handle('fs:register-dir', async (_event, dirPath: string) => {
    if (typeof dirPath !== 'string' || !dirPath) return { ok: false };
    await ensurePickedDirsLoaded();
    const resolved = path.resolve(dirPath);
    if (!userPickedDirs.has(resolved)) return { ok: false };
    return { ok: true };
  });

  // Files (not directories) the user picked via dialog:open this session —
  // read-admitted for backup:stat / backup:read-range only.
  const userPickedFiles = new Set<string>();
  ipcMain.handle('dialog:open', async (_event, opts: Electron.OpenDialogOptions) => {
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    if (!result.canceled && opts?.properties?.includes('openDirectory')) {
      await ensurePickedDirsLoaded();
      result.filePaths.forEach(p => userPickedDirs.add(path.resolve(p)));
      persistPickedDirs();
    } else if (!result.canceled) {
      // A picked FILE admits exactly that file for backup:stat/read-range —
      // not its directory. "Restore from file" used to go through
      // fs:read-file, which rejected anything outside userData/userPickedDirs,
      // so restoring a backup from e.g. ~/Downloads failed with "Path outside
      // allowed root" unless that folder also happened to be the configured
      // backup folder. Session-only, like resolvedFilePaths.
      result.filePaths.forEach(p => userPickedFiles.add(normalizePath(path.resolve(p))));
    }
    return result;
  });

  // Open a URL in the system default browser.
  // L2: restricted to https and mailto only — http removed to prevent MITM downgrade.
  // E-11: launch the PARSED href, so what was validated is what is opened.
  ipcMain.handle('shell:open-external', (_event, url: string) => {
    const href = externalUrlToOpen(url);
    if (!href) return;
    shell.openExternal(href);
  });
  // PayPal's approval page in a window of ours (paypal-window.ts). The renderer only gets back
  // "approved" or "cancelled"; the server verifies the approval with PayPal.
  ipcMain.handle('paypal:approve', (event, url: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || !isTrustedSender(event) || !isPayPalStartUrl(url)) return 'cancelled';
    return approveAtPayPal(mainWindow, url);
  });
  // In-chat apps' "open a link, join a game" (contract §33): checked and, for games, rebuilt again here.
  const openAppLink = createAppLinkOpener({ openExternal: (u) => shell.openExternal(u), handlerName: (u) => app.getApplicationNameForProtocol(u) });
  ipcMain.handle('miniapps:open-link', (_event, url: unknown) => openAppLink(url));
  // CRIT-9: Confine all renderer-controlled fs operations to the app's userData
  // directory. Without this any path (e.g. ~/.ssh/id_ed25519) can be read or deleted.
  function resolveReal(p: string): string {
    // Resolve symlinks so a symlink into /etc (etc.) can't bypass the prefix check.
    // For a path that does not exist yet (a new file, or a new file in a
    // directory the write will create), realpath the deepest existing
    // ancestor and re-append the rest.
    let head = p;
    const tail: string[] = [];
    for (let i = 0; i < 64; i++) {
      try {
        const real = fs.realpathSync(head);
        return tail.length ? path.join(real, ...[...tail].reverse()) : real;
      } catch { /* not there yet — walk up */ }
      const parent = path.dirname(head);
      if (parent === head) break;
      tail.push(path.basename(head));
      head = parent;
    }
    return p;
  }

  /**
   * CRIT-9 / E-1: every renderer-named path goes through fs-confinement.ts,
   * which grants per OPERATION: the app's own scratch subdirectories of
   * userData (GIF library, backup staging) — never userData's top level,
   * where the keystore and main's control files live; `.enc` backup files in
   * a folder the user picked; and exactly the file named in an open/save
   * dialog this launch (MED-6: a save is write-only, an open is read-only).
   * Returns the resolved path, which is what the handler then operates on.
   */
  async function rendererPath(op: RendererFsOp, p: unknown): Promise<string> {
    await ensurePickedDirsLoaded();
    return assertRendererPath({
      userData: app.getPath('userData'),
      pickedDirs: userPickedDirs,
      pickedFiles: userPickedFiles,
      saveFiles: userPickedSaveFiles,
      platform: process.platform,
      resolveReal,
    }, op, p);
  }

  ipcMain.handle('fs:write-file', async (event, filePath: string, data: Uint8Array) => {
    const target = await rendererPath('write', filePath);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, Buffer.from(data));
    const stat = await fs.promises.stat(target);
    return { ok: true, size: stat.size };
  });
  ipcMain.handle('fs:read-file', async (event, filePath: string) => {
    const target = await rendererPath('read', filePath);
    const buf = await fs.promises.readFile(target);
    // Return an ArrayBuffer-compatible Uint8Array.
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  });
  ipcMain.handle('fs:read-dir', async (event, dirPath: string) => {
    return fs.promises.readdir(await rendererPath('list', dirPath));
  });
  ipcMain.handle('fs:unlink', async (event, filePath: string) => {
    await fs.promises.unlink(await rendererPath('unlink', filePath));
    return { ok: true };
  });

  // Dedicated backup writer. Filename is validated to be a safe .enc name (no
  // path separators); the directory must already be admitted via
  // userPickedDirs (populated by dialog:open's openDirectory flow — the only
  // way the renderer can obtain a `dir` value in the first place, per
  // BackupSection.tsx's showOpenDialog call). Previously this handler was
  // exempt from that allowlist and self-admitted whatever directory it was
  // given — a compromised renderer could point it at any existing directory
  // and permanently grant itself fs:read-file/fs:read-dir access there. No
  // production backups predate the allowlist, so there's no migration case
  // left to support.
  ipcMain.handle('fs:write-backup-file', async (event, dir: string, filename: string, data: Uint8Array) => {
    if (typeof dir !== 'string' || !dir) throw new Error('Invalid backup dir');
    if (typeof filename !== 'string' || !filename) throw new Error('Invalid backup filename');
    if (/[/\\]/.test(filename) || filename.includes('..') || !filename.endsWith('.enc')) {
      throw new Error('Invalid backup filename — must end in .enc with no path separators');
    }
    const resolvedDir = await rendererPath('backup-dir', dir);
    const stat = await fs.promises.stat(resolvedDir).catch(() => null);
    if (!stat?.isDirectory()) throw new Error(`Backup directory does not exist: ${dir}`);
    const fullPath = path.join(resolvedDir, filename);
    await fs.promises.writeFile(fullPath, Buffer.from(data));
    const written = await fs.promises.stat(fullPath);
    return { ok: true, path: fullPath, size: written.size };
  });

  // ── Streamed single-file backup writer + ranged reader ─────────────────────
  // The backup is one `.enc` file per destination (see src/utils/
  // backupContainer.ts). The renderer encrypts records and streams them here
  // so a multi-hundred-MB vault never has to be held in one buffer or cross
  // IPC in one message. Writes go to `<name>.partial` and are fsync'd, then
  // renamed over the final name on commit — atomic on every platform Node
  // supports (Windows included: rename replaces an existing file), so the
  // single copy can never be observed half-written.
  // Two modes: 'fresh' writes a new `.partial` and renames it over the final
  // name on commit; 'update' opens the EXISTING file read-write so the
  // renderer can append changed records and patch the index pointer — the
  // in-place incremental path (src/utils/backupContainer.ts). Writes are
  // positional (tracked `pos`) so an 'r+' handle never clobbers the front.
  const backupWriteSessions = new Map<string, {
    handle: fs.promises.FileHandle; tmpPath: string; finalPath: string; createdAt: number;
    mode: 'fresh' | 'update'; pos: number;
  }>();
  // A renderer that dies mid-backup leaves its session (and .partial) behind;
  // sweep anything older than 30 minutes whenever a new session starts.
  const reapBackupWriteSessions = (): void => {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [id, s] of backupWriteSessions) {
      if (s.createdAt >= cutoff) continue;
      backupWriteSessions.delete(id);
      s.handle.close().catch(() => {});
      if (s.mode === 'fresh') fs.promises.unlink(s.tmpPath).catch(() => {});
    }
  };
  const assertBackupFilename = (filename: string): void => {
    if (typeof filename !== 'string' || !filename) throw new Error('Invalid backup filename');
    if (/[/\\]/.test(filename) || filename.includes('..') || !filename.endsWith('.enc')) {
      throw new Error('Invalid backup filename — must end in .enc with no path separators');
    }
  };
  ipcMain.handle('backup:begin-write', async (event, dir: string, filename: string, mode: 'fresh' | 'update' = 'fresh') => {
    if (typeof dir !== 'string' || !dir) throw new Error('Invalid backup dir');
    if (mode !== 'fresh' && mode !== 'update') throw new Error('Invalid backup write mode');
    assertBackupFilename(filename);
    const resolvedDir = await rendererPath('backup-dir', dir);
    const stat = await fs.promises.stat(resolvedDir).catch(() => null);
    if (!stat?.isDirectory()) throw new Error(`Backup directory does not exist: ${dir}`);
    reapBackupWriteSessions();
    const finalPath = path.join(resolvedDir, filename);
    const sessionId = nodeCrypto.randomUUID();
    if (mode === 'update') {
      const handle = await fs.promises.open(finalPath, 'r+');
      const size = (await handle.stat()).size;
      backupWriteSessions.set(sessionId, { handle, tmpPath: finalPath, finalPath, createdAt: Date.now(), mode, pos: size });
      return { sessionId, size };
    }
    const tmpPath = `${finalPath}.partial`;
    // 'w' truncates a stale .partial left by a crashed run.
    const handle = await fs.promises.open(tmpPath, 'w', 0o600);
    backupWriteSessions.set(sessionId, { handle, tmpPath, finalPath, createdAt: Date.now(), mode, pos: 0 });
    return { sessionId, size: 0 };
  });
  const takeSession = (sessionId: string) => {
    const s = typeof sessionId === 'string' ? backupWriteSessions.get(sessionId) : undefined;
    if (!s) throw new Error('Unknown backup write session');
    return s;
  };
  ipcMain.handle('backup:append', async (event, sessionId: string, data: Uint8Array) => {
    const s = takeSession(sessionId);
    const buf = Buffer.from(data);
    await s.handle.write(buf, 0, buf.length, s.pos);
    s.pos += buf.length;
  });
  ipcMain.handle('backup:write-at', async (event, sessionId: string, offset: number, data: Uint8Array) => {
    const s = takeSession(sessionId);
    const buf = Buffer.from(data);
    if (!Number.isInteger(offset) || offset < 0 || offset + buf.length > s.pos) throw new Error('write-at outside written range');
    // Everything appended so far is durable before the pointer that makes it
    // live is patched — the ordering the in-place update's crash safety needs.
    await s.handle.sync();
    await s.handle.write(buf, 0, buf.length, offset);
  });
  ipcMain.handle('backup:commit', async (event, sessionId: string) => {
    const s = takeSession(sessionId);
    backupWriteSessions.delete(sessionId);
    try {
      await s.handle.sync();
    } finally {
      await s.handle.close();
    }
    if (s.mode === 'fresh') await fs.promises.rename(s.tmpPath, s.finalPath);
    const written = await fs.promises.stat(s.finalPath);
    return { path: s.finalPath, size: written.size };
  });
  ipcMain.handle('backup:abort', async (event, sessionId: string) => {
    const s = backupWriteSessions.get(sessionId);
    if (!s) return;
    backupWriteSessions.delete(sessionId);
    await s.handle.close().catch(() => {});
    // An aborted in-place update leaves an orphaned tail after the old
    // index; the file still opens at its previous generation, and the tail
    // is reclaimed by the next compaction. Only a fresh .partial is removed.
    if (s.mode === 'fresh') await fs.promises.unlink(s.tmpPath).catch(() => {});
  });
  // Restore reads: a `.enc` file in a picked directory (the configured backup
  // folder), the Drive staging copy, or a file the user just picked in the
  // OS dialog (userPickedFiles) — never anywhere else.
  const assertBackupReadable = (filePath: string): Promise<string> => rendererPath('backup-read', filePath);
  ipcMain.handle('backup:stat', async (event, filePath: string) => {
    const resolved = await assertBackupReadable(filePath);
    const st = await fs.promises.stat(resolved).catch(() => null);
    if (!st?.isFile()) return null;
    return { size: st.size, mtimeMs: st.mtimeMs };
  });
  ipcMain.handle('backup:read-range', async (event, filePath: string, offset: number, length: number) => {
    const resolved = await assertBackupReadable(filePath);
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || length > 256 * 1024 * 1024) {
      throw new Error('Invalid read range');
    }
    const handle = await fs.promises.open(resolved, 'r');
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buf, 0, length, offset);
      const out = buf.subarray(0, bytesRead);
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
    } finally {
      await handle.close();
    }
  });

  // Stream-encrypt a file from disk using AES-256-GCM (Node.js crypto).
  // Output format: [ciphertext chunks] [16-byte GCM auth tag] — IV is returned
  // separately as ivB64 and stored in the message content, matching the layout
  // that decryptBlob expects when called with a non-null ivB64.
  // Used for large files to avoid loading the entire plaintext + ciphertext
  // into the V8 heap (which causes NotReadableError at ~2 GB+) and to
  // bypass Electron's renderer sandbox for files the Blob API can't read.
  // Fires 'net:encrypt-progress' events so the renderer can show live feedback.
  ipcMain.handle('fs:encrypt-to-temp', async (event, filePath: string): Promise<{
    tempPath: string;
    keyB64: string;
    ivB64: string;
    encryptedSize: number;
  }> => {
    // HIGH: this used to read ANY renderer-supplied path with no confinement
    // at all — a compromised renderer could stream ~/.ssh/id_ed25519 (or the
    // wrapped master-key blob, cookie DBs, etc.) through here, and the
    // resulting cl-enc-* temp file would then pass net:stream-upload's
    // assertUploadableTempFile check (which only verifies the cl-enc- prefix
    // under the temp dir), exfiltrating it plus the encryption key. Confine
    // the source to paths the preload actually resolved from a real OS file
    // handle this session (see resolvedFilePaths above).
    assertResolvedFilePath(filePath);
    const key = nodeCrypto.randomBytes(32);
    const iv  = nodeCrypto.randomBytes(12);
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv);

    // Write to a temp file in the system temp directory.
    // Get file size once upfront so we can report fractional progress — BEFORE
    // opening the temp file, so a source that has vanished rejects here
    // instead of leaving an open, never-ended temp write stream behind.
    const { size: fileSize } = await fs.promises.stat(filePath);

    const tempName = `cl-enc-${nodeCrypto.randomBytes(8).toString('hex')}`;
    const tempPath = path.join(app.getPath('temp'), tempName);
    const writeStream = fs.createWriteStream(tempPath);
    let bytesRead = 0;

    // Stream through the cipher in 64 MB chunks with backpressure (P2-ELEC-11):
    // pause the read stream when the write buffer is full and resume on drain so
    // multi-GB files don't accumulate the entire ciphertext in heap.
    const readStream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 * 1024 });
    await new Promise<void>((resolve, reject) => {
      const cleanup = (err?: Error) => {
        readStream.destroy();
        writeStream.destroy();
        try { fs.unlinkSync(tempPath); } catch { /* already gone */ }
        reject(err ?? new Error('encrypt-to-temp aborted'));
      };
      readStream.on('data', (chunk: string | Buffer) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const ok = writeStream.write(cipher.update(buf));
        bytesRead += buf.length;
        if (!ok) readStream.pause();
        try { event.sender.send('net:encrypt-progress', { encrypted: bytesRead, total: fileSize }); }
        catch { /* renderer may have closed */ }
      });
      writeStream.on('drain', () => readStream.resume());
      readStream.on('end', () => {
        const finalChunk = cipher.final();
        if (finalChunk.length > 0) writeStream.write(finalChunk);
        writeStream.write(cipher.getAuthTag()); // 16-byte auth tag
        writeStream.end();
      });
      readStream.on('error', cleanup);
      writeStream.on('error', cleanup);
      writeStream.on('finish', resolve);
    });

    const stat = fs.statSync(tempPath);
    return {
      tempPath,
      keyB64: key.toString('base64'),
      ivB64:  iv.toString('base64'),
      encryptedSize: stat.size,
    };
  });

  // R1: only files THIS app produced under the OS temp dir (cl-enc-* from the
  // streaming-encrypt handlers) may be uploaded. Without this an XSS'd renderer could
  // stream ANY readable path (~/.ssh/id_ed25519, the wrapped master key, cookie DBs)
  // to a public PUT URL. realpath defeats symlink escape out of the temp dir.
  function assertUploadableTempFile(filePath: string): void {
    let resolved: string;
    try { resolved = fs.realpathSync(path.resolve(filePath)); }
    catch { throw new Error('Upload source not found'); }
    const tempReal = fs.realpathSync(path.resolve(app.getPath('temp')));
    const base = path.basename(resolved);
    if (isPathInside(tempReal, resolved) && base.startsWith('cl-enc-')) return;
    throw new Error('Refusing to upload a file outside the encryption temp area');
  }

  // Stream a local file to a presigned PUT URL via Node.js https/http.
  // Sends 'net:upload-progress' events to the renderer for progress display.
  // The temp file is NOT deleted here — caller is responsible for cleanup.
  ipcMain.handle('net:stream-upload', async (event, params: {
    url: string;
    filePath: string;
    contentType: string;
    size: number;
  }): Promise<void> => {
    if (!params || typeof params !== 'object') throw new Error('Invalid upload request');
    const { url, filePath, contentType, size } = params;
    if (typeof filePath !== 'string' || typeof contentType !== 'string' || contentType.length > 200
        || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
      throw new Error('Invalid upload request');
    }
    // R1: confine the upload source to our own encryption temp files.
    assertUploadableTempFile(filePath);
    // The declared size must be the file's real size (it is what the PUT's
    // Content-Length claims; a mismatch is a malformed or doctored request).
    if (fs.statSync(filePath).size !== size) throw new Error('Upload size does not match the file');

    // E-4: the destination is NOT renderer-chosen. Attachments go to the media
    // host the API's presigned URLs are signed against (upload-host-policy.ts);
    // anything else - including any other public host - is refused, so this
    // handler cannot be used as an exfiltration channel around the CSP.
    const isDev = !app.isPackaged && !!DEV_SERVER_URL;
    const verdict = checkUploadUrl(url, {
      allowDev: isDev,
      devHosts: isDev ? devUploadHosts(DEV_SERVER_URL, process.env.VITE_API_HOST) : [],
    });
    if (!verdict.ok) {
      console.warn(`[Upload] refused upload URL (${verdict.reason})`);
      throw new Error('Refusing to upload to a host that is not the Cipherline media host');
    }
    const parsed = verdict.url;
    const useHttps = parsed.protocol === 'https:';

    // In dev, presigned URLs resolve to the local Caddy dev server (private LAN IP
    // via the Windows hosts file). Two problems arise that don't exist in prod:
    //   1. assertPublicHttpUrl blocks the private IP (192.168.x.x is RFC1918).
    //   2. Node's https.request uses OpenSSL, which does NOT read the Windows cert
    //      store, so even if the Caddy root CA is imported in Windows Trusted Root,
    //      Node will reject the self-signed cert with "unable to get local issuer
    //      certificate". Only the Chromium renderer (net.fetch) uses the Windows store.
    // In production the presigned URL resolves to a real public IP (SSRF passes) and
    // Caddy uses a Let's Encrypt cert that OpenSSL trusts — no special handling needed.
    // Certificate verification is NEVER switched off, dev included. For (2) the
    // dev agent trusts Node's default roots PLUS the OS trust store (where the
    // Caddy local root is imported), see ./dev-upload-tls. The dev branch is
    // only taken in an unpackaged build with the dev server URL set:
    // `app.isPackaged` is derived from the executable, so no environment
    // variable can select it in a shipped install (and DEV_SERVER_URL is
    // already forced to undefined when packaged, MED-3).
    // Production always takes the SSRF-guarded branch with Node's default CAs.
    const uploadOpts: Parameters<typeof https.request>[1] & Parameters<typeof http.request>[1] = {
      method: 'PUT',
      headers: { 'Content-Type': contentType, 'Content-Length': size },
    };
    if (isDev) {
      if (useHttps) {
        uploadOpts.agent = new https.Agent({ ca: devUploadTrustedCas() });
      }
    } else {
      // SSRF guard: reject non-public targets; pin the IP to prevent DNS-rebind (R4).
      const target = await assertPublicHttpUrl(url);
      uploadOpts.lookup = pinnedLookup(target);
    }

    await new Promise<void>((resolve, reject) => {
      const onResponse = (res: http.IncomingMessage) => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`Upload failed: HTTP ${res.statusCode}`));
        } else {
          resolve();
        }
        res.resume(); // drain
      };

      const req = useHttps ? https.request(url, uploadOpts, onResponse) : http.request(url, uploadOpts, onResponse);
      req.on('error', reject);

      let uploaded = 0;
      const readStream = fs.createReadStream(filePath);
      readStream.on('data', (chunk: string | Buffer) => {
        const len = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
        uploaded += len;
        event.sender.send('net:upload-progress', { uploaded, total: size });
      });
      readStream.on('error', reject);
      readStream.pipe(req);
    });
  });

  // ── Chunk-based streaming encryption ───────────────────────────────────────
  // The renderer reads the source File in 16 MB slices (File.slice().arrayBuffer()),
  // which never stresses the V8 heap regardless of total file size. Each slice is
  // transferred here via IPC, encrypted with a persistent AES-256-GCM streaming
  // cipher, and written to a temp file.
  // Output format: [ciphertext] [16-byte GCM auth tag] — IV returned separately
  // as ivB64 and stored in the message content, matching decryptBlob's ivB64 path.
  // This replaces the old getPathForFile / encryptFileToTemp approach, which was
  // unreliable because File.path was removed in Electron 32.
  interface ChunkEncryptSession {
    key: Buffer;
    iv: Buffer;
    cipher: nodeCrypto.CipherGCM;
    writeStream: fs.WriteStream;
    tempPath: string;
    createdAt: number; // P2-ELEC-18: for stale-session sweep
  }
  const chunkEncryptSessions = new Map<string, ChunkEncryptSession>();

  // P2-ELEC-18: Reap stale sessions left open by a renderer crash (or abandon).
  // Called on render-process-gone and by a 30-minute periodic sweep.
  function reapChunkEncryptSessions(maxAgeMs = 30 * 60 * 1000): void {
    const cutoff = Date.now() - maxAgeMs;
    for (const [id, s] of chunkEncryptSessions) {
      if (s.createdAt < cutoff) {
        chunkEncryptSessions.delete(id);
        try { s.writeStream.destroy(); } catch { /* ignore */ }
        fs.promises.unlink(s.tempPath).catch(() => { /* best-effort */ });
        console.warn(`[Main] Reaped stale chunk-encrypt session ${id}`);
      }
    }
  }

  // Reap ALL sessions when the renderer dies mid-upload. mainWindow is
  // `BrowserWindow | null` and TS re-widens it after the awaits earlier in
  // this function, so it can't prove non-null here even though it always is
  // in practice at this point in createWindow's startup sequence.
  if (mainWindow) {
    mainWindow.webContents.on('render-process-gone', () => {
      for (const [id, s] of chunkEncryptSessions) {
        chunkEncryptSessions.delete(id);
        try { s.writeStream.destroy(); } catch { /* ignore */ }
        fs.promises.unlink(s.tempPath).catch(() => { /* best-effort */ });
      }
    });
  }

  // Periodic sweep for sessions abandoned without a crash (e.g. navigation).
  setInterval(() => reapChunkEncryptSessions(), 30 * 60 * 1000).unref();

  ipcMain.handle('crypto:chunk-encrypt-begin', async (): Promise<{ sessionId: string }> => {
    const key = nodeCrypto.randomBytes(32);
    const iv  = nodeCrypto.randomBytes(12);
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv);

    const tempName = `cl-enc-${nodeCrypto.randomBytes(8).toString('hex')}`;
    const tempPath = path.join(app.getPath('temp'), tempName);
    const writeStream = fs.createWriteStream(tempPath);
    // The write/end callbacks below already reject the IPC call on failure;
    // without a listener the same 'error' (e.g. the temp file cannot be
    // opened) would ALSO surface as a main-process uncaughtException.
    writeStream.on('error', (err: NodeJS.ErrnoException) => {
      console.warn(`[Main] chunk-encrypt temp file error (${err.code ?? 'error'})`);
    });

    const sessionId = nodeCrypto.randomBytes(16).toString('hex');
    chunkEncryptSessions.set(sessionId, { key, iv, cipher, writeStream, tempPath, createdAt: Date.now() });
    return { sessionId };
  });

  ipcMain.handle('crypto:chunk-encrypt-write', async (_event, sessionId: string, chunk: Uint8Array): Promise<void> => {
    const session = chunkEncryptSessions.get(sessionId);
    if (!session) throw new Error(`No chunk-encrypt session: ${sessionId}`);
    const encrypted = session.cipher.update(Buffer.from(chunk));
    await new Promise<void>((resolve, reject) => {
      session.writeStream.write(encrypted, (err) => err ? reject(err) : resolve());
    });
  });

  ipcMain.handle('crypto:chunk-encrypt-end', async (_event, sessionId: string): Promise<{
    tempPath: string;
    keyB64: string;
    ivB64: string;
    encryptedSize: number;
  }> => {
    const session = chunkEncryptSessions.get(sessionId);
    if (!session) throw new Error(`No chunk-encrypt session: ${sessionId}`);
    chunkEncryptSessions.delete(sessionId);

    // Finalise cipher, append auth tag, flush and close the write stream.
    await new Promise<void>((resolve, reject) => {
      // Already failed (its 'error' fired earlier): 'finish' will never come.
      if (session.writeStream.errored) { reject(session.writeStream.errored); return; }
      const finalBuf = session.cipher.final();
      const authTag  = session.cipher.getAuthTag();
      if (finalBuf.length > 0) session.writeStream.write(finalBuf);
      session.writeStream.write(authTag);
      session.writeStream.end();
      session.writeStream.once('finish', resolve);
      session.writeStream.once('error', reject);
    });

    const stat = await fs.promises.stat(session.tempPath);
    return {
      tempPath: session.tempPath,
      keyB64: session.key.toString('base64'),
      ivB64:  session.iv.toString('base64'),
      encryptedSize: stat.size,
    };
  });

  ipcMain.handle('crypto:chunk-encrypt-abort', async (_event, sessionId: string): Promise<void> => {
    const session = chunkEncryptSessions.get(sessionId);
    if (!session) return;
    chunkEncryptSessions.delete(sessionId);
    session.writeStream.destroy();
    await fs.promises.unlink(session.tempPath).catch(() => { /* best-effort cleanup */ });
  });

  // Return the Electron userData path so the renderer can construct paths for
  // local encrypted GIF storage (see gifStorage.ts).
  ipcMain.handle('app:get-user-data-path', () => app.getPath('userData'));

  // Machine hostname for device labels. Lives here (not the preload) because
  // the sandboxed preload can't load Node's `os` module.
  ipcMain.handle('app:get-device-name', () => {
    try { return os.hostname() || 'Desktop'; } catch { return 'Desktop'; }
  });

  // Fetch a remote URL from the main process so the renderer can retrieve
  // cross-origin images (e.g. hotlink-protected GIFs) without CORS errors.
  // Returns { b64: string, mimeType: string } — the caller converts to a Blob.
  const FETCH_IMAGE_TYPES = new Set([
    'image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp',
    'image/avif', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon',
  ]);
  const FETCH_MAX_BYTES = 25 * 1024 * 1024; // 25 MiB cap

  // R4: SSRF-hardened image fetch. Validates + PINS the resolved IP on every hop
  // (including redirects) so a renderer-supplied URL can't be DNS-rebound to a
  // private/loopback target between the check and the connect. Uses Node http/https
  // (not net.fetch) so the resolver can be pinned via `lookup`. Enforces the image
  // content-type allowlist + 25 MiB cap and refuses non-image bodies.
  async function fetchImagePinned(requestedUrl: string, redirectsLeft = 3): Promise<{ b64: string; mimeType: string }> {
    // E-4 (partial): https only and a bounded URL, on every hop — see net-guard.
    const rawUrl = assertRemoteImageUrlShape(requestedUrl);
    const target = await assertPublicHttpUrl(rawUrl);
    return await new Promise((resolve, reject) => {
      const req = https.request(rawUrl, {
        method: 'GET',
        lookup: pinnedLookup(target),
        timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'image/*,*/*;q=0.8',
          'Accept-Encoding': 'identity',
          'Referer': '',
        },
      }, (res) => {
        const status = res.statusCode || 0;
        // Follow a bounded number of redirects, re-validating + re-pinning each hop.
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume(); // drain
          if (redirectsLeft <= 0) { reject(new Error('Too many redirects')); return; }
          let next: string;
          try { next = new URL(res.headers.location, rawUrl).toString(); }
          catch { reject(new Error('Bad redirect location')); return; }
          fetchImagePinned(next, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) { res.resume(); reject(new Error(`HTTP ${status}`)); return; }
        const mimeType = (res.headers['content-type'] || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
        if (!FETCH_IMAGE_TYPES.has(mimeType)) { res.resume(); reject(new Error(`Refusing non-image content-type: ${mimeType}`)); return; }
        if (Number(res.headers['content-length'] || 0) > FETCH_MAX_BYTES) { res.resume(); reject(new Error('Remote image exceeds size cap')); return; }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (c: Buffer) => {
          total += c.length;
          if (total > FETCH_MAX_BYTES) { reject(new Error('Remote image exceeds size cap')); req.destroy(); return; }
          chunks.push(c);
        });
        res.on('end', () => resolve({ b64: Buffer.concat(chunks).toString('base64'), mimeType }));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('Request timed out')));
      req.end();
    });
  }

  ipcMain.handle('net:fetch-binary', async (event, url: string) => {
    return await fetchImagePinned(url);
  });

  // --- Global Shortcuts (call controls — work even when Cipherline is not focused) ---
  // The renderer sends a map of { accelerator: actionId }.  We unregister all
  // previous shortcuts and register the new ones.  When a shortcut fires we send
  // a 'global-shortcut-fired' event to the renderer which dispatches the action.
  //
  // Some shortcuts are registered only while they mean something (the
  // drawing-request approve/decline keys, armed only while a request is
  // waiting), so this now runs on every arm/disarm as well as on rebinds.
  let registeredGlobalShortcuts: string[] = [];
  // How global keys reach us on THIS session (global-shortcut-mode.ts). Linux
  // Wayland asks the desktop's GlobalShortcuts portal (never Electron's
  // globalShortcut, which silently does nothing there); X11, Windows and macOS
  // are exactly what they were. The portal answer is read once, asynchronously,
  // with a timeout, and only on a native Wayland session.
  const gsOzone = () => app.commandLine.getSwitchValue('ozone-platform');
  const gsBaseDecision = (portal: PortalProbeResult) => decideGlobalShortcutMode(process.platform, process.env, gsOzone(), portal);
  let gsPortalProbe: Promise<PortalProbeResult> | null = null;
  const gsPortal = (): Promise<PortalProbeResult> => (gsPortalProbe ??= probeGlobalShortcutsPortal());
  let waylandShortcuts: WaylandGlobalShortcuts | null = null;
  // Hold keys (push-to-talk / push-to-mute) on Wayland: their combos, and the last map the renderer synced,
  // so a change of either re-binds the whole portal session with both.
  const holdCombos: Partial<Record<HoldSlot, string>> = {};
  let lastWaylandSync: { map: Record<string, string>; rejected: string[] } | null = null;
  const sendHoldState = (slot: HoldSlot, down: boolean) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('hold-key:state', slot, down);
  };
  const holdPortalSpecs = (): { id: string; description: string; trigger: string }[] => HOLD_SLOTS.flatMap((slot) => {
    const combo = holdCombos[slot];
    const trigger = combo ? acceleratorToPortalTrigger(comboToAccelerator(combo)) : null;
    return trigger ? [{ id: slot, description: ACTION_DESCRIPTIONS[slot] ?? slot, trigger }] : [];
  });
  // Syncs await D-Bus on Wayland; serialize them so two quick syncs (arm, then
  // disarm a moment later) cannot interleave and leave the earlier map bound.
  let gsSyncChain: Promise<unknown> = Promise.resolve();
  const gsDesktop = sanitizeDesktopName(process.env.XDG_CURRENT_DESKTOP);

  const syncNativeGlobalShortcuts = (map: Record<string, string>, rejected: string[]): { failed: string[] } => {
    // Unregister all previously registered shortcuts
    for (const accel of registeredGlobalShortcuts) {
      try { globalShortcut.unregister(accel); } catch { /* best-effort; failure is non-fatal and intentionally ignored */ }
    }
    registeredGlobalShortcuts = [];
    // `register()` returning false = the combo is taken (another app grabbed it).
    // Report those action ids back so the renderer's focused-window tier covers them.
    // Entries the validator refused were never registered: failed too.
    const failedActionIds: string[] = [...rejected];
    for (const [accelerator, actionId] of Object.entries(map)) {
      try {
        const ok = globalShortcut.register(accelerator, () => {
          noteGlobalShortcutPress(actionId);
          mainWindow?.webContents.send('global-shortcut-fired', actionId);
        });
        if (ok) {
          registeredGlobalShortcuts.push(accelerator);
        } else {
          console.warn(`[GlobalShortcut] Failed to register: ${accelerator} → ${actionId}`);
          failedActionIds.push(actionId);
        }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
      } catch (err: any) {
        console.warn(`[GlobalShortcut] Error registering ${accelerator}:`, err.message);
        failedActionIds.push(actionId);
      }
    }
    console.log(`[GlobalShortcut] Registered ${registeredGlobalShortcuts.length} global shortcuts`);
    return { failed: failedActionIds };
  };

  const syncWaylandGlobalShortcuts = async (map: Record<string, string>, rejected: string[]): Promise<{ failed: string[]; status: GlobalShortcutStatus }> => {
    const decision = gsBaseDecision(await gsPortal());
    if (decision.mode !== 'portal') {
      return { failed: [...rejected, ...Object.values(map)], status: { ...decision, desktop: gsDesktop } };
    }
    ensureDesktopEntry(process.env.APPIMAGE || process.execPath);
    if (!waylandShortcuts) {
      waylandShortcuts = new WaylandGlobalShortcuts(
        () => dbusSessionBus(),
        (actionId) => {
          // Hold keys (push-to-talk / push-to-mute) are press+release: the press is the "down" half.
          if (isHoldSlot(actionId)) { sendHoldState(actionId, true); return; }
          noteGlobalShortcutPress(actionId); // the desktop delivered the key press, not renderer code
          mainWindow?.webContents.send('global-shortcut-fired', actionId);
        },
        undefined,
        (m) => console.warn(m),
        (actionId) => { if (isHoldSlot(actionId)) sendHoldState(actionId, false); },
      );
      void cleanupLegacyKdeComponent();
    }
    lastWaylandSync = { map, rejected };
    const { specs, skipped } = buildPortalShortcuts(map);
    // The hold keys ride in the same portal session (one BindShortcuts per session), so a change of either asks again.
    specs.push(...holdPortalSpecs());
    const setup = await waylandShortcuts.sync(specs);
    const status = withPortalResult({ ...statusAfterPortalSetup(decision, setup), desktop: gsDesktop }, setup, PORTAL_APP_ID);
    const failed = [...rejected, ...skipped, ...(setup.ok ? setup.denied : specs.map((x) => x.id))].filter((id) => !isHoldSlot(id));
    // The user changed a key and the desktop (KDE) kept the old one without asking: open the desktop's own
    // shortcut dialog so the change can take effect there. Never at startup (ignoredChanges is empty on the
    // first sync of a launch) and never twice for one change (a repeat sync returns ignoredChanges: []).
    if (setup.ok && (setup.ignoredChanges?.length ?? 0) > 0) {
      void waylandShortcuts.configure().then((opened) => console.log(`[GlobalShortcut] key changed but the desktop kept the old one; opened desktop shortcut settings: ${opened}`));
    }
    console.log(`[GlobalShortcut] Wayland portal: ${setup.ok ? `bound ${setup.granted.length}, not granted ${setup.denied.length}` : `not set up (${setup.reason})`}`);
    return { failed, status };
  };

  ipcMain.handle('keybinds:sync-global-shortcuts', async (_event, rawMap: unknown, rawPortalMap?: unknown) => {
    const result = await runGlobalShortcutSync(rawMap, rawPortalMap);
    lastGlobalShortcutSync = { status: result.status, map: result.map, failed: result.failed };
    return { failed: result.failed, status: result.status };
  });
  const runGlobalShortcutSync = async (rawMap: unknown, rawPortalMap?: unknown): Promise<{ failed: string[]; status: GlobalShortcutStatus; map: Record<string, string> }> => {
    // Validate BEFORE unregistering anything: a malformed payload is rejected
    // and leaves the current registrations exactly as they were.
    const validated = validateGlobalShortcutMap(rawMap);
    if (!validated.ok) {
      console.warn(`[GlobalShortcut] rejected sync payload: ${validated.reason}`);
      throw new Error('invalid global shortcut map');
    }
    const map = validated.map;
    // The Wayland portal binds the renderer's STABLE set (drawing-request pair
    // included, armed or not) so a draw request never changes the portal session
    // (= no desktop dialog mid-share; see wayland-global-shortcuts.ts). Same
    // validation; absent or malformed = the armed map, as before.
    const portalValidated = rawPortalMap === undefined ? null : validateGlobalShortcutMap(rawPortalMap);
    const portalMap = portalValidated && portalValidated.ok ? portalValidated : validated;
    // Native Wayland client: the portal path. Everything else: Electron's globalShortcut.
    if (!(process.platform === 'linux' && isNativeWaylandClient(process.env, gsOzone()))) {
      return { ...syncNativeGlobalShortcuts(map, validated.rejected), status: { ...gsBaseDecision('absent'), desktop: gsDesktop }, map };
    }
    const run = gsSyncChain.then(() => syncWaylandGlobalShortcuts(portalMap.map, portalMap.rejected));
    gsSyncChain = run.catch(() => undefined);
    try {
      return { ...(await run), map };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic; only the message is read
    } catch (err: any) {
      console.warn('[GlobalShortcut] Wayland sync failed:', err?.message ?? err);
      return { failed: [...portalMap.rejected, ...Object.values(portalMap.map)], status: { mode: 'unavailable', reason: 'wayland-portal-error', desktop: gsDesktop }, map };
    }
  };

  // Settings → Keybinds "Open desktop shortcut settings": a key the desktop remembers can only be changed
  // there (KDE ignores a later preferred_trigger). Wayland portal sessions only; false = not available.
  ipcMain.handle('keybinds:configure-desktop-shortcuts', async (event) => {
    if (!isTrustedSender(event)) return false;
    return (await waylandShortcuts?.configure()) ?? false;
  });

  // Clean up global shortcuts when the app quits
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    void waylandShortcuts?.dispose().catch(() => undefined);
  });

  // --- System-wide hold keys: push-to-talk and push-to-mute (work while Cipherline is unfocused) ---
  // They are HOLDS, so they need key-up as well as key-down; Electron's globalShortcut only reports presses
  // (and cannot take a bare modifier such as Alt). The renderer says which combo (the same string as its voice
  // setting); main finds out whether it is held (electron/global-ptt.ts): Windows and Linux X11 through the
  // native addon, native Wayland through the GlobalShortcuts portal's Activated / Deactivated. Nothing is
  // intercepted: the key still reaches whatever app has focus.
  const portalSetHold = async (slot: HoldSlot, combo: string | null): Promise<GlobalPttResult> => {
    if (combo === null) delete holdCombos[slot];
    else {
      if (!acceleratorToPortalTrigger(comboToAccelerator(combo))) return { ok: false, reason: 'bad-key' }; // e.g. a bare modifier
      holdCombos[slot] = combo;
    }
    const base = lastWaylandSync ?? { map: {}, rejected: [] };
    const run = gsSyncChain.then(() => syncWaylandGlobalShortcuts(base.map, base.rejected));
    gsSyncChain = run.catch(() => undefined);
    const res = await run;
    if (combo === null) return { ok: true, watching: false };
    // `watching` only when the desktop really bound it: otherwise a release in another window would never arrive.
    return res.status.mode === 'portal' && (res.status.portal?.bound.includes(slot) ?? false)
      ? { ok: true, watching: true }
      : { ok: false, reason: 'unsupported' };
  };
  const holdBackend = () => holdKeyBackend(process.platform, process.env, process.platform === 'linux' && isNativeWaylandClient(process.env, gsOzone()));
  const globalHold = new GlobalHoldKeyWatcher(
    () => audioCaptureAddon,
    holdBackend,
    (slot, down) => sendHoldState(slot, down),
    portalSetHold,
  );
  // Windows: a game running elevated ("as administrator") while we are not hides the key state from the poll
  // (UIPI). Watched only while a native hold watch runs; the renderer shows a one-line hint on a change.
  const holdElevation = new ForegroundElevationMonitor(
    () => audioCaptureAddon?.getForegroundElevation?.(),
    (blocked) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('hold-key:elevation', blocked); },
  );
  const syncHoldElevation = () => holdElevation.setRunning(
    process.platform === 'win32' && globalHold.watchingNatively && typeof audioCaptureAddon?.getForegroundElevation === 'function',
  );
  ipcMain.handle('hold-key:set', async (event, slot: unknown, combo: unknown) => {
    if (!isTrustedSender(event)) return { ok: false, reason: 'failed' };
    if (!isHoldSlot(slot)) return { ok: false, reason: 'bad-key' };
    const r = await globalHold.setKey(slot, combo);
    syncHoldElevation();
    return r;
  });
  // Dry run for Settings / Keybinds: would this key work while another app has focus here? Starts nothing.
  ipcMain.handle('hold-key:check', (event, combo: unknown) => {
    if (!isTrustedSender(event)) return null;
    return holdKeySupport(combo, holdBackend(), typeof audioCaptureAddon?.watchKeys === 'function');
  });
  // For the problem report: backend, what each live watch did, and the elevated-foreground state. No key text.
  ipcMain.handle('hold-key:diagnostics', (event) => {
    if (!isTrustedSender(event)) return null;
    const backend = holdBackend();
    const results = globalHold.results();
    const live: Partial<Record<HoldSlot, ReturnType<typeof supportFromResult>>> = {};
    for (const s of HOLD_SLOTS) { const r = results[s]; if (r) live[s] = supportFromResult(r, backend); }
    return {
      backend: backendName(backend),
      nativeWatcher: typeof audioCaptureAddon?.watchKeys === 'function',
      elevationCheck: typeof audioCaptureAddon?.getForegroundElevation === 'function',
      foregroundBlocked: holdElevation.isBlocked,
      adminGame: holdElevation.lastGame,
      live,
    };
  });
  app.on('will-quit', () => { globalHold.stop(); holdElevation.setRunning(false); });

  // --- Screen Lock: notify the renderer when the OS locks/sleeps ---
  // 'lock-screen' fires on Windows + macOS only; 'suspend' fires everywhere
  // but only on actual sleep/hibernate — it does NOT fire when a Linux
  // session is locked while the machine stays awake (Meta+L, idle lock,
  // etc.), which is the common case. watchLinuxScreenLock covers that via
  // the freedesktop ScreenSaver D-Bus signal instead (see its own doc
  // comment). Push-only — no renderer input involved, so no isTrustedSender
  // check needed (nothing privileged is being granted).
  const notifyOsLock = () => mainWindow?.webContents.send('os-lock-screen');
  powerMonitor.on('lock-screen', notifyOsLock);
  powerMonitor.on('suspend', notifyOsLock);
  // Continuity (cross-device attention routing): the SAME four power signals,
  // forwarded one-for-one on their own channel so the renderer can keep lock
  // and suspend as independent facts (utils/attentionState.ts
  // reduceSessionPowerState). `os-lock-screen` above merges lock+suspend and
  // `os-resume` below merges resume+unlock, so neither can say "still locked
  // after the lid reopened" — which matters because a locked PC must report
  // not-in-use immediately and keep doing so until the matching unlock. Linux
  // has no 'lock-screen'/'unlock-screen' events, so the screensaver D-Bus
  // signal supplies both edges there. Push-only, no renderer input, so no
  // isTrustedSender check (nothing privileged is granted).
  const notifyOsPowerSignal = (signal: 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume') =>
    mainWindow?.webContents.send('os-power-signal', signal);
  powerMonitor.on('lock-screen', () => notifyOsPowerSignal('lock-screen'));
  powerMonitor.on('unlock-screen', () => notifyOsPowerSignal('unlock-screen'));
  powerMonitor.on('suspend', () => notifyOsPowerSignal('suspend'));
  powerMonitor.on('resume', () => notifyOsPowerSignal('resume'));
  const stopWatchingLinuxScreenLock = watchLinuxScreenLock(
    () => { notifyOsLock(); notifyOsPowerSignal('lock-screen'); },
    () => notifyOsPowerSignal('unlock-screen'),
  );
  app.on('will-quit', () => stopWatchingLinuxScreenLock());

  // --- Wake: tell the renderer to force a fresh WebSocket connection ---
  // 'resume' is the suspend/hibernate counterpart above; 'unlock-screen' also
  // fires on Windows/macOS when the screen unlocks WITHOUT a suspend (the
  // common case for a laptop that was only screen-locked, not asleep) — both
  // are real "we may have missed traffic" moments. This is the fix for the
  // long-standing "app is stale after sleep" bug: a WebSocket left OPEN
  // across a sleep is a zombie (the OS drops the TCP connection silently, but
  // the JS-visible readyState never changes), so nothing else in the app
  // would otherwise notice until the next scheduled heartbeat proves it dead.
  // Firing forceReconnect eagerly here just makes recovery instant instead of
  // waiting out that watchdog. Push-only, same no-isTrustedSender reasoning
  // as notifyOsLock above.
  const notifyOsResume = () => mainWindow?.webContents.send('os-resume');
  powerMonitor.on('resume', notifyOsResume);
  powerMonitor.on('unlock-screen', notifyOsResume);

  // Second, higher-level wake signal on the SAME events, for a different
  // consumer: Dashboard.tsx's rehydrateAll() (repairs conversations/friends/
  // servers state, and — Phase M, reliability audit — backstops a call that
  // ended while the device was asleep with no socket to hear about it).
  // notifyOsResume above already forces useRealtime's WS reconnect; this is
  // deliberately a second, differently-named dispatch rather than folding
  // into that one, since the two consumers were built independently and
  // react to genuinely different concerns (socket liveness vs. app-data
  // staleness) — see Dashboard.tsx's onAppResumed effect.
  const notifyAppResumed = () => mainWindow?.webContents.send('app:resumed');
  powerMonitor.on('resume', notifyAppResumed);
  powerMonitor.on('unlock-screen', notifyAppResumed);

  // Coalesced power picture (power-events.ts): pauses the freeze monitor and
  // the game scan across sleep, flushes written-behind vault changes before
  // it, staggers the main process's own post-wake work, and sends the
  // renderer ONE `power:resumed` per wake. Every signal is also a row in the
  // Performance log.
  const POWER_SIGNALS: PowerSignal[] = ['suspend', 'resume', 'lock-screen', 'unlock-screen', 'on-ac', 'on-battery'];
  for (const sig of POWER_SIGNALS) {
    powerMonitor.on(sig as Parameters<typeof powerMonitor.on>[0], () => {
      freezeMonitor.event(`power:${sig}`);
      power.handle(sig);
    });
  }
  try { power.handle(powerMonitor.isOnBatteryPower() ? 'on-battery' : 'on-ac'); } catch { /* unsupported */ }
  app.on('will-quit', () => power.dispose());

  // --- Screenshare IPC Handlers ---
  // EVERY desktopCapturer.getSources() in this process goes through this one
  // gate: one call at a time, identical waiting/running calls shared, and
  // each call's queue wait + run time in the Performance log (so a slow or
  // stuck enumeration is visible in a diagnostics report). See
  // ./desktop-sources.ts for why stacked calls were dangerous on Windows.
  //
  // WHERE it runs is PICKER_ENUMERATION: with DXGI enabled in this process
  // (Automatic on a 24H2+ desktop, the "DXGI" setting, pre-24H2 Windows) the
  // list comes from the helper process (./sources-helper.ts, DXGI disabled
  // there) and this process never calls desktopCapturer at all — there is no
  // in-process fallback, because that fallback IS the freeze. Either way the
  // result is the same ListedSource shape, previews already JPEG-encoded.
  const sourcesHelper = PICKER_ENUMERATION === 'helper'
    ? createSourcesHelperClient({
      launch: () => launchSourcesHelper({
        command: process.execPath,
        // Packaged: the exe IS the app. Unpackaged (`electron .`): name the app dir.
        args: IS_PACKAGED ? [SOURCES_HELPER_FLAG] : [app.getAppPath(), SOURCES_HELPER_FLAG],
        connectTimeoutMs: 15_000,
      }),
      onEvent: (e) => {
        switch (e.type) {
          case 'ready':
            freezeMonitor.event('capture:sources-helper', e.ms, `ready pid=${e.pid} disable=${e.disabledFeatures || '-'}`);
            // It works on this machine: Automatic may use DXGI again next launch.
            try { fs.rmSync(SOURCES_HELPER_FAILURE_PATH, { force: true }); } catch { /* best effort */ }
            break;
          case 'start-failed':
            freezeMonitor.event('capture:sources-helper', 0, `start failed (${e.failures}): ${e.reason}`);
            break;
          case 'unavailable':
            // Next launch: Automatic falls back to WGC (no DXGI anywhere).
            try {
              fs.writeFileSync(SOURCES_HELPER_FAILURE_PATH,
                serializeSourcesHelperFailure({ version: app.getVersion(), reason: e.reason, at: Date.now() }));
            } catch { /* best effort */ }
            freezeMonitor.event('capture:sources-helper', 0, `unavailable: ${e.reason}`);
            break;
          case 'exit':
            freezeMonitor.event('capture:sources-helper', 0, `exit ${e.code ?? e.signal}`);
            break;
          case 'request-timeout':
            freezeMonitor.event('capture:sources-helper', 0, `request ${e.id} timed out; restarting`);
            break;
          case 'dropped':
            freezeMonitor.event('capture:sources-helper', 0, `request ${e.id}: ${e.count} malformed source(s) dropped`);
            break;
          default:
            break;
        }
      },
    })
    : null;
  if (sourcesHelper) app.on('will-quit', () => sourcesHelper.dispose());
  const listSourcesInProcess = async (req: { types: Array<'window' | 'screen'>; thumbnailSize: { width: number; height: number } }): Promise<ListedSource[]> => {
    const wantThumbs = req.thumbnailSize.width > 0 && req.thumbnailSize.height > 0;
    const raw = await desktopCapturer.getSources(req);
    return raw.map(s => ({
      id: s.id,
      name: s.name,
      display_id: s.display_id ?? '',
      // JPEG on main — see the measurements in 'desktop-capturer-get-sources'.
      thumbnailDataUrl: wantThumbs ? thumbnailJpegDataUrl(s.thumbnail) : '',
    }));
  };
  const desktopSources = createDesktopSourcesBroker<ListedSource>({
    getSources: (req) => (sourcesHelper ? sourcesHelper.getSources(req) : listSourcesInProcess(req)),
    timeoutMs: DESKTOP_SOURCES_TIMEOUT_MS,
    onTiming: (t) => {
      freezeMonitor.event('capture:get-sources', t.runMs,
        `${t.key} n=${t.count} queued=${t.queuedMs}ms shared=${t.sharers} via=${PICKER_ENUMERATION}${t.ok ? '' : ' FAILED'}`);
    },
  });
  let cachedDesktopSources: ListedSource[] = [];
  // How many portal captures main has answered: each is handed Chromium a NEW id (portal-source.ts
  // portalCaptureVideo), or a second capture would attach to the running one and never ask the desktop.
  let portalCaptureSeq = 0;
  // The pick each portal placeholder resolved to (portal-pick.ts): on a desktop whose portal re-opens a listed
  // source with no dialog, a share captures with the id it LISTED, so its restarts are silent and exact.
  const portalPicks = createPortalPicks();
  // PIDs the native audio addon may capture: populated only when
  // audio:get-pid-from-source-id resolves a sourceId that was actually in
  // cachedDesktopSources (i.e. offered by the screen-share picker this
  // session). Without this, audio:start-window-capture took a bare `pid`
  // from the renderer with no link back to anything the user picked — any
  // JS running in the renderer could request another process's audio by PID.
  const capturedApprovedPids = new Set<number>();

  ipcMain.handle('desktop-capturer-get-sources', async (
    event,
    types?: Array<'window' | 'screen'>,
    opts?: { thumbnails?: boolean },
  ) => {
    // (Off the portal - the guard above - these two paragraphs describe the old Wayland listing; they
    // stay for the record: it is why a listing is never made there any more.)
    // types lets the picker ask for JUST 'window' up front. On Wayland,
    // requesting 'screen' at all is what makes Chromium's PipeWire capturer
    // invoke the xdg-desktop-portal ScreenCast chooser — that's the native
    // "Chrome-looking" dialog users see, and it fires the INSTANT this call
    // includes 'screen', before the user has even picked a tab in our own
    // modal. Deferring it until the Screen tab is actually opened means
    // window sharing (the common case) never triggers it at all, and screen
    // sharing gets it as a single expected consent step instead of stacked
    // on top of our own picker. See ScreenSharePickerModal.tsx.
    // Renderer input: keep only the two real types (never coerce anything
    // else into a request).
    // Through the Wayland portal a listing IS the desktop's chooser, and the capture that follows
    // opens it AGAIN (measured, Electron 43.8.1: list + capture = 2 ScreenCast.Start, a capture
    // alone = 1). So nothing lists there: the picker hands the share a placeholder and the
    // capture's own chooser is the one and only (electron/portal-source.ts). A stray caller gets
    // an empty list, never a dialog.
    if (captureViaPortal()) {
      console.log('[IPC] Not listing desktop sources through the portal (the capture asks the desktop once)');
      return [];
    }
    const validTypes = Array.isArray(types)
      ? types.filter((t): t is 'window' | 'screen' => t === 'window' || t === 'screen')
      : [];
    const requestedTypes: Array<'window' | 'screen'> = validTypes.length > 0 ? validTypes : ['window', 'screen'];
    console.log(`[IPC] Fetching desktop sources (types=${requestedTypes.join(',')})...`);
    try {
      // macOS: Screen Recording is a per-app TCC permission, and this call is
      // BOTH the prompt and the gate. Since electron/electron#43080 (present
      // on the 43-x-y branch we build against) getSources() runs Chromium's
      // ui::TryPromptUserForScreenCapture() — CGRequestScreenCaptureAccess() —
      // first and REJECTS with "Failed to get sources." when that returns
      // false, instead of hanging (the pre-#43080 ScreenCaptureKit bug) or
      // returning a degraded list. So on macOS an ungranted permission
      // surfaces here as a rejected promise, which the renderer pairs with
      // 'screen-capture:get-access-status' below to explain rather than render
      // as a bare "No windows found".
      //
      // Nothing is (or can be) *requested* separately: Electron's
      // askForMediaAccess covers only 'microphone' and 'camera'. This code
      // previously called `systemPreferences.askForScreenCaptureAccess()`
      // behind a `typeof … === 'function'` guard — that API has never existed,
      // so the guard was never true and the whole block was a permanent no-op.
      // It is deleted rather than replaced, because the getSources() call
      // below already IS the only prompt trigger available.
      //
      // Note the one-shot-per-process rule: once CGRequestScreenCaptureAccess
      // has returned false it keeps returning false for this process's whole
      // lifetime, even after the user grants the permission — hence the
      // renderer's "quit and reopen" guidance.
      // Thumbnails are opt-OUT: the picker renders them, but callers that only
      // need id+name (the quick-screenshare keybind, which name-matches a game
      // window and never shows a grid) can pass { thumbnails: false } and skip
      // both the per-source capture and the toDataURL() PNG encode.
      //
      // Measured on Electron 43.2.0 / Linux x64 under Xvfb, ONE screen source:
      // getSources({types:['screen']}) costs ~16ms with a 0x0 thumbnailSize and
      // ~125-220ms with a 400x400 one, plus a further ~13-17ms per source in
      // toDataURL(). So the thumbnail is roughly an order of magnitude more
      // expensive than the enumeration it rides along with, and it scales with
      // the number of sources. Those absolute figures are Linux ones and the
      // shipping client is Windows — treat the ratio as the transferable part,
      // not the milliseconds.
      const wantThumbs = opts?.thumbnails !== false;
      // A bounding box (aspect is kept): 320x200. The picker draws these in a
      // 112 px tall box (object-contain) at ~190-280 px wide, so a 16:9 screen
      // comes back 320x180 — sharp at 1.25x DPR — and a portrait monitor
      // 113x200. Smaller than the old 360x360 box (360x203 for 16:9; 203x360
      // portrait) for less scale, JPEG encode (main thread) and IPC per
      // source. The picker asks for names first ({thumbnails:false}) and these
      // second, so the grid appears before any of this is paid.
      const thumbnailSize = wantThumbs
        ? { width: 320, height: 200 }
        : { width: 0, height: 0 };
      const sources = await desktopSources.request({ types: requestedTypes, thumbnailSize });
      console.log(`[IPC] Found ${sources.length} sources (thumbnails=${wantThumbs}).`);
      // Deliberately REPLACE rather than merge. This list is not just a latency
      // cache: it is the admission list that gates per-process audio capture
      // (audio:get-pid-from-source-id) and the annotation overlay, so it must
      // stay narrowed to what the user was most recently actually offered.
      cachedDesktopSources = sources; // cache for resolve step
      return sources.map(source => ({
        id: source.id,
        name: source.name,
        // Encoded where the list was made (listSourcesInProcess, or the
        // helper process). '' when thumbnails were not asked for: callers
        // that opted out already ignore this field.
        //
        // JPEG, not toDataURL()'s PNG: in-process this encode runs on the
        // MAIN process, once per source, while the picker waits. Measured on Electron 43 /
        // Linux (400x225 screen thumbnail, same box as the figures above):
        // PNG 5.5–25 ms per image vs JPEG q85 0.8–3.2 ms (~7x), and the data
        // URL shrinks 81 KB -> 33 KB, which is also less IPC and less decode in
        // the renderer. A Windows desktop offers dozens of window sources, so
        // that is the difference between the picker blocking main for a few
        // hundred ms and a few tens. q85 is visually lossless at thumbnail size.
        thumbnailDataUrl: wantThumbs ? source.thumbnailDataUrl : ''
      }));
    } catch (err) {
      console.error('[IPC] Failed to fetch sources:', err);
      throw err;
    }
  });

  // ── macOS Screen Recording (TCC) status ───────────────────────────────────
  // Read-only probe the picker uses to tell "you have nothing open to share"
  // apart from "macOS is hiding everything because Screen Recording is off".
  // Returns exactly Electron's documented getMediaAccessStatus strings
  // ('not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'), or
  // 'not-applicable' off macOS where no such permission exists — Windows and
  // Linux keep their existing empty-state behaviour untouched.
  // Mirrored in src/utils/screenCapturePermission.ts (ScreenCaptureAccess).
  ipcMain.handle('screen-capture:get-access-status', () => {
    if (process.platform !== 'darwin') return 'not-applicable';
    try {
      return systemPreferences.getMediaAccessStatus('screen');
    } catch (err) {
      console.warn('[IPC] Screen capture status probe failed:', err);
      return 'unknown';
    }
  });

  // Deep-link System Settings → Privacy & Security → Screen Recording. The URL
  // is a hardcoded constant and the handler takes NO argument: the generic
  // 'shell:open-external' handler only permits https:/mailto:, and this must
  // not become a renderer-controlled way to launch arbitrary URL schemes.
  ipcMain.handle('screen-capture:open-privacy-settings', () => {
    if (process.platform !== 'darwin') return false;
    try {
      void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
      return true;
    } catch (err) {
      console.warn('[IPC] Failed to open Screen Recording settings:', err);
      return false;
    }
  });

  // Camera / microphone equivalents of the two handlers above. macOS asks only
  // once; after a refusal the renderer needs the status and the Settings pane.
  // The kind is checked against a fixed map, so no renderer value reaches the URL.
  const MAC_MEDIA_SETTINGS = {
    camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
    microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  } as const;
  const isMacMediaKind = (kind: unknown): kind is keyof typeof MAC_MEDIA_SETTINGS =>
    kind === 'camera' || kind === 'microphone';
  ipcMain.handle('media-access:get-status', (_e, kind: unknown) => {
    if (process.platform !== 'darwin' || !isMacMediaKind(kind)) return 'not-applicable';
    try {
      return systemPreferences.getMediaAccessStatus(kind);
    } catch (err) {
      console.warn('[IPC] Media access status probe failed:', err);
      return 'unknown';
    }
  });
  ipcMain.handle('media-access:open-settings', (_e, kind: unknown) => {
    if (process.platform !== 'darwin' || !isMacMediaKind(kind)) return false;
    void shell.openExternal(MAC_MEDIA_SETTINGS[kind]).catch((err) => console.warn('[IPC] Failed to open privacy settings:', err));
    return true;
  });

  // ── Media permission handler ──────────────────────────────────────────────
  // Electron's default behaviour (no handler set) is to DENY all permission
  // requests that originate from the renderer — including getUserMedia() for
  // mic and camera. Screen sharing isn't affected because it routes through
  // setDisplayMediaRequestHandler below rather than the normal permission
  // pipeline, which is why screen share works while mic/camera don't.
  //
  // On macOS the OS-level TCC dialog (the "Cipherline wants to access your
  // Microphone" sheet) is triggered by the OS when the app first calls
  // getUserMedia AFTER Electron has already approved the permission here.
  // NSMicrophoneUsageDescription + NSCameraUsageDescription in extendInfo
  // (package.json) are the Info.plist keys that allow those prompts to appear.
  // If we call askForMediaAccess proactively in the handler the TCC prompt
  // fires at exactly the right moment — when the user actually tries to join
  // a call — rather than at an unexpected time or not at all.
  //
  // Every grant below is first gated on WHO is asking (permission-policy.ts):
  // the window's top-level page and the requesting frame must be the app's own
  // origin (main frame only for media / speaker-selection), so an embedded
  // third-party frame cannot inherit the app's mic/camera/fullscreen grants.
  const permissionAppOrigins = appOriginsFor(DEV_SERVER_URL, CIPHERLINE_PROD_PORT);
  // Synchronous permission CHECKS (navigator.permissions.query, device labels,
  // clipboard). Electron's default answers yes to every frame; third-party
  // iframes now get only what permission-policy.ts allows them.
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    let topLevelUrl: string | undefined;
    try { topLevelUrl = webContents?.getURL(); } catch { topLevelUrl = undefined; }
    const d = details as { embeddingOrigin?: string; isMainFrame?: boolean } | undefined;
    return decidePermissionCheck({
      permission,
      requestingOrigin,
      embeddingOrigin: d?.embeddingOrigin,
      isMainFrame: d?.isMainFrame,
      topLevelUrl,
    }, permissionAppOrigins);
  });
  session.defaultSession.setPermissionRequestHandler(async (webContents, permission, callback, details) => {
    const d = details as { requestingUrl?: string; isMainFrame?: boolean; securityOrigin?: string } | undefined;
    // The call window has no address of its own: it gets full screen on its monitor and nothing else.
    if (webContents && webContents.id === callPopoutHost?.window()?.webContents.id) {
      callback(popoutMay(permission, d?.isMainFrame));
      return;
    }
    let topLevelUrl: string | undefined;
    try { topLevelUrl = webContents?.getURL(); } catch { topLevelUrl = undefined; }
    if (!decidePermissionRequest({
      permission,
      requestingUrl: d?.requestingUrl,
      isMainFrame: d?.isMainFrame,
      securityOrigin: d?.securityOrigin,
      topLevelUrl,
    }, permissionAppOrigins)) {
      if (permission === 'media' || permission === 'speaker-selection' || permission === 'fullscreen') {
        console.warn(`[Permissions] denied ${permission} for ${d?.requestingUrl ? (() => { try { return new URL(d.requestingUrl).origin; } catch { return '?'; } })() : '?'}`);
      }
      callback(false);
      return;
    }
    if (permission === 'media') {
      if (process.platform === 'darwin') {
        // Proactively ask macOS for TCC access. askForMediaAccess is a no-op
        // (returns true immediately) if the user already granted it, and it
        // opens the system sheet the first time. After a user denial it returns
        // false but we still call callback(true) — Electron having granted the
        // permission lets the renderer surface a proper "Permission denied" error
        // via getUserMedia rather than a silent failure with no feedback.
        // Note: 'media' is the only Electron permission type that covers
        // getUserMedia — there are no separate 'microphone'/'camera' values in
        // the Electron permission union, so we discriminate on details.mediaTypes.
        //
        // Only ask for what was actually requested: this handler previously
        // awaited BOTH sheets unconditionally, so joining an audio-only call
        // made the user dismiss a camera prompt before the mic stream was even
        // attempted (and denying that one looked like the mic had failed).
        const wanted = (details as { mediaTypes?: Array<'video' | 'audio'> } | undefined)?.mediaTypes;
        const needsMic = !wanted || wanted.includes('audio');
        const needsCam = !wanted || wanted.includes('video');
        try {
          // askForMediaAccess never settles while the TCC sheet is up, and this
          // handler gates the renderer's getUserMedia. Without a ceiling, a
          // sheet the user tabs away from leaves getUserMedia pending forever —
          // a silent hang the UI can't distinguish from a slow device. On
          // timeout we fall through to callback(true) and let Chromium's own
          // TCC check produce a real, catchable error.
          const withTimeout = (p: Promise<boolean>) => Promise.race([
            p,
            new Promise<boolean>(resolve => setTimeout(() => resolve(false), 60_000)),
          ]);
          if (needsMic && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
            await withTimeout(systemPreferences.askForMediaAccess('microphone'));
          }
          if (needsCam && systemPreferences.getMediaAccessStatus('camera') !== 'granted') {
            await withTimeout(systemPreferences.askForMediaAccess('camera'));
          }
        } catch (permErr) {
          console.warn('[Permissions] askForMediaAccess failed:', permErr);
        }
      }
      callback(true);
      return;
    }
    // Output-device selection. navigator.mediaDevices.selectAudioOutput() and
    // some setSinkId() paths request this; denying it is why picking a speaker
    // could fail with a permission error while the mic worked fine.
    if (permission === 'speaker-selection') {
      callback(true);
      return;
    }
    // HTML5 fullscreen. element.requestFullscreen() routes through THIS handler
    // in Electron, so the catch-all callback(false) below was silently rejecting
    // it — which is why the fullscreen button on a video attachment's native
    // <video controls> did nothing at all, with no error the user could see.
    //
    // Nothing else in the app noticed, because the call UI's "fullscreen" is an
    // in-app overlay (CallContext.isFullscreen), not the browser API. The only
    // consumers of the real API are Chromium's own media controls.
    //
    // Granting it is safe here: the origin gate above admits only the app's own
    // frames and the whitelisted video embed (permission-policy.ts), and Escape
    // exits. The main window is `fullscreenable`
    // by default — the one window that sets `fullscreenable: false` is the
    // installer splash, which has no video and no preload bridge.
    if (permission === 'fullscreen') {
      callback(true);
      return;
    }
    // Deny all other permission types we don't explicitly need.
    callback(false);
  });

  // Callback stored when Electron intercepts getDisplayMedia from the renderer
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
  let currentScreenshareCallback: ((response: any) => void) | null = null;

  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    // Only our own page may ask. (Embedded frames are not delegated the
    // display-capture permission, so this is belt-and-braces.)
    if (!isTrustedSenderUrl(request.frame?.url ?? request.securityOrigin, DEV_SERVER_URL, CIPHERLINE_PROD_PORT)) {
      console.warn('[Capture] getDisplayMedia from an untrusted frame - denied');
      (callback as (streams: unknown) => void)(null); // null rejects the request
      return;
    }
    // A request that arrives while another is still waiting for the picker
    // answer (or the consent dialog) replaces it; settle the old one so its
    // getDisplayMedia() rejects instead of hanging for the page's lifetime.
    const superseded = currentScreenshareCallback;
    currentScreenshareCallback = callback;
    if (superseded) { try { superseded(null); } catch { /* already settled */ } }
    if (mainWindow) {
      mainWindow.webContents.send('show-screenshare-picker');
    }
  });

  // The picker's choice has been made (our picker, in the renderer). The
  // renderer mints a grant for exactly that pick - main answers with an opaque
  // token that the later capture must present (capture-consent.ts). Whether
  // the grant is trusted (silent) or must be confirmed in a native dialog is
  // decided HERE from real input main observed, not from anything the
  // renderer says.
  ipcMain.handle('capture:mint-grant', (event, sourceId: unknown, audio: unknown): { token: string } => {
    const minted = captureConsent.mint(event.sender.id, sourceId, audio);
    if (!minted.ok) throw new Error('Invalid capture request');
    return { token: minted.token };
  });

  // The share that is ALREADY LIVE restarts on the capture it has (Linux Wayland: a codec
  // drift, an encoder stall, a hardware-encoder rule, an audio change - none of which may open
  // the desktop's chooser again). No capture happens, so there is no authorizeVideo to renew the
  // consent that the share's native audio rides on; this renews it, for the live source only
  // (capture-consent.ts continueLive). A different source gets nothing from here and goes
  // through mint + resolve like any new share.
  ipcMain.handle('capture:continue-grant', (event, sourceId: unknown, audio: unknown): { token: string; audio: boolean } => {
    const r = captureConsent.continueLive(event.sender.id, sourceId, audio);
    if (!r.ok) throw new Error(r.reason === 'no_share' ? 'No live share to continue' : 'Invalid capture request');
    return { token: r.token, audio: r.audio };
  });

  ipcMain.handle('desktop-capturer-resolve', async (event, sourceId: string | null, withAudio?: boolean, grantToken?: unknown) => {
    // Take ownership of the pending callback up front: the consent dialog can
    // sit open for a long time, and a newer request must not be answered (or
    // nulled) by this one.
    const cb = currentScreenshareCallback;
    if (!cb) return 'no_request';
    currentScreenshareCallback = null;
    const resolveStartedAt = Date.now();
    // One row per capture that reaches main, with whether the source came from the picker's
    // list, so a report can count the captures one pick cost and see which of them waited on a
    // person (ms includes a consent dialog). On the portal (Wayland) path every extra one is
    // a chooser the user sees again.
    let resolveCache: 'hit' | 'miss' | 'n/a' = 'n/a';
    const noteResolve = (outcome: string) => {
      freezeMonitor.event('capture:resolve', Date.now() - resolveStartedAt,
        `${outcome} cache=${resolveCache} portal=${captureViaPortal() ? 1 : 0} kind=${typeof sourceId === 'string' ? sourceId.split(':')[0].slice(0, 8) : '-'}`);
    };
    try {
      if (!sourceId) {
        // User cancelled
        cb(null);
        noteResolve('cancelled');
        return 'cancelled';
      }
      if (typeof sourceId !== 'string' || !isCaptureSourceId(sourceId)) {
        console.error('[IPC] Refusing a malformed source id');
        cb(null);
        noteResolve('malformed');
        return 'malformed';
      }
      // Use cached sources first to avoid race with windows opening/closing
      let match = cachedDesktopSources.find(s => s.id === sourceId);
      resolveCache = match ? 'hit' : 'miss';
      // Through the portal there is no list to be on: the source is a placeholder the renderer made
      // up (src/utils/portalSource.ts) and the desktop's chooser, opened by the capture itself,
      // decides what is shared. Only that shape is admitted; consent below is the same as ever.
      const portalPlaceholder = captureViaPortal() && isPortalSourceId(sourceId);
      if (portalPlaceholder) {
        match = { id: sourceId, name: PORTAL_SOURCE_NAME, display_id: '', thumbnailDataUrl: '' };
        resolveCache = 'n/a';
      }
      if (!match && !captureViaPortal()) {
        // id + name only: the default 150x150 thumbnail would capture EVERY
        // window and screen just to look one id up.
        const fresh = await desktopSources.request({ types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 } });
        match = fresh.find(s => s.id === sourceId);
      }
      // Through the Wayland portal a list request IS the desktop's chooser. A source the picker
      // never offered is refused (below) rather than looked up, so a capture that cannot be
      // matched never puts a second dialog in front of someone who already chose.
      if (match) {
        // Consent. A valid grant for exactly this source (minted from a real
        // click in our picker) passes silently; anything else - no grant, a
        // replayed / expired / other-window / other-source grant, or a grant
        // minted with no real input behind it - asks the user in a native
        // dialog that names the source from main's OWN list. The audio the
        // renderer asks for here is part of the same decision.
        const decision = await captureConsent.authorizeVideo(
          event.sender.id, grantToken, { id: match.id, name: match.name }, withAudio === true,
        );
        if (!decision.allowed) {
          console.warn(`[Capture] screen capture denied (${decision.why}, grant=${decision.grant})`);
          cb(null);
          noteResolve(`denied_${decision.why}`);
          return `denied_${decision.why}`;
        }
        if (decision.via === 'dialog') console.log(`[Capture] screen capture allowed by the user (grant=${decision.grant})`);
        // This branch only runs for the Chromium getDisplayMedia fallback path —
        // on Windows with the native WASAPI addon loaded, the renderer calls
        // setScreenShareEnabled with audio:false and handles audio out-of-band.
        //
        // Electron's setDisplayMediaRequestHandler only accepts:
        //   'loopback'          — all system audio (including Cipherline itself → echo risk)
        //   'loopbackWithMute'  — all system audio, Cipherline muted locally
        //   undefined           — no audio
        // It cannot route a PulseAudio/PipeWire monitor source or per-window audio.
        //
        // So for non-Windows (and Windows-without-addon):
        //   • full-screen + audio → 'loopbackWithMute' (participants don't hear themselves echoed back;
        //                           the local user's Cipherline output is muted for the share duration).
        //   • per-window + audio  → undefined (no way to isolate one window's audio here); the renderer
        //                           surfaces a notice explaining the platform limit.
        const isWindow = sourceId.startsWith('window:');
        // HARD GUARANTEE: when the native WASAPI addon is loaded, never pass
        // 'loopbackWithMute' to Chromium. The renderer uses startWindowAudioCapture
        // for audio and passes audio:false to setScreenShareEnabled, so withAudio
        // should already be false. But if a timing edge case lets withAudio=true
        // reach here anyway, this guard prevents Cipherline from muting locally.
        const effectiveWithAudio = withAudio && !(await nativeAudioCaptureReady());
        // macOS has no Chromium loopback (Electron documents it as Windows-only),
        // so there is nothing to ask for there — never request one. Linux has
        // none either, and on Linux 'loopbackWithMute' did not settle (measured, 25 s) or
        // failed: it left getDisplayMedia pending (share-platform.ts).
        const audioMode = chromiumLoopbackAudioMode({
          platform: process.platform, withAudio: !!effectiveWithAudio, isWindow, nativeAudioAvailable: false,
        });
        console.log(`[IPC] desktop-capturer-resolve: sourceId=${sourceId} withAudio=${withAudio} effectiveWithAudio=${effectiveWithAudio} audioMode=${audioMode} addonLoaded=${!!audioCaptureAddon} nativeAvailable=${nativeAudioCaptureAvailable()}`);
        // Electron reads only `id` and `name` here (electron_browser_context.cc
        // DisplayMediaDeviceChosen); a helper-listed source works the same.
        // A portal placeholder is answered one of two ways (electron/portal-pick.ts has the measurements):
        //  - 'listed' (a desktop measured to restore silently): a NEW placeholder is a new pick - the desktop's
        //    listing is the ONE dialog - and the capture uses the id it listed, so the capture, every later
        //    applyConstraints and every republish of the same placeholder re-open exactly that source with no
        //    dialog. The same placeholder again is answered from the pick it already has; it never lists.
        //  - 'single' (everywhere else): an id Chromium can parse and the capturer ignores (portalCaptureVideo);
        //    the capture's own chooser picks - one chooser, not two - and the capture is never re-opened.
        let portalVideo: { id: string; name: string } | null = null;
        if (portalPlaceholder && portalRestoreMode(process.env) === 'listed') {
          const plan = planPortalPick(portalPicks, sourceId);
          if (plan.action === 'reuse') {
            portalVideo = plan.source;
          } else {
            let listed: ListedSource[] = [];
            try {
              listed = await desktopSources.request({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
            } catch (err) {
              console.warn('[Capture] the desktop\'s chooser ended without a source:', err instanceof Error ? err.message : err);
            }
            const pick = pickFromListing(listed);
            if (!pick) {
              cb(null);
              noteResolve('portal_pick_closed');
              return 'cancelled';
            }
            portalPicks.set(sourceId, pick);
            portalVideo = pick;
          }
        }
        cb({ video: portalVideo ?? (portalPlaceholder ? portalCaptureVideo(++portalCaptureSeq) : { id: match.id, name: match.name }), audio: audioMode });
        noteResolve(decision.via === 'dialog' ? 'ok_dialog' : 'ok');
        return 'ok';
      } else {
        console.error('[IPC] Source not found:', sourceId);
        cb(null);
        noteResolve('no_source');
        return 'no_source';
      }
    } catch (err) {
      console.error('[IPC] Failed to resolve source:', err);
      cb(null);
      noteResolve('error');
      return 'error';
    }
  });

  // ── Desktop annotation overlay (docs/video-annotation-design.md, Phase 5) ──
  // While the local user shares a screen (or, on Windows, a window), mirror
  // the in-call annotations onto a transparent, click-through,
  // capture-excluded window over that display / window. Only sources the
  // picker actually offered are accepted (same admission rule as
  // desktop-capturer-resolve). Anything that cannot be overlaid (window
  // shares off Windows or without the addon's window_geometry, an unknown
  // display, a Wayland build without the overlay helper or a compositor that
  // can host neither a layer surface nor an XWayland one, an X11 desktop
  // without a compositor) resolves to a
  // refusal WITH a reason enum, which the renderer records as an
  // `annot_overlay` call event — a refused overlay used to be a bare `false`
  // plus a main-process console line nobody sees in a packaged build. On
  // Linux the overlay is captured into the share (no exclusion exists) and
  // the result says `captured: true`. Deltas are fire-and-forget: a dropped
  // frame is just a slightly later line.
  ipcMain.handle('annot-overlay:show', async (event, sourceId: unknown, frameHint?: unknown, chosenDisplay?: unknown, showHint?: unknown): Promise<OverlayShowResult> => {
    if (typeof sourceId !== 'string' || sourceId.length > 64) return { ok: false, reason: 'bad_source' };
    const kind: 'screen' | 'window' | null =
      sourceId.startsWith('screen:') ? 'screen' : sourceId.startsWith('window:') ? 'window' : null;
    if (!kind) return { ok: false, reason: 'bad_source' };
    // Platform refusals BEFORE admission: a cache miss below asks for a fresh
    // source list, and on Wayland asking for screens opens the portal chooser.
    const pre = await annotationOverlayPrecheck(kind);
    if (pre) return pre;
    let src = cachedDesktopSources.find(s => s.id === sourceId);
    // Wayland (portal) screen share: a miss must NOT fall through to a fresh listing, which opens
    // the desktop's chooser in front of someone mid-call. The overlay never captures from this
    // id (the portal already did) - it only names which share to lay a surface over - so a
    // well-formed screen id is enough; WHICH output it is comes from the frame size and the
    // compositor's outputs, never from the id.
    if (!src && kind === 'screen' && process.platform === 'linux' && captureViaPortal()) {
      src = { id: sourceId, name: '', display_id: '', thumbnailDataUrl: '' };
    }
    if (!src) {
      try {
        // No thumbnail: the overlay needs id + display_id only, and the
        // default 150x150 thumbnail capture is ~10x the enumeration cost on
        // the main process (see 'get-desktop-sources'). The overlay is now
        // created lazily on the first stroke, often long after the picker's
        // cache was replaced, so this path is no longer rare.
        const fresh = await desktopSources.request({ types: [kind], thumbnailSize: { width: 0, height: 0 } });
        src = fresh.find(s => s.id === sourceId);
      } catch { src = undefined; }
    }
    if (!src) return { ok: false, reason: 'not_offered' };
    return showAnnotationOverlay(src, frameHint, chosenDisplay, showHint);
  });
  ipcMain.handle('annot-overlay:hide', () => {
    hideAnnotationOverlay();
  });
  // The overlay went down on its own (X11: the compositing manager stopped mid-share, so a transparent
  // window would now paint black over the share). Tell the renderer why: it records the refusal like any
  // other and its next stroke asks again.
  setAnnotationOverlayEndedListener((reason) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('annot-overlay:ended', reason);
    }
  });
  ipcMain.on('annot-overlay:delta', (event, delta: OverlayDelta) => {
    if (!delta || typeof delta !== 'object') return;
    pushAnnotationOverlayDelta(delta);
  });

  // --- Native per-process audio capture (Windows WASAPI ApplicationLoopback) ---

  ipcMain.handle('audio:get-pid-from-source-id', (event, sourceId: string) => {
    if (!audioCaptureAddon || !nativeAudioCaptureAvailable()) return null;
    // Only resolve (and admit for capture) sourceIds the picker actually
    // offered — mirrors desktop-capturer-resolve's same check for video.
    if (!cachedDesktopSources.some(s => s.id === sourceId)) return null;
    // Linux through the desktop's portal (Wayland): the id is the portal's, not an X11 window id, so
    // reading it as one could land on an unrelated X window. There is no pid to be had - say so (null)
    // and the renderer tells the user, rather than guess one.
    if (process.platform === 'linux' && captureViaPortal()) return null;
    const pid = audioCaptureAddon.getPidFromSourceId(sourceId);
    if (typeof pid === 'number') capturedApprovedPids.add(pid);
    return pid;
  });

  ipcMain.handle('audio:get-own-pid', () => process.pid);

  // Native (hardware) screen share on Linux. The IPC exists on Linux whenever the helper binary does; whether a share USES it is the
  // renderer's decision (Settings -> Advanced -> "Hardware screen share", or CIPHERLINE_NATIVE_SHARE_ENCODER=1), off by default.
  // CIPHERLINE_NATIVE_SHARE_HELPER overrides the path (UNPACKAGED only). The software test backend is accepted only unpackaged with
  // CIPHERLINE_NATIVE_SHARE_TEST_BACKEND=1 (the lab harness), never from an install.
  let nativeShareHelperPath: string | null = null;   // also what the Intel/AMD encoder-driver prompt asks (--list-va)
  if (process.platform === 'linux' || isNativeShareEncoderEnabled()) {
    // Packaged builds use ONLY <resources>/share-encoder-helper; the env override and the userData drop-in are dev/lab/tester paths
    // (a swappable helper would inherit the user's portal consent and restore_token). See electron/native-share-helper-path.ts.
    const helper = resolveNativeShareHelper({
      isPackaged: app.isPackaged, envHelper: process.env.CIPHERLINE_NATIVE_SHARE_HELPER, resourcesPath: process.resourcesPath,
      devBuildPath: path.join(__dirname, '../native/share-encoder/build/share-encoder-helper'),
      userDataPath: app.getPath('userData'), exists: (p) => fs.existsSync(p),
    });
    if (helper) {
      nativeShareHelperPath = helper.path;
      registerNativeShareIpc(ipcMain as never, () => new MessageChannelMain() as never, helper.path,
        { allowTestBackend: allowNativeShareTestBackend(app.isPackaged, process.env.CIPHERLINE_NATIVE_SHARE_TEST_BACKEND), consent: captureConsent });
    }
  }

  // Native "Strong" noise suppression (DeepFilterNet): the engine lives in a utilityProcess, the page's AudioWorklet talks to it over a
  // MessagePort (electron/audio-engine-ipc.ts). Available only when the addon AND the model file are present; otherwise the page keeps
  // Strong on Light. Paths are pinned here and never taken from the renderer.
  {
    const unpacked = (p: string) => (app.isPackaged ? p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1') : p);
    const modelName = 'DeepFilterNet3_ll_onnx.tar.gz';
    const audioEngine: AudioEngineController = registerAudioEngineIpc({
      ipc: ipcMain as never,
      fork: (hostPath) => utilityProcess.fork(hostPath, [], { serviceName: 'Cipherline audio engine', stdio: 'ignore' }) as never,
      newChannel: () => new MessageChannelMain() as never,
      files: {
        host: path.join(__dirname, 'audio-engine-host.js'),
        addon: unpacked(path.join(__dirname, '../build/Release/cl_audio_node.node')),
        model: app.isPackaged ? path.join(process.resourcesPath, 'dfn', modelName) : path.join(__dirname, '../resources/dfn', modelName),
      },
      exists: (p) => fs.existsSync(p),
      log: (l) => console.log('[AudioEngine]', l),
    });
    app.on('will-quit', () => audioEngine.stop());
  }

  // Renderer capability probe — lets the screenshare audio path decide at runtime
  // whether to go through the native WASAPI addon (Windows) or fall back to
  // Electron/Chromium's getDisplayMedia audio (other platforms / missing addon).
  ipcMain.handle('audio:is-capture-supported', () => nativeAudioCaptureReady());

  // "Speakers or headphones?" facts for the echo-cancellation auto default (audio-output-facts.ts;
  // the renderer decides what they mean). Descriptors only; [] when nothing can be read.
  ipcMain.handle('audio:output-facts', () => collectAudioOutputFacts({
    platform: process.platform,
    addon: audioCaptureAddon,
    run: (cmd, args, timeoutMs) => new Promise<string>((resolve, reject) => {
      execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
    }),
  }));

  // Display refresh rates. Screen capture is fundamentally sampling the
  // compositor's output, so it can never produce more distinct frames per
  // second than the display generates — asking for 90 fps on a 60 Hz monitor
  // yields 60 (with duplicates), and no amount of encoder or bitrate tuning
  // changes that. The picker uses this to tell the user the real ceiling
  // rather than silently under-delivering.
  //
  // Returned per display so a multi-monitor setup with a 144 Hz primary and a
  // 60 Hz secondary reports each honestly. `displayFrequency` can be 0 on some
  // Linux/virtual setups — callers treat 0 as "unknown", not as a limit.
  //
  // `captureFpsCeiling`: a limit of the OS capturer ITSELF, independent of any
  // display (null = none). Linux Wayland/PipeWire: 60, except KDE Plasma (none) - see captureFpsCeiling().
  // Does a capture here go through the xdg-desktop-portal ScreenCast chooser
  // (a native Wayland client)? The renderer reads this to avoid asking the
  // portal twice for one share (utils/sharePlatformSupport.ts). A boolean, derived
  // from the launch environment; false on Windows / macOS / X11.
  const captureViaPortal = () => capturesViaPortal(process.platform, process.env, app.commandLine.getSwitchValue('ozone-platform'));
  // restoreListed: this portal re-opens a source the share LISTED with no dialog (capture-flags.ts
  // portalRestoreMode), so a quality change may re-open the capture; false = the capture is opened once.
  ipcMain.handle('share:capture-path', () => ({
    viaPortal: captureViaPortal(),
    restoreListed: captureViaPortal() && portalRestoreMode(process.env) === 'listed',
  }));

  ipcMain.handle('display:get-refresh-rates', async () => {
    const ceiling = captureFpsCeiling(
      process.platform === 'linux'
        ? expectedScreenCapturer({
            platform: 'linux', windowsBuild: null, pref: 'auto', sourceKind: 'screen',
            waylandSession: isNativeWaylandClient(process.env, app.commandLine.getSwitchValue('ozone-platform')),
          }).backend
        : null,
      process.env.XDG_CURRENT_DESKTOP,
    );
    // The display the app window is mostly on (the Firewall hitch probe's rows say which
    // refresh rate the window runs against on a mixed-rate multi-monitor setup).
    let hostId: number | null = null;
    try { if (mainWindow && !mainWindow.isDestroyed()) hostId = screen.getDisplayMatching(mainWindow.getBounds()).id; } catch { /* no window yet */ }
    return (await displaysWithRealRefresh()).map(d => ({
      id: String(d.id),
      displayFrequency: d.displayFrequency ?? 0,
      isPrimary: d.id === screen.getPrimaryDisplay().id,
      hostsWindow: hostId !== null && d.id === hostId,
      captureFpsCeiling: ceiling,
    }));
  });

  // ── Screen-share diagnostics for the stream-stats overlay ────────────────
  // Everything the renderer cannot see for itself about the share it is
  // publishing: the refresh rate of the display actually being captured
  // (not just the fastest one), which OS capturer Chromium will use for it
  // (see ./capture-flags.ts), the GPUs by vendor/name, and whether Chromium's
  // GPU blocklist left hardware video encode on. Read-only; same source
  // admission rule as desktop-capturer-resolve — an unknown sourceId gets no
  // display lookup.
  // ── HDR screen shares (Windows): our own tone-mapped capture ─────────────
  // Chromium's capturers clip an HDR desktop to 8-bit at 80 nits (blown-out
  // shares); for a screen in HDR mode the renderer publishes frames from
  // src-native/hdr_capture.cc instead. See electron/hdr-share.ts.
  const hdrDisplays = () => {
    try { return parseHdrDisplays(audioCaptureAddon?.hdrGetDisplays?.()); } catch { return []; }
  };
  // Read-only: is this source's display in HDR mode, and would we capture it
  // ourselves? Display metadata only - admits nothing.
  ipcMain.handle('share:hdr-probe', (_event, sourceId: unknown) => {
    const decision = decideHdrShare({
      platform: process.platform,
      pref: HDR_SHARE_PREF,
      sourceId,
      nativeAvailable: !!audioCaptureAddon?.hdrCaptureStart,
      displays: process.platform === 'win32' ? hdrDisplays() : [],
    });
    const d = decision.display;
    return {
      use: decision.use,
      reason: decision.reason,
      hdr: decision.hdr,
      display: d ? {
        width: d.width, height: d.height, sdrWhiteNits: Math.round(d.sdrWhiteNits),
        maxLuminance: Math.round(d.maxLuminance), bitsPerColor: d.bitsPerColor,
      } : null,
    };
  });
  ipcMain.handle('share:hdr-start', async (event, sourceId: unknown, grantToken: unknown, opts: unknown) => {
    const o = (opts && typeof opts === 'object' ? opts : {}) as Record<string, unknown>;
    const n = (v: unknown, lo: number, hi: number, d: number) =>
      (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
    if (!isCaptureSourceId(sourceId) || screenIndexFromSourceId(sourceId) === null) return { ok: false, error: 'bad_source' };
    const decision = decideHdrShare({
      platform: process.platform, pref: HDR_SHARE_PREF, sourceId,
      nativeAvailable: !!audioCaptureAddon?.hdrCaptureStart, displays: hdrDisplays(),
    });
    if (!decision.use || !decision.display) return { ok: false, error: decision.reason };
    // The same consent as desktop-capturer-resolve: a grant for exactly this
    // source, or the native dialog naming it from main's own list.
    let match = cachedDesktopSources.find(s => s.id === sourceId);
    if (!match) {
      const fresh = await desktopSources.request({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      match = fresh.find(s => s.id === sourceId);
    }
    if (!match) return { ok: false, error: 'source_not_found' };
    const consent = await captureConsent.authorizeVideo(event.sender.id, grantToken, { id: match.id, name: match.name }, false);
    if (!consent.allowed) {
      console.warn(`[Capture] HDR screen capture denied (${consent.why}, grant=${consent.grant})`);
      return { ok: false, error: 'denied' };
    }
    return hdrShare.start({
      target: event.sender.mainFrame,
      index: decision.display.index,
      width: n(o.width, 2, 16384, 0),
      height: n(o.height, 2, 16384, 0),
      maxFps: n(o.maxFps, 1, 240, 60),
      force: HDR_SHARE_PREF === 'force',
      sdrWhiteNits: parseNumberEnv(process.env.CIPHERLINE_HDR_SDR_WHITE, 80, 1000),
      peakNits: parseNumberEnv(process.env.CIPHERLINE_HDR_PEAK, 100, 10000),
      knee: parseNumberEnv(process.env.CIPHERLINE_HDR_KNEE, 0.1, 0.95),
    });
  });
  ipcMain.handle('share:hdr-stop', (_event, sessionId: unknown) => {
    hdrShare.stop('renderer', typeof sessionId === 'number' ? sessionId : undefined);
  });
  ipcMain.handle('share:hdr-stats', () => hdrShare.stats());

  ipcMain.handle('screenshare:get-diagnostics', async (_event, sourceId: unknown, sharedRect?: unknown) => {
    const rectOf = (v: unknown) => {
      if (!v || typeof v !== 'object') return null;
      const o = v as Record<string, unknown>;
      const c = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && Math.abs(n) <= 100000 ? n : null);
      const x = c(o.x), y = c(o.y), w = c(o.width), h = c(o.height);
      return x !== null && y !== null && w !== null && h !== null && w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
    };
    const id = typeof sourceId === 'string' ? sourceId : '';
    const sourceKind: 'screen' | 'window' | 'unknown' =
      id.startsWith('screen:') ? 'screen' : id.startsWith('window:') ? 'window' : 'unknown';
    let offered = cachedDesktopSources.find(s => s.id === id);
    // The picker REPLACES this cache on every getSources call, so after a
    // window-list refresh the screen being shared is no longer in it — the
    // source of the "? Hz" report. Look screens up afresh (id+display_id
    // only, no thumbnails: ~16 ms) rather than give up. Read-only: this only
    // yields a refresh rate, it admits nothing.
    // Not through the portal: on Wayland, asking for screens opens the desktop's
    // own chooser, and this is a read-only metric - it must never put a dialog in
    // front of someone who just started a share (it would also replace the
    // selection the capture is about to use).
    if (!offered && sourceKind === 'screen' && !captureViaPortal()) {
      try {
        const fresh = await desktopSources.request({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        offered = fresh.find(s => s.id === id);
      } catch { /* fall back below */ }
    }
    let displayHz: number | null = null;
    let displayHzSource: string | null = null;
    try {
      const r = resolveCapturedDisplayHz({
        sourceKind,
        displayId: offered?.display_id ?? null,
        displays: await displaysWithRealRefresh(),
        primaryId: screen.getPrimaryDisplay().id,
        sharedRect: rectOf(sharedRect),
      });
      displayHz = r.hz;
      displayHzSource = r.how;
    } catch { /* leave null */ }

    const windowsBuild = process.platform === 'win32' ? windowsBuildFromRelease(os.release()) : null;
    const capturer = expectedScreenCapturer({
      platform: process.platform,
      windowsBuild,
      pref: SCREEN_CAPTURER_PREF,
      sourceKind,
      waylandSession: isNativeWaylandClient(process.env, app.commandLine.getSwitchValue('ozone-platform')),
      prefSource: STARTUP_FLAGS.source.screenCapturer === 'file' ? 'settings' : 'env',
      auto: AUTO_CAPTURER,
    });

    let gpus: ReturnType<typeof summarizeGpuDevices> = [];
    try { gpus = summarizeGpuDevices(await app.getGPUInfo('basic')); } catch { /* none */ }
    let videoEncode: string | null = null;
    try { videoEncode = (app.getGPUFeatureStatus() as unknown as Record<string, string>).video_encode ?? null; } catch { /* none */ }

    return {
      platform: process.platform,
      windowsBuild,
      sourceKind,
      displayHz,
      displayHzSource,
      capturer,
      capturerPref: SCREEN_CAPTURER_PREF,
      gpus,
      videoEncode,
      h264CbpHwEnabled: process.platform === 'win32' || process.platform === 'linux',
      captureFpsCeiling: captureFpsCeiling(capturer.backend, process.env.XDG_CURRENT_DESKTOP),
      captureLog: CAPTURE_LOG_ENABLED,
    };
  });

  // A WINDOW share Windows would not capture (src/utils/windowShareFallback.ts): where the
  // window is and which screen sources hold it, so the renderer can capture that monitor
  // cropped to the window, or offer the whole screen. Windows only, read-only, geometry and
  // booleans only (never a title), and only for a window the picker offered (the same
  // admission rule as audio:get-pid-from-source-id). Screens are listed without thumbnails.
  // `windowOnly`: the window's state alone (the crop-follow tick, which keeps the screen list it got once).
  ipcMain.handle('screen-share:window-geometry', async (_event, sourceId: unknown, windowOnly?: unknown) => {
    if (process.platform !== 'win32' || typeof sourceId !== 'string' || !sourceId.startsWith('window:')) return null;
    if (!cachedDesktopSources.some(s => s.id === sourceId)) return null;
    const addon = audioCaptureAddon as unknown as {
      getWindowInfo?: (hwnd: string) => unknown;
      getScreenRectFromDeviceIndex?: (index: number) => unknown;
    } | null;
    const hwnd = parseWindowSourceHandle(sourceId);
    let window: WindowInfo | null = null;
    if (hwnd && typeof addon?.getWindowInfo === 'function') {
      try { window = cleanWindowInfo(addon.getWindowInfo(hwnd)); } catch { window = null; }
    }
    const screens: Array<{ sourceId: string; rect: { x: number; y: number; width: number; height: number } }> = [];
    if (windowOnly !== true && typeof addon?.getScreenRectFromDeviceIndex === 'function') {
      try {
        const listed = await desktopSources.request({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        for (const s of listed) {
          const index = parseScreenSourceIndex(s.id);
          if (index === null) continue;
          let rect = null;
          try { rect = cleanRect(addon.getScreenRectFromDeviceIndex(index)); } catch { rect = null; }
          if (rect) screens.push({ sourceId: s.id, rect });
        }
      } catch { /* no screens: the renderer offers what it can */ }
    }
    return { window, screens };
  });

  // Startup flags (Settings → Advanced → screen capture). `saved` is what
  // startup-flags.json holds now — what the NEXT launch will use; `active` is
  // what THIS launch applied; `envOverride` marks a value an environment
  // variable is forcing, so the UI can say why a saved choice is not in
  // effect. The file is re-read on every get so the UI can never show a
  // value main would not apply.
  const startupFlagsState = () => {
    const saved = IS_SMOKE_TEST ? { ...DEFAULT_STARTUP_FLAGS } : readStartupFlagsFile(STARTUP_FLAGS_PATH);
    return {
      platform: process.platform,
      saved,
      active: {
        screenCapturer: STARTUP_FLAGS.screenCapturer,
        captureLog: STARTUP_FLAGS.captureLog,
        // The launch-time switches only; the runtime half follows `saved`.
        gamingVideo: GAMING_VIDEO_AT_LAUNCH,
        // The SETTING this launch was decided from (not whether it ended up on - see `linuxHwEncode` below).
        linuxHwEncode: STARTUP_FLAGS.linuxHwEncode,
        linuxHwDecode: STARTUP_FLAGS.linuxHwDecode,
      },
      envOverride: {
        screenCapturer: STARTUP_FLAGS.source.screenCapturer === 'env',
        captureLog: STARTUP_FLAGS.source.captureLog === 'env',
        linuxHwEncode: STARTUP_FLAGS.source.linuxHwEncode === 'env',
        linuxHwDecode: STARTUP_FLAGS.source.linuxHwDecode === 'env',
      },
      // Linux hardware video decode, this launch (linux-video-decode.ts): on/off + why, the NVIDIA state, and a
      // one-line hint (missing nvidia-vaapi-driver / modeset) for the Settings row. Shown nowhere else (no nagging).
      linuxHwDecode: process.platform !== 'linux' ? null : {
        active: LINUX_HW_DECODE.enable,
        reason: LINUX_HW_DECODE.reason,
        nvidia: LINUX_HW_DECODE.nvidia,
        gpus: LINUX_HW_DECODE.gpus,
        lockedOut: LINUX_HW_DECODE.lockedOut === true,
        lockoutCleared: LINUX_HW_DECODE.lockedOut === true
          && !isLinuxHwDecodeLockedOut(readLinuxHwDecodeLedgerFile(LINUX_HW_DECODE_LEDGER_PATH), app.getVersion(), Date.now()),
        failureThisLaunch: linuxHwDecodeFailureGate.hasRecorded,
        hint: LINUX_HW_DECODE.hint ?? null,
      },
      // Linux hardware video encode, this launch: whether the VA-API encoder feature is on, why, whether the
      // failure ledger is what kept it off, and whether the user has since cleared that lockout.
      linuxHwEncode: process.platform !== 'linux' ? null : {
        active: LINUX_HW_ENCODE.enable,
        reason: LINUX_HW_ENCODE.reason,
        lockedOut: LINUX_HW_ENCODE.lockedOut === true,
        lockoutCleared: LINUX_HW_ENCODE.lockedOut === true
          && !isLinuxHwEncodeLockedOut(readLinuxHwEncodeLedgerFile(LINUX_HW_ENCODE_LEDGER_PATH), app.getVersion(), Date.now()),
        failureThisLaunch: linuxHwFailureGate.hasRecorded,
      },
      captureLogPath: CAPTURE_LOG_FILE,
      captureLogMaxBytes: CAPTURE_LOG_MAX_BYTES,
    };
  };
  ipcMain.handle('camera:hw-crash-strike', () => crashStrike.active(Date.now()));
  ipcMain.handle('app:get-startup-flags', () => startupFlagsState());
  // NVIDIA VA-API driver prompt (nvidia-vaapi-install.ts). Both handlers take NO renderer input on purpose:
  // the package is chosen here from /etc/os-release, never from the renderer. Always a fresh probe, so a
  // driver installed since launch is seen.
  const nvidiaVaapiStatus = (): NvidiaVaapiStatus => computeNvidiaVaapiStatus({
    platform: process.platform,
    probe: IS_SMOKE_TEST || process.platform !== 'linux' ? null : probeLinuxGpus(process.env),
    decodeEnabledAtLaunch: LINUX_HW_DECODE.enable,
    launchNvidia: LINUX_HW_DECODE.nvidia,
  });
  ipcMain.handle('linux:nvidia-vaapi-status', () => nvidiaVaapiStatus());
  ipcMain.handle('linux:nvidia-vaapi-install', () => installNvidiaVaapiDriver({ status: nvidiaVaapiStatus }));
  // Intel / AMD video ENCODER driver prompt (video-encode-driver.ts): same rules (no renderer input, package chosen here). The native
  // share helper's --list-va says what each VA-API driver can encode; the FIRST answer of this launch is the baseline "restart" is
  // measured against. Never two cards: it stays silent while the NVIDIA card has something to say.
  let encodeLaunchGap: EncodeGap | null | undefined;   // undefined = not probed yet
  const videoEncodeDriverStatus = async (): Promise<VideoEncodeDriverStatus> => {
    if (IS_SMOKE_TEST || process.platform !== 'linux' || !nativeShareHelperPath) return NONE_ENCODE_STATUS;
    const nodesNow = await runListVa(nativeShareHelperPath);
    if (encodeLaunchGap === undefined && nodesNow) encodeLaunchGap = detectEncodeGap(nodesNow);
    return computeVideoEncodeDriverStatus({
      platform: process.platform,
      distro: probeLinuxGpus(process.env).distro,
      nodesNow,
      launchGap: encodeLaunchGap ?? null,
      encodeEnabledAtLaunch: LINUX_HW_ENCODE.enable,
      nvidia: nvidiaVaapiStatus(),
    });
  };
  ipcMain.handle('linux:video-encode-driver-status', () => videoEncodeDriverStatus());
  ipcMain.handle('linux:video-encode-driver-install', () => installVideoEncodeDriver({ status: videoEncodeDriverStatus }));
  // Merge a validated patch into the file. validateStartupFlagsPatch throws
  // on anything but known keys with exact values (the rejection reaches the
  // renderer as a failed invoke). Takes effect on the next launch only.
  ipcMain.handle('app:set-startup-flags', (_event, patch: unknown) => {
    const change = validateStartupFlagsPatch(patch);
    if (!IS_SMOKE_TEST) {
      writeStartupFlagsFile(STARTUP_FLAGS_PATH, { ...readStartupFlagsFile(STARTUP_FLAGS_PATH), ...change });
      // Turning hardware video encode (back) ON is the "try again" after an automatic lockout.
      if (change.linuxHwEncode === true && process.platform === 'linux') clearLinuxHwEncodeLedgerFile(LINUX_HW_ENCODE_LEDGER_PATH);
      if (change.linuxHwDecode === true && process.platform === 'linux') clearLinuxHwDecodeLedgerFile(LINUX_HW_DECODE_LEDGER_PATH);
    }
    // The gaming-video mode's runtime half (process priority during a call)
    // follows the saved value at once; only its Chromium switches wait for
    // the next launch.
    if (change.gamingVideo !== undefined) syncCallPriority({ enabled: change.gamingVideo });
    return startupFlagsState();
  });
  // Network proxy (proxy-settings.ts). Saved at once, applied on the next launch. The password goes to SecureStore, never to
  // the file and never back to the renderer (only "hasPassword").
  ipcMain.handle('proxy:get', () => proxyState());
  ipcMain.handle('proxy:set', async (_event, patch: unknown) => {
    const change = validateProxyConfig(patch);
    const pw = (patch as { password?: unknown }).password;
    if (IS_SMOKE_TEST) return proxyState();
    if (pw !== undefined) {
      if (!isValidProxySecret(pw)) throw new Error('proxy: bad password');
      if (pw === '') secureStore.delete(PROXY_PASSWORD_KEY); else secureStore.set(PROXY_PASSWORD_KEY, pw);
      await secureStore.whenDurable();
      passwordChangedSinceLaunch = true;
    }
    if (!change.username) { secureStore.delete(PROXY_PASSWORD_KEY); }
    writeProxyFile(PROXY_PATH, change);
    return proxyState();
  });
  // "Test": one TCP connection to the app's own API host through the proxy as it is SAVED (not the launch one).
  ipcMain.handle('proxy:test', async (_event, host: unknown) => {
    const saved = readProxyFile(PROXY_PATH);
    if (!saved.enabled) return { ok: false, error: 'Proxy is off' };
    const dest = typeof host === 'string' && /^[A-Za-z0-9.-]{1,253}$/.test(host) ? host : 'api.cipherline.chat';
    try {
      const s = await socks5Connect({ host: saved.host, port: saved.port, username: saved.username || undefined, password: saved.username ? readProxyPassword() : undefined }, dest, 443, 10000);
      s.destroy();
      return { ok: true };
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : 'failed' }; }
  });
  // The renderer says a call started / ended (CallPane mount / unmount).
  // Strict boolean — validateCallMediaActive throws on anything else.
  ipcMain.handle('call:set-media-active', (_event, active: unknown) => {
    syncCallPriority({ inCall: validateCallMediaActive(active) });
  });
  // The renderer says a SCREEN SHARE went live / ended (SidebarConference).
  // Drives the screen-share boost (./share-boost.ts): process priority and a
  // prevent-app-suspension power request, both released the moment this goes
  // false, the setting goes off, the renderer reloads or crashes, or we quit.
  ipcMain.handle('share:set-active', (event, active: unknown) => {
    syncCallPriority({ sharing: validateShareActive(active) });
    // (validateShareActive throws on a non-boolean, so `active` is one here.)
    // The share ended: audio can no longer be started until a new share is
    // authorized from the picker (capture-consent.ts liveShare). Only the END
    // is acted on; a renderer saying "live" grants nothing.
    if (active === false) captureConsent.endShare(event.sender.id);
    if (active === false) appAudio.endShare(event.sender.id);
  });
  // The renderer says OUR camera is published / off (ShareBoostGuard). Same
  // setting, same release rules as the share boost, but only the webcam's
  // Video Capture process is handled (./share-boost.ts BoostMode 'capture');
  // a share running at the same time upgrades it to the full scope, and the
  // share ending leaves the camera's. One boolean; anything else throws.
  ipcMain.handle('camera:set-active', (_event, active: unknown) => {
    syncCallPriority({ cameraLive: validateCameraActive(active) });
  });
  // The renderer saw the Linux hardware video encoder fail (linuxHwEncode.ts in src/utils): a hardware
  // encoder that went software mid-share, an H.264 High encoder that produced nothing, an encoder stall,
  // a codec drift. Only the kind word crosses; anything outside the allowlist is ignored, and a launch
  // that did not enable hardware encode has nothing to record. At most one ledger entry per launch.
  ipcMain.handle('linux-hw-encode:report-failure', (_event, kind: unknown): boolean => {
    if (process.platform !== 'linux') return false;
    if (!isLinuxHwEncodeFailureKind(kind)) return false;
    recordLinuxHwEncodeFailureNow(kind);
    return true;
  });
  // What has the screen right now (Windows)? Feeds the `fg_*` fields of the
  // share_fps / share_background call events. `sourceId` is the share's
  // capture source id, used only to say whether the foreground window is on
  // the SHARED monitor. Returns null off Windows / without the addon. Program
  // basename + booleans only - no titles, no handles (./share-foreground.ts).
  ipcMain.handle('share:get-foreground-info', (_event, sourceId: unknown) => {
    const id = validateForegroundRequest(sourceId);
    const addon = audioCaptureAddon;
    // Linux / macOS: there is nothing to ask (share-platform.ts) - say so
    // explicitly so the call events read fg_state "unavailable".
    if (process.platform !== 'win32') return foregroundAnswerWithoutAddon(process.platform);
    if (!addon || typeof addon.getForegroundInfo !== 'function') return null;
    let raw: unknown;
    try { raw = addon.getForegroundInfo(); } catch { return null; }
    let sharedScreenRect: ReturnType<typeof cleanRect> = null;
    const index = id !== null ? parseScreenSourceIndex(id) : null;
    if (index !== null && typeof addon.getScreenRectFromDeviceIndex === 'function') {
      try { sharedScreenRect = cleanRect(addon.getScreenRectFromDeviceIndex(index)); } catch { sharedScreenRect = null; }
    }
    return describeForeground({ raw, sourceId: id, sharedScreenRect, displayCount: screen.getAllDisplays().length });
  });
  // Quick Screen Share: the window that was in front when the shortcut was
  // pressed, as a capture source id from THIS process's own window list.
  // Takes NO arguments (nothing for a renderer to forge): the foreground was
  // read natively in the shortcut callback (noteGlobalShortcutPress), is
  // single-use and expires after a few seconds. null = fall back (nothing
  // captured / not Windows / old addon / Cipherline itself / desktop / window
  // not in the capturer's list). The matched source is put in the admission
  // list so audio:get-pid-from-source-id and the grant flow accept it like a
  // picker pick; the capture itself still needs a grant (capture:mint-grant).
  ipcMain.handle('share:quick-share-foreground', async (): Promise<string | null> => {
    const fg = quickShareForeground.take();
    if (!hasForegroundCandidate(fg)) return null;
    try {
      const sources = await desktopSources.request({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
      const id = resolveForegroundSource(fg, sources);
      if (id === null) return null;
      cachedDesktopSources = sources;
      return id;
    } catch (err) {
      console.warn('[QuickShare] foreground window lookup failed:', err instanceof Error ? err.message : err);
      return null;
    }
  });
  // "Restart Cipherline to apply". A normal quit (before-quit handlers run:
  // replay-cache flush, presence goodbye), not app.exit — then Electron's
  // relauncher starts the app again once this process has exited, so the new
  // instance does not collide with this one's single-instance lock.
  ipcMain.handle('app:relaunch', () => {
    if (IS_SMOKE_TEST) return;
    // A downloaded update + a relaunch: hand both to the installer in one step.
    // Otherwise electron-updater's quit hook starts the installer while
    // app.relaunch() starts the OLD build again, and the two race.
    if (UPDATER_ENABLED && updateState.phase === 'ready') {
      console.log('[Main/Updater] relaunch requested with an update downloaded — installing it');
      beginQuit('relaunch');
      updateQuit.begin();
      installRequested = true;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
      // No popup: the app closes, the installer runs, and it reopens itself
      // (quitAndInstall's forceRunAfter). Owner 2026-11-19.
      applyingUpdate.install(() => autoUpdater.quitAndInstall(true, true));
      return;
    }
    beginQuit('relaunch');
    // An AppImage has to be started from its own file (keyring-ipc.ts).
    app.relaunch(relaunchOptions(process.env, process.argv));
    // Let this reply reach the renderer before windows start closing (same
    // reason as updater:quit-and-install).
    setImmediate(() => app.quit());
  });

  // Per-frame capture timing, parsed from Chromium's own log (Settings →
  // Advanced → Capture timing log). null when the log is off or has too
  // little data yet. Reads only the newest 512 KB — a few thousand frames.
  // In-call performance helper (renderer CallPerformanceGuard): the CPU of
  // the calling renderer and of the GPU process (hardware decode runs there),
  // in percent of ONE core since the previous call (Electron's
  // app.getAppMetrics semantics). Read-only, numbers only, no arguments.
  ipcMain.handle('perf:get-process-cpu', (event) => {
    try {
      const pid = event.sender.getOSProcessId();
      const metrics = app.getAppMetrics();
      const pct = (m: Electron.ProcessMetric | undefined) =>
        (m && Number.isFinite(m.cpu.percentCPUUsage) ? m.cpu.percentCPUUsage : null);
      return {
        renderer: pct(metrics.find(m => m.pid === pid)),
        gpu: pct(metrics.find(m => m.type === 'GPU')),
      };
    } catch {
      return null;
    }
  });

  ipcMain.handle('screenshare:get-capture-timing', async (_event, frames: unknown) => {
    // Optional: how many newest polls to summarise (validated, never coerced).
    const polls = validateCaptureTimingWindow(frames);
    if (polls === null) return null;
    if (!CAPTURE_LOG_ENABLED || !CAPTURE_LOG_FILE) return null;
    try {
      const fh = await fs.promises.open(CAPTURE_LOG_FILE, 'r');
      try {
        const { size } = await fh.stat();
        const len = Math.min(size, 512 * 1024);
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, size - len);
        return parseCaptureTimingLog(buf.toString('utf8'), polls);
      } finally {
        await fh.close();
      }
    } catch {
      return null;
    }
  });

  // The addon's chunk callback, shared by the two ways a capture starts (audio:start-window-capture by pid,
  // audio:start-app-capture by app). `label` is for the log only: a pid for the first, "app" for the second -
  // never an application name.
  type AudioChunk = Parameters<Parameters<NonNullable<typeof audioCaptureAddon>['startCapture']>[2]>[0];
  const makeAudioChunkSink = (label: string) => {
    let chunkCount = 0;
    return (chunk: AudioChunk): void => {
      // The `in` check alone is the complete discriminant — `processExited` is
      // typed as the literal `true`, so the redundant `&& chunk.processExited`
      // that used to be here only broke narrowing: negating `A && B` leaves TS
      // unable to eliminate the exited variant, so every `chunk.data` /
      // `chunk.sampleRate` below failed to compile.
      if ('failed' in chunk) {
        // macOS: ScreenCaptureKit could not start or was stopped (Screen Recording
        // not granted, the user hit the system "Stop sharing" control, target not
        // found). Terminal — release the addon and tell the renderer why so it can
        // say something better than "no audio".
        console.warn(`[Main/Audio] capture failed (${chunk.reason}): ${chunk.message}`);
        audioCaptureAddon?.stopCapture();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('audio:capture-failed', { reason: chunk.reason });
        }
        return;
      }
      if ('processExited' in chunk) {
        // Phase K: the captured process exited mid-share. This is a terminal
        // signal from the native thread — it has already stopped itself, but
        // call stopCapture() anyway to release the addon's IAudioClient/tsfn
        // deterministically from here rather than relying on the native
        // thread's own cleanup ordering.
        console.log(`[Main/Audio] capture target ${label} exited — ending capture (chunks delivered=${chunkCount})`);
        audioCaptureAddon?.stopCapture();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('audio:capture-process-exited');
        }
        return;
      }
      chunkCount++;
      if (chunkCount === 1 || chunkCount % 200 === 0) {
        console.log(`[Main/Audio] chunks=${chunkCount} sr=${chunk.sampleRate} ch=${chunk.channels} bytes=${chunk.data.byteLength}`);
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        // Convert Buffer to a standalone ArrayBuffer before sending.
        // Node.js Buffers are allocated from a pool and may have byteOffset > 0.
        // When contextBridge clones the data into the renderer world it preserves
        // the underlying ArrayBuffer (the whole pool), not just the Buffer's slice —
        // so the renderer would see wrong byteLength/byteOffset. Slicing here
        // creates a new, correctly-sized ArrayBuffer with byteOffset = 0.
        const buf = chunk.data;
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        mainWindow.webContents.send('audio:chunk', {
          sampleRate: chunk.sampleRate,
          channels:   chunk.channels,
          data:       ab,
        });
      }
    };
  };

  ipcMain.handle('audio:start-window-capture', async (event, pid: number, mode: 'include' | 'exclude' = 'include', grantToken?: unknown) => {
    if (!audioCaptureAddon || !(await nativeAudioCaptureReady())) {
      console.warn(`[Main/Audio] start-window-capture called but the native addon is not loaded/supported (addonLoaded=${!!audioCaptureAddon})`);
      return false;
    }
    if (!Number.isInteger(pid) || pid <= 0 || (mode !== 'include' && mode !== 'exclude')) {
      console.warn('[Main/Audio] Refusing a malformed capture request');
      return false;
    }
    // Confine capture to exactly the two shapes the app uses, and never an
    // arbitrary renderer-supplied PID:
    //   'exclude' + our own pid  - a screen share's system audio minus Cipherline
    //   'include' + a picker-offered app's pid (resolved by
    //             audio:get-pid-from-source-id above; may be our own window)
    // 'exclude' of anyone else's tree would be whole-system audio too.
    const shapeOk = mode === 'exclude' ? pid === process.pid : capturedApprovedPids.has(pid);
    if (!shapeOk) {
      console.warn(`[Main/Audio] Refusing capture of unapproved pid=${pid} mode=${mode}`);
      return false;
    }
    // Authorization, with NO dialog (owner decision 2026-10-31: enabling audio
    // in Cipherline's own UI just starts it). The start needs a valid, trusted
    // grant minted for this very source when audio was turned on, and a share
    // started from our picker must be live; otherwise it is refused silently
    // (the renderer shows its usual "audio could not be started" notice).
    const decision = captureConsent.authorizeAudio(
      event.sender.id, grantToken,
      (sourceId) => {
        if (mode === 'exclude') return sourceId.startsWith('screen:');
        try { return audioCaptureAddon?.getPidFromSourceId(sourceId) === pid; } catch { return false; }
      },
    );
    if (!decision.allowed) {
      console.warn(`[Capture] audio capture refused (${decision.why}, grant=${decision.grant})`);
      return false;
    }
    audioCaptureAddon.startCapture(pid, mode, makeAudioChunkSink(`pid=${pid}`));
    console.log(`[Main/Audio] startCapture requested pid=${pid} mode=${mode}`);
    return true;
  });

  ipcMain.handle('audio:stop-window-capture', () => {
    if (!audioCaptureAddon) return;
    audioCaptureAddon.stopCapture();
  });

  // ── Linux, Wayland window shares: audio from one APPLICATION ──────────────────────────────────
  // The portal gives a window no pid, so the picker offers the apps that are playing audio right now
  // instead (app-audio.ts for the rules; src-native/audio_capture_linux.cc listApps() / 'app' mode).
  //
  // Listing: the NAMES go to the renderer (the sharer's own machine, to fill the picker's list) as
  // opaque handles main issues; they are never logged - only a count, and only when it changes.
  let lastListedAppCount = -1;
  ipcMain.handle('audio:list-apps', async (event) => {
    if (process.platform !== 'linux' || !captureViaPortal()) return [];
    if (!audioCaptureAddon || typeof audioCaptureAddon.listApps !== 'function' || !(await nativeAudioCaptureReady())) return [];
    // Off the main thread, with a deadline (addon-offload.ts): a wedged PipeWire answers "[]" late, not a frozen UI.
    // appAudio.list only calls fetch when its own per-window cache is stale, so the answer is fetched first and
    // handed over; a failed fetch is an empty list (and is not cached as one by the offload).
    let fetched: unknown = [];
    if (pipewireOffload?.usable) fetched = (await pipewireOffload.listApps(process.pid)) ?? [];
    const apps = appAudio.list(event.sender.id, () => {
      if (pipewireOffload?.usable) return fetched;
      try { return audioCaptureAddon?.listApps?.(process.pid); } catch { return []; }
    });
    if (apps.length !== lastListedAppCount) {
      lastListedAppCount = apps.length;
      console.log(`[Main/Audio] ${apps.length} application(s) playing audio (window share picker)`);
    }
    return apps;
  });

  // Starting: needs a handle main issued to THIS window and the same share grant every audio start
  // needs (a live WINDOW share). The renderer supplies no pid and no application name - only the
  // handle - and Cipherline's own process tree stays excluded inside the addon.
  ipcMain.handle('audio:start-app-capture', async (event, handle: unknown, grantToken?: unknown) => {
    if (!audioCaptureAddon || !(await nativeAudioCaptureReady())) {
      console.warn(`[Main/Audio] start-app-capture called but the native addon is not loaded/supported (addonLoaded=${!!audioCaptureAddon})`);
      return false;
    }
    const decision = authorizeAppStart(
      { platform: process.platform, viaPortal: captureViaPortal(), appAudio, consent: captureConsent },
      event.sender.id, handle, grantToken,
    );
    if (!decision.ok) {
      console.warn(`[Capture] app audio refused (${decision.why}${decision.detail ? `, ${decision.detail}` : ''})`);
      return false;
    }
    audioCaptureAddon.startCapture(process.pid, 'app', makeAudioChunkSink('app'), decision.key);
    console.log('[Main/Audio] startCapture requested mode=app');
    return true;
  });

  // ── Auto-updates (production only) ────────────────────────────────────
  // Feed URL is baked into the build by electron-builder via the `publish`
  // block in package.json (https://updates.cipherline.chat). The updater
  // fetches <channel>.yml AND its detached Ed25519 signature <channel>.yml.sig
  // (verified before the manifest is used, every platform — see
  // signed-update-provider.ts), checks the installer's SHA512 against that
  // manifest (and on Windows the Authenticode publisher; on macOS Squirrel's
  // code-signature check), downloads in the background, and installs on next
  // quit or on "Restart & install".
  //
  // POLICY: the update always completes IN THE APP. A failure while an update
  // is in flight is retried automatically with backoff (pending/ cache cleared
  // first, so every retry is a full download), the UI stays in-app
  // (`retrying` → `failed` with a Retry button), and a real signature
  // rejection stops retrying and says "couldn't be verified" — still with no
  // browser link. Only Linux (an AppImage cannot always replace itself) falls
  // back to a download link once retries are spent. The full lifecycle is
  // pushed to the renderer over `update:state`; updater-state.ts's pure
  // functions decide what each event means (read its module doc first).
  //
  // Channel selection: autoUpdater.channel picks which manifest to fetch.
  //   'latest'  → latest.yml / latest-mac.yml (the default; what real users see).
  //   'staging' → staging.yml / staging-mac.yml (only opt-in clients).
  // The choice is persisted via secureStore under 'updateChannel' so it
  // survives restarts. Renderer flips it via the `updater:set-channel` IPC
  // (from the Settings → Advanced tab).
  //
  // The MIN_CLIENT_VERSION gate on the server is the *enforcement* layer —
  // this path is just the convenient happy-path delivery mechanism.
  type UpdateChannel = 'latest' | 'staging';
  const readChannel = (): UpdateChannel => {
    try {
      const v = secureStore.get('updateChannel');
      if (v === 'staging' || v === 'latest') return v;
      // No explicit preference stored — infer from the running version.
      // Prerelease builds (e.g. 1.0.5-staging.51) default to the staging
      // channel so they don't immediately "downgrade" to the latest stable.
      return app.getVersion().includes('-') ? 'staging' : 'latest';
    } catch {
      return app.getVersion().includes('-') ? 'staging' : 'latest';
    }
  };

  // ── Windows: Electron → Cipherline Next move cohort ──
  // The page decides (it holds the user/device ids; src/utils/nextMoveCohort.ts) from the server's
  // client-status and tells us over `updater:set-next-move-cohort`. We keep the last answer for
  // NEXT_MOVE_COHORT_TTL_MS so a device that stops hearing from the server stops moving, and every
  // refusal below is fail-closed: no answer / stale / false → read `<channel>-next.yml` (Electron)
  // and never hand a profile over. Only `<channel>-move.yml` names the Next installer.
  const NEXT_MOVE_COHORT_TTL_MS = 72 * 60 * 60 * 1000;
  const nextMoveCohort = (): boolean => {
    if (process.platform !== 'win32') return false;
    try {
      const raw = secureStore.get('nextMoveCohort');
      const o = typeof raw === 'string' ? JSON.parse(raw) as { v?: unknown; at?: unknown } : null;
      return !!o && o.v === true && typeof o.at === 'number' && Date.now() - o.at >= 0 && Date.now() - o.at < NEXT_MOVE_COHORT_TTL_MS;
    } catch { return false; }
  };

  // Cached so a renderer that mounts after the event already fired (a
  // reload, or a fresh window on reconnect) can ask for the current state
  // instead of missing it — same cold-start problem pendingDeepLinkCode
  // solves for deep links, below.
  let updateState: UpdateStateT = { phase: 'idle' };
  const pushUpdateState = (next: UpdateStateT) => {
    updateState = next;
    console.log('[Main/Updater] state ->', JSON.stringify(next));
    mainWindow?.webContents.send('update:state', next);
  };
  // Captured from the public `update-available` event so the error handler
  // below can build the LINUX-only manual-download link WITHOUT reaching into
  // electron-updater's internals (its `updateInfoAndProvider` field exists
  // but is `protected`, not part of the public API, and not something to
  // depend on surviving a version bump). Cleared once we know we don't need
  // it, so a later unrelated error can't accidentally reuse a stale list.
  let lastKnownUpdateFiles: UpdateFileInfoT[] | null = null;
  // Which Linux package this is (AppImage / .deb / other), read the way electron-updater picks its
  // own updater: `package-type` in resources, `$APPIMAGE`. A .deb gets a .deb download link when its
  // pkexec install fails; an AppImage the AppImage link; anything else none. Read once, lazily.
  let linuxPackageCache: LinuxPackageKind | null = null;
  const readLinuxPackage = (): LinuxPackageKind => {
    if (process.platform !== 'linux') return 'other';
    if (linuxPackageCache) return linuxPackageCache;
    let typeFile: string | null = null;
    try { typeFile = fs.readFileSync(path.join(process.resourcesPath, 'package-type'), 'utf8'); } catch { /* not a package install */ }
    return (linuxPackageCache = linuxPackageKind(process.env.APPIMAGE, typeFile));
  };

  // ── In-app retry bookkeeping (policy: electron/updater-state.ts) ──
  // Failures for `failureVersion` in this session; reset on a new version, a
  // finished download, or a user-initiated Retry.
  let updateFailures = 0;
  let failureVersion: string | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  // Set by "Restart & install". An `error` while it is set is an INSTALL
  // failure: the window was hidden for the installer and must come back.
  let installRequested = false;
  const cancelScheduledRetry = () => {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  };

  // ── Barrier: everything below this point reads SecureStore synchronously ──
  //
  // readChannel() (right below), the login-item default, the start-minimized
  // and minimize-to-tray preferences and the game ignore/custom lists all call
  // secureStore.get() on this stack with no await of their own. They were safe
  // only because _doInitialize() ran synchronously; with real yield points that
  // safety is gone, and the failure mode is silent-and-wrong, not loud:
  // an un-awaited get() returns null for every key, so a user who opted into
  // the staging update channel is quietly moved back to latest, a user who
  // turned "start with Windows" OFF has it turned back on, and the game
  // ignore-list comes back empty (the "I ignored it and it came right back"
  // bug). One barrier here fixes all of them and preserves the ORIGINAL
  // ordering exactly — createWindow() already ran strictly after init before.
  //
  // Rejection is folded into a boolean rather than thrown: an init failure is
  // already logged by the .catch() on storeReady, and it must not cost the
  // user their window. Consumers below check `storeOk` before touching the
  // store, because SecureStore.get()/keys() now throw rather than lie when the
  // store never initialized.
  const storeOk = await storeReady.then(() => true, () => false);
  if (!storeOk) console.warn('[Main] SecureStore unavailable — startup preferences fall back to defaults');
  // Staging lock: settle the remembered unlock now that the store can be read
  // (no-op when not enforced, which includes the smoke test).
  loadRememberedStagingUnlock();

  // Configured once, a few seconds after the window exists (see below) or on
  // the first updater IPC, whichever comes first — not before the window.
  let updaterConfigured = false;
  // True once configureUpdater() has put the manifest-signature provider in
  // place (signed-update-provider.ts). If that ever fails, a channel whose
  // signature is REQUIRED on this platform refuses to check at all rather
  // than fall back to electron-updater's unverified provider.
  let manifestCheckInstalled = false;
  const manifestChannel = (): ManifestChannel => releaseChannelOf(autoUpdater.channel);

  /**
   * checkForUpdates() with the auto-download it starts HANDLED. With
   * autoDownload on, electron-updater returns the download as
   * `result.downloadPromise` and nothing ever attaches a handler to it, so a
   * failed download — already delivered to the 'error' listener below — ALSO
   * surfaced as a main-process unhandledRejection, which the crash reporter
   * records as a crash ("Cipherline closed unexpectedly" on the next boot).
   * Every check goes through here; updater.wiring.test.ts pins that
   * (behaviour: update-check.test.ts).
   */
  const checkForUpdatesHandled = createHandledUpdateCheck({
    blocked: () => (!manifestCheckInstalled && isManifestSignatureRequired(REQUIRE_MANIFEST_SIG[manifestChannel()], process.platform)
      ? new ManifestVerificationError('verifier-unavailable', `${manifestChannel()}.yml`)
      : null),
    emitError: (err) => { autoUpdater.emit('error', err); }, // same path as a rejected manifest: failed(verify) in the UI
    check: () => autoUpdater.checkForUpdates(),
    onDownloadRejected: (e) => {
      // The 'error' listener has already logged it and chosen the next step
      // (backoff retry); this breadcrumb says the download promise itself was
      // the one that rejected, and that it was handled.
      const net = networkErrorCode(e);
      console.warn(`[Main/Updater] auto-download rejected (handled)${net ? ` ${net}` : ''}`);
      freezeMonitor.event('updater:download-rejected', 0, toDiagnosticDetail(`code=${updaterErrorCode(e)}`));
    },
  });

  /**
   * Delete electron-updater's `pending/` download directory, so the next
   * attempt is a fresh, full download — never a resume of, or a differential
   * patch against, whatever a failed attempt left behind. electron-updater
   * already does this itself after most failures; doing it again before a
   * retry covers the ones it doesn't (a crash, a kill mid-download). The
   * directory name comes from the app-update.yml baked into this build and is
   * validated as a single path segment (parseUpdaterCacheDirName).
   */
  const pendingCacheDir = async (): Promise<string | null> => {
    const yml = await fs.promises.readFile(path.join(process.resourcesPath, 'app-update.yml'), 'utf8').catch(() => null);
    const dirName = parseUpdaterCacheDirName(yml);
    return dirName ? pendingUpdateCacheDir(process.platform, process.env, os.homedir(), dirName, path.join) : null;
  };
  const clearPendingUpdateCache = async (): Promise<void> => {
    try {
      const dir = await pendingCacheDir();
      if (!dir) {
        console.warn('[Main/Updater] updater cache dir name unknown — not clearing pending/ before retry');
        return;
      }
      await fs.promises.rm(dir, { recursive: true, force: true });
      console.log('[Main/Updater] cleared the pending update cache before retrying');
    } catch (e) {
      console.warn('[Main/Updater] could not clear the pending update cache:', (e as Error)?.message || e);
    }
  };
  /** A previous session left a finished download in electron-updater's cache (a hint only: the check re-verifies it). */
  const hasPendingDownload = async (): Promise<boolean> => {
    try {
      const dir = await pendingCacheDir();
      if (!dir) return false;
      await fs.promises.access(path.join(dir, 'update-info.json'));
      return true;
    } catch { return false; }
  };

  /**
   * Start another update attempt: an automatic retry (from the backoff timer)
   * or the user's Retry. Re-checking — rather than calling downloadUpdate()
   * directly — re-reads the manifest too, so a retry also recovers from a
   * release that was re-published in the meantime.
   */
  const runUpdateRetry = async (trigger: 'auto' | 'user' | 'periodic'): Promise<void> => {
    cancelScheduledRetry();
    if (!UPDATER_ENABLED) return;
    configureUpdater();
    const s = updateState;
    // A check started elsewhere (the 4-hour timer, a channel switch) is
    // already downloading: nothing to retry, and clearing pending/ under a
    // live download would break it.
    if (s.phase === 'available' || s.phase === 'downloading' || s.phase === 'ready') return;
    if (trigger === 'auto' && s.phase !== 'retrying') return;
    if (trigger === 'user' || trigger === 'periodic') updateFailures = 0;
    freezeMonitor.event('updater:retry', 0, `trigger=${trigger} after=${updateFailures} failures`);
    console.log(`[Main/Updater] retrying (${trigger}) after ${updateFailures} failure(s)`);
    await clearPendingUpdateCache();
    // Back to an in-flight phase BEFORE asking, so that if the re-check itself
    // fails it counts as this attempt failing (-> next backoff step) rather
    // than an idle-time blip that would be dropped.
    if (s.phase !== 'idle') pushUpdateState({ phase: 'available', version: s.version });
    try {
      await checkForUpdatesHandled();
    } catch {
      /* the 'error' listener has recorded it and decided the next step */
    }
  };

  // ── When we check, and how a finished download gets installed ──
  // Policy and the reasons for it: update-check-scheduler.ts and
  // update-install.ts (read their module docs first). This is only wiring.
  let sawDownloadProgress = false; // reset per `update-available`; false at `update-downloaded` = served from the cache
  // (updaterErrorCode: net-error.ts — a `net::ERR_*` carries no `.code`, so it
  // used to log as `code=none`; now it names the net error.)
  const updateScheduler = new UpdateCheckScheduler({
    now: () => Date.now(),
    isOnline: () => net.isOnline(),
    canCheck: () => {
      const p = updateState.phase;
      // Already fetching, or already holding a download: a check would only
      // re-announce it. (A failed attempt is retried by run() below.)
      if (p === 'available' || p === 'downloading' || p === 'retrying') return 'update-in-progress';
      if (p === 'ready') return 'update-ready';
      if (p === 'manual') return 'update-manual';
      return null;
    },
    run: async (reason: CheckReason) => {
      configureUpdater();
      const s = updateState;
      if ((reason === 'interval' || reason === 'online' || reason === 'resume') && s.phase === 'failed' && s.stage !== 'verify') {
        // A failed download/install is retried from scratch on its own, instead of waiting for a click.
        await runUpdateRetry('periodic');
        return 'retried-after-failure';
      }
      const r = await checkForUpdatesHandled();
      if (!r) return 'inactive';
      return r.isUpdateAvailable ? `available version=${toDiagnosticDetail(String(r.updateInfo.version), 40)}` : 'not-available';
    },
    describeError: (e) => `error code=${updaterErrorCode(e)}`,
    log: (line) => console.log(`[Main/Updater] ${line}`),
    record: (reason, result) => freezeMonitor.event('updater:check', 0, toDiagnosticDetail(`reason=${reason} result=${result} phase=${updateState.phase}`)),
  });
  // ── Electron → Cipherline Next hand-over (electron/next-handover.ts) ──
  let nextHandoverTimer: ReturnType<typeof setTimeout> | null = null;
  {
    const leftover = path.join(app.getPath('userData'), NEXT_HANDOVER_FILE);
    clearLeftoverExport({
      exists: () => fs.existsSync(leftover),
      remove: () => fs.rmSync(leftover, { force: true }),
      log: (m) => console.log(`[Main/Handover] ${m}`),
    });
  }
  const collectHandoverRows = (): Promise<unknown> => new Promise((resolve, reject) => {
    const win = mainWindow;
    if (!win || win.isDestroyed()) { reject(new Error('no window')); return; }
    const nonce = nodeCrypto.randomUUID();
    const onRows = (event: Electron.IpcMainEvent, n: unknown, rows: unknown) => {
      if (n !== nonce || event.sender !== win.webContents) return;
      clearTimeout(t);
      ipcMain.removeListener('handover:rows', onRows);
      resolve(rows);
    };
    const t = setTimeout(() => { ipcMain.removeListener('handover:rows', onRows); reject(new Error('timeout')); }, 20_000);
    ipcMain.on('handover:rows', onRows);
    win.webContents.send('handover:collect', nonce);
  });
  const startNextHandover = (downloaded: unknown) => {
    autoUpdater.autoInstallOnAppQuit = false;
    const file = typeof downloaded === 'string' ? downloaded : '';
    if (!file || !path.isAbsolute(file) || !fs.existsSync(file)) {
      console.warn('[Main/Handover] Next installer missing after download; not handing over');
      return;
    }
    if (nextHandoverTimer) return;
    const userData = app.getPath('userData');
    const attempt = async () => {
      nextHandoverTimer = null;
      // Re-checked at the moment of no return: a rollback must stop a pending hand-over.
      if (!nextMoveCohort()) { console.warn('[Main/Handover] move cohort withdrawn; not handing over'); return; }
      const r = await runHandover(file, {
        isBusy: () => callMediaActive || sharingActive || cameraLiveActive,
        collectRows: collectHandoverRows,
        destroyWindows: () => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy(); },
        flushVaultSync: () => secureStore.flush(),
        readVaultSync: () => { try { return fs.readFileSync(path.join(userData, 'secure-store.json')); } catch { return null; } },
        readAttemptsSync: () => { try { return fs.readFileSync(path.join(userData, NEXT_HANDOVER_ATTEMPTS_FILE), 'utf8'); } catch { return null; } },
        writeAttemptsSync: (body) => fs.writeFileSync(path.join(userData, NEXT_HANDOVER_ATTEMPTS_FILE), body, { mode: 0o600 }),
        writeExportSync: (body) => {
          const dst = path.join(userData, NEXT_HANDOVER_FILE);
          fs.writeFileSync(dst + '.tmp', body, { mode: 0o600 });
          fs.renameSync(dst + '.tmp', dst);
        },
        removeExportSync: () => fs.rmSync(path.join(userData, NEXT_HANDOVER_FILE), { force: true }),
        spawnInstaller: (exe, args) => {
          // A spawn that fails (blocked, needs elevation, file gone) gives the child NO pid and reports through an
          // 'error' event that nobody would see once the app exits right after. Say so now: that is a failed hand-over,
          // not a started one (three silent ones used the owner's attempts up on 2026-12-19 with Next never installed).
          const child = spawnChild(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
          child.on('error', (e) => { console.warn('[Main/Handover] installer spawn error:', (e as NodeJS.ErrnoException)?.code ?? e); });
          if (child.pid === undefined) throw new Error('the Next installer did not start');
          child.unref();
        },
        exit: () => app.exit(0),
        now: () => Date.now(),
        log: (m) => { console.log(`[Main/Handover] ${m}`); freezeMonitor.event('handover:log', 0, toDiagnosticDetail(m.slice(0, 160))); },
      });
      freezeMonitor.event('handover:attempt', 0, toDiagnosticDetail(`result=${r}`));
      if (r === 'busy' || r === 'no_rows') nextHandoverTimer = setTimeout(() => { void attempt(); }, 60_000);
      // The windows are already gone: come back as a normal Electron session.
      if (r === 'failed') { app.relaunch(); app.exit(0); }
    };
    nextHandoverTimer = setTimeout(() => { void attempt(); }, 5_000);
  };
  /**
   * macOS: Squirrel.Mac cannot replace a bundle that runs from a disk image, a
   * translocated copy or a read-only folder; it fails AFTER the quit and the old
   * app relaunches, so the same update is offered again (owner 2026-12-12).
   * True = do not hand over; the user is told once per session and offered the move.
   */
  let macLocationPromptShown = false;
  const macInstallBlocked = (): boolean => {
    if (process.platform !== 'darwin') return false;
    const v = checkMacInstallLocation({
      exePath: app.getPath('exe'),
      isWritable: (p) => { try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; } },
    });
    if (v.ok) return false;
    console.warn(`[Main/Updater] install blocked: macOS cannot replace the app here (${v.problem})`);
    freezeMonitor.event('updater:install-blocked', 0, toDiagnosticDetail(`problem=${v.problem}`));
    if (!macLocationPromptShown) {
      macLocationPromptShown = true;
      const t = macInstallProblemText(v.problem);
      const opts: Electron.MessageBoxOptions = {
        type: 'info', title: t.title, message: t.title, detail: t.detail,
        buttons: ['Move to Applications', 'Not now'], defaultId: 0, cancelId: 1, noLink: true,
      };
      const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      void (parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts)).then((r) => {
        if (r.response !== 0) return;
        try { app.moveToApplicationsFolder(); } catch (err) {
          console.warn('[Main/Updater] moveToApplicationsFolder failed:', err instanceof Error ? err.message : String(err));
        }
      });
    }
    return true;
  };
  const installCoordinator = new UpdateInstallCoordinator({
    appVersion: () => app.getVersion(),
    now: () => Date.now(),
    uptimeMs: () => process.uptime() * 1000,
    inCall: () => callMediaActive,
    isQuitting: () => sessionLifecycle.isQuitting,
    fs,
    attemptPath: () => path.join(app.getPath('userData'), INSTALL_ATTEMPT_FILE),
    beginQuit: (trigger) => beginQuit(trigger),
    markInstallRequested: () => { installRequested = true; updateQuit.begin(); },
    // Nothing is shown while the update installs: the app just closes and the
    // installer reopens it on the new version (forceRunAfter). Owner 2026-11-19:
    // "what about just opening it after it was closed?" - no popup, no splash,
    // no hold.
    showInstallingUi: () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
    },
    installBlocked: () => macInstallBlocked(),
    quitAndInstall: () => autoUpdater.quitAndInstall(true, true),
    // Next tick (never held back).
    defer: (fn) => applyingUpdate.install(fn),
    onInstallStalled: () => autoUpdater.emit('error', new Error('the update installer did not take over in time')),
    log: (line) => console.log(line),
    record: (name, detail) => freezeMonitor.event(name, 0, toDiagnosticDetail(detail)),
  });
  /** The install could not start (or never quit us): drop the splash; the error listener restores the window. */
  const dismissInstallingUi = () => {
    applyingUpdate.dismiss();
    if (installerSplash && !installerSplash.isDestroyed()) installerSplash.close();
    installerSplash = null;
    splashReady = false;
    splashLatestPct = 0;
  };
  onWindowReopened = (hiddenForMs) => {
    if (!UPDATER_ENABLED || updateState.phase !== 'ready') return;
    installCoordinator.onWindowReopened(updateState.version, hiddenForMs);
  };
  /** Begin the schedule once the window exists (called after createWindow). */
  const startUpdateSchedule = async () => {
    if (!UPDATER_ENABLED) return;
    installCoordinator.settleAtBoot();
    // A finished download from last session is installed ASAP, so look at once.
    const cached = await hasPendingDownload();
    console.log(`[Main/Updater] schedule: startup check ${cached ? 'now (a download is cached)' : 'in 5s'}, then every 60 min, on wake and when the network returns`);
    updateScheduler.start({ startupDelayMs: cached ? 0 : undefined });
    power.onPhase((phase) => { if (phase === 'resume') updateScheduler.noteResume(); });
  };

  const configureUpdater = () => {
    if (!UPDATER_ENABLED || updaterConfigured) return;
    updaterConfigured = true;
    const initialChannel = readChannel();
    // Windows: `<channel>-next.yml`, the feed that may deliver Cipherline Next (next-handover.ts feedChannelFor).
    autoUpdater.channel = feedChannelFor(initialChannel, process.platform, nextMoveCohort());
    autoUpdater.allowPrerelease = initialChannel === 'staging';
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    // ── HIGH-1 partial mitigation: shrink what a compromised update ORIGIN
    // can do, until Authenticode/notarized signing makes the origin
    // non-load-bearing.
    //
    // The unmitigated part: `provider: "generic"` fetches `latest.yml` and the
    // installer from the same host, so the sha512 in the manifest proves the
    // bytes arrived intact and nothing about who built them — UNLESS the
    // manifest itself is signed: see the update-manifest signature provider
    // installed below, which is what closes this on Linux. electron-updater's
    // Windows integrity check IS Authenticode publisher verification and needs
    // BOTH a signed binary and a publisherName in the installer's
    // app-update.yml. That name is deliberately NOT in package.json: signed
    // builds get it from `--config.win.azureSignOptions.publisherName` at
    // package time (release-stable.yml always; release-desktop.yml only when
    // the Azure signing secrets are present), which electron-builder copies
    // into app-update.yml. An unsigned build carries none and is not pinned —
    // a publisherName on an unsigned build bricks its auto-update (see
    // src/utils/electronBuilderConfig.test.ts).
    //
    // None of the three lines below substitutes for that. They remove the
    // easiest things a hostile `latest.yml` can ask this client to do.
    //
    // No downgrades. electron-updater defaults this to false already, but the
    // default flips to true implicitly if `allowPrerelease` is ever set via
    // channel config, and the consequence here is specific: a compromised
    // origin could otherwise serve an OLDER, known-vulnerable Cipherline and
    // have every client install it as an "update". Pin it explicitly.
    autoUpdater.allowDowngrade = false;
    // …except the one-way 1.0.x → 0.1.x launch renumbering, which would
    // otherwise strand every beta install on 1.0.x (renumber-bridge.ts).
    installRenumberBridge(autoUpdater, () => app.getVersion(), (m) => console.log(m));
    // No differential/blockmap download path. It is a second, more complex
    // parser fed by the same untrusted origin (a `.blockmap` whose contents
    // steer ranged reads and reassembly), bought for bandwidth we do not need.
    autoUpdater.disableDifferentialDownload = true;
    // No NSIS web-installer path. A hostile `latest.yml` should not be able to
    // select an install flow that fetches further payloads of its choosing.
    autoUpdater.disableWebInstaller = true;

    // electron-updater's own log lines ("Cannot rename temp file…", "Found
    // version…", the download URL) are the most useful evidence when an update
    // fails, and its default logger is a bare console that a packaged Windows
    // app sends nowhere. Route them through the diagnostics scrubber (the
    // installer path is under the user's profile) to the console, and record
    // warnings/errors in the Performance log (freeze-monitor events, included
    // in "Report a problem").
    const scrubUpdaterText = (m: unknown): string =>
      diagScrubber().text(m instanceof Error ? (m.stack || m.message) : String(m ?? ''), 2000);
    const updaterLog = {
      info: (m: unknown) => console.log(`[Main/Updater] ${scrubUpdaterText(m)}`),
      warn: (m: unknown) => {
        const t = scrubUpdaterText(m);
        console.warn(`[Main/Updater] ${t}`);
        freezeMonitor.event('updater:warn', 0, toDiagnosticDetail(t));
      },
      error: (m: unknown) => {
        const t = scrubUpdaterText(m);
        console.error(`[Main/Updater] ${t}`);
        freezeMonitor.event('updater:log-error', 0, toDiagnosticDetail(t));
      },
      debug: (m: unknown) => console.log(`[Main/Updater] (debug) ${scrubUpdaterText(m)}`),
    };
    autoUpdater.logger = updaterLog;

    // Windows: replace electron-updater's Authenticode check with the same
    // check (win-helper.exe verify -> WinVerifyTrust, no PowerShell) under a realistic timeout — see authenticode-verify.ts for why the
    // default's hard 20 s, run while a scanner is busy with the brand-new
    // ~130 MB installer, is the leading suspect for staging.157's fallback.
    // parseDn is resolved from electron-updater's own location so the DN
    // matching is upstream's. If anything here fails, the default verifier
    // is replaced by one that refuses (never "no verifier").
    if (process.platform === 'win32') {
      try {
        const updaterDir = path.dirname(require.resolve('electron-updater'));
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { parseDn } = require(require.resolve('builder-util-runtime', { paths: [updaterDir] })) as {
          parseDn: (dn: string) => Map<string, string>;
        };
        if (typeof parseDn !== 'function') throw new Error('builder-util-runtime has no parseDn');
        (autoUpdater as unknown as { verifyUpdateCodeSignature: (names: string[], file: string) => Promise<string | null> })
          .verifyUpdateCodeSignature = createAuthenticodeVerifier({
            execFile: (file, args, options, cb) => {
              execFile(file, args, options, (err, stdout, stderr) => cb(err, String(stdout), String(stderr)));
            },
            helperPath: winHelperBinary,
            parseDn,
            normalizePath: path.win32.normalize,
            baseEnv: process.env,
            log: updaterLog,
          });
      } catch (e) {
        // NOT electron-updater's default verifier: that one starts PowerShell (the pattern this build removed). Fail CLOSED
        // instead: every update is refused as "check unavailable" (retryable) until a build that can verify arrives.
        console.error('[Main/Updater] could not install the Authenticode verifier; updates will be refused:', (e as Error)?.message || e);
        freezeMonitor.event('updater:verifier-unavailable', 0);
        (autoUpdater as unknown as { verifyUpdateCodeSignature: (names: string[], file: string) => Promise<string | null> })
          .verifyUpdateCodeSignature = async () => {
            const err = new Error('Could not check the update\'s signature: the verifier is unavailable') as Error & { code: string };
            err.code = 'ERR_UPDATER_SIGNATURE_CHECK_UNAVAILABLE';
            throw err;
          };
      }
    }

    // ── Update-manifest signature, ALL platforms (the only signature on Linux) ──
    // electron-updater trusts <channel>.yml for the version and the sha512 of
    // every installer; on Linux (AppImage, and .deb via DebUpdater + pkexec)
    // nothing else is signed. The provider below verifies <manifest>.sig over
    // the exact bytes before electron-updater parses them, and throws
    // ERR_UPDATER_MANIFEST_SIGNATURE out of the check on a rejection — no
    // update-available, no download. Keys + per-channel enforcement and the
    // rollout order: update-manifest-keys.ts. Seam: signed-update-provider.ts.
    try {
      // GenericProvider is not re-exported from electron-updater's index; this
      // is the same module its own providerFactory instantiates for `generic`.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { GenericProvider } = require('electron-updater/out/providers/GenericProvider') as { GenericProvider: GenericProviderCtor };
      if (typeof GenericProvider !== 'function') throw new Error('electron-updater has no GenericProvider');
      const SignedProvider = withManifestSignatureCheck(GenericProvider, {
        keysFor: (ch) => UPDATE_MANIFEST_PUBLIC_KEYS[ch],
        requiredFor: (ch) => isManifestSignatureRequired(REQUIRE_MANIFEST_SIG[ch], process.platform),
        report: (r) => {
          const { event, detail } = describeManifestReport(r);
          freezeMonitor.event(event, 0, toDiagnosticDetail(detail));
          (r.decision.accept ? console.log : console.error)(`[Main/Updater] ${event} ${detail}`);
        },
      });
      // Same feed URL electron-builder bakes into app-update.yml (pinned equal
      // by updaterState.test.ts); app-update.yml is still read for the cache
      // dir and the Windows publisherName.
      autoUpdater.setFeedURL({ provider: 'custom', updateProvider: SignedProvider, url: UPDATE_BASE_URL } as unknown as Parameters<AppUpdater['setFeedURL']>[0]);
      manifestCheckInstalled = true;
    } catch (e) {
      console.error('[Main/Updater] could not install the update-manifest signature check:', (e as Error)?.message || e);
      freezeMonitor.event('updater:manifest-check-unavailable', 0);
    }

    autoUpdater.on('update-available', (info) => {
      lastKnownUpdateFiles = info.files ?? null;
      if (failureVersion !== info.version) { failureVersion = info.version; updateFailures = 0; }
      cancelScheduledRetry(); // a fresh attempt is already under way
      sawDownloadProgress = false;
      pushUpdateState(onUpdateAvailable(info));
    });
    autoUpdater.on('download-progress', (progress) => {
      sawDownloadProgress = true;
      pushUpdateState(onDownloadProgress(updateState, progress));
    });
    autoUpdater.on('update-downloaded', (info) => {
      lastKnownUpdateFiles = null; // fully downloaded — nothing left to fall back to
      cancelScheduledRetry();
      freezeMonitor.event('updater:downloaded', 0, toDiagnosticDetail(`version=${info.version} after=${updateFailures} failures`));
      updateFailures = 0;
      // The feed is delivering Cipherline Next: hand this profile over instead of
      // installing it on quit (electron/next-handover.ts). No "restart to update"
      // tile either: its click would run the installer without the export.
      if (isNextHandoverUpdate(info, process.platform)) {
        // Not (or no longer) in the move cohort — e.g. rolled back, or a cached download from
        // before: do nothing with it, and never install it on quit (no export = empty profile).
        if (!nextMoveCohort()) {
          autoUpdater.autoInstallOnAppQuit = false;
          console.warn('[Main/Handover] Next installer downloaded but this install is not in the move cohort; leaving Electron as it is');
          return;
        }
        startNextHandover((info as { downloadedFile?: unknown }).downloadedFile);
        return;
      }
      pushUpdateState(onUpdateDownloaded(info));
      // No progress events = it was already on disk from an earlier session
      // (and has just been re-verified). Install it now if this is the start
      // of the session; otherwise the tile stays and the quit installs it.
      installCoordinator.onUpdateDownloaded(info, !sawDownloadProgress);
    });
    autoUpdater.on('update-not-available', () => {
      const next = onUpdateNotAvailable(updateState);
      if (next !== updateState) {
        cancelScheduledRetry();
        pushUpdateState(next);
      }
    });
    autoUpdater.on('error', (e) => {
      // Log the CODE, the phase and the message (and the stack), so the next
      // failure is a grep, not an investigation — 2026-09-15 and 2026-10-09
      // both started from nothing more than "it sent me to my browser".
      const code = (e as NodeJS.ErrnoException | undefined)?.code;
      console.error(
        `[Main/Updater] error${code ? ` [${code}]` : ''} during ${updateState.phase}: ${scrubUpdaterText(e?.message || e)}`,
      );
      if (e?.stack) console.error(`[Main/Updater] ${scrubUpdaterText(e.stack)}`);
      const scrubForDiag = (t: string) => diagScrubber().text(t, 600);

      if (installRequested) {
        installCoordinator.onInstallFailed();
        dismissInstallingUi();
        // "Restart & install" could not launch the installer. The window was
        // hidden for it — bring it back and offer Retry (which re-downloads,
        // covering a missing or damaged installer file).
        installRequested = false;
        updateQuit.cancel();
        setIsQuitting(false);
        // The quit is off: re-arm the unclean-exit marker and crash capture.
        sessionLifecycle.cancelQuit();
        showAndFocusWindow(mainWindow);
        // .deb (DebUpdater runs `pkexec dpkg -i`): a dismissed password prompt is the user's choice (Retry
        // asks again); any other failure gets this version's .deb link, since a Retry would only fail the same
        // way (no polkit agent on a minimal WM, apt refusing, ...). Everything else keeps Retry.
        const debInstall = readLinuxPackage() === 'deb';
        const failedVersion = 'version' in updateState ? updateState.version : '';
        const next = onInstallError(updateState, debInstall
          ? { kind: classifyInstallError(e), manualDownloadUrl: debDownloadUrl(lastKnownUpdateFiles, failedVersion, process.arch) }
          : undefined);
        freezeMonitor.event('updater:error', 0, updaterErrorDetail(e, { state: next, retryInMs: null }, scrubForDiag));
        pushUpdateState(next);
        return;
      }

      const current = updateState;
      const inFlight = isUpdateInFlight(current);
      if (isUpdateInFlight(current)) {
        if (failureVersion !== current.version) { failureVersion = current.version; updateFailures = 0; }
        updateFailures++;
      }
      const kind = classifyUpdateError(e, process.platform);
      if (kind === 'manifest') {
        console.error(
          '[Main/Updater] the update MANIFEST was rejected by its signature check; nothing was downloaded. ' +
          'If every client sees this, check that the release published <manifest>.sig with a key listed in ' +
          'electron/update-manifest-keys.ts.',
        );
      }
      if (kind === 'helper') {
        // The signature CHECKER (win-helper.exe) could not run (missing / blocked by security software / crashed / timed out). The
        // update was NOT applied and there is no automatic retry; the user is told what to do and Retry (or the next check) runs it again.
        // The reason word (missing|blocked|timeout|crash|no_output) is in the diagnostics line (updater:error, reason=...).
        console.error('[Main/Updater] the update signature checker (win-helper.exe) could not run; the update was not applied.');
      }
      if (kind === 'signature') {
        // The installer was examined and is NOT signed by Cipherline LLC (or
        // Squirrel.Mac rejected its signature). Do not retry on our own.
        // Historically this was us (a publisherName baked into an unsigned
        // build — see src/utils/electronBuilderConfig.test.ts), but it is also
        // exactly what a tampered installer looks like.
        console.error(
          '[Main/Updater] the downloaded update FAILED signature verification. Not retrying automatically; ' +
          'the user is told it could not be verified and can retry. If every client sees this, check the ' +
          'release\'s signing (the "Verify Windows code signature" step) and app-update.yml\'s publisherName.',
        );
      }
      const decision = onUpdateError(current, {
        kind,
        failures: updateFailures,
        platform: process.platform,
        now: Date.now(),
        // An AppImage can be stuck where it cannot replace itself (-> its AppImage); a .deb whose download keeps
        // failing gets ITS package (-> the .deb for that version, never the AppImage); any other Linux install
        // has no artifact of ours to point at.
        buildDownloadUrl: (version) => {
          if (process.platform !== 'linux') return lastKnownUpdateFiles ? pickDownloadUrl(lastKnownUpdateFiles, process.platform, process.arch) : null;
          const pkg = readLinuxPackage();
          if (pkg === 'deb') return debDownloadUrl(lastKnownUpdateFiles, version, process.arch);
          if (pkg === 'appimage') return lastKnownUpdateFiles ? pickDownloadUrl(lastKnownUpdateFiles, 'linux', process.arch) : null;
          return null;
        },
        linuxPackage: process.platform === 'linux' ? readLinuxPackage() : undefined,
      });
      freezeMonitor.event(inFlight ? 'updater:error' : 'updater:check-error', 0, updaterErrorDetail(e, decision, scrubForDiag));
      cancelScheduledRetry();
      if (decision.state !== current) pushUpdateState(decision.state);
      if (decision.retryInMs != null) {
        console.log(`[Main/Updater] retry ${updateFailures}/${RETRY_DELAYS_MS.length} in ${Math.round(decision.retryInMs / 1000)}s`);
        retryTimer = setTimeout(() => {
          retryTimer = null;
          runUpdateRetry('auto').catch((e) => console.warn('[Main/Updater] automatic retry failed to start:', (e as Error)?.message || e));
        }, decision.retryInMs);
        retryTimer.unref?.();
      }
    });
  };

  // (dev-only) drive the whole state machine without a real release, so the
  // UI can be exercised on `npm run dev:windows` — see updater-state.ts for
  // what each phase means. Registered only in an unpackaged build WITH a dev
  // server, which is strictly narrower than `UPDATER_ENABLED`'s complement:
  // in a packaged build the channel does not exist at all, so there is nothing
  // to invoke even before the sender check runs.
  if (DEV_SERVER_URL) {
    ipcMain.handle('updater:__simulate', (
      _e,
      phase: 'idle' | 'available' | 'downloading' | 'retrying' | 'failed' | 'failed-verify' | 'failed-install' | 'ready' | 'manual',
    ) => {
      const v = '9.9.9-simulated';
      if (phase === 'idle') pushUpdateState({ phase: 'idle' });
      else if (phase === 'available') pushUpdateState({ phase: 'available', version: v });
      else if (phase === 'downloading') pushUpdateState({ phase: 'downloading', version: v, percent: 42 });
      else if (phase === 'retrying') pushUpdateState({ phase: 'retrying', version: v, attempt: 1, maxAttempts: RETRY_DELAYS_MS.length, retryAt: Date.now() + RETRY_DELAYS_MS[0] });
      else if (phase === 'failed') pushUpdateState({ phase: 'failed', version: v, stage: 'download' });
      else if (phase === 'failed-verify') pushUpdateState({ phase: 'failed', version: v, stage: 'verify' });
      else if (phase === 'failed-install') pushUpdateState({ phase: 'failed', version: v, stage: 'install' });
      else if (phase === 'ready') pushUpdateState({ phase: 'ready', version: v });
      // Linux-only in a real build; simulated anywhere so its UI can be seen.
      else pushUpdateState({ phase: 'manual', version: v, downloadUrl: `${UPDATE_BASE_URL}/Cipherline-${v}.AppImage` });
    });
  }

  ipcMain.handle('updater:get-state', () => updateState);

  /**
   * Force an update check right now, on demand from Settings → Advanced.
   *
   * The schedule (update-check-scheduler.ts: startup, hourly, on wake, on network) is the normal
   * path; this exists because there was previously no way to answer "has the
   * fix I'm waiting for shipped yet?" — the only lever that forced a check was
   * toggling the update channel back and forth, which works purely by side
   * effect and actually changes which release stream the client follows.
   *
   * Resolves true when a real check was dispatched, false when this build has
   * no updater to ask. That guard is `UPDATER_ENABLED`, the same constant used
   * by the block that registers the autoUpdater listeners above: when it didn't
   * run, autoUpdater.channel was never set and checkForUpdates() throws about a
   * missing dev-app-update.yml. Returning false rather than pretending success
   * lets the UI say "not in this build" instead of a reassuring, wrong "you're
   * up to date".
   *
   * A genuine failure rejects (Electron delivers it to the renderer's invoke)
   * so the UI can show an error. The 'error' listener above still logs it and
   * decides the shared update state; this only reports the outcome of the one
   * click that asked.
   */
  ipcMain.handle('updater:check-now', async (): Promise<boolean> => {
    if (!UPDATER_ENABLED) return false;
    configureUpdater();
    // After a failed attempt, "Check now" IS a retry: same fresh-download path
    // as the Retry button, with the retry budget reset.
    if (updateState.phase === 'retrying' || updateState.phase === 'failed' || updateState.phase === 'manual') {
      console.log('[Main/Updater] manual check requested after a failed attempt — retrying');
      await runUpdateRetry('user');
      return true;
    }
    console.log('[Main/Updater] manual check requested');
    // Through the scheduler, so a click can never stack on a running check.
    const { error } = await updateScheduler.check('manual');
    if (error) throw error;
    return true;
  });

  /**
   * The in-app Retry (update rail tile). Resets the retry budget, clears the
   * pending download and checks again. Resolves false in a build with no
   * updater; in a dev build (where the simulator lives) it moves the
   * simulated state back to `available` so the UI round trip can be seen.
   */
  ipcMain.handle('updater:retry', async (): Promise<boolean> => {
    if (!UPDATER_ENABLED) {
      if (DEV_SERVER_URL && updateState.phase !== 'idle') pushUpdateState({ phase: 'available', version: updateState.version });
      return false;
    }
    await runUpdateRetry('user');
    return true;
  });

  ipcMain.handle('updater:quit-and-install', () => {
    // Only meaningful in a real install; no-op in dev and under the smoke test.
    if (!UPDATER_ENABLED) return;
    configureUpdater();
    // Nothing downloaded yet: do NOT hide the window and call quitAndInstall.
    // On macOS electron-updater would queue a listener and wait, leaving a
    // hidden app that never quits (update-quit.ts). The renderer only offers
    // this when the phase is 'ready'; this is the server-side-of-the-bridge check.
    if (!canStartInstall(updateState.phase)) {
      console.warn(`[Main/Updater] quit-and-install ignored: no downloaded update (phase=${updateState.phase})`);
      return;
    }
    // macOS: never hand over from a place Squirrel.Mac cannot replace (it would loop).
    if (macInstallBlocked()) return;
    // Explicit "quitting for update": no close handler may hide / veto it.
    updateQuit.begin();
    // Mark quitting so window-all-closed lets the app fully exit on macOS
    // (the default darwin behaviour keeps the process alive after all windows
    // close, which causes quitAndInstall to appear frozen — windows disappear
    // but the process never exits and the new version never launches).
    // beginQuit also drops the unclean-exit marker NOW: the NSIS installer
    // (--updated) force-kills this process ~1.3 s after it launches, often
    // before a quit reaches will-quit — which every update then reported as
    // "Cipherline closed unexpectedly" on the new version's first launch.
    beginQuit('quit-and-install');
    // If the installer cannot be launched, electron-updater emits `error`;
    // the listener above sees this flag, brings the window back and offers
    // Retry instead of leaving a hidden, half-quit app.
    installRequested = true;
    // Hide the main window immediately so the old app doesn't bleed through
    // behind the NSIS installer dialog while it waits for windows to close.
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
    // No popup; the app reopens itself after the install (forceRunAfter). The
    // install runs on a LATER tick so this IPC handler returns before
    // quitAndInstall starts closing windows. Calling it synchronously deadlocks:
    // the renderer is blocked waiting for the IPC reply while the main process
    // is waiting for windows to close.
    applyingUpdate.install(() => autoUpdater.quitAndInstall(false, true));
    // macOS only: Squirrel.Mac may never take over (it applies on a real quit).
    // If we are still here after the window, bring the app back with Retry
    // instead of leaving a hidden process (the error listener does the restore).
    if (process.platform === 'darwin') {
      const t = setTimeout(() => {
        if (installRequested) autoUpdater.emit('error', new Error('the update installer did not take over in time'));
      }, INSTALL_WATCHDOG_MS);
      t.unref?.();
    }
  });
  ipcMain.handle('updater:get-channel', () => {
    return readChannel();
  });

  /**
   * HIGH-2 — switch which release stream this install follows.
   *
   * This handler shipped with NO sender check while 77 others in this file had
   * one, and it is the worst place in the app for that omission: the choice is
   * persisted in SecureStore (it survives restarts), it immediately re-checks,
   * and `staging` auto-publishes on every push to the `staging` branch whereas
   * `latest` needs a manual workflow_dispatch. So one silent IPC call from a
   * compromised renderer converts "can push to the staging branch" into "can
   * execute code on this user's machine, permanently". `installIpcSenderGuard`
   * now covers this by construction; the explicit check stays as documentation
   * of why this one matters.
   *
   * On top of the sender check, switching TO `staging` requires the user to
   * confirm in a NATIVE dialog. Electron gives IPC no trustworthy user-gesture
   * signal — there is no `isUserGesture` on an invoke event, and window focus
   * or visibility is trivially satisfied by the same compromised renderer — so
   * a main-process modal is the only consent a hostile renderer cannot forge or
   * click for itself. It is asked only in the privilege-increasing direction:
   * moving back to `latest` narrows what this machine will install, so gating
   * it would only make the safe direction harder. The prompt is skipped when
   * there is no updater at all (dev, smoke test), which keeps
   * `npm run dev:windows` modal-free.
   */
  ipcMain.handle('updater:set-channel', async (event, channel: UpdateChannel) => {
    const ch: UpdateChannel = channel === 'staging' ? 'staging' : 'latest';

    // Staging lock: the password gate comes BEFORE the native consent dialog,
    // and it is enforced here, not in the renderer. A distinct error code so
    // the Settings UI can open its password prompt instead of a generic error.
    // Asking for stable is never gated (see decideSetChannel).
    if (decideSetChannel({ requested: ch, enforced: STAGING_LOCK.enforced, unlocked: isStagingUnlocked() }) === 'refuse-locked') {
      throw new Error(STAGING_LOCKED_ERROR);
    }

    if (ch === 'staging' && UPDATER_ENABLED && readChannel() !== 'staging') {
      const opts: Electron.MessageBoxOptions = {
        type: 'warning',
        buttons: ['Cancel', 'Switch to Staging'],
        defaultId: 0,
        cancelId: 0,
        title: 'Switch to the Staging update channel?',
        message: 'Switch Cipherline to Staging builds?',
        detail:
          'Staging builds are published automatically and are not release-tested. ' +
          'Cipherline will download and install them on this computer from now on, ' +
          'until you switch back to Stable.\n\n' +
          'Only do this if you were asked to test a pre-release build.',
        noLink: true,
      };
      const { response } = mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showMessageBox(mainWindow, opts)
        : await dialog.showMessageBox(opts);
      // Anything but the explicit confirm button leaves the channel alone and
      // reports the channel that is actually in effect, so the Settings toggle
      // snaps back instead of lying about what this install will now fetch.
      if (response !== 1) return readChannel();
    }

    applyUpdateChannel(ch);
    return ch;
  });

  ipcMain.handle('updater:set-next-move-cohort', (_event, inCohort: unknown): boolean => {
    if (process.platform !== 'win32') return false;
    const want = inCohort === true;
    const was = nextMoveCohort();
    // Refreshing a `true` keeps the clock moving; a `false` is stored so the withdrawal is immediate.
    secureStore.set('nextMoveCohort', JSON.stringify({ v: want, at: Date.now() }));
    if (UPDATER_ENABLED && updaterConfigured && was !== want) {
      freezeMonitor.event('updater:next-move-cohort', 0, toDiagnosticDetail(`in=${want}`));
      // Same path as a channel switch: re-reads the feed name (now with the new cohort), re-pins
      // allowDowngrade, and re-checks at once.
      applyUpdateChannel(readChannel());
    }
    return want;
  });

  function applyUpdateChannel(ch: UpdateChannel): void {
    secureStore.set('updateChannel', ch);
    if (UPDATER_ENABLED) {
      configureUpdater();
      autoUpdater.channel = feedChannelFor(ch, process.platform, nextMoveCohort());
      // electron-updater's `channel` SETTER flips allowDowngrade to true (see
      // its AppUpdater.ts doc). configureUpdater pins it false, but every
      // switch after that silently undid the pin — so a replayed OLDER (even
      // validly signed) manifest would have installed as an "update". Re-pin.
      autoUpdater.allowDowngrade = false;
      autoUpdater.allowPrerelease = ch === 'staging';
      // Re-check immediately so a switch from latest → staging surfaces a
      // staging build right away (or vice versa). Errors are logged by the
      // 'error' listener registered above; don't crash the IPC.
      updateScheduler.check('channel').catch((e) => console.warn('[Main/Updater] channel re-check failed:', (e as Error)?.message || e));
    }
  }

  // ── Staging lock IPC (state + policy: see STAGING_LOCK near the top) ──
  // All three go through installIpcSenderGuard like every other channel.
  ipcMain.handle('staging-lock:status', (): StagingLockStatus => stagingLockStatus());

  /**
   * Verify the staging password. Constant-time scrypt (~100 ms, synchronous on
   * purpose: two concurrent calls cannot interleave around the limiter), with
   * the in-memory backoff in front of it. Nothing about the attempt is logged
   * — not the input, not even its length — and the password goes nowhere
   * else: it is compared here, locally, and dropped. On success the unlock is
   * remembered as a SecureStore marker bound to STAGING_VERIFIER and awaited
   * onto disk before replying, so the staging build that the channel switch
   * goes on to download (and installs on quit) finds it at launch. If that
   * write fails the device is still unlocked for this launch and will simply
   * ask again next time.
   *
   * Everything up to and including `stagingUnlocked = true` is synchronous,
   * so the limiter still cannot be raced; only the durability wait yields.
   */
  ipcMain.handle('staging-lock:unlock', async (_event, password: unknown): Promise<StagingUnlockResult> => {
    if (!isAcceptablePasswordInput(password)) throw new Error('Invalid input');
    if (!STAGING_LOCK.enforced || isStagingUnlocked()) return { ok: true, retryAfterMs: 0 };
    const wait = stagingAttempts.retryAfterMs();
    if (wait > 0) return { ok: false, retryAfterMs: wait };
    if (!verifyPassword(password, STAGING_VERIFIER)) {
      stagingAttempts.recordFailure();
      return { ok: false, retryAfterMs: stagingAttempts.retryAfterMs() };
    }
    stagingAttempts.recordSuccess();
    stagingUnlocked = true;
    if (await rememberStagingUnlock()) removeUnlockFile(STAGING_UNLOCK_PATH);
    console.log('[Main/StagingLock] staging access unlocked on this device');
    return { ok: true, retryAfterMs: 0 };
  });

  /**
   * "Lock staging access again": forget the remembered unlock and, if this
   * install follows the staging channel, move it back to stable (a locked
   * device must not stay on a channel it could not have chosen). Re-locking
   * is the privilege-REDUCING direction, so it needs no confirmation here.
   */
  ipcMain.handle('staging-lock:relock', (): StagingLockStatus => {
    if (!STAGING_LOCK.enforced) return stagingLockStatus();
    stagingUnlocked = false;
    forgetStagingUnlock();
    if (readChannel() === 'staging') {
      try { applyUpdateChannel('latest'); } catch (e) {
        console.warn('[Main/StagingLock] relock: could not switch the channel back to stable:', (e as Error)?.message);
      }
    }
    console.log('[Main/StagingLock] staging access locked again');
    return stagingLockStatus();
  });

  // Start-minimized preference — applied ONLY to login-item launches. A manual open (double-clicking
  // the icon, the installer's "Run Cipherline", the first open after install) always shows the
  // window. Login launches are identified by the `--autostart` arg the login item carries (Windows,
  // Linux) or wasOpenedAtLogin (macOS). Skipped during the installer flow — the splash owns window
  // visibility and reveals the main window itself. Decided here, before the window exists, because
  // on Linux a minimized login launch never maps a window (keepLoginWindowUnmapped).
  const launchedAtLogin = wasLaunchedAtLogin(
    process.argv,
    process.platform,
    process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin,
  );
  let startMinimizedStored: string | null = null;
  if (storeOk) { try { startMinimizedStored = secureStore.get('startMinimized'); } catch { /* default */ } }
  const startMinimizedNow = shouldStartMinimized({ launchedAtLogin, showInstaller, storeOk, startMinimizedStored });
  const loginWindowUnmapped = keepLoginWindowUnmapped(process.platform, startMinimizedNow);

  console.log('[Main] all IPC handlers registered — creating window');
  startupMark('handlers-registered');
  await createWindow(csp, showInstaller, loginWindowUnmapped);
  startupMark('window-created');
  startUpdateSchedule().catch((e) => console.warn('[Main/Updater] could not start the update schedule:', (e as Error)?.message || e));

  // When the installer splash is up, the main window starts hidden. Treat its
  // first paint ('ready-to-show') as the final startup milestone, then let the
  // gate reveal it (after the completion animation + 1s). 'did-finish-load' is
  // a belt-and-braces fallback in case 'ready-to-show' doesn't fire.
  if (showInstaller && mainWindow) {
    splashSendProgress(80);
    mainWindow.once('ready-to-show', () => {
      splashSendProgress(94);
      installerGate?.rendererDone();
    });
    mainWindow.webContents.once('did-finish-load', () => {
      splashSendProgress(94);
      installerGate?.rendererDone();
    });
  }

  // ── Start at login: default ON once per install + login-item refresh ──────
  // One-time default so a fresh install starts at login on Windows, macOS AND
  // Linux without a trip to Settings; `loginItemDefaultApplied` then means the
  // user's later choice (either way) is never overridden again.
  // Packaged only: a dev build would register the bare Electron binary
  // (loginItemTarget() returns 'unsupported' there). Never under the CI smoke
  // test: it would register Cipherline as a login item on the shared CI
  // runner, and SecureStore.initialize() deliberately skips assigning its file
  // paths under CIPHERLINE_SMOKE_TEST, so the set() below would become
  // rename('.tmp', '') → ENOENT and fail every staging build at the smoke gate.
  // `storeOk` is load-bearing: without a readable store the flag reads as
  // absent and this would re-enable an item the user deliberately turned off.
  // The first launch after install is never a login launch, so it still shows
  // the window (shouldStartMinimized below) — a new user can sign up.
  // Linux identity: KDE names our prompts (wallet, portal, notifications) through
  // `cipherline.desktop`; the .deb ships it, an AppImage run writes a user-level one
  // (linux-identity.ts). Before the login item so both agree on the install.
  if (process.platform === 'linux' && IS_PACKAGED && !IS_SMOKE_TEST && !IS_UPDATE_SURVIVAL) {
    try {
      app.setDesktopName(MAIN_DESKTOP_FILE);
      const r = ensureMainDesktopEntry(fs, process.env, os.homedir());
      if (r === 'written' || r === 'error') console.log(`[Identity] cipherline.desktop: ${r}`);
    } catch (err) {
      console.warn('[Identity] desktop entry check failed:', err);
    }
  }
  {
    const target = currentLoginItemTarget();
    let defaultFlag: string | null = null;
    // Update-survival gate: no login item for a temp-dir build on a shared runner
    // (flagReadable false = neither the default nor the retrofit runs).
    let flagReadable = storeOk && !IS_SMOKE_TEST && !IS_UPDATE_SURVIVAL;
    if (flagReadable) {
      try { defaultFlag = secureStore.get('loginItemDefaultApplied'); } catch { flagReadable = false; }
    }
    try {
      if (shouldApplyLoginDefault({ target, storeOk: flagReadable, isSmokeTest: IS_SMOKE_TEST, defaultAppliedFlag: defaultFlag })) {
        writeLoginItem(true, target);
        secureStore.set('loginItemDefaultApplied', 'true');
      } else if (flagReadable) {
        // Retrofit, never create: re-register an existing item that lacks the
        // `--autostart` marker (Windows, pre-c965df32 builds) or points at an
        // old path (Linux: AppImage moved). Without the marker its login
        // launches would look like manual opens and ignore "start minimized".
        if (target.kind === 'windows') {
          if (windowsLoginItemNeedsRetrofit(app.getLoginItemSettings(electronLoginItemQuery(target)))) {
            writeLoginItem(true, target);
          }
        } else if (target.kind === 'xdg') {
          reconcileXdgAutostart(fs, path.dirname(xdgAutostartFile()), target.exec);
        }
      }
    } catch (err) {
      console.warn('[LoginItem] startup default/refresh failed:', err);
    }
  }

  // Windows / macOS: the window is shown, then minimized. Linux never mapped it (loginWindowUnmapped).
  if (startMinimizedNow && !loginWindowUnmapped) {
    mainWindow?.minimize();
  }

  // Tray icon: on unless the user turned "minimize to tray" off. An
  // unreadable store means no tray — and the close handler then never hides.
  let minimizeToTrayStored: string | null = null;
  if (storeOk) { try { minimizeToTrayStored = secureStore.get('minimizeToTray'); } catch { /* default */ } }
  // Not under the CI smoke test: a throwaway launch on a (possibly headless)
  // runner gains nothing from a tray, and without one close() always closes.
  updateTray(storeOk && !IS_SMOKE_TEST && resolveBoolPref(minimizeToTrayStored, DEFAULT_MINIMIZE_TO_TRAY));

  // ── Cold-start deep link (Windows / Linux) ────────────────────────────────
  // When the user clicks a cipherline:// URL on a fresh launch, the OS passes
  // the URL in process.argv.  Park the code so App.tsx / AuthScreen can pull
  // it after React mounts — avoids the race where the push IPC fires before
  // the useEffect listener is registered in the renderer.
  const coldStartUrl = extractDeepLinkFromArgv(process.argv);
  if (coldStartUrl) {
    const inviteCode = parseInviteLink(coldStartUrl);
    const themeCode = parseThemeDeepLink(coldStartUrl);
    const discoverSlug = parseDiscoverUrl(coldStartUrl);
    if (themeCode) { pendingDeepLinkTheme = themeCode; }
    else if (discoverSlug) { pendingDeepLinkDiscover = discoverSlug; }
    else if (inviteCode) { pendingDeepLinkCode = inviteCode; }
    else {
      const refCode = parseReferralUrl(coldStartUrl);
      if (refCode) pendingDeepLinkRef = refCode;
    }
  } else {
    // `--referral=<CODE>` / `--invite=<CODE>`: the same hand-over for an
    // installer or stub that has no URL to pass. Nothing sets these today.
    const fromArgv = parseAttributionArgv(process.argv);
    if (fromArgv?.kind === 'ref') pendingDeepLinkRef = fromArgv.code;
    else if (fromArgv?.kind === 'invite') pendingDeepLinkCode = fromArgv.code;
  }

  // ── Game Detection ────────────────────────────────────────────────────────
  // Poll running processes every 10 seconds and notify the renderer when a
  // game starts or stops. Same detection approach as Discord.
  //
  // The ignore list and custom games are MIRRORED into SecureStore here, and
  // loaded BEFORE the first poll. They used to live only in the renderer,
  // synced over IPC after Dashboard mounted — so the immediate startup poll
  // (and any getCurrentGame() that raced the sync) ran with an EMPTY ignore
  // list and re-detected games the user had explicitly ignored. That was the
  // "I ignored it and it came right back" bug: ignoring worked until the next
  // launch or an effect re-run, then lost the race.
  // Gated on storeOk for the reason the comment above describes: an unreadable
  // store yields an EMPTY ignore list, which is precisely the bug this mirror
  // exists to prevent.
  if (storeOk) {
    try {
      const storedIgnored = secureStore.get('gameIgnoredProcesses');
      if (storedIgnored) setIgnoredProcesses(JSON.parse(storedIgnored));
      const storedCustom = secureStore.get('gameCustomGames');
      if (storedCustom) setCustomGames(JSON.parse(storedCustom));
    } catch { /* corrupt entry — renderer re-syncs on mount anyway */ }
  }

  // What the renderer was last told (activityKey: exe + name + source + detail lines).
  let lastDetectedGame: string | null = null;
  // The process scan's answer, and what a local app announced over Rich
  // Presence (electron/rpc-ipc-server.ts) with its sending process resolved.
  // electron/rich-presence.ts merges the two into the ONE game the renderer sees.
  let lastScanGame: DetectedGame | null = null;
  let rpcPresence: RpcPresence | null = null;
  let rpcSender: { process: string | null; game: string | null } = { process: null, game: null };
  let rpcSeq = 0;
  let rpcServer: RpcIpcServer | null = null;
  const heldHint = new HeldHintTracker();

  const mergedActivity = (scan: DetectedGame | null): GameActivity | null => mergeGameActivity(scan, rpcPresence, {
    appName: rpcAppName,
    senderProcess: rpcSender.process,
    senderGame: rpcSender.game,
    isIgnored: isProcessIgnored,
    isNameIgnored: (n) => isGameNameIgnored(n, gameNameKey),
  });

  const publishGameActivity = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const game = mergedActivity(lastScanGame);
    // Identity is compared on a composite key — the same title from a
    // different exe, or a new round/score line, is a change to deliver.
    const key = activityKey(game);
    if (key !== lastDetectedGame) {
      const wasName = lastDetectedGame ? mergedNameOfKey(lastDetectedGame) : null;
      lastDetectedGame = key;
      if (game) {
        mainWindow.webContents.send('game:detected', game);
        // Logs the title and source only — never the detail lines.
        if (wasName !== game.name) console.log(`[GameDetector] Game started: ${game.name} (${game.processName}, ${game.source})`);
      } else {
        mainWindow.webContents.send('game:stopped');
        console.log('[GameDetector] Game stopped');
      }
    }
    // One-time hint: a game known to announce Rich Presence is running, but
    // another Rich Presence server (Discord) holds the endpoint, so nothing
    // reaches us. The renderer applies the once-per-device rule.
    const hint = heldHint.tick({
      scanGame: lastScanGame?.name ?? null,
      knownRpcGame: !!lastScanGame && isKnownRpcGameName(lastScanGame.name),
      foreignListener: rpcServer?.foreignListenerPresent ?? false,
      rpcActive: game?.source === 'rpc',
      enabled: rpcGate.running,
      now: Date.now(),
    });
    if (hint) mainWindow.webContents.send('game:rpc-held', { name: hint });
  };
  const mergedNameOfKey = (k: string): string | null => {
    try { const v = JSON.parse(k) as unknown[]; return typeof v[1] === 'string' ? v[1] : null; } catch { return null; }
  };

  const onRpcPresence = async (p: RpcPresence | null) => {
    const seq = ++rpcSeq;
    let sender: { process: string | null; game: string | null } = { process: null, game: null };
    if (p && p.pid !== null) {
      const proc = await processNameForPid(p.pid).catch(() => null);
      sender = { process: proc, game: proc ? (gameNameForProcess(proc) ?? senderAlias(proc)) : null };
    }
    if (seq !== rpcSeq) return; // a newer update arrived while resolving
    rpcPresence = p;
    rpcSender = sender;
    publishGameActivity();
  };

  // The local Rich Presence listener: only while the user shares game
  // activity (`game:set-enabled`), never in the CI smoke test.
  const rpcGate = new RpcListenerGate({
    smokeTest: IS_SMOKE_TEST,
    create: () => {
      const server = new RpcIpcServer({
        platform: process.platform,
        env: process.env,
        markerPath: path.join(USER_DATA_DIR, 'rich-presence-socket.json'),
        onPresence: (p) => { void onRpcPresence(p); },
        log: (line) => console.log(line),
      });
      rpcServer = server;
      return {
        start: () => server.start(),
        stop: async () => {
          await server.stop();
          if (rpcServer === server) rpcServer = null;
          rpcSeq++;
          rpcPresence = null;
          rpcSender = { process: null, game: null };
          publishGameActivity();
        },
      };
    },
  });
  app.on('before-quit', () => { void rpcGate.setEnabled(false); });

  // The local "Connect an AI assistant" bridge was removed (the web connector replaced it). Delete what it left behind: its key
  // file, socket and saved switch. Nothing listens any more, so a leftover key opens nothing; this is housekeeping.
  void fs.promises.rm(path.join(USER_DATA_DIR, 'mcp'), { recursive: true, force: true }).catch(() => undefined);
  storeReady.then(() => secureStore.delete('mcp_assistant')).catch(() => undefined);

  const runGameCheck = () => freezeMonitor.track('game:detect', runGameCheckOnce);
  const runGameCheckOnce = async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      // detectCurrentGame returns the full DetectedGame (name + processName),
      // so the renderer can show which executable matched and offer to ignore it.
      lastScanGame = await detectCurrentGame();
      publishGameActivity();
    } catch (err) {
      console.warn('[GameDetector] Poll error:', err);
    }
  };

  // Self-scheduling poll (see nextGamePollDelayMs for the policy): every 10 s
  // while someone is using the machine on mains power, slower on battery or
  // when nobody has touched the PC for 10 minutes, and not at all while
  // asleep or when the renderer has game activity switched off. The first
  // poll waits for startup to settle — the renderer asks for the current game
  // itself when it mounts, so nothing is detected later than before.
  let gameDetectionEnabled = true;
  let gamePollTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleGamePoll = (delayMs?: number) => {
    if (gamePollTimer) { clearTimeout(gamePollTimer); gamePollTimer = null; }
    let idleSec = 0;
    try { idleSec = powerMonitor.getSystemIdleTime(); } catch { /* unsupported → treat as active */ }
    let onBattery = false;
    try { onBattery = powerMonitor.isOnBatteryPower(); } catch { /* unsupported */ }
    const next = delayMs ?? nextGamePollDelayMs({ enabled: gameDetectionEnabled, suspended: power.suspended, systemIdleSec: idleSec, onBattery });
    if (next == null || !gameDetectionEnabled || power.suspended) return;
    gamePollTimer = setTimeout(() => {
      gamePollTimer = null;
      void runGameCheck().finally(() => scheduleGamePoll());
    }, next);
  };
  scheduleGamePoll(GAME_POLL_SETTLE_MS);
  power.onPhase((phase) => {
    if (phase === 'suspend') { if (gamePollTimer) clearTimeout(gamePollTimer); gamePollTimer = null; }
    else scheduleGamePoll(GAME_POLL_SETTLE_MS);
  });

  app.on('before-quit', () => {
    if (gamePollTimer) clearTimeout(gamePollTimer);
    gamePollTimer = null;
  });

  // On-demand query from renderer (mount, screen-share picker). The poller has
  // almost always answered within the last poll interval; reuse that instead
  // of starting a second full scan.
  ipcMain.handle('game:get-current', async () => mergedActivity(await getCurrentGameCached(GAME_POLL_MS)));
  // The picture + launcher of the game that was just detected (electron/game-art.ts).
  // No argument on purpose: the renderer cannot name a process or a path, it can
  // only ask about the game THIS process detected. The executable's path is used
  // here and stays here; the answer is { name, icon (small PNG data URL),
  // store (one word), appId }.
  const gameArt = new GameArtResolver({
    platform: process.platform,
    exec: (file, args, env) => new Promise<string>((resolve, reject) => {
      execFile(file, args, { env: { ...process.env, ...env }, timeout: 8000, windowsHide: true, maxBuffer: 64 * 1024 },
        (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
    }),
    winExePath: (name) => winSys().exePath(name),
    exists: (p) => fs.promises.access(p).then(() => true, () => false),
    fileIcon: (p) => app.getFileIcon(p, { size: 'large' }) as Promise<ImageLike>,
    thumbnail: process.platform === 'win32' || process.platform === 'darwin'
      ? (p, px) => nativeImage.createThumbnailFromPath(p, { width: px, height: px }) as Promise<ImageLike>
      : undefined,
    steamAppId: getSteamAppId,
    env: process.env,
    now: () => Date.now(),
  });
  ipcMain.handle('game:get-current-art', async () => {
    // The merged game (a Rich Presence title included); its processName is an
    // executable name or `rpc:<id>`, which game-art's isSafeProcessName refuses.
    const game = mergedActivity(peekDetectedGame());
    return game ? gameArt.get({ name: game.name, processName: game.processName }) : null;
  });
  // Settings → Game activity off: stop scanning in the background entirely,
  // and close the local Rich Presence listener. It is opened only on an
  // explicit `true` from the renderer (the user's saved choice), never by the
  // main process's own default.
  ipcMain.on('game:set-enabled', (_e, enabled: unknown) => {
    const on = enabled !== false;
    void rpcGate.setEnabled(enabled === true);
    if (on === gameDetectionEnabled) return;
    gameDetectionEnabled = on;
    if (on) scheduleGamePoll(0);
    else { if (gamePollTimer) { clearTimeout(gamePollTimer); gamePollTimer = null; } lastDetectedGame = null; resetHeuristicSessions(); }
  });

  // "Listening to ..." (electron/media-session.ts): the OS media session,
  // read only while the user has switched sharing on (the schedule below) or
  // has Settings > Connections open (its own probe). The one look before that
  // is `media:music-playing` below, which never reads a title. `includeBrowser` and
  // `includeWatching` must be literal booleans; anything else reads as false.
  // Browsers hand Windows a lossless PNG of the page's artwork (often over 0.5 MB):
  // shrink it to a 300 px JPEG here, in the main process, before it goes anywhere.
  const mediaSession = new MediaSessionReader(undefined, undefined, undefined, undefined, undefined, undefined, undefined, (bytes) => {
    const img = nativeImage.createFromBuffer(bytes);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const k = Math.min(1, 300 / Math.max(width, height, 1));
    const out = k < 1 ? img.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), quality: 'good' }) : img;
    return out.toJPEG(85);
  });
  ipcMain.handle('media:now-playing', (_e, opts: unknown) => {
    const o = !!opts && typeof opts === 'object' ? (opts as { includeBrowser?: unknown; includeWatching?: unknown }) : {};
    return mediaSession.read({ includeBrowser: o.includeBrowser === true, includeWatching: o.includeWatching === true });
  });
  ipcMain.on('media:stop', () => mediaSession.stop());
  app.on('will-quit', () => mediaSession.stop());
  // Sharing on: the main process keeps the schedule (electron/media-watch.ts),
  // so the status follows the music with the window in the background, minimised
  // or in the tray, and pushes a read to the renderer only when it matters. The
  // renderer that configured it is the one told; a reload / crash of that page
  // stops the schedule (the new page configures again if it still shares).
  let mediaWatchTarget: Electron.WebContents | null = null;
  const mediaWatchBound = new WeakSet<Electron.WebContents>();
  // Content-free breadcrumbs for a diagnostic report (Performance log): that the schedule is
  // on, what each CHANGE in the read looked like (found / nothing / why not), and whether a
  // push had a window to go to. Never a title, artist or player (media-watch.ts describeRead).
  const mediaBreadcrumb = (() => {
    const last = new Map<string, string>();
    return (name: string, line: string) => {
      if (last.get(name) === line) return;
      last.set(name, line);
      freezeMonitor.event(name, 0, line);
    };
  })();
  const mediaWatch = new MediaWatcher(
    (o) => mediaSession.read(o).then(
      (r) => { mediaBreadcrumb('media:read', describeRead(r)); return r; },
      (e: unknown) => { mediaBreadcrumb('media:read', 'threw'); throw e; },
    ),
    (r) => {
      const wc = mediaWatchTarget;
      if (wc && !wc.isDestroyed()) { wc.send('media:now-playing-changed', r); mediaBreadcrumb('media:push', 'delivered'); }
      else mediaBreadcrumb('media:push', 'no_window');
    },
    () => mediaSession.stop(),
  );
  ipcMain.on('media:watch', (e, opts: unknown) => {
    const o = parseWatchOpts(opts);
    const wc = e.sender;
    if (!o) {
      if (mediaWatchTarget === wc) { mediaWatchTarget = null; mediaWatch.stop(); mediaBreadcrumb('media:watch', describeWatch(null)); }
      return;
    }
    if (!mediaWatchBound.has(wc)) {
      mediaWatchBound.add(wc);
      const off = () => { if (mediaWatchTarget === wc) { mediaWatchTarget = null; mediaWatch.stop(); mediaBreadcrumb('media:watch', 'off_page_gone'); } };
      wc.on('did-navigate', off);
      wc.on('render-process-gone', off);
      wc.once('destroyed', off);
    }
    mediaWatchTarget = wc;
    mediaBreadcrumb('media:watch', describeWatch(o));
    mediaWatch.configure(o);
  });
  app.on('will-quit', () => mediaWatch.stop());
  // Before the user has answered "Show what you're listening to?": is a music
  // app playing, yes or no (electron/music-detect.ts: playback state only, no
  // titles, nothing kept). Takes no arguments, returns one boolean, and runs only
  // when the renderer asks. The sender check comes from installIpcSenderGuard.
  const musicProbe = new MusicPresenceProbe();
  ipcMain.handle('media:music-playing', () => (mediaWatch.active ? false : musicProbe.check()));

  // Game settings — custom games and ignored processes from renderer
  ipcMain.handle('game:get-processes', () => getRunningProcessList());
  ipcMain.on('game:set-custom-games', (_e, games: { processName: string; displayName: string }[]) => {
    setCustomGames(games);
    // Mirror to SecureStore so the startup poll has the list before the
    // renderer mounts — see the load above.
    try { secureStore.set('gameCustomGames', JSON.stringify(games)); } catch { /* best-effort */ }
  });
  ipcMain.on('game:set-ignored', (_e, ignored: string[]) => {
    setIgnoredProcesses(ignored);
    try { secureStore.set('gameIgnoredProcesses', JSON.stringify(ignored)); } catch { /* best-effort */ }
    // A Rich Presence activity may have just become ignored (or un-ignored).
    publishGameActivity();
  });

  // ── Google Drive OAuth ──────────────────────────────────────────────────────
  // The renderer can initiate the loopback OAuth flow, check link status, and
  // disconnect. Token storage and refresh are handled entirely in the main
  // process (SecureStore) so the renderer never sees raw tokens.

  // Every channel here is origin-checked centrally by installIpcSenderGuard()
  // (ipc-guard.ts). auth-start triggers a real OAuth flow (opens a browser
  // window); auth-status leaks the linked email; disconnect can force-revoke
  // the user's Drive link. None of them return raw tokens - nothing does.

  ipcMain.handle('gdrive:auth-start', async () => {
    return startOAuth();
  });

  ipcMain.handle('gdrive:auth-status', async () => {
    return getLinkedAccount();
  });

  ipcMain.handle('gdrive:disconnect', async () => {
    await revokeTokens();
  });

  // There is deliberately NO channel that returns the Drive access token. Every
  // Drive REST call the renderer used to make with it now runs here, behind the
  // narrow operations below (electron/drive-api.ts): the renderer can ask for
  // "the backup folder", "this backup file's info", "delete these old backup
  // files in the backup folder" - and nothing else. File ids are format-checked,
  // folders must be the app's own backup folder, files must be `*.enc` backups.
  const driveApi = createDriveApi({
    http: driveRequest,
    getToken: getAccessToken,
    getTrustedFolderId: getCachedFolderId,
    setTrustedFolderId: setCachedFolderId,
  });
  const driveOptStr = (v: unknown, what: string): string | null => {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string') throw new Error(`Invalid ${what}`);
    return v;
  };
  ipcMain.handle('gdrive:resolve-folder', async (_e, storedFolderId?: unknown, create?: unknown) => {
    if (typeof create !== 'boolean') throw new Error('Invalid arguments');
    return driveApi.resolveFolder(driveOptStr(storedFolderId, 'Drive folder id'), create);
  });
  ipcMain.handle('gdrive:ensure-folder', async () => ({ folderId: await driveApi.ensureFolder() }));
  ipcMain.handle('gdrive:resolve-backup-target', async (_e, storedFolderId?: unknown, fileName?: unknown) => {
    return driveApi.resolveBackupTarget(driveOptStr(storedFolderId, 'Drive folder id'), fileName);
  });
  ipcMain.handle('gdrive:locate-backup', async (_e, storedFolderId?: unknown, fileBase?: unknown) => {
    return driveApi.locateBackup(driveOptStr(storedFolderId, 'Drive folder id'), driveOptStr(fileBase, 'backup file name'));
  });
  ipcMain.handle('gdrive:stat-file', async (_e, fileId?: unknown) => driveApi.statFile(fileId));
  ipcMain.handle('gdrive:find-file', async (_e, folderId?: unknown, fileName?: unknown) => driveApi.findFile(folderId, fileName));
  ipcMain.handle('gdrive:list-folder', async (_e, folderId?: unknown) => driveApi.listFolder(folderId));
  ipcMain.handle('gdrive:delete-folder-files', async (_e, folderId?: unknown, names?: unknown) => driveApi.deleteFolderFiles(folderId, names));

  // ── Drive file transfers (single-file backup) ──────────────────────────────
  // Upload/download run here so the backup is streamed from/to disk with
  // Drive's resumable protocol and verified by checksum — see driveTransfer.ts.
  // Source/destination paths are confined to the backup staging dir (under
  // userData) or a user-picked backup folder; the filename must be a plain
  // `.enc` name; the Drive side must be the app's backup folder / a backup file.
  const backupStagingDir = () => path.join(app.getPath('userData'), 'backup-staging');
  ipcMain.handle('backup:staging-dir', async () => {
    await fs.promises.mkdir(backupStagingDir(), { recursive: true, mode: 0o700 });
    return backupStagingDir();
  });
  ipcMain.handle('gdrive:upload-file', async (event, folderId: string, fileName: string, filePath: string, existingFileId?: string) => {
    if (typeof folderId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(folderId)) throw new Error('Invalid Drive folder id');
    if (existingFileId !== undefined && (typeof existingFileId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(existingFileId))) {
      throw new Error('Invalid Drive file id');
    }
    if (typeof fileName !== 'string' || /[/\\]/.test(fileName) || fileName.includes('..') || !fileName.endsWith('.enc')) {
      throw new Error('Invalid backup filename');
    }
    if (typeof filePath !== 'string' || !filePath) throw new Error('Invalid path');
    const source = await rendererPath('drive-upload', filePath);
    await driveApi.checkUpload(folderId, fileName, existingFileId);
    return uploadFileResumable({
      getToken: getAccessToken, folderId, fileName, filePath: source, existingFileId,
      onProgress: (p) => event.sender.send('gdrive:transfer-progress', { kind: 'upload', ...p }),
    });
  });
  ipcMain.handle('gdrive:download-file', async (event, fileId: string, fileName: string) => {
    if (typeof fileId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(fileId)) throw new Error('Invalid Drive file id');
    if (typeof fileName !== 'string' || /[/\\]/.test(fileName) || fileName.includes('..') || !fileName.endsWith('.enc')) {
      throw new Error('Invalid backup filename');
    }
    await driveApi.checkDownload(fileId, fileName);
    await fs.promises.mkdir(backupStagingDir(), { recursive: true, mode: 0o700 });
    const destPath = path.join(backupStagingDir(), fileName);
    const { size } = await downloadFileToPath({
      getToken: getAccessToken, fileId, destPath,
      onProgress: (p) => event.sender.send('gdrive:transfer-progress', { kind: 'download', ...p }),
    });
    return { path: destPath, size };
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow(csp);
    } else if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible() && !installerSplash) {
      // macOS: a Dock click must bring back a window hidden by "minimize to
      // tray" — otherwise the menu-bar icon would be the only way back.
      showAndFocusWindow(mainWindow);
    }
  });
  } catch (err) {
    console.error('[Main] FATAL error during initialization:', err);
    app.exit(1);
  }
});

// A quit was asked for (tray Quit, Cmd/Ctrl+Q, the last window closing,
// relaunch, Restart & install): drop the unclean-exit marker NOW and stop
// counting process deaths / exceptions as crashes (session-lifecycle.ts).
// Registered before every other before-quit handler, so a handler that throws
// can never skip it, and it is a single synchronous unlink — the NSIS updater
// force-kills a quit that is still running ~1.3 s after it starts.
app.on('before-quit', () => beginQuit('before-quit'));

// Linux / macOS: the desktop session (logout, shutdown, `kill`) ends the app
// with SIGTERM / SIGHUP, and Electron's default for those is to exit WITHOUT
// emitting before-quit — so the marker would survive and the next launch would
// report an "unclean exit" for an ordinary logout. Treat them as a quit request:
// drop the marker, then quit through the normal path. A second signal while the
// quit is still running ends the process at once (a stuck quit must not make
// `kill` useless). Windows never delivers these; registering is harmless there.
let termSignalSeen = false;
const onTermSignal = (sig: string): void => {
  console.log(`[Main] ${sig}: quitting`);
  beginQuit('signal');
  if (termSignalSeen) { process.exit(0); return; }
  termSignalSeen = true;
  try { app.quit(); } catch { process.exit(0); }
};
process.on('SIGTERM', () => onTermSignal('SIGTERM'));
process.on('SIGHUP', () => onTermSignal('SIGHUP'));

// Continuity (cross-device attention routing): tell the renderer the app is
// going down so it can send one last off-cycle `presence:heartbeat
// {active:false}` before the socket dies — without this, a quit looks
// identical to a network drop to the server, which only clears attention
// after the 45s zombie watchdog (or the 15s heartbeat simply stops
// arriving), leaving the phone silenced for up to that long after the user
// has genuinely closed the app. Best-effort: 'before-quit' handlers run
// synchronously and the renderer's WS send happens on its own later event
// loop turn, so this can lose the race on a hard/forced quit — the fallback
// there is the SAME pre-existing behaviour (stale presence expires via TTL),
// never worse than today. Registered FIRST among the before-quit handlers
// so the renderer gets the earliest possible signal.
app.on('before-quit', () => {
  // Gaming-video priority boost: restore before the processes start exiting.
  syncCallPriority({ inCall: false, sharing: false, cameraLive: false });
  mainWindow?.webContents.send('app:before-quit');
});

// Mark quitting intent so the minimize-to-tray close interceptor lets quit through.
app.on('before-quit', () => {
  setIsQuitting(true);
  hideAnnotationOverlay();
});

// Flush the E2EE replay-detection cache synchronously before exit — the
// normal path debounces this write by 500ms, so a message decrypted right
// before shutdown would otherwise never make it to disk and could be
// replayed by a malicious relay after restart.
app.on('before-quit', () => {
  flushReplayCache();
  // Anything still written-behind (consumed one-time prekeys, the replay
  // sets — see SecureStore.setDeferred) goes to disk now, synchronously.
  try { secureStore.flush(); } catch (e) { console.error('[Main] SecureStore flush on quit failed:', e); }
});
// Belt and braces: a set() from a later before-quit handler or a closing
// window lands after the flush above.
app.on('will-quit', () => {
  try { secureStore.flush(); } catch { /* logged by the store */ }
  // The quit is really happening: the previous-session file is not evidence of anything now.
  try { prevSessionWriter?.finish(); } catch { /* evidence only */ }
  // Already done in before-quit; idempotent. Kept for any path that reaches
  // will-quit without it.
  beginQuit('before-quit');
});

app.on('window-all-closed', () => {
  // The Linux wallet notice is the only window until the main window exists;
  // closing it must not quit the app (keyring-notice-guard.ts).
  if (keyringNoticeGuard.holdsApp()) return;
  // On macOS the convention is to keep the process alive after all windows
  // close, UNLESS we're intentionally quitting (e.g. tray "Quit" or an
  // auto-update install triggered via `quitAndInstall`). Without this check
  // `quitAndInstall` closes all windows but the process never exits, so the
  // new version never launches — the app appears frozen.
  if (process.platform !== 'darwin' || isQuitting || updateQuit.active) {
    app.quit();
  }
});
