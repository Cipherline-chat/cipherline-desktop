//! What a native yes/no box answered. Every security prompt is "no" unless the
//! person pressed the approving button: Cancel, Esc, the close box and a box
//! that failed to open are all "no".
//!
//! On Windows `rfd` is built without `common-controls-v6`, so its custom button
//! labels never come back (it answers plain `Ok` / `Cancel`) and it cannot pick
//! the default button. The shell therefore calls `MessageBoxW` itself, with
//! Cancel as the default, and names what each button does in the text.

/// Win32 `IDOK`.
pub const MESSAGE_BOX_OK: i32 = 1;

/// A `MessageBoxW(MB_OKCANCEL)` result. `IDCANCEL` (2, also Esc and the close box) and 0 (failure) are "no".
pub fn message_box_is_yes(code: i32) -> bool {
    code == MESSAGE_BOX_OK
}

/// A labelled dialog's result (macOS / Linux): only the approving label is "yes".
pub fn label_is_yes(label: Option<&str>, yes: &str) -> bool {
    label == Some(yes)
}

/// The Windows body text: its buttons can only read "OK" and "Cancel" — in the WINDOWS
/// display language, which may differ from the app's — so the text names them with
/// the labels Windows itself puts on them (`ok`/`cancel`, from MB_GetString).
pub fn message_box_text(text: &str, yes: &str, no: &str, ok: &str, cancel: &str) -> String {
    format!("{text}\n\n{ok}: {yes}\n{cancel}: {no}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_ok_is_yes() {
        assert!(message_box_is_yes(1));
        for code in [0, 2, 3, 4, 5, 6, 7, -1] {
            assert!(!message_box_is_yes(code), "{code}");
        }
    }

    #[test]
    fn only_the_approving_label_is_yes() {
        assert!(label_is_yes(Some("Approve"), "Approve"));
        for l in [None, Some("Cancel"), Some("Ok"), Some("approve"), Some("")] {
            assert!(!label_is_yes(l, "Approve"), "{l:?}");
        }
    }

    #[test]
    fn the_text_names_both_buttons() {
        assert_eq!(message_box_text("Sure?", "Show key", "Cancel", "OK", "Cancel"), "Sure?\n\nOK: Show key\nCancel: Cancel");
        assert_eq!(message_box_text("Sicher?", "Schlüssel zeigen", "Abbrechen", "OK", "Abbrechen"), "Sicher?\n\nOK: Schlüssel zeigen\nAbbrechen: Abbrechen");
    }
}
