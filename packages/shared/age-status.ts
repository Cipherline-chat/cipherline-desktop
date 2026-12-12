/**
 * Under-18 account flag (owner decision A6 2026-12-11, built once for server discovery and the bot platform).
 *
 * The server keeps no date of birth. It keeps, per account:
 *   - whether an age was declared at all (signup, a one-time prompt, support, or later a real age check);
 *   - for under-18 accounts only, the first day of the month after their 18th birthday, after which the
 *     account is an adult automatically (the date is cleared by the daily sweep once it has passed).
 *
 * `age_status` is returned ONLY to the account's own client (`GET /auth/me`). It never appears in a public
 * profile, a member list, anything sent to a bot, logs or AI input.
 *
 *   adult   - declared 18 or older (or the under-18 date has passed)
 *   minor   - declared under 18
 *   unknown - never declared (accounts made before 2026-12-11). The server treats this exactly like `minor`
 *             for every under-18 rule (fails closed); the client shows the one-time date-of-birth prompt.
 */
export type AgeStatus = 'adult' | 'minor' | 'unknown';

/** Where the current answer came from. `verified` is reserved for a future real age check (lawyer question L3). */
export type AgeSource = 'signup' | 'prompt' | 'support' | 'verified';

/** Error `code` of the 403 an adults-only action gets. Body: { statusCode: 403, code, message, age_status }.
 *  `age_status: 'unknown'` means "ask the date of birth, then retry"; `minor` means it is not available. */
export const AGE_ADULT_REQUIRED_CODE = 'AGE_ADULT_REQUIRED';

/** 409 from POST /v1/account/age when the date given would make an under-18 account an adult (or an adult
 *  sooner). That direction only happens on the date itself or through support. */
export const AGE_CHANGE_NEEDS_SUPPORT_CODE = 'AGE_CHANGE_NEEDS_SUPPORT';

/** 403 from POST /v1/account/age when the date given is under 13 (the account is left as it is). */
export const AGE_UNDER_13_CODE = 'AGE_UNDER_13';

/** 503 when the server's database does not have the age columns yet. */
export const AGE_UNAVAILABLE_CODE = 'AGE_UNAVAILABLE';
