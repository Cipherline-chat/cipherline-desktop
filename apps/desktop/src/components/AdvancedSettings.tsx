import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    FlaskConical, AlertTriangle, ClipboardList, Copy, Trash2,
    RefreshCw, CheckCircle2, AlertCircle, Download, MonitorUp, Activity, LockOpen, Stethoscope,
} from 'lucide-react';
import { APP_VERSION, BUILD_COMMIT, BUILD_LABEL } from '../constants';
import { OPEN_WHATS_NEW_EVENT, isNextHost, notesForVersion } from '../utils/whatsNew';
import { writeToClipboard } from '../utils/clipboard';
import { buildVersionText } from '../utils/buildInfo';
import { counts as diagnosticCounts, clear as clearDiagnostics, formatReport } from '../utils/deliveryDiagnostics';
import { fetchFreezeLog, clearFreezeLog, formatFreezeReport, isStall, LONG_TASK_MS, type FreezeEntry } from '../utils/freezeLog';
import { rendererMemoryLine } from '../utils/memoryReport';
import { useUpdate } from '../contexts/UpdateContext';
import { ClButton, ClToggle, ClModal, ClConfirm } from './cl';
import { ClBanner } from './ClBanner';
import { NetworkProxyCard } from './settings/NetworkProxyCard';
import { StagingPasswordForm } from './StagingPasswordForm';
import { ReportProblemCard } from './diagnostics/ReportProblemCard';
import { CloudAiSettings } from './settings/CloudAiSettings';
import { SettingsDisclosure } from './settings/SettingsDisclosure';
import { VersionTapEgg } from './settings/VersionTapEgg';
import { OptionCard } from './settings/OptionCard';
import { isStagingLockedError, type StagingLockStatusLike } from '../utils/stagingLock';
import {
    useStreamStatsHudEnabled, setStreamStatsHudEnabled,
    useScreenShareCodecPref, setScreenShareCodecPref,
    useAllowHevc, setAllowHevc, useShareLowLayerEnabled, setShareLowLayerEnabled,
    useE2eeIdrPpsRetryEnabled, setE2eeIdrPpsRetryEnabled,
} from '../utils/streamDiagnosticsPrefs';
import { fetchVideoEncodeDriverStatus, requestVideoEncodeDriverInstall, videoEncodeDriverOutcomeText, type VideoEncodeDriverOutcome, type VideoEncodeDriverStatus } from '../utils/videoEncodeDriver';
import { fetchNvidiaVaapiStatus, requestNvidiaVaapiInstall, nvidiaVaapiOutcomeText, type NvidiaVaapiOutcome, type NvidiaVaapiStatus } from '../utils/nvidiaVaapi';
import { useNativeShareEnabled, setNativeShareEnabled, useNextNativeShareEnabled, setNextNativeShareEnabled, primeNextNativeShareDefault } from '../utils/nativeSharePrefs';
import { useCameraCodecPref, setCameraCodecPref } from '../utils/cameraQualityPrefs';
import type { CameraCodecPref } from '../utils/cameraQuality';
import type { ScreenShareCodecPref } from '../utils/screenShare';
import {
    parseStartupFlagsState, restartPending, linuxHwEncodeStatusLine, linuxHwDecodeStatusLine,
    type StartupFlagsState, type StartupFlagValues, type ScreenCapturerChoice,
} from '../utils/startupFlags';
import {
    beginCheck, observeUpdaterState, settleCheck, failCheck, dismissResult, describeManualCheck,
    SETTLE_GRACE_MS, CHECK_TIMEOUT_MS, RESULT_LINGER_MS,
    type ManualCheckState,
} from '../utils/manualUpdateCheck';
import { formatClock } from '../utils/a11y/timeFormat';
import { getAttentionDiagnostics, formatAttentionDiagnostics } from '../utils/attentionDiagnostics';
import { t, tx } from '../i18n';
import { getActiveCallSummary } from '../utils/betaDiagnostics/callSession';

/**
 * Settings → Advanced
 *
 * The headline setting is the **update channel**:
 *   - "Stable" (default) — fetches latest.yml / latest-mac.yml. What real
 *     users get on every push to main.
 *   - "Staging"           — fetches staging.yml / staging-mac.yml. Pre-release
 *     builds from the `staging` branch. Useful for testing release candidates
 *     end-to-end against a packaged installer before they ship to everyone.
 *
 * Switching channels writes to secureStore via the `updater:set-channel` IPC
 * (defined in main.ts) and triggers an immediate update check on the new
 * channel. If a different version is available the auto-updater downloads
 * and installs on next quit, identical to a normal update.
 *
 * This page is intentionally hidden behind an "Advanced" tab — most users
 * should stick with Stable. Surfacing the toggle lets internal testers opt
 * in without rebuilding the app or fiddling with command-line flags.
 *
 * The "This build" card below also carries the manual **Check for updates**
 * control (CheckForUpdatesRow). Note that channel-switching triggering a check
 * is a SIDE EFFECT of switching streams, not an update-check mechanism — it
 * used to be the only way to force one, which is exactly the confusion that
 * row exists to end.
 */
export const AdvancedSettings: React.FC = () => {
    const [channel, setChannel] = useState<'latest' | 'staging' | null>(null);
    const [saving, setSaving] = useState(false);
    // Staging lock (electron/staging-lock.ts). Main owns it: it verifies the
    // password, remembers the unlock, and refuses the staging channel while
    // locked. Here we only decide WHEN to ask, and ask once — after that the
    // device stays unlocked and the toggle never prompts again.
    const [lock, setLock] = useState<StagingLockStatusLike | null>(null);
    const [promptOpen, setPromptOpenState] = useState(false);
    // Mirrors promptOpen synchronously. An unlock that is still being checked
    // when the user hits Cancel / Esc must NOT go on to switch the channel:
    // cancel means "stay where I was", whatever main answers afterwards.
    const promptOpenRef = useRef(false);
    const setPromptOpen = useCallback((open: boolean) => {
        promptOpenRef.current = open;
        setPromptOpenState(open);
    }, []);
    const [confirmRelock, setConfirmRelock] = useState(false);
    const [relocking, setRelocking] = useState(false);

    const refreshLock = useCallback(async (): Promise<StagingLockStatusLike | null> => {
        const api = window.electronAPI;
        if (!api?.getStagingLockStatus) return null;
        try {
            const s = await api.getStagingLockStatus();
            setLock(s);
            return s;
        } catch {
            return null;
        }
    }, []);

    useEffect(() => {
        const api = window.electronAPI;
        void refreshLock();
        if (!api?.getUpdateChannel) {
            // Browser preview / dev-server case where the bridge isn't wired.
            setChannel('latest');
            return;
        }
        api.getUpdateChannel().then(setChannel).catch(() => setChannel('latest'));
    }, [refreshLock]);

    const applyChannel = async (next: 'latest' | 'staging') => {
        const api = window.electronAPI;
        if (!api?.setUpdateChannel) {
            setChannel(next);
            return;
        }
        setSaving(true);
        try {
            const applied = await api.setUpdateChannel(next);
            setChannel(applied);
        } catch (e) {
            // Main refused: this device is not unlocked (e.g. it was re-locked
            // from elsewhere since we last asked). Ask for the password.
            if (isStagingLockedError(e)) {
                await refreshLock();
                setPromptOpen(true);
            } else {
                console.error('[AdvancedSettings] could not change the update channel', e);
            }
        } finally {
            setSaving(false);
        }
    };

    const change = async (next: 'latest' | 'staging') => {
        if (saving || channel === next) return;
        // Choosing Stable never asks. Choosing Staging asks only while locked.
        if (next === 'staging' && lock?.enforced && !lock.unlocked) {
            setPromptOpen(true);
            return;
        }
        await applyChannel(next);
    };

    const onPromptUnlocked = async () => {
        const stillWanted = promptOpenRef.current;
        setPromptOpen(false);
        await refreshLock();
        // Cancelled while the password was being checked: the device is now
        // unlocked (main already remembered it), but the channel stays put.
        if (!stillWanted) return;
        await applyChannel('staging');
    };

    const relock = async () => {
        const api = window.electronAPI;
        if (!api?.relockStaging) return;
        setRelocking(true);
        try {
            const s = await api.relockStaging();
            setLock(s);
            setConfirmRelock(false);
            // A staging build must lock right now, not only on next launch.
            if (s.isStagingBuild) { window.location.reload(); return; }
            const ch = await api.getUpdateChannel?.();
            if (ch) setChannel(ch);
        } catch (e) {
            console.error('[AdvancedSettings] could not re-lock staging access', e);
        } finally {
            setRelocking(false);
        }
    };

    return (
        <>
            <div className="sd-card">
                <div className="flex items-center gap-3">
                    <span className="sd-tile"><FlaskConical size={16} /></span>
                    <div>
                        <h3 style={{ margin: 0 }}>{t('Update channel')}</h3>
                        <p className="sd-sub" style={{ margin: 0 }}>{t('Which release stream this client follows. Most people belong on Stable.')}</p>
                    </div>
                </div>

                <div className="sd-opts mt-4" role="radiogroup" aria-label={t('Update channel')}>
                    <OptionCard
                        active={channel === 'latest'}
                        disabled={saving}
                        onClick={() => change('latest')}
                        title={t('Stable')}
                        description={t('Default. What real users see. Updated on every push to main.')}
                    />
                    <OptionCard
                        active={channel === 'staging'}
                        disabled={saving}
                        onClick={() => change('staging')}
                        title={t('Staging')}
                        description={t('Pre-release builds from the staging branch. Opt in to test before shipping.')}
                    />
                </div>

                {channel === 'staging' && (
                    <div className="mt-4 flex items-start gap-2.5 px-3 py-2.5 rounded-xl" style={{ background: 'rgb(var(--cl-glow-rgb) / .08)', border: '1px solid rgb(var(--cl-glow-rgb) / .2)' }}>
                        <AlertTriangle size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--cl-glow-text)' }} />
                        <p className="text-xs leading-relaxed" style={{ color: 'var(--cl-glow-text)' }}>
                            {tx('You\'ll receive pre-release builds. To go back to stable updates, switch to <strong>Stable</strong> here — the next stable release will replace your staging build automatically.', undefined, { strong: (chunks) => <strong>{chunks}</strong> })}</p>
                    </div>
                )}

                {lock?.enforced && lock.unlocked && (
                    <div className="mt-3 flex items-center gap-2" style={{ fontSize: 12, color: 'var(--cl-faint)' }}>
                        <LockOpen size={13} className="shrink-0" />
                        <span style={{ flex: 1 }}>{t('Staging access unlocked on this device')}</span>
                        <ClButton variant="ghost" size="sm" disabled={relocking} onClick={() => setConfirmRelock(true)}>
                            {t('Lock again')}</ClButton>
                    </div>
                )}
            </div>

            <ClModal open={promptOpen} onClose={() => setPromptOpen(false)} width={400} label={t('Unlock staging builds')}>
                <h4>{t('Unlock staging builds')}</h4>
                <p>
                    {t('Staging builds are for testers. Enter the staging password to switch this device to Staging. It\'s remembered here, so the staging build won\'t ask again when it installs.')}</p>
                {promptOpen && (
                    <StagingPasswordForm
                        onUnlocked={() => { void onPromptUnlocked(); }}
                        initialRetryAfterMs={lock?.retryAfterMs ?? 0}
                        submitLabel="Unlock"
                        secondary={
                            <ClButton variant="ghost" onClick={() => setPromptOpen(false)}>{t('Cancel')}</ClButton>
                        }
                    />
                )}
            </ClModal>

            <ClConfirm
                open={confirmRelock}
                onClose={() => setConfirmRelock(false)}
                onConfirm={() => { void relock(); }}
                loading={relocking}
                title={t('Lock staging access again?')}
                message={
                    lock?.isStagingBuild
                        ? t('This is a staging build, so it will lock right away and ask for the staging password. Your update channel goes back to Stable.')
                        : channel === 'staging'
                            ? t('This device will forget the staging password and switch back to the Stable channel.')
                            : t('This device will forget the staging password. Switching to Staging will ask for it again.')
                }
                confirmLabel={t('Lock again')}
            />

            <CloudAiSettings />

            <ReportProblemCard />

            <div className="sd-card" data-labels="Build info">
                <h3>{t('This build')}</h3>
                <div className="sd-row" style={{ borderTop: 'none' }}>
                    <div className="sd-rl">
                        <b>{t('App version')}</b>
                        <span>{t('Auto-updates in the background; installs on next quit.')}</span>
                    </div>
                    <div className="sd-rc">
                        <BuildVersion />
                    </div>
                </div>
                {/* The commit the running bundle was actually compiled from.
                    Deliberately next to the version: the version alone can't
                    tell you WHICH build you're on, and during development the
                    dev stack can silently serve a different worktree's code
                    entirely (CLAUDE.md, "Concurrent sessions & worktrees").
                    Click-to-copy so it can be pasted straight into a bug
                    report. */}
                <div className="sd-row">
                    <div className="sd-rl">
                        <b>{t('Source commit')}</b>
                        <span>{t('The exact code this build was compiled from. Handy in bug reports.')}</span>
                    </div>
                    <div className="sd-rc">
                        <BuildCommit />
                    </div>
                </div>
                <WhatsNewRow />
                {isNextHost() && <NextWelcomeRow />}
                <AttentionDiagnosticsRow />
                <CheckForUpdatesRow />
            </div>

            {/* Expert and diagnostic tools: folded, but one click (or a search) away. */}
            <StreamDiagnosticsCard />

            <SettingsDisclosure
                id="advanced.troubleshooting"
                variant="card"
                title={t('Troubleshooting logs')}
                summary={t('Message delivery failures and app freezes recorded this session, ready to copy into a report.')}
                icon={<Stethoscope size={15} />}
                labels={['Delivery diagnostics', 'Performance log']}
            >
                <DeliveryDiagnosticsCard />
                <PerformanceLogCard />
            </SettingsDisclosure>
        </>
    );
};

const CAMERA_CODEC_OPTIONS: { value: CameraCodecPref; title: string; description: string }[] = [
    { value: 'auto', get title() { return t('Auto'); }, get description() { return t('Recommended. Your GPU’s hardware H.264 encoder when it has one (checked a few seconds in — if it is not really hardware, the camera switches to VP8), otherwise VP8.'); } },
    { value: 'h264', title: 'H.264', get description() { return t('Hardware-encoded on NVIDIA, AMD and Intel GPUs. Without a hardware encoder it runs in software.'); } },
    { value: 'vp8', title: 'VP8', get description() { return t('Software encoder. Uses more CPU at 1080p and 1440p.'); } },
    { value: 'h265', title: 'H.265', get description() { return t('Like Auto, but uses H.265 whenever everyone in the call can decode it — even with the switch below off. Needs a GPU that encodes H.265.'); } },
];

const CODEC_OPTIONS: { value: ScreenShareCodecPref; title: string; description: string }[] = [
    { value: 'auto', get title() { return t('Auto'); }, get description() { return t('Recommended. Uses your GPU’s hardware encoder when it has one (H.264 on almost every GPU — High profile on NVIDIA), otherwise the cheapest software encoder.'); } },
    { value: 'h264', title: 'H.264', get description() { return t('Hardware-encoded on NVIDIA, AMD and Intel GPUs (in the profile your GPU encodes). Needs more bandwidth for the same picture.'); } },
    { value: 'vp9', title: 'VP9', get description() { return t('Best picture per bit, but only Intel GPUs encode it in hardware — elsewhere it is software and CPU-heavy.'); } },
    { value: 'vp8', title: 'VP8', get description() { return t('Software encoder that keeps up best without a GPU encoder.'); } },
];

/**
 * Settings -> Advanced (Linux + NVIDIA): status of the VA-API video driver that hardware decode needs, with the same
 * one-click install and copyable command as the one-time card. Renders nothing unless there is something to say.
 */
const NvidiaVaapiRow: React.FC<{ ready: boolean }> = ({ ready }) => {
    const [status, setStatus] = useState<NvidiaVaapiStatus | null>(null);
    const [busy, setBusy] = useState(false);
    const [outcome, setOutcome] = useState<NvidiaVaapiOutcome | null>(null);
    useEffect(() => {
        let alive = true;
        void fetchNvidiaVaapiStatus().then(s => { if (alive) setStatus(s); });
        return () => { alive = false; };
    }, []);
    if (!status || (status.state === 'none' && !ready)) return null;
    const install = () => {
        setBusy(true);
        void requestNvidiaVaapiInstall().then(r => { setBusy(false); setOutcome(r.outcome); setStatus(r.status); });
    };
    const line = outcome ? nvidiaVaapiOutcomeText(outcome, status)
        : status.state === 'none' ? t('Installed and in use this session.')
        : status.state === 'install' ? t('Not installed. Hardware decoding on your NVIDIA card needs it.')
        : status.state === 'modeset' ? (status.modesetNote ?? '')
        : t('Installed. Restart Cipherline to use it.');
    const showCommand = status.state === 'install';
    return (
        <div className="sd-row" data-testid="nvidia-vaapi-row">
            <div className="sd-rl">
                <b>{t('NVIDIA video driver')}</b>
                <span>
                    {line}
                    {showCommand && <> <code className="sd-mono">{status.command}</code></>}
                    {status.state === 'install' && status.modesetNote && <> {status.modesetNote}</>}
                    {' '}{t('A restart of Cipherline is needed after installing, and a reboot after changing the kernel setting.')}</span>
            </div>
            <div className="sd-rc">
                {status.state === 'install' && status.canInstall && (
                    <ClButton variant="primary" size="sm" loading={busy} onClick={install}>{t('Install')}</ClButton>
                )}
            </div>
        </div>
    );
};

/**
 * Settings -> Advanced (Linux + Intel/AMD): status of the VA-API video ENCODER driver (screen-share hardware encoding), with the same
 * one-click install and copyable command as the one-time card. Renders nothing unless there is something to say.
 */
const VideoEncodeDriverRow: React.FC = () => {
    const [status, setStatus] = useState<VideoEncodeDriverStatus | null>(null);
    const [busy, setBusy] = useState(false);
    const [outcome, setOutcome] = useState<VideoEncodeDriverOutcome | null>(null);
    useEffect(() => {
        let alive = true;
        void fetchVideoEncodeDriverStatus().then(s => { if (alive) setStatus(s); });
        return () => { alive = false; };
    }, []);
    if (!status || status.state === 'none') return null;
    const install = () => {
        setBusy(true);
        void requestVideoEncodeDriverInstall().then(r => { setBusy(false); setOutcome(r.outcome); setStatus(r.status); });
    };
    const who = status.vendor === 'amd' ? 'AMD' : 'Intel';
    const line = outcome ? videoEncodeDriverOutcomeText(outcome, status)
        : status.state === 'install' ? t('Not installed. Hardware encoding of screen shares on your {who} graphics needs it.', { who })
        : t('Installed. Restart Cipherline to use it.');
    const showCommand = status.state === 'install' && outcome !== 'installed';
    return (
        <div className="sd-row" data-testid="video-encode-driver-row">
            <div className="sd-rl">
                <b>{t('{who} video encoder driver', { who })}</b>
                <span>
                    {line}
                    {showCommand && status.repoHint && outcome !== 'not_found' && <> {status.repoHint}</>}
                    {showCommand && <> <code className="sd-mono">{status.command}</code></>}
                    {' '}{t('A restart of Cipherline is needed after installing.')}</span>
            </div>
            <div className="sd-rc">
                {status.state === 'install' && status.canInstall && outcome !== 'installed' && (
                    <ClButton variant="primary" size="sm" loading={busy} onClick={install}>{t('Install')}</ClButton>
                )}
            </div>
        </div>
    );
};

/**
 * Screen share & stream diagnostics — the stats overlay and the codec
 * override. Both exist so a frame-rate problem can be located and A/B tested
 * on the machine that has it; see utils/streamDiagnosticsPrefs.ts.
 */
const StreamDiagnosticsCard: React.FC = () => {
    const hud = useStreamStatsHudEnabled();
    const codec = useScreenShareCodecPref();
    const cameraCodec = useCameraCodecPref();
    const allowHevc = useAllowHevc();
    const shareLow = useShareLowLayerEnabled();
    const idrPpsRetry = useE2eeIdrPpsRetryEnabled();
    const nativeHw = useNativeShareEnabled();
    // Linux only, and only where the preload bridge exists: nothing about it is shown on Windows/macOS.
    const nativeHwAvailable = window.electronAPI?.platform === 'linux' && !!window.nativeShare;
    const nextHw = useNextNativeShareEnabled();
    // Cipherline Next on Windows only (the host's own encoder, apps/desktop-host/src/share_encode.rs). Opt-in while it is tested.
    const nextHwAvailable = window.electronAPI?.platform === 'windows' && window.electronAPI?.isRustHost === true && !!window.nativeShare;
    React.useEffect(() => { if (nextHwAvailable) void primeNextNativeShareDefault(window.nativeShare); }, [nextHwAvailable]);
    return (
        <SettingsDisclosure
            id="advanced.stream"
            variant="card"
            title={t('Screen share & stream stats')}
            summary={t('For testing call video quality on this device: encoders, H.265 and a live stats overlay. Not included in backups.')}
            icon={<MonitorUp size={15} />}
            labels={['Show stream stats', 'Screen share encoder', 'Camera encoder', 'Hardware screen share']}
        >
            <div className="sd-row">

                <div className="sd-rl">
                    <b>{t('Show stream stats')}</b>
                    <span>
                        {t('Live overlay on focused and grid video: capture, encode and decode frame rate and resolution, encoder (hardware or software), bitrate, and what is limiting quality.')}</span>
                </div>
                <div className="sd-rc">
                    <ClToggle checked={hud} onChange={setStreamStatsHudEnabled} />
                </div>
            </div>

            <div className="sd-row">
                <div className="sd-rl">
                    <b>{t('Screen share encoder')}</b>
                    <span>{t('Applies to the next screen share you start.')}</span>
                </div>
            </div>
            <div className="sd-opts mt-2" role="radiogroup" aria-label={t('Screen share encoder')}>
                {CODEC_OPTIONS.map(o => (
                    <OptionCard
                        key={o.value}
                        active={codec === o.value}
                        disabled={false}
                        onClick={() => setScreenShareCodecPref(o.value)}
                        title={o.title}
                        description={o.description}
                    />
                ))}
            </div>

            <div className="sd-row">
                <div className="sd-rl">
                    <b>{t('Allow H.265 when everyone supports it')}</b>
                    <span>{t('About a quarter less data for the same picture. Used only when your GPU encodes H.265 and every person in the call can decode it — otherwise H.264/VP8, switching back automatically.')}</span>
                </div>
                <ClToggle checked={allowHevc} onChange={setAllowHevc} />
            </div>
            <div className="sd-row">
                <div className="sd-rl">
                    <b>{t('Lighter copy for viewers (saves bandwidth)')}</b>
                    <span>{t('Also send a 720p copy of your screen share, for viewers watching it small or on a slower connection (so their picture keeps moving instead of freezing). For a 60 fps or 1440p share it runs from the first viewer, otherwise from 2. Only with a hardware encoder, and it switches itself off for the rest of the share if it costs your game anything. On by default.')}</span>
                </div>
                <ClToggle checked={shareLow} onChange={setShareLowLayerEnabled} />
            </div>
            <div className="sd-row">
                <div className="sd-rl">
                    <b>{t('Phone-compatible keyframes (H.264)')}</b>
                    <span>{t('Re-encrypts the occasional H.264 keyframe so phones (and other WebRTC receivers) can read it instead of dropping it. Turn it off only if a call\'s video misbehaves; takes effect on your next call. On by default.')}</span>
                </div>
                <ClToggle checked={idrPpsRetry} onChange={setE2eeIdrPpsRetryEnabled} />
            </div>
            {nativeHwAvailable && (
                <div className="sd-row">
                    <div className="sd-rl">
                        <b>{t('Hardware screen share (Linux)')}</b>
                        <span>
                            {t('Encodes your screen on your graphics card (NVIDIA, AMD or Intel) instead of in software, for smooth high frame rates. On by default. If this computer has no graphics card that can do it, or anything goes wrong, Cipherline uses the normal screen share instead. Still end-to-end encrypted. Applies to the next screen share you start.')}</span>
                    </div>
                    <ClToggle checked={nativeHw} onChange={setNativeShareEnabled} />
                </div>
            )}
            {nextHwAvailable && (
                <div className="sd-row">
                    <div className="sd-rl">
                        <b>{t('Hardware screen share (test)')}</b>
                        <span>
                            {t('Encodes your screen share on your graphics card inside Cipherline, without copying every frame through the app window, so sharing uses less of your processor. On by default on NVIDIA graphics cards; off on others while it is being tested. If your graphics card cannot do it, or anything goes wrong, Cipherline uses the normal screen share instead. Still end-to-end encrypted. Applies to the next screen share you start.')}</span>
                    </div>
                    <ClToggle checked={nextHw} onChange={setNextNativeShareEnabled} />
                </div>
            )}
            <div className="sd-row">
                <div className="sd-rl">
                    <b>{t('Camera encoder')}</b>
                    <span>{t('Applies the next time you turn your camera on.')}</span>
                </div>
            </div>
            <div className="sd-opts mt-2" role="radiogroup" aria-label={t('Camera encoder')}>
                {CAMERA_CODEC_OPTIONS.map(o => (
                    <OptionCard
                        key={o.value}
                        active={cameraCodec === o.value}
                        disabled={false}
                        onClick={() => setCameraCodecPref(o.value)}
                        title={o.title}
                        description={o.description}
                    />
                ))}
            </div>

            <CaptureStartupSettings />
            <NetworkProxyCard />
        </SettingsDisclosure>
    );
};

const CAPTURER_OPTIONS: { value: ScreenCapturerChoice; title: string; description: string }[] = [
    { value: 'auto', get title() { return t('Automatic'); }, get description() { return t('Recommended. On Windows 11 24H2 and newer, Desktop Duplication for screen shares (the fastest grab: around 90 fps at 1440p on a gaming PC), with the share picker listing your screens and windows in a separate background process so it never touches Desktop Duplication. Uses Windows Graphics Capture instead on hybrid-GPU laptops, on the first launch, or if that background process cannot start. Older Windows keeps its own default.'); } },
    { value: 'dxgi', get title() { return t('DXGI (Desktop Duplication)'); }, get description() { return t('Always Desktop Duplication for screen shares: the highest frame rates for games. The picker lists sources in a separate background process. Window shares use Windows Graphics Capture either way, so share the whole screen for high frame rates.'); } },
    { value: 'wgc', get title() { return t('Windows Graphics Capture'); }, get description() { return t('Desktop Duplication switched off entirely. Screen shares top out around 50 fps at 1440p, because each frame takes Windows Graphics Capture about 10 ms to hand over. Pick this if screens flicker or go black when you start a share.'); } },
];

const mib = (bytes: number | null): string => (bytes ? `${Math.round(bytes / (1024 * 1024))} MB` : 'a few MB');

/**
 * Screen capture method + capture timing log. Both are Chromium command-line
 * switches, so they apply on the NEXT launch: main stores them in
 * <userData>/startup-flags.json (the one source of truth — see
 * utils/startupFlags.ts and electron/startup-flags.ts) and this row offers the
 * restart. Renders nothing when the main process predates the IPC.
 */
const CaptureStartupSettings: React.FC = () => {
    const [state, setState] = useState<StartupFlagsState | null>(null);
    const [saving, setSaving] = useState(false);
    const [restarting, setRestarting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const api = window.electronAPI;
        if (!api?.getStartupFlags) return;
        let live = true;
        api.getStartupFlags()
            .then(v => { if (live) setState(parseStartupFlagsState(v)); })
            .catch(() => { /* leave the rows hidden */ });
        return () => { live = false; };
    }, []);

    if (!state) return null;

    const save = async (patch: Partial<StartupFlagValues>) => {
        const api = window.electronAPI;
        if (!api?.setStartupFlags || saving) return;
        setSaving(true);
        setError(null);
        try {
            const next = parseStartupFlagsState(await api.setStartupFlags(patch));
            if (next) setState(next);
        } catch (err) {
            console.warn('[AdvancedSettings] setStartupFlags failed:', err);
            setError(t('Could not save this setting.'));
        } finally {
            setSaving(false);
        }
    };

    const restart = async () => {
        const api = window.electronAPI;
        if (!api?.relaunchApp) {
            setError(t('Restart isn’t available in this build — quit and reopen Cipherline.'));
            return;
        }
        setRestarting(true);
        setError(null);
        try {
            await api.relaunchApp();
        } catch (err) {
            console.warn('[AdvancedSettings] relaunchApp failed:', err);
            setRestarting(false);
            setError(t('Could not restart automatically — quit and reopen Cipherline.'));
        }
    };

    const isWindows = state.platform === 'win32';
    const pending = restartPending(state);

    return (
        <>
            {isWindows && (
                <>
                    <div className="sd-row">
                        <div className="sd-rl">
                            <b>{t('Screen capture method')}</b>
                            <span>
                                {t('How Windows hands your screen to Cipherline when you share it. Takes effect after a restart.')}{state.envOverride.screenCapturer && (
                                    <> {' '}{t('This launch is using')}{' '}<code className="sd-mono">CIPHERLINE_SCREEN_CAPTURER={state.active.screenCapturer}</code>{t(', which overrides this setting.')}</>
                                )}
                            </span>
                        </div>
                    </div>
                    <div className="sd-opts mt-2" role="radiogroup" aria-label={t('Screen capture method')}>
                        {CAPTURER_OPTIONS.map(o => (
                            <OptionCard
                                key={o.value}
                                active={state.saved.screenCapturer === o.value}
                                disabled={saving}
                                onClick={() => { if (state.saved.screenCapturer !== o.value) void save({ screenCapturer: o.value }); }}
                                title={o.title}
                                description={o.description}
                            />
                        ))}
                    </div>
                </>
            )}

            <div className="sd-row">
                <div className="sd-rl">
                    <b>{t('Capture timing log (for troubleshooting)')}</b>
                    <span>
                        {t('Records how long each screen-capture frame takes, for the stream-stats overlay’s grab row. Frame timings and sizes only — nothing you share, say or type. Kept in Cipherline’s app data folder')}{state.captureLogPath && <> (<code className="sd-mono" style={{ wordBreak: 'break-all' }}>{state.captureLogPath}</code>)</>}{t(', capped at {captureLogMaxBytes}, and deleted when this is off. Takes effect after a restart.', { captureLogMaxBytes: mib(state.captureLogMaxBytes) })}{state.envOverride.captureLog && (
                            <> {' '}{t('This launch is using')}{' '}<code className="sd-mono">CIPHERLINE_CAPTURE_LOG</code>{t(', which overrides this setting.')}</>
                        )}
                    </span>
                </div>
                <div className="sd-rc">
                    <ClToggle
                        checked={state.saved.captureLog}
                        disabled={saving}
                        onChange={v => { void save({ captureLog: v }); }}
                        aria-label={t('Capture timing log')}
                    />
                </div>
            </div>

            {state.platform === 'linux' && state.linuxHwEncode && (
                <div className="sd-row">
                    <div className="sd-rl">
                        <b>{t('Hardware video encoding')}</b>
                        <span>
                            {t('Lets your graphics card encode screen shares and camera video (VA-API) where this computer supports it, which is much lighter on the CPU. Where it doesn’t, Cipherline encodes on the CPU exactly as before. If the hardware encoder fails on this computer, Cipherline switches to the CPU for the rest of the session and, after repeated failures, stays on the CPU. Takes effect after a restart. {state}', { state: linuxHwEncodeStatusLine(state) })}
                            {state.envOverride.linuxHwEncode && (
                                <> {' '}{t('This launch is using')}{' '}<code className="sd-mono">CIPHERLINE_LINUX_HW_ENCODE</code>{t(', which overrides this setting.')}</>
                            )}
                        </span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle
                            checked={state.saved.linuxHwEncode && (!state.linuxHwEncode.lockedOut || state.linuxHwEncode.lockoutCleared)}
                            disabled={saving}
                            onChange={v => { void save({ linuxHwEncode: v }); }}
                            aria-label={t('Hardware video encoding')}
                        />
                    </div>
                </div>
            )}

            {state.platform === 'linux' && state.linuxHwDecode && (
                <div className="sd-row">
                    <div className="sd-rl">
                        <b>{t('Hardware video decoding')}</b>
                        <span>
                            {t('Lets your graphics card decode other people’s screen shares and cameras (VA-API), which keeps the CPU free and the picture smooth when many videos are on screen. Where this computer can’t, Cipherline decodes on the CPU as before. If the graphics process crashes repeatedly, it switches itself off. Takes effect after a restart. {state}', { state: linuxHwDecodeStatusLine(state) })}
                            {state.linuxHwDecode.hint?.install && (
                                <> <code className="sd-mono">{state.linuxHwDecode.hint.install}</code></>
                            )}
                            {state.envOverride.linuxHwDecode && (
                                <> {' '}{t('This launch is using')}{' '}<code className="sd-mono">CIPHERLINE_LINUX_HW_DECODE</code>{t(', which overrides this setting.')}</>
                            )}
                        </span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle
                            checked={state.saved.linuxHwDecode && (!state.linuxHwDecode.lockedOut || state.linuxHwDecode.lockoutCleared)}
                            disabled={saving}
                            onChange={v => { void save({ linuxHwDecode: v }); }}
                            aria-label={t('Hardware video decoding')}
                        />
                    </div>
                </div>
            )}

            {state.platform === 'linux' && state.linuxHwDecode && (
                <NvidiaVaapiRow ready={state.linuxHwDecode.nvidia === 'ready'} />
            )}

            {state.platform === 'linux' && <VideoEncodeDriverRow />}

            {pending && (
                <div className="mt-3">
                    <ClBanner
                        inline
                        tone="warning"
                        icon={<RefreshCw size={15} />}
                        title={t('Restart Cipherline to apply.')}
                        actions={[{ key: 'restart', label: t('Restart'), variant: 'primary', loading: restarting, disabled: restarting, onClick: restart }]}
                    />
                </div>
            )}

            {error && (
                <p className="text-xs mt-2" role="alert" style={{ color: 'var(--cl-danger-text)', margin: 0 }}>{error}</p>
            )}
        </>
    );
};

/** Status-line colour and glyph per tone. Kept next to the row rather than in
 *  manualUpdateCheck.ts so that module stays pure presentation-free logic. */
const TONE_COLOR: Record<string, string> = {
    neutral: 'var(--cl-muted)',
    busy: 'var(--cl-muted)',
    ok: 'var(--cl-ok)',
    info: 'var(--cl-lume)',
    error: 'var(--cl-danger)',
};

/**
 * "Check for updates" — the manual counterpart to main.ts's startup + 4-hourly
 * background check. See src/utils/manualUpdateCheck.ts for the state machine
 * and why this exists (a support loop where nobody could tell whether the
 * running build predated the fix, and the only way to force a check was
 * toggling the update channel back and forth).
 *
 * The result is READ OFF the existing updater state stream (UpdateContext,
 * seeded from `updater:get-state`) rather than from a second source of truth:
 * `checkForUpdates()` resolves whether or not it found anything, so the honest
 * signal is whether the shared updater state left `idle` while we were asking.
 */
const CheckForUpdatesRow: React.FC = () => {
    const { state: updater, checkNow } = useUpdate();
    const [check, setCheck] = useState<ManualCheckState>({ kind: 'idle' });

    // The updater state is consulted at settle time — a second after the click
    // — so it can't come from the closure the click handler captured. A ref
    // written from an effect keeps the latest without re-creating the handler.
    const updaterRef = useRef(updater);
    useEffect(() => { updaterRef.current = updater; }, [updater]);

    // Every timer this row schedules, so a re-check (or unmount mid-check)
    // can't leave an older one behind to overwrite the newer result.
    const timers = useRef<number[]>([]);
    const clearTimers = useCallback(() => {
        timers.current.forEach(clearTimeout);
        timers.current = [];
    }, []);
    useEffect(() => clearTimers, [clearTimers]);
    const later = useCallback((fn: () => void, ms: number) => {
        timers.current.push(window.setTimeout(fn, ms));
    }, []);

    // Belt-and-braces against a double-fire (the button is disabled while
    // busy, but a stacked check would strand the first one's timers).
    const inFlight = useRef(false);

    const run = useCallback(async () => {
        if (inFlight.current) return;
        inFlight.current = true;
        clearTimers();
        setCheck(beginCheck);

        // Nothing came back at all — report that, never "you're up to date":
        // a hung request is not evidence there's no update.
        later(() => {
            setCheck(prev => failCheck(prev, new Error('The update check timed out.')));
            later(() => setCheck(dismissResult), RESULT_LINGER_MS);
        }, CHECK_TIMEOUT_MS);

        let dispatched = false;
        try {
            dispatched = await checkNow();
        } catch (err) {
            inFlight.current = false;
            clearTimers();
            setCheck(prev => failCheck(prev, err));
            later(() => setCheck(dismissResult), RESULT_LINGER_MS);
            return;
        }
        // Give the `update:state` push a beat to land — it and this IPC reply
        // are separate messages, and concluding "up to date" the instant the
        // reply arrives would race one already on its way.
        later(() => {
            inFlight.current = false;
            setCheck(prev => settleCheck(prev, dispatched, updaterRef.current));
            later(() => setCheck(dismissResult), RESULT_LINGER_MS);
        }, SETTLE_GRACE_MS);
    }, [checkNow, clearTimers, later]);

    // Derived at render rather than pushed from an effect: a live updater
    // transition arriving mid-check IS the answer, so folding it in here keeps
    // one source of truth and no duplicated state.
    const effective = observeUpdaterState(check, updater);
    const { label, detail, tone, busy } = describeManualCheck(effective);
    const ToneIcon = tone === 'ok' ? CheckCircle2 : tone === 'error' ? AlertCircle : tone === 'info' ? Download : null;

    return (
        <div className="sd-row">
            <div className="sd-rl">
                <b>{t('Check for updates')}</b>
                <span>
                    {t('Cipherline checks on its own at startup and every few hours. Ask now if you\'re waiting on a specific fix.')}</span>
                {/* Always mounted so the live region exists before it changes —
                    a region created at the same moment as its content is
                    unreliably announced. */}
                <span
                    role="status"
                    aria-live="polite"
                    style={{
                        display: detail ? 'flex' : 'none',
                        alignItems: 'center',
                        gap: 6,
                        marginTop: 6,
                        color: TONE_COLOR[tone] ?? 'var(--cl-muted)',
                    }}
                >
                    {ToneIcon && <ToneIcon size={13} className="shrink-0" aria-hidden />}
                    {detail}
                </span>
            </div>
            <div className="sd-rc">
                <ClButton size="sm" variant="ghost" disabled={busy} onClick={run}>
                    <RefreshCw size={13} className={busy ? 'animate-spin' : undefined} /> {label}
                </ClButton>
            </div>
        </div>
    );
};

/**
 * A value that copies itself on click / Enter / Space (it is a real <button>).
 *
 * Copies through writeToClipboard -> the preload's main-process clipboard
 * (window.electronAPI.writeClipboard), the same path every other copy button
 * uses. The renderer's navigator.clipboard.writeText is not reliable in
 * Electron: it rejects unless the document is focused and the permission
 * handler allows it, and this used to call it directly, swallow the
 * rejection, and look dead. Feedback is always shown, including on failure.
 */
const CopyChip: React.FC<{ text: string; shown: string; title: string; enabled?: boolean }> = ({ text, shown, title, enabled = true }) => {
    const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    const copy = async () => {
        if (!enabled) return;
        let next: 'copied' | 'failed' = 'copied';
        try { await writeToClipboard(text); } catch { next = 'failed'; }
        setState(next);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setState('idle'), 2000);
    };

    return (
        <button
            type="button"
            onClick={copy}
            title={enabled ? title : t('This build was compiled without source-control info')}
            aria-label={enabled ? title : undefined}
            className="sd-mono"
            style={{
                fontSize: 12.5,
                color: state === 'failed' ? 'var(--cl-danger, #e5484d)' : 'var(--cl-muted)',
                background: 'none',
                border: 'none',
                padding: 0,
                cursor: enabled ? 'pointer' : 'default',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
            }}
        >
            {state === 'copied' ? t('Copied') : state === 'failed' ? t('Copy failed') : shown}
            {enabled && state === 'idle' && <Copy size={12} aria-hidden />}
            <span role="status" aria-live="polite" className="sr-only">
                {state === 'copied' ? t('Copied to clipboard') : state === 'failed' ? t('Could not copy') : ''}
            </span>
        </button>
    );
};

/**
 * The build's source commit, click-to-copy.
 *
 * Rendered even when it's 'unknown' (a build made without git available)
 * rather than hidden: "we don't know" is itself the answer to "which code is
 * this?", and a row that silently disappears would just recreate the guessing
 * this is meant to end.
 */
const BuildCommit: React.FC = () => (
    <CopyChip text={BUILD_COMMIT} shown={BUILD_COMMIT} title={t('Copy commit')} enabled={BUILD_COMMIT !== 'unknown'} />
);

/** Read-only: how this PC is currently deciding whether the phone gets notified. Local only. */
const AttentionDiagnosticsRow: React.FC = () => {
    const [line, setLine] = useState(() => formatAttentionDiagnostics(getAttentionDiagnostics()));
    useEffect(() => {
        const tick = () => setLine(formatAttentionDiagnostics(getAttentionDiagnostics()));
        tick();
        const id = setInterval(tick, 3_000);
        return () => clearInterval(id);
    }, []);
    return (
        <div className="sd-row">
            <div className="sd-rl">
                <b>{t('Phone notifications')}</b>
                <span>{t('If “Idle for” never climbs while you are away from the PC, something is resetting its idle clock. Nothing here leaves this device.')}</span>
            </div>
            <div className="sd-rc">
                <span className="mono" style={{ fontSize: 12 }} aria-live="off" data-testid="attention-diagnostics">{line}</span>
            </div>
        </div>
    );
};

/** Reopen the "What's new" notes for this version (they show by themselves once, after an update). */
const WhatsNewRow: React.FC = () => {
    const has = notesForVersion(APP_VERSION) !== null;
    return (
        <div className="sd-row">
            <div className="sd-rl">
                <b>{t('What’s new')}</b>
                <span>{(has ? t('The notes for v{APP_VERSION}, the ones shown after an update.', { APP_VERSION }) : t('There are no notes for v{APP_VERSION}.', { APP_VERSION }))}</span>
            </div>
            <div className="sd-rc">
                <ClButton
                    size="sm"
                    variant="ghost"
                    disabled={!has}
                    onClick={() => window.dispatchEvent(new CustomEvent(OPEN_WHATS_NEW_EVENT, { detail: { version: APP_VERSION } }))}
                >
                    {t('Show')}</ClButton>
            </div>
        </div>
    );
};

/** Cipherline Next only: see the "You're on Cipherline Next" welcome again. */
const NextWelcomeRow: React.FC = () => (
    <div className="sd-row">
        <div className="sd-rl">
            <b>{t('Cipherline Next welcome')}</b>
            <span>{t('The welcome shown when you moved to Cipherline Next.')}</span>
        </div>
        <div className="sd-rc">
            <ClButton
                size="sm"
                variant="ghost"
                onClick={() => window.dispatchEvent(new CustomEvent(OPEN_WHATS_NEW_EVENT, { detail: { version: APP_VERSION, edition: 'next' } }))}
            >
                {t('Show')}</ClButton>
        </div>
    </div>
);

/** The app version, click-to-copy as "Cipherline v1.0.22 (88a0183)": what a bug report wants. */
const BuildVersion: React.FC = () => (
    <VersionTapEgg>
        <CopyChip text={buildVersionText(BUILD_LABEL, BUILD_COMMIT)} shown={`v${BUILD_LABEL}`} title={t('Copy version')} />
    </VersionTapEgg>
);

/**
 * Delivery diagnostics — a session-local, non-persisted record of message and
 * channel-key delivery failures (see src/utils/deliveryDiagnostics.ts). Every
 * one of these failure paths used to end in a bare console line, gone the
 * moment DevTools wasn't open — this card is the first place any of it is
 * actually visible without opening the console.
 */
const DeliveryDiagnosticsCard: React.FC = () => {
    const [summary, setSummary] = useState<Record<string, number>>({});
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- initial read must happen before the poll interval starts
        setSummary(diagnosticCounts());
        const id = setInterval(() => setSummary(diagnosticCounts()), 3000);
        return () => clearInterval(id);
    }, []);

    const total = Object.values(summary).reduce((a, b) => a + b, 0);

    const copy = async () => {
        try {
            await writeToClipboard(formatReport());
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            // Clipboard access denied — nothing more we can do here.
        }
    };

    return (
        <div className="sd-card">
            <div className="flex items-center gap-3">
                <span className="sd-tile"><ClipboardList size={16} /></span>
                <div>
                    <h3 style={{ margin: 0 }}>{t('Delivery diagnostics')}</h3>
                    <p className="sd-sub" style={{ margin: 0 }}>
                        {t('Message and channel-key delivery failures recorded this session. Not saved to disk.')}</p>
                </div>
            </div>

            {total === 0 ? (
                <p className="sd-sub mt-4" style={{ margin: 0 }}>{t('No delivery failures recorded this session.')}</p>
            ) : (
                <div className="mt-4 flex flex-col gap-1.5">
                    {Object.entries(summary).sort((a, b) => b[1] - a[1]).map(([key, n]) => (
                        <div key={key} className="sd-row" style={{ borderTop: 'none', padding: '2px 0' }}>
                            <span className="sd-mono" style={{ fontSize: 12.5, color: 'var(--cl-muted)' }}>{key}</span>
                            <span className="sd-mono" style={{ fontSize: 12.5 }}>{n}</span>
                        </div>
                    ))}
                </div>
            )}

            <div className="flex gap-2 mt-4">
                <button type="button" className="sd-opt" style={{ flex: 1, cursor: total === 0 ? 'default' : 'pointer' }} disabled={total === 0} onClick={copy}>
                    <span className="sd-opt-head"><Copy size={13} /><b>{(copied ? t('Copied') : t('Copy report'))}</b></span>
                </button>
                <button type="button" className="sd-opt" style={{ flex: 1, cursor: total === 0 ? 'default' : 'pointer' }} disabled={total === 0} onClick={() => { clearDiagnostics(); setSummary({}); }}>
                    <span className="sd-opt-head"><Trash2 size={13} /><b>{t('Clear')}</b></span>
                </button>
            </div>
        </div>
    );
};

/**
 * Performance log — the freeze diagnostic. Every moment the app stopped
 * responding for LONG_TASK_MS or more this session: renderer long tasks and
 * main-process stalls, each with the activity that was running (see
 * utils/freezeLog.ts and electron/freeze-monitor.ts). Timestamps, durations
 * and static phase names only — no message content, ids or names — so the
 * copied report is safe to paste into a bug report.
 */
const PerformanceLogCard: React.FC = () => {
    const [rows, setRows] = useState<FreezeEntry[]>([]);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        let live = true;
        const load = () => { void fetchFreezeLog().then(r => { if (live) setRows(r); }); };
        load();
        const id = setInterval(load, 3000);
        return () => { live = false; clearInterval(id); };
    }, []);

    const stalls = rows.filter(isStall);
    const worst = stalls.reduce((m, r) => Math.max(m, r.ms), 0);
    const platform = typeof navigator !== 'undefined' ? navigator.platform : 'unknown';
    // "Run a 60-second freeze capture": main logs stalls from 100 ms and
    // per-process CPU/memory every 2 s, so a freeze you can make happen on
    // purpose (restore the window, open a channel) gets caught in detail.
    const captureApi = typeof window !== 'undefined' ? window.electronAPI?.perfStartCapture : undefined;
    const [captureLeft, setCaptureLeft] = useState(0);
    useEffect(() => {
        if (captureLeft <= 0) return;
        const id = setTimeout(() => setCaptureLeft(s => Math.max(0, s - 1)), 1000);
        return () => clearTimeout(id);
    }, [captureLeft]);
    const startCapture = () => {
        if (!captureApi || captureLeft > 0) return;
        // The frame meter (Next) runs only while a call is up: on an idle app it requested a frame per display
        // refresh for the whole minute, which was a large share of what the capture then reported.
        void captureApi(60_000, { frames: getActiveCallSummary() !== null }).then(() => setCaptureLeft(60)).catch(() => { /* older build */ });
    };
    const rowLabel = (r: FreezeEntry) => r.source === 'main' ? 'main' : r.source === 'renderer' ? 'ui' : r.source === 'event' ? 'event' : 'cpu/mem';

    const copy = async () => {
        try {
            // A one-line snapshot of where the renderer's memory is (caches,
            // history, DOM images) — counts and sizes only. Diagnostics must
            // never cost the copy itself: a failure just leaves the line out.
            let memory: string | undefined;
            try { memory = rendererMemoryLine(); } catch { memory = undefined; }
            await writeToClipboard(formatFreezeReport(rows, { version: APP_VERSION, platform, commit: BUILD_COMMIT, memory }));
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            // Clipboard access denied — nothing more we can do here.
        }
    };

    return (
        <div className="sd-card">
            <div className="flex items-center gap-3">
                <span className="sd-tile"><Activity size={16} /></span>
                <div>
                    <h3 style={{ margin: 0 }}>{t('Performance log')}</h3>
                    <p className="sd-sub" style={{ margin: 0 }}>
                        {t('Every time the app stopped responding for {LONG_TASK_MS} ms or more this session, and what it was doing. Times and phase names only — no messages or names. Not saved to disk.', { LONG_TASK_MS })}</p>
                </div>
            </div>

            {rows.length === 0 ? (
                <p className="sd-sub mt-4" style={{ margin: 0 }}>{t('No freezes recorded this session.')}</p>
            ) : (
                <div className="mt-4 flex flex-col gap-1.5" style={{ maxHeight: 220, overflowY: 'auto' }}>
                    <p className="sd-sub" style={{ margin: 0 }}>
                        {(stalls.length === 0 ? (rows.length > stalls.length ? t('No freezes recorded, plus {value} window, power and resource rows. Newest first.', { value: rows.length - stalls.length }) : t('No freezes recorded. Newest first.')) : (rows.length > stalls.length ? t('{count} freezes, longest {worst} ms, plus {value} window, power and resource rows. Newest first.', { value: rows.length - stalls.length, count: stalls.length, worst }) : t('{count} freezes, longest {worst} ms. Newest first.', { count: stalls.length, worst })))}</p>
                    {rows.slice(0, 60).map((r, i) => (
                        <div key={`${r.at}-${r.source}-${i}`} className="sd-row" style={{ borderTop: 'none', padding: '2px 0', gap: 10, opacity: isStall(r) ? 1 : 0.75 }}>
                            <span className="sd-mono" style={{ fontSize: 12, color: 'var(--cl-muted)', flex: 'none' }}>
                                {formatClock(new Date(r.at), undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })} {rowLabel(r)}
                            </span>
                            <span className="sd-mono" style={{ fontSize: 12, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.activity}>{r.activity}</span>
                            {(isStall(r) || r.ms > 0) && <span className="sd-mono" style={{ fontSize: 12, flex: 'none' }}>{t('{ms} ms', { ms: r.ms })}</span>}
                        </div>
                    ))}
                </div>
            )}

            {captureApi && (
                <div className="flex gap-2 mt-4">
                    <button type="button" className="sd-opt" style={{ flex: 1, cursor: captureLeft > 0 ? 'default' : 'pointer' }} disabled={captureLeft > 0} onClick={startCapture}>
                        <span className="sd-opt-head"><Activity size={13} /><b>{(captureLeft > 0 ? t('Capturing… {captureLeft} s', { captureLeft }) : t('Run a 60-second freeze capture'))}</b></span>
                        <p>{t('Start it, then do whatever freezes (restore the window, open a channel). Copy the log when it finishes.')}</p>
                    </button>
                </div>
            )}

            <div className="flex gap-2 mt-4">
                <button type="button" className="sd-opt" style={{ flex: 1, cursor: rows.length === 0 ? 'default' : 'pointer' }} disabled={rows.length === 0} onClick={copy}>
                    <span className="sd-opt-head"><Copy size={13} /><b>{(copied ? t('Copied') : t('Copy log'))}</b></span>
                </button>
                <button type="button" className="sd-opt" style={{ flex: 1, cursor: rows.length === 0 ? 'default' : 'pointer' }} disabled={rows.length === 0} onClick={() => { void clearFreezeLog().then(() => setRows([])); }}>
                    <span className="sd-opt-head"><Trash2 size={13} /><b>{t('Clear')}</b></span>
                </button>
            </div>
        </div>
    );
};

/** Selectable option card — kit-radio face on a card, springs on select. */
export default AdvancedSettings;
