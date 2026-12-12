/* eslint-disable -- visual harness, not shipped */
// useEncryptedAvatar stand-in for the discovery harness: "dbanner-<hue>" → a 2.5:1 landscape, "dicon-<hue>" → a square
// emblem. Anything else defers to the shared portrait stub (null for unknown ids, so ServerIcon draws its initials).
export * from './new-message-avatar-stub';
import { useEncryptedAvatar as portrait } from './new-message-avatar-stub';
const svg = (s: string) => `data:image/svg+xml;utf8,${encodeURIComponent(s)}`;
export function useEncryptedAvatar(attachmentId: string | null | undefined, ...rest: any[]): string | null {
    const m = attachmentId ? /^d(banner|icon)-(\d+)$/.exec(attachmentId) : null;
    if (!m) return (portrait as any)(attachmentId, ...rest);
    const h = Number(m[2]);
    if (m[1] === 'banner') return svg(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="400" viewBox="0 0 1000 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h} 60% 38%)"/><stop offset="1" stop-color="hsl(${(h + 60) % 360} 70% 55%)"/></linearGradient></defs><rect width="1000" height="400" fill="url(#g)"/><path d="M0 300 L160 210 L320 280 L500 150 L680 270 L840 190 L1000 250 L1000 400 L0 400 Z" fill="#0b0f1e" opacity=".45"/><circle cx="800" cy="110" r="50" fill="#fff" opacity=".25"/></svg>`);
    return svg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${h} 55% 42%)"/><circle cx="32" cy="32" r="16" fill="#fff" opacity=".85"/><circle cx="32" cy="32" r="7" fill="hsl(${h} 55% 30%)"/></svg>`);
}
