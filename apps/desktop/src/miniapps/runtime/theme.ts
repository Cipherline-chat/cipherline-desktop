/**
 * The theme an app gets in `AppContext.theme` and `theme.changed` (contract §6.3): the design system's colour,
 * radius and font tokens as plain CSS values, read from the live document so custom themes come through too.
 * Only these names cross the bridge; nothing else about the member's setup does.
 */
export const THEME_TOKENS = [
    '--cl-abyss', '--cl-deep', '--cl-surface', '--cl-raise', '--cl-border', '--cl-sink', '--cl-text', '--cl-muted', '--cl-faint',
    '--cl-lume', '--cl-lume-text', '--cl-on-lume', '--cl-flash', '--cl-flash-text', '--cl-glow', '--cl-ok', '--cl-danger',
    '--cl-bright', '--cl-font-body', '--cl-font-display',
] as const;

export function readTheme(doc: Document = document): { mode: 'dark' | 'light'; tokens: Record<string, string> } {
    const style = getComputedStyle(doc.documentElement);
    const tokens: Record<string, string> = {};
    for (const name of THEME_TOKENS) {
        const v = style.getPropertyValue(name).trim();
        // A token value is a colour, a length or a font list: nothing that could carry a url() out of the frame.
        if (v && v.length <= 200 && !/url\s*\(/i.test(v)) tokens[name] = v;
    }
    const root = doc.documentElement;
    const light = root.dataset.scheme === 'light' || (!root.dataset.scheme && root.dataset.theme === 'light');
    return { mode: light ? 'light' : 'dark', tokens };
}
