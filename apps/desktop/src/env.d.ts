/// <reference types="vite/client" />

export {};

declare global {
    /** A Drive backup file as the main process reports it (electron/drive-api.ts). */
    interface DriveBackupFile {
        id: string;
        name: string;
        createdTime?: string;
        modifiedTime?: string;
        size?: string;
        parents?: string[];
        canEdit?: boolean;
    }
    // Mirrors electron/updater-state.ts's UpdateState — see that file's
    // module doc for what each phase means (updates complete in-app; 'manual'
    // is Linux-only). src/utils/updaterState.test.ts pins the two together
    // at type level (checked by `tsc -p tsconfig.app.json`).
    type UpdateStateShape =
        | { phase: 'idle' }
        | { phase: 'available'; version: string }
        | { phase: 'downloading'; version: string; percent: number }
        | { phase: 'retrying'; version: string; attempt: number; maxAttempts: number; retryAt: number }
        | { phase: 'failed'; version: string; stage: 'download' | 'verify' | 'install'; cause?: 'cancelled' | 'helper' }
        | { phase: 'ready'; version: string }
        | { phase: 'manual'; version: string; downloadUrl: string; pkg?: 'deb'; cause?: 'install' };

    /** Wire shapes of bot protocol v1 (docs/specs/bot-protocol-v1.md); the main process validates every field. */
    interface AppsInvocationContext { application_id: string; guild_id?: string | null; channel_id: string; kind: number | 'message'; message_id?: string | null }
    interface AppsDeviceBundle { device_id: string; identity_pub_b64: string; prekey_pub_b64: string; prekey_sig_b64: string }
    interface AppsBotDeviceBundle extends AppsDeviceBundle { cert_created_at: number; cert_b64: string }
    interface AppsInboxKey { channel_id: string; scope: 'server' | 'channel'; epoch: number; inbox_pub_b64: string; key_hash: string }
    interface AppsDeclared { mentions_everyone?: boolean; mention_user_ids?: string[]; mention_role_ids?: string[]; styled?: boolean; suppress_notifications?: boolean; has_components?: boolean; reply_to_message_id?: string }
    interface AppsBridge {
        setEnabled: (on: boolean) => Promise<boolean>;
        isEnabled: () => Promise<boolean>;
        /** 'changed' = the server offers a different root key than the one pinned: show the loud warning; nothing is re-pinned. */
        pinRoot: (appId: string, rootPubB64: string) => Promise<{ status: 'new' | 'same' | 'changed'; pinned_root_b64: string; fingerprint: string; offered_fingerprint: string }>;
        acceptRootChange: (appId: string, rootPubB64: string) => Promise<{ fingerprint: string }>;
        certifiedDeviceKeys: (appId: string, devices: AppsBotDeviceBundle[]) => Promise<{ keys: Record<string, string>; rejected: string[] }>;
        noteAppDevices: (deviceIds: string[]) => Promise<void>;
        sealInvocation: (req: {
            application_id: string; plain: Record<string, unknown>; ctx: AppsInvocationContext; bot_devices: AppsBotDeviceBundle[];
            own_devices: AppsDeviceBundle[]; user_id: string; device_id: string; inbox?: { scope: 'server' | 'channel'; epoch: number };
        }) => Promise<{ sealed: unknown[]; skipped: string[]; self_fanout: unknown[]; self_skipped: string[]; stripped: number; pending_id: string }>;
        bindInteraction: (pendingId: string, interactionId: string) => Promise<void>;
        discardPending: (pendingId: string) => Promise<void>;
        openSelfFanout: (req: { envelope: unknown; user_id: string; device_id: string; ctx: AppsInvocationContext; sibling_identity_pub_b64: string; interaction_id: string }) => Promise<{ payload: Record<string, unknown> }>;
        openReply: (req: { application_id: string; envelope: unknown; interaction_id: string; kind: 'message' | 'update' | 'modal' | 'autocomplete'; bot_devices: AppsBotDeviceBundle[] }) => Promise<{ body: Record<string, unknown>; iat: number }>;
        makeInboxKey: (channelId: string, scope: 'server' | 'channel', epoch: number) => Promise<AppsInboxKey>;
        /** null = this device holds no key for that epoch. */
        verifyInboxKey: (published: AppsInboxKey) => Promise<boolean | null>;
        openPost: (req: {
            message_id: string; envelope: unknown; channel_id: string; expected_scope: 'server' | 'channel'; min_epoch: number;
            declared: AppsDeclared | null; edit_of: string | null; delivered_commitment_b64: string | null; previous_iat?: number;
            bot_devices?: AppsBotDeviceBundle[]; webhook_pub_b64?: string;
        }) => Promise<{
            body: Record<string, unknown>; franking: 'ok' | 'mismatch' | 'absent'; signer: { kind: 'app' | 'webhook'; id: string; device_id?: string }; iat: number;
            reconciled: { notify_user_ids: string[]; notify_role_ids: string[]; mentions_everyone: boolean; render_card_style: boolean; reply_to_message_id?: string; suppress_notifications: boolean; mismatches: string[] };
        }>;
        rootFingerprint: (rootPubB64: string) => Promise<string>;
        /** Show `fragment` once inside the webhook URL; it IS the signing secret. */
        createSealedWebhookKey: () => Promise<{ signing_pub_b64: string; fragment: string }>;
        stripKeyFragments: <T>(value: T) => Promise<{ value: T; removed: number }>;
        /** Speak-only voice bots (spec 20). Main derives B from its own channel key; only the sealed copies and the public check come back. */
        sealVoiceKey?: (req: {
            application_id: string; guild_id: string; channel_id: string; epoch: number; bot_user_id: string;
            bot_devices: AppsBotDeviceBundle[]; user_id: string; device_id: string;
        }) => Promise<{ sealed: unknown[]; skipped: string[]; key_check_b64: string; epoch: number }>;
    }

    interface ElectronAPI {
        onReady: (callback: () => void) => (() => void);
        getLocalIdentity: () => Promise<string | null>;
        /** Host platform, resolved synchronously in preload via process.platform. */
        platform: 'windows' | 'mac' | 'linux';
        /** Cipherline Next (the Rust/WebView2 host's shim); absent in Electron. */
        isRustHost?: boolean;
        /** macOS major version (15 = Sequoia); null off macOS or when unreadable. Absent on an older preload. */
        macOSMajor?: number | null;
        /** Machine hostname (from the main process), used as a friendly device label. */
        getDeviceName: () => Promise<string>;
        getDesktopSources: (types?: Array<'window' | 'screen'>, opts?: { thumbnails?: boolean }) => Promise<Array<{ id: string, name: string, thumbnailDataUrl: string }>>;
        /** One-time capture grant for the source the user just picked (electron/capture-consent.ts). */
        captureMintGrant: (sourceId: string, audio: boolean) => Promise<{ token: string }>;
        /** The live share restarts on the capture it already has: a grant continued from the share's own consent (live source only). */
        captureContinueGrant?: (sourceId: string, audio: boolean) => Promise<{ token: string; audio: boolean }>;
        resolveDesktopSource: (sourceId: string | null, withAudio?: boolean, grantToken?: string) => Promise<string | undefined>;
        onShowScreensharePicker: (callback: () => void) => () => void;
        /** Desktop annotation overlay for the local screen / window share
         *  (docs/video-annotation-design.md, Phase 5). Resolves to the show
         *  result, with a refusal reason when nothing can be overlaid; a main
         *  process older than that resolves a bare boolean. */
        annotationOverlayShow?: (sourceId: string, frame?: { width: number; height: number }, chosenDisplayId?: number, hint?: import('./utils/annotationOverlayTypes').OverlayShowHint) => Promise<boolean | import('./utils/annotationOverlayTypes').OverlayShowResult>;
        annotationOverlayHide?: () => Promise<void>;
        annotationOverlayPush?: (delta: import('./utils/annotationOverlayTypes').OverlayDelta) => void;
        /** Main took the overlay down by itself (X11: the compositing manager went away mid-share); unsubscribe fn returned. */
        onAnnotationOverlayEnded?: (callback: () => void) => () => void;
        /** macOS Screen Recording (TCC) status — exactly Electron's
         *  getMediaAccessStatus strings, or 'not-applicable' off macOS.
         *  Optional: an older preload won't have it. */
        getScreenCaptureAccess?: () => Promise<import('./utils/screenCapturePermission').ScreenCaptureAccess>;
        /** macOS only: opens System Settings → Privacy & Security → Screen
         *  Recording. No argument — the URL is hardcoded in the main process. */
        openScreenRecordingSettings?: () => Promise<boolean>;
        /** macOS camera / microphone status and Settings pane (utils/macMediaPermission.ts). */
        getMediaAccess?: (kind: 'camera' | 'microphone') => Promise<string>;
        openMediaPrivacySettings?: (kind: 'camera' | 'microphone') => Promise<boolean>;
        getAvatarKey: (attachmentId: string) => Promise<{ keyB64: string, nonceB64: string } | null>;
        setAvatarKey: (attachmentId: string, keyB64: string, nonceB64: string) => Promise<boolean>;
        /** Enumerate every `avatar_key:*` entry in the secure store — used
         *  by the encrypted-backup exporter. */
        listAvatarKeys: () => Promise<Record<string, { keyB64: string; nonceB64: string }>>;
        getSystemIdleTime: () => Promise<number>;
        perfRecord?: (rows: Array<{ at: number; ms: number; activity: string }>) => Promise<number>;
        perfGetLog?: () => Promise<Array<{ at: number; source: 'main' | 'renderer' | 'event' | 'metrics'; ms: number; activity: string }>>;
        perfClear?: () => Promise<void>;
        /** Call-engine breadcrumb kept by main (survives a renderer crash). */
        perfBreadcrumb?: (name: string, detail: string) => void;
        cameraHwCrashStrike?: () => Promise<boolean>;
        /** Lower main's stall threshold to 100 ms and sample per-process
         *  CPU/memory every 2 s for `ms` (default 60 s). */
        /** `frames: false` = no call is up, so Next's frame meter stays off (it would add the frames it measures). */
        perfStartCapture?: (ms?: number, opts?: { frames?: boolean }) => Promise<void>;
        /** Crash / issue reporter (electron/diagnostics.ts). `unknown` replies
         *  are narrowed by src/utils/diagnostics/ipc.ts. Optional: an older
         *  main process does not have them. */
        diagGetSystemInfo?: () => Promise<unknown>;
        diagGetPendingCrashes?: () => Promise<unknown>;
        diagClearPendingCrashes?: (signatures?: string[]) => Promise<void>;
        diagMarkCrashesSeen?: (signatures?: string[]) => Promise<void>;
        diagUncleanPromptOutcome?: (outcome: 'dismissed' | 'reviewed') => Promise<void>;
        diagGetSuppressedUnclean?: () => Promise<unknown>;
        diagRecordRendererCrash?: (payload: { name?: string; message?: string; stack?: string }) => Promise<void>;
        diagSaveReport?: (category: string, json: string) => Promise<{ status: 'saved' | 'cancelled' }>;
        onOsLockScreen: (callback: () => void) => () => void;
        /** Continuity: the OS power/lock signals one-for-one — 'lock-screen' |
         *  'unlock-screen' | 'suspend' | 'resume' (see utils/attentionState.ts). */
        onOsPowerSignal?: (callback: (signal: string) => void) => () => void;
        onOsResume: (callback: () => void) => () => void;
        /** Per-display refresh rate. Screen capture cannot exceed it — a
         *  `displayFrequency` of 0 means the platform didn't report one. */
        getDisplayRefreshRates?: () => Promise<Array<{ id: string; displayFrequency: number; isPrimary: boolean; hostsWindow?: boolean; captureFpsCeiling?: number | null }>>;
        /** True when a capture goes through the desktop's xdg-desktop-portal chooser (a native
         *  Wayland client), so asking for one can open a dialog. `restoreListed`: that portal re-opens a source
         *  the share listed with no dialog, so the capture may be re-opened by a quality change. Optional: an older main lacks it. */
        getShareCapturePath?: () => Promise<{ viaPortal: boolean; restoreListed?: boolean }>;
        /** Stream-stats overlay diagnostics for a screen-share source. Typed
         *  `unknown` on purpose: src/utils/screenShareDiagnostics.ts narrows
         *  it field by field (parseMainDiagnostics), so an older/newer main
         *  process can never feed the overlay a shape it trusts blindly. */
        getScreenShareDiagnostics?: (sourceId: string, sharedRect?: { x: number; y: number; width: number; height: number } | null) => Promise<unknown>;
        /** Electron → Next hand-over (utils/kvHandover.ts). Electron registers the
         *  row collector; Next's host offers the moved rows once, then hears back. */
        setHandoverCollector?: (fn: (() => Promise<unknown>) | null) => void;
        handoverTake?: () => Promise<unknown>;
        handoverDone?: (ok: boolean) => Promise<unknown>;
        /** Windows: where a shared window is and which screens hold it (geometry + booleans, never a
         *  title), for the window-capture fallback. `unknown`: windowShareFallback.parseWindowGeometry narrows it. */
        getWindowShareGeometry?: (sourceId: string, windowOnly?: boolean) => Promise<unknown>;
        /** HDR screen shares (Windows, electron/hdr-share.ts). Results are
         *  `unknown` on purpose: src/utils/hdrSharePipeline.ts narrows them. */
        hdrShare?: {
            probe: (sourceId: string) => Promise<unknown>;
            start: (sourceId: string, grantToken: string | undefined, opts: { width: number; height: number; maxFps: number }) => Promise<unknown>;
            stop: (session?: number) => Promise<void>;
            stats: () => Promise<unknown>;
            setFrameReceiver: (cb: ((frame: VideoFrame, session: number) => void) | null) => void;
            onEnded: (cb: ((session: number, reason: string) => void) | null) => void;
        };
        /** Chromium's per-frame capture timing (only while the capture timing
         *  log is on; otherwise resolves null). Narrowed by parseCaptureTiming.
         *  `frames`: summarise only the newest N polls (integer 10–300; main
         *  refuses anything else with null). Omitted = 300. */
        getScreenCaptureTiming?: (frames?: number) => Promise<unknown>;
        /** Settings → Advanced startup flags (screen capture method, capture
         *  timing log), kept by main in <userData>/startup-flags.json and
         *  applied on the next launch. `unknown` on purpose: narrowed by
         *  src/utils/startupFlags.ts parseStartupFlagsState. Optional because
         *  an older main process does not have them. */
        /** Optional SOCKS5 proxy (main: electron/proxy-settings.ts). Saved at once, applied on the next launch. */
        getProxySettings?: () => Promise<unknown>;
        setProxySettings?: (cfg: { enabled: boolean; host: string; port: number; username: string; password?: string }) => Promise<unknown>;
        testProxy?: () => Promise<unknown>;
        getStartupFlags?: () => Promise<unknown>;
        /** Rejects on an unknown key or a value outside the enum. */
        setStartupFlags?: (patch: { screenCapturer?: 'auto' | 'dxgi' | 'wgc'; captureLog?: boolean; gamingVideo?: boolean; linuxHwEncode?: boolean; linuxHwDecode?: boolean }) => Promise<unknown>;
        /** Linux + NVIDIA: VA-API driver status / one-click install (electron/nvidia-vaapi-install.ts). No arguments
         *  by design (main picks the package). `unknown`: narrowed by src/utils/nvidiaVaapi.ts. Optional: older mains. */
        getNvidiaVaapiStatus?: () => Promise<unknown>;
        installNvidiaVaapiDriver?: () => Promise<unknown>;
        /** Linux + Intel/AMD: VA-API encoder-driver status / one-click install (electron/video-encode-driver.ts). No arguments
         *  by design. `unknown`: narrowed by src/utils/videoEncodeDriver.ts. Optional: older mains. */
        getVideoEncodeDriverStatus?: () => Promise<unknown>;
        installVideoEncodeDriver?: () => Promise<unknown>;
        /** Linux hardware video encode saw a failure (src/utils/linuxHwEncode.ts): one word from a fixed
         *  list; main keeps at most one record per launch. Resolves true when main accepted the word. */
        reportLinuxHwEncodeFailure?: (kind: 'gpu_crash' | 'hw_lost' | 'stall' | 'drift' | 'high_start') => Promise<boolean>;
        /** Quit normally and start again (Electron relauncher). */
        relaunchApp?: () => Promise<void>;
        /** main → renderer: the GPU process died and is being restarted
         *  (electron/gpu-restart.ts). `unknown`: narrowed by
         *  src/utils/gpuRecovery.ts parseGpuRestartedPayload. Optional:
         *  older main processes. Returns the unsubscribe function. */
        onGpuProcessRestarted?: (callback: (payload: unknown) => void) => () => void;
        /** renderer → main: what the renderer did about GPU restart `seq`. */
        reportGpuRecovery?: (report: { seq: number; outcome: 'recovered' | 'restart_prompted' | 'not_in_call' }) => Promise<void>;
        /** A call started (true) / ended (false) — main raises / restores
         *  process priority while "Prioritize call video while gaming" is on
         *  (electron/gaming-video-mode.ts). Optional: older main processes. */
        setCallMediaActive?: (active: boolean) => Promise<void>;
        /** A screen share went live (true) / ended (false) — main raises /
         *  restores process priority and holds / releases a power request
         *  while "Prioritize calls and screen share while gaming" is on
         *  (electron/share-boost.ts). Optional: older main processes. */
        setShareActive?: (active: boolean) => Promise<void>;
        /** OUR camera is published (true) / off or the call ended (false) —
         *  main keeps the webcam's capture process out of OS throttling while
         *  "Prioritize calls and screen share while gaming" is on. Optional: older mains. */
        setCameraActive?: (active: boolean) => Promise<void>;
        /** What has the screen right now (Windows; null elsewhere or without the
         *  addon). `unknown` on purpose: src/utils/foregroundInfo.ts narrows it.
         *  `sourceId` = the share's capture source id (lets main say whether the
         *  foreground window is on the shared screen). Optional: older mains. */
        getShareForegroundInfo?: (sourceId?: string) => Promise<unknown>;
        /** Quick Screen Share: source id of the window that was in front when the
         *  global shortcut was pressed (read by main at that moment), null = fall
         *  back. Takes no arguments. Optional: older mains. */
        getQuickShareForegroundSource?: () => Promise<string | null>;
        /** Main applied / re-applied / restored the share's OS power-throttling
         *  opt-out. `unknown` on purpose (src/utils/sharePowerEvent.ts narrows it). */
        onSharePower?: (cb: (report: unknown) => void) => () => void;
        /** Main raised / re-applied / restored the share's GPU scheduling class.
         *  `unknown` on purpose (src/utils/shareGpuSchedEvent.ts narrows it). */
        onShareGpuSched?: (cb: (report: unknown) => void) => () => void;
        /** Cipherline Next on Windows: the capture runs on another method, or none gave
         *  a picture. `unknown` on purpose (src/utils/shareCaptureNotice.ts narrows it). */
        onShareCaptureNotice?: (cb: (notice: unknown) => void) => () => void;

        // On-disk GIF library — each favorite lives as an AES-GCM-encrypted
        // `.enc` file under userData/cipherline-gifs/. Backup reads every
        // file via IPC; restore writes them back.
        listGifFiles: () => Promise<string[]>;
        readGifFile: (id: string) => Promise<Uint8Array>;
        writeGifFile: (id: string, data: Uint8Array) => Promise<void>;

        // Generate/load Signal identity and return the bundle for server upload.
        // `is_new`: this call minted the identity. For an existing identity the
        // one-time prekeys are newest-first, capped at 200, and gated by
        // `opts.unclaimedPrekeyIds` when given (may then be EMPTY).
        ensureIdentityBundle: (deviceId: string, opts?: { unclaimedPrekeyIds?: number[] }) => Promise<{
            device_id: string;
            is_new?: boolean;
            identity_key_pub_b64: string;
            registration_id: number;
            signed_prekey: { id: number; pub_b64: string; sig_b64: string };
            one_time_prekeys: { prekey_id: number; prekey_pub_b64: string }[];
        }>;
        // Top-up / signed-prekey rotation bundle (see preload.ts). With
        // `otpPoolLow` set, null means "nothing needs publishing".
        getRotationBundle?: (opts?: {
            rotateSpk?: boolean;
            unclaimedPrekeyIds?: number[];
            retiredPrekeyIds?: number[];
            otpPoolLow?: boolean;
        }) => Promise<{
            identity_key_pub_b64: string;
            registration_id: number;
            signed_prekey: { id: number; pub_b64: string; sig_b64: string };
            one_time_prekeys: { prekey_id: number; prekey_pub_b64: string }[];
        } | null>;
        // Paging cursor for GET /v1/keys/status `held_from`. Integer or null.
        getLowestHeldOtpId?: () => Promise<number | null>;

        // E2EE message encryption/decryption (ECIES v:3 sealed sender, runs in main process)
        // senderDeviceId is optional (RC-7 / Phase 5 — TOFU per (user, device)).
        encryptMessage: (contentJson: string, senderUserId: string, devices: { device_id: string; spk_pub_b64: string; sig_b64?: string; identity_pub_b64?: string; otp_pub_b64?: string | null; otp_id?: number | null }[], senderDeviceId?: string, conversationId?: string) => Promise<string>;
        // v2: also returns which devices actually got wrapped (RC-2 fix — see encryptAndAddress.ts).
        encryptMessageV2: (contentJson: string, senderUserId: string, devices: { device_id: string; spk_pub_b64: string; sig_b64?: string; identity_pub_b64?: string; otp_pub_b64?: string | null; otp_id?: number | null }[], senderDeviceId?: string, conversationId?: string) => Promise<{ envelope_b64: string; wrapped_device_ids: string[] }>;
        decryptMessage: (ciphertextB64: string, myDeviceId: string) => Promise<{ contentJson: string; senderPub?: string; senderUserId?: string; senderDeviceId?: string; usedOneTimePrekey?: boolean; boundConversationId?: string }>;

        // Native WASAPI ApplicationLoopback audio capture (Windows)
        getPidFromSourceId: (sourceId: string) => Promise<number | null>;
        getOwnPid: () => Promise<number>;
        /** Returns true only if the native audio_capture.node addon loaded successfully
         *  (Windows only). Renderer should gate native capture on this, not on the mere
         *  presence of startWindowAudioCapture (which is always exposed by preload). */
        isAudioCaptureSupported: () => Promise<boolean>;
        /** What the OS says about each output device (electron/audio-output-facts.ts); [] when unreadable. Optional: an older preload lacks it. */
        getAudioOutputFacts?: () => Promise<unknown[]>;
        startWindowAudioCapture: (pid: number, mode?: 'include' | 'exclude', grantToken?: string) => Promise<boolean>;
        stopWindowAudioCapture: () => Promise<void>;
        /** Linux Wayland window shares: the apps playing audio right now, as handles main issued
         *  (electron/app-audio.ts). [] anywhere else. */
        listAudioApps?: () => Promise<{ handle: string; name: string; binary: string }[]>;
        /** Start capturing ONE app's audio, by a handle from listAudioApps and the share grant. */
        startAppAudioCapture?: (handle: string, grantToken?: string) => Promise<boolean>;
        onWindowAudioChunk: (
            callback: (chunk: { sampleRate: number; channels: number; data: ArrayBuffer }) => void
        ) => void;
        removeWindowAudioChunkListener: () => void;
        /** Fires once when the native addon detects the captured process exited
         *  mid-share (distinct from silence — see audio_capture.cc's IsProcessAlive). */
        onWindowAudioProcessExited: (callback: () => void) => void;
        removeWindowAudioProcessExitedListener: () => void;
        onWindowAudioFailed: (callback: (info: { reason: string }) => void) => void;
        removeWindowAudioFailedListener: () => void;

        // Filesystem & dialogs (for backup/restore)
        saveFileAs: (opts: {
            title?: string;
            defaultPath?: string;
            filters?: { name: string; extensions: string[] }[];
        }, data: Uint8Array) => Promise<{ canceled: boolean; filePath?: string; size?: number }>;
        showSaveDialog: (opts: {
            title?: string;
            defaultPath?: string;
            filters?: { name: string; extensions: string[] }[];
            properties?: string[];
        }) => Promise<{ canceled: boolean; filePath?: string }>;
        showOpenDialog: (opts: {
            title?: string;
            defaultPath?: string;
            filters?: { name: string; extensions: string[] }[];
            properties?: ('openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles' | 'createDirectory' | 'promptToCreate' | 'noResolveAliases' | 'treatPackageAsDirectory' | 'dontAddToRecent')[];
        }) => Promise<{ canceled: boolean; filePaths: string[] }>;
        writeFile: (filePath: string, data: Uint8Array) => Promise<{ ok: boolean; size: number }>;
        writeBackupFile: (dir: string, filename: string, data: Uint8Array) => Promise<{ ok: boolean; path: string; size: number }>;
        readFile: (filePath: string) => Promise<ArrayBuffer>;
        readDir: (dirPath: string) => Promise<string[]>;
        deleteFile: (filePath: string) => Promise<{ ok: boolean }>;
        registerDir: (dirPath: string) => Promise<{ ok: boolean }>;
        // Streamed single-file backup writer + ranged reader (backupContainer.ts).
        backupBeginWrite: (dir: string, filename: string, mode?: 'fresh' | 'update') => Promise<{ sessionId: string; size: number }>;
        backupAppend: (sessionId: string, data: Uint8Array) => Promise<void>;
        backupWriteAt: (sessionId: string, offset: number, data: Uint8Array) => Promise<void>;
        backupCommit: (sessionId: string) => Promise<{ path: string; size: number }>;
        backupAbort: (sessionId: string) => Promise<void>;
        backupStat: (filePath: string) => Promise<{ size: number; mtimeMs: number } | null>;
        backupReadRange: (filePath: string, offset: number, length: number) => Promise<ArrayBuffer>;
        backupStagingDir: () => Promise<string>;
        // Drive REST lives in the main process (no token ever reaches the
        // renderer) — see electron/drive-api.ts for what each call validates.
        gdriveResolveFolder: (storedFolderId: string | null | undefined, create: boolean) => Promise<{ folderId: string | null; recovered: boolean }>;
        gdriveEnsureFolder: () => Promise<{ folderId: string }>;
        gdriveResolveBackupTarget: (storedFolderId: string | null | undefined, fileName: string) => Promise<
            | { kind: 'folder'; folderId: string; recovered: boolean }
            | { kind: 'file'; folderId: string; file: DriveBackupFile }>;
        gdriveLocateBackup: (storedFolderId: string | null | undefined, fileBase: string | null | undefined) => Promise<{
            file: DriveBackupFile | null; folderId: string | null; recovered: boolean; inFolder: boolean;
        }>;
        gdriveStatFile: (fileId: string) => Promise<{ size: number; modifiedTime?: string } | null>;
        gdriveFindFile: (folderId: string, fileName: string) => Promise<DriveBackupFile | null>;
        gdriveListFolder: (folderId: string) => Promise<DriveBackupFile[]>;
        gdriveDeleteFolderFiles: (folderId: string, names: string[]) => Promise<{ deleted: number; failed: number }>;
        gdriveUploadFile: (folderId: string, fileName: string, filePath: string, existingFileId?: string) => Promise<{ id: string; size: number; md5Checksum: string }>;
        gdriveDownloadFile: (fileId: string, fileName: string) => Promise<{ path: string; size: number }>;
        onGdriveTransferProgress: (cb: (p: { kind: 'upload' | 'download'; done: number; total: number }) => void) => (() => void);

        // Auto-updater — full lifecycle. Canonical shape lives in
        // electron/updater-state.ts (UpdateState); mirrored here rather than
        // imported since this is an ambient .d.ts for the renderer and that
        // module is main-process-only. Keep the two in sync by hand.
        //
        // Failures stay in the app: 'retrying' (automatic, with backoff) and
        // 'failed' (Retry button). 'manual' — a direct download link — exists
        // only for a Linux AppImage that cannot replace itself (see that
        // file's module doc).
        /** Fires when the OS resumes from sleep / unlocks. Returns an unsubscribe. */
        onAppResumed: (callback: () => void) => () => void;
        /** ONE coalesced event per wake episode (electron/power-events.ts),
         *  sent ~1.5 s after the OS signal. Durations only. */
        onPowerResumed?: (callback: (p: {
            reason: 'resume' | 'unlock' | 'resume+unlock' | 'clock-jump';
            asleepMs: number | null;
            lockedMs: number | null;
            at: number;
        }) => void) => () => void;
        /** The main window came back from minimized / hidden (tray) — once per
         *  restore, the restore/show/focus burst coalesced. */
        onWindowRestored?: (callback: (p: { from: 'minimized' | 'hidden'; hiddenMs: number | null; at: number }) => void) => () => void;
        onUpdateState: (callback: (state: UpdateStateShape) => void) => () => void;
        getUpdateState: () => Promise<UpdateStateShape>;
        quitAndInstall: () => Promise<void>;
        /** Force an update check now (Settings → Advanced). True = a real
         *  check was dispatched; false = this build has no updater to ask
         *  (dev server / smoke test). Rejects if the check fails. The outcome
         *  itself lands on onUpdateState, not in this return value. */
        checkForUpdatesNow: () => Promise<boolean>;
        /** In-app Retry after a failed update attempt (fresh, full download).
         *  False in a build with no updater. Absent on an older preload. */
        retryUpdate?: () => Promise<boolean>;
        setNextMoveCohort?: (inCohort: boolean) => Promise<boolean>;
        // Update channel — 'latest' is the default real-user stream,
        // 'staging' is the opt-in pre-release stream backed by
        // staging.yml/staging-mac.yml in the same updates bucket.
        getUpdateChannel: () => Promise<'latest' | 'staging'>;
        setUpdateChannel: (channel: 'latest' | 'staging') => Promise<'latest' | 'staging'>;
        // Staging lock (electron/staging-lock.ts; shapes mirrored by hand —
        // src/ must not import from electron/). Main owns the state and the
        // password check; setUpdateChannel('staging') rejects with a message
        // containing 'STAGING_LOCKED' while locked.
        getStagingLockStatus: () => Promise<{
            /** The lock exists in this build at all (packaged, not smoke test, or dev preview). */
            enforced: boolean;
            /** Show the full-screen unlock screen until unlocked. */
            isStagingBuild: boolean;
            unlocked: boolean;
            retryAfterMs: number;
        }>;
        /** Password ≤ 256 chars; main rejects anything else. */
        unlockStaging: (password: string) => Promise<{ ok: boolean; retryAfterMs: number }>;
        relockStaging: () => Promise<{ enforced: boolean; isStagingBuild: boolean; unlocked: boolean; retryAfterMs: number }>;

        // Custom window controls (Windows / Linux only — not invoked on macOS)
        minimizeWindow: () => void;
        maximizeWindow: () => void;
        closeWindow: () => void;
        isMaximized: () => Promise<boolean>;
        onMaximizeChange: (callback: (maximized: boolean) => void) => () => void;

        /** Returns the absolute filesystem path for a File object.
         *  Replaces File.path which was removed in Electron 32.
         *  Returns '' for in-memory / clipboard files that have no disk path. */
        getPathForFile: (file: File) => string;

        // Large-file streaming upload (files > 200 MB)
        encryptFileToTemp: (filePath: string) => Promise<{
            tempPath: string;
            keyB64: string;
            ivB64: string;
            encryptedSize: number;
        }>;
        streamUpload: (params: {
            url: string;
            filePath: string;
            contentType: string;
            size: number;
        }) => Promise<void>;
        onUploadProgress: (cb: (progress: { uploaded: number; total: number }) => void) => (() => void);
        onEncryptProgress: (cb: (progress: { encrypted: number; total: number }) => void) => (() => void);

        // Chunk-based file encryption — no file-path dependency, safe for any file size.
        // The renderer reads File.slice().arrayBuffer() in 16 MB increments and streams
        // each chunk to the main process for AES-256-GCM encryption.
        chunkEncryptBegin: () => Promise<{ sessionId: string }>;
        chunkEncryptWrite: (sessionId: string, chunk: Uint8Array) => Promise<void>;
        chunkEncryptEnd: (sessionId: string) => Promise<{ tempPath: string; keyB64: string; ivB64: string; encryptedSize: number }>;
        chunkEncryptAbort: (sessionId: string) => Promise<void>;

        // Sender-key channel crypto
        encryptChannelMessage: (contentJson: string, channelId: string, sender?: { user_id?: string | null; device_id?: string | null }) => Promise<{
            epoch: number;
            nonce_b64: string;
            ciphertext_b64: string;
            signature_b64: string;
        }>;
        decryptChannelMessage: (params: {
            channel_id: string;
            epoch: number;
            nonce_b64: string;
            ciphertext_b64: string;
            signature_b64: string;
            sender_identity_pub_b64: string;
            message_id?: string | null;
            sender_user_id?: string | null;
            sender_device_id?: string | null;
            /** Server row created_at — the unbound-message cutoff reads it. */
            created_at?: string | null;
        }) => Promise<string>;
        /** A page of channel rows in one round trip (at most 64, oldest first); one slot per row. Absent on older hosts. */
        decryptChannelMessages?: (rows: Array<{
            channel_id: string;
            epoch: number;
            nonce_b64: string;
            ciphertext_b64: string;
            signature_b64: string;
            sender_identity_pub_b64: string;
            message_id?: string | null;
            sender_user_id?: string | null;
            sender_device_id?: string | null;
            created_at?: string | null;
        }>) => Promise<Array<{ ok: true; value: string } | { ok: false; error: string }>>;
        setChannelKey: (channelId: string, epoch: number, keyB64: string, rotatesAt: string, replaceIfFingerprintB64?: string) => Promise<'stored' | 'duplicate' | 'conflict'>;
        exportAllChannelKeys: () => Promise<Record<string, Record<string, { keyHex: string; rotatesAt: string }>>>;
        installTransferredChannelKeys: (channels: Record<string, Record<string, { keyHex: string; rotatesAt: string }>>) => Promise<{ installed: number; channels: string[] }>;
        getLatestChannelEpoch: (channelId: string) => Promise<number | null>;
        getLatestChannelEpochRotatesAt: (channelId: string) => Promise<string | null>;
        listChannelEpochs: (channelId: string) => Promise<number[]>;
        setProtectedEpochs: (channelId: string, epochs: number[]) => Promise<void>;
        getChannelKey: (channelId: string, epoch: number) => Promise<string | null>;
        makeHistoryLink?: (channelId: string, olderEpoch: number) => Promise<string | null>;
        openHistoryLink?: (channelId: string, olderEpoch: number, linkB64: string, olderFingerprintB64: string, rotatesAtIso?: string) => Promise<'stored' | 'duplicate' | 'conflict' | 'failed'>;
        makeInviteCopy?: (secret: string, code: string, channelId: string, epoch: number) => Promise<string | null>;
        openInviteCopy?: (secret: string, code: string, channelId: string, epoch: number, copyB64: string, fingerprintB64: string, rotatesAtIso?: string) => Promise<'stored' | 'duplicate' | 'conflict' | 'failed'>;
        /** Server key (electron/server-key.ts; Rust: desktop-host server_key.rs). Optional: absent = the apps fall back to today's delivery. */
        serverKeyMint?: (serverId: string, channelId: string, anchorChannelId: string, anchorEpoch: number, atEpoch?: number) => Promise<{ epoch: number; keyB64: string; rotatesAt: string } | null>;
        serverKeyDeriveInstall?: (serverId: string, channelId: string, epoch: number, anchorChannelId: string, anchorEpoch: number, fingerprintB64: string, rotatesAtIso?: string) => Promise<'stored' | 'duplicate' | 'conflict' | 'failed'>;
        takeDeepLinkInviteSecret?: (code: string) => Promise<string | null>;
        newInviteSecret?: () => Promise<string>;
        makeInviteAnchor?: (secret: string, code: string, serverId: string, anchorChannelId: string, anchorEpoch: number) => Promise<string | null>;
        openInviteAnchor?: (code: string, serverId: string, anchorChannelId: string, anchorEpoch: number, lockedB64: string) => Promise<string | null>;
        getChannelKeyFingerprint: (channelId: string, epoch: number) => Promise<string | null>;
        listChannelEpochFingerprints: (channelId: string) => Promise<Record<number, string>>;
        /** Bot protocol v1 (task T9). Absent on the Next host until its half lands; check before use. */
        apps?: AppsBridge;
        discardChannelKey: (channelId: string, epoch: number) => Promise<void>;
        /** Optional: absent on a main process that predates it. */
        discardChannelKeyIfFingerprint?: (channelId: string, epoch: number, fingerprintB64: string) => Promise<boolean>;
        rotateChannelKey: (channelId: string, atEpoch?: number) => Promise<{ epoch: number; keyB64: string; rotatesAt: string }>;
        getLocalMasterKeyStatus: () => Promise<{ status: 'ok' | 'absent' | 'locked' }>;
        // NOTE: there is deliberately no `getLocalMasterKeyEx` here any more.
        // The device master key does not cross the context bridge; the two
        // channels below do its work in the main process instead.
        secureKvOpen: (records: Array<{ k: string; o: string | null; b: Uint8Array }>) => Promise<Array<{ k: string; v: string | null }>>;
        secureKvSeal: (records: Array<{ k: string; o: string | null; v: string }>) => Promise<Array<{ k: string; b: Uint8Array | null }>>;
        getBlobCacheKey: () => Promise<{ status: 'ok'; keyB64: string } | { status: 'absent' } | { status: 'locked' }>;
        /** Gated on a main-process confirmation dialog (electron/recovery-key-gate.ts).
         *  Returns a DISCRIMINATED result, never a bare string: a decline must not be
         *  reported to the user as "unavailable on this device". */
        revealRecoveryKey: () => Promise<
            | { ok: true; keyB64: string }
            | { ok: false; reason: 'locked' | 'declined' | 'busy' }
            | null
        >;
        recoverWithKey: (keyB64: string) => Promise<boolean>;
        factoryResetSecureStore: () => Promise<boolean>;
        getSecureStoreCorruption: () => Promise<{ backupFileName: string } | null>;
        getKeyProtection?: () => Promise<{
            level: 'os_keystore' | 'obfuscated' | 'plaintext' | 'unknown';
            reason: 'backend' | 'legacy_wrap' | 'no_keystore' | null;
            backend: string | null;
            platform: string;
            showNotice: boolean;
        }>;
        ackKeyProtectionNotice?: () => Promise<boolean>;
        getKeyringStatus?: () => Promise<{
            state: 'not-applicable' | 'unlocked' | 'denied' | 'no-service';
            walletName: string | null;
            firstRun: boolean;
            degraded: boolean;
        }>;
        retryKeyringUnlock?: () => Promise<boolean>;
        /** "Import from Discord" bridge into electron/discord-import (the bot token never crosses back). */
        discordImport?: import('./utils/discordImport/types').DiscordImportApi;
        fetchBinary: (url: string) => Promise<{ b64: string; mimeType: string }>;
        /** Link embeds: YouTube title/channel via main (electron/media-embed). null on any failure. */
        youtubeOEmbed?: (id: string) => Promise<{ title: string; author: string } | null>;
        /** Link embeds: a direct media link → its clmedia:// stream URL (electron/media-embed). */
        registerMedia?: (url: string, kind: 'video' | 'image') => Promise<{ ok: true; src: string } | { ok: false }>;
        /** Link embeds: a clip page (Medal, Streamable, …) → the clmedia:// URL of its video, resolved by main on click. */
        resolveClipMedia?: (pageUrl: string) => Promise<{ ok: true; src: string; width?: number; height?: number; title?: string } | { ok: false; reason: 'unsupported' | 'no-media' | 'failed' }>;
        /** Link embeds: a SENDER-named video file for a clip page → its clmedia:// URL (provider media hosts only). */
        registerClipMedia?: (pageUrl: string, mediaUrl: string) => Promise<{ ok: true; src: string } | { ok: false }>;
        /** Link embeds (phase 4): a SENDER-named video file for an X / Reddit post → its clmedia:// URL (video.twimg.com / v.redd.it only). */
        registerPostMedia?: (pageUrl: string, mediaUrl: string) => Promise<{ ok: true; src: string } | { ok: false }>;
        bandcampPlayer?: (pageUrl: string) => Promise<{ kind: 'album' | 'track'; id: string } | null>;
        /** The SENDER's frame grab: a fresh, byte-budgeted clmedia:// URL for the video its unfurler found (clip page, post, direct video link). */
        registerThumbMedia?: (pageUrl: string, mediaUrl: string) => Promise<{ ok: true; src: string } | { ok: false }>;
        /** Sender-side link preview (electron/unfurl): a draft embed + preview image bytes, built on THIS device. */
        unfurlLink?: (url: string) => Promise<{ ok: true; embed: Record<string, unknown>; image?: { bytes: Uint8Array; mime: string }; icon?: { bytes: Uint8Array; mime: string }; images?: { bytes: Uint8Array; mime: string }[]; snapshot?: true; snapshotable?: true; copy?: { mediaUrl: string; mime: string; bytes?: number }; transient?: true } | { ok: false; reason: string }>;
        /** A snapshot of a page unfurlLink flagged `snapshot: true` (electron/unfurl/page-snapshot.ts). */
        snapshotPage?: (url: string, token: string) => Promise<{ ok: true; bytes: Uint8Array; mime: 'image/png'; width: number; height: number; ms: number } | { ok: false; reason: string }>;
        cancelPageSnapshot?: (token: string) => Promise<boolean>;
        /** The sender's copy of media from an expiring link that unfurlLink offered (`copy`): the whole file, capped and sniffed in main. */
        fetchMediaCopy?: (url: string, maxBytes: number) => Promise<{ ok: true; bytes: Uint8Array; mime: string; width?: number; height?: number; duration_s?: number; has_audio?: boolean; animated?: boolean } | { ok: false; reason: string }>;
        openExternal: (url: string) => Promise<void>;
        /** PayPal's approval page in a window of the app. */
        paypalApprove?: (url: string) => Promise<'approved' | 'cancelled'>;
        /** A payment method that redirects (payment-windows.ts): resolves when the app's payment window closes. */
        payRedirectWait?: () => Promise<'returned' | 'closed' | 'none'>;
        payRedirectDone?: () => Promise<void>;
        configureDesktopShortcuts?: () => Promise<boolean>;
        syncGlobalShortcuts: (map: Record<string, string>, portalMap?: Record<string, string>) => Promise<{ failed: string[]; status?: { mode: 'native' | 'portal' | 'unavailable'; reason: string; desktop: string; portal?: { bound: string[]; notBound: string[] }; appId?: string } }>;
        onGlobalShortcut: (callback: (actionId: string) => void) => () => void;
        setGlobalHoldKey?: (slot: string, combo: string | null) => Promise<{ ok: true; watching: boolean } | { ok: false; reason: 'unsupported' | 'bad-key' | 'failed'; detail?: string }>;
        onGlobalHoldState?: (callback: (slot: string, down: boolean) => void) => () => void;
        /** Dry run of a hold key (utils/holdKeys.ts parseHoldKeySupport reads the reply). */
        checkGlobalHoldKey?: (combo: string) => Promise<unknown>;
        onHoldKeyElevation?: (callback: (blocked: boolean) => void) => () => void;
        getHoldKeyDiagnostics?: () => Promise<unknown>;
        getUserDataPath: () => Promise<string>;
        /** Settings → Storage → where local data is kept (utils/storageLocation.ts). Absent in older builds. */
        storageLocation?: import('./utils/storageLocation').StorageLocationApi;
        /** The safe copy of the message store (utils/storeSafety.ts). Absent in older builds. */
        storeSafety?: import('./utils/storeSafety').StoreSafetyBridge;
        setContentProtection: (enabled: boolean) => void;
        /** The call in a window of its own (components/call/popout). Absent on a host that cannot open one. */
        callPopout?: import('./components/call/popout/popoutBridge').CallPopoutBridge;
        onDeepLinkInvite: (cb: (code: string) => void) => (() => void);
        getPendingDeepLinkCode: () => Promise<string | null>;
        onDeepLinkRef: (cb: (code: string) => void) => (() => void);
        getPendingDeepLinkRef: () => Promise<string | null>;
        /** `cipherline://theme#clth1.…` (the website's "Open in Cipherline"): the share code, shape-checked in main only. */
        onDeepLinkTheme?: (cb: (code: string) => void) => (() => void);
        onDeepLinkDiscover?: (cb: (slug: string) => void) => (() => void);
        getPendingDeepLinkDiscover?: () => Promise<string | null>;
        getPendingDeepLinkTheme?: () => Promise<string | null>;
        /** First-launch install hand-off: one of OUR landing-page links on the
         *  clipboard (`{kind, code}`), else null. Never raw clipboard text. */
        peekAttributionClipboard: () => Promise<{ kind: 'ref' | 'invite'; code: string } | null>;
        /** `source: 'rpc'` = a local app announced it over Rich Presence, with detail lines (utils/richPresence.ts). */
        onGameDetected: (cb: (data: import('./utils/richPresence').BridgeGame) => void) => (() => void);
        onGameStopped: (cb: () => void) => (() => void);
        getCurrentGame: () => Promise<import('./utils/richPresence').BridgeGame | null>;
        /** A game that normally announces Rich Presence is running while another Rich Presence app holds the endpoint. */
        onRichPresenceHeld?: (cb: (data: { name: string }) => void) => (() => void);
        /** The detected game's executable icon (small PNG data URL), launcher and Steam id, read by main. */
        getCurrentGameArt?: () => Promise<{ name: string; icon: string | null; store: string | null; appId: number | null } | null>;
        /** Settings → Game activity off stops main's background process scan. */
        setGameDetectionEnabled?: (enabled: boolean) => void;
        getRunningProcesses: () => Promise<string[]>;

        // System behavior toggles (Appearance → System section in Settings)
        // "Start at login" on every platform (the name predates mac/Linux).
        getStartWithWindows: () => Promise<boolean>;
        /** supported=false in dev builds; needsApproval = macOS 13+ "allow in Login Items". */
        getLoginItemState?: () => Promise<{ supported: boolean; enabled: boolean; needsApproval: boolean }>;
        /** Resolves with the state re-read from the OS after the write (older builds: void). */
        setStartWithWindows: (enabled: boolean) => Promise<{ supported: boolean; enabled: boolean; needsApproval: boolean } | void>;
        /** Interface size (electron/ui-scale.ts). Optional: older mains and other hosts may lack it. Results are validated by src/utils/a11y/uiScale.ts toUiScaleState. */
        getUiScale?: () => Promise<unknown>;
        setUiScale?: (percent: number) => Promise<unknown>;
        onUiScaleChanged?: (cb: (state: { percent: number; effective: number; max: number; source: string }) => void) => () => void;
        getStartMinimized: () => Promise<boolean>;
        setStartMinimized: (enabled: boolean) => Promise<void>;
        /** The device's theme (electron/theme-boot.ts): id shown + preference picked. Absent on an older preload. */
        bootThemeId?: string;
        getTheme?: () => Promise<{ id: string; pref?: string }>;
        setTheme?: (pref: string) => Promise<{ id: string; pref?: string }>;
        onThemeChanged?: (cb: (state: { id: string; pref?: string; custom?: unknown }) => void) => () => void;
        /** The device's active custom theme (electron/theme-custom-boot.ts payload), read before the page loaded. */
        bootCustomTheme?: unknown;
        /** Store + paint a custom theme device-level (src/theme/customTheme.ts customBootPayload). */
        setCustomTheme?: (payload: unknown) => Promise<unknown>;
        /** Live theme preview: paint the window from a custom theme payload, storing nothing (theme:preview). */
        previewTheme?: (payload: unknown) => Promise<unknown>;
        /** End a live theme preview: main repaints the stored theme (theme:preview-end). */
        endThemePreview?: () => Promise<unknown>;
        /** Night dive on screen: main paints the Windows/Linux caption overlay to match the darkened title bar (window:night-dive). Absent on an older preload. */
        setNightDive?: (active: boolean) => void;
        getMinimizeToTray: () => Promise<boolean>;
        setMinimizeToTray: (enabled: boolean) => Promise<void>;
        readClipboard: () => Promise<string>;
        writeClipboard: (text: string) => Promise<void>;
        /** Put a PNG on the OS clipboard ("Copy image"). Main rejects non-PNG / oversize input. Optional: older mains lack it. */
        clipboardWriteImage?: (png: Uint8Array) => Promise<void>;
        attestSign: () => Promise<string | null>;
        solvePow: (challenge: string, difficulty: number) => Promise<string | null>;
        getDeviceRegisterProof: (userId: string, proofTs: number) => Promise<{ identityPub: string; sig: string } | null>;

        // ── Device approval (DEVICE_APPROVAL_REQUIRED) — electron/device-approval-keys.ts.
        /** This device's identity public key (base64), generated on first need. */
        getIdentityPub?: () => Promise<string | null>;
        /** Sign an approve/deny decision for a pending device with this device's identity key.
         *  An `approve` makes the MAIN process show a native "Approve <name> (<platform>)?"
         *  dialog first (`display` is what it says; Cancel → null, nothing signed). `deny` never prompts. */
        signDeviceApproval?: (
            userId: string, approverDeviceId: string, pendingDeviceId: string,
            pendingIdentityKeyB64: string, decision: 'approve' | 'deny', ts: number,
            display?: { deviceName: string; platform: string },
        ) => Promise<{ identityPub: string; sig: string } | null>;
        /** Sign a QR-link approval so the linked session registers an approved device.
         *  Confirmed with a native dialog in main first; Cancel → null. */
        signLinkApproval?: (
            userId: string, approverDeviceId: string, linkId: string, newIdentityKeyB64: string | null, ts: number,
        ) => Promise<{ identityPub: string; sig: string } | null>;
        /** The public half of this device's recovery-derived keypair, signed by its identity key. */
        /** Sign the bytes the rules engine's `signingBytes()` produced for a server rule set (moderation Phase 3b); main refuses anything without the rule-set domain prefix. */
        signRuleSet?: (bytesB64: string) => Promise<{ identityPub: string; sig: string } | null>;
        getRecoveryCommitment?: (userId: string, deviceId: string, ts: number) => Promise<{ recoveryPub: string; identityPub: string; sig: string } | null>;
        /** Derive from a TYPED recovery key and sign the approval proof; the key is never stored. */
        proveRecoveryKey?: (
            typedKeyB64: string, userId: string, pendingDeviceId: string, pendingIdentityKeyB64: string, ts: number,
        ) => Promise<{ recoveryPub: string; sig: string } | null>;

        // ── QR sign-in (link) — electron/link-grant.ts holds the ephemeral
        // X25519 private key; it never crosses this bridge. docs/QR-LINKING.md §2.
        /** Mint the ephemeral keypair. Pass '' to mint before the server-issued
         *  link_id is known, then bind it with linkBind once the POST that
         *  creates it returns (see main.ts's 'link:begin' handler doc). */
        linkBegin: (linkId: string) => Promise<{ ekPubB64: string; fingerprint: string }>;
        /** Attach the real link_id to the session started by linkBegin(''). */
        linkBind: (linkId: string) => Promise<void>;
        /** Opens the sealed grant for the in-progress session. Rejects on ANY
         *  failure (bad envelope, wrong key, tampered ciphertext, mismatched
         *  link id) — there is no unsealed fallback to degrade to. */
        linkOpen: (envelopeB64: string, linkId: string) => Promise<import('./types/link').LinkGrantPayload>;
        linkEnd: () => Promise<void>;
        /** Mirror role (this desktop approves a phone that scanned its
         *  invite): seals a v2 grant to the phone's ephemeral key. */
        linkSeal: (payload: import('./types/link').LinkGrantPayload, ekPubB64: string, linkId: string) => Promise<string>;

        // ── Local history transfer between this account's own devices ("near" own-device role) ─────
        // Implemented by the Rust near-helper behind Electron main (macOS, Linux, Windows) and by the Rust host (Cipherline
        // Next). Present only on a build that ships the helper; the page always uses it (nearProbe says whether the helper runs). The proximity
        // sign-in members (nearShowStart / nearInviteStart / nearApproverStart / biometric probes) are NOT part of this
        // build. Types: ./types/near.ts.
        nearProbe?: () => Promise<import('./types/near').NearCapabilities>;
        nearGetState?: () => Promise<import('./types/near').NearSnapshot>;
        /** Every state change (full snapshot). Returns the unsubscribe function. */
        onNearState?: (cb: (s: import('./types/near').NearSnapshot) => void) => (() => void);
        /** The holder, only from `awaiting_approval`: gate (native confirm / password) -> approve -> transfer may start. */
        nearApprove?: () => Promise<import('./types/near').NearApproveResult>;
        /** Holder: decline. */
        nearRefuse?: () => Promise<void>;
        nearCancel?: () => Promise<void>;
        /** Sender, after approval: send the container file the backup writer spooled under `backupStagingDir()`. */
        nearTransferSend?: (opts: { path: string }) => Promise<void>;
        /** Receiver, after approval: start (or resume) receiving into the host's profile dir. */
        nearTransferReceive?: () => Promise<void>;
        /** Receiver: the finished container, or null while incomplete. */
        nearTransferResult?: () => Promise<import('./types/near').NearReceivedHistory | null>;
        /** Receiver: delete the received container and any partial progress. */
        nearTransferDiscard?: () => Promise<void>;
        /** Pause the running transfer (the host closes the connection after `abort { paused }`). */
        nearTransferPause?: () => Promise<void>;
        nearTransferResume?: () => Promise<void>;
        /** "Keep what arrived": a stopped receive's verified parts as a full-size sparse container file + the byte ranges that are real. */
        nearTransferKeepPartial?: () => Promise<import('./types/near').NearPartialFile>;
        /** Sender: one `near:prepare` row in the report's perf log (sizes, counts and timings only). */
        nearTrace?: (fields: Record<string, number | string>) => Promise<void>;
        /** `K_xfer` (standard base64) for the transfer container, released only after this device is approved (contract 11.15). */
        nearTransferKey?: () => Promise<Uint8Array | string>;
        /** Own-device transfer (contract 7): ask ANOTHER device of this account for its history. `ownDeviceId` = this device. */
        nearTransferRequest?: (opts: { deviceId: string; ownDeviceId: string }) => Promise<import('./types/near').NearSnapshot>;
        /** A `near_*` control message the page verified came from another device of this account (see utils/nearOwnTransport.ts). */
        nearOwnDeliver?: (a: { content: Record<string, unknown>; fromDeviceId: string; ownDeviceId: string; deviceLabel?: string; apiBase?: string; auth?: import('./types/near').NearAuth }) => Promise<string>;
        /** Electron only (the password gate): main asks for the account secret while `nearApprove` runs; `nearGateSubmit` hands the typed value to MAIN, which verifies it with the server. */
        onNearGatePrompt?: (cb: (p: import('./types/near').NearGatePrompt) => void) => (() => void);
        nearGateSubmit?: (ticket: string, value: string) => Promise<import('./types/near').NearGateSubmitResult>;
        nearGateCancel?: (ticket: string) => Promise<void>;
        /** An outgoing own-device control message: the page sends it through its E2EE self-fan-out to `to`. */
        onNearOwnOut?: (cb: (m: { to: string; content: Record<string, unknown> }) => void) => (() => void);

        onWindowFocus: (cb: () => void) => (() => void);
        /** Continuity (cross-device attention routing) — see preload.ts and
         *  main.ts for why blur/minimize/quit are pushed from main rather
         *  than relying only on the renderer's own DOM events. */
        onWindowBlur: (cb: () => void) => (() => void);
        onWindowMinimize: (cb: () => void) => (() => void);
        onWindowHide: (cb: () => void) => (() => void);
        onBeforeQuit: (cb: () => void) => (() => void);
        // Reliability audit (Phase J): main-process-detected renderer hang/recovery,
        // informational only — never implies the call/audio pipeline died.
        onRendererUnresponsive: (cb: () => void) => (() => void);
        onRendererResponsive: (cb: () => void) => (() => void);

        // Batch SecureStore ops, restricted to electron/secure-store-policy.ts's
        // allowlist — unknown key names are silently dropped by main.
        secureReplaceMany: (entries: Record<string, string>) => Promise<boolean>;
        secureGetMany: (keys: string[]) => Promise<Record<string, string | null>>;
        secureDeleteMany: (keys: string[]) => Promise<boolean>;

        // ── Notifications ────────────────────────────────────────────────────
        notifShow: (payload: {
            id: string; title: string; body: string; conv_id: string;
            hasReply?: boolean; replyPlaceholder?: string;
            /** Sender avatar, 96x96 PNG data URL; main validates it and falls back to the app icon. */
            iconDataUrl?: string;
        }) => Promise<void>;
        notifSetBadge: (count: number, hasMention?: boolean) => Promise<void>;
        notifFlashTaskbar: () => Promise<void>;
        notifCloseAll: () => Promise<void>;
        uploadCustomSound: (filename: string, data: Uint8Array) => Promise<{ name: string; file: string }>;
        listCustomSounds: () => Promise<{ name: string; file: string }[]>;
        deleteCustomSound: (file: string) => Promise<{ ok: boolean }>;
        readCustomSound: (file: string) => Promise<Uint8Array>;
        onNotificationClicked: (cb: (conv_id: string) => void) => (() => void);
        onNotificationReplied: (cb: (data: { conv_id: string; text: string }) => void) => (() => void);
        notifReplyReady: () => Promise<{ pending: number }>;
        /** Cipherline Next only: the app language for the host's tray / native dialogs (a code, e.g. "de"). */
        i18nSetLanguage?: (code: string) => Promise<boolean>;
        trayUpdateState: (state: { unreadCount: number; hasMention?: boolean; dndActive: boolean; dndManual: boolean; status: string; screenLockAvailable?: boolean }) => Promise<void>;
        traySetCallSpeaking: (inCall: boolean, isSpeaking: boolean, isMuted: boolean, isDeafened: boolean) => Promise<void>;
        onTraySetStatus: (cb: (status: 'online' | 'away' | 'dnd' | 'offline') => void) => (() => void);
        onTrayToggleDnd: (cb: (enabled: boolean) => void) => (() => void);
        onTrayLock: (cb: () => void) => (() => void);
        onTraySignOut: (cb: () => void) => (() => void);

        // Google Drive integration — OAuth link/unlink.
        // startOAuth opens the system browser; the main process handles the
        // loopback redirect and token exchange transparently.
        gdriveAuthStart: () => Promise<{ email: string; name: string }>;
        gdriveAuthStatus: () => Promise<{ linked: boolean; email?: string; name?: string }>;
        gdriveDisconnect: () => Promise<void>;
    }

    interface Window {
        electronAPI?: ElectronAPI;
        /** Linux hardware screen share bridge (electron/preload.ts); absent elsewhere. Off unless switched on (utils/nativeSharePrefs.ts). */
        nativeShare?: import('./utils/nativeShareApi').NativeShareApi;
        /** Native Strong noise suppression bridge (electron/preload.ts); the utility-process engine is optional (utils/clAudioNative.ts). */
        audioEngine?: import('./utils/clAudioNativeApi').AudioEngineApi;
    }

    /**
     * Window Controls Overlay API — present when Electron is painting native
     * caption buttons over the page (main.ts's `titleBarOverlay`). Not in TS's
     * DOM lib yet, so declared here.
     *
     * `visible` is the ground truth for "are native window controls already on
     * screen", which is how Dashboard's <WindowControls> avoids drawing a
     * second, overlapping set of them.
     */
    interface WindowControlsOverlay {
        readonly visible: boolean;
        getTitlebarAreaRect(): DOMRect;
    }
    interface Navigator {
        readonly windowControlsOverlay?: WindowControlsOverlay;
    }
}
