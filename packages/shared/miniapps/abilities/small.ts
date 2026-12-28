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
    /** App keys: how many one app may publish. */
    APP_KEYS_MAX: 8,
} as const;
export const SmallErrors = [] as const;
export const APP_KEY_ID_RE = /^[a-z0-9_-]{1,32}$/;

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
        /**
         * The app's keys, by name. The member picks the key for each in Settings → Keybinds (none is set for them), and the
         * app is told when one goes down and up, also while another program has focus. The app never learns which key it is.
         * Each call replaces the list. `on` false: this device has no app keys.
         */
        'keys.set': {
            params: s.obj({ keys: s.arr(s.obj({ id: s.str({ re: APP_KEY_ID_RE }), label: s.str({ min: 1, max: 40 }) }), { max: SmallLimits.APP_KEYS_MAX }) }),
            result: s.obj({ on: s.bool }),
        },
    },
    events: {
        /** A key the member set went down or up. */
        'keys.state': s.obj({ id: s.str({ re: APP_KEY_ID_RE }), down: s.bool }),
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
    features: ['ui.copy', 'gamepad', 'card.live', 'ui.saveFile.calendar', 'keys'],
};
