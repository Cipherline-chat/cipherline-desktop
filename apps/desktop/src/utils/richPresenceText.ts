/**
 * Rich Presence display lines, in the app language. Split from richPresence.ts, which must stay
 * import-free (env.d.ts references it and the website type-checks it standalone).
 */
import { t } from '../i18n';
import { clock, type GameDetail } from './richPresence';

/** "Playing <game>", or "In <app>" when the activity is an app's status. */
export function activityText(game: string, detail: GameDetail | null | undefined): string {
    return detail?.app ? t('In {app}', { app: game }) : t('Playing {game}', { game });
}

/** "Party 2 of 5", or null. */
export function partyLine(d: GameDetail | null | undefined): string | null {
    return d && d.partyMax !== null && d.partySize !== null ? t('Party {partySize} of {partyMax}', { partySize: d.partySize, partyMax: d.partyMax }) : null;
}


/** "12:34 elapsed" / "3:05 left", or null. A countdown wins while it is running. */
export function timeLine(d: GameDetail | null | undefined, now: number): string | null {
    if (!d) return null;
    if (d.end !== null && d.end > now) return t('{clock} left', { clock: clock(d.end - now) });
    if (d.start !== null && d.start <= now) return t('{clock} elapsed', { clock: clock(now - d.start) });
    return null;
}

/** The lines under the game's name, in display order. */
export function detailLines(d: GameDetail | null | undefined, now: number): string[] {
    if (!d) return [];
    return [d.details, d.state, partyLine(d), timeLine(d, now)].filter((x): x is string => !!x);
}

/** One line for a tooltip / compact row: "Ranked • Round 3 · Score 2 – 1". */
export function detailSummary(d: GameDetail | null | undefined): string | null {
    if (!d) return null;
    const parts = [d.details, d.state].filter((x): x is string => !!x);
    return parts.length ? parts.join(' · ') : partyLine(d);
}

/**
 * "What friends see" (Settings > Game Activity): exactly the lines that leave
 * this device right now - nothing (sharing off), the name only (details off),
 * or the name plus these lines. The same values useUserStatus sends: the name
 * over presence:game, the detail over presence:game_detail only while
 * shareGameDetails is on.
 */
export function sharedPreviewLines(game: string | null, detail: GameDetail | null, share: boolean, shareDetails: boolean, now: number): string[] | null {
    if (!game || !share) return null;
    return [activityText(game, detail), ...(shareDetails ? detailLines(detail, now) : [])];
}
