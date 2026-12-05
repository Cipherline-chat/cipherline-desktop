/**
 * What the comfort filter needs to know about WHERE the viewer is looking.
 * Provided once, by the Dashboard; the shared image components (EncryptedAvatar,
 * Banner, ServerIcon, FileViewer, StickerMessage...) read it, so no call site
 * has to thread props. Privacy rule: see utils/explicitBlur/classifier.ts.
 *
 * Outside a provider (tests, harnesses) the default is "a DM, nobody is me":
 * under the default "In servers only" setting that means nothing is checked.
 */
import { createContext, useContext } from 'react';
import type { BlurScope } from '../../utils/explicitBlur/settings';

export interface ExplicitViewValue {
    /** 'server' while a server (channel, member list, settings) is open; 'dm' otherwise. */
    scope: BlurScope;
    /** The viewer's own user id: their own avatar / banner is never blurred to them. */
    selfUserId: string | null;
    /** The server open on screen (null outside one). Chat images carry no server of their own, so this is what they are judged against. */
    serverId?: string | null;
    /** The channel open on screen (null outside one), for a server whose blur request covers only some channels. */
    channelId?: string | null;
    /**
     * "Does this server's signed rule set ask members' clients to blur explicit images here?" (`media.explicit_blur`, read by the Dashboard from
     * the verified rules runtime; see utils/rules/rulesRuntime.ts `explicitBlurRequired`). settings.ts `shouldCheckImage` honours it: it forces the
     * check on in that server even when the viewer's own mode is Off, fails CLOSED when the check cannot run, and the viewer can still tap Show.
     * It is a one-way preference FROM the server TO the viewer's local filter: nothing is ever reported back.
     */
    serverForcesBlur?: (serverId: string | null | undefined, channelId?: string | null) => boolean;
    /** ...and the ask is to BLOCK (hide with no Show; the sender is refused), not blur (`media.explicit_action`). Only meaningful where serverForcesBlur is true. */
    serverBlocksExplicit?: (serverId: string | null | undefined, channelId?: string | null) => boolean;
}

export const DEFAULT_EXPLICIT_VIEW: ExplicitViewValue = { scope: 'dm', selfUserId: null };

export const ExplicitViewContext = createContext<ExplicitViewValue>(DEFAULT_EXPLICIT_VIEW);

export function useExplicitView(): ExplicitViewValue {
    return useContext(ExplicitViewContext);
}
