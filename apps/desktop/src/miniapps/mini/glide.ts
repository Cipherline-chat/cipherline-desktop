/** A floating window that was let go, or sent off by an arrow key, floats to its place. The small app window and the floating
 *  call video share this; the transition itself is in each one's CSS, under [data-gliding]. */
import { useCallback, useEffect, useState } from 'react';

/** How long the float takes, with a little to spare. */
const GLIDE_MS = 500;

export function useGlide() {
    const [n, setN] = useState(0);
    useEffect(() => {
        if (!n) return;
        const id = setTimeout(() => setN(0), GLIDE_MS);
        return () => clearTimeout(id);
    }, [n]);
    return { gliding: n > 0, glide: useCallback(() => setN(v => v + 1), []), stopGlide: useCallback(() => setN(0), []) };
}
