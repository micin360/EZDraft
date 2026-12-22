fn main() {
    // The app's own commands (src/localfile.rs, D-075) are allowed only where a capability grants
    // them (capabilities/default.json – the app's windows: main, w-*, D-161).
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["local_write", "local_rename", "pick_folder", "grant_folder", "take_launch", "new_window", "library_list", "library_add", "library_remove"])),
    )
    .expect("failed to run tauri-build");
}
