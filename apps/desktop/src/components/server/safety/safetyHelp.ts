import type { SafetyPage } from './safetyLogic';
import { t } from '../../../i18n';

/**
 * The help popover text for each Safety page: a few plain sentences, shipped WITH the app (so it is versioned with it and works
 * offline). Nothing here is fetched. Keep each under five sentences.
 */
export const SAFETY_HELP: Record<SafetyPage, { title: string; lines: string[] }> = {
    bansync: {
        get title() { return t('Ban sync'); },
        lines: [
            'Ban sync only works between your own servers: both have to turn it on, and you see another server’s bans only if you can ban there too.',
            'Nothing is copied or tracked: each time you open this page, Cipherline reads the bans those servers already have.',
            'Pre-ban bans the account here permanently, removes them if they are a member, and names the server they were banned in. Moderators here are skipped.',
            'Changed your mind? Unban them from the mod log or the ban list.',
        ],
    },
    home: {
        get title() { return t('How Safety works'); },
        lines: [
            'Pick a protection level and the numbers behind it are set for you. Balanced is a good start for most servers.',
            'Lock down pauses joins and quiets new members while you deal with a raid. Ending it puts everything back.',
            'These checks run on Cipherline’s servers and only look at account facts such as age and name, never at messages.',
            'Open any section to change a single setting. Your level then shows as Custom, with a dot on what you changed.',
        ],
    },
    join: {
        get title() { return t('Join checks'); },
        lines: [
            'Choose who can join, how old an account must be, and what happens to someone who does not pass. Start lenient and tighten later.',
            'People who wait are held in the Moderation inbox. They see a waiting screen; moderators see their account age and name, never an IP address.',
            'There is no email check: every Cipherline account has a verified email before it can be used.',
            'Name patterns match anywhere in a name. Use * for any run of characters and ? for one character.',
        ],
    },
    spam: {
        get title() { return t('Spam and raids'); },
        lines: [
            'Raid protection counts how many people join in a minute. Past your number it tells the mods or locks the server down.',
            'Message flood and reaction spam count how often someone posts or reacts in a few seconds, never what they wrote. They start in Test only, so nobody is punished until you turn that off.',
            'A trap channel is a channel nobody should post in. A bot that posts in every channel it can find lands there and gets caught.',
            'Owners, admins and moderators are never caught by the trap.',
        ],
    },
    rogue: {
        get title() { return t('Rogue-moderator protection'); },
        lines: [
            'If a moderator deletes channels, bans or kicks far more than normal in ten minutes, they are stopped and you are told.',
            'The owner and trusted admins are never limited. Only the owner can edit the trusted list or turn this protection down.',
            'You can also refuse every change made through an AI assistant here.',
        ],
    },
    dm: {
        get title() { return t('Friend-request safety'); },
        lines: [
            'Direct messages need a friendship, so unwanted DMs start as friend requests.',
            'You can make newcomers wait a few days before they can send one to other members, and pause them during a lockdown.',
        ],
    },
    recovery: {
        get title() { return t('Undo and recovery'); },
        lines: [
            'A deleted channel is kept for 7 days with its messages. Restoring brings it back as it was.',
            'A snapshot is the shape of your server: roles, channels and permissions, never messages. Restoring recreates what is missing and never deletes anything.',
        ],
    },
};
