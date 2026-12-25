/**
 * Game controllers (contract §42). The app's frame may not read them itself (`gamepad 'none'`, bridge/keyboardGuard.ts):
 * the host reads them and passes on buttons and axes of the standard layout only, and only while the app has the keyboard.
 * Controller names and ids never cross: they name the model, which helps tell computers apart.
 */
import { Miniapps } from '@cipherline/shared';

export interface PadState { i: number; buttons: number[]; axes: number[] }
type RawPad = { index: number; mapping: string; connected: boolean; buttons: ReadonlyArray<{ value: number; pressed: boolean }>; axes: readonly number[] } | null;

const DEAD = 0.08; // sticks at rest drift a little
const { GAMEPADS_MAX, GAMEPAD_BUTTONS, GAMEPAD_AXES } = Miniapps.SmallLimits;

export function readPads(raw: ReadonlyArray<RawPad>): PadState[] {
    const out: PadState[] = [];
    for (const p of raw) {
        if (!p || !p.connected || p.mapping !== 'standard' || out.length >= GAMEPADS_MAX) continue;
        out.push({
            i: out.length,
            buttons: p.buttons.slice(0, GAMEPAD_BUTTONS).map((b) => Math.round(Math.max(0, Math.min(1, b.value || (b.pressed ? 1 : 0))) * 100)),
            axes: p.axes.slice(0, GAMEPAD_AXES).map((a) => (Math.abs(a) < DEAD || !Number.isFinite(a) ? 0 : Math.round(Math.max(-1, Math.min(1, a)) * 100))),
        });
    }
    return out;
}

const at = (pads: PadState[]) => pads.some((p) => p.buttons.some((b) => b > 0) || p.axes.some((a) => a !== 0));

export interface GamepadDeps {
    read: () => ReadonlyArray<RawPad>;
    hasKeyboard: () => boolean;
    send: (pads: PadState[]) => void;
}

/** About 30 times a second; only changes are sent. Returns the stop. */
export function watchGamepads(d: GamepadDeps): () => void {
    let last = '[]';
    let held = false;
    const tick = () => {
        // Without the keyboard the app hears one "let go" if something was held, and then nothing.
        const pads = d.hasKeyboard() ? readPads(d.read()) : [];
        const now = JSON.stringify(pads);
        if (now === last) return;
        if (!d.hasKeyboard() && !held) return;
        last = now;
        held = at(pads);
        d.send(pads);
    };
    const timer = setInterval(tick, 33);
    return () => clearInterval(timer);
}
