fn main() {
    // The app's own commands (src/localfile.rs, D-075) are allowed only where a capability grants
    // them (capabilities/default.json – the app's windows: main, w-*, D-161; the keychain and Zotero's
    // commands and the machine translation's (D-196) only on the desktop – capabilities/desktop.json, D-193).
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["local_write", "local_rename", "pick_folder", "grant_folder", "take_launch", "new_window", "library_list", "library_add", "library_remove", "update_status", "update_check", "update_install", "update_restart_cancel", "crash_take", "crash_clear", "open_mail", "secret_set", "secret_delete", "secret_has", "zotero_get", "mt_translate", "window_ready", "theme_set"])),
    )
    .expect("failed to run tauri-build");
    test_manifest();
}

/// The test binary (`cargo test`, D-164's test with `tauri::test::mock_app`) gets the Common Controls v6
/// manifest the app's binary already has from tauri-build: without it Windows refuses to start it
/// (STATUS_ENTRYPOINT_NOT_FOUND). Test targets only – the app's binary is never touched.
fn test_manifest() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") || std::env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc") {
        return;
    }
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR")).join("test-manifest.xml");
    std::fs::write(
        &out,
        r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*" />
    </dependentAssembly>
  </dependency>
</assembly>
"#,
    )
    .expect("test manifest");
    println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}", out.display());
}
