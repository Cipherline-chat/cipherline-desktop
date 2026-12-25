/** §40: what a live card shows of a helper value. One rule for Cipherline and the preview. */

/** One plain line from a value: text, a number, yes/no, or `{ text }`. Anything else shows nothing. */
export function liveText(value: unknown): string {
    const v = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as { text?: unknown }).text : value;
    if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v)) && typeof v !== 'boolean') return '';
    return String(v).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}
