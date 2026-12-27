mod crashlog;
mod libraries;
mod localfile;
mod mt;
#[cfg(desktop)]
mod place;
mod reveal;
mod secrets;
mod updates;
mod windows;
mod zotero;

use tauri::Manager;

// Shared entry point for desktop (main.rs) and mobile (iOS / iPadOS) builds.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // One running instance (D-161): a second start opens a window here instead – registered first, so
    // the second process ends before anything else starts in it.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(windows::second_start));
    let builder = builder
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .manage(PickedFolder::default())
        .manage(windows::Launches::default())
        .manage(updates::Updates::default())
        .manage(reveal::Reveals::default())
        .manage(reveal::ThemePref::default())
        .invoke_handler(tauri::generate_handler![local_write, local_rename, pick_folder, grant_folder, take_launch, new_window, library_list, library_add, library_remove, update_status, update_check, update_install, update_restart_cancel, crash_take, crash_clear, open_mail, secrets::secret_set, secrets::secret_delete, secrets::secret_has, zotero::zotero_get, mt::mt_translate, reveal::window_ready, reveal::theme_set]);

    // Loopback server for the Google OAuth redirect (desktop only; iPadOS needs a custom URL scheme).
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_oauth::init());
    // The aidraft:// scheme (D-183): the installer registers it (tauri.conf.json); a start by such a link
    // only brings the app up – a second start shows the running window (windows::second_start), nothing is read from it.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_deep_link::init());
    // Updates (D-184): off until tauri.conf.json has the owner's public key and address (updates.rs).
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    #[cfg(desktop)]
    let builder = builder.on_window_event(reveal::on_event);

    let builder = builder.setup(|app| {
        // The theme chosen in the last run: the window's colour before the page can tell it (D-214).
        app.state::<reveal::ThemePref>().load(app.path().app_config_dir().ok().map(|d| d.join(reveal::FILE)));
        // A panic is written down on this device (D-184); the page takes it in at the next start.
        if let Ok(dir) = app.path().app_local_data_dir() {
            crashlog::install_hook(dir.join(crashlog::DIR), app.package_info().version.to_string());
        }
        // Unusable patterns (e.g. an odd folder name): nothing allowed but picked paths – never a failed start.
        let fixed = tauri::scope::fs::Scope::new(app, &fixed_scope(PROJECT_SCOPE))
            .or_else(|_| tauri::scope::fs::Scope::new(app, &fixed_scope(&[])))?;
        app.manage(ProjectScope(fixed));
        app.manage(AppDataScope(tauri::scope::fs::Scope::new(app, &fixed_scope(APP_DATA))?));
        // Project libraries (D-164): granted again at every start, as the fixed folders are; one that is gone
        // (an unplugged disk) stays listed, not granted.
        let libs = libraries::Libraries::load(app.path().app_config_dir().ok().map(|d| d.join(libraries::FILE)));
        let dirs = libs.dirs();
        app.manage(libs);
        // Off the main thread: a network library that doesn't answer never holds the windows up.
        let handle = app.handle().clone();
        std::thread::spawn(move || grant_libraries(&handle, &dirs));
        #[cfg(desktop)]
        {
            if let Some(win) = app.get_webview_window(windows::MAIN) {
                fit_to_work_area(&win);
                reveal::prepare(&win, false);
            }
            // `tauri dev` runs no installer: the scheme registered for this build (Windows, for the current user).
            #[cfg(debug_assertions)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = app.deep_link().register_all();
            }
            // Started with a file (a path on the command line, "Open with"): the first window opens it.
            let cwd = std::env::current_dir().unwrap_or_default();
            let args: Vec<String> = std::env::args_os().filter_map(|a| a.into_string().ok()).collect();
            app.state::<windows::Launches>().set_main(windows::launch_file(&args, &cwd));
        }
        Ok(())
    });

    #[allow(unused_mut)]
    let mut context: tauri::Context = tauri::generate_context!();
    // Hidden until the page has something to show (D-214); further windows copy these settings.
    #[cfg(desktop)]
    reveal::hide_at_first(context.config_mut());
    builder
        .build(context)
        .expect("error while running AIDraft")
        // Every window closed: a downloaded update is installed now (D-184).
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                updates::on_exit(app);
            }
        });
}

/// Keeps the window inside the monitor's work area (screen minus taskbar / dock),
/// so it never ends up under the Windows taskbar on smaller or scaled displays.
#[cfg(desktop)]
fn fit_to_work_area<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>) {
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
        place::set_inner(win, tauri::PhysicalSize::new(w.saturating_sub(frame_w), h.saturating_sub(frame_h)), monitor.scale_factor());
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
#[doc(hidden)]
pub fn fixed_scope(paths: &[&str]) -> tauri::utils::config::FsScope {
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
/// Never the app's own data (D-164), whatever was granted.
fn project_access<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> (impl Fn(&std::path::Path) -> bool + Send + 'static, Option<std::path::PathBuf>) {
    use tauri_plugin_fs::FsExt;
    let fixed = app.state::<ProjectScope>().0.clone();
    let own = app.state::<AppDataScope>().0.clone();
    let picked = app.fs_scope();
    let locks = app.path().app_local_data_dir().ok().map(|d| d.join("locks"));
    (move |p: &std::path::Path| project_allowed(&own, p, |p| fixed.is_allowed(p) || picked.is_allowed(p)), locks)
}

/// The app's own folders (settings, the library list, lock files, caches, logs – D-164): the page never
/// reads or writes them through the fs plugin (`fs:scope` deny in capabilities/default.json – a test keeps
/// them equal), not even after a wider folder was granted; only the app's commands do.
#[doc(hidden)]
pub const APP_DATA: &[&str] = &["$APPCONFIG/**", "$APPDATA/**", "$APPLOCALDATA/**", "$APPCACHE/**", "$APPLOG/**"];

/// The app's own folders as a scope (its `is_allowed` = inside them).
struct AppDataScope(tauri::scope::fs::Scope);

/// A project path: granted, and never in the app's own folders.
#[doc(hidden)]
pub fn project_allowed(own: &tauri::scope::fs::Scope, p: &std::path::Path, granted: impl Fn(&std::path::Path) -> bool) -> bool {
    !own.is_allowed(p) && granted(p)
}

/// The request headers of `local_write` (the web view's `WRITE_HEADERS`, src/local/localfile.ts – a test
/// keeps them equal). Never a forbidden name of the Fetch standard (`Expect`, `Host`, `Proxy-…`, `Sec-…`):
/// WebView2 / Chromium silently leaves those out of the request (#295).
const HEADER_DIR: &str = "ezd-dir";
const HEADER_FILE: &str = "ezd-file";
const HEADER_EXPECT: &str = "ezd-expect";

/// The folder, file name and expected state from the request's headers (URI-encoded) – or the user's
/// message naming exactly the headers missing or unreadable (#295: a report then says what failed).
fn write_request(headers: &tauri::http::HeaderMap) -> Result<(String, String, localfile::Expect), String> {
    let header = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).and_then(percent_decode);
    let (dir, file) = (header(HEADER_DIR), header(HEADER_FILE));
    let expect = header(HEADER_EXPECT).as_deref().and_then(localfile::Expect::parse);
    let bad: Vec<&str> = [(HEADER_DIR, dir.is_some()), (HEADER_FILE, file.is_some()), (HEADER_EXPECT, expect.is_some())]
        .into_iter()
        .filter(|(_, ok)| !ok)
        .map(|(k, _)| k)
        .collect();
    match (dir, file, expect) {
        (Some(dir), Some(file), Some(expect)) => Ok((dir, file, expect)),
        _ => Err(format!("neplatný požadavek na uložení – chybí nebo je neplatná hlavička {}", bad.join(", "))),
    }
}

/// The file's content: the raw body – or, when the web view fell back from the IPC protocol to
/// postMessage (a blocked custom protocol), the same bytes as a JSON array of numbers.
fn body_bytes(body: &tauri::ipc::InvokeBody) -> Option<Vec<u8>> {
    match body {
        tauri::ipc::InvokeBody::Raw(data) => Some(data.clone()),
        tauri::ipc::InvokeBody::Json(serde_json::Value::Array(a)) => a.iter().map(|n| n.as_u64().and_then(|n| u8::try_from(n).ok())).collect(),
        _ => None,
    }
}

/// Writes a project file under the OS lock, atomically, if the expected state still holds
/// (body: the content; headers, URI-encoded: `ezd-dir`, `ezd-file`, `ezd-expect` = absent | newfolder | exists |
/// mtime:<ms> | damaged:<ms>:<len>:<hash>:<label> – replace a damaged file, kept first as a copy, #27).
#[tauri::command]
async fn local_write<R: tauri::Runtime>(app: tauri::AppHandle<R>, request: tauri::ipc::Request<'_>) -> Result<serde_json::Value, String> {
    if cfg!(mobile) {
        // iPadOS: files picked in Files need the fs plugin's security-scoped access – it writes them.
        return Ok(serde_json::json!({ "kind": "unsupported" }));
    }
    let Some(data) = body_bytes(request.body()) else {
        return Err("neplatný požadavek na uložení – chybí obsah souboru".into());
    };
    let (dir, file, expect) = write_request(request.headers())?;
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

/// The folder the user last picked in `pick_folder` in each window, not granted yet. Only this one path can
/// be granted, and only by the window it was picked in (D-161: windows never take each other's pick): no
/// command that opens any folder the page asks for.
#[derive(Default)]
struct PickedFolder(std::sync::Mutex<std::collections::HashMap<String, std::path::PathBuf>>);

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
        picked.0.lock().map_err(|e| e.to_string())?.remove(window.label());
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
        picked.0.lock().map_err(|e| e.to_string())?.insert(window.label().to_owned(), path);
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
fn grant_folder<R: tauri::Runtime>(app: tauri::AppHandle<R>, window: tauri::Window<R>, picked: tauri::State<'_, PickedFolder>, path: Option<String>) -> Result<(), String> {
    use tauri_plugin_fs::FsExt;
    let Some(p) = take_picked(&picked.0, window.label(), path.as_deref())? else {
        return Ok(());
    };
    app.fs_scope().allow_directory(&p, true).map_err(|e| e.to_string())
}

/// The picked folder taken out if it is `path` (once); `None` asked = forgotten, nothing to grant.
fn take_picked(held: &std::sync::Mutex<std::collections::HashMap<String, std::path::PathBuf>>, window: &str, path: Option<&str>) -> Result<Option<std::path::PathBuf>, String> {
    let mut held = held.lock().map_err(|e| e.to_string())?;
    let Some(path) = path else {
        held.remove(window);
        return Ok(None);
    };
    if held.get(window).map(std::path::PathBuf::as_path) != Some(std::path::Path::new(path)) {
        return Err("tuto složku uživatel v dialogu nevybral".into());
    }
    Ok(held.remove(window))
}

// ------------------------------------------------------------------ project libraries (D-164)

/// Grants the libraries that are there (again – granting twice is harmless): at the start, and whenever the
/// list is read (a disk plugged in later).
fn grant_libraries<R: tauri::Runtime>(app: &tauri::AppHandle<R>, dirs: &[std::path::PathBuf]) {
    use tauri_plugin_fs::FsExt;
    for dir in dirs.iter().filter(|d| d.is_dir()) {
        let _ = app.fs_scope().allow_directory(dir, true);
    }
}

/// The libraries: `[{ path, available }]` (a library there now is granted). Async: a network folder may
/// take long to answer.
#[tauri::command]
async fn library_list<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let libs = app.state::<libraries::Libraries>();
        grant_libraries(&app, &libs.dirs());
        libs.to_json()
    })
    .await
    .map_err(|e| e.to_string())
}

/// The library to add: only the folder just picked in this window's folder dialog (as `grant_folder`).
fn picked_library(held: &std::sync::Mutex<std::collections::HashMap<String, std::path::PathBuf>>, window: &str, path: &str) -> Result<std::path::PathBuf, String> {
    take_picked(held, window, Some(path))?.ok_or_else(|| "tuto složku uživatel v dialogu nevybral".into())
}

/// Adds the folder just picked in this window's folder dialog (any other path is refused): kept for the next
/// starts and granted now. `{ added, list }` – `added` false = a library already.
#[tauri::command]
async fn library_add<R: tauri::Runtime>(app: tauri::AppHandle<R>, window: tauri::Window<R>, path: String) -> Result<serde_json::Value, String> {
    let label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_fs::FsExt;
        let p = picked_library(&app.state::<PickedFolder>().0, &label, &path)?;
        let libs = app.state::<libraries::Libraries>();
        let added = libs.add(p.clone())?;
        // Stored already: a grant that fails now is made again when the list is read (or at the next start).
        let _ = app.fs_scope().allow_directory(&p, true);
        Ok(serde_json::json!({ "added": added, "list": libs.to_json() }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Takes a library off the list (its access granted in this run ends with the app). Returns the list.
#[tauri::command]
async fn library_remove<R: tauri::Runtime>(app: tauri::AppHandle<R>, path: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let libs = app.state::<libraries::Libraries>();
        libs.remove(std::path::Path::new(&path))?;
        Ok(libs.to_json())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ------------------------------------------------------------------ updates and the error log (D-184, #362)

/// The state of updates (src/updater.ts).
#[tauri::command]
fn update_status<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> serde_json::Value {
    updates::status(&app)
}

/// Starts a check and the download of a newer version in the background; the state now.
#[tauri::command]
fn update_check<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> serde_json::Value {
    updates::check(&app)
}

/// „Restartovat a nainstalovat“: closes every window (each saves first), then installs and starts again.
#[tauri::command]
fn update_install<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    updates::install(&app)
}

/// The panics written down since the page last took them (crashlog.rs).
#[tauri::command]
async fn crash_take<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<serde_json::Value, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join(crashlog::DIR);
    tauri::async_runtime::spawn_blocking(move || serde_json::Value::Array(crashlog::take(&dir))).await.map_err(|e| e.to_string())
}

/// A window refused to close after „Restartovat“: the update stays for the next close, without a restart.
#[tauri::command]
fn update_restart_cancel<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    app.state::<updates::Updates>().cancel_restart();
}

/// „Odeslat e-mailem“ of the error log: the mail program with the report (crashlog.rs `mailto`).
#[tauri::command]
fn open_mail<R: tauri::Runtime>(app: tauri::AppHandle<R>, to: String, subject: String, body: String) -> Result<(), String> {
    let url = crashlog::mailto(&to, &subject, &body)?;
    #[cfg(desktop)]
    {
        use tauri_plugin_opener::OpenerExt;
        app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, url);
        Err("tady nejde".into())
    }
}

/// Removes the panic records the page has kept in its log.
#[tauri::command]
async fn crash_clear<R: tauri::Runtime>(app: tauri::AppHandle<R>, names: Vec<String>) -> Result<(), String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join(crashlog::DIR);
    tauri::async_runtime::spawn_blocking(move || crashlog::clear(&dir, &names)).await.map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ windows (D-161)

/// What this window was opened for (once; a reload gets no file again): the file to open, and whether it is
/// a further window (it never restores another window's project) – with this run of the app (#532).
#[tauri::command]
fn take_launch<R: tauri::Runtime>(window: tauri::Window<R>, launches: tauri::State<'_, windows::Launches>) -> serde_json::Value {
    windows::with_run(launches.take(window.label()).to_json())
}

/// Nové okno (Ctrl+Shift+N): a further window with the Hub – or with `file` (an absolute path of one of the
/// app's types; opened there as from Otevřít…, nothing granted) – or a window of the last run with its `backup`
/// (#369), next to this one. Async: building a
/// window in a synchronous command blocks the app on Windows.
#[tauri::command]
async fn new_window<R: tauri::Runtime>(app: tauri::AppHandle<R>, window: tauri::WebviewWindow<R>, file: Option<String>, backup: Option<String>) -> Result<(), String> {
    let file = match file {
        Some(f) => Some(windows::app_file(&f, None).ok_or("tento soubor v novém okně otevřít nejde")?),
        None => None,
    };
    // A window of the last run (#369): only a backup's id, never together with a file.
    let backup = match backup {
        Some(_) if file.is_some() => return Err("okno otevře soubor, nebo zálohu – ne obojí".into()),
        Some(b) => Some(windows::backup_id(&b).ok_or("tuto zálohu v novém okně obnovit nejde")?),
        None => None,
    };
    #[cfg(desktop)]
    return windows::open(&app, file, backup, Some(&window));
    #[cfg(mobile)]
    {
        let _ = (app, window, file, backup);
        Err("více oken tu není".into())
    }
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
        let one = |w: &str, p: &str| std::sync::Mutex::new(std::collections::HashMap::from([(w.to_string(), PathBuf::from(p))]));
        let held = one("main", r"D:\Film");
        assert!(super::take_picked(&held, "main", Some(r"D:\Jiná")).is_err());
        assert!(super::take_picked(&held, "main", Some(r"C:\")).is_err());
        assert_eq!(super::take_picked(&held, "main", Some(r"D:\Film")).unwrap(), Some(PathBuf::from(r"D:\Film")));
        assert!(super::take_picked(&held, "main", Some(r"D:\Film")).is_err(), "granted once");
        let held = one("main", r"D:\Film");
        assert_eq!(super::take_picked(&held, "main", None).unwrap(), None);
        assert!(super::take_picked(&held, "main", Some(r"D:\Film")).is_err(), "forgotten");
        let held = std::sync::Mutex::new(std::collections::HashMap::new());
        assert!(super::take_picked(&held, "main", Some("")).is_err());
    }

    /// D-164: a library is only the folder this window just picked – never a typed path, another window's
    /// pick, or the same pick twice.
    #[test]
    fn a_library_is_only_the_picked_folder() {
        use std::path::PathBuf;
        let held = std::sync::Mutex::new(std::collections::HashMap::from([("main".to_string(), PathBuf::from(r"D:\Film"))]));
        assert!(super::picked_library(&held, "main", r"D:\Jiná").is_err());
        assert!(super::picked_library(&held, "w-1", r"D:\Film").is_err(), "another window");
        assert_eq!(super::picked_library(&held, "main", r"D:\Film").unwrap(), PathBuf::from(r"D:\Film"));
        assert!(super::picked_library(&held, "main", r"D:\Film").is_err(), "once");
    }

    /// D-161: each window grants only its own pick – never another window's, and forgetting one keeps the other.
    #[test]
    fn the_pick_belongs_to_its_window() {
        use std::path::PathBuf;
        let held = std::sync::Mutex::new(std::collections::HashMap::from([("main".to_string(), PathBuf::from(r"D:\Film")), ("w-1".to_string(), PathBuf::from(r"E:\Seriál"))]));
        assert!(super::take_picked(&held, "w-1", Some(r"D:\Film")).is_err(), "another window's pick");
        assert!(super::take_picked(&held, "w-2", Some(r"E:\Seriál")).is_err());
        assert_eq!(super::take_picked(&held, "w-1", None).unwrap(), None);
        assert_eq!(super::take_picked(&held, "main", Some(r"D:\Film")).unwrap(), Some(PathBuf::from(r"D:\Film")));
        assert!(super::take_picked(&held, "w-1", Some(r"E:\Seriál")).is_err(), "forgotten");
    }

    /// #295: no header name the browser drops (the Fetch standard's forbidden request headers) – the
    /// command would refuse every save – and the same names as the web view's.
    #[test]
    fn write_headers_reach_the_command() {
        const FORBIDDEN: &[&str] = &[
            "accept-charset", "accept-encoding", "access-control-request-headers", "access-control-request-method",
            "access-control-request-private-network", "connection", "content-length", "cookie", "cookie2", "date", "dnt",
            "expect", "host", "keep-alive", "origin", "referer", "set-cookie", "te", "trailer", "transfer-encoding",
            "upgrade", "via",
        ];
        let ts = include_str!("../../src/local/localfile.ts");
        for (key, name) in [("dir", super::HEADER_DIR), ("file", super::HEADER_FILE), ("expect", super::HEADER_EXPECT)] {
            assert!(!FORBIDDEN.contains(&name) && !name.starts_with("proxy-") && !name.starts_with("sec-"), "{name}");
            assert!(name.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'), "{name}");
            assert!(ts.contains(&format!("{key}: '{name}'")), "{key}: '{name}' in WRITE_HEADERS");
        }
    }

    /// The headers as the web view sends them (URI-encoded, src/local/localfile.ts) decoded and parsed;
    /// anything missing or unreadable named in the message.
    #[test]
    fn write_request_from_headers() {
        use super::localfile::Expect;
        use tauri::http::{HeaderMap, HeaderValue};
        let req = |dir: Option<&str>, file: Option<&str>, expect: Option<&str>| {
            let mut h = HeaderMap::new();
            for (k, v) in [("ezd-dir", dir), ("ezd-file", file), ("ezd-expect", expect)] {
                if let Some(v) = v {
                    h.insert(k, HeaderValue::from_str(v).unwrap());
                }
            }
            super::write_request(&h)
        };
        let dir = "C%3A%5CDokumenty%5CSc%C3%A9n%C3%A1%C5%99";
        assert_eq!(req(Some(dir), Some("Film%201.json"), Some("absent")), Ok(("C:\\Dokumenty\\Scénář".into(), "Film 1.json".into(), Expect::Absent)));
        assert_eq!(req(Some(dir), Some("a.json"), Some("mtime%3A1797894668925")).map(|r| r.2), Ok(Expect::Mtime("1797894668925".into())));
        let damaged = "damaged%3A1797894668925%3A12%3A00ff00ff00ff00ff%3A2026-12-01%2014-03-22";
        assert_eq!(
            req(Some(dir), Some("a.json"), Some(damaged)).map(|r| r.2),
            Ok(Expect::Damaged { mtime: "1797894668925".into(), len: 12, hash: "00ff00ff00ff00ff".into(), label: "2026-12-01 14-03-22".into() })
        );
        let err = |r: Result<_, String>| r.unwrap_err().rsplit("hlavička ").next().unwrap().to_string();
        assert_eq!(err(req(Some(dir), Some("a.json"), None)), "ezd-expect", "dropped by the browser (#295)");
        assert_eq!(err(req(None, None, Some("absent"))), "ezd-dir, ezd-file");
        assert_eq!(err(req(Some("%zz"), Some("a.json"), Some("whatever"))), "ezd-dir, ezd-expect");
    }

    /// The raw body, or the same bytes as numbers (the postMessage fallback); anything else refused.
    #[test]
    fn body_bytes_raw_or_numbers() {
        use tauri::ipc::InvokeBody;
        use serde_json::json;
        assert_eq!(super::body_bytes(&InvokeBody::Raw(vec![123, 125])), Some(vec![123, 125]));
        assert_eq!(super::body_bytes(&InvokeBody::Json(json!([123, 0, 255]))), Some(vec![123, 0, 255]));
        assert_eq!(super::body_bytes(&InvokeBody::Json(json!([]))), Some(vec![]));
        assert_eq!(super::body_bytes(&InvokeBody::Json(json!([256]))), None);
        assert_eq!(super::body_bytes(&InvokeBody::Json(json!([-1]))), None);
        assert_eq!(super::body_bytes(&InvokeBody::Json(json!(["a"]))), None);
        assert_eq!(super::body_bytes(&InvokeBody::Json(json!({ "a": 1 }))), None);
    }

    #[test]
    fn percent_decoding() {
        assert_eq!(super::percent_decode("C%3A%5CDok%5CSc%C3%A9n%C3%A1%C5%99").as_deref(), Some("C:\\Dok\\Scénář"));
        assert_eq!(super::percent_decode("%zz"), None);
    }
}
