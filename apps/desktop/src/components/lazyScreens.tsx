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
 * looks the same as the old first frame. Nothing is pre-warmed at boot (that
 * would load the code anyway); `preload*` starts the import on intent (hover,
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
const createGroup = lazyNamed(() => import('./CreateGroupModal').then(m => m.CreateGroupModal));
const startDm = lazyNamed(() => import('./StartDMModal').then(m => m.StartDMModal));
const addToGroup = lazyNamed(() => import('./AddToGroupModal').then(m => m.AddToGroupModal));
const soloKick = lazyNamed(() => import('./call/SoloKickDialog').then(m => m.SoloKickDialog));
const closeChat = lazyNamed(() => import('./CloseChatDialog').then(m => m.CloseChatDialog));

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
export const CreateGroupModal = createGroup.Component;
export const StartDMModal = startDm.Component;
export const AddToGroupModal = addToGroup.Component;
export const SoloKickDialog = soloKick.Component;
export const CloseChatDialog = closeChat.Component;

export const preloadSettingsScreen = settings.preload;
export const preloadServerSettingsModal = serverSettings.preload;
export const preloadCreateServerModal = createServer.preload;
