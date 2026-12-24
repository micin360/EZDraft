//! One running instance, any number of windows (D-161, issue #334).
//!
//! A second start of the app (a shortcut, the Start menu, "Open with", a path on the command line) never
//! starts a second process: `tauri-plugin-single-instance` hands its arguments to this instance, which
//! opens a new window – with the Hub, or with the file it was given. The windows of one instance share one
//! web view store, so the locks between windows (Web Locks, BroadcastChannel – D-070 to D-075) work as
//! between browser tabs, on every platform.
//!
//! A window learns what it was opened for with `take_launch` when its page starts (no event that could
//! come before its listener). Nothing here grants file access: a file outside the permitted folders is
//! confirmed by the user as from Otevřít… (D-097) – any program can start the app with a path.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

/// The label of the window the app starts with (tauri.conf.json); others are `w-<n>` (capabilities).
pub const MAIN: &str = "main";
const PREFIX: &str = "w-";

/// Files a window can open or import (Otevřít…'s filter, src/main.ts `cmdOpen`).
const EXTENSIONS: &[&str] = &["json", "fountain", "fdx", "txt", "cau", "md", "markdown", "docx", "pdf"];

/// What a window was opened for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    /// A file given on the command line (absolute); the page opens it like Otevřít….
    pub file: Option<String>,
    /// A window of the last run to restore (#369): the id of its backup (D-073); the page takes exactly that one.
    pub backup: Option<String>,
    /// A window opened next to others (a second start, Nové okno): it never restores another window's
    /// project – only its own after a reload. The first window restores the last project as before.
    pub fresh: bool,
}

impl Launch {
    /// For the page (src/windows.ts `parseLaunch`).
    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({ "file": self.file, "backup": self.backup, "fresh": self.fresh })
    }
}

/// This run of the app (one process; the page's src/windows.ts `parseLaunch`, `RUN_RE`): a writing
/// sprint stored in an earlier run was left by a window that can't be running any more – one instance (#532).
pub fn run_id() -> &'static str {
    static RUN: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    RUN.get_or_init(|| {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        format!("{:x}-{:x}", std::process::id(), nanos)
    })
}

/// A launch for the page with this run of the app.
pub fn with_run(mut launch: serde_json::Value) -> serde_json::Value {
    if let Some(o) = launch.as_object_mut() {
        o.insert("run".into(), serde_json::Value::String(run_id().to_owned()));
    }
    launch
}

#[derive(Default)]
pub struct Launches(Mutex<State>);

#[derive(Default)]
struct State {
    next: u32,
    pending: HashMap<String, Launch>,
}

impl Launches {
    /// A new window's label, with what it was opened for kept until its page asks.
    pub fn add(&self, file: Option<String>, backup: Option<String>) -> Option<String> {
        let mut s = self.0.lock().ok()?;
        s.next += 1;
        let label = format!("{PREFIX}{}", s.next);
        s.pending.insert(label.clone(), Launch { file, backup, fresh: true });
        Some(label)
    }

    /// The first window's file (the app started with a path).
    pub fn set_main(&self, file: Option<String>) {
        if let (Some(file), Ok(mut s)) = (file, self.0.lock()) {
            s.pending.insert(MAIN.into(), Launch { file: Some(file), backup: None, fresh: false });
        }
    }

    /// A window that could not be made: nothing kept for it.
    pub fn drop_label(&self, label: &str) {
        if let Ok(mut s) = self.0.lock() {
            s.pending.remove(label);
        }
    }

    /// The label of the window made last (the next window of the last run is placed a step from it – #369).
    pub fn last_label(&self) -> Option<String> {
        let s = self.0.lock().ok()?;
        (s.next > 0).then(|| format!("{PREFIX}{}", s.next))
    }

    /// Once: a reload of the page gets no file again (it restores its own backup instead).
    pub fn take(&self, label: &str) -> Launch {
        let kept = self.0.lock().ok().and_then(|mut s| s.pending.remove(label));
        kept.unwrap_or(Launch { file: None, backup: None, fresh: label != MAIN })
    }
}

/// The file among a start's arguments: the first that names one of the app's file types (relative to the
/// folder the start was made in), as a plain absolute path without `.` / `..`. Options (`-…`), links and
/// the program itself are skipped; a missing file is still given (the window says it can't be opened).
/// A start by a link gives no file at all: whatever comes beside the link came with it (a program that
/// hands Windows the link unquoted could slip a path – even a share – in as a second argument).
pub fn launch_file(args: &[String], cwd: &Path) -> Option<String> {
    if by_link(args) {
        return None;
    }
    args.iter().skip(1).filter(|a| !a.starts_with('-') && !a.is_empty()).find_map(|a| app_file(a, Some(cwd)))
}

/// A start by a link (D-183): the app only comes up – no file, no new window.
pub fn by_link(args: &[String]) -> bool {
    args.iter().skip(1).any(|a| is_link(a))
}

/// A link (`aidraft://…` from the page of the e-mail links – D-183 –, or any `scheme:`): the app was only
/// asked to come up. Nothing in it is read – it never names a file, a window or a command. A drive letter
/// (`C:…`, one letter) is not a scheme.
pub fn is_link(arg: &str) -> bool {
    let Some((scheme, _)) = arg.split_once(':') else {
        return false;
    };
    scheme.len() > 1 && scheme.starts_with(|c: char| c.is_ascii_alphabetic()) && scheme.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
}

/// A path to one of the app's file types as a plain absolute path; relative only with `cwd`. Never a device
/// or a `\\?\` path (`\\.\pipe\…`, `\\?\GLOBALROOT\…`): only a drive (`C:\…`), a share (`\\server\share\…`)
/// or a Unix path.
pub fn app_file(arg: &str, cwd: Option<&Path>) -> Option<String> {
    let p = Path::new(arg);
    let ext = p.extension()?.to_str()?.to_ascii_lowercase();
    if !EXTENSIONS.contains(&ext.as_str()) {
        return None;
    }
    let full = if p.is_absolute() { p.to_path_buf() } else { cwd?.join(p) };
    if let Some(Component::Prefix(prefix)) = full.components().next() {
        if !matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::UNC(..)) {
            return None;
        }
    }
    let plain = lexical(&full)?;
    plain.is_absolute().then(|| plain.to_str().map(str::to_owned)).flatten()
}

/// A window backup's id as the page names it (src/local/backup.ts `ID_RE`, never the old single key `v1`).
pub fn backup_id(id: &str) -> Option<String> {
    let ok = (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) && id != "v1";
    ok.then(|| id.to_owned())
}

/// `.` and `..` resolved without the file system (the path may not exist); never above the root.
fn lexical(p: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                if !matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    return None;
                }
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    Some(out)
}

/// Opens a new window for `file` or a window `backup` of the last run (both None = the Hub), placed a step
/// below and right of `near`.
#[cfg(desktop)]
pub fn open<R: tauri::Runtime>(app: &tauri::AppHandle<R>, file: Option<String>, backup: Option<String>, near: Option<&tauri::WebviewWindow<R>>) -> Result<(), String> {
    use tauri::Manager;
    let launches = app.state::<Launches>();
    // The windows of the last run (#369) one after another: each a step from the one made before (still open).
    let before = if backup.is_some() { launches.last_label().and_then(|l| app.get_webview_window(&l)) } else { None };
    let near = before.as_ref().or(near);
    let label = launches.add(file, backup).ok_or("okno nejde otevřít")?;
    // The first window's settings from tauri.conf.json (size, minimum, title, no drag and drop), a new label.
    let mut config = app.config().app.windows.iter().find(|w| w.label == MAIN).cloned().ok_or("chybí nastavení okna")?;
    config.label = label.clone();
    let built = tauri::WebviewWindowBuilder::from_config(app, &config).and_then(|b| b.build());
    let win = match built {
        Ok(w) => w,
        Err(e) => {
            launches.drop_label(&label);
            return Err(e.to_string());
        }
    };
    if let Some(near) = near {
        cascade(&win, near);
    }
    crate::fit_to_work_area(&win);
    // Placed: shown (with the focus) once its page has something to show (D-214).
    crate::reveal::prepare(&win);
    Ok(())
}

/// A step below and right of `near` when that still fits the monitor (otherwise centred, as configured).
#[cfg(desktop)]
fn cascade<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>, near: &tauri::WebviewWindow<R>) {
    let (Ok(pos), Ok(size), Ok(Some(monitor)), Ok(scale)) = (near.outer_position(), win.outer_size(), near.current_monitor(), near.scale_factor()) else {
        return;
    };
    let step = (32.0 * scale) as i32;
    let area = monitor.work_area();
    let (x, y) = (pos.x + step, pos.y + step);
    let fits = x + size.width as i32 <= area.position.x + area.size.width as i32 && y + size.height as i32 <= area.position.y + area.size.height as i32;
    if fits {
        let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

/// The window to place a new one next to: the focused one, else any.
#[cfg(desktop)]
pub fn current<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<tauri::WebviewWindow<R>> {
    use tauri::Manager;
    let all = app.webview_windows();
    all.values().find(|w| w.is_focused().unwrap_or(false)).or_else(|| all.values().next()).cloned()
}

/// A second start of the app: a new window (with its file) – or, when that fails, the running one shown.
/// A start by a link (D-183) only shows the running window (a new one only when none is left): a page
/// opening the link again and again never piles up windows.
/// Made off the plugin's callback (on Windows a window message handled on the main thread): building a
/// window there would wait for the very thread it blocks.
#[cfg(desktop)]
pub fn second_start<R: tauri::Runtime>(app: &tauri::AppHandle<R>, args: Vec<String>, cwd: String) {
    use tauri::Manager;
    let link = by_link(&args);
    let file = launch_file(&args, Path::new(&cwd));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let near = current(&app);
        let shown_only = link && near.is_some();
        if shown_only || open(&app, file, None, near.as_ref()).is_err() {
            if let Some(w) = near {
                // Shown here, even one still starting: its page or the timer never takes the focus again (D-214).
                app.state::<crate::reveal::Reveals>().force(w.label());
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        std::iter::once("aidraft").chain(a.iter().copied()).map(String::from).collect()
    }

    #[cfg(windows)]
    const CWD: &str = r"C:\Users\a\Documents";
    #[cfg(not(windows))]
    const CWD: &str = "/home/a/Documents";

    fn abs(rel: &str) -> String {
        Path::new(CWD).join(rel).to_str().unwrap().to_owned()
    }

    #[test]
    fn the_first_supported_file() {
        let cwd = Path::new(CWD);
        assert_eq!(launch_file(&args(&[]), cwd), None);
        assert_eq!(launch_file(&args(&["film.json"]), cwd), Some(abs("film.json")));
        assert_eq!(launch_file(&args(&["--flag", "notes.exe", "Film.FOUNTAIN", "b.json"]), cwd), Some(abs("Film.FOUNTAIN")));
        assert_eq!(launch_file(&args(&["-x.json"]), cwd), None, "an option is never a file");
        assert_eq!(launch_file(&args(&["bez_pripony", "script.docx"]), cwd), Some(abs("script.docx")));
        for ext in EXTENSIONS {
            assert!(launch_file(&args(&[&format!("a.{ext}")]), cwd).is_some(), "{ext}");
        }
        assert_eq!(launch_file(&args(&["a.exe", "a.json.lnk"]), cwd), None);
        // The program itself is skipped even when it looks like a file.
        assert_eq!(launch_file(&["a.json".to_string()], cwd), None);
    }

    #[test]
    fn relative_and_dotted_paths_become_plain() {
        let cwd = Path::new(CWD);
        assert_eq!(launch_file(&args(&["./sub/../film.json"]), cwd), Some(abs("film.json")));
        assert_eq!(launch_file(&args(&["../film.json"]), cwd), Some(Path::new(CWD).parent().unwrap().join("film.json").to_str().unwrap().to_owned()));
        #[cfg(windows)]
        {
            assert_eq!(launch_file(&args(&[r"D:\Scénáře\.\Film.json"]), cwd), Some(r"D:\Scénáře\Film.json".into()));
            assert_eq!(launch_file(&args(&[r"D:\..\..\Film.json"]), cwd), None, "never above the root");
            assert_eq!(launch_file(&args(&[r"\\server\share\Film.json"]), cwd), Some(r"\\server\share\Film.json".into()), "a share");
            assert_eq!(launch_file(&args(&[r"C:Film.json"]), cwd), None, "relative to a drive's current folder");
            for device in [r"\\.\pipe\x.json", r"\\?\GLOBALROOT\Device\x.json", r"\\?\C:\x.json", r"\\?\UNC\server\share\x.json"] {
                assert_eq!(launch_file(&args(&[device]), cwd), None, "{device}");
            }
        }
        #[cfg(not(windows))]
        {
            assert_eq!(launch_file(&args(&["/srv/./film.json"]), cwd), Some("/srv/film.json".into()));
            assert_eq!(launch_file(&args(&["/../film.json"]), cwd), None, "never above the root");
        }
    }

    /// A start by a link (the page of the e-mail links opens `aidraft://open`, D-183): nothing in it is read –
    /// never a file, whatever it looks like, and nothing beside it either (G4: an unquoted link could carry a
    /// path as a second argument).
    #[test]
    fn a_link_is_never_a_file() {
        let cwd = Path::new(CWD);
        for link in ["aidraft://open", "aidraft://open/x.json", "AIDRAFT:../../secret.json", "aidraft:C:/a.json", "http://x/a.json", "file:///C:/a.json", "aidraft://project/abc.fountain?x=1"] {
            assert!(is_link(link), "{link}");
            assert_eq!(launch_file(&args(&[link]), cwd), None, "{link}");
        }
        assert_eq!(launch_file(&args(&["aidraft://open", "film.json"]), cwd), None, "a file beside it");
        assert_eq!(launch_file(&args(&["film.json", "aidraft://x"]), cwd), None, "a file before it");
        #[cfg(windows)]
        assert_eq!(launch_file(&args(&["aidraft://x\"", r"\\server\share\a.json"]), cwd), None, "a share slipped in");
        assert!(by_link(&args(&["aidraft://open"])) && !by_link(&args(&["film.json"])) && !by_link(&args(&[])));
        assert_eq!(launch_file(&args(&["film.json"]), cwd), Some(abs("film.json")), "a file alone still opens");
        #[cfg(windows)]
        assert!(!is_link(r"C:\Scénáře\Film.json"), "a drive letter is no scheme");
        assert!(!is_link("film.json") && !is_link("C:film.json"));
    }

    /// A file the page passes (Nové okno for a file): absolute only, one of the app's types.
    #[test]
    fn a_file_from_the_page_is_absolute() {
        assert_eq!(app_file("Film.json", None), None);
        assert_eq!(app_file(&abs("Film.json"), None), Some(abs("Film.json")));
        assert_eq!(app_file(&abs("Film.exe"), None), None);
    }

    fn launch(file: Option<&str>, backup: Option<&str>, fresh: bool) -> Launch {
        Launch { file: file.map(String::from), backup: backup.map(String::from), fresh }
    }

    #[test]
    fn a_launch_is_taken_once() {
        let l = Launches::default();
        // The first window: what it was started with, once; then (a reload) nothing – and never fresh.
        l.set_main(Some("C:/a.json".into()));
        assert_eq!(l.take(MAIN), launch(Some("C:/a.json"), None, false));
        assert_eq!(l.take(MAIN), launch(None, None, false));
        // Further windows: their own file / backup, fresh also after a reload.
        let a = l.add(Some("C:/b.json".into()), None).unwrap();
        let b = l.add(None, None).unwrap();
        let r = l.add(None, Some("k3x9".into())).unwrap();
        assert!(a != b && b != r && a != r);
        assert_eq!(l.last_label(), Some(r.clone()), "the window made last");
        assert!(a.starts_with(PREFIX) && b.starts_with(PREFIX) && r.starts_with(PREFIX));
        assert_eq!(l.take(&b), launch(None, None, true));
        assert_eq!(l.take(&a), launch(Some("C:/b.json"), None, true));
        assert_eq!(l.take(&a), launch(None, None, true));
        // A window of the last run (#369): its backup once – a reload restores its own backup, not that one again.
        assert_eq!(l.take(&r), launch(None, Some("k3x9"), true));
        assert_eq!(l.take(&r), launch(None, None, true));
        assert_eq!(launch(None, Some("k3x9"), true).to_json(), serde_json::json!({ "file": null, "backup": "k3x9", "fresh": true }));
        // This run of the app (#532): one for the process, as the page reads it (hex and `-`, at most 64).
        let run = with_run(launch(None, None, true).to_json());
        assert_eq!(run["run"], serde_json::Value::String(run_id().to_owned()));
        assert_eq!(run_id(), run_id());
        assert!(!run_id().is_empty() && run_id().len() <= 64 && run_id().bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-')));
        // A window that could not be made leaves nothing behind.
        let c = l.add(Some("C:/c.json".into()), None).unwrap();
        l.drop_label(&c);
        assert_eq!(l.take(&c), launch(None, None, true));
    }

    /// #369: a backup id from the page is only what the page's backups are named (never a path, the old key).
    #[test]
    fn a_backup_id_is_plain() {
        assert_eq!(backup_id("k3x9mq0"), Some("k3x9mq0".into()));
        assert_eq!(backup_id(&"a".repeat(40)), Some("a".repeat(40)));
        for bad in ["", "v1", "K3X9", "a-b", "../x", "a b", "č1", &"a".repeat(41)] {
            assert_eq!(backup_id(bad), None, "{bad}");
        }
    }

    /// Every window label this module makes is one the capabilities grant (main, w-*).
    #[test]
    fn labels_match_the_capabilities() {
        for name in ["default.json", "desktop.json"] {
            let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities").join(name);
            let cap: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
            let windows: Vec<&str> = cap["windows"].as_array().unwrap().iter().map(|w| w.as_str().unwrap()).collect();
            assert_eq!(windows, [MAIN, "w-*"], "{name}");
        }
        assert_eq!(Launches::default().last_label(), None);
        assert_eq!(Launches::default().add(None, None).unwrap(), "w-1");
    }

    /// The native drag and drop is off in the configured window(s) – every new window takes the main one's
    /// settings (`open`): a drop reaches the web view as HTML events with the file's content, never its path,
    /// so it needs no access confirmation (#115, #543).
    #[test]
    fn the_native_drop_is_off() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json");
        let conf: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let windows = conf["app"]["windows"].as_array().unwrap();
        assert!(windows.iter().any(|w| w["label"] == MAIN));
        for w in windows {
            assert_eq!(w["dragDropEnabled"], serde_json::Value::Bool(false), "{}", w["label"]);
        }
    }
}
