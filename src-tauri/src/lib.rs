#[cfg(desktop)]
use tauri::Manager;

// Shared entry point for desktop (main.rs) and mobile (iOS / iPadOS) builds.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init());

    // Loopback server for the Google OAuth redirect (desktop only; iPadOS needs a custom URL scheme).
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_oauth::init()).setup(|app| {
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
