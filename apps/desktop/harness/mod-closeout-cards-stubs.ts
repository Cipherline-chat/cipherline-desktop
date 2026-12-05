/* eslint-disable -- visual harness stand-ins, not shipped */
// Two stand-ins for the mod-closeout-cards harness. Everything else in it is the REAL code: InfoCardView, useEmbedThumb (real decrypt with the real
// WebCrypto), ExplicitGuard + useExplicitVerdict, CardRoleMenuDialog, RoleMenuView, CardBuilder.
import { verdictCache } from '../src/utils/explicitBlur/verdictCache';
import type { ExplicitScores } from '../src/utils/explicitBlur/classifier';
export * from '../src/utils/attachmentDownload';

// ── utils/explicitBlur/client: the MODEL is the only thing replaced. `?v=` picks what it answers; the verdict cache is the real one. ──
const EXPLICIT: ExplicitScores = { Drawing: 0, Hentai: 0.05, Neutral: 0.05, Porn: 0.88, Sexy: 0.02 };
const CLEAR: ExplicitScores = { Drawing: 0.1, Hentai: 0, Neutral: 0.88, Porn: 0.01, Sexy: 0.01 };
const answer = (): Promise<ExplicitScores | null> => {
    const v = new URLSearchParams(location.search).get('v') ?? 'clear';
    if (v === 'pending') return new Promise(() => {});
    if (v === 'explicit') return new Promise(r => setTimeout(() => r(EXPLICIT), 150));
    if (v === 'fail') return new Promise(r => setTimeout(() => r(null), 150));
    return new Promise(r => setTimeout(() => r(CLEAR), 150));
};
export const isLocalImageUrl = (url: string) => url.startsWith('blob:') || url.startsWith('data:image/');
export const IDLE_TERMINATE_MS = 300_000;
export class ClassifierUnavailable extends Error {}
export const explicitClassifier = {
    classifyBlob: (_b: Blob, key?: string) => (key ? verdictCache.resolve(key, answer) : answer()),
    classifyImageUrl: (url: string, key?: string) => (isLocalImageUrl(url) ? verdictCache.resolve(key ?? url, answer) : Promise.resolve(null)),
    classifyVideoUrl: (url: string, key?: string) => verdictCache.resolve(key ?? url, answer),
    warm: async () => null,
    stats: () => ({ backend: null, simd: null, threads: null, loadMs: null, lastInferMs: null, lastError: null }),
    stop: () => {},
};
export const createClassifierClient = () => explicitClassifier;

// ── utils/attachmentDownload: the encrypted bytes come from an in-page registry instead of MinIO. ──
declare global { interface Window { __enc?: Record<string, Blob | 'hang'> } }
export async function downloadEncryptedAttachment(id: string): Promise<Blob> {
    const r = window.__enc?.[id];
    if (r === 'hang') return new Promise<Blob>(() => {});
    if (!r) throw new Error('attachment gone');
    return r;
}
