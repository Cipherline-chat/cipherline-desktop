/**
 * Server-side storage tiers — quota for "saved" content (pinned messages and
 * their attachments) per server. The quota scales with member count so small
 * communities aren't paying for capacity they won't use, and large ones get
 * the headroom they need.
 *
 * One source of truth shared between API (quota enforcement at pin time)
 * and desktop (display in Settings → Overview).
 *
 * Ladder rationale (raised 2026-12-12; was 100 MB / 500 MB / 1 / 2 / 5 / 10 GB):
 *   - 500 MB at the bottom (1-100 members) holds a few hundred images or a
 *     fair number of recordings — plenty for friend groups.
 *   - 1 GB at 101-500 members maps to active community usage.
 *   - 2 GB at 501+ is a big jump because larger communities pin much more
 *     reference material (announcements, FAQs, asset libraries).
 *   - 5 GB / 10 GB / 20 GB extend the ladder for big servers without an
 *     unbounded climb. Beyond 10k members the ladder caps at 20 GB; growing
 *     past that requires a manual ops decision.
 *
 * WHICH quota applies is decided by the server OWNER's plan (2026-10-04):
 *   - owner on the free plan (free/expired)  -> a flat 100 MB, whatever the
 *     member count ('flat25' — the wire value keeps its old name so older
 *     clients that read `storage_plan` keep working; the size is
 *     FREE_OWNER_STORAGE_BYTES).
 *   - owner paid / trial / comp              -> the ladder above ('ladder').
 * The plan comes from `BillingService.getEntitlements(owner).serverStorage`
 * — the single source of truth; nothing here re-derives subscription status.
 * Ownership transfer changes the owner, so the new owner's plan applies.
 *
 * A server that is OVER the flat free quota (100 MB) while its owner is on the free plan
 * cannot grow (new saves/emojis are refused) and enters the 60-day storage
 * grace described in storage-grace.ts: transfer to a Pro member, resubscribe,
 * or free space — otherwise it is trimmed back to 100 MB at the deadline.
 */

import { NO_BOOSTS, type ServerBoostStorage } from './boosts';

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Smallest paid-owner step once server boosts are on (owner 2026-12-26: 500 MB -> 250 MB). */
export const PRO_BASE_STORAGE_BYTES = 250 * MB;

export interface StorageTier {
    /** Inclusive lower bound on member count this tier applies to. */
    minMembers: number;
    /** Inclusive upper bound on member count this tier applies to. */
    maxMembers: number;
    /** Quota in bytes. */
    bytes: number;
    /** Human-readable label, used in the Settings UI. */
    label: string;
}

export const STORAGE_TIERS: StorageTier[] = [
    { minMembers: 1,      maxMembers: 100,    bytes: 500 * MB, label: '1–100 members'    },
    { minMembers: 101,    maxMembers: 500,    bytes: 1 * GB,   label: '101–500 members'  },
    { minMembers: 501,    maxMembers: 1000,   bytes: 2 * GB,   label: '501–1k members'   },
    { minMembers: 1001,   maxMembers: 5000,   bytes: 5 * GB,   label: '1k–5k members'    },
    { minMembers: 5001,   maxMembers: 10000,  bytes: 10 * GB,  label: '5k–10k members'   },
    { minMembers: 10001,  maxMembers: Infinity, bytes: 20 * GB, label: '10k+ members'    },
];

/** Flat saved-storage quota for a server whose OWNER is on the free plan. */
export const FREE_OWNER_STORAGE_BYTES = 100 * MB;

/**
 * Which saved-storage quota a server gets, decided by its owner's plan:
 * 'flat25' = free/expired owner (100 MB), 'ladder' = paid/trial/comp owner. This is the
 * `serverStorage` field of the API's entitlements.
 */
export type ServerStoragePlan = 'flat25' | 'ladder';

/**
 * Quota in bytes for a server given its member count AND its owner's plan.
 * Anything that is not exactly 'ladder' resolves to the flat free quota, so a
 * missing/garbled plan fails closed (matching getEntitlements).
 */
export function storageLimitForServer(memberCount: number, plan: ServerStoragePlan, boost: ServerBoostStorage = NO_BOOSTS): number {
    const base = plan === 'ladder' ? storageLimitForMembers(memberCount) : FREE_OWNER_STORAGE_BYTES;
    if (!boost.active) return base;
    // With boosts on, the smallest Pro step shrinks to 250 MB and boosts add on top.
    const sized = plan === 'ladder' && base === STORAGE_TIERS[0].bytes ? PRO_BASE_STORAGE_BYTES : base;
    return sized + Math.max(0, boost.bonusBytes);
}

/** Tier label for the Settings UI, owner-plan aware. */
export function tierLabelForServer(memberCount: number, plan: ServerStoragePlan): string {
    return plan === 'ladder' ? tierLabelForMembers(memberCount) : 'Free plan';
}

/** Returns the quota in bytes for a server with the given member count (paid-owner ladder). */
export function storageLimitForMembers(memberCount: number): number {
    const safe = Math.max(0, Math.floor(memberCount));
    const tier = STORAGE_TIERS.find(t => safe >= t.minMembers && safe <= t.maxMembers);
    return tier ? tier.bytes : STORAGE_TIERS[0].bytes;
}

/** Human-readable tier label for UI display ("101–500 members"). */
export function tierLabelForMembers(memberCount: number): string {
    const safe = Math.max(0, Math.floor(memberCount));
    const tier = STORAGE_TIERS.find(t => safe >= t.minMembers && safe <= t.maxMembers);
    return tier?.label ?? STORAGE_TIERS[0].label;
}

/** Format bytes as "47 MB" / "1.2 GB" — for the storage meter UI. */
export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < MB)   return `${(bytes / 1024).toFixed(0)} KB`;
    if (bytes < GB)   return `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`;
    return `${(bytes / GB).toFixed(bytes < 10 * GB ? 1 : 0)} GB`;
}
