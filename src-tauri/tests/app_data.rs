//! D-164: the app's own data is denied to the page's fs plugin (the capability) and to the app's own
//! commands – reading and writing (the plugin checks one scope for both), also under a wider grant.
//!
//! An integration test (not in src/lib.rs): `tauri::test::mock_app` links the Common Controls v6 import, and
//! only test targets get that manifest (build.rs) – the app's binary is never touched.
use aidraft_lib::{fixed_scope, project_allowed, APP_DATA};
use tauri::Manager;

#[test]
fn the_app_data_is_never_the_page_s() {
    let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
    let scope = cap["permissions"].as_array().unwrap().iter().find(|p| p["identifier"] == "fs:scope").unwrap();
    let deny: Vec<String> = scope["deny"].as_array().unwrap().iter().map(|a| a["path"].as_str().unwrap().to_string()).collect();
    assert_eq!(deny, APP_DATA, "the capability denies the same folders");
    let app = tauri::test::mock_app();
    // A wide folder granted (the home, a disk – D-126 allows it after the warning), and the denial.
    let wide = tauri::scope::fs::Scope::new(
        &app,
        &tauri::utils::config::FsScope::Scope { allow: vec!["$HOME/**".into(), "$APPDATA/..".into()], deny: deny.iter().map(Into::into).collect(), require_literal_leading_dot: Some(true) },
    )
    .unwrap();
    let paths = app.path();
    let own: Vec<std::path::PathBuf> = [paths.app_config_dir(), paths.app_data_dir(), paths.app_local_data_dir(), paths.app_cache_dir(), paths.app_log_dir()].into_iter().map(|d| d.unwrap()).collect();
    for d in &own {
        for f in ["libraries.json", "locks/v1-0.lock", "a/b.json"] {
            assert!(!wide.is_allowed(d.join(f)), "{}", d.join(f).display());
        }
    }
    let home = paths.home_dir().unwrap();
    assert!(wide.is_allowed(home.join("Scénáře").join("Film.json")), "the rest of the grant stays");
    // The app's own commands (local_write / local_rename): never there, whatever was granted.
    let own_scope = tauri::scope::fs::Scope::new(&app, &fixed_scope(APP_DATA)).unwrap();
    for d in &own {
        assert!(!project_allowed(&own_scope, &d.join("libraries.json"), |_| true), "{}", d.display());
    }
    assert!(project_allowed(&own_scope, &home.join("Scénáře").join("Film.json"), |_| true));
    assert!(!project_allowed(&own_scope, &home.join("Scénáře").join("Film.json"), |_| false));
}
