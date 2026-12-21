//! The page's right-click menu, Electron's way (main.ts `context-menu`): spelling suggestions for a misspelled
//! word (with "Add to dictionary"), then Cut / Copy / Paste / Select all where they apply, and nothing else.
//! WebView2's default menu would also offer Back, Reload, Save as, Print, Share, Inspect...: none of those
//! exist in Electron, and on a chat app they only break things. A right-click with nothing left shows no menu.
//!
//! Pure: [`plan`] gets the default menu's items as (name, is_separator) and answers which indices to remove.

/// WebView2's unlocalised item names that Electron's menu also has.
pub fn keep(name: &str) -> bool {
    matches!(name, "spellCheck" | "cut" | "copy" | "paste" | "selectAll" | "addToDictionary") || name.starts_with("spellCheck")
}

/// Indices (ascending) to remove so the kept items stay in order with no leading, trailing or doubled separators.
pub fn plan(items: &[(String, bool)]) -> Vec<usize> {
    let mut remove = vec![];
    let mut last_kept_sep = true; // a separator first is dropped
    for (i, (name, sep)) in items.iter().enumerate() {
        if *sep {
            if last_kept_sep {
                remove.push(i);
            } else {
                last_kept_sep = true;
            }
        } else if keep(name) {
            last_kept_sep = false;
        } else {
            remove.push(i);
        }
    }
    // A trailing separator (and any run of them) goes.
    for (i, (_, sep)) in items.iter().enumerate().rev() {
        if remove.contains(&i) {
            continue;
        }
        if *sep {
            remove.push(i);
        } else {
            break;
        }
    }
    remove.sort_unstable();
    remove
}

#[cfg(test)]
mod tests {
    use super::*;
    fn m(v: &[&str]) -> Vec<(String, bool)> {
        v.iter().map(|n| ((*n).to_owned(), *n == "-")).collect()
    }

    #[test]
    fn keeps_spelling_and_edit_actions_only() {
        let items = m(&["spellCheck", "spellCheck", "-", "addToDictionary", "-", "emoji", "-", "undo", "cut", "copy", "paste", "selectAll", "-", "inspectElement"]);
        let rm = plan(&items);
        let left: Vec<&str> = items.iter().enumerate().filter(|(i, _)| !rm.contains(i)).map(|(_, (n, _))| n.as_str()).collect();
        assert_eq!(left, ["spellCheck", "spellCheck", "-", "addToDictionary", "-", "cut", "copy", "paste", "selectAll"]);
    }

    #[test]
    fn page_background_menu_becomes_empty() {
        let items = m(&["back", "forward", "reload", "-", "saveAs", "print", "share", "-", "inspectElement"]);
        assert_eq!(plan(&items).len(), items.len());
    }

    #[test]
    fn a_selection_keeps_copy_only() {
        let items = m(&["copy", "copyLinkLocation", "-", "print", "-", "inspectElement"]);
        let rm = plan(&items);
        assert_eq!(rm, vec![1, 2, 3, 4, 5]);
    }
}
