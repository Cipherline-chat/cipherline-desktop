/**
 * §42 Small ones: the copy button, game controllers, live cards and calendar files. No capability. `card.live` is a word
 * for `chat.postCard`; calendar files are one more kind of `ui.saveFile` (`savefile.ts`).
 */
import { s } from '../schema';
import { HELPER_NAME_RE } from './helper';
import { OPAQUE_ID_RE } from '../ids';
import type { AbilityContract } from './types';

export const SmallLimits = {
    /** UTF-8 bytes; the host checks. */
    COPY_BYTES_MAX: 64 * 1024,
    LIVE_CARD_EVERY_MS: 5_000,
    /** The standard mapping: 17 buttons, 4 axes. */
    GAMEPADS_MAX: 4,
    GAMEPAD_BUTTONS: 17,
    GAMEPAD_AXES: 4,
} as const;
export const SmallErrors = [] as const;

/** `chat.postCard` `live`: the card follows this helper state value while it is on screen. Only with `card.live` and `helper`. */
export const LiveCardSchema = s.obj({ helper: s.str({ re: OPAQUE_ID_RE }), name: s.str({ re: HELPER_NAME_RE }) }, ['helper']);

export const smallContract: AbilityContract = {
    name: 'small',
    capabilities: [],
    methods: {
        /** Writing only: there is no way to read the clipboard. */
        'ui.copy': { params: s.obj({ text: s.str({ min: 1, max: SmallLimits.COPY_BYTES_MAX }) }), result: s.obj({ copied: s.bool }) },
        /**
         * Game controllers, passed on by the host (the frame itself may not read them): while on, `gamepad.state` follows
         * whenever something changes AND the app has the keyboard. No controller names or ids.
         */
        'gamepad.watch': { params: s.obj({ on: s.bool }), result: s.obj({ on: s.bool }) },
    },
    events: {
        /** Standard mapping only. `buttons` 0-100, `axes` -100 to 100. An empty list: nothing connected, or let go of. */
        'gamepad.state': s.obj({
            pads: s.arr(s.obj({
                i: s.int(0, SmallLimits.GAMEPADS_MAX - 1),
                buttons: s.arr(s.int(0, 100), { max: SmallLimits.GAMEPAD_BUTTONS }),
                axes: s.arr(s.int(-100, 100), { max: SmallLimits.GAMEPAD_AXES }),
            }), { max: SmallLimits.GAMEPADS_MAX }),
        }),
    },
    press: ['ui.copy'],
    person: [],
    features: ['ui.copy', 'gamepad', 'card.live', 'ui.saveFile.calendar'],
};
