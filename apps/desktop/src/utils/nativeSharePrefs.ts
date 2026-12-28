import { useSyncExternalStore } from 'react';
import secureLocalStore from './secureLocalStore';

/**
 * Settings -> Advanced -> "Hardware screen share (Linux)".
 *
 * Device-local and deliberately NOT in backups (backupRegistry.ts): both values describe THIS machine's GPU/desktop, and the portal
 * restore token is a capture permission grant that must not travel to another device.
 *
 * ON by default (owner, 2026-11-10: "that should be on unless they don't have a GPU"). Only an explicit '0' - the user switching it off
 * here - turns it off; an unset key is on. Being on is only permission to TRY: every share still probes for a working hardware encoder and
 * takes the normal Chromium path when there is none, when it is too slow at the size, or when anything fails (nativeShareSelect.ts,
 * tryStartNativeShare in SidebarConference.tsx). CIPHERLINE_NATIVE_SHARE_ENCODER=1 (window.nativeShare.envFlag) still forces it on for
 * the lab, over a '0' here.
 */
const ENABLED_KEY = 'cipherline_native_share_hw';
const TOKEN_KEY = 'cipherline_native_share_token';

const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
function read(key: string): string | null { try { return secureLocalStore.getItem(key); } catch { return null; } }

export function getNativeShareEnabled(): boolean { return read(ENABLED_KEY) !== '0'; }
export function setNativeShareEnabled(on: boolean): void {
    try { secureLocalStore.setItem(ENABLED_KEY, on ? '1' : '0'); } catch { /* locked store: in-memory only */ }
    if (!on) setNativeShareRestoreToken(null);   // turning it off also forgets the capture grant
    emit();
}
export function useNativeShareEnabled(): boolean { return useSyncExternalStore(subscribe, getNativeShareEnabled, () => true); }

/**
 * Settings -> Advanced -> "Hardware screen share (Cipherline Next)": Windows Next encodes the share in the host, on the GPU
 * (apps/desktop-host/src/share_encode.rs), instead of copying every frame into the page.
 *
 * Default (2026-12-14, owner reports: 83 fps / 20 Mbps hardware vs 76 fps / 12 Mbps in Chromium's D3D12 encoder): ON when the host proved a
 * DIRECT NVENC session opens on this machine's GPU (probe `nvDirect`), OFF everywhere else (AMD / Intel keep the browser's encoder until
 * AMF / QSV exist). An explicit choice the person made here ('1' or '0') always wins over the default. Device-local, not in backups.
 * Being on is only permission to TRY: no hardware encoder, an HDR screen, or any failure takes the normal path.
 */
const NEXT_KEY = 'cipherline_native_share_next';
let nextDefaultOn = false;
let nextPrime: Promise<void> | null = null;
/** The default for a person who never touched the setting (the host probe says it). Exported for the tests. */
export function setNextNativeShareDefault(on: boolean): void { if (nextDefaultOn !== on) { nextDefaultOn = on; emit(); } }
/** Ask the host once whether direct NVENC opens here; until it answers (or when it cannot) the default stays OFF. */
export function primeNextNativeShareDefault(api: { probe(args?: unknown): Promise<{ nvDirect?: boolean }> } | null | undefined): Promise<void> {
    if (!api) return Promise.resolve();
    nextPrime ??= api.probe({}).then((p) => { setNextNativeShareDefault(p?.nvDirect === true); }).catch(() => { nextPrime = null; });
    return nextPrime;
}
/** A hardware share failed: the host remembers what hung on this PC (share_memory.rs), so ask it again before the next share. */
export function forgetNextNativeShareAnswer(): void { nextPrime = null; }
/** True once the person chose (either way) in Settings. */
export function hasNextNativeShareChoice(): boolean { const v = read(NEXT_KEY); return v === '1' || v === '0'; }
/**
 * One session's yes, never saved: the person accepted "use the graphics card's encoder" after a GPU process crash left their share on the
 * CPU (utils/gpuRecovery.ts). It beats an explicit '0' for this app run only, and only where the host proved direct NVENC (nextDefaultOn).
 */
let nextSessionOverride = false;
export function setNextNativeShareSessionOverride(on: boolean): void { nextSessionOverride = on && nextDefaultOn; emit(); }
/** The host proved direct NVENC opens here (the probe behind the default). Native recovery after a GPU crash needs this. */
export function nextNativeShareProven(): boolean { return nextDefaultOn; }
/** The person turned the setting off themselves (an explicit '0'). */
export function nextNativeShareExplicitlyOff(): boolean { return read(NEXT_KEY) === '0'; }
export function getNextNativeShareEnabled(): boolean { const v = read(NEXT_KEY); return v === '1' ? true : v === '0' ? nextSessionOverride : nextDefaultOn; }
export function setNextNativeShareEnabled(on: boolean): void {
    try { secureLocalStore.setItem(NEXT_KEY, on ? '1' : '0'); } catch { /* locked store: in-memory only */ }
    emit();
}
export function useNextNativeShareEnabled(): boolean { return useSyncExternalStore(subscribe, getNextNativeShareEnabled, () => false); }

const TOKEN_RE = /^[A-Za-z0-9_\-+=.:/]{1,512}$/;
export function getNativeShareRestoreToken(): string | null {
    const t = read(TOKEN_KEY);
    return t && TOKEN_RE.test(t) ? t : null;
}
export function setNativeShareRestoreToken(token: string | null): void {
    try {
        if (token && TOKEN_RE.test(token)) secureLocalStore.setItem(TOKEN_KEY, token);
        else secureLocalStore.removeItem(TOKEN_KEY);
    } catch { /* locked store */ }
}

/**
 * The portal restore token to offer for a native start: ONLY for the app's own restart of the SAME live share (quality change, keep-alive,
 * re-publish), where asking the person again would be wrong. A new share and a change of source get null, so the chooser always shows
 * (a remembered grant silently re-picked the last screen). The token is still stored for the restart case.
 */
export function nativeRestoreTokenFor(internalRestart: boolean, stored: string | null): string | null {
    return internalRestart ? stored : null;
}
