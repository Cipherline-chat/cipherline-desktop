/**
 * Small structured data an app card may carry besides its title and body (contract §30), so Cipherline can draw it
 * itself. Sent by an app, sealed inside the message, read by another member's client: checked whole at both ends, and
 * anything that is not exactly one of these shapes is ignored (the card then shows its title and body).
 */
export const CARD_DATA_LANGS = ['en', 'de', 'fr', 'es', 'nl'] as const;
export type CardDataLang = (typeof CARD_DATA_LANGS)[number];

/** A five-letter puzzle's result: the colors of the rows and never the letters. */
export interface FiveCardData {
    kind: 'five';
    /** Days since 1970-01-01, as the player's device counted it. */
    day: number;
    /** The puzzle's number, as people quote it. */
    no: number;
    lang: CardDataLang;
    /** 1 to 6 rows of five marks: 2 right place, 1 somewhere else, 0 not in the word. */
    rows: string[];
    streak: number;
}

/**
 * A drawing (Party Night): the steps themselves, so it is as sharp as in the app and travels sealed inside the message.
 * The step format is the app's (partynight/src/ink/codec.ts; a test holds the two together). Fills are limited because
 * each one is real work for the reader's computer.
 */
export interface DrawingCardData {
    kind: 'drawing';
    word: string;
    /** The artist's name, as the sender saw it. */
    by: string;
    ops: string[];
}

export const DRAWING_LIMITS = { chars: 16_000, ops: 500, fills: 40, word: 40, by: 48, dataBytes: 24 * 1024 } as const;
const OP = /^(?:s[a-l][1-4]A[A-Za-z0-9_-]{4,4000}|\+[A-Za-z0-9_-]{2,4000}|f[a-l]A[A-Za-z0-9_-]{4}|x|u)$/;

/** The games Cipherline has its own picture for (contract §30); `table` is the picture for any other. */
export const CARD_ARTS = ['chess', 'checkers', 'four', 'reversi', 'ludo', 'eights', 'fog', 'draw', 'odd', 'quiz', 'votes', 'race', 'crack', 'sudoku', 'ask', 'rush', 'twocents', 'likely', 'duck', 'postcards', 'standing', 'natural', 'table'] as const;
export type CardArt = (typeof CARD_ARTS)[number];

/** Somebody is looking for players. `seats`: how many the game takes at most. */
export interface TableCardData { kind: 'table'; art: CardArt; seats?: number }

/** A last board. `cells` is the game's own string: rows from the top, checkers only the 32 dark squares. */
export interface CardBoard { style: 'chess' | 'checkers' | 'four' | 'reversi'; cells: string }
const BOARDS: Record<CardBoard['style'], RegExp> = { chess: /^[.kqrbnpKQRBNP]{64}$/, checkers: /^[.abAB]{32}$/, four: /^[.ab]{42}$/, reversi: /^[.ab]{64}$/ };

/** A finished round: who won, and the last board or the points. */
export interface ResultCardData { kind: 'result'; art: CardArt; board?: CardBoard; players?: { name: string; points: number }[] }

/** A calendar date: `start` (with an optional `end`) for a time, or `date` for a whole day. Shown in the reader's zone. */
export interface EventCardData { kind: 'event'; start?: number; end?: number; date?: string; where?: string }

/** A form. A limited one says nothing about itself. */
export interface FormCardData { kind: 'form'; limited?: true; questions?: number; closes?: number }

export interface PostCardData { kind: 'post'; replies: number; by?: string }

/** A way into a server (Verification). */
export interface DoorCardData { kind: 'door' }

/** A market stall (Party Box, Funniest Answer): the sign of the day and the best seller's answer. */
export interface StallCardData { kind: 'stall'; sign: string; line: string; seller: string; coins: number }

/** A newspaper's front page (Fake Headlines): the best invented line as the headline. */
export interface FrontPageCardData { kind: 'frontpage'; headline: string; by: string }

/** A framed picture with its museum label (Title the Doodle). The steps are a drawing's. */
export interface MuseumCardData { kind: 'museum'; title: string; by: string; ops: string[] }

/** A postcard (Funniest Postcard): a place, a line and, if it fits, the picture. */
export interface PostcardCardData { kind: 'postcard'; place: string; line: string; by: string; ops?: string[] }

/** A house with its lights (Survival Quiz): how much light each had left. */
export interface HouseCardData { kind: 'house'; people: { name: string; light: number }[] }

/** A stage (Spot the Fake Actor): the director's line and who had no script. */
export interface StageCardData { kind: 'stage'; line: string; lost: string }

export const CARD_TEXT_LIMITS = { sign: 140, line: 140, headline: 200, place: 60, name: 48, people: 12, light: 6 } as const;

export type CardData = StallCardData | FrontPageCardData | MuseumCardData | PostcardCardData | HouseCardData | StageCardData | FiveCardData | DrawingCardData | TableCardData | ResultCardData | EventCardData | FormCardData | PostCardData | DoorCardData;

/** Every kind of card Cipherline draws from data. The phones' list is checked against it (phone-parity.test.ts). */
export const CARD_KINDS: readonly CardData['kind'][] = ['five', 'drawing', 'table', 'result', 'event', 'form', 'post', 'door', 'stall', 'frontpage', 'museum', 'postcard', 'house', 'stage'];

const words = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/** A drawing's steps, checked; null when anything is off. */
function readOps(ops: unknown): string[] | null {
    if (!Array.isArray(ops) || !ops.length || ops.length > DRAWING_LIMITS.ops) return null;
    let chars = 0, fills = 0;
    for (const op of ops) {
        if (typeof op !== 'string') return null;
        chars += op.length;
        if (chars > DRAWING_LIMITS.chars || !OP.test(op)) return null;
        if (op[0] === 'f' && ++fills > DRAWING_LIMITS.fills) return null;
    }
    return [...(ops as string[])];
}

function readDrawing(o: Record<string, unknown>): DrawingCardData | null {
    if (Object.keys(o).sort().join() !== 'by,kind,ops,word' || !words(o.word, DRAWING_LIMITS.word) || !words(o.by, DRAWING_LIMITS.by)) return null;
    const ops = readOps(o.ops);
    return ops ? { kind: 'drawing', word: o.word, by: o.by, ops } : null;
}

const whole = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

const MS_MAX = 4_102_444_800_000; // the year 2100

/** Exactly these keys: every required one, and nothing that is not listed. */
const shape = (o: Record<string, unknown>, need: string[], may: string[] = []): boolean =>
    need.every(k => Object.prototype.hasOwnProperty.call(o, k)) && Object.keys(o).every(k => k === 'kind' || need.includes(k) || may.includes(k));
const art = (v: unknown): v is CardArt => CARD_ARTS.includes(v as CardArt);
const opt = <T>(v: T | undefined, ok: (x: T) => boolean): boolean => v === undefined || ok(v);

function readBoard(v: unknown): CardBoard | null {
    const b = v as CardBoard | null;
    if (!b || typeof b !== 'object' || Object.keys(b).sort().join() !== 'cells,style' || typeof b.cells !== 'string') return null;
    return Object.prototype.hasOwnProperty.call(BOARDS, b.style) && BOARDS[b.style].test(b.cells) ? { style: b.style, cells: b.cells } : null;
}

function readOther(o: Record<string, unknown>): CardData | null {
    const d = o as unknown as Record<string, never>;
    switch (o.kind) {
        case 'table':
            return shape(o, ['art'], ['seats']) && art(o.art) && opt(d.seats, n => whole(n, 2, 64)) ? { ...d } as unknown as TableCardData : null;
        case 'result': {
            if (!shape(o, ['art'], ['board', 'players']) || !art(o.art)) return null;
            const board = o.board === undefined ? undefined : readBoard(o.board);
            if (board === null) return null;
            const list = o.players;
            if (list !== undefined && !(Array.isArray(list) && list.length >= 1 && list.length <= 8 && list.every(p => !!p && typeof p === 'object'
                && Object.keys(p).sort().join() === 'name,points' && words(p.name, 48) && whole(p.points, 0, 1_000_000)))) return null;
            return { kind: 'result', art: o.art, ...(board ? { board } : {}), ...(list ? { players: (list as { name: string; points: number }[]).map(p => ({ name: p.name, points: p.points })) } : {}) };
        }
        case 'event': {
            if (!shape(o, [], ['start', 'end', 'date', 'where']) || !opt(d.where, w => words(w, 80))) return null;
            const timed = o.start !== undefined;
            if (timed === (o.date !== undefined) || (!timed && o.end !== undefined)) return null;
            if (timed ? !(whole(o.start, 0, MS_MAX) && opt(d.end, e => whole(e, o.start as number, MS_MAX)))
                : !(typeof o.date === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(o.date))) return null;
            return { ...d } as unknown as EventCardData;
        }
        case 'form':
            if (o.limited !== undefined) return o.limited === true && shape(o, ['limited']) ? { kind: 'form', limited: true } : null;
            return shape(o, ['questions'], ['closes']) && whole(o.questions, 1, 1000) && opt(d.closes, c => whole(c, 0, MS_MAX)) ? { ...d } as unknown as FormCardData : null;
        case 'post':
            return shape(o, ['replies'], ['by']) && whole(o.replies, 0, 1_000_000) && opt(d.by, b => words(b, 48)) ? { ...d } as unknown as PostCardData : null;
        case 'stall': {
            const L = CARD_TEXT_LIMITS;
            return shape(o, ['sign', 'line', 'seller', 'coins']) && words(o.sign, L.sign) && words(o.line, L.line) && words(o.seller, L.name) && whole(o.coins, 0, 1_000_000)
                ? { kind: 'stall', sign: o.sign, line: o.line, seller: o.seller, coins: o.coins } : null;
        }
        case 'frontpage':
            return shape(o, ['headline', 'by']) && words(o.headline, CARD_TEXT_LIMITS.headline) && words(o.by, CARD_TEXT_LIMITS.name)
                ? { kind: 'frontpage', headline: o.headline, by: o.by } : null;
        case 'museum': {
            const ops = readOps(o.ops);
            return ops && shape(o, ['title', 'by', 'ops']) && words(o.title, CARD_TEXT_LIMITS.place) && words(o.by, CARD_TEXT_LIMITS.name)
                ? { kind: 'museum', title: o.title, by: o.by, ops } : null;
        }
        case 'postcard': {
            const ops = o.ops === undefined ? undefined : readOps(o.ops);
            const L = CARD_TEXT_LIMITS;
            return ops !== null && shape(o, ['place', 'line', 'by'], ['ops']) && words(o.place, L.place) && words(o.line, L.line) && words(o.by, L.name)
                ? { kind: 'postcard', place: o.place, line: o.line, by: o.by, ...(ops ? { ops } : {}) } : null;
        }
        case 'house': {
            const list = o.people;
            return shape(o, ['people']) && Array.isArray(list) && list.length >= 1 && list.length <= CARD_TEXT_LIMITS.people && list.every(p => !!p && typeof p === 'object'
                && Object.keys(p).sort().join() === 'light,name' && words(p.name, CARD_TEXT_LIMITS.name) && whole(p.light, 0, CARD_TEXT_LIMITS.light))
                ? { kind: 'house', people: (list as { name: string; light: number }[]).map(p => ({ name: p.name, light: p.light })) } : null;
        }
        case 'stage':
            return shape(o, ['line', 'lost']) && words(o.line, CARD_TEXT_LIMITS.line) && words(o.lost, CARD_TEXT_LIMITS.name)
                ? { kind: 'stage', line: o.line, lost: o.lost } : null;
        case 'door':
            return shape(o, []) ? { kind: 'door' } : null;
        default:
            return null;
    }
}

export function readCardData(v: unknown): CardData | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (o.kind === 'drawing') return readDrawing(o);
    if (o.kind !== 'five') return readOther(o);
    if (Object.keys(o).sort().join() !== 'day,kind,lang,no,rows,streak') return null;
    if (!whole(o.day, 1, 1_000_000) || !whole(o.no, 0, 1_000_000) || !whole(o.streak, 0, 100_000)) return null;
    if (!CARD_DATA_LANGS.includes(o.lang as CardDataLang)) return null;
    const rows = o.rows;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 6 || !rows.every(r => typeof r === 'string' && /^[012]{5}$/.test(r))) return null;
    return { kind: 'five', day: o.day, no: o.no, lang: o.lang as CardDataLang, rows: [...(rows as string[])], streak: o.streak };
}
