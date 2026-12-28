/**
 * The bridge request router (contract §6): every message an app frame sends over its MessagePort comes through
 * `handle()`, which answers exactly one `BridgeRes`. In order:
 *
 *   1. size        > 256 KB, or the method's own cap (§16.9), ArrayBuffers excluded → MINIAPP_TOO_LARGE
 *   2. envelope    not exactly { v: 1, id, m, p? }                     → MINIAPP_BAD_REQUEST
 *   3. rate        > 100/s sustained, burst 200 (per frame)            → MINIAPP_RATE_LIMITED
 *   4. method      not a v1 method, or no handler in this host         → MINIAPP_UNSUPPORTED
 *   5. capability  the manifest did not declare (and the admin accept) → MINIAPP_NOT_ALLOWED
 *   6. params      extra, missing or wrongly typed field               → MINIAPP_BAD_REQUEST
 *   7. activation  card / invite without a click in the last 5 s, one per 10 s; full screen without a click in the
 *                  last 1 s                                           → MINIAPP_NOT_ALLOWED (M6, M10)
 *   8. handler     MiniappError → its code; anything else → MINIAPP_INTERNAL (the message never leaks)
 *   9. result      `#k=` fragments stripped from every string (M1); result over the method's cap → MINIAPP_TOO_LARGE
 *
 * Envelope, method list, capability table and param schemas are the shared contract's (`Miniapps.parseRequest`,
 * `requiredCapability`, `validateParams`); this file adds the per-frame state (rate, activation, card spacing).
 * Pure apart from the injected handlers and `stripKeyFragments`, so the M1/M6/M10/M12 tests drive it directly.
 */
import { Miniapps } from '@cipherline/shared';
import {
    BRIDGE_MAJORS, LIMITS, MiniappError,
    type BridgeRes, type Capability, type HostEventName, type MiniappErrorCode,
} from '../contract';
import { ActivationTracker, TokenBucket, mayHoldKeyFragment } from './limits';

export type BridgeEvt = { v: 1; ev: HostEventName; p?: unknown };

export type Handler = (p: Record<string, unknown>) => unknown | Promise<unknown>;

export interface RouterOptions {
    /** Capabilities on the install (the admin accepted all of them, contract §5.1). */
    capabilities: readonly Capability[];
    /** The methods this host answers. A v1 method without a handler answers MINIAPP_UNSUPPORTED. */
    handlers: Readonly<Record<string, Handler>>;
    /** Removes `#k=` style fragments; the bot client's helper (`electronAPI.apps.stripKeyFragments`) in the app. */
    stripKeyFragments: <T>(value: T) => Promise<T>;
    now?: () => number;
    activation?: ActivationTracker;
    /** Looks for a press that is still on its way, before a call that needs one is refused (bridge/activationWatch.ts). */
    lookAgain?: () => Promise<void> | undefined;
}

const ACTIVATION_CARD = new Set(['chat.postCard', 'session.invite']);
/** A host dialog or navigation the member must have just asked for with a click in the frame (contract §9.6). */
const ACTIVATION_CLICK = new Set(['mentions.pick', 'mentions.open', 'email.set', 'automations.edit', 'ui.saveFile', 'inbox.submit',
    // §9.3: one press, one sound
    'call.playSound', 'inbox.access', 'inbox.audience',
    // §5.5 / §9.5 (2026-12-15)
    'chat.copyLink', 'ui.openPermissions', 'ui.openSettings',
    // §19.4: the host's invite dialog
    'rooms.invite',
    // §21: the host's emoji picker
    'ui.pickEmoji',
    // §9.7, §27: the web slot's list, the address shown to everyone, the new starting page
    'web.addSite', 'web.removeSite', 'web.share', 'web.pickStart',
    // §32-§42: each ability names its own (shared `abilities/`)
    ...Miniapps.ABILITY_PRESS_METHODS]);
const ACTIVATION_FULLSCREEN = new Set(['ui.requestFullscreen']);

const fail = (id: number, code: MiniappErrorCode, message: string, reason?: Miniapps.RefusalReason): BridgeRes =>
    Miniapps.errRes(id, code, message, reason ?? (code === 'MINIAPP_RATE_LIMITED' ? 'too_fast' : undefined));

export interface BridgeRouter {
    handle(raw: unknown): Promise<BridgeRes>;
    /** Shapes a host → app event (stripped, size-checked). Returns null when it must not be sent. */
    event(ev: HostEventName, p?: unknown): Promise<BridgeEvt | null>;
    readonly activation: ActivationTracker;
}

export function createBridgeRouter(opts: RouterOptions): BridgeRouter {
    const now = opts.now ?? (() => Date.now());
    const activation = opts.activation ?? new ActivationTracker();
    const bucket = new TokenBucket(LIMITS.bridgeRatePerSec, LIMITS.bridgeBurst, now());
    const caps = new Set(opts.capabilities);
    let lastCardAt = -Infinity;

    async function clean<T>(value: T): Promise<T> {
        if (!mayHoldKeyFragment(value)) return value;
        // Both strippers: the bot client's (wider: every #… fragment form it knows) and the contract's (#k=).
        return Miniapps.sanitizeOutbound(await opts.stripKeyFragments(value));
    }

    async function handle(raw: unknown): Promise<BridgeRes> {
        const idOf = (r: unknown) => {
            const v = (r as { id?: unknown } | null)?.id;
            return typeof v === 'number' && Number.isSafeInteger(v) ? v : -1;
        };
        // JSON and binary (ArrayBuffer) parts are capped apart (contract §6, M12): 256 KB JSON, 25 MB binary.
        const size = Miniapps.envelopeSizes(raw);
        if (!size) return fail(idOf(raw), 'MINIAPP_BAD_REQUEST', 'not serializable');
        const claimed = (raw as { m?: unknown } | null)?.m;
        const name = typeof claimed === 'string' ? claimed : '';
        if (size.json > Miniapps.paramByteLimit(name) + 256) return fail(idOf(raw), 'MINIAPP_TOO_LARGE', Miniapps.BridgeWords.messageTooLarge(name, Miniapps.envelopeSizes((raw as { p?: unknown }).p)?.json ?? size.json, Miniapps.paramByteLimit(name)));
        if (size.binary > Miniapps.binaryByteLimit(name)) return fail(idOf(raw), 'MINIAPP_TOO_LARGE', Miniapps.BridgeWords.binaryTooLarge(name, size.binary, Miniapps.binaryByteLimit(name)));

        const parsed = Miniapps.parseRequest(raw);
        if (!parsed.ok) return fail(parsed.id ?? -1, parsed.code, parsed.message);
        const req = parsed.req;
        const id = req.id;
        const m = req.m;
        if (!bucket.take(now())) return fail(id, 'MINIAPP_RATE_LIMITED', Miniapps.BridgeWords.tooManyRequests());

        // The capability comes first: an app that never got `media.youtube` is told NOT_ALLOWED even on a host that has no
        // media handler registered for it (it would otherwise learn UNSUPPORTED, which reads as "try again somewhere else").
        const cap = Miniapps.requiredCapability(m);
        if (cap && !caps.has(cap)) return fail(id, 'MINIAPP_NOT_ALLOWED', Miniapps.BridgeWords.missingCapability(m, cap), 'no_capability');
        const handler = Object.prototype.hasOwnProperty.call(opts.handlers, m) ? opts.handlers[m] : undefined;
        if (!handler) return fail(id, 'MINIAPP_UNSUPPORTED', Miniapps.BridgeWords.unsupported(m, cap), 'old_version');
        const wrong = Miniapps.explainParams(m, req.p);
        if (wrong) return fail(id, wrong.code, wrong.message);

        const needed = ACTIVATION_CARD.has(m) || ACTIVATION_CLICK.has(m) ? LIMITS.cardActivationMs
            : ACTIVATION_FULLSCREEN.has(m) ? LIMITS.fullscreenActivationMs : null;
        if (needed !== null && !activation.within(now(), needed)) await opts.lookAgain?.();

        const t = now();
        if (ACTIVATION_CARD.has(m)) {
            if (!activation.within(t, LIMITS.cardActivationMs)) return fail(id, 'MINIAPP_NOT_ALLOWED', Miniapps.BridgeWords.needsClick(m, LIMITS.cardActivationMs), 'no_click');
            if (t - lastCardAt < LIMITS.cardIntervalMs) return fail(id, 'MINIAPP_RATE_LIMITED', Miniapps.BridgeWords.cardTooSoon(m));
        }
        if (ACTIVATION_CLICK.has(m) && !activation.within(t, LIMITS.cardActivationMs)) return fail(id, 'MINIAPP_NOT_ALLOWED', Miniapps.BridgeWords.needsClick(m, LIMITS.cardActivationMs), 'no_click');
        if (ACTIVATION_FULLSCREEN.has(m) && !activation.within(t, LIMITS.fullscreenActivationMs)) {
            return fail(id, 'MINIAPP_NOT_ALLOWED', Miniapps.BridgeWords.needsClick(m, LIMITS.fullscreenActivationMs), 'no_click');
        }

        // Spent before anything is awaited: two requests sent together cannot share one click.
        if (ACTIVATION_CARD.has(m)) { lastCardAt = t; activation.consume(); }
        if (ACTIVATION_CLICK.has(m)) activation.consume();

        let params = (req.p ?? {}) as Record<string, unknown>;
        // Strings the app hands us go back out to other members (cards, state): strip there too.
        // A stripper that throws fails the call closed with an answer; it must never leave the app waiting for a reply.
        try { params = await clean(params); } catch { return fail(id, 'MINIAPP_INTERNAL', 'internal error'); }
        let result: unknown;
        try {
            result = await handler(params);
        } catch (e) {
            if (e instanceof MiniappError) return fail(id, e.code, e.message.slice(0, 200), Miniapps.isRefusalReason(e.reason) ? e.reason : undefined);
            return fail(id, 'MINIAPP_INTERNAL', 'internal error');
        }
        // Handlers that answer "nothing" with null (the media slot does) must not trip the shared result schema, which
        // calls for an empty object: the SDK rejects a result that does not match the contract.
        if (result === null && Miniapps.validateResult(m, null).length && !Miniapps.validateResult(m, undefined).length) result = undefined;
        try { result = await clean(result); } catch { return fail(id, 'MINIAPP_INTERNAL', 'internal error'); }
        const out = Miniapps.envelopeSizes(result);
        if (!out) return fail(id, 'MINIAPP_INTERNAL', 'internal error');
        if (out.json > Miniapps.resultByteLimit(m) || out.binary > Miniapps.binaryByteLimit(m)) return fail(id, 'MINIAPP_TOO_LARGE', Miniapps.BridgeWords.resultTooLarge(m));
        return result === undefined ? { v: 1, id, ok: true } : { v: 1, id, ok: true, r: result };
    }

    async function event(ev: HostEventName, p?: unknown): Promise<BridgeEvt | null> {
        // Only events the contract defines, with a valid body, and only those the app's capabilities allow.
        if (!Miniapps.eventAllowed(ev, [...caps])) return null;
        if (Miniapps.validateEvent(ev, p).length) return null;
        const body = p === undefined ? undefined : await clean(p);
        const sz = Miniapps.envelopeSizes(body);
        if (!sz || sz.json > Miniapps.eventByteLimit(ev) || sz.binary) return null;
        return body === undefined ? { v: 1, ev } : { v: 1, ev, p: body };
    }

    return { handle, event, activation };
}

/** The first message on the port (contract §6.1). */
export const helloMessage = () => ({ cl: 'hello' as const, v: [...BRIDGE_MAJORS] });

/** Whether `data` is a valid `hello_ack` for a major we speak. */
export function isHelloAck(data: unknown): data is { cl: 'hello_ack'; v: number; sdk: string } {
    if (typeof data !== 'object' || data === null) return false;
    const d = data as Record<string, unknown>;
    return d.cl === 'hello_ack' && typeof d.v === 'number' && (BRIDGE_MAJORS as readonly number[]).includes(d.v)
        && typeof d.sdk === 'string' && d.sdk.length <= 32;
}
