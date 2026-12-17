mod localfile;

use tauri::Manager;

// Shared entry point for desktop (main.rs) and mobile (iOS / iPadOS) builds.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .manage(PickedFolder::default())
        .invoke_handler(tauri::generate_handler![local_write, local_rename, pick_folder, grant_folder]);

    // Loopback server for the Google OAuth redirect (desktop only; iPadOS needs a custom URL scheme).
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_oauth::init());

    let builder = builder.setup(|app| {
        // Unusable patterns (e.g. an odd folder name): nothing allowed but picked paths – never a failed start.
        let fixed = tauri::scope::fs::Scope::new(app, &fixed_scope(PROJECT_SCOPE))
            .or_else(|_| tauri::scope::fs::Scope::new(app, &fixed_scope(&[])))?;
        app.manage(ProjectScope(fixed));
        #[cfg(desktop)]
        if let Some(win) = app.get_webview_window("main") {
            fit_to_work_area(&win);
        }
        Ok(())
    });

    builder
        .run(tauri::generate_context!())
        .expect("error while running AIDraft");
}

/// Keeps the window inside the monitor's work area (screen minus taskbar / dock),
/// so it never ends up under the Windows taskbar on smaller or scaled displays.
#[cfg(desktop)]
fn fit_to_work_area(win: &tauri::WebviewWindow) {
    let (Ok(Some(monitor)), Ok(outer), Ok(inner)) = (win.current_monitor(), win.outer_size(), win.inner_size()) else {
        return;
    };
    let area = monitor.work_area();
    // Room for the window frame + a small margin around it.
    let max_w = (area.size.width as f64 * 0.96) as u32;
    let max_h = (area.size.height as f64 * 0.96) as u32;
    if outer.width > max_w || outer.height > max_h {
        // set_size() sets the INNER size (without title bar and borders).
        let frame_w = outer.width.saturating_sub(inner.width);
        let frame_h = outer.height.saturating_sub(inner.height);
        let w = outer.width.min(max_w);
        let h = outer.height.min(max_h);
        let _ = win.set_size(tauri::PhysicalSize::new(w.saturating_sub(frame_w), h.saturating_sub(frame_h)));
        let _ = win.set_position(tauri::PhysicalPosition::new(
            area.position.x + ((area.size.width.saturating_sub(w)) / 2) as i32,
            area.position.y + ((area.size.height.saturating_sub(h)) / 2) as i32,
        ));
    }
}

// ------------------------------------------------------------------ local project files (#69, #70, D-075)

/// Where `local_write` / `local_rename` may touch a project file: the same folders as the fs plugin's
/// scope in capabilities/default.json (a test keeps them equal) – a command of the app doesn't get
/// the plugin's scope – plus the paths the user picked in a dialog (the plugin's runtime scope).
/// Only the usual places of documents: elsewhere (another disk, a synced folder) the user confirms
/// access once per run in a dialog (#115 – no access to the rest of the home folder, its hidden
/// folders or the app data of other programs).
const PROJECT_SCOPE: &[&str] = &["$DOCUMENT/**", "$DESKTOP/**", "$DOWNLOAD/**"];

/// The fixed scope: hidden folders and files (a leading dot) never matched by `**`, on Windows too
/// (its default is to match them) – the same rule as `plugins.fs.requireLiteralLeadingDot`.
fn fixed_scope(paths: &[&str]) -> tauri::utils::config::FsScope {
    tauri::utils::config::FsScope::Scope {
        allow: paths.iter().map(Into::into).collect(),
        deny: Vec::new(),
        require_literal_leading_dot: Some(true),
    }
}

struct ProjectScope(tauri::scope::fs::Scope);

/// How long a write waits for another app instance's write of the same file (it holds it for ms).
const LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// `encodeURIComponent` undone (the path travels in a header – ASCII only).
fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Whether the real path may be touched, and where the lock files are – taken before leaving the IPC thread.
fn project_access<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> (impl Fn(&std::path::Path) -> bool + Send + 'static, Option<std::path::PathBuf>) {
    use tauri_plugin_fs::FsExt;
    let fixed = app.state::<ProjectScope>().0.clone();
    let picked = app.fs_scope();
    let locks = app.path().app_local_data_dir().ok().map(|d| d.join("locks"));
    (move |p: &std::path::Path| fixed.is_allowed(p) || picked.is_allowed(p), locks)
}

/// Writes a project file under the OS lock, atomically, if the expected state still holds
/// (body: the content; headers: `dir`, `file` URI-encoded, `expect` = absent | exists | mtime:<ms> |
/// damaged:<ms>:<len>:<hash>:<label> – replace a damaged file, kept first as a copy, #27).
#[tauri::command]
async fn local_write<R: tauri::Runtime>(app: tauri::AppHandle<R>, request: tauri::ipc::Request<'_>) -> Result<serde_json::Value, String> {
    if cfg!(mobile) {
        // iPadOS: files picked in Files need the fs plugin's security-scoped access – it writes them.
        return Ok(serde_json::json!({ "kind": "unsupported" }));
    }
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("chybí obsah souboru".into());
    };
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).and_then(percent_decode);
    let (Some(dir), Some(file), Some(expect)) = (header("dir"), header("file"), header("expect").as_deref().and_then(localfile::Expect::parse)) else {
        return Err("neplatný požadavek".into());
    };
    let data = data.clone();
    let (allowed, lock_dir) = project_access(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let locks = localfile::Locks { dir: lock_dir.as_deref(), wait: LOCK_WAIT };
        localfile::write(&locks, std::path::Path::new(&dir), &file, &data, &expect, &allowed).map(|o| o.to_json())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

/// Renames a project (its folder to `to_dir` and its file to `to_file`, or only the file) under the
/// OS lock of its old path.
#[tauri::command]
async fn local_rename<R: tauri::Runtime>(app: tauri::AppHandle<R>, dir: String, file: String, to_dir: Option<String>, to_file: String) -> Result<serde_json::Value, String> {
    if cfg!(mobile) {
        return Ok(serde_json::json!({ "kind": "unsupported" }));
    }
    let (allowed, lock_dir) = project_access(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let locks = localfile::Locks { dir: lock_dir.as_deref(), wait: LOCK_WAIT };
        localfile::rename(&locks, std::path::Path::new(&dir), &file, to_dir.as_deref().map(std::path::Path::new), &to_file, &allowed).map(|o| o.to_json())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ picking a folder (#123)

/// The folder the user last picked in `pick_folder`, not granted yet. Only this one path can be granted:
/// no command that opens any folder the page asks for.
#[derive(Default)]
struct PickedFolder(std::sync::Mutex<Option<std::path::PathBuf>>);

/// The folder dialog without the plugin's grant (its `open` adds the picked folder to the scope at once,
/// before the app could warn about a disk's root or the home folder). `null` = cancelled; `unsupported`
/// on iPadOS / Android (the plugin has no folder dialog there); else the path, its real path (links and
/// junctions followed – a link to `C:\` is as wide as `C:\`) and the real paths of the home and app data
/// folders (a home moved by a junction – `C:\Users\Jana` → `D:\Profiles\Jana` – is still the home).
#[tauri::command]
async fn pick_folder<R: tauri::Runtime>(window: tauri::Window<R>, picked: tauri::State<'_, PickedFolder>, default_path: Option<String>, title: String) -> Result<Option<serde_json::Value>, String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;
        *picked.0.lock().map_err(|e| e.to_string())? = None;
        let mut dialog = window.dialog().file().set_parent(&window).set_title(title);
        if let Some(dir) = default_path.as_deref().and_then(start_dir) {
            dialog = dialog.set_directory(dir);
        }
        let Some(path) = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder()).await.map_err(|e| e.to_string())? else {
            return Ok(None);
        };
        let path = path.into_path().map_err(|e| e.to_string())?;
        // A name that isn't valid Unicode can't travel to the page (json! would abort the app).
        let Some(shown) = path.to_str().map(str::to_owned) else {
            return Err("název vybrané složky obsahuje neplatné znaky – vyberte jinou složku".into());
        };
        let real = |p: &std::path::Path| std::fs::canonicalize(p).ok().and_then(|r| plain_path(&r));
        let paths = window.path();
        let home = paths.home_dir().ok().and_then(|d| real(&d));
        let app_data: Vec<String> = [paths.app_data_dir(), paths.app_local_data_dir()].into_iter().filter_map(|d| d.ok().and_then(|d| real(&d))).collect();
        let real_path = real(&path);
        *picked.0.lock().map_err(|e| e.to_string())? = Some(path);
        Ok(Some(serde_json::json!({ "path": shown, "real": real_path, "realRefs": { "home": home, "appData": app_data } })))
    }
    #[cfg(mobile)]
    {
        let _ = (window, picked, default_path, title);
        Ok(Some(serde_json::json!({ "unsupported": true })))
    }
}

/// Where the dialog starts: the path with Windows separators fixed (tauri#8074, as the plugin does);
/// a missing one → its parent.
#[cfg(desktop)]
fn start_dir(p: &str) -> Option<std::path::PathBuf> {
    let p: std::path::PathBuf = std::path::Path::new(p).components().collect();
    if p.is_dir() {
        Some(p)
    } else {
        p.parent().filter(|d| d.components().count() > 0).map(std::path::Path::to_path_buf)
    }
}

/// Grants the folder just picked in `pick_folder` (recursively, for this run – as the plugin's dialog
/// does). Any other path is refused; `null` only forgets the picked folder (the warning cancelled).
#[tauri::command]
fn grant_folder<R: tauri::Runtime>(app: tauri::AppHandle<R>, picked: tauri::State<'_, PickedFolder>, path: Option<String>) -> Result<(), String> {
    use tauri_plugin_fs::FsExt;
    let Some(p) = take_picked(&picked.0, path.as_deref())? else {
        return Ok(());
    };
    app.fs_scope().allow_directory(&p, true).map_err(|e| e.to_string())
}

/// The picked folder taken out if it is `path` (once); `None` asked = forgotten, nothing to grant.
fn take_picked(held: &std::sync::Mutex<Option<std::path::PathBuf>>, path: Option<&str>) -> Result<Option<std::path::PathBuf>, String> {
    let mut held = held.lock().map_err(|e| e.to_string())?;
    let Some(path) = path else {
        *held = None;
        return Ok(None);
    };
    if held.as_deref() != Some(std::path::Path::new(path)) {
        return Err("tuto složku uživatel v dialogu nevybral".into());
    }
    Ok(held.take())
}

/// A canonical Windows path without the `\\?\` prefix (`\\?\UNC\server\share` → `\\server\share`).
/// None = not valid Unicode.
fn plain_path(p: &std::path::Path) -> Option<String> {
    let s = p.to_str()?;
    Some(if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s.to_string()
    })
}

#[cfg(test)]
mod scope_tests {
    /// The command's folders are the fs plugin's (capabilities/default.json) – never wider, never drifting apart.
    #[test]
    fn project_scope_matches_the_capability() {
        let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let scope = cap["permissions"].as_array().unwrap().iter().find(|p| p["identifier"] == "fs:scope").unwrap();
        let mut caps: Vec<String> = scope["allow"].as_array().unwrap().iter().map(|a| a["path"].as_str().unwrap().to_string()).collect();
        let mut ours: Vec<String> = super::PROJECT_SCOPE.iter().map(|s| s.to_string()).collect();
        caps.sort();
        ours.sort();
        assert_eq!(caps, ours);
    }

    /// Hidden folders are never in the fixed scope, as in the plugin's (tauri.conf.json).
    #[test]
    fn hidden_paths_need_a_literal_dot() {
        let tauri::utils::config::FsScope::Scope { require_literal_leading_dot, deny, .. } = super::fixed_scope(super::PROJECT_SCOPE) else {
            panic!("a full scope expected");
        };
        assert_eq!((require_literal_leading_dot, deny.len()), (Some(true), 0));
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["plugins"]["fs"]["requireLiteralLeadingDot"], serde_json::Value::Bool(true));
        for p in super::PROJECT_SCOPE {
            assert!(!p.starts_with("$HOME") && !p.starts_with("$APPDATA"), "{p}");
        }
    }

    #[test]
    fn plain_paths() {
        use std::path::Path;
        assert_eq!(super::plain_path(Path::new(r"\\?\C:\")).as_deref(), Some(r"C:\"));
        assert_eq!(super::plain_path(Path::new(r"\\?\UNC\srv\share\a")).as_deref(), Some(r"\\srv\share\a"));
        assert_eq!(super::plain_path(Path::new("/Users/a")).as_deref(), Some("/Users/a"));
    }

    /// Only the folder just picked is granted, once; another path never; null forgets it.
    #[test]
    fn only_the_picked_folder() {
        use std::path::PathBuf;
        let held = std::sync::Mutex::new(Some(PathBuf::from(r"D:\Film")));
        assert!(super::take_picked(&held, Some(r"D:\Jiná")).is_err());
        assert!(super::take_picked(&held, Some(r"C:\")).is_err());
        assert_eq!(super::take_picked(&held, Some(r"D:\Film")).unwrap(), Some(PathBuf::from(r"D:\Film")));
        assert!(super::take_picked(&held, Some(r"D:\Film")).is_err(), "granted once");
        let held = std::sync::Mutex::new(Some(PathBuf::from(r"D:\Film")));
        assert_eq!(super::take_picked(&held, None).unwrap(), None);
        assert!(super::take_picked(&held, Some(r"D:\Film")).is_err(), "forgotten");
        let held = std::sync::Mutex::new(None);
        assert!(super::take_picked(&held, Some("")).is_err());
    }

    #[test]
    fn percent_decoding() {
        assert_eq!(super::percent_decode("C%3A%5CDok%5CSc%C3%A9n%C3%A1%C5%99").as_deref(), Some("C:\\Dok\\Scénář"));
        assert_eq!(super::percent_decode("%zz"), None);
    }
}
