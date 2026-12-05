/**
 * The explicit-image LABEL a SENDER puts inside the end-to-end encrypted content of a picture, sticker or GIF it sends (owner decision D3a,
 * 2026-11-28: "it should always be done by the sender").
 *
 * The sender's device classifies the file ONCE, before sending, with the on-device model; the verdict travels as `explicit` on the content
 * variants that carry media (`attachment`, a `text` message with a `sticker`, `klipy_gif`). Receivers NEVER classify: they read the label and
 * act on it (blur / block / off, by their own setting, or a server's rule). Nothing about it is visible to the server: it lives inside the
 * encrypted content, like every other field.
 *
 *   'explicit'    Porn + Hentai >= 0.45 on at least one sampled frame ("labelled or very close to labelled").
 *   'suggestive'  Porn + Hentai + Sexy >= 0.7 on at least one sampled frame (clothed but suggestive).
 *   absent        clean, or the sender could not check (an older client, a model that would not load). A receiver shows it normally.
 *
 * Trust: the label is the SENDER's claim. A modified client can omit it or lie. That is an explicit owner decision (a viewer-side model would put
 * the processing cost on every viewer); moderation and in-app reports cover the rest. Unknown values read as "no label".
 */
export const EXPLICIT_LABELS = ['explicit', 'suggestive'] as const;
export type ExplicitLabel = typeof EXPLICIT_LABELS[number];

export function isExplicitLabel(v: unknown): v is ExplicitLabel {
    return typeof v === 'string' && (EXPLICIT_LABELS as readonly string[]).includes(v);
}

/** The label of a decrypted content object, or null (absent, or a value this build does not know). Pure and total. */
export function explicitLabelOf(content: unknown): ExplicitLabel | null {
    if (!content || typeof content !== 'object' || Array.isArray(content)) return null;
    const v = (content as { explicit?: unknown }).explicit;
    return isExplicitLabel(v) ? v : null;
}
