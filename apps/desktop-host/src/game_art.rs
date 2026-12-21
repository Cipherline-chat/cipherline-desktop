//! The picture and launcher of the detected game — the pure half of
//! `apps/desktop/electron/game-art.ts` (same rules, same test vectors). The
//! executable's path is used to find the icon and the launcher and goes
//! nowhere else; the renderer gets `{ name, icon, store, appId }`.

/// Launcher folders, checked in this order (game-art.ts LAUNCHER_DIRS).
const LAUNCHER_DIRS: &[(&str, &[&str])] = &[
    ("steam", &["/steamapps/common/"]),
    ("epic", &["/epic games/", "/epicgames/"]),
    ("riot", &["/riot games/"]),
    ("battlenet", &["/battle.net/", "/blizzard entertainment/"]),
    ("xbox", &["/windowsapps/", "/xboxgames/"]),
    ("ea", &["/ea games/", "/electronic arts/", "/ea desktop/", "/origin games/"]),
    ("ubisoft", &["/ubisoft game launcher/", "/ubisoft/ubisoft game launcher/"]),
    ("gog", &["/gog galaxy/games/", "/gog games/"]),
];

/// The launcher whose games folder `exe_path` sits in, or None.
pub fn classify_store(exe_path: &str) -> Option<&'static str> {
    let p = format!("/{}", exe_path.replace('\\', "/").to_lowercase().trim_start_matches('/'));
    LAUNCHER_DIRS.iter().find(|(_, dirs)| dirs.iter().any(|d| p.contains(d))).map(|(s, _)| *s)
}

/// Process names come from the process list; refuse anything odd.
pub fn is_safe_process_name(n: &str) -> bool {
    let len = n.chars().count();
    (1..=100).contains(&len) && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || " .+()'-".contains(c))
}

/// A plausible absolute Windows executable path, no control characters.
pub fn read_exe_path(line: &str) -> Option<String> {
    let p = line.trim();
    if p.len() < 5 || p.len() > 520 || p.chars().any(|c| (c as u32) < 0x20) {
        return None;
    }
    let re = regex::Regex::new(r#"(?i)^[A-Za-z]:\\[^<>"|?*]+\.exe$"#).unwrap();
    re.is_match(p).then(|| p.to_string())
}

/// Minecraft Java runs as java(w).exe: its launcher's icon is the right one.
pub fn minecraft_launcher_candidates(program_files_x86: Option<&str>, program_files: Option<&str>, local_app_data: Option<&str>) -> Vec<String> {
    let local = local_app_data.map(|l| format!("{l}\\Programs"));
    [program_files_x86.map(str::to_string), program_files.map(str::to_string), local]
        .into_iter()
        .flatten()
        .filter(|d| !d.is_empty())
        .map(|d| format!("{d}\\Minecraft Launcher\\MinecraftLauncher.exe"))
        .collect()
}

/// An icon larger than this (as a data URL) is dropped (src/utils/gameArt.ts).
pub const ICON_MAX_CHARS: usize = 100_000;
pub const ICON_PX: u32 = 128;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_store_matches_electron_vectors() {
        let cases = [
            (r"C:\Program Files (x86)\Steam\steamapps\common\BeamNG.drive\x.exe", "steam"),
            (r"D:\SteamLibrary\steamapps\common\Rust\Rust.exe", "steam"),
            (r"C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\FortniteClient-Win64-Shipping.exe", "epic"),
            (r"C:\Riot Games\VALORANT\live\ShooterGame\Binaries\Win64\VALORANT-Win64-Shipping.exe", "riot"),
            (r"C:\Riot Games\League of Legends\Game\League of Legends.exe", "riot"),
            (r"C:\Program Files (x86)\Battle.net\Battle.net.exe", "battlenet"),
            (r"C:\Program Files\Blizzard Entertainment\Hearthstone\Hearthstone.exe", "battlenet"),
            (r"C:\Program Files\WindowsApps\Microsoft.254428597.Forza_1.0_x64__8wekyb3d8bbwe\forza.exe", "xbox"),
            (r"C:\XboxGames\Halo\Content\haloinfinite.exe", "xbox"),
            (r"C:\Program Files\EA Games\Battlefield 2042\BF2042.exe", "ea"),
            (r"C:\Program Files\Electronic Arts\EA Desktop\EA Desktop\EADesktop.exe", "ea"),
            (r"C:\Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games\Far Cry 6\FarCry6.exe", "ubisoft"),
            (r"C:\GOG Galaxy\Games\Witcher 3\witcher3.exe", "gog"),
            (r"C:\GOG Games\Witcher 3\witcher3.exe", "gog"),
            ("/home/me/.local/share/Steam/steamapps/common/Dota 2/game/bin/dota2", "steam"),
        ];
        for (p, want) in cases {
            assert_eq!(classify_store(p), Some(want), "{p}");
        }
        for p in [r"C:\Games\Cool Game\cool.exe", r"C:\Users\me\Downloads\steamapps-notes\a.exe", r"C:\Program Files\Epic Gamesy\a.exe", ""] {
            assert_eq!(classify_store(p), None, "{p}");
        }
    }

    #[test]
    fn process_names_and_paths_like_electron() {
        for n in ["beamng.drive.x64", "league of legends", "don't starve", "forzahorizon5", "r5apex"] {
            assert!(is_safe_process_name(n), "{n}");
        }
        let long = "x".repeat(101);
        for n in ["a;b", "a\"b", "a`b", "a$b", "a|b", "a&b", "a\nb", "", long.as_str(), "a\\b", "a/b"] {
            assert!(!is_safe_process_name(n), "{n:?}");
        }
        assert_eq!(read_exe_path("C:\\Games\\a b\\x.exe\r").as_deref(), Some("C:\\Games\\a b\\x.exe"));
        assert_eq!(read_exe_path("C:\\Games\\x.EXE").as_deref(), Some("C:\\Games\\x.EXE"));
        let huge = format!("C:\\{}.exe", "a".repeat(600));
        for bad in ["", "x.exe", "\\\\server\\share\\x.exe", "C:\\a\\b.dll", "C:\\a\\b\u{7}.exe", "C:\\a\"b.exe", huge.as_str(), "Access is denied"] {
            assert_eq!(read_exe_path(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn minecraft_candidates() {
        assert_eq!(
            minecraft_launcher_candidates(Some(r"C:\PF86"), None, Some(r"C:\U\L")),
            vec![r"C:\PF86\Minecraft Launcher\MinecraftLauncher.exe".to_string(), r"C:\U\L\Programs\Minecraft Launcher\MinecraftLauncher.exe".to_string()]
        );
    }
}
