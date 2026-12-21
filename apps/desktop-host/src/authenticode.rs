//! "Is this .exe one of ours?", asked just before the host runs a program it did not
//! start from its own install: the downloaded update installer (`update_host.rs`) and
//! Electron's uninstaller (`handover_host.rs`).
//!
//! The rule is Electron's (`electron/authenticode-verify.ts`): Windows must say the
//! Authenticode signature is valid (`WinVerifyTrust`, the same call `win-helper.exe
//! verify` makes, no revocation fetch), and the signer's common name must equal
//! [`PUBLISHER`]. Anything else, including "the check could not run", refuses.
//!
//! Enforced only in a signed build: CI sets `CL_NEXT_SIGNED_BUILD=1` when it signs
//! with Azure Artifact Signing (`build-next-windows.yml`). A local or unsigned CI build
//! has nothing signed to hold a file to, so it logs and carries on.
//!
//! [`open_locked`] is the other half: the caller keeps that handle while it checks and
//! launches the file, so what runs is what was checked.

use std::fs::File;
use std::path::{Path, PathBuf};

/// `--config.win.azureSignOptions.publisherName` in the Electron release workflows.
pub const PUBLISHER: &str = "Cipherline LLC";

/// Whether this build refuses files that are not signed by [`PUBLISHER`].
pub const SIGNED_BUILD: bool = match option_env!("CL_NEXT_SIGNED_BUILD") {
    Some(v) => matches!(v.as_bytes(), b"1"),
    None => false,
};

/// The verdict on `WinVerifyTrust`'s result and the signer's common name.
pub fn judge(trust: u32, signer_cn: Option<&str>) -> Result<(), String> {
    if trust != 0 {
        return Err(format!("signature not valid (0x{trust:08X})"));
    }
    match signer_cn {
        Some(PUBLISHER) => Ok(()),
        Some(other) => Err(format!("signed by someone else ({other:?})")),
        None => Err("no signer name".into()),
    }
}

/// `\\?\C:\x` → `C:\x` (what `canonicalize` returns, in the form the shell accepts).
/// Other verbatim forms (UNC, volume GUIDs) are refused.
pub fn plain_drive_path(p: &str) -> Option<&str> {
    let p = p.strip_prefix(r"\\?\").unwrap_or(p);
    let b = p.as_bytes();
    (b.len() > 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\').then_some(p)
}

/// Opens `path` for reading so that, until the handle is dropped, nobody can write,
/// rename or delete the file (share mode: read only). Returns the resolved path to
/// launch: links and junctions are resolved first, and the folders above an open file
/// cannot be renamed, so that path keeps naming the checked bytes.
#[cfg(windows)]
pub fn open_locked(path: &Path) -> std::io::Result<(File, PathBuf)> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    const FILE_SHARE_READ: u32 = 0x1;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    let refuse = |why| std::io::Error::new(std::io::ErrorKind::InvalidInput, why);
    let full = std::fs::canonicalize(path)?;
    let full = PathBuf::from(full.to_str().and_then(plain_drive_path).ok_or_else(|| refuse("not a local drive path"))?);
    let file = std::fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(&full)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(refuse("not a plain file"));
    }
    Ok((file, full))
}

#[cfg(not(windows))]
pub fn open_locked(path: &Path) -> std::io::Result<(File, PathBuf)> {
    Ok((File::open(path)?, path.to_path_buf()))
}

/// Refuses `path` (open as `file`) unless it passes [`judge`]. A no-op in unsigned builds.
pub fn require(path: &Path, file: &File) -> Result<(), String> {
    if !SIGNED_BUILD {
        crate::hlog!("authenticode: unsigned build, signature not checked");
        return Ok(());
    }
    let (trust, signer) = query(path, file);
    judge(trust, signer.as_deref())
}

/// `(WinVerifyTrust result, signer CN)` for the embedded signature.
#[cfg(windows)]
fn query(path: &Path, file: &File) -> (u32, Option<String>) {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::AsRawHandle;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HANDLE, HWND, INVALID_HANDLE_VALUE};
    use windows::Win32::Security::Cryptography::{szOID_COMMON_NAME, CertGetNameStringW, CERT_NAME_ATTR_TYPE};
    use windows::Win32::Security::WinTrust::*;

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: every pointer handed to WinTrust outlives both calls; the signer pointers
    // are only read between VERIFY and CLOSE.
    unsafe {
        let mut info = WINTRUST_FILE_INFO {
            cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
            pcwszFilePath: PCWSTR(wide.as_ptr()),
            hFile: HANDLE(file.as_raw_handle()),
            ..Default::default()
        };
        let mut data = WINTRUST_DATA {
            cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
            dwUIChoice: WTD_UI_NONE,
            fdwRevocationChecks: WTD_REVOKE_NONE,
            dwUnionChoice: WTD_CHOICE_FILE,
            Anonymous: WINTRUST_DATA_0 { pFile: &mut info },
            dwStateAction: WTD_STATEACTION_VERIFY,
            ..Default::default()
        };
        let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
        let hwnd = HWND(INVALID_HANDLE_VALUE.0 as *mut _); // no UI
        let trust = WinVerifyTrust(hwnd, &mut action, (&mut data as *mut WINTRUST_DATA).cast()) as u32;
        let mut signer = None;
        let provider = WTHelperProvDataFromStateData(HANDLE(data.hWVTStateData.0));
        if !provider.is_null() {
            let sg = WTHelperGetProvSignerFromChain(provider, 0, false, 0);
            if !sg.is_null() {
                let cert = WTHelperGetProvCertFromChain(sg, 0);
                if !cert.is_null() && !(*cert).pCert.is_null() {
                    let mut buf = [0u16; 256];
                    let n = CertGetNameStringW((*cert).pCert, CERT_NAME_ATTR_TYPE, 0, Some(szOID_COMMON_NAME.0.cast()), Some(&mut buf));
                    // `n` counts the NUL; 1 means "no such attribute". A name that fills the buffer was cut off.
                    if n > 1 && (n as usize) < buf.len() {
                        signer = Some(String::from_utf16_lossy(&buf[..n as usize - 1]));
                    }
                }
            }
        }
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        let _ = WinVerifyTrust(hwnd, &mut action, (&mut data as *mut WINTRUST_DATA).cast());
        (trust, signer)
    }
}

#[cfg(not(windows))]
fn query(_path: &Path, _file: &File) -> (u32, Option<String>) {
    (1, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_valid_signature_by_the_publisher_passes() {
        assert!(judge(0, Some("Cipherline LLC")).is_ok());
        // not signed / bad digest / untrusted root, even with the right name
        for trust in [0x800B_0100, 0x8009_6010, 0x800B_0109, 1] {
            assert!(judge(trust, Some("Cipherline LLC")).is_err(), "{trust:08X}");
        }
        for cn in [None, Some(""), Some("Cipherline"), Some("cipherline llc"), Some("Cipherline LLC "), Some("Cipherline LLC Ltd"), Some("Evil Corp")] {
            assert!(judge(0, cn).is_err(), "{cn:?}");
        }
    }

    #[test]
    fn verbatim_prefix_comes_off_drive_paths_only() {
        assert_eq!(plain_drive_path(r"\\?\C:\Users\a\x.exe"), Some(r"C:\Users\a\x.exe"));
        assert_eq!(plain_drive_path(r"D:\x.exe"), Some(r"D:\x.exe"));
        for bad in [r"\\?\UNC\server\share\x.exe", r"\\server\share\x.exe", r"\\?\Volume{abc}\x.exe", r"C:x.exe", "x.exe", ""] {
            assert_eq!(plain_drive_path(bad), None, "{bad}");
        }
    }
}
