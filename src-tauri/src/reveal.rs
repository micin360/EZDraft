//! A window is made hidden, in the theme's colour, and shown once its page has something to show (#602, D-214):
//! never a white window, never the empty editor before the Projects page.
//!
//! The page asks with `window_ready` – for its own window only, once. A window whose page doesn't ask (a failed
//! script, a slow start) is shown after `SAFETY` whatever happens, in the theme's colour. The theme chosen in the
//! app lives in the web view's storage, which can't be read before the page runs: the page tells it (`theme_set`)
//! and it is kept in a one-word file of the app's settings for the next start; no file = the system's theme.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tauri::window::Color;
use tauri::Theme;

/// The longest a window stays hidden after it was made.
pub const SAFETY: Duration = Duration::from_millis(2000);

/// The page's background (`--bg-app`, src/styles/tokens.css – tests/startcover-dom-test.ts keeps them equal).
const LIGHT: Color = Color(0xf7, 0xf7, 0xf9, 0xff);
const DARK: Color = Color(0x12, 0x13, 0x18, 0xff);

/// The file of the chosen theme in the app's config folder.
pub const FILE: &str = "theme";

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

// ------------------------------------------------------------------ which windows were shown

#[derive(Default)]
struct State {
    /// Placed on the screen (size and position final).
    placed: HashSet<String>,
    /// Asked for by their pages.
    asked: HashSet<String>,
    shown: HashSet<String>,
    /// Windows of the last run (#369): shown behind the window in front (#629).
    behind: HashSet<String>,
    /// The window of the app that had the focus last.
    front: Option<String>,
}

/// Each window is shown by exactly one of: its page, its placing (the page asked before), the safety timer.
/// Every method returns whether the caller is to show it now.
#[derive(Default, Clone)]
pub struct Reveals(Arc<Mutex<State>>);

impl Reveals {
    /// The page has something to show. Before the window is placed nothing is shown yet (it would jump).
    pub fn ready(&self, label: &str) -> bool {
        let mut s = lock(&self.0);
        s.asked.insert(label.to_owned());
        s.placed.contains(label) && s.shown.insert(label.to_owned())
    }

    /// The window has its size and position. `behind`: it never comes in front of another by itself.
    pub fn placed(&self, label: &str, behind: bool) -> bool {
        let mut s = lock(&self.0);
        if behind {
            s.behind.insert(label.to_owned());
        }
        s.placed.insert(label.to_owned());
        s.asked.contains(label) && s.shown.insert(label.to_owned())
    }

    /// Shown now, whoever asks.
    pub fn force(&self, label: &str) -> bool {
        lock(&self.0).shown.insert(label.to_owned())
    }

    /// The safety timer: `show` runs after `after` unless the window was shown by then.
    pub fn arm(&self, label: &str, after: Duration, show: impl FnOnce() + Send + 'static) {
        let (me, label) = (self.clone(), label.to_owned());
        std::thread::spawn(move || {
            std::thread::sleep(after);
            if me.force(&label) {
                show();
            }
        });
    }

    /// `label` has the focus. WebView2 reports it for a window still hidden too: that one is not in front.
    pub fn focused(&self, label: &str) {
        let mut s = lock(&self.0);
        if s.shown.contains(label) {
            s.front = Some(label.to_owned());
        }
    }

    /// The window of the app that was in front last.
    pub fn front(&self) -> Option<String> {
        lock(&self.0).front.clone()
    }

    /// The window `label` is shown behind; None = it comes in front as any new window (or nothing is there yet).
    pub fn behind(&self, label: &str) -> Option<String> {
        let s = lock(&self.0);
        s.front.clone().filter(|f| f != label && s.behind.contains(label))
    }

    /// The window to focus after `label` is shown: itself – or the shown one in front when that was opened later
    /// (windows opened one after another finish in any order; the one opened last stays in front).
    pub fn focus_for(&self, label: &str) -> String {
        let mut s = lock(&self.0);
        match &s.front {
            Some(f) if order(f) > order(label) && !s.behind.contains(f) => f.clone(),
            _ => {
                s.front = Some(label.to_owned());
                label.to_owned()
            }
        }
    }
}

/// The order windows were opened in: main, then w-1, w-2, …
fn order(label: &str) -> u32 {
    label.rsplit_once('-').and_then(|(_, n)| n.parse().ok()).unwrap_or(0)
}

// ------------------------------------------------------------------ the theme

/// The theme chosen in the app (None = the system's) and the file it is kept in.
#[derive(Default)]
pub struct ThemePref(Mutex<(Option<PathBuf>, Option<Theme>)>);

/// Only the two words; anything else (`system`, a damaged file) = the system's theme.
fn parse(s: &str) -> Option<Theme> {
    match s.trim() {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    }
}

impl ThemePref {
    /// The theme of the last run.
    pub fn load(&self, file: Option<PathBuf>) {
        let kept = file.as_ref().and_then(|f| std::fs::read_to_string(f).ok()).and_then(|s| parse(&s));
        *lock(&self.0) = (file, kept);
    }

    pub fn get(&self) -> Option<Theme> {
        lock(&self.0).1
    }

    /// The choice from the page, kept for the next start; whether it changed. A file that can't be written costs
    /// only the colour of the first moment of the next start.
    pub fn set(&self, theme: &str) -> bool {
        let mut s = lock(&self.0);
        let new = parse(theme);
        if s.1 == new {
            return false;
        }
        s.1 = new;
        if let Some(file) = &s.0 {
            let word = match new {
                Some(Theme::Light) => "light",
                Some(_) => "dark",
                None => "system",
            };
            if let Some(dir) = file.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::write(file, word);
        }
        true
    }
}

/// The window's colour: the chosen theme, else the system's.
pub fn color(pref: Option<Theme>, system: Theme) -> Color {
    match pref.unwrap_or(system) {
        Theme::Dark => DARK,
        _ => LIGHT,
    }
}

// ------------------------------------------------------------------ windows

/// Every window of the configuration starts hidden (desktop only: elsewhere nothing would show it).
#[cfg(desktop)]
pub fn hide_at_first(config: &mut tauri::Config) {
    for w in &mut config.app.windows {
        w.visible = false;
    }
}

#[cfg(desktop)]
fn paint<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>, system: Option<Theme>) {
    use tauri::Manager;
    let system = system.or_else(|| win.theme().ok()).unwrap_or(Theme::Light);
    let _ = win.set_background_color(Some(color(win.state::<ThemePref>().get(), system)));
}

/// A new window with its final size and position: its colour, and shown – now if its page asked already, when it
/// asks, or after `SAFETY`.
#[cfg(desktop)]
pub fn prepare<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>, behind: bool) {
    use tauri::Manager;
    paint(win, None);
    let reveals = win.state::<Reveals>();
    if reveals.placed(win.label(), behind) {
        show(win);
        return;
    }
    let w = win.clone();
    reveals.arm(win.label(), SAFETY, move || show(&w));
}

/// Shows the window: with the focus (`focus_for`), or behind the one in front (`behind`). On the main thread, in one
/// go: nothing of the app comes between the showing and what is in front after it.
#[cfg(desktop)]
fn show<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>) {
    let w = win.clone();
    let _ = win.run_on_main_thread(move || show_now(&w));
}

#[cfg(desktop)]
fn show_now<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>) {
    use tauri::Manager;
    if let Some(front) = win.state::<Reveals>().behind(win.label()).and_then(|f| win.get_webview_window(&f)) {
        show_behind(win, &front);
        return;
    }
    let _ = win.show();
    let front = win.state::<Reveals>().focus_for(win.label());
    let _ = win.get_webview_window(&front).as_ref().unwrap_or(win).set_focus();
}

/// Shows `win` behind `front`; what the user has in front – a question of any window, another program – stays there
/// with the focus (#629). The system activates a window it shows, so the one before is activated again at once.
#[cfg(windows)]
fn show_behind<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>, front: &tauri::WebviewWindow<R>) {
    // SAFETY: a plain call.
    let before = unsafe { sys::GetForegroundWindow() };
    let _ = win.show();
    // (A minimized window is under all the others.)
    if let (Ok(w), Ok(f), Ok(false)) = (win.hwnd(), front.hwnd(), front.is_minimized()) {
        // SAFETY: windows of this app, alive on this (their) thread; only the order changes.
        unsafe { sys::SetWindowPos(w.0, f.0, 0, 0, 0, 0, sys::SWP_NOSIZE | sys::SWP_NOMOVE | sys::SWP_NOACTIVATE) };
    }
    if before.is_null() {
        let _ = front.set_focus();
        return;
    }
    // SAFETY: plain calls; a window gone meanwhile only makes the second one fail.
    unsafe {
        if sys::GetForegroundWindow() != before {
            sys::SetForegroundWindow(before);
        }
    }
}

#[cfg(all(desktop, not(windows)))]
fn show_behind<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>, front: &tauri::WebviewWindow<R>) {
    let _ = win.show();
    let _ = front.set_focus();
}

#[cfg(windows)]
mod sys {
    use std::ffi::c_void;

    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn GetForegroundWindow() -> *mut c_void;
        pub fn SetForegroundWindow(window: *mut c_void) -> i32;
        pub fn SetWindowPos(window: *mut c_void, after: *mut c_void, x: i32, y: i32, w: i32, h: i32, flags: u32) -> i32;
    }
    pub const SWP_NOSIZE: u32 = 0x1;
    pub const SWP_NOMOVE: u32 = 0x2;
    pub const SWP_NOACTIVATE: u32 = 0x10;
}

/// The focus and the system's theme followed.
#[cfg(desktop)]
pub fn on_event<R: tauri::Runtime>(window: &tauri::Window<R>, event: &tauri::WindowEvent) {
    use tauri::Manager;
    match event {
        tauri::WindowEvent::Focused(true) => window.state::<Reveals>().focused(window.label()),
        tauri::WindowEvent::ThemeChanged(theme) => {
            if let Some(w) = window.get_webview_window(window.label()) {
                paint(&w, Some(*theme));
            }
        }
        _ => {}
    }
}

/// The page has something to show (or to ask): its window is shown. Only the calling window, once – a reload
/// or a repeated call never takes the focus.
#[tauri::command]
pub fn window_ready<R: tauri::Runtime>(window: tauri::WebviewWindow<R>, reveals: tauri::State<'_, Reveals>) {
    if reveals.ready(window.label()) {
        #[cfg(desktop)]
        show(&window);
    }
}

/// The theme chosen in the app (`light`, `dark`, anything else = the system's): kept for the next start, and the
/// colour of every window now.
#[tauri::command]
pub async fn theme_set<R: tauri::Runtime>(app: tauri::AppHandle<R>, theme: String) {
    use tauri::Manager;
    if app.state::<ThemePref>().set(&theme) {
        #[cfg(desktop)]
        for w in app.webview_windows().values() {
            paint(w, None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    /// The safety timer (#602): a window whose page never asks is shown – once.
    #[test]
    fn a_silent_page_is_shown_after_the_limit() {
        let r = Reveals::default();
        assert!(!r.placed("main", false), "the page didn't ask yet");
        let (tx, rx) = mpsc::channel();
        r.arm("main", Duration::from_millis(20), move || tx.send(()).unwrap());
        rx.recv_timeout(Duration::from_secs(10)).expect("shown by the timer");
        assert!(!r.ready("main"), "the page asking later shows nothing again (no focus taken)");
        assert!(SAFETY >= Duration::from_secs(1) && SAFETY <= Duration::from_secs(3));
    }

    #[test]
    fn a_shown_window_is_left_by_the_timer() {
        let r = Reveals::default();
        r.placed("w-1", false);
        assert!(r.ready("w-1"));
        assert!(!r.ready("w-1"), "a reload of the page");
        let (tx, rx) = mpsc::channel::<()>();
        r.arm("w-1", Duration::from_millis(10), move || tx.send(()).unwrap());
        // The timer ends without showing: the closure (and its sender) is dropped unused.
        assert_eq!(rx.recv_timeout(Duration::from_secs(10)), Err(mpsc::RecvTimeoutError::Disconnected));
        // Another window has its own turn.
        r.placed("w-2", false);
        assert!(r.ready("w-2"));
    }

    /// Never shown before it has its place on the screen.
    #[test]
    fn a_window_is_placed_first() {
        let r = Reveals::default();
        assert!(!r.ready("w-1"), "asked before it was placed");
        assert!(r.placed("w-1", false), "shown as soon as it is");
        assert!(!r.force("w-1"));
    }

    /// The window opened last stays in front whatever order the pages finish in.
    #[test]
    fn the_last_opened_window_keeps_the_focus() {
        let r = Reveals::default();
        r.focused("w-12");
        assert_eq!(r.focus_for("main"), "main", "one still hidden never takes it");
        for w in ["main", "w-9", "w-10"] {
            r.force(w);
        }
        assert_eq!(r.focus_for("w-10"), "w-10");
        assert_eq!(r.focus_for("w-9"), "w-10", "opened earlier, finished later");
        r.focused("w-12");
        assert_eq!(r.focus_for("w-9"), "w-10", "a hidden one reporting the focus changes nothing");
        // The user went back to the first window: a new one takes the focus as always.
        r.focused("main");
        assert_eq!(r.focus_for("w-11"), "w-11");
    }

    /// The windows of the last run (#629): behind whatever window is in front, never in front of it.
    #[test]
    fn a_window_of_the_last_run_stays_behind() {
        let r = Reveals::default();
        r.placed("w-1", true);
        assert_eq!(r.behind("w-1"), None, "nothing in front yet: shown as any window");
        r.placed("main", false);
        assert!(r.ready("main"));
        assert_eq!(r.focus_for("main"), "main");
        assert_eq!((r.behind("w-1"), r.front()), (Some("main".into()), Some("main".into())));
        assert_eq!(r.behind("main"), None);
        r.placed("w-2", false);
        assert!(r.ready("w-2"));
        assert_eq!(r.behind("w-2"), None, "a new window comes in front");
        assert_eq!(r.focus_for("w-2"), "w-2");
        assert_eq!(r.behind("w-1"), Some("w-2".into()), "behind the one in front now");
        // The user went into it: it is the one in front.
        r.ready("w-1");
        r.focused("w-1");
        assert_eq!(r.behind("w-1"), None);
        // … a new window still opening comes in front of it, whatever the order they were opened in.
        r.placed("w-0", false);
        assert!(r.ready("w-0"));
        assert_eq!(r.focus_for("w-0"), "w-0");
    }

    #[test]
    fn the_theme_is_kept_for_the_next_start() {
        let dir = std::env::temp_dir().join(format!("aidraft-theme-{}", std::process::id()));
        let file = dir.join("config").join(FILE);
        let open = || {
            let t = ThemePref::default();
            t.load(Some(file.clone()));
            t
        };
        assert_eq!(open().get(), None, "no file: the system's");
        assert!(open().set("dark"));
        let t = open();
        assert_eq!(t.get(), Some(Theme::Dark));
        assert!(!t.set("dark"), "nothing changed, nothing written");
        assert!(t.set("light"));
        assert_eq!(open().get(), Some(Theme::Light));
        assert!(open().set("system"));
        assert_eq!(open().get(), None);
        std::fs::write(&file, "\u{0}purple").unwrap();
        assert_eq!(open().get(), None, "a damaged file: the system's");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_chosen_theme_wins_over_the_system() {
        assert_eq!(color(None, Theme::Dark), DARK);
        assert_eq!(color(None, Theme::Light), LIGHT);
        assert_eq!(color(Some(Theme::Light), Theme::Dark), LIGHT);
        assert_eq!(color(Some(Theme::Dark), Theme::Light), DARK);
    }

    /// The configured window – every further one is made from it (windows.rs `open`) – starts hidden.
    #[cfg(desktop)]
    #[test]
    fn the_configured_windows_start_hidden() {
        let mut config: tauri::Config = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        hide_at_first(&mut config);
        assert!(!config.app.windows.is_empty() && config.app.windows.iter().all(|w| !w.visible));
    }
}
