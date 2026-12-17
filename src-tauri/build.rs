fn main() {
    // The app's own commands (src/localfile.rs, D-075) are allowed only where a capability grants
    // them (capabilities/default.json – the main window).
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["local_write", "local_rename", "pick_folder", "grant_folder"])),
    )
    .expect("failed to run tauri-build");
}
