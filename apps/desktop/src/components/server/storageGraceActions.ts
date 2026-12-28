/**
 * What each storage-grace button DOES. Shared by the server banner and Server
 * Settings -> Storage so the two can't drift, and kept free of React so the
 * wiring is tested directly (storageGraceActions.test.ts).
 *
 * Everything routes into flows that already exist:
 *   - Keep Pro: while a cancellation is pending, the existing "resume" call
 *     (`setCancellation(false)`, the same one BillingTab's Resume button makes);
 *     otherwise the in-app checkout.
 *   - Resubscribe: the in-app checkout (the owner is on the free plan by then).
 *   - Transfer ownership: Server Settings -> Members, filtered to Pro members —
 *     the existing transfer dialog (password step-up included) does the rest.
 *   - Manage storage: Server Settings -> Storage.
 *   - Learn more: the in-app explainer.
 */
import type { StorageBannerAction } from '../../utils/serverStorageGrace';
import { t } from '../../i18n';
import { openServerBoost } from './boosts/openServerBoost';

export type StorageSettingsTarget =
    | { tab: 'storage' }
    | { tab: 'members'; proOnly: boolean };

export interface StorageActionDeps {
    /** `subscription_status` from the billing status, if loaded. */
    subscriptionStatus: string | null | undefined;
    openInAppCheckout: () => void;
    setCancellation: (cancel: boolean) => Promise<{ ok: boolean; message?: string }>;
    openSettings: (target: StorageSettingsTarget) => void;
    openExplainer: () => void;
    notify: (kind: 'success' | 'error', message: string) => void;
}

export function createStorageActionHandler(deps: StorageActionDeps): (action: StorageBannerAction) => void {
    return (action) => {
        switch (action) {
            case 'keep_pro':
                if (deps.subscriptionStatus === 'canceled_pending') {
                    void deps.setCancellation(false).then(
                        (r) => r.ok
                            ? deps.notify('success', 'Welcome back! Your subscription will renew as normal.')
                            : deps.notify('error', r.message ?? 'That didn’t work. Please try again.'),
                        () => deps.notify('error', 'That didn’t work. Please try again.'),
                    );
                } else {
                    deps.openInAppCheckout();
                }
                return;
            case 'resubscribe':
                deps.openInAppCheckout();
                return;
            case 'transfer':
                deps.openSettings({ tab: 'members', proOnly: true });
                return;
            case 'manage_storage':
                deps.openSettings({ tab: 'storage' });
                return;
            case 'boost':
                openServerBoost();
                return;
            case 'learn_more':
                deps.openExplainer();
                return;
        }
    };
}

export const STORAGE_ACTION_LABELS: Record<StorageBannerAction, string> = {
    get keep_pro() { return t('Keep Pro'); },
    get resubscribe() { return t('Resubscribe'); },
    get transfer() { return t('Transfer ownership'); },
    get manage_storage() { return t('Manage storage'); },
    get learn_more() { return t('Learn more'); },
    get boost() { return t('Boost server'); },
};
