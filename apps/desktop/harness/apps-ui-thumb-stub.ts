// Harness only: stands in for components/embeds/useEmbedThumb (the real one downloads + decrypts an attachment).
// Draws a harmless generated picture so bot pictures (and the explicit-label blur on them) can be screenshot.
import type { EmbedImage } from '@cipherline/shared';
export type EmbedThumbState = { url: string | null; failed: boolean };
const svg = (hue: number, label: string) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,45%)"/><stop offset="1" stop-color="hsl(${hue + 60},70%,30%)"/></linearGradient></defs><rect width="480" height="300" fill="url(#g)"/>`
    + `<g fill="#fff" opacity=".85">${[60, 120, 90, 180, 150, 220].map((h, i) => `<rect x="${50 + i * 65}" y="${260 - h}" width="40" height="${h}" rx="4"/>`).join('')}</g>`
    + `<text x="24" y="40" font-family="sans-serif" font-size="22" fill="#fff">${label}</text></svg>`);
export function useEmbedThumb(thumb: EmbedImage | undefined): EmbedThumbState {
    if (!thumb) return { url: null, failed: false };
    const n = parseInt((thumb.attachment_id ?? '0').slice(-2), 16) || 0;
    return { url: svg(n * 37 % 360, (thumb as { filename?: string }).filename ?? 'picture'), failed: false };
}
