import { knownRunErrorWords, runActionWord, runErrorWords, type RunRow } from '../automationsModel';
import { msg, t, tDynamic } from '../../../../i18n';

/**
 * The run log in plain words. The server stores ids and numbers only (what the action touched, or the condition that stopped the run); this
 * file turns them into a sentence using names the app already holds (roles, channels, members). It never reads message text, because there is none.
 */
export type RunDetail = Record<string, string | number | boolean>;
export type RunRowWithDetail = RunRow & { detail?: RunDetail | null };
export interface RunNames {
    role: (id: string) => string | null;
    channel: (id: string) => string | null;
    member: (id: string | null | undefined) => string | null;
}

const WHY: Record<string, string> = {
    POSTING_OFF: 'This server does not keep messages like this, so members who were offline will not see it.',
    ALREADY_HAS: 'They already had it.',
    DOES_NOT_HAVE: 'They did not have it.',
    TARGET_NOT_MEMBER: 'They are not in the server any more.',
    NO_TARGET: 'There was no member to do this to.',
    TARGET_IS_OWNER: 'It is never done to the server owner.',
    TARGET_IS_STAFF: 'It is never done to staff.',
    TARGET_OUTRANKS_EDITOR: 'They rank above the person who set this up.',
    ROLE_TOUCHES_VIEW_CHANNEL: 'That role changes who can see a channel, so it cannot be tied to a voice call.',
    SCHEDULED_NOT_FOUND: 'The saved message was cancelled or deleted.',
    SCHEDULED_FAILED: 'The saved message could not be posted.',
    PING_COOLDOWN: 'It was done a moment ago, so it waited.',
    PING_HOURLY_CAP: 'Too many of these this hour, so it waited.',
    NO_AUDIENCE: 'Nobody was left to tell.',
    ALREADY_SET: 'It was already set that way.',
    EDITED_SINCE: 'The automation was changed after this was planned, so it was dropped.',
    DOC_INVALID: 'The automation is no longer valid. Open it and save it again.',
    EDITOR_LOST_AUTHORITY: 'The person who set this up can no longer do this, so the automation was paused.',
    EDITOR_GONE: 'The person who set this up is gone, so the automation was paused.',
    BLOCKED: 'That role is on the list of roles never given back.',
    ALREADY_LOCKED: 'The channel was already locked.',
    IN_LOCKDOWN: 'The server lockdown already has it locked.',
    NOT_LOCKED: 'The channel was not locked.',
    CONDITION_NO_LONGER_HOLDS: 'It was not needed any more: by the time it was due, things had changed.',
    UNKNOWN_ACTION: 'The server does not know this kind of step.',
};
/** A skip with a code this app has never seen was still on purpose, so it gets no "did not finish" line; a failure keeps it. */
const why = (code: string | null, outcome?: string): string | null =>
    (code && WHY[code]) || knownRunErrorWords(code) || (outcome === 'skipped' || outcome === 'dry_run' ? null : runErrorWords(code));

/** Who a row is by when no automation did it (the server names these; older rows carry no name). */
export const PLATFORM_RUN_NAMES = [msg('Welcome & roles'), msg('Role while in voice'), msg('Role for a set time')] as const;
/** The bold name on a run-log row: the automation, the built-in feature that did it, or a deleted automation (with its old name when known). */
export function runSourceName(r: Pick<RunRow, 'automation_id' | 'automation_name' | 'trigger_kind' | 'action'>): string {
    const name = r.automation_name;
    if (r.automation_id) return name ?? t('An automation');
    if (name && (PLATFORM_RUN_NAMES as readonly string[]).includes(name)) return name;
    if (name) return t('{name} (deleted)', { name });
    // Rows written before the server named them: the join flow, and roles taken back when someone leaves voice or their time is up.
    if (r.trigger_kind === 'member_joined' && ['add_role', 'sticky_role', 'welcome_row', 'send_notice'].includes(r.action)) return tDynamic(PLATFORM_RUN_NAMES[0]);
    if (r.action === 'remove_role' && r.trigger_kind === 'voice_joined') return tDynamic(PLATFORM_RUN_NAMES[1]);
    if (r.action === 'remove_role' && r.trigger_kind === 'role_added') return tDynamic(PLATFORM_RUN_NAMES[2]);
    return t('A deleted automation');
}

const TRIGGER_WORD: Record<string, string> = {
    get member_joined() { return t('a member joining'); }, get member_verified() { return t('a member being verified'); }, get rules_accepted() { return t('a member accepting the rules'); }, get role_added() { return t('a role being given'); },
    get role_removed() { return t('a role being taken away'); }, get warn_count_reached() { return t('a member reaching a number of warnings'); }, get voice_joined() { return t('someone joining voice'); }, get call_started() { return t('a call starting'); },
    get schedule() { return t('a schedule'); }, get report_filed() { return t('a report being filed'); }, get activity_threshold() { return t('a member reaching an activity level'); },
    get app_submission() { return t('a form being sent'); }, get app_submission_approved() { return t('a form being approved'); }, get app_submission_rejected() { return t('a form being rejected'); },
    get app_verification_passed() { return t('someone passing an app\'s check'); }, get app_verification_failed() { return t('someone failing an app\'s check'); },
};
const DAY = [msg('Sun'), msg('Mon'), msg('Tue'), msg('Wed'), msg('Thu'), msg('Fri'), msg('Sat')];
const METRIC: Record<string, string> = { messages: 'messages', voice_hours: 'voice hours', active_days: 'active days' };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const str = (d: RunDetail | null | undefined, k: string): string | null => (typeof d?.[k] === 'string' ? (d![k] as string) : null);
const num = (d: RunDetail | null | undefined, k: string): number | null => (typeof d?.[k] === 'number' ? (d![k] as number) : null);

/** The condition that stopped a run, as the reason it did not run ("the member does not have the Verified role"). */
export function conditionWords(d: RunDetail | null | undefined, n: RunNames): string | null {
    const cond = str(d, 'cond');
    if (!cond) return null;
    const neg = d?.cond_not === true;
    const role = () => { const id = str(d, 'role_id'); const name = id ? n.role(id) : null; return name ? `the ${name} role` : 'a role that no longer exists'; };
    const days = num(d, 'days') ?? 0;
    switch (cond) {
        case 'has_role': return neg ? `the member has ${role()}` : `the member does not have ${role()}`;
        case 'lacks_role': return neg ? `the member does not have ${role()}` : `the member has ${role()}`;
        case 'account_age_min_days': return neg ? `the account is at least ${plural(days, 'day')} old` : `the account is less than ${plural(days, 'day')} old`;
        case 'member_age_min_days': return neg ? `the member has been here at least ${plural(days, 'day')}` : `the member has been here less than ${plural(days, 'day')}`;
        case 'member_age_max_days': return neg ? `the member has been here at most ${plural(days, 'day')}` : `the member has been here longer than ${plural(days, 'day')}`;
        case 'channel_is': {
            const id = str(d, 'channel_id'); const more = Math.max(0, (num(d, 'count') ?? 1) - 1);
            const name = id ? n.channel(id) : null;
            const ch = name ? `#${name}` : id ? 'a deleted channel' : 'the chosen channel';
            return `${neg ? 'it happened' : 'it did not happen'} in ${ch}${more ? ` or ${plural(more, 'other')}` : ''}`;
        }
        case 'time_between': return `${neg ? 'it was' : 'it was not'} between ${str(d, 'from') ?? '?'} and ${str(d, 'to') ?? '?'}${str(d, 'tz') ? ` (${str(d, 'tz')})` : ''}`;
        case 'day_of_week': {
            const list = (str(d, 'dow') ?? '').split(',').map(x => tDynamic(DAY[Number(x)])).filter(Boolean).join(', ');
            return `${neg ? 'it was' : 'it was not'} on ${list || 'the chosen days'}`;
        }
        case 'activity_at_least': return `the member ${neg ? 'already has' : 'does not have'} ${num(d, 'at') ?? '?'} ${METRIC[str(d, 'metric') ?? ''] ?? 'activity'}${neg ? '' : ' yet'}`;
        case 'trigger_is': {
            const kinds = (str(d, 'kinds') ?? '').split(',').filter(Boolean).map(k => TRIGGER_WORD[k] ?? k.replace(/_/g, ' '));
            return `${neg ? 'this was' : 'this was not'} ${kinds.length ? kinds.join(' or ') : 'the chosen event'}`;
        }
        default: return null;
    }
}

/** What an action was, as a verb phrase about this row: `give` = "give Sam the Verified role", `done` = "Gave Sam the Verified role". */
interface Phrase { give: string; done: string }
function phrase(r: RunRowWithDetail, n: RunNames): Phrase {
    const d = r.detail ?? null;
    const who = n.member(r.target_user_id) ?? 'the member';
    const roleId = str(d, 'role_id');
    const roleName = roleId ? (n.role(roleId) ?? 'a deleted role') : null;
    const roleText = roleName ? (roleName === 'a deleted role' ? t('a role that no longer exists') : t('the {roleName} role', { roleName })) : t('a role');
    const chId = str(d, 'channel_id');
    const chName = chId ? (n.channel(chId) ?? null) : null;
    const ch = chName ? `#${chName}` : chId ? 'a deleted channel' : 'a channel';
    switch (r.action) {
        case 'add_role': return { give: `give ${who} ${roleText}`, done: `Gave ${who} ${roleText}` };
        case 'sticky_role': return { give: `give ${who} back ${roleText}`, done: `Gave ${who} back ${roleText} from before they left` };
        case 'remove_role': return { give: `take ${roleText} from ${who}`, done: `Took ${roleText} from ${who}` };
        case 'welcome_row': return { give: `post the welcome in ${ch}`, done: `Posted in ${ch}` };
        case 'send_notice': return { give: `send ${who} a notice`, done: `Sent ${who} a notice` };
        case 'post_scheduled_message': return { give: `post a saved message${chId ? ` in ${ch}` : ''}`, done: `Posted a saved message${chId ? ` in ${ch}` : ''}` };
        case 'send_email': return { give: `send ${r.target_user_id ? `an email about ${who}` : 'an email'}`, done: `Queued ${r.target_user_id ? `an email about ${who}` : 'an email'}` };
        case 'timeout': return { give: `time out ${who}`, done: `Timed out ${who}` };
        case 'kick': return { give: `kick ${who}`, done: `Kicked ${who}` };
        case 'ban': return { give: `ban ${who}`, done: `Banned ${who}` };
        case 'alert_mods': return { give: `tell the moderators${r.target_user_id ? ` about ${who}` : ''}`, done: `Told the moderators${r.target_user_id ? ` about ${who}` : ''}` };
        case 'lock_channel': return { give: `lock ${ch}`, done: `Locked ${ch}` };
        case 'unlock_channel': return { give: `unlock ${ch}`, done: `Unlocked ${ch}` };
        case 'slowmode': return { give: `set slowmode in ${ch}`, done: `Set slowmode in ${ch}${num(d, 'seconds') !== null ? ` to ${plural(num(d, 'seconds')!, 'second')}` : ''}` };
        default: { const w = runActionWord(r.action); return { give: w, done: w.charAt(0).toUpperCase() + w.slice(1) }; }
    }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One run-log row as a sentence, and the reason line under it when there is one. */
export function runSentence(r: RunRowWithDetail, n: RunNames): { text: string; why: string | null } {
    if (r.action === 'condition' || r.error_code === 'CONDITION') {
        const c = conditionWords(r.detail, n);
        return { text: c ? t('Did not run: {c}.', { c }) : t('Did not run: a condition was not met.'), why: null };
    }
    if (r.error_code === 'CONDITION_NO_LONGER_HOLDS') {
        // The row stores the condition that changed (when the server could tell), not the action's ids, so the action is named without them.
        const c = conditionWords(r.detail, n);
        const q = phrase(c ? { ...r, detail: null } : r, n);
        return { text: t('Skipped: {give}.', { give: q.give }), why: c ? `It was not needed any more: ${c}.` : why(r.error_code, r.outcome) };
    }
    const p = phrase(r, n);
    // Saved system posts are switched off on this server: the welcome still went out live, it just is not kept in the channel.
    if (r.error_code === 'POSTING_OFF') return { text: t('{done} for members online.', { done: p.done }), why: why(r.error_code) };
    switch (r.outcome) {
        case 'done': return { text: `${p.done}.`, why: null };
        case 'dry_run': return { text: `Would ${p.give}.`, why: null };
        case 'skipped': return { text: `Skipped: ${p.give}.`, why: why(r.error_code, r.outcome) };
        case 'failed': return { text: `Could not ${p.give}.`, why: why(r.error_code, r.outcome) };
        case 'paused': return { text: `Stopped before it could ${p.give}.`, why: why(r.error_code, r.outcome) };
        case 'capped': return { text: `Held back: ${p.give}.`, why: why(r.error_code, r.outcome) };
        default: return { text: `${cap(p.give)}.`, why: why(r.error_code, r.outcome) };
    }
}
