import { t } from '../i18n';

/** Under-18 flag helpers for the desktop client (contract: docs/specs/under18-flag-contract.md). */

export const AGE_PROMPT_EVENT = 'cl:age-prompt';

/** Ask for the date of birth now (an adults-only action came back AGE_ADULT_REQUIRED with age_status 'unknown'). */
export function requestAgePrompt(): void {
    window.dispatchEvent(new Event(AGE_PROMPT_EVENT));
}

/** Server answer to POST /v1/account/age -> the sentence shown under the field. */
export function ageDeclareError(e: unknown): string {
    const res = (e as { response?: { status?: number; data?: { code?: unknown } } })?.response;
    const code = res?.data?.code;
    if (code === 'AGE_UNDER_13') return t('You must be at least 13 years old to use Cipherline.');
    if (code === 'AGE_CHANGE_NEEDS_SUPPORT') return t('To change this, contact support@cipherline.chat.');
    if (res?.status === 400) return t('Enter a real date of birth.');
    if (res?.status === 429) return t('Too many tries. Wait a minute and try again.');
    return t('Couldn\'t save that. Check your connection and try again.');
}
