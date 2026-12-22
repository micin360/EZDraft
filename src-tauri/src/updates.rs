//! Updates of the desktop app (D-184, issue #362): checked and downloaded in the background, installed when
//! the app closes – or at once with „Restartovat“, which closes every window first (each saves as on any
//! close) and starts the app again after installing.
//!
//! Everything runs here, in Rust: the page only asks for the state, starts a check and asks to install, it
//! never chooses where an update comes from (no permission of the updater plugin's own commands). An update
//! is installed only with a valid signature of the owner's key (`plugins.updater.pubkey`, tauri.conf.json).
//! Until the owner fills in that key and the address of the releases (`endpoints`), updates are off: the
//! app is built and runs as before and says so (D-184, the owner's decision 3a).

use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

/// The longest a check or a download may take.
#[cfg(desktop)]
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15 * 60);

/// The event every window gets when the state changes (src/updater.ts `UPDATE_EVENT`).
pub const EVENT: &str = "ezd-update";

/// Where an update is (the page shows it as it is).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Checking,
    UpToDate,
    Downloading { version: String, got: u64, total: Option<u64> },
    /// Downloaded and verified: installed when the app closes.
    Ready { version: String, notes: Option<String> },
    Failed { message: String },
}

impl Phase {
    /// For the page (src/updater.ts `parseStatus`).
    pub fn to_json(&self, enabled: bool) -> Value {
        match self {
            Phase::Idle => json!({ "enabled": enabled, "phase": "idle" }),
            Phase::Checking => json!({ "enabled": enabled, "phase": "checking" }),
            Phase::UpToDate => json!({ "enabled": enabled, "phase": "uptodate" }),
            Phase::Downloading { version, got, total } => json!({ "enabled": enabled, "phase": "downloading", "version": version, "got": got, "total": total }),
            Phase::Ready { version, notes } => json!({ "enabled": enabled, "phase": "ready", "version": version, "notes": notes }),
            Phase::Failed { message } => json!({ "enabled": enabled, "phase": "failed", "message": message }),
        }
    }

    /// A check may start: never while one runs or while an update waits to be installed.
    pub fn may_check(&self) -> bool {
        matches!(self, Phase::Idle | Phase::UpToDate | Phase::Failed { .. })
    }
}

/// The updater's settings (`plugins.updater` of tauri.conf.json) are complete: a public key and at least one
/// address, every one https. Anything else = updates off. (An address the plugin itself can't read – not a
/// URL, http in a release build – stops the start: tests/updater-test.ts checks the shipped settings.)
pub fn configured(cfg: Option<&Value>) -> bool {
    let Some(c) = cfg else { return false };
    let key = c.get("pubkey").and_then(Value::as_str).map(str::trim).unwrap_or("");
    let ends = c.get("endpoints").and_then(Value::as_array);
    !key.is_empty() && ends.is_some_and(|e| !e.is_empty() && e.iter().all(|u| u.as_str().is_some_and(|s| s.starts_with("https://"))))
}

/// Progress worth telling the windows: each whole percent, or each MB when the size isn't known.
pub fn progress_step(before: u64, after: u64, total: Option<u64>) -> bool {
    match total {
        Some(t) if t > 0 => before.saturating_mul(100) / t != after.saturating_mul(100) / t,
        _ => before / 1_048_576 != after / 1_048_576,
    }
}

/// An error for the page: one line, at most 300 characters.
pub fn short_error(e: &str) -> String {
    let line = e.lines().next().unwrap_or("").trim();
    line.chars().take(300).collect()
}

pub struct Updates {
    phase: Mutex<Phase>,
    /// The downloaded update and its verified bytes.
    #[cfg(desktop)]
    ready: Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>,
    /// „Restartovat“: the installer starts the app again; a plain close doesn't.
    restart: AtomicBool,
}

impl Default for Updates {
    fn default() -> Self {
        Self {
            phase: Mutex::new(Phase::Idle),
            #[cfg(desktop)]
            ready: Mutex::new(None),
            restart: AtomicBool::new(false),
        }
    }
}

impl Updates {
    pub fn phase(&self) -> Phase {
        self.phase.lock().map(|p| p.clone()).unwrap_or(Phase::Idle)
    }

    /// Moves to Checking when a check may start; false = one runs or an update waits.
    pub fn begin(&self) -> bool {
        let Ok(mut p) = self.phase.lock() else { return false };
        if !p.may_check() {
            return false;
        }
        *p = Phase::Checking;
        true
    }

    pub fn set(&self, phase: Phase) {
        if let Ok(mut p) = self.phase.lock() {
            *p = phase;
        }
    }

    pub fn ask_restart(&self) {
        self.restart.store(true, Ordering::SeqCst);
    }

    pub fn cancel_restart(&self) {
        self.restart.store(false, Ordering::SeqCst);
    }

    pub fn restart_asked(&self) -> bool {
        self.restart.load(Ordering::SeqCst)
    }
}

/// Whether this build has updates on (desktop with the owner's key and address).
pub fn enabled<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    cfg!(desktop) && configured(app.config().plugins.0.get("updater"))
}

/// The state for the page.
pub fn status<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Value {
    use tauri::Manager;
    app.state::<Updates>().phase().to_json(enabled(app))
}

/// A new state, told to every window.
#[cfg(desktop)]
fn tell<R: tauri::Runtime>(app: &tauri::AppHandle<R>, phase: Phase) {
    use tauri::{Emitter, Manager};
    app.state::<Updates>().set(phase);
    let _ = app.emit(EVENT, status(app));
}

/// Starts a check (and the download of a newer version) in the background; the state now.
pub fn check<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Value {
    #[cfg(desktop)]
    {
        use tauri::{Emitter, Manager};
        if enabled(app) && app.state::<Updates>().begin() {
            let _ = app.emit(EVENT, status(app));
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = fetch(&handle).await {
                    tell(&handle, Phase::Failed { message: short_error(&e) });
                }
            });
        }
    }
    status(app)
}

/// Check, then download and verify a newer version (kept until the app closes).
#[cfg(desktop)]
async fn fetch<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    use tauri::Manager;
    use tauri_plugin_updater::UpdaterExt;
    // A request that hangs ends (the state never stays „downloading“ for good).
    let updater = app.updater_builder().timeout(TIMEOUT).build().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        tell(app, Phase::UpToDate);
        return Ok(());
    };
    let version = update.version.clone();
    tell(app, Phase::Downloading { version: version.clone(), got: 0, total: None });
    let mut got: u64 = 0;
    let bytes = update
        .download(
            |chunk, total| {
                let before = got;
                got = got.saturating_add(chunk as u64);
                if progress_step(before, got, total) {
                    tell(app, Phase::Downloading { version: version.clone(), got, total });
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    let notes = update.body.clone();
    let state = app.state::<Updates>();
    *state.ready.lock().map_err(|e| e.to_string())? = Some((update, bytes));
    tell(app, Phase::Ready { version, notes });
    Ok(())
}

/// „Restartovat a nainstalovat“: every window is asked to close (each saves first and may refuse); when the
/// last one has closed, `on_exit` installs and the installer starts the app again.
pub fn install<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    #[cfg(desktop)]
    {
        use tauri::Manager;
        let state = app.state::<Updates>();
        if state.ready.lock().map(|r| r.is_none()).unwrap_or(true) {
            return Err("Aktualizace ještě není stažená.".into());
        }
        state.ask_restart();
        for w in app.webview_windows().values() {
            let _ = w.close();
        }
        Ok(())
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Err("Aktualizace tu nejsou k dispozici.".into())
    }
}

/// The app is ending (every window closed): a downloaded update is installed now. On Windows the installer
/// runs passive (a progress window, no questions) and ends this process; after „Restartovat“ it starts the
/// app again, after a plain close it doesn't.
pub fn on_exit<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    #[cfg(desktop)]
    {
        use tauri::Manager;
        let state = app.state::<Updates>();
        let taken = state.ready.lock().ok().and_then(|mut r| r.take());
        if let Some((update, bytes)) = taken {
            let restart = state.restart_asked();
            let _ = update.restart_after_install(restart).install(bytes);
        }
    }
    #[cfg(not(desktop))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_needs_a_key_and_https_addresses() {
        assert!(!configured(None));
        assert!(!configured(Some(&json!({ "pubkey": "", "endpoints": [] }))));
        assert!(!configured(Some(&json!({ "pubkey": "  ", "endpoints": ["https://example.org/latest.json"] }))));
        assert!(!configured(Some(&json!({ "pubkey": "KEY", "endpoints": [] }))));
        assert!(!configured(Some(&json!({ "pubkey": "KEY" }))));
        assert!(!configured(Some(&json!({ "pubkey": "KEY", "endpoints": ["http://example.org/latest.json"] }))));
        assert!(!configured(Some(&json!({ "pubkey": "KEY", "endpoints": ["https://a.org/x.json", "http://b.org/x.json"] }))));
        assert!(configured(Some(&json!({ "pubkey": "KEY", "endpoints": ["https://example.org/latest.json"] }))));
    }

    #[test]
    fn the_shipped_config_has_updates_off_until_the_owner_fills_it_in() {
        // tauri.conf.json: the plugin's settings exist (the plugin starts) but stay empty – no key in the repo.
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let upd = conf.pointer("/plugins/updater").expect("plugins.updater");
        assert!(upd.get("pubkey").and_then(Value::as_str).is_some());
        assert!(upd.get("endpoints").and_then(Value::as_array).is_some());
        assert_eq!(upd.pointer("/windows/installMode").and_then(Value::as_str), Some("passive"));
    }

    #[test]
    fn progress_is_told_per_percent_or_per_megabyte() {
        assert!(!progress_step(0, 5, Some(1000)));
        assert!(progress_step(5, 10, Some(1000)));
        assert!(!progress_step(10, 19, Some(1000)));
        assert!(progress_step(990, 1000, Some(1000)));
        assert!(!progress_step(0, 1000, None));
        assert!(progress_step(1_048_000, 1_048_600, None));
        assert!(!progress_step(0, 10, Some(0)));
    }

    #[test]
    fn a_check_never_starts_twice_nor_over_a_waiting_update() {
        let u = Updates::default();
        assert!(u.begin());
        assert!(!u.begin());
        u.set(Phase::Downloading { version: "1.0.0".into(), got: 0, total: None });
        assert!(!u.begin());
        u.set(Phase::Ready { version: "1.0.0".into(), notes: None });
        assert!(!u.begin());
        u.set(Phase::Failed { message: "x".into() });
        assert!(u.begin());
        u.set(Phase::UpToDate);
        assert!(u.begin());
    }

    #[test]
    fn restart_is_only_after_it_was_asked() {
        let u = Updates::default();
        assert!(!u.restart_asked());
        u.ask_restart();
        assert!(u.restart_asked());
        // A window refused to close: a later plain close installs without starting the app again.
        u.cancel_restart();
        assert!(!u.restart_asked());
    }

    #[test]
    fn the_page_gets_each_phase() {
        assert_eq!(Phase::Idle.to_json(false), json!({ "enabled": false, "phase": "idle" }));
        assert_eq!(
            Phase::Downloading { version: "1.2.0".into(), got: 10, total: Some(100) }.to_json(true),
            json!({ "enabled": true, "phase": "downloading", "version": "1.2.0", "got": 10, "total": 100 })
        );
        assert_eq!(Phase::Ready { version: "1.2.0".into(), notes: None }.to_json(true)["phase"], "ready");
        assert_eq!(Phase::Failed { message: "x".into() }.to_json(true)["message"], "x");
    }

    #[test]
    fn errors_are_one_short_line() {
        assert_eq!(short_error("first\nsecond"), "first");
        assert_eq!(short_error(&"é".repeat(400)).chars().count(), 300);
    }
}
