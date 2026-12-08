import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import * as copy from './copy';
import { formatWhen } from './formatUntil';
import type { ModNotice } from './memberState';

const NOW = new Date(2026, 10, 27, 15, 1).getTime();
const FUTURE = NOW + 38 * 60_000;
const DAY = 86_400_000;

/** Every sentence the member experience can produce, from sample inputs. */
function everySentence(): string[] {
    const out: string[] = [];
    const push = (v: unknown): void => {
        if (typeof v === 'string') out.push(v);
        else if (Array.isArray(v)) v.forEach(push);
        else if (v && typeof v === 'object') Object.values(v).forEach(push);
    };
    for (const [k, v] of Object.entries(copy)) {
        if (k === 'BANNED_WORDS') continue;
        if (typeof v === 'string') push(v);
    }
    const S = 'Game night';
    push([
        copy.timeoutNoticeTitle(FUTURE, NOW), copy.timeoutEndBody(S, NOW, NOW), copy.announceStart(S, FUTURE, NOW), copy.announceEnd('general'), copy.announceEnd(null),
        copy.reactionsBackAt(FUTURE, NOW), copy.replyBackAt(FUTURE, NOW), copy.reactAria(FUTURE, NOW), copy.replyAria(FUTURE, NOW),
        copy.holdNoticeTitle(S), copy.quarantineLead(FUTURE, NOW), copy.quarantineLead(null, NOW),
        copy.warnTitle(S), copy.warnLadderLine(2, { remaining: 1, action: 'timeout', count: 3, withinDays: 30 }), copy.warnLadderLine(1, { remaining: 2, action: 'ban', count: 3, withinDays: 14 }),
        copy.warnLadderLine(1, null), copy.warnExpiresLine(FUTURE, 57), copy.warnExpiresLine(null, null),
        copy.removedTitle(S), copy.bannedTitle(S, null, NOW), copy.bannedTitle(S, NOW + 7 * DAY, NOW), copy.bannedLead(null, NOW, true), copy.bannedLead(null, NOW, false), copy.bannedLead(NOW + 7 * DAY, NOW, true),
        copy.NO_APPEALS_FOOT(S),
        copy.joinBanned(S, null, NOW), copy.joinBanned(S, NOW + 7 * DAY, NOW), copy.joinTooNew(S, NOW + 6 * DAY, NOW), copy.joinEmail(S), copy.joinWelcome(S),
        copy.waitingLead(S), copy.waitingStatus('2 min ago'), copy.deniedTitle(S), copy.deniedFoot(NOW, NOW), copy.deniedFoot(null, NOW),
        copy.joinRecentlyDeclined(S, NOW + DAY, NOW), copy.joinRecentlyDeclined(S, null, NOW), copy.joinRefused(S), copy.joinPaused(S), copy.joinFull(S),
        copy.invitesPausedBody(S, FUTURE, NOW), copy.invitesPausedBody(S, null, NOW), copy.invitesModsBody(S),
        copy.lockdownBanner(S), copy.lockdownEnds(FUTURE, NOW), copy.lockdownEnds(null, NOW), copy.rulesGateTitle(S, true), copy.rulesGateTitle(S, false), copy.rulesGateLead(true), copy.rulesGateLead(false),
        copy.updateLead('general'), copy.slowmodeHint('general', '12 s'), copy.pausedTitle('general'), copy.pausedLead(FUTURE, NOW, 'Cooling down'), copy.pausedLead(null, NOW, null),
        copy.lockdownChatTitle(S), copy.lockdownChatLead(FUTURE, NOW), copy.lockdownChatLead(null, NOW),
        copy.rateLimited('8 s'),
        copy.friendPauseNewcomer('Kenji', NOW + 2 * DAY, 3, S, NOW), copy.friendPauseNewcomer('Kenji', NOW + 2 * DAY, null, null, NOW), copy.friendPauseLockdown(S, FUTURE, NOW), copy.friendPauseLockdown(null, null, NOW),
        copy.removedMany(3, 'general', NOW, NOW),
    ]);
    for (const kind of ['kick', 'ban', 'warn', 'timeout', 'hold', 'unban'] as const) {
        for (const withReason of [true, false]) {
            const n: ModNotice = { id: 'i', serverId: 's', serverName: S, kind, reasonPublic: withReason ? 'Invite links' : null, expiresAt: kind === 'ban' ? NOW + 7 * DAY : FUTURE, caseNumber: 61, appealable: false, createdAt: NOW };
            push(copy.noticeRow(n, NOW));
        }
    }
    return out;
}

describe('member-facing copy: the words we never use', () => {
    const all = everySentence();
    it('covers a real number of sentences (the scan is not vacuous)', () => { expect(all.length).toBeGreaterThan(80); });
    it.each(copy.BANNED_WORDS)('never says "%s"', (w) => {
        expect(all.filter(s => s.toLowerCase().includes(w))).toEqual([]);
    });
    it('has no exclamation mark except good news (joining a server)', () => {
        const bangs = all.filter(s => s.includes('!'));
        expect(bangs).toEqual([copy.joinWelcome('Game night')]);
    });
    it('never names a moderator: the actor is "the moderators" / "this server", plural and institutional', () => {
        for (const s of all) expect(s).not.toMatch(/\bmoderator [A-Z][a-z]+\b|\bby [A-Z][a-z]+ \(mod\)|\bmod [A-Z][a-z]+\b/);
    });
    it('never says "No reason given" in a timeout (only kick / ban state it, once)', () => {
        for (const s of [copy.TIMEOUT_TITLE, copy.TIMEOUT_LEAD, copy.TIMEOUT_NOTICE_BODY, copy.HOLD_LEAD, copy.HOLD_NOTICE_BODY]) expect(s).not.toMatch(/no reason/i);
    });
    it('a hold names no reason, no duration and no particular channel', () => {
        for (const s of [copy.HOLD_TITLE, copy.HOLD_LEAD, copy.holdNoticeTitle('Game night'), copy.HOLD_NOTICE_BODY]) {
            expect(s).not.toMatch(/trap|honeypot|#\w|\d+\s?(days?|h|min)/i);
        }
    });
    it('a refused join never says which check failed', () => {
        const s = copy.joinRefused('Game night').body;
        expect(s).toMatch(/keep the details private/);
        expect(s).not.toMatch(/email|age|account is \d|verified|puzzle/i);
    });
    it('leads with what still works', () => {
        expect(copy.TIMEOUT_LEAD).toMatch(/still read, listen and delete your own messages/);
        expect(copy.HOLD_LEAD).toMatch(/read everything/);
        expect(copy.updateLead('general')).toMatch(/Reading, and every other channel, work as usual/);
    });
    it('ladder heads-up reads naturally', () => {
        expect(copy.warnLadderLine(2, { remaining: 1, action: 'timeout', count: 3, withinDays: 30 })).toBe('This is your **2nd warning** in 30 days. **One more means** a timeout.');
        expect(copy.warnLadderLine(1, { remaining: 2, action: 'ban', count: 3, withinDays: 14 })).toContain('**2 more mean** a ban');
        expect(copy.warnLadderLine(1, null)).toBe('This is your **1st warning**.');
        // an automation that acts at the next count: no "in N days" (it counts all open warnings), and a conditional one says "could"
        expect(copy.warnLadderLine(2, { remaining: 1, action: 'kick', count: 3, withinDays: 0 })).toBe('This is your **2nd warning**. **One more means** being removed from the server.');
        expect(copy.warnLadderLine(1, { remaining: 1, action: 'other', count: 2, withinDays: 0 })).toBe('This is your **1st warning**. **One more** could mean an automatic action.');
        expect(copy.ordinal(1)).toBe('1st'); expect(copy.ordinal(3)).toBe('3rd'); expect(copy.ordinal(5)).toBe('5th');
    });
    it('a kick or ban with no reason says so once, in the Home row too', () => {
        const n: ModNotice = { id: 'i', serverId: 's', serverName: 'Retro Dungeon', kind: 'kick', reasonPublic: null, expiresAt: null, caseNumber: null, appealable: false, createdAt: NOW };
        expect(copy.noticeRow(n, NOW).sub).toMatch(/No reason was given/);
        expect(copy.noticeRow({ ...n, kind: 'timeout' }, NOW).sub).not.toMatch(/no reason/i);
    });
    it('durations in words', () => {
        expect(copy.durationWords(7 * DAY)).toBe('7 days');
        expect(copy.durationWords(6 * DAY + 23 * 3_600_000)).toBe('7 days');
        expect(copy.durationWords(3 * 3_600_000)).toBe('3 hours');
        expect(copy.durationWords(60_000)).toBe('1 hour');
    });
});

describe('the ModState components use the same words and tone rules', () => {
    const dir = join(__dirname, '..', '..', 'components', 'modstate');
    const files = readdirSync(dir).filter(f => f.endsWith('.tsx')).map(f => [f, readFileSync(join(dir, f), 'utf8')] as const);
    it('there are component files to scan', () => { expect(files.length).toBeGreaterThanOrEqual(3); });
    it.each(copy.BANNED_WORDS)('no component says "%s" in user-visible text', (w) => {
        for (const [f, src] of files) {
            const visible = src.split('\n').filter(l => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'));
            const hits = visible.filter(l => new RegExp(w, 'i').test(l) && /[>'"`]/.test(l));
            expect({ f, hits }).toEqual({ f, hits: [] });
        }
    });
    it('no component uses the Flash (red) tone for a member', () => {
        for (const [, src] of files) expect(src).not.toMatch(/cl-flash|text-red|bg-red|border-red|--cl-flash/);
    });
    it('the stylesheet never references Flash either, except the ONE lockdown tone (owner 2026-12-01: "the whole server turns red")', () => {
        const css = readFileSync(join(__dirname, '..', '..', 'styles', 'modstate.css'), 'utf8');
        // Strip the comment that documents the exception and the one rule that implements it; nothing else may use Flash.
        const rest = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\.ms\[data-tone='lockdown'\][^}]*\}/, '');
        expect(css).toMatch(/\.ms\[data-tone='lockdown'\] \{ --t: var\(--cl-flash\)/);
        expect(rest).not.toMatch(/flash|#[Ff][0-9a-fA-F]{2}[0-4][0-9a-fA-F]{3}\b/);
    });
});

describe('the pause bar names what paused the channel', () => {
    it('moderator, automation, or nobody in particular when the server did not say', () => {
        expect(copy.pausedLead(null, NOW, null, 'moderator')).toMatch(/^Moderators paused posting here/);
        expect(copy.pausedLead(null, NOW, null, 'automation')).toMatch(/^An automation paused posting here/);
        const unknown = copy.pausedLead(null, NOW, null);
        expect(unknown).toMatch(/^Posting is paused here/);
        expect(unknown).not.toMatch(/Moderators/);
    });
    it('a lockdown pause says every channel is paused, never that other channels are open', () => {
        expect(copy.lockdownChatLead(FUTURE, NOW)).toMatch(/^Posting is paused in every channel until /);
        expect(copy.lockdownChatLead(null, NOW)).toContain('until the moderators end it');
        expect(copy.lockdownChatLead(FUTURE, NOW)).not.toMatch(/other channels/i);
    });
    it('keeps the note and the end time', () => {
        expect(copy.pausedLead(null, NOW, 'Cooling down', 'automation')).toContain('until it is reopened');
        expect(copy.pausedLead(null, NOW, 'Cooling down', 'automation')).toContain('“Cooling down”');
    });
});

describe('turned down: "ask again" says what the server enforces (audit 2026-12-07)', () => {
    it('counts 24 hours from the decision, as the API does, and names that moment', () => {
        const decided = NOW - 3 * 3_600_000;
        expect(copy.deniedFoot(decided, NOW)).toBe(`You can ask again with an invite after ${formatWhen(decided + 24 * 3_600_000, NOW)}.`);
        // The refusal the API sends carries retry_at = decided_at + 24 h: both screens name the same moment.
        expect(copy.joinRecentlyDeclined('x', decided + 24 * 3_600_000, NOW).body).toContain(copy.deniedFoot(decided, NOW));
    });
    it('without a decision time it states the rule, never a guessed time', () => {
        expect(copy.deniedFoot(null, NOW)).toBe('You can ask again with an invite 24 hours after it was turned down.');
        expect(copy.deniedFoot(undefined, NOW)).toBe('You can ask again with an invite 24 hours after it was turned down.');
    });
    it('is never red-worded: no "declined", "rejected" or "denied" in what the person reads', () => {
        for (const s of [copy.deniedTitle('Game night'), copy.DENIED_LEAD, copy.deniedFoot(NOW, NOW), copy.joinRecentlyDeclined('Game night', NOW + DAY, NOW).body]) {
            expect(s).not.toMatch(/declin|reject|denied/i);
        }
    });
});

