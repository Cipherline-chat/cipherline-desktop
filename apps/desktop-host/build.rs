fn main() {
    // Every command is ACL-gated: AppManifest generates an `allow-<command>`
    // permission per command, and only what capabilities/main.json grants is
    // callable — from the listed renderer origins only.
    #[cfg(feature = "shell")]
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["cl_call", "cl_bytes", "cl_put", "cl_host", "cl_near_key"]),
    ))
    .expect("tauri-build");
}
