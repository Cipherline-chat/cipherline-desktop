/**
 * Who hands a voice bot its send key, and when (spec 20.4, plan 4.3 step 3). Pure: timers and the send are injected.
 *
 * The people in the call who advertise `cl.bvh` are ordered by user id. When a bot needs the key for the current
 * epoch (it joined, it asked with `key_request`, or the epoch moved), the first sends at once, the second after one
 * step if no ACK for that epoch has arrived, and so on. A member sends at most once per (bot, epoch) unless the bot
 * asks again, and not more often than `resendMinMs` per bot. An ACK whose key check differs from ours is reported
 * (the bot holds a key we did not derive) and does not count.
 */
import { handoffRank } from './botVoiceKeys';

export interface HandoffDeps {
    myUserId: string;
    send(botUserId: string, appId: string, epoch: number): Promise<void>;
    /** Our own key check for (bot, epoch), or null if not derived yet. */
    expectedCheck(botUserId: string, epoch: number): string | null;
    onMismatch?(botUserId: string, epoch: number): void;
    stepMs?: number;
    resendMinMs?: number;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (t: unknown) => void;
}

export class BotVoiceHandoff {
    private epoch: number | null = null;
    private candidates: string[] = [];
    private readonly bots = new Map<string, string>(); // bot -> appId
    private readonly acked = new Map<string, number>(); // bot -> highest matching ACKed epoch
    private readonly sent = new Map<string, number>(); // `${bot}|${epoch}` -> time sent
    private readonly timers = new Map<string, unknown>();
    private readonly lastSend = new Map<string, number>();
    private readonly step: number;
    private readonly resendMin: number;
    private readonly now: () => number;
    private readonly setT: (fn: () => void, ms: number) => unknown;
    private readonly clearT: (t: unknown) => void;
    private disposed = false;

    private readonly d: HandoffDeps;

    constructor(d: HandoffDeps) {
        this.d = d;
        this.step = d.stepMs ?? 4000;
        this.resendMin = d.resendMinMs ?? 5000;
        this.now = d.now ?? (() => Date.now());
        this.setT = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
        this.clearT = d.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    }

    /** People (user ids) who may hand off, ourselves included when we may. */
    setCandidates(userIds: string[]) { this.candidates = userIds; }

    setEpoch(epoch: number | null) {
        if (epoch === this.epoch) return;
        this.epoch = epoch;
        for (const bot of this.bots.keys()) this.need(bot, false);
    }

    botPresent(botUserId: string, appId: string) {
        const bot = botUserId.toLowerCase();
        const known = this.bots.has(bot);
        this.bots.set(bot, appId.toLowerCase());
        if (!known) this.need(bot, false);
    }

    botGone(botUserId: string) {
        const bot = botUserId.toLowerCase();
        this.bots.delete(bot);
        this.acked.delete(bot);
        this.cancel(bot);
        for (const k of [...this.sent.keys()]) if (k.startsWith(`${bot}|`)) this.sent.delete(k);
    }

    /** The bot asked (`key_request`). `epoch` is the one it wants, or null for "whatever is current". */
    keyRequest(botUserId: string, appId: string, epoch: number | null) {
        const bot = botUserId.toLowerCase();
        this.bots.set(bot, appId.toLowerCase());
        if (this.epoch === null) return;
        if (epoch !== null && epoch > this.epoch) return; // we don't hold that one yet; we send when we do
        this.need(bot, true);
    }

    keyAck(botUserId: string, epoch: number, checkB64: string) {
        const bot = botUserId.toLowerCase();
        const mine = this.d.expectedCheck(bot, epoch);
        if (mine !== null && mine !== checkB64) {
            this.d.onMismatch?.(bot, epoch);
            // The bot holds a key we did not derive (a modified app handed it one): send ours. The bot swaps only when
            // more members vouch for another key, so every member who disagrees sends (at its own turn, rate limited).
            if (this.epoch !== null && epoch === this.epoch) this.need(bot, true);
            return;
        }
        if (epoch > (this.acked.get(bot) ?? 0)) this.acked.set(bot, epoch);
        if (this.epoch !== null && epoch >= this.epoch) this.cancel(bot);
    }

    private cancel(bot: string) {
        const t = this.timers.get(bot);
        if (t !== undefined) { this.clearT(t); this.timers.delete(bot); }
    }

    private need(bot: string, asked: boolean) {
        if (this.disposed || this.epoch === null) return;
        const epoch = this.epoch;
        if ((this.acked.get(bot) ?? 0) >= epoch && !asked) return;
        const rank = handoffRank(this.d.myUserId, this.candidates);
        if (rank < 0) return;
        const key = `${bot}|${epoch}`;
        if (asked) this.sent.delete(key); // the bot asked again: whoever sent may send again (rate limited below)
        this.cancel(bot);
        const fire = () => {
            this.timers.delete(bot);
            if (this.disposed || this.epoch !== epoch || !this.bots.has(bot)) return;
            if (!asked && (this.acked.get(bot) ?? 0) >= epoch) return;
            if (this.sent.has(key)) return;
            const last = this.lastSend.get(bot) ?? -Infinity;
            if (this.now() - last < this.resendMin) {
                this.timers.set(bot, this.setT(fire, this.resendMin - (this.now() - last)));
                return;
            }
            this.sent.set(key, this.now());
            this.lastSend.set(bot, this.now());
            const appId = this.bots.get(bot)!;
            this.d.send(bot, appId, epoch).catch((e) => {
                // Let the next in line (or a later request) try; this member may lack the permission.
                this.sent.delete(key);
                console.warn('[bot-voice] could not hand the key over', (e as { code?: string })?.code ?? e);
            });
            // Nobody further down the line saw an ACK either: re-check after the whole line has had its turn.
        };
        this.timers.set(bot, this.setT(fire, rank * this.step));
    }

    dispose() {
        this.disposed = true;
        for (const t of this.timers.values()) this.clearT(t);
        this.timers.clear();
    }
}
