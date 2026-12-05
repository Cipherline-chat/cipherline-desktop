import { Permissions } from '@cipherline/shared';

/** What an appeal is about, in words, and the permission the matching lift needs (the API enforces it again). */
export const APPEAL_ABOUT: Record<string, { noun: string; lift: string; bit: bigint }> = {
    ban: { noun: 'ban', lift: 'Accept and lift the ban', bit: Permissions.BAN_MEMBERS },
    timeout: { noun: 'timeout', lift: 'Accept and lift the timeout', bit: Permissions.MUTE_MEMBERS },
};
