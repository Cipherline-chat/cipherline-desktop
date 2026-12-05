/**
 * "Does this server ask members' apps to blur explicit images here?" (`media.explicit_blur` in the server's signed rule set).
 * The Dashboard hands the result to ExplicitViewContext as `serverForcesBlur`. Pure over an injected lookup, so it is unit-tested without
 * React or the rules registry.
 *
 * Only a rule set this device VERIFIED is ever read (rulesRuntime.getMedia): a document the engine refused, a signer who no longer holds the
 * right, or a server that has published nothing all read as "no ask". Nothing here is sent anywhere.
 */
export interface MediaAsk { explicitBlurRequired(channelId: string | null | undefined): boolean; explicitBlurBlocks?(channelId: string | null | undefined): boolean }

export function makeServerForcesBlur(peek: (serverId: string) => MediaAsk | null): (serverId: string | null | undefined, channelId?: string | null) => boolean {
    return (serverId, channelId) => {
        if (!serverId) return false;
        try { return peek(serverId)?.explicitBlurRequired(channelId ?? null) === true; } catch { return false; }
    };
}

/**
 * "...and is the ask to BLOCK rather than blur?" (`media.explicit_action: 'block'`). Only ever true where the server also forces blur there
 * (an action with no ask is nothing), and an older runtime without the method reads as blur.
 */
export function makeServerBlocksExplicit(peek: (serverId: string) => MediaAsk | null): (serverId: string | null | undefined, channelId?: string | null) => boolean {
    return (serverId, channelId) => {
        if (!serverId) return false;
        try {
            const m = peek(serverId);
            return m?.explicitBlurRequired(channelId ?? null) === true && m.explicitBlurBlocks?.(channelId ?? null) === true;
        } catch { return false; }
    };
}
