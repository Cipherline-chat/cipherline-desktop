/**
 * LiveKit E2EE in per-PERSON key mode, for Calls-channel calls that admit speak-only voice bots (spec 20.1).
 *
 * Today's provider (`RotatingKeyProvider`, `sharedKey: true`) gives the worker ONE key handler for every identity:
 * whoever holds the key decrypts everyone. A bot must never get that key, so calls with bots switch to
 * `sharedKey: false`, where the worker keeps a key handler PER IDENTITY:
 *
 *   - the room key G is installed under every person's identity (and our own), at index 0, exactly the slot and
 *     the overwrite-on-new-epoch behaviour Calls channels already use, so a person on an OLD app (shared mode, G
 *     at index 0) and a person on this app keep hearing each other (phase 0 test, plan section 14 rows 1-2);
 *   - a bot's send key B (derived from G, botVoiceKeys.ts) is installed under `<bot>~bot-voice` ONLY, at the ring
 *     slot `1 + epoch % 15` the bot sends at (bot SDK, V5), and the previous epoch's B stays 60 s for a late bot.
 *
 * So a frame stamped by a bot's identity can only be opened with B (never G), and nothing here ever installs G under
 * a bot identity. Which identities are bots is decided by `isVoiceBotParticipant` (bot-shaped identity AND the
 * API's `cl.app` token attribute); anything else is a person and gets G, the interoperable default.
 *
 * `sharedKey` is read by the worker once, when the Room is built, so the mode is chosen before connecting (the API
 * says `bot_voice: true` on the join) and never switched on a live room. Options mirror `ExternalE2EEKeyProvider`
 * (`ratchetWindowSize: 0`, `failureTolerance: -1`): a failed decrypt never marks a key invalid (plan section 14 note).
 */
import { BaseKeyProvider, KeyProviderEvent, createKeyMaterialFromBuffer } from 'livekit-client';
import { ringIndexForEpoch } from '../e2eeKeyRing';
import { BOT_KEY_GRACE_MS, botUserIdOf, deriveBotSendKey, voiceKeyCheck } from './botVoiceKeys';

type KeyInfo = { key: CryptoKey; participantIdentity?: string; keyIndex?: number };

export interface PerIdentityOptions {
    graceMs?: number;
}

export class PerIdentityKeyProvider extends BaseKeyProvider {
    /** identity -> keyIndex -> installed key */
    private readonly installed = new Map<string, Map<number, KeyInfo>>();
    private readonly people = new Set<string>();
    private readonly bots = new Set<string>(); // voice identities
    private room: { raw: ArrayBuffer; epoch: number | null } | null = null;
    private readonly checks = new Map<string, string>(); // `${botUserId}|${epoch}` -> key check
    private readonly timers = new Set<ReturnType<typeof setTimeout>>();
    private chain: Promise<unknown> = Promise.resolve();
    private readonly graceMs: number;
    private disposed = false;

    readonly localIdentity: string;
    readonly channelId: string;

    constructor(localIdentity: string, channelId: string, opts: PerIdentityOptions = {}) {
        super({ sharedKey: false, ratchetWindowSize: 0, failureTolerance: -1 });
        this.localIdentity = localIdentity;
        this.channelId = channelId;
        if (!localIdentity) throw new Error('per-person key mode needs the local identity before connecting');
        this.graceMs = opts.graceMs ?? BOT_KEY_GRACE_MS;
        this.people.add(localIdentity);
    }

    // ── What LiveKit's E2EE manager reads ───────────────────────────────────
    override getKeys(): KeyInfo[] {
        const out: KeyInfo[] = [];
        for (const m of this.installed.values()) for (const k of m.values()) out.push(k);
        return out;
    }
    override getLatestManuallySetKeyIndex(): number { return 0; }

    // ── Observability ───────────────────────────────────────────────────────
    get currentEpoch(): number | null { return this.room?.epoch ?? null; }
    /** The public check value of a bot's key for an epoch, once derived (compared with the bot's ACK). */
    keyCheckFor(botUserId: string, epoch: number): string | null { return this.checks.get(`${botUserId.toLowerCase()}|${epoch}`) ?? null; }
    /** identity -> installed key indices (tests and diagnostics; no key material). */
    snapshot(): Record<string, number[]> {
        const o: Record<string, number[]> = {};
        for (const [id, m] of this.installed) o[id] = [...m.keys()].sort((a, b) => a - b);
        return o;
    }
    isBot(identity: string): boolean { return this.bots.has(identity); }

    // ── Room key ────────────────────────────────────────────────────────────
    /** Epoch-less install (a key that arrived without an epoch): people only; no bot key can be derived. */
    async setKey(raw: ArrayBuffer): Promise<void> {
        await this.enqueue(() => this.applyRoomKey(raw, null));
    }

    /** The room key of `epoch` (`installE2EEKey` calls this when the Calls-channel epoch is known). */
    installKeyAtEpoch(raw: ArrayBuffer, epoch: number): Promise<void> {
        return this.enqueue(() => this.applyRoomKey(raw, epoch));
    }

    private enqueue(fn: () => Promise<void>): Promise<void> {
        const run = this.chain.then(fn);
        this.chain = run.catch(() => {});
        return run;
    }

    private async applyRoomKey(raw: ArrayBuffer, epoch: number | null) {
        if (this.disposed) return;
        if (raw.byteLength !== 32) throw new Error('room key must be 32 bytes');
        const prev = this.room;
        if (epoch !== null && prev?.epoch != null && epoch <= prev.epoch) return; // duplicate / stale
        this.room = { raw: raw.slice(0), epoch };
        for (const id of this.people) await this.write(id, 0, this.room.raw, id === this.localIdentity);
        for (const id of this.bots) await this.installBot(id, prev?.epoch ?? null);
    }

    // ── Roster ──────────────────────────────────────────────────────────────
    /** A person (or a helper of one) is in the room: give them G. */
    async addPerson(identity: string): Promise<void> {
        if (!identity || this.people.has(identity) || this.bots.has(identity)) return;
        this.people.add(identity);
        if (this.room) await this.enqueue(() => this.write(identity, 0, this.room!.raw, false));
    }

    /** A voice bot (already classified by `isVoiceBotParticipant`) is in the room: give it B, never G. */
    async addBot(identity: string): Promise<void> {
        if (!botUserIdOf(identity) || this.bots.has(identity)) return;
        if (this.people.has(identity)) { this.people.delete(identity); await this.enqueue(() => this.wipeAll(identity)); }
        this.bots.add(identity);
        if (this.room?.epoch != null) await this.enqueue(() => this.installBot(identity, null));
    }

    /** Someone left: overwrite every key installed under them with random bytes (the worker has no "delete"). */
    async remove(identity: string): Promise<void> {
        if (identity === this.localIdentity) return;
        const known = this.people.delete(identity) || this.bots.delete(identity);
        if (known || this.installed.has(identity)) await this.enqueue(() => this.wipeAll(identity));
    }

    private async installBot(identity: string, prevEpoch: number | null) {
        const room = this.room;
        const bot = botUserIdOf(identity);
        if (!room || room.epoch == null || !bot || !this.bots.has(identity)) return;
        const epoch = room.epoch;
        const B = await deriveBotSendKey(room.raw, this.channelId, epoch, bot);
        this.checks.set(`${bot}|${epoch}`, await voiceKeyCheck(B));
        const index = ringIndexForEpoch(epoch);
        await this.write(identity, index, B, false);
        new Uint8Array(B).fill(0);
        if (prevEpoch != null) {
            const old = ringIndexForEpoch(prevEpoch);
            if (old !== index) this.later(() => this.enqueue(async () => {
                // Only if no newer key has landed on that slot since (15 rotations later it is reused).
                if (this.room?.epoch != null && ringIndexForEpoch(this.room.epoch) !== old) await this.wipe(identity, old);
                this.checks.delete(`${bot}|${prevEpoch}`);
            }));
        }
    }

    private later(fn: () => unknown) {
        const t = setTimeout(() => { this.timers.delete(t); void fn(); }, this.graceMs);
        this.timers.add(t);
    }

    private async write(identity: string, index: number, raw: ArrayBuffer, makeCurrent: boolean) {
        const key = await createKeyMaterialFromBuffer(raw.slice(0));
        const info: KeyInfo = { key, participantIdentity: identity, keyIndex: index };
        let m = this.installed.get(identity);
        if (!m) { m = new Map(); this.installed.set(identity, m); }
        m.set(index, info);
        // Straight to the manager's SetKey listener (as RotatingKeyProvider does), so `updateCurrentKeyIndex` is
        // ours: only our own identity's index 0 is a SENDING key.
        this.emit(KeyProviderEvent.SetKey, info, makeCurrent);
    }

    private async wipe(identity: string, index: number) {
        const junk = new Uint8Array(32);
        crypto.getRandomValues(junk);
        const key = await createKeyMaterialFromBuffer(junk.buffer as ArrayBuffer);
        this.installed.get(identity)?.delete(index);
        if (this.installed.get(identity)?.size === 0) this.installed.delete(identity);
        this.emit(KeyProviderEvent.SetKey, { key, participantIdentity: identity, keyIndex: index } satisfies KeyInfo, false);
    }

    private async wipeAll(identity: string) {
        for (const idx of [...(this.installed.get(identity)?.keys() ?? [])]) await this.wipe(identity, idx);
    }

    dispose() {
        this.disposed = true;
        for (const t of this.timers) clearTimeout(t);
        this.timers.clear();
        if (this.room) new Uint8Array(this.room.raw).fill(0);
        this.room = null;
        this.checks.clear();
    }
}
