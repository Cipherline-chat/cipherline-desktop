/** The web slot's shared rules (contract §9.7) and the shape of the platform host's calls. */
import { Miniapps } from '@cipherline/shared';

export const WebLimits = Miniapps.WebLimits;
export const { siteFor, webUrl, accountKind, isWithin, showsOthers } = Miniapps;
export type WebSite = Miniapps.WebSite;
export type WebSiteRule = Miniapps.WebSiteRule;
export type WebInput = Miniapps.WebInput;
export type WebLinks = Miniapps.WebLinks;
export type WebWhy = Miniapps.WebWhy;

export interface WebRect { x: number; y: number; width: number; height: number; radius?: number }
export interface WebHostOpen {
    slot: string; url: string; sites: WebSiteRule[]; links: WebLinks; within?: string; input: WebInput;
    sound: boolean; zoom: number; layout: 'desktop' | 'mobile'; dark: boolean; start?: number; fresh?: boolean;
}
export type WebHostEvent = { slot: string } & (
    | { type: 'state'; state: 'loading' | 'ready' | 'stopped' | 'closed'; why?: WebWhy; host?: string; can_back: boolean; can_forward: boolean; at_start: boolean }
    | { type: 'used' } | { type: 'escape' }
    | { type: 'blocked'; why: 'not_listed' | 'signin' | 'payment' | 'download' }
    | { type: 'followed'; url: string });

/** `electronAPI.miniapps.web`: the same calls on Electron and Next. The renderer never gets the page, only these. */
export interface WebHost {
    open(a: WebHostOpen): Promise<void>;
    set(a: { slot: string; input?: WebInput; sound?: boolean; zoom?: number; dark?: boolean; sites?: WebSiteRule[] }): Promise<void>;
    place(a: { slot: string; rect: WebRect | null }): Promise<void>;
    go(a: { slot: string; to: 'back' | 'forward' | 'reload' | 'start' }): Promise<void>;
    close(a: { slot: string }): Promise<void>;
    still(a: { slot: string }): Promise<Uint8Array | null>;
    address(a: { slot: string }): Promise<string | null>;
    /** §27: the address and how it came to be. Missing on a host that does not say (Next): then everything is warned about. */
    picked?(a: { slot: string }): Promise<{ url: string; link: boolean; typed: boolean } | null>;
    /** §27: a picture of a listed page, from a view of its own. Missing on a host that cannot: cards then have the stand-in. */
    snapshot?(a: { url: string; sites: WebSiteRule[]; within?: string; dark: boolean }): Promise<{ bytes: Uint8Array; width: number; height: number } | null>;
    /** Keyboard into the page (never in view-only); Esc comes back. */
    focus?(a: { slot: string }): Promise<void>;
    onEvent(cb: (e: WebHostEvent) => void): () => void;
}
