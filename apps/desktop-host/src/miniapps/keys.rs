//! Contract 4.6 on Next: when Enter or Space is the member's press. The twin of
//! `apps/desktop/electron/miniapps/member-input.ts`. The Windows shell (`src/miniapps_host.rs`) reads which keys are held,
//! only while an app is open and Cipherline is in front, and feeds them here. Which key was typed is never kept.
//!
//! One difference from Electron: this cannot tell which web view has the keyboard. The renderer does that part (a press
//! counts only while the app's frame holds focus, and never for a key Cipherline's own page saw).

/// Virtual-key codes that write or delete something: Backspace, Insert, Delete, digits, letters, the number pad,
/// punctuation, and the codes of an input method and of injected text.
pub const TYPING_KEYS: [u16; 69] = [
    0x08, 0x2D, 0x2E, //
    0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, //
    0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4A, 0x4B, 0x4C, 0x4D, 0x4E, 0x4F, 0x50,
    0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5A, //
    0x60, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6A, 0x6B, 0x6D, 0x6E,
    0x6F, //
    0xBA, 0xBB, 0xBC, 0xBD, 0xBE, 0xBF, 0xC0, 0xDB, 0xDC, 0xDD, 0xDE, 0xDF, 0xE2, 0xE5, 0xE7,
];

/// What is held at one look.
#[derive(Debug, Default, Clone, Copy)]
pub struct Held {
    pub tab: bool,
    /// Enter or Space.
    pub confirm: bool,
    /// Any of [`TYPING_KEYS`].
    pub typing: bool,
    /// Ctrl, Alt or the Windows key.
    pub shortcut: bool,
    /// Any mouse button.
    pub mouse: bool,
}

/// What that look showed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Seen {
    /// A key went down.
    pub key: bool,
    /// Enter or Space went down as the member's press: after Tab, with nothing typed or clicked since.
    pub press: bool,
}

#[derive(Debug, Default)]
pub struct KeyWatch {
    tabbed: bool,
    was: Held,
}

impl KeyWatch {
    pub fn look(&mut self, now: Held) -> Seen {
        // Only a key going down counts, so a held key is one press.
        let tab = now.tab && !self.was.tab;
        let confirm = now.confirm && !self.was.confirm;
        let typing = now.typing && !self.was.typing;
        self.was = now;
        if now.mouse || now.typing || (now.shortcut && (tab || confirm)) {
            self.tabbed = false;
        } else if tab {
            self.tabbed = true;
        }
        Seen {
            key: tab || confirm || typing,
            press: confirm && self.tabbed && !now.shortcut,
        }
    }

    /// Cipherline is not in front, or no app is open: nothing carries over.
    pub fn away(&mut self) {
        *self = Self::default();
    }
}

/// The left mouse button, one look at a time. A click can go down and up between two looks (a touchpad tap, injected
/// input); `GetAsyncKeyState`'s "pressed since the last read" bit still shows it.
#[derive(Debug, Default)]
pub struct Button {
    was_down: bool,
    /// The last look was one tick ago, so the "since" bit is about now.
    primed: bool,
}

impl Button {
    /// True when the button was pressed since the last look.
    pub fn look(&mut self, down: bool, since_last: bool) -> bool {
        let pressed = !self.was_down && (down || (self.primed && since_last));
        self.was_down = down;
        self.primed = true;
        pressed
    }

    /// No app is open: nothing carries over.
    pub fn away(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_click_counts_once() {
        let mut b = Button::default();
        assert!(!b.look(false, true), "a press from before anybody looked");
        assert!(b.look(true, true));
        assert!(!b.look(true, false), "held");
        assert!(!b.look(false, false));
        // Down and up between two looks.
        assert!(b.look(false, true));
        assert!(!b.look(false, false));
        assert!(b.look(false, true), "and the next one");
        b.away();
        assert!(!b.look(false, true));
    }

    const NONE: Held = Held {
        tab: false,
        confirm: false,
        typing: false,
        shortcut: false,
        mouse: false,
    };
    const TAB: Held = Held { tab: true, ..NONE };
    const CONFIRM: Held = Held {
        confirm: true,
        ..NONE
    };
    const TYPING: Held = Held {
        typing: true,
        ..NONE
    };
    const MOUSE: Held = Held {
        mouse: true,
        ..NONE
    };

    /// Each entry is one key going down and up again; true where the last one counted.
    fn last(keys: &[Held]) -> bool {
        let mut w = KeyWatch::default();
        let mut press = false;
        for &k in keys {
            press = w.look(k).press;
            w.look(NONE);
        }
        press
    }

    #[test]
    fn counts_enter_and_space_after_tab_only() {
        assert!(last(&[TAB, CONFIRM]));
        assert!(last(&[TAB, CONFIRM, CONFIRM]), "the same button again");
        assert!(!last(&[CONFIRM]));
        assert!(!last(&[TAB]));
    }

    #[test]
    fn never_counts_while_writing_or_after_the_mouse() {
        assert!(!last(&[TAB, TYPING, CONFIRM]));
        assert!(!last(&[TYPING, CONFIRM]));
        assert!(!last(&[TAB, MOUSE, CONFIRM]));
        // Typing fast: the letter is still down when Space goes down.
        let mut w = KeyWatch::default();
        w.look(TAB);
        w.look(TYPING);
        assert!(
            !w.look(Held {
                confirm: true,
                typing: true,
                ..NONE
            })
            .press
        );
    }

    #[test]
    fn a_held_key_is_one_press_and_a_shortcut_is_none() {
        let mut w = KeyWatch::default();
        w.look(TAB);
        w.look(NONE);
        assert!(w.look(CONFIRM).press);
        for _ in 0..50 {
            assert_eq!(w.look(CONFIRM), Seen::default());
        }
        assert!(!last(&[
            TAB,
            Held {
                shortcut: true,
                ..CONFIRM
            }
        ]));
        assert!(
            !last(&[
                Held {
                    shortcut: true,
                    ..TAB
                },
                CONFIRM
            ]),
            "Ctrl+Tab is a shortcut"
        );
    }

    #[test]
    fn leaving_the_window_forgets() {
        let mut w = KeyWatch::default();
        w.look(TAB);
        w.away();
        assert!(!w.look(CONFIRM).press);
    }

    #[test]
    fn typing_keys_hold_no_key_that_only_moves_or_confirms() {
        for k in [
            0x09u16, 0x0D, 0x20, 0x10, 0x11, 0x12, 0x1B, 0x25, 0x26, 0x27, 0x28, 0x21, 0x22, 0x23,
            0x24, 0x5B, 0x5C,
        ] {
            assert!(!TYPING_KEYS.contains(&k), "{k:#x}");
        }
    }
}
