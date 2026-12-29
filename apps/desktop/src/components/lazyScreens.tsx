/**
 * Rarely-opened screens, split out of the main renderer chunk so their code is
 * not parsed and held in memory from startup (owner ask 2026-12-10: Cipherline
 * Next webview RAM to 200-300 MB; plan docs/plans/next-ram-diet.md, item 2).
 * The renderer is shared by Electron and Next, so both get the same behaviour.
 *
 * Each export has the SAME name and props as the real component, so a call site
 * only changes its import path. The wrapper carries its own
 * `<Suspense fallback={null}>`: every screen here is a modal/overlay that
 * animates in, and a local chunk loads in a few ms, so "nothing" for that long
 * looks the same as the old first frame. The most-opened ones are pre-warmed one at a time in idle slots after startup (utils/bootPrefetch, 2026-12-18:
 * a first open waited for the chunk); `preload*` starts the import on intent (hover,
 * focus) so a first open still feels instant.
 *
 * Rules: never put anything on the first-paint path, the chat feed, the
 * composer, the call UI or `components/cl/` here, and never import this from a
 * worker.
 */
import { lazy, Suspense, type ComponentProps, type ComponentType } from 'react';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic over any component's props
function lazyNamed<C extends ComponentType<any>>(load: () => Promise<C>): { Component: ComponentType<ComponentProps<C>>; preload: () => void } {
    let pending: Promise<{ default: C }> | null = null;
    const get = () => {
        if (!pending) {
            pending = load().then(c => ({ default: c }));
            // A failed load (chunk missing after an update) may be retried on the next open.
            pending.catch(() => { pending = null; });
        }
        return pending;
    };
    const Inner = lazy(get);
    const Component = (props: ComponentProps<C>) => (
        <Suspense fallback={null}>
            <Inner {...props} />
        </Suspense>
    );
    return { Component, preload: () => { void get().catch(() => undefined); } };
}

const settings = lazyNamed(() => import('./settings/SettingsScreen').then(m => m.SettingsScreen));
const serverSettings = lazyNamed(() => import('./server/ServerSettingsModal').then(m => m.ServerSettingsModal));
const groupSettings = lazyNamed(() => import('./GroupSettingsModal').then(m => m.GroupSettingsModal));
const createServer = lazyNamed(() => import('./server/CreateServerModal').then(m => m.CreateServerModal));
const copyFromDiscord = lazyNamed(() => import('./server/discordImport/CopyFromDiscordModal').then(m => m.CopyFromDiscordModal));
const moderation = lazyNamed(() => import('./moderation/ModerationScreen').then(m => m.ModerationScreen));
const reportProblem = lazyNamed(() => import('./diagnostics/ReportProblemModal').then(m => m.ReportProblemModal));
const discordImportProgress = lazyNamed(() => import('./server/discordImport/DiscordImportProgressView').then(m => m.DiscordImportProgressView));
const screenSharePicker = lazyNamed(() => import('./ScreenSharePickerModal').then(m => m.ScreenSharePickerModal));
const onboardingFlow = lazyNamed(() => import('./onboarding/OnboardingFlow').then(m => m.OnboardingFlow));
// relined-ports (2026-12-11): the remaining on-demand popups, after Relined (Apache-2.0, Ben Daws), which splits the
// same ones. Each is rendered only while open (Dashboard). The call pane stays in the main chunk (rule above).
const profileModal = lazyNamed(() => import('./ProfileModal').then(m => m.ProfileModal));
const serverInvite = lazyNamed(() => import('./server/ServerInviteModal').then(m => m.ServerInviteModal));
const invitePreview = lazyNamed(() => import('./server/JoinServerModal').then(m => m.InvitePreviewModal));
const serverBoost = lazyNamed(() => import('./server/boosts/ServerBoostDialog').then(m => m.ServerBoostDialog));
const createGroup = lazyNamed(() => import('./CreateGroupModal').then(m => m.CreateGroupModal));
const startDm = lazyNamed(() => import('./StartDMModal').then(m => m.StartDMModal));
const addToGroup = lazyNamed(() => import('./AddToGroupModal').then(m => m.AddToGroupModal));
const soloKick = lazyNamed(() => import('./call/SoloKickDialog').then(m => m.SoloKickDialog));
// invisible-speed-4 (2026-12-18): panes and hosts Dashboard only mounts on demand, split out of the first-load chunk and warmed
// in idle slots (utils/bootPrefetch) so the first use is still instant.
const discoverPane = lazyNamed(() => import('./discover/DiscoverPane').then(m => m.DiscoverPane));
const ageGatePane = lazyNamed(() => import('./server/AgeGatePane').then(m => m.AgeGatePane));
const trialEndingPrompt = lazyNamed(() => import('./billing/TrialEndingPrompt').then(m => m.TrialEndingPrompt));
const ultraPromo = lazyNamed(() => import('./billing/UltraPromo').then(m => m.UltraPromo));
const safetyWizard = lazyNamed(() => import('./server/SafetyWizard').then(m => m.SafetyWizard));
const discordImportHost = lazyNamed(() => import('./server/discordImport/DiscordImportHost').then(m => m.DiscordImportHost));
const lockdownDialogHost = lazyNamed(() => import('./server/lockdown/LockdownDialogHost').then(m => m.LockdownDialogHost));
const serverPagesHost = lazyNamed(() => import('./server/menu/ServerPagesHost').then(m => m.ServerPagesHost));
const gifPicker = lazyNamed(() => import('./GifPicker').then((m) => m.default)); // default export: written this way so lazyScreens.test (named exports only) skips it
const reportModal = lazyNamed(() => import('./ReportModal').then(m => m.ReportModal));
const authScreen = lazyNamed(() => import('./AuthScreen').then((m) => m.default)); // default export: written this way so lazyScreens.test (named exports only) skips it
const closeChat = lazyNamed(() => import('./CloseChatDialog').then(m => m.CloseChatDialog));

export const DiscoverPane = discoverPane.Component;
export const AgeGatePane = ageGatePane.Component;
export const TrialEndingPrompt = trialEndingPrompt.Component;
export const UltraPromo = ultraPromo.Component;
export const SafetyWizard = safetyWizard.Component;
export const DiscordImportHost = discordImportHost.Component;
export const LockdownDialogHost = lockdownDialogHost.Component;
export const ServerPagesHost = serverPagesHost.Component;
export const GifPicker = gifPicker.Component;
export const ReportModal = reportModal.Component;
export const AuthScreen = authScreen.Component;
export const SettingsScreen = settings.Component;
export const ServerSettingsModal = serverSettings.Component;
export const GroupSettingsModal = groupSettings.Component;
export const CreateServerModal = createServer.Component;
export const CopyFromDiscordModal = copyFromDiscord.Component;
export const ModerationScreen = moderation.Component;
export const ReportProblemModal = reportProblem.Component;
export const DiscordImportProgressView = discordImportProgress.Component;
export const ScreenSharePickerModal = screenSharePicker.Component;
export const OnboardingFlow = onboardingFlow.Component;
export const ProfileModal = profileModal.Component;
export const ServerInviteModal = serverInvite.Component;
export const InvitePreviewModal = invitePreview.Component;
export const ServerBoostDialog = serverBoost.Component;
export const CreateGroupModal = createGroup.Component;
export const StartDMModal = startDm.Component;
export const AddToGroupModal = addToGroup.Component;
export const SoloKickDialog = soloKick.Component;
export const CloseChatDialog = closeChat.Component;

export const preloadSettingsScreen = settings.preload;
export const preloadServerSettingsModal = serverSettings.preload;
export const preloadCreateServerModal = createServer.preload;
export const preloadProfileModal = profileModal.preload;
export const preloadStartDmModal = startDm.preload;
export const preloadCreateGroupModal = createGroup.preload;
export const preloadDiscoverPane = discoverPane.preload;
export const preloadAgeGatePane = ageGatePane.preload;
export const preloadTrialEndingPrompt = trialEndingPrompt.preload;
export const preloadUltraPromo = ultraPromo.preload;
export const preloadSafetyWizard = safetyWizard.preload;
export const preloadDiscordImportHost = discordImportHost.preload;
export const preloadLockdownDialogHost = lockdownDialogHost.preload;
export const preloadServerPagesHost = serverPagesHost.preload;
export const preloadGifPicker = gifPicker.preload;
export const preloadReportModal = reportModal.preload;
export const preloadAuthScreen = authScreen.preload;
