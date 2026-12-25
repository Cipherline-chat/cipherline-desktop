/**
 * Which capabilities ask EACH MEMBER on first use (one rule for every app): only those that send something about the
 * member outside Cipherline. Today that is `media.youtube` (YouTube sees their IP address), `email` (a mail provider
 * learns that this address heard from this app) and `web.page` (a listed website sees it; asked once per website, by the
 * web slot itself, web/WebSlot.tsx). Every other capability is
 * covered by the admin's install sheet plus the member's own deliberate click (a sound, a card, a seat), so Calendar,
 * Board Night and Soundboard show no member sheet on purpose. A capability that reaches an outside server must be added
 * here, with text, before any app may declare it (asserted by consent.rules.test.ts against the built-in manifests).
 */
export const MEMBER_CONSENT_CAPABILITIES: readonly string[] = ['media.youtube', 'email', 'web.page',
    // §31: something of the member's own. Each is asked by the ability, and taken back in Settings, Connections.
    'account.link', 'status', 'call.proximity', 'links'];
/** Capabilities that need NO member sheet, and why they are safe without one. Keep disjoint from the list above. */
export const INSTALL_ONLY_CAPABILITIES: readonly string[] = ['members.names', 'chat.post_card', 'call.sound', 'ui.fullscreen', 'files', 'mentions', 'notify', 'automations', 'topics', 'inbox', 'verify',
    // §31: each needs the member's own press for every file, call or rule, and reaches only what the admin approved.
    'files.pick', 'net.transfer', 'identity', 'helper', 'message.pick', 'access.scoped'];
