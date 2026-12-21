/**
 * The ONE place a viewer's device classifies a picture: a BOT's picture (owner 2026-12-11, "yes viewers should recheck").
 *
 * Members' pictures stay sender-only (owner 2026-11-28, D3a): the member's own app labels them at send. A bot is a program
 * that someone else runs, so its label (set by the bot SDK's check) is not trusted on its own: the viewer's app looks at
 * the decrypted picture once with the SAME model and frame rules a member's send uses (classifyFrames + labelFor), and
 * the STRICTER of the bot's label and this one wins. Never less strict than the bot said.
 *
 * Local only, like the rest of the filter: the picture is the already-decrypted blob:/data: URL, the result lives in
 * memory for this session, and nothing about it is stored, logged or sent (classifier.privacy.test.ts).
 * Runs only when the viewer's setting or the server's rule would act on a label at all (the caller decides), so a
 * viewer with the filter off pays nothing.
 */
import type { ExplicitLabel } from '@cipherline/shared';
import { useEffect, useState } from 'react';
import { explicitClassifier, isLocalImageUrl, type ClassifierClient } from './client';
import { labelFor } from './sharedAssets';

export type BotPictureClassifier = Pick<ClassifierClient, 'classifyFramesUrl'>;

/** The bot's label vs the viewer's: the stricter one. explicit > suggestive > none. */
export function stricterLabel(a: ExplicitLabel | null | undefined, b: ExplicitLabel | null | undefined): ExplicitLabel | null {
    if (a === 'explicit' || b === 'explicit') return 'explicit';
    if (a === 'suggestive' || b === 'suggestive') return 'suggestive';
    return null;
}

const memo = new Map<string, Promise<ExplicitLabel | null>>();
const settled = new Map<string, ExplicitLabel | null>();

/**
 * The viewer's own label for a decrypted bot picture, once per `key` per session. Null = clean, or the check could
 * not run (then the bot's label alone applies: the viewer is never shown LESS than the bot said).
 */
export function viewerLabelForBotPicture(key: string, url: string, classify: BotPictureClassifier = explicitClassifier): Promise<ExplicitLabel | null> {
    const known = memo.get(key);
    if (known) return known;
    const p = (async () => {
        if (!isLocalImageUrl(url)) return null;
        try { return labelFor(await classify.classifyFramesUrl(url, `botpic:${key}`)); } catch { return null; }
    })();
    memo.set(key, p);
    void p.then((l) => settled.set(key, l));
    if (memo.size > 500) { const old = memo.keys().next().value as string; memo.delete(old); settled.delete(old); }
    return p;
}

export interface BotPictureLabel {
    /** The label to act on: stricter of the bot's and the viewer's. */
    label: ExplicitLabel | null;
    /** True while the viewer's check runs: the picture stays covered until it answers. */
    pending: boolean;
}

/**
 * React side. `enabled` false (filter off here) = the bot's label as is, no work. Until the picture is decrypted
 * (`url` null) there is nothing to show, so nothing is pending.
 */
export function useBotPictureLabel(key: string, url: string | null, botLabel: ExplicitLabel | null, enabled: boolean, classify?: BotPictureClassifier): BotPictureLabel {
    const [viewer, setViewer] = useState<{ key: string; label: ExplicitLabel | null } | null>(null);
    useEffect(() => {
        if (!enabled || !url || settled.has(key)) return;
        let live = true;
        void viewerLabelForBotPicture(key, url, classify).then((label) => { if (live) setViewer({ key, label }); });
        return () => { live = false; };
    }, [enabled, url, key, classify]);
    if (!enabled) return { label: botLabel, pending: false };
    const mine = settled.has(key) ? { label: settled.get(key) ?? null } : viewer && viewer.key === key ? viewer : null;
    if (!mine) return { label: botLabel, pending: !!url };
    return { label: stricterLabel(botLabel, mine.label), pending: false };
}

/** Tests only. */
export function __resetBotPictureChecks(): void { memo.clear(); settled.clear(); }
