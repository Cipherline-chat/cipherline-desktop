/**
 * The member side of the bot protocol in the desktop MAIN process (task T9): everything a member device seals
 * for or opens from an app, with the secrets kept here. Pure (no Electron): `app-crypto-ipc.ts` wires it to
 * `ipcMain`, `app-crypto-service.test.ts` drives it directly.
 *
 * What stays in main and never crosses the bridge:
 *  - this device's identity seed and signed-prekey secrets (read from SecureStore per call);
 *  - every reply key (made here, put into the invocation here, kept here, used here);
 *  - the app ROOT KEY PINS (review H1): sealing and reply/post checks use the root this device pinned, never one
 *    the renderer or the server hands in. A changed root is refused until the user accepts the change;
 *  - the channel keys used for the drop box (read through the existing channel-key store).
 *
 * Invariants enforced here rather than trusted to callers:
 *  - I9: `#k=` / `#sk=` fragments are stripped from everything sealed to a bot (spec 13);
 *  - I1(c): bot device ids seen here are remembered, and `refuseKeyWrapToAppDevice` (called by the DM encrypt
 *    handlers in main.ts) refuses to wrap a channel or call key for one of them;
 *  - replay: reply (interaction_id, jti) and `update` ordering (review L1), post (channel_id, jti) bound to one
 *    row id, self fan-out jti;
 *  - everything is off until the renderer turns it on (`setEnabled`), mirroring the server's BOTS_ENABLED.
 */
import {
    AppCryptoError, appRootFingerprint, b64decode, certifiedDeviceKeys, createSealedWebhookKey, DEFAULT_MAX_AGE_MS,
    INVOCATION_LEDGER_TTL_MS, isUuid, makeInboxKey, MemoryReplayLedger, normId, openFromSelf, openPost, openReply,
    reconcileDeclared, deriveCallsRoomKey, sealToBotDevices, sealVoiceSendKey, sealToSelf, newReplyKeyB64, stripKeyFragments, verifyInboxKey,
    type BotDeviceBundle, type Declared, type DeviceBundle, type InboxKey, type InboxScope, type InvocationContext,
    type ReconciledPost, type ReplyKind, type SealedPost, type SealedReply, type SealedSelf, type SealedToBot,
} from './app-crypto';

export interface AppCryptoStore {
    get(key: string): string | null;
    set(key: string, value: string): void;
    keysWithPrefix(prefix: string): string[];
}

export interface AppCryptoDeps {
    store: AppCryptoStore;
    /** The channel key K this device holds for (channel, epoch), or null. */
    getChannelKey(channelId: string, epoch: number): Uint8Array | null;
    now?: () => number;
}

const ROOT_PIN_PREFIX = 'bot_app_root_pin_';
const REPLY_KEY_TTL_MS = INVOCATION_LEDGER_TTL_MS; // the interaction token lives 15 min; keep keys a little longer
const MAX_REPLY_KEYS = 2000;
const MAX_APP_DEVICES = 20000;
const MAX_POST_JTIS = 50000;
/** Key-carrying DM contents that must never be wrapped for an app device (I1(c)). */
const KEY_CONTENT_TYPES = new Set(['channel_key', 'call_key', 'call_guest_key']);

function disabled(): never {
    throw new AppCryptoError('UNSUPPORTED', 'apps are not enabled on this device');
}

function asObject(v: unknown, what: string): Record<string, unknown> {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new AppCryptoError('MALFORMED', `${what} must be an object`);
    return v as Record<string, unknown>;
}

export type RootPinStatus = 'new' | 'same' | 'changed';

export interface SealInvocationRequest {
    application_id: string;
    /** InvocationPlain without reply_key_b64 / channel_inbox: main adds both. */
    plain: Record<string, unknown>;
    ctx: InvocationContext;
    /** As GET /v1/applications/:aid/devices returned them; only those certified by the PINNED root are used. */
    bot_devices: BotDeviceBundle[];
    /** This account's other devices (member bundles) for the self fan-out; this device is skipped. */
    own_devices: DeviceBundle[];
    user_id: string;
    device_id: string;
    /** The invoking channel's key epoch and scope, so the bot can reply into its drop box. Omit in a DM. */
    inbox?: { scope: InboxScope; epoch: number };
}

export interface SealInvocationResult {
    sealed: SealedToBot[];
    skipped: string[];
    self_fanout: SealedSelf[];
    self_skipped: string[];
    /** How many `#k=` / `#sk=` fragments were removed (warn the member when > 0). */
    stripped: number;
    /** Hand back to bindInteraction once POST /v1/interactions returns the interaction id. */
    pending_id: string;
}

export class AppCryptoService {
    private enabled = false;
    private readonly now: () => number;
    private pendingReplyKeys = new Map<string, { appId: string; key: string; until: number }>();
    private replyKeys = new Map<string, { appId: string; key: string; until: number; lastUpdateIat: number }>();
    private replyLedger: MemoryReplayLedger;
    private selfLedger: MemoryReplayLedger;
    private postJtis = new Map<string, string>(); // `${channel}|${jti}` -> row id
    private appDevices = new Set<string>();

    constructor(private readonly deps: AppCryptoDeps) {
        this.now = deps.now ?? (() => Date.now());
        this.replyLedger = new MemoryReplayLedger(this.now);
        this.selfLedger = new MemoryReplayLedger(this.now);
    }

    setEnabled(on: boolean): void {
        this.enabled = on === true;
        if (!this.enabled) {
            for (const v of this.pendingReplyKeys.values()) v.key = '';
            for (const v of this.replyKeys.values()) v.key = '';
            this.pendingReplyKeys.clear();
            this.replyKeys.clear();
        }
    }

    isEnabled(): boolean {
        return this.enabled;
    }

    private gate(): void {
        if (!this.enabled) disabled();
    }

    // ── App root key pins (review H1) ────────────────────────────────────

    /** First use pins; the same key is 'same'; a different key is 'changed' and NOT pinned (loud warning). */
    pinRoot(appId: string, rootPubB64: string): { status: RootPinStatus; pinned_root_b64: string; fingerprint: string; offered_fingerprint: string } {
        this.gate();
        const id = normId(appId, 'application_id');
        b64decode(rootPubB64, 32, 'root_pub_b64');
        const pinned = this.deps.store.get(ROOT_PIN_PREFIX + id);
        if (!pinned) {
            this.deps.store.set(ROOT_PIN_PREFIX + id, rootPubB64);
            return { status: 'new', pinned_root_b64: rootPubB64, fingerprint: appRootFingerprint(rootPubB64), offered_fingerprint: appRootFingerprint(rootPubB64) };
        }
        return { status: pinned === rootPubB64 ? 'same' : 'changed', pinned_root_b64: pinned, fingerprint: appRootFingerprint(pinned), offered_fingerprint: appRootFingerprint(rootPubB64) };
    }

    /** Only after the member saw the changed-root warning and chose to trust the new key. */
    acceptRootChange(appId: string, rootPubB64: string): { fingerprint: string } {
        this.gate();
        const id = normId(appId, 'application_id');
        b64decode(rootPubB64, 32, 'root_pub_b64');
        this.deps.store.set(ROOT_PIN_PREFIX + id, rootPubB64);
        return { fingerprint: appRootFingerprint(rootPubB64) };
    }

    private pinnedRoot(appId: string): string {
        const pinned = this.deps.store.get(ROOT_PIN_PREFIX + normId(appId, 'application_id'));
        if (!pinned) throw new AppCryptoError('CONTEXT_MISMATCH', 'no pinned root key for this app: call pinRoot first');
        return pinned;
    }

    /** Identity keys of the app's devices certified by the PINNED root; remembers them as app devices (I1(c)). */
    certifiedKeys(appId: string, devices: BotDeviceBundle[]): { keys: Record<string, string>; rejected: string[] } {
        this.gate();
        if (!Array.isArray(devices)) throw new AppCryptoError('MALFORMED', 'devices must be an array');
        this.noteAppDevices(devices.map((d) => d?.device_id));
        return certifiedDeviceKeys(appId, this.pinnedRoot(appId), devices);
    }

    // ── I1(c): never wrap a key for an app device ────────────────────────

    /** Remember device ids that belong to apps (from any app device list this device saw). */
    noteAppDevices(ids: unknown[]): void {
        for (const id of ids) {
            if (!isUuid(id)) continue;
            if (this.appDevices.size >= MAX_APP_DEVICES) this.appDevices.delete(this.appDevices.values().next().value!);
            this.appDevices.add(id.toLowerCase());
        }
    }

    isAppDevice(id: unknown): boolean {
        return typeof id === 'string' && this.appDevices.has(id.toLowerCase());
    }

    /**
     * Called by the DM encrypt handlers in main.ts before wrapping. Returns the devices that may receive this
     * content: a channel or call key (or anything carrying `key_b64`) is never wrapped for a known app device.
     * Works whether or not apps are enabled (a defence must not depend on a feature flag).
     */
    refuseKeyWrapToAppDevice<T extends { device_id: string }>(contentJson: string, devices: T[]): { allowed: T[]; refused: string[] } {
        if (this.appDevices.size === 0 || !devices.some((d) => this.isAppDevice(d?.device_id))) return { allowed: devices, refused: [] };
        let carriesKey = true; // unparseable content to an app device: refuse (fail closed)
        try {
            const c = JSON.parse(contentJson) as Record<string, unknown>;
            carriesKey = !!c && typeof c === 'object' && (KEY_CONTENT_TYPES.has(String(c.type)) || 'key_b64' in c || 'keys' in c);
        } catch { /* keep fail-closed */ }
        if (!carriesKey) return { allowed: devices, refused: [] };
        const allowed = devices.filter((d) => !this.isAppDevice(d?.device_id));
        return { allowed, refused: devices.filter((d) => this.isAppDevice(d?.device_id)).map((d) => d.device_id) };
    }

    // ── Invocation (member -> bot, member -> own devices) ────────────────

    private identitySeed(): Buffer {
        const hex = this.deps.store.get('identity_priv');
        if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new AppCryptoError('MALFORMED', 'device identity key not initialised');
        return Buffer.from(hex, 'hex');
    }

    sealInvocation(req: SealInvocationRequest): SealInvocationResult {
        this.gate();
        const r = asObject(req, 'request');
        const appId = normId(r.application_id as string, 'application_id');
        const ctx = asObject(req.ctx, 'ctx') as unknown as InvocationContext;
        if (normId(ctx.application_id, 'ctx.application_id') !== appId) throw new AppCryptoError('CONTEXT_MISMATCH', 'ctx is for another app');
        // Spec 20.4: the voice-key kind is sealVoiceKey's alone, so renderer content can never be labelled as a key.
        if ((ctx as { kind?: unknown }).kind === 'voice_key') throw new AppCryptoError('MALFORMED', 'voice_key is sealed only by sealVoiceKey');
        const plainIn = asObject(req.plain, 'plain');
        if (!Array.isArray(req.bot_devices) || !Array.isArray(req.own_devices)) throw new AppCryptoError('MALFORMED', 'device lists must be arrays');
        const root = this.pinnedRoot(appId);
        this.noteAppDevices(req.bot_devices.map((d) => d?.device_id));

        // I9: strip key fragments from everything the member typed or shared, before main adds its own fields.
        const { reply_key_b64: _rk, channel_inbox: _ci, ...rest } = plainIn;
        void _rk; void _ci;
        const { value: stripped, removed } = stripKeyFragments(rest);
        const replyKey = newReplyKeyB64();
        const plain: Record<string, unknown> = { ...stripped, reply_key_b64: replyKey };
        if (req.inbox) {
            const K = this.deps.getChannelKey(ctx.channel_id, req.inbox.epoch);
            if (!K) throw new AppCryptoError('CONTEXT_MISMATCH', 'no channel key held for the invoking channel epoch');
            plain.channel_inbox = makeInboxKey(K, ctx.channel_id, req.inbox.scope, req.inbox.epoch);
        }

        const seed = this.identitySeed();
        try {
            const sender = { user_id: req.user_id, device_id: req.device_id, identitySeed: seed };
            const toBot = sealToBotDevices({ plain, ctx, devices: req.bot_devices, appRootPub_b64: root, sender });
            const me = normId(req.device_id, 'device_id');
            const self_fanout: SealedSelf[] = [];
            const self_skipped: string[] = [];
            for (const d of req.own_devices) {
                if (!d || typeof d.device_id !== 'string' || d.device_id.toLowerCase() === me) continue;
                try {
                    self_fanout.push(sealToSelf({ plain, ctx, device: d, sender, binding: toBot.binding }));
                } catch (e) {
                    if (e instanceof AppCryptoError) { self_skipped.push(d.device_id); continue; }
                    throw e;
                }
            }
            this.prune();
            this.pendingReplyKeys.set(toBot.binding.jti, { appId, key: replyKey, until: this.now() + REPLY_KEY_TTL_MS });
            return { sealed: toBot.sealed, skipped: toBot.skipped, self_fanout, self_skipped, stripped: removed, pending_id: toBot.binding.jti };
        } finally {
            seed.fill(0);
        }
    }

    // ── Voice send key (spec section 20, speak-only voice bots) ──────────

    /**
     * Seal a bot's VOICE SEND KEY for a Calls-channel call (the narrow I1 exception, spec 20.6). The renderer names
     * the channel, epoch and bot; it hands in NO key. Main reads its own channel key K for that epoch, derives the
     * room key G and from it B = HKDF(G, "cipherline/voice-bot-send/v1/ch:<channel>/<epoch>/<bot>"), and seals only
     * B, only as a `voice_send_key`, only to devices certified by the app root this device pinned. G and B never
     * cross the bridge; only the public key check does.
     */
    sealVoiceKey(req: { application_id: string; guild_id: string; channel_id: string; epoch: number; bot_user_id: string; bot_devices: BotDeviceBundle[]; user_id: string; device_id: string }): { sealed: SealedToBot[]; skipped: string[]; key_check_b64: string; epoch: number } {
        this.gate();
        const r = asObject(req, 'request');
        const appId = normId(r.application_id as string, 'application_id');
        const channelId = normId(r.channel_id as string, 'channel_id');
        const epoch = r.epoch as number;
        if (!Array.isArray(req.bot_devices)) throw new AppCryptoError('MALFORMED', 'bot_devices must be an array');
        const root = this.pinnedRoot(appId);
        this.noteAppDevices(req.bot_devices.map((d) => d?.device_id));
        const K = this.deps.getChannelKey(channelId, epoch);
        if (!K) throw new AppCryptoError('CONTEXT_MISMATCH', 'no channel key held for that epoch');
        const G = deriveCallsRoomKey(K, channelId, epoch);
        const seed = this.identitySeed();
        try {
            const out = sealVoiceSendKey({
                roomKey: G, channelId, epoch, botUserId: r.bot_user_id as string,
                ctx: { application_id: appId, guild_id: normId(r.guild_id as string, 'guild_id'), channel_id: channelId },
                devices: req.bot_devices, appRootPub_b64: root,
                sender: { user_id: req.user_id, device_id: req.device_id, identitySeed: seed },
            });
            return { ...out, epoch };
        } finally {
            G.fill(0);
            seed.fill(0);
        }
    }

    /** POST /v1/interactions answered with the interaction id: the reply key now belongs to it. */
    bindInteraction(pendingId: string, interactionId: string): void {
        this.gate();
        const p = this.pendingReplyKeys.get(pendingId);
        if (!p) throw new AppCryptoError('CONTEXT_MISMATCH', 'unknown or expired invocation');
        this.pendingReplyKeys.delete(pendingId);
        const id = normId(interactionId, 'interaction_id');
        if (this.replyKeys.has(id)) throw new AppCryptoError('CONTEXT_MISMATCH', 'interaction id already bound');
        this.replyKeys.set(id, { appId: p.appId, key: p.key, until: this.now() + REPLY_KEY_TTL_MS, lastUpdateIat: -1 });
    }

    /** The sealing failed to send: forget the reply key. */
    discardPending(pendingId: string): void {
        this.pendingReplyKeys.delete(pendingId);
    }

    private spkSecrets(): Buffer[] {
        const active = this.deps.store.get('signed_prekey_active_id');
        const ids = this.deps.store.keysWithPrefix('signed_prekey_priv_')
            .map((k) => /^signed_prekey_priv_(\d+)$/.exec(k)?.[1])
            .filter((v): v is string => v != null)
            .sort((a, b) => (a === active ? -1 : b === active ? 1 : Number(b) - Number(a)));
        const out: Buffer[] = [];
        for (const id of ids) {
            const hex = this.deps.store.get(`signed_prekey_priv_${id}`);
            if (hex && /^[0-9a-f]{64}$/i.test(hex)) out.push(Buffer.from(hex, 'hex'));
        }
        return out;
    }

    /**
     * Open this account's self fan-out copy of an invocation made on another of its devices, so this device can
     * show the ephemeral replies too. `sibling_identity_pub_b64` is the key this device PINNED for that sibling.
     * Returns the invocation without its reply key (kept here).
     */
    openSelfFanout(req: { envelope: SealedSelf; user_id: string; device_id: string; ctx: InvocationContext; sibling_identity_pub_b64: string; interaction_id: string }): { payload: Record<string, unknown> } {
        this.gate();
        const interactionId = normId(req.interaction_id, 'interaction_id');
        const secrets = this.spkSecrets();
        if (!secrets.length) throw new AppCryptoError('MALFORMED', 'no signed prekey held');
        let last: unknown = new AppCryptoError('AUTH_FAILED', 'no signed prekey opens this envelope');
        try {
            for (const s of secrets) {
                try {
                    const r = openFromSelf({ envelope: req.envelope, userId: req.user_id, ctx: req.ctx, me: { device_id: req.device_id, prekeySecret: s }, expectedSenderIdentityPub_b64: req.sibling_identity_pub_b64, nowMs: this.now() });
                    if (!this.selfLedger.checkAndRecord(r.binding.jti, this.now() + INVOCATION_LEDGER_TTL_MS)) throw new AppCryptoError('CONTEXT_MISMATCH', 'self fan-out replayed');
                    const { reply_key_b64, ...payload } = r.payload;
                    if (typeof reply_key_b64 === 'string') {
                        b64decode(reply_key_b64, 32, 'reply_key_b64');
                        const appId = normId(req.ctx.application_id, 'application_id');
                        if (!this.replyKeys.has(interactionId)) {
                            this.prune();
                            this.replyKeys.set(interactionId, { appId, key: reply_key_b64, until: this.now() + REPLY_KEY_TTL_MS, lastUpdateIat: -1 });
                        }
                    }
                    return { payload };
                } catch (e) {
                    last = e;
                    // Only a wrong prekey (AEAD failure) is something another retained prekey could fix.
                    if (!(e instanceof AppCryptoError && e.code === 'AUTH_FAILED')) throw e;
                }
            }
            throw last;
        } finally {
            for (const s of secrets) s.fill(0);
        }
    }

    // ── Replies (bot -> invoker) ─────────────────────────────────────────

    openReply(req: { application_id: string; envelope: SealedReply; interaction_id: string; kind: ReplyKind; bot_devices: BotDeviceBundle[] }): { body: Record<string, unknown>; iat: number } {
        this.gate();
        const interactionId = normId(req.interaction_id, 'interaction_id');
        const appId = normId(req.application_id, 'application_id');
        const k = this.replyKeys.get(interactionId);
        if (!k || k.until <= this.now() || !k.key) throw new AppCryptoError('STALE', 'no reply key for this interaction on this device');
        if (k.appId !== appId) throw new AppCryptoError('CONTEXT_MISMATCH', 'reply names another app than the one invoked');
        const { keys } = this.certifiedKeys(appId, req.bot_devices);
        const r = openReply({ envelope: req.envelope, interaction_id: interactionId, kind: req.kind, reply_key_b64: k.key, botDeviceKeys: keys, nowMs: this.now(), maxAgeMs: DEFAULT_MAX_AGE_MS });
        if (!this.replyLedger.checkAndRecord(`${interactionId}|${r.binding.jti}`, this.now() + INVOCATION_LEDGER_TTL_MS)) {
            throw new AppCryptoError('CONTEXT_MISMATCH', 'reply replayed');
        }
        if (req.kind === 'update') {
            if (r.binding.iat <= k.lastUpdateIat) throw new AppCryptoError('STALE', 'update is not newer than the last one applied');
            k.lastUpdateIat = r.binding.iat;
        }
        return { body: r.body, iat: r.binding.iat };
    }

    // ── Drop box ─────────────────────────────────────────────────────────

    /** What the device that mints an epoch publishes beside key_hash (contract 8.2). */
    makeInboxKey(channelId: string, scope: InboxScope, epoch: number): InboxKey {
        this.gate();
        const K = this.deps.getChannelKey(channelId, epoch);
        if (!K) throw new AppCryptoError('CONTEXT_MISMATCH', 'no channel key held for this epoch');
        return makeInboxKey(K, channelId, scope, epoch);
    }

    /** null when this device holds no key for that epoch (nothing to compare). */
    verifyInboxKey(published: InboxKey): boolean | null {
        this.gate();
        const p = asObject(published, 'published') as unknown as InboxKey;
        if (!isUuid(p.channel_id) || !Number.isSafeInteger(p.epoch) || p.epoch < 0) return false;
        const K = this.deps.getChannelKey(p.channel_id, p.epoch);
        if (!K) return null;
        return verifyInboxKey(K, p);
    }

    // ── Posts (bot / webhook -> channel) ─────────────────────────────────

    openPost(req: {
        /** The row id: a replayed (channel, jti) under another row id is refused. */
        message_id: string;
        envelope: SealedPost;
        channel_id: string;
        expected_scope: InboxScope;
        min_epoch: number;
        declared: Declared | null;
        edit_of: string | null;
        delivered_commitment_b64: string | null;
        /** For an edit: the iat of the version it replaces (it must be later). */
        previous_iat?: number;
        /** kind 'app': the app's device list (checked against the pinned root). */
        bot_devices?: BotDeviceBundle[];
        /** kind 'webhook': the webhook public key this device pinned. */
        webhook_pub_b64?: string;
    }): { body: Record<string, unknown>; franking: string; signer: { kind: string; id: string; device_id?: string }; iat: number; reconciled: ReconciledPost } {
        this.gate();
        const rowId = normId(req.message_id, 'message_id');
        const env = asObject(req.envelope, 'envelope') as unknown as SealedPost;
        const signer = asObject(env.signer, 'signer');
        let signerPub: string | undefined;
        if (signer.kind === 'app') {
            const { keys } = this.certifiedKeys(signer.id as string, req.bot_devices ?? []);
            signerPub = typeof signer.device_id === 'string' ? keys[signer.device_id.toLowerCase()] : undefined;
            if (!signerPub) throw new AppCryptoError('BAD_SIGNATURE', 'post from a device the pinned root key does not certify');
        } else if (signer.kind === 'webhook') {
            signerPub = req.webhook_pub_b64;
            if (typeof signerPub !== 'string') throw new AppCryptoError('BAD_SIGNATURE', 'no pinned webhook key');
        } else {
            throw new AppCryptoError('MALFORMED', 'signer.kind');
        }
        if (!Number.isSafeInteger(env.epoch) || env.epoch < 0) throw new AppCryptoError('MALFORMED', 'epoch');
        const K = this.deps.getChannelKey(req.channel_id, env.epoch);
        if (!K) throw new AppCryptoError('INBOX_MISMATCH', 'no channel key held for the post epoch');
        const r = openPost({
            envelope: env, channel_id: req.channel_id, expectedScope: req.expected_scope, minEpoch: req.min_epoch, channelKey: K,
            signerPub_b64: signerPub, declared: req.declared, editOf: req.edit_of, delivered_commitment_b64: req.delivered_commitment_b64,
        });
        const ledgerKey = `${normId(req.channel_id, 'channel_id')}|${r.binding.jti}`;
        const seenRow = this.postJtis.get(ledgerKey);
        if (seenRow !== undefined && seenRow !== rowId) throw new AppCryptoError('CONTEXT_MISMATCH', 'post replayed under another message id');
        if (req.edit_of !== null && typeof req.previous_iat === 'number' && r.binding.iat <= req.previous_iat) {
            throw new AppCryptoError('STALE', 'edit is not newer than the version it replaces');
        }
        if (seenRow === undefined) {
            if (this.postJtis.size >= MAX_POST_JTIS) this.postJtis.delete(this.postJtis.keys().next().value!);
            this.postJtis.set(ledgerKey, rowId);
        }
        return { body: r.body, franking: r.franking, signer: r.signer, iat: r.binding.iat, reconciled: reconcileDeclared(r.body, req.declared) };
    }

    // ── Small pure helpers exposed to the renderer ───────────────────────

    rootFingerprint(rootPubB64: string): string {
        this.gate();
        return appRootFingerprint(rootPubB64);
    }

    /** The creator's device makes the Sealed webhook key; only the public half goes to the server. */
    createSealedWebhookKey(): { signing_pub_b64: string; fragment: string } {
        this.gate();
        const k = createSealedWebhookKey();
        k.seed.fill(0);
        return { signing_pub_b64: k.signing_pub_b64, fragment: k.fragment };
    }

    /**
     * Pure text scrubbing with no keys or state, so it is NOT gated on BOTS_ENABLED: the built-in apps bridge strips key
     * fragments from every outbound app message even where the bot platform is off.
     */
    stripKeyFragments(value: unknown): { value: unknown; removed: number } {
        return stripKeyFragments(value);
    }

    private prune(): void {
        const t = this.now();
        for (const [k, v] of this.pendingReplyKeys) if (v.until <= t) this.pendingReplyKeys.delete(k);
        for (const [k, v] of this.replyKeys) if (v.until <= t) this.replyKeys.delete(k);
        while (this.pendingReplyKeys.size >= MAX_REPLY_KEYS) this.pendingReplyKeys.delete(this.pendingReplyKeys.keys().next().value!);
        while (this.replyKeys.size >= MAX_REPLY_KEYS) this.replyKeys.delete(this.replyKeys.keys().next().value!);
    }
}
