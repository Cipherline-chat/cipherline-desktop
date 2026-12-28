/**
 * The color of a person's name in the call, readable (4.5:1) on what is really behind it, in every theme.
 *
 * A name without a video sits on one of three grounds: under the face in the panel (`card`), in the tile's corner pill in
 * the full screen view and the call window (`corner`), or in a voice channel's row (`row`). The corner pill is only on the
 * stage, which is dark in every theme (`cl-island-dark` in FullscreenOverlay.tsx): there the Dark theme's colors count.
 */
import { AA_TEXT, contrastRatio } from '../../theme/contrast';
import { mixHex, nudgeToContrast } from '../../theme/customTheme';
import { DARK_THEME, type Theme } from '../../theme/themes';
import { roleNameStyle, type RoleNameStyle } from '../../utils/roleStyle';

export type CallNameGround = 'card' | 'corner' | 'row';

/** What is behind the name. Same tints as the classes in ParticipantCard.tsx (`bg-pure-white/5`) and TileCornerChrome.tsx (`bg-pure-black/35`). */
export function callNameGrounds(theme: Theme, where: CallNameGround): string[] {
    const { abyss, deep, surface, bright } = where === 'corner' ? DARK_THEME.palette : theme.palette;
    if (where === 'corner') return [mixHex(abyss, theme.palette['pure-black'], 0.35)];
    if (where === 'row') return [mixHex(deep, bright, 0.04), mixHex(deep, bright, 0.08)];
    return [abyss, deep, surface].map((bg) => mixHex(bg, theme.palette['pure-white'], 0.05));
}

interface Plain { token: string; hex: (t: Theme) => string }
const TEXT: Plain = { token: 'var(--cl-text)', hex: (t) => t.palette.text };
const ROW: Plain = { token: 'rgb(var(--cl-bright-rgb) / 0.8)', hex: (t) => mixHex(t.palette.deep, t.palette.bright, 0.8) };
/** Somebody who is muted: quieter than the others, still readable. */
const QUIET: Plain = { token: 'var(--cl-faint)', hex: (t) => t.palette.faint };

/** Name props: the role's color (or both stops of its gradient) moved just far enough to read, else the theme's text color. `quiet`: without the role's color. */
export function callNameInk(roleColor: string | null | undefined, roleSecondary: string | null | undefined, theme: Theme, where: CallNameGround, quiet = false): RoleNameStyle {
    const grounds = callNameGrounds(theme, where), here = where === 'corner' ? DARK_THEME : theme;
    // A high contrast theme asks for more than AA, and for one plain color. Both hold on the dark stage as well.
    const min = Math.max(AA_TEXT, theme.nameMinContrast), second = theme.contrast === 'high' ? null : roleSecondary;
    const read = (hex: string) => (/^#[0-9a-f]{6}$/i.test(hex) ? nudgeToContrast(hex, grounds, min) : hex);
    if (roleColor && !quiet) {
        const { className, style } = roleNameStyle(roleColor, second, '', here);
        if (!className) return { style: { color: read(style.color as string) } };
        const stops = style as Record<string, string>;
        const a = read(stops['--cl-role-a']), b = read(stops['--cl-role-b']);
        return { className, style: { color: a, ['--cl-role-a' as string]: a, ['--cl-role-b' as string]: b } };
    }
    const plain = quiet ? QUIET : where === 'row' ? ROW : TEXT, hex = plain.hex(here);
    // The token as long as it reads, so the name follows the theme like all other text.
    return { style: { color: grounds.every((g) => contrastRatio(hex, g) >= AA_TEXT) ? plain.token : read(hex) } };
}
