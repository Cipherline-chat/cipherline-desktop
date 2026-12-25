/** A file size for people. */
import { t } from '../../../i18n';

export const size = (n: number): string => {
    if (n < 1024) return t('{n} B', { n });
    const units = ['KB', 'MB', 'GB'];
    let v = n / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
};
