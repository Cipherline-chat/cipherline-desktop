/**
 * The `status` ability on this host (contract §38). One yes per app and server; after it the status goes where game activity
 * goes (store.ts) and is cleared when the app closes, is silent for 60 s, loses the ability or the member takes the yes back.
 */
import { Miniapps } from '@cipherline/shared';
import { t } from '../../../i18n';
import { TokenBucket } from '../../bridge/limits';
import { MiniappError } from '../../contract';
import { mentionsLinks } from '../../mentions/host';
import { grants } from '../grants';
import type { AbilityDeps, DesktopAbility } from '../types';
import { askMember, isAsking, wasDeclined } from './ask';
import { roomTarget, sealStatus, type JoinTarget, type StatusBody } from './join';
import { statusLinks } from './links';
import { appStatus, statusAllowed, type AppStatus } from './store';
import { lineProblem } from './text';

export interface StatusParams {
    text: string; detail?: string; since_ms?: number; party?: { size: number; max: number }; join?: { room?: string; link?: string };
}

const owners = new WeakMap<object, { key: string; sealed: string }>();
/** A since far from now says nothing and the server would drop it. */
const SINCE_SKEW_MS = 29 * 24 * 3600_000;

grants.onTaken((installId, what) => { if (what === 'status') appStatus.clearInstall(installId); });

const bad = (m: string) => new MiniappError('MINIAPP_BAD_REQUEST', m);

/** Where Join goes, as the app asked. A link nothing on this computer would open from a status is left out. */
async function targetFor(deps: AbilityDeps, want: StatusParams['join']): Promise<JoinTarget | undefined> {
    if (want?.link !== undefined) return statusLinks().accepts(want.link) ? { link: want.link } : undefined;
    if (want?.room === undefined) return undefined;
    const target = await roomTarget(deps.token, deps.view.installId, want.room).catch(() => null);
    if (!target) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'you are not in that room', 'not_in_room');
    return target;
}

/** The sealed part. The same words and target are sealed once, so a refresh sends nothing new. */
async function sealedFor(deps: AbilityDeps, body: Omit<StatusBody, 'join'>, want: StatusParams['join']): Promise<string | null> {
    const held = owners.get(deps.owner);
    const key = JSON.stringify([body, want ?? null]);
    if (held?.key === key) return held.sealed;
    const target = await targetFor(deps, want);
    // No key on this device: the status still shows, as "In <app>".
    const sealed = await sealStatus(deps.scope(), { ...body, ...(target ? { join: target } : {}) }, deps.newId()).catch(() => null);
    if (sealed) owners.set(deps.owner, { key, sealed });
    return sealed;
}

async function mayShow(deps: AbilityDeps): Promise<'yes' | 'needs_yes' | 'declined'> {
    const id = deps.view.installId;
    if (grants.has(id, 'status')) return 'yes';
    const key = `${id}:status`;
    if (wasDeclined(key)) return 'declined';
    // While the question is open, a second call (an app refreshing its status) waits for the same answer.
    if (!deps.pressed() && !isAsking(key)) return 'needs_yes';
    const app = deps.manifest.name;
    const ok = await askMember({
        key, appId: deps.view.appId, app,
        title: t('Show what you are doing in {app} as your status?', { app }),
        body: t('Who sees this: people who can use {app} in this server see what you are doing. Your friends and people in your other servers see only "In {app}". It follows your activity settings, and nothing shows while you appear offline. You can take this back in Settings, Privacy, Connections.', { app }),
        yes: t('Show my status'),
    });
    if (!ok) return 'declined';
    grants.give(id, 'status', { app, server: mentionsLinks()?.findApp?.(id)?.serverName ?? '' });
    return 'yes';
}

export const statusAbility: DesktopAbility = {
    name: 'status',
    methods: Object.keys(Miniapps.statusContract.methods),
    features: (deps) => (deps.me.capabilities?.includes('status') && deps.surface !== 'settings' ? ['status'] : []),
    handlers(deps) {
        const bucket = new TokenBucket(Miniapps.StatusLimits.STATUS_PER_MINUTE / 60, Miniapps.StatusLimits.STATUS_PER_MINUTE, Date.now());
        /** `clear` and a closed frame win over a `set` that is still waiting. */
        let turn = 0;
        /** The order of the calls, so that an older one that waited never replaces a newer one. A refused one counts for nothing. */
        let sets = 0;
        let applied = 0;
        return {
            'status.set': async (p) => {
                const s = p as unknown as StatusParams;
                if (deps.surface === 'settings') throw new MiniappError('MINIAPP_UNSUPPORTED', 'not from the settings page', 'not_here');
                for (const line of [s.text, s.detail]) {
                    if (line === undefined) continue;
                    const why = lineProblem(line);
                    if (why) throw bad(why);
                }
                if (s.party && s.party.size > s.party.max) throw bad('the party is larger than its size');
                if (!bucket.take(Date.now())) throw new MiniappError('MINIAPP_RATE_LIMITED', 'too many status changes');
                const mine = turn;
                const order = ++sets;
                const yes = await mayShow(deps);
                if (yes !== 'yes') return { shown: false, why: yes };
                if (!statusAllowed()) { appStatus.clear(deps.owner); return { shown: false, why: 'hidden' }; }
                const now = Date.now();
                const text = s.text.trim(), detail = s.detail?.trim() ?? null;
                const since = s.since_ms !== undefined && Math.abs(s.since_ms - now) < SINCE_SKEW_MS ? s.since_ms : null;
                const join = await sealedFor(deps, { text, ...(detail ? { detail } : {}), ...(since !== null ? { since } : {}), ...(s.party ? { party: s.party } : {}) }, s.join);
                if (mine !== turn) return { shown: false, why: 'other_app' };
                if (order < applied) return { shown: true };
                applied = order;
                const status: AppStatus = {
                    installId: deps.view.installId, serverId: deps.view.serverId, appId: deps.view.appId, app: deps.manifest.name,
                    text, detail, since,
                    partySize: s.party?.size ?? null, partyMax: s.party?.max ?? null,
                    join,
                };
                return appStatus.set(deps.owner, status) ? { shown: true } : { shown: false, why: 'other_app' };
            },
            'status.clear': () => { turn++; appStatus.clear(deps.owner); return {}; },
        };
    },
    dispose: (owner) => { owners.delete(owner); appStatus.clear(owner); },
};
