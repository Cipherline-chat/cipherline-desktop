/**
 * Stands in for src/utils/channelSeal.ts: it seals a channel message (the scheduled-message writer), with the whole attachment and
 * franking code behind it. This page only LISTS scheduled messages; writing one is not offered.
 */
export function sealChannelContent(): Promise<never> {
    return Promise.reject(new Error('not on phones'));
}
