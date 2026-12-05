import { useCallback, useEffect, useState } from 'react';
import type { McpState } from '../utils/mcpAssistant/types';

/**
 * The live state of the "Connect an AI assistant" bridge (electron/mcp/*). `api` is null on a build without the bridge
 * (web, older preload): the settings card then says it is desktop-only instead of offering a switch that does nothing.
 */
export function useAiAssistant(): { api: NonNullable<Window['aiAssistant']> | null; state: McpState | null; refresh: () => void } {
    const api = typeof window !== 'undefined' ? window.aiAssistant ?? null : null;
    const [state, setState] = useState<McpState | null>(null);
    const refresh = useCallback(() => { void api?.getState().then(setState).catch(() => undefined); }, [api]);
    useEffect(() => {
        if (!api) return;
        refresh();
        return api.onState(setState);
    }, [api, refresh]);
    return { api, state, refresh };
}
