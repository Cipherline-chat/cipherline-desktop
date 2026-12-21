/**
 * The hook every blurred chat-media surface uses. Privacy rule: see utils/explicitBlur/classifier.ts.
 *
 * D3a (owner, 2026-11-28): THE VIEWER NEVER CLASSIFIES. This hook does no image work at all: it does not import the classifier, the worker or
 * the model, never decodes a picture, and never shows a pending state. It reads the SENDER's label (packages/shared explicit-label.ts, inside
 * the E2EE content) and decides what to render under the viewer's own setting and the server's rule. An unlabelled picture (an older client,
 * a sender whose check could not run) is shown normally. A test (noViewerClassification.test.ts) fails if any render component imports the
 * classifier.
 *
 *   state 'off'       nothing applies (no label, or the viewer's setting / the server's rule does not cover this picture)
 *   state 'explicit'  the label counts here: Standard counts 'explicit'; Strict also counts 'suggestive'
 *   blurred           explicit && the viewer has not tapped Show
 *   block             Block mode (the viewer's own action, or the server's block ask) and explicit: hidden, no Show
 *
 * `state` is also 'clear' for a labelled picture that does not count under the current level.
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { ExplicitLabel } from '@cipherline/shared';
import { isForcedBlur, shouldCheckImage, type BlurSurface } from '../../utils/explicitBlur/settings';
import { reveal as revealKey, subscribeReveals, revealRevision, isRevealed } from '../../utils/explicitBlur/verdictCache';
import { useExplicitBlurSettings } from './useExplicitBlurSettings';
import { useExplicitView } from './ExplicitContext';

export type ExplicitState = 'off' | 'clear' | 'explicit';

export interface UseExplicitVerdictOptions {
    /** The sender's label for this picture (explicit-label.ts), or null/undefined when there is none. */
    label: ExplicitLabel | null | undefined;
    /** Stable identity (message id, sticker id...) so a reveal sticks across re-renders. */
    cacheKey?: string | null;
    surface: BlurSurface;
    /** Whose picture this is: the viewer's own is never blurred to them. */
    ownerUserId?: string | null;
    /** The server the picture is shown in (the server's rule). */
    serverId?: string | null;
}

export interface ExplicitVerdictView {
    state: ExplicitState;
    blurred: boolean;
    block: boolean;
    reveal: () => void;
}

/** Does `label` count at `level`? Standard: 'explicit' only. Strict: 'explicit' and 'suggestive'. */
export function labelCounts(label: ExplicitLabel | null | undefined, level: 'standard' | 'strict'): boolean {
    if (!label) return false;
    return label === 'explicit' || level === 'strict';
}

export function useExplicitVerdict(o: UseExplicitVerdictOptions): ExplicitVerdictView {
    const settings = useExplicitBlurSettings();
    const view = useExplicitView();
    const isOwn = !!o.ownerUserId && o.ownerUserId === view.selfUserId;
    const serverId = o.serverId ?? view.serverId ?? null;
    const channelId = serverId && serverId === (view.serverId ?? null) ? (view.channelId ?? null) : null;
    const policy = {
        settings,
        scope: view.scope,
        surface: o.surface,
        isOwn,
        serverForcesBlur: view.serverForcesBlur?.(serverId, channelId) ?? false,
    };
    const key = o.cacheKey ?? '';
    const label = o.label ?? null;

    // Where the viewer's own setting applies, it judges by the viewer's level; where a server's rule applies it counts the label at the
    // viewer's level too (a Strict viewer is never shown LESS than they chose). The stricter action (Block) of the two wins.
    const forced = !!label && isForcedBlur(policy);
    const personalApplies = !!label && shouldCheckImage({ ...policy, serverForcesBlur: false });
    const personalCounts = personalApplies && labelCounts(label, settings.level);
    const forcedCounts = forced && labelCounts(label, settings.level);
    const counts = personalCounts || forcedCounts;
    const blockMode = (personalCounts && settings.action === 'block') || (forcedCounts && (view.serverBlocksExplicit?.(serverId, channelId) ?? false));

    useSyncExternalStore(subscribeReveals, revealRevision, revealRevision);
    const revealed = isRevealed(key);

    const state: ExplicitState = !label || (!personalApplies && !forced) ? 'off' : counts ? 'explicit' : 'clear';
    const block = blockMode && counts;
    // A blocked picture is never revealable (a tap earlier in this session, under Blur, does not carry over).
    const blurred = counts && (!revealed || block);
    const reveal = useCallback(() => { if (!block) revealKey(key); }, [key, block]);
    return { state, blurred, block, reveal };
}

/**
 * Would this viewer's setting or the server's rule act on a label here at all? Pure (settings + view, no image work).
 * Used by the bot-picture re-check (utils/explicitBlur/botPictureCheck.ts, owner 2026-12-11) so a viewer with the filter
 * off never runs the model.
 */
export function useExplicitActsHere(surface: BlurSurface, serverId?: string | null): boolean {
    const settings = useExplicitBlurSettings();
    const view = useExplicitView();
    const sid = serverId ?? view.serverId ?? null;
    const channelId = sid && sid === (view.serverId ?? null) ? (view.channelId ?? null) : null;
    const policy = { settings, scope: view.scope, surface, isOwn: false, serverForcesBlur: view.serverForcesBlur?.(sid, channelId) ?? false };
    return isForcedBlur(policy) || shouldCheckImage({ ...policy, serverForcesBlur: false });
}
