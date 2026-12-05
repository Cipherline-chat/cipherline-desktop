/**
 * What someone pasted into "Join a Server" (the rail's + button): the invite code, or null when it is not one.
 * Accepts the web link (`https://cipherline.chat/invite/AbCd1234`), the app's deep link (`cipherline://invite/AbCd1234`)
 * and the bare code. PURE: no network. The server is the judge of whether a well-formed code is a real, live invite.
 */
const INVITE_PATH = /(?:cipherline:\/\/invite\/|\/invite\/)([A-Za-z0-9_-]+)/;
const CODE = /^[A-Za-z0-9_-]{1,64}$/;

export function parseInviteInput(input: string): string | null {
    const t = input.trim();
    if (!t) return null;
    const code = INVITE_PATH.exec(t)?.[1] ?? t;
    return CODE.test(code) ? code : null;
}
