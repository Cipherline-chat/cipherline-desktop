//! Two clipboard reads at once crash the app silently, so nothing but `clipboard_host.rs` may open it.

use std::path::Path;

fn walk(dir: &Path, found: &mut Vec<String>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            walk(&path, found);
        } else if path.extension().is_some_and(|e| e == "rs") && !path.ends_with("clipboard_host.rs") {
            if std::fs::read_to_string(&path).unwrap().contains("arboard::Clipboard") {
                found.push(path.display().to_string());
            }
        }
    }
}

#[test]
fn the_clipboard_is_only_opened_through_clipboard_host() {
    let mut found = Vec::new();
    walk(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut found);
    assert!(found.is_empty(), "use clipboard_host::with instead: {found:?}");
}
