import type { ReactNode } from 'react';
import { useLocale } from './core';

/**
 * Re-renders the whole tree when the language changes, without remounting it
 * (calls, sockets and scroll positions survive). `render` is a function on
 * purpose: elements created INSIDE this component's render are new objects
 * each time, so React re-renders all the way down instead of bailing out at a
 * stable element. Memoised components subscribe with `useLocale()` themselves.
 */
export function LocaleRoot({ render }: { render: () => ReactNode }) {
    useLocale();
    return <>{render()}</>;
}
