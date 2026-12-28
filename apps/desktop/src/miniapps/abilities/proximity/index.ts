/**
 * The `proximity` ability on this host (contract §39): how loud I hear the people in my call, on my device only.
 *
 * Before my own yes the app is told nothing: not that I am in a call. After it, the ids of those who said yes themselves
 * and are members of the app's server, and a number for everybody else. A call of another server is "not in a call". It
 * hears nothing and learns nothing about who talks or what volume I set.
 */
import { Miniapps } from '@cipherline/shared';
import { t } from '../../../i18n';
import { TokenBucket } from '../../bridge/limits';
import { MiniappError } from '../../contract';
import { mentionsLinks } from '../../mentions/host';
import { miniappsApi } from '../../api';
import { toAppUserIds } from '../../runtime/records';
import { grants } from '../grants';
import { askMember } from '../status/ask';
import type { AbilityDeps, DesktopAbility } from '../types';
import { ABILITY_WORDS_VERSION } from '../words';
import { proximity } from './controller';

/** `unchecked`: the server could not be asked who agreed, so nobody is named (not the same as nobody agreeing). */
export interface CallPeople { in_call: boolean; on: boolean; ids: string[]; others: number; unchecked?: boolean }

grants.onTaken((installId, what) => {
    if (what !== 'call.proximity') return;
    proximity.releaseInstall(installId, 'gone');
    proximity.poke();
});

const frames = new WeakMap<object, () => void>();
const WHAT = 'call.proximity';
/** So that the question about switching apps is asked every time, not remembered as answered. */
let switches = 0;

/** Raised per install when the server says somebody's yes changed. */
const changed = new Map<string, number>();
/** How long an answer about who agreed is used without asking again. */
const AGREED_MS = 30_000;
const ASK_MAX = 100;
/** After a failed question about who agreed: ask once more this much later. */
const RETRY_MS = 10_000;
const NOTHING: CallPeople = { in_call: false, on: false, ids: [], others: 0 };

/** The call, if this app may hear of it at all: my own yes first, and never another server's. */
function callFor(deps: AbilityDeps) {
    const call = proximity.call();
    if (!grants.has(deps.view.installId, WHAT) || !call || call.oneToOne) return null;
    return call.serverId === undefined || call.serverId === deps.view.serverId ? call : null;
}

/** What one frame knows about the people of the call. */
function peopleOf(deps: AbilityDeps) {
    const id = deps.view.installId;
    let key: string | null = null;
    const looked = new Set<string>();
    const ids = new Map<string, string>();
    let agreed: { of: string; at: number; gen: number; users: Set<string> } | null = null;
    let queue: Promise<unknown> = Promise.resolve();
    let retry: ReturnType<typeof setTimeout> | null = null;
    const forget = () => { key = null; looked.clear(); ids.clear(); agreed = null; };
    /** Null: it could not be asked. */
    const whoAgreed = async (people: string[], room: string): Promise<Set<string> | null> => {
        const of = `${room}:${people.join()}`;
        const gen = changed.get(id) ?? 0;
        if (agreed && agreed.of === of && agreed.gen === gen && Date.now() - agreed.at < AGREED_MS) return agreed.users;
        const users = new Set<string>();
        try {
            for (let i = 0; i < people.length; i += ASK_MAX) {
                for (const u of (await miniappsApi.proximityAgreed(deps.token, id, people.slice(i, i + ASK_MAX), ABILITY_WORDS_VERSION, room)).user_ids) users.add(u);
            }
        } catch (e) {
            // Taken back somewhere else: this device forgets its yes too. Anything else: nobody is named this time.
            const code = (e as { code?: string }).code;
            agreed = null;
            if (code === 'MINIAPP_PROXIMITY_NOT_AGREED') { grants.take(id, WHAT); return new Set(); }
            console.error(`[apps] proximity: could not check who agreed (${code ?? 'ERROR'})`);
            retry ??= setTimeout(() => { retry = null; if (callFor(deps)) proximity.poke(); }, RETRY_MS);
            return null;
        }
        agreed = { of, at: Date.now(), gen, users };
        return users;
    };
    const read = async (): Promise<CallPeople> => {
        const call = callFor(deps);
        if (!call) { forget(); proximity.knows(deps.owner, new Map()); return NOTHING; }
        if (key !== call.key) { forget(); key = call.key; }
        const fresh = call.people.filter((u) => !looked.has(u));
        if (fresh.length) {
            const found = await toAppUserIds(deps.token, id, fresh);
            for (const u of fresh) { looked.add(u); const a = found.get(u); if (a) ids.set(a, u); }
        }
        const members = new Set(ids.values());
        const mates = call.people.filter((u) => members.has(u));
        // Alone, or with nobody who could have agreed: nothing to ask.
        const answer = mates.length ? await whoAgreed(mates, call.key) : new Set<string>();
        const yes = answer ?? new Set<string>();
        // The call, or the yes, may have gone while we asked.
        const now = callFor(deps);
        if (!now || now.key !== call.key) { proximity.knows(deps.owner, new Map()); return NOTHING; }
        const here = new Set(now.people);
        const named = new Map([...ids].filter(([, u]) => here.has(u) && yes.has(u)).slice(0, Miniapps.ProximityLimits.PROXIMITY_PEOPLE_MAX));
        // For the member's own screen only: members of this server in the call who have not pressed "Turn on".
        proximity.knows(deps.owner, named, answer ? mates.filter((u) => here.has(u) && !yes.has(u)).length : null);
        return { in_call: true, on: proximity.on(deps.owner), ids: [...named.keys()], others: now.people.length - named.size, ...(answer ? {} : { unchecked: true }) };
    };
    // One at a time, so that a slow lookup cannot answer after a newer one.
    return (): Promise<CallPeople> => {
        const next = queue.then(read, read);
        queue = next.catch(() => undefined);
        return next;
    };
}

/** The body of "Let {app} change how loud you hear people?". `website`: a connected app, whose website sees what it shows. */
export const proximityQuestion = (app: string, website: boolean): string => [
    t('While it is on, {app} turns people in your call down, on this device only. It hears nothing and can\'t make anybody louder than you set.', { app }),
    t('{app} then knows when you are in a call, and who of the people who also agreed is with you.', { app }),
    website
        ? t('{app} can show its players, and its website, who is in the call with whom.', { app })
        : t('{app} can show its players who is in the call with whom.', { app }),
    t('This is for comfort, not secrecy: the sound still reaches your device.'),
].join(' ');

export const proximityAbility: DesktopAbility = {
    name: 'proximity',
    methods: Object.keys(Miniapps.proximityContract.methods),
    features: (deps) => (deps.me.capabilities?.includes('call.proximity') && deps.surface !== 'settings' ? ['call.proximity'] : []),
    handlers(deps) {
        const people = peopleOf(deps);
        const rate = Miniapps.ProximityLimits.PROXIMITY_SETS_PER_SECOND;
        // Ten a second, with room for two that arrive together.
        const bucket = new TokenBucket(rate, rate + 2, Date.now());
        let told = JSON.stringify(NOTHING);
        const tell = () => {
            void people().then((p) => {
                const s = JSON.stringify(p);
                if (s === told) return;
                told = s;
                deps.emit('call.people', p);
            }).catch(() => { /* the next change asks again */ });
        };
        /** Nothing about the call is looked up, and no event is sent, until the app has asked once. */
        const watch = () => {
            if (frames.has(deps.owner)) return;
            frames.set(deps.owner, proximity.subscribe(tell));
        };
        const app = () => deps.manifest.name;
        const answered = async () => { const p = await people(); told = JSON.stringify(p); return p; };
        return {
            'call.people': async () => { watch(); return answered(); },
            'call.proximity.start': async () => {
                if (deps.surface === 'settings') throw new MiniappError('MINIAPP_UNSUPPORTED', 'not from the settings page', 'not_here');
                watch();
                const id = deps.view.installId;
                // Asked before anything is said about a call: "not in a call" is already an answer about one.
                if (!grants.has(id, WHAT)) {
                    const ok = await askMember({
                        key: `${id}:${WHAT}`, appId: deps.view.appId, app: app(),
                        title: t('Let {app} change how loud you hear people?', { app: app() }),
                        body: proximityQuestion(app(), (deps.me.trust?.kind ?? deps.manifest.kind) === 'connected'
                            && !!(deps.me.trust?.approved_domains?.length || deps.manifest.domains?.length)),
                        yes: t('Turn on'),
                    });
                    if (!ok) return { on: false };
                    try { await miniappsApi.giveMemberYes(deps.token, id, WHAT, { words: ABILITY_WORDS_VERSION, hidden: false, gives: 0 }); }
                    catch { throw new MiniappError('MINIAPP_OFFLINE', 'your answer could not be saved'); }
                    grants.give(id, WHAT, { app: app(), server: mentionsLinks()?.findApp?.(id)?.serverName ?? '' });
                    proximity.poke();
                }
                if (!callFor(deps)) throw new MiniappError('MINIAPP_NOT_IN_CALL', 'not in a group, huddle or channel call');
                const held = proximity.holder();
                if (held && held.owner !== deps.owner) {
                    const ok = await askMember({
                        key: `${id}:${WHAT}:switch:${held.installId}:${++switches}`, appId: deps.view.appId, app: app(),
                        title: t('Use {app} for proximity instead?', { app: app() }),
                        body: t('{other} is changing how loud you hear people now. Only one app can at a time.', { other: held.app }),
                        yes: t('Switch'),
                    });
                    if (!ok) return { on: false };
                }
                // The call may have ended while the question was open.
                if (!callFor(deps)) return { on: false };
                proximity.start({ owner: deps.owner, installId: id, serverId: deps.view.serverId, appId: deps.view.appId, app: app() });
                await people(); // so that `set` can be applied at once
                return { on: proximity.on(deps.owner) };
            },
            'call.proximity.stop': () => { proximity.release('app', deps.owner); return {}; },
            'call.proximity.set': (p) => {
                const { v, pan } = p as { v: Record<string, number>; pan?: Record<string, number> };
                if (!bucket.take(Date.now())) throw new MiniappError('MINIAPP_RATE_LIMITED', 'more than 10 updates a second');
                return { applied: proximity.set(deps.owner, v, pan) };
            },
        };
    },
    // Somebody's yes changed: ask who agreed again.
    onPush: async (push) => {
        changed.set(push.install_id, (changed.get(push.install_id) ?? 0) + 1);
        proximity.poke();
        return [];
    },
    dispose: (owner) => {
        frames.get(owner)?.();
        frames.delete(owner);
        proximity.release('gone', owner);
    },
};
