/**
 * What of a call is drawn in the right-hand panel, and how large, when its full-width video tiles do not fit: above a chat
 * window (miniapps/panelChat.ts), or in the panel alone with many cameras or a low window. The video tiles get the
 * number of columns that makes 16:9 largest, so they grow and shrink with the room and are never cut off. The people below
 * them are the usual list as long as two of its rows fit; with less room, those without a camera are one line of pictures.
 */
export const TILE_ASPECT = 16 / 9;

export interface TileFit { cols: number; width: number; height: number }

export function fitTiles(count: number, width: number, height: number, gap: number): TileFit | null {
    if (count < 1 || width <= 0 || height <= 0) return null;
    let best: TileFit | null = null;
    for (let cols = 1; cols <= count; cols++) {
        const rows = Math.ceil(count / cols);
        const w = Math.floor(Math.min((width - gap * (cols - 1)) / cols, ((height - gap * (rows - 1)) / rows) * TILE_ASPECT));
        if (w > 0 && (!best || w > best.width)) best = { cols, width: w, height: Math.floor(w / TILE_ASPECT) };
    }
    return best;
}

/** The line of pictures, its margins included (`.cl-peopleline`). */
export const PEOPLE_LINE_PX = 52;
/** The list stays as long as the tiles are at least this share of a comfortable width beside it: the panel's for one or two
 *  of them, half of it for more. A fixed width, so there is one height where line and list change places, not several. */
export const LIST_KEEPS_TILES = 0.8;
export const listTileWidth = (tiles: number, width: number, gap: number) => LIST_KEEPS_TILES * (tiles > 2 ? (width - gap) / 2 : width);

export interface AboveChatRoom {
    /** Video tiles to draw. */
    tiles: number;
    /** People in the call without a camera tile. */
    others: number;
    /** What is in sight: the panel above the chat, less the call's controls. */
    width: number;
    height: number;
    /** From where the list starts to the end of its second row (or of the only one); Infinity when it shows no rows. */
    list: number;
    gap: number;
    /** The strip's own margin above and below the tiles. */
    padY: number;
}

export function layOutAboveChat(r: AboveChatRoom): { people: 'list' | 'line'; tile: TileFit | null } {
    if (!r.tiles) return { people: r.others > 0 && r.list > r.height ? 'line' : 'list', tile: null };
    const withList = fitTiles(r.tiles, r.width, r.height - r.list - r.padY, r.gap);
    if (withList && withList.width >= listTileWidth(r.tiles, r.width, r.gap)) return { people: 'list', tile: withList };
    return { people: 'line', tile: fitTiles(r.tiles, r.width, r.height - (r.others > 0 ? PEOPLE_LINE_PX : 0) - r.padY, r.gap) };
}

/** With no chat window a grid's tiles are not made narrower than this: beyond it the panel scrolls, in columns. */
export const MIN_GRID_TILE_PX = 96;

/**
 * The panel without a chat window. Null while the full-width tiles under each other fit in what is in sight: the usual view.
 * Past that, side by side: as few columns as let every tile (and the line of people off camera) be seen, each as wide as its
 * column. A call too big even for that keeps the smallest tile and scrolls, with the usual list under it.
 */
export function layOutInPanel(r: AboveChatRoom): { people: 'list' | 'line'; tile: TileFit } | null {
    if (r.tiles < 2 || r.width <= 0 || r.height <= 0) return null;
    const room = r.height - r.padY;
    const tall = (rows: number, tile: number) => rows * tile + (rows - 1) * r.gap;
    if (tall(r.tiles, Math.floor(r.width / TILE_ASPECT)) <= room) return null;
    const most = Math.max(2, Math.floor((r.width + r.gap) / (MIN_GRID_TILE_PX + r.gap)));
    const across = (cols: number): TileFit => {
        const width = Math.floor((r.width - r.gap * (cols - 1)) / cols);
        return { cols, width, height: Math.floor(width / TILE_ASPECT) };
    };
    for (let cols = 2; cols <= most; cols++) {
        const tile = across(cols);
        const left = room - tall(Math.ceil(r.tiles / cols), tile.height);
        if (left < (r.others > 0 ? PEOPLE_LINE_PX : 0)) continue;
        return { people: r.others > 0 && left < r.list ? 'line' : 'list', tile };
    }
    return { people: 'list', tile: across(most) };
}
