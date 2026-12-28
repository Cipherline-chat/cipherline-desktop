/** Widths in the line of people in a call (call/CallPeopleLine, `.cl-peopleline`): a picture with its gap, and one with a name. */
export const FACE_STEP_PX = 40;
export const NAMED_STEP_PX = 68;

/** Who is drawn in a line `width` px wide and who is behind the "+N". Names only when everybody gets one. When not all fit,
 *  this member stays first (`people[0]`) and those who talked last come before the others. */
export function peopleInLine<T>(people: T[], width: number, names: boolean, promote: (list: T[]) => T[]): { shown: T[]; hidden: T[]; named: boolean } {
    if (names && people.length * NAMED_STEP_PX <= width) return { shown: people, hidden: [], named: true };
    const fits = Math.max(1, Math.floor(width / FACE_STEP_PX));
    if (people.length <= fits || width <= 0) return { shown: people, hidden: [], named: false };
    const order = [people[0], ...promote(people.slice(1))];
    const cut = Math.max(1, fits - 1); // the "+N" takes one place
    return { shown: order.slice(0, cut), hidden: order.slice(cut), named: false };
}
