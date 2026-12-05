import { SafetyRoot, type SafetyTabProps } from './safety/SafetyRoot';

/**
 * Server Settings -> Safety. The thin entry the settings modal imports; the screens live in `./safety/*`
 * (home, Join checks, Spam and raids, Rogue-moderator, DM safety, recovery) and the wizard / lockdown dialogs beside this file.
 *
 * Props the host passes (all but `server` and `token` optional):
 *   `myPermissions`    the viewer's server permission bits, to hide the lockdown button from someone who cannot use it
 *   `modInboxCount`    the number on the "Mod inbox" button
 *   `onOpenModInbox`   opens the Mod inbox (no button and no inbox links without it)
 *   `onGoToTab`        switches Server Settings to another tab ("Fix in Roles", "Rules & filters", ...)
 *
 * Contracts: docs/plans/mod-phase2-api.md, mod-phase25-api.md, mod-automations-api.md section 8.
 */
export type { SafetyTabProps };
export function ServerSafetyTab(props: SafetyTabProps) {
    return <SafetyRoot {...props} />;
}
