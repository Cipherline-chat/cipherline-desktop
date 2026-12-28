/**
 * The Christmas touches in the app (Keys' hat, snow and lights on Home, the
 * greeting): 24 to 26 December, on the device's own calendar. No imports on
 * purpose: easterEggs.ts and homeSnapshot.ts load very early.
 */
export function isChristmas(d: Date = new Date()): boolean {
    return d.getMonth() === 11 && d.getDate() >= 24 && d.getDate() <= 26;
}
/** The words "Merry Christmas" stop after the 25th; the decorations and the claim card stay on their own dates. */
export function saysMerryChristmas(d: Date = new Date()): boolean {
    return isChristmas(d) && d.getDate() <= 25;
}
