/**
 * "Ban by ID" (pre-emptive ban, including people who never joined): parsing the pasted ids, the per-id results and the
 * sequential runner. Pure apart from the injected `send` / `sleep`: unit-tested in banByIdModel.test.ts.
 * Contract: `POST servers/:sid/members/:uid/ban` (docs/plans/mod-phase1-api.md, mod-phase25-api.md sections 4 and 5).
 */
import { classifyModError, type ConfirmFlags, type ModError } from './moderateModel';
import * as i18n from '../../../i18n';

export const BAN_BY_ID_MAX = 200;
/** From this many ids the moderator types the count to confirm. */
export const TYPE_CONFIRM_FROM = 10;
/** `modAction` is 10 requests per 10 s per route: one request per 1.1 s stays under it. */
export const BAN_PACE_MS = 1100;
/** After a 429, wait out the window before trying the same id again. */
export const RATE_WAIT_MS = 10_500;
export const RATE_RETRIES = 3;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ParsedIds {
    /** Valid, lower-cased, de-duplicated, at most BAN_BY_ID_MAX, in the order pasted. */
    ids: string[];
    /** Tokens that are not a user id (as pasted, de-duplicated). */
    invalid: string[];
    /** How many valid ids were repeats. */
    duplicates: number;
    /** More than BAN_BY_ID_MAX distinct ids were pasted: the extra ones are dropped. */
    truncated: boolean;
}

/** One id per line or separated by commas / semicolons / spaces. A user id is a UUID. */
export function parseIds(text: string): ParsedIds {
    const seen = new Set<string>();
    const ids: string[] = [];
    const invalid: string[] = [];
    let duplicates = 0;
    let distinct = 0;
    for (const raw of text.split(/[\s,;]+/)) {
        const t = raw.trim();
        if (!t) continue;
        if (!UUID_RE.test(t)) { if (!invalid.includes(t)) invalid.push(t); continue; }
        const id = t.toLowerCase();
        if (seen.has(id)) { duplicates++; continue; }
        seen.add(id);
        distinct++;
        if (ids.length < BAN_BY_ID_MAX) ids.push(id);
    }
    return { ids, invalid, duplicates, truncated: distinct > BAN_BY_ID_MAX };
}

export const needsTypedConfirm = (count: number): boolean => count >= TYPE_CONFIRM_FROM;

export type RowStatus = 'queued' | 'working' | 'banned' | 'already' | 'recent' | 'not_found' | 'protected' | 'forbidden' | 'rate' | 'error' | 'skipped';
export interface BanRow { id: string; status: RowStatus; message?: string; caseNumber?: number | null }

/** Statuses that offer "ban anyway" / "replace" for that one id. */
export const isOverridable = (s: RowStatus): boolean => s === 'already' || s === 'recent';
export const isFailure = (s: RowStatus): boolean => s === 'not_found' || s === 'protected' || s === 'forbidden' || s === 'rate' || s === 'error';

export const ROW_LABEL: Record<RowStatus, string> = {
    get queued() { return i18n.t('Waiting'); }, get working() { return i18n.t('Banning…'); }, get banned() { return i18n.t('Banned'); }, get already() { return i18n.t('Already banned'); }, get recent() { return i18n.t('Actioned a moment ago'); }, get not_found() { return i18n.t('User not found'); },
    get protected() { return i18n.t('Protected role'); }, get forbidden() { return i18n.t('Not allowed'); }, get rate() { return i18n.t('Too fast, try again'); }, get error() { return i18n.t('Failed'); }, get skipped() { return i18n.t('Not tried'); },
};

/** An API error for one id -> that row's status. `reason_required` is NOT a row: it stops the whole run (see runBanBatch). */
export function rowFromError(err: ModError): { status: RowStatus; message: string } {
    switch (err.kind) {
        case 'already_banned': return { status: 'already', message: 'Already banned. Replace the reason and length?' };
        case 'recent': return { status: 'recent', message: err.message };
        case 'not_found': return { status: 'not_found', message: 'No account has this id.' };
        case 'protected': return { status: 'protected', message: err.message };
        case 'forbidden': return { status: 'forbidden', message: err.message };
        case 'rate': return { status: 'rate', message: err.message };
        default: return { status: 'error', message: err.message };
    }
}

export interface BatchResult { banned: number; stopped: 'reason_required' | 'cancelled' | null }

/**
 * Bans `ids` one after another (never in parallel: the route is rate limited and each ban fans out a roster refresh).
 * `send` throws an axios error on failure. A 429 waits and retries the same id; REASON_REQUIRED aborts the run (it
 * would fail every other id the same way) and leaves the rest as `skipped`.
 */
export async function runBanBatch(opts: {
    ids: readonly string[];
    send: (id: string) => Promise<number | null>;
    onRow: (row: BanRow) => void;
    paceMs?: number;
    rateWaitMs?: number;
    retries?: number;
    sleep?: (ms: number) => Promise<void>;
    isCancelled?: () => boolean;
}): Promise<BatchResult> {
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
    const pace = opts.paceMs ?? BAN_PACE_MS;
    let banned = 0;
    for (let i = 0; i < opts.ids.length; i++) {
        const id = opts.ids[i];
        if (opts.isCancelled?.()) { for (const rest of opts.ids.slice(i)) opts.onRow({ id: rest, status: 'skipped' }); return { banned, stopped: 'cancelled' }; }
        opts.onRow({ id, status: 'working' });
        let tries = 0;
        for (;;) {
            try {
                const caseNumber = await opts.send(id);
                banned++;
                opts.onRow({ id, status: 'banned', caseNumber });
                break;
            } catch (e) {
                const err = classifyModError(e);
                if (err.kind === 'rate' && tries < (opts.retries ?? RATE_RETRIES)) { tries++; await sleep(opts.rateWaitMs ?? RATE_WAIT_MS); continue; }
                if (err.kind === 'reason_required') {
                    for (const rest of opts.ids.slice(i)) opts.onRow({ id: rest, status: 'skipped' });
                    return { banned, stopped: 'reason_required' };
                }
                opts.onRow({ id, ...rowFromError(err) });
                break;
            }
        }
        if (i < opts.ids.length - 1) await sleep(pace);
    }
    return { banned, stopped: null };
}

/** "3 banned, 1 already banned, 1 not found". Zero counts are left out. */
export function summarize(rows: readonly BanRow[]): string {
    const n = (s: RowStatus) => rows.filter(r => r.status === s).length;
    const parts: Array<[number, string]> = [
        [n('banned'), 'banned'], [n('already'), 'already banned'], [n('recent'), 'actioned a moment ago'], [n('not_found'), 'not found'], [n('protected'), 'protected'],
        [n('forbidden'), 'not allowed'], [n('rate'), 'rate limited'], [n('error'), 'failed'], [n('skipped'), 'not tried'],
    ];
    return parts.filter(([c]) => c > 0).map(([c, l]) => `${c} ${l}`).join(', ');
}

export const flagsFor = (s: RowStatus): ConfirmFlags => (s === 'already' ? { confirmDuplicate: true } : s === 'recent' ? { confirmRecent: true } : {});
