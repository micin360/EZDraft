//! Where a further window goes (#629, D-224): a step from the one it is opened next to, and never exactly over
//! another window – each of them has to be seen. All of it stays inside the monitor's work area (above the taskbar).
//! There is no remembered position: every window of a start is placed here.

/// A window or an area of the screen, in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    fn right(&self) -> i32 {
        self.x + self.w
    }
    fn bottom(&self) -> i32 {
        self.y + self.h
    }

    /// Lying under `over`, it sticks out of it by at least `by` on some side.
    fn seen_under(&self, over: &Rect, by: i32) -> bool {
        self.x + by <= over.x || self.y + by <= over.y || self.right() - by >= over.right() || self.bottom() - by >= over.bottom()
    }
}

/// A window takes at most this much of the work area.
const SHARE: f64 = 0.96;
/// How many steps smaller a window is made when there is no other way to see them all.
const SHRINK: i32 = 6;

/// The largest size of a window in `area`.
fn within(size: (i32, i32), area: &Rect) -> (i32, i32) {
    (size.0.min((f64::from(area.w) * SHARE) as i32), size.1.min((f64::from(area.h) * SHARE) as i32))
}

/// The places for a window of `size`, best first: steps right and down from `from`, to the right only, then all over
/// the area. Every one is inside `area` (`size` fits it).
fn spots(size: (i32, i32), area: &Rect, from: (i32, i32), step: i32) -> Vec<(i32, i32)> {
    let (max_x, max_y) = (area.right() - size.0, area.bottom() - size.1);
    let base = (from.0.clamp(area.x, max_x), from.1.clamp(area.y, max_y));
    let mut out = vec![base];
    out.extend((1..).map(|k| (base.0 + k * step, base.1 + k * step)).take_while(|p| p.0 <= max_x && p.1 <= max_y));
    out.extend((1..).map(|k| (base.0 + k * step, base.1)).take_while(|p| p.0 <= max_x));
    let line = |from: i32, to: i32| (0..).map(move |k| from + k * step).take_while(move |v| *v < to).chain(Some(to));
    for y in line(area.y, max_y) {
        out.extend(line(area.x, max_x).map(|x| (x, y)));
    }
    out
}

/// The place and size of a new window: `size` (made smaller only when it has to be, never under `min`), `near` = the
/// corner of the window it is opened next to (None = centred), `others` = the windows on the screen.
pub fn place(size: (i32, i32), min: (i32, i32), area: Rect, near: Option<(i32, i32)>, others: &[Rect], step: i32) -> Rect {
    let step = step.max(1);
    let full = within(size, &area);
    let min = (min.0.min(full.0), min.1.min(full.1));
    let centre = |s: (i32, i32)| (area.x + (area.w - s.0) / 2, area.y + (area.h - s.1) / 2);
    let find = |ok: &dyn Fn(&Rect) -> bool| {
        (0..=SHRINK).find_map(|k| {
            let s = ((full.0 - k * step).max(min.0), (full.1 - k * step).max(min.1));
            spots(s, &area, near.unwrap_or_else(|| centre(s)), step).into_iter().map(|(x, y)| Rect { x, y, w: s.0, h: s.1 }).find(|r| ok(r))
        })
    };
    // Whichever of two windows is in front, the other is seen – by a whole step, or at least by half of one.
    let apart = |by: i32| move |r: &Rect| others.iter().all(|o| o.seen_under(r, by) && r.seen_under(o, by));
    find(&apart(step))
        .or_else(|| find(&apart((step / 2).max(1))))
        // No such place (a large window over most of the screen): the new one, in front, covers none of them …
        .or_else(|| find(&|r: &Rect| others.iter().all(|o| o.seen_under(r, (step / 2).max(1)))))
        // … or at least lies on none exactly.
        .or_else(|| find(&|r: &Rect| others.iter().all(|o| (o.x, o.y) != (r.x, r.y))))
        .unwrap_or_else(|| {
            let (x, y) = centre(full);
            Rect { x, y, w: full.0, h: full.1 }
        })
}

/// One window placed at a time: the next one sees where it is.
static PLACING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Places the new hidden window `win` next to `near`. Called off the main thread only (it asks it for the windows).
pub fn place_window<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>, near: Option<&tauri::WebviewWindow<R>>, min: (f64, f64)) {
    use tauri::Manager;
    let _one = PLACING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let monitor = near.and_then(|n| n.current_monitor().ok().flatten()).or_else(|| win.current_monitor().ok().flatten());
    let (Some(monitor), Ok(outer), Ok(inner), Ok(own)) = (monitor, win.outer_size(), win.inner_size(), win.scale_factor()) else {
        // No monitor known: only kept on the screen.
        crate::fit_to_work_area(win);
        return;
    };
    let scale = monitor.scale_factor();
    let to_monitor = |v: u32| (f64::from(v) * scale / own).round() as i32;
    let frame = (to_monitor(outer.width.saturating_sub(inner.width)), to_monitor(outer.height.saturating_sub(inner.height)));
    let area = monitor.work_area();
    let area = Rect { x: area.position.x, y: area.position.y, w: area.size.width as i32, h: area.size.height as i32 };
    // Those lying somewhere on the screen; one still hidden has its place already. A maximized one is seen by nothing.
    let rect = |w: &tauri::WebviewWindow<R>| {
        if w.is_minimized().unwrap_or(true) || w.is_maximized().unwrap_or(true) || w.is_fullscreen().unwrap_or(true) {
            return None;
        }
        let (p, s) = (w.outer_position().ok()?, w.outer_size().ok()?);
        Some(Rect { x: p.x, y: p.y, w: s.width as i32, h: s.height as i32 })
    };
    let others: Vec<Rect> = win.app_handle().webview_windows().values().filter(|w| w.label() != win.label()).filter_map(rect).collect();
    let min = ((min.0 * scale) as i32 + frame.0, (min.1 * scale) as i32 + frame.1);
    let r = place((to_monitor(outer.width), to_monitor(outer.height)), min, area, near.and_then(rect).map(|n| (n.x, n.y)), &others, (32.0 * scale) as i32);

    let at = tauri::PhysicalPosition::new(r.x, r.y);
    let _ = win.set_position(at);
    // On a monitor with another scale the system resized it on the way, and may have moved it.
    if let (Ok(outer), Ok(inner)) = (win.outer_size(), win.inner_size()) {
        if (outer.width as i32, outer.height as i32) != (r.w, r.h) {
            // set_size() sets the INNER size (without title bar and borders).
            let inner_of = |all: i32, outer: u32, inner: u32| (all as u32).saturating_sub(outer.saturating_sub(inner));
            let _ = win.set_size(tauri::PhysicalSize::new(inner_of(r.w, outer.width, inner.width), inner_of(r.h, outer.height, inner.height)));
        }
    }
    if win.outer_position().is_ok_and(|p| p != at) {
        let _ = win.set_position(at);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The app's window (1280 × 760 inside) with its frame, and its least size, at a scale.
    fn sizes(scale: f64) -> ((i32, i32), (i32, i32)) {
        let of = |w: f64, h: f64| (((w + 16.0) * scale) as i32, ((h + 39.0) * scale) as i32);
        (of(1280.0, 760.0), of(760.0, 480.0))
    }

    /// `n` windows opened one after another: the first centred, each next to the first one, or to the one before.
    fn open(n: usize, area: Rect, scale: f64, chain: bool) -> Vec<Rect> {
        let (size, min) = sizes(scale);
        let mut all: Vec<Rect> = Vec::new();
        for _ in 0..n {
            let near = if chain { all.last() } else { all.first() }.map(|r| (r.x, r.y));
            let r = place(size, min, area, near, &all, (32.0 * scale) as i32);
            all.push(r);
        }
        all
    }

    fn inside(r: &Rect, a: &Rect) -> bool {
        r.x >= a.x && r.y >= a.y && r.right() <= a.right() && r.bottom() <= a.bottom()
    }

    const FULL_HD: Rect = Rect { x: 0, y: 0, w: 1920, h: 1032 };

    /// 1920 × 1080 at 100 %: a step right and down, as before.
    #[test]
    fn a_step_right_and_down_where_it_fits() {
        let w = open(3, FULL_HD, 1.0, false);
        assert_eq!((w[1].x - w[0].x, w[1].y - w[0].y), (32, 32));
        assert_eq!((w[2].x - w[0].x, w[2].y - w[0].y), (64, 64), "the second one opened from the same window too");
        assert!(w.iter().all(|r| (r.w, r.h) == sizes(1.0).0), "in full size");
    }

    /// 1920 × 1080 at 125 % (#629): no room below, so to the right.
    #[test]
    fn to_the_side_when_it_does_not_fit_below() {
        let area = Rect { x: 0, y: 0, w: 1920, h: 1020 };
        let w = open(4, area, 1.25, true);
        assert_eq!((w[1].x - w[0].x, w[1].y - w[0].y), (40, 0));
        assert!(w.iter().all(|r| (r.w, r.h) == (w[0].w, w[0].h)), "in the same size");
    }

    /// Every window is inside the work area and seen, whichever is in front: usual displays, scales and taskbars.
    #[test]
    fn all_windows_are_seen_on_any_display() {
        let areas = [(FULL_HD, 1.0), (Rect { h: 1020, ..FULL_HD }, 1.25), (Rect { h: 1008, ..FULL_HD }, 1.5), (Rect { x: 0, y: 0, w: 1366, h: 728 }, 1.0), (Rect { x: 0, y: 48, w: 1280, h: 672 }, 1.0), (Rect { x: -2560, y: 100, w: 2560, h: 1392 }, 1.0), (Rect { x: 0, y: 0, w: 3840, h: 2088 }, 1.5)];
        for (area, scale) in areas {
            for chain in [false, true] {
                let w = open(4, area, scale, chain);
                let by = (16.0 * scale) as i32;
                for (i, a) in w.iter().enumerate() {
                    assert!(inside(a, &area), "{area:?} {scale}: {a:?}");
                    let min = sizes(scale).1;
                    assert!(a.w >= min.0.min(area.w * 9 / 10) && a.h >= min.1.min(area.h * 9 / 10), "{area:?} {scale}: {a:?}");
                    for b in &w[i + 1..] {
                        assert!(a.seen_under(b, by) && b.seen_under(a, by), "{area:?} {scale}: {a:?} {b:?}");
                    }
                }
            }
        }
    }

    /// Next to a window reaching out of the screen, or on a display too small for anything: still inside.
    #[test]
    fn always_inside_the_work_area() {
        let (size, min) = sizes(1.0);
        for near in [(-500, -300), (1900, 1000), (9000, 9000)] {
            let near_rect = Rect { x: near.0, y: near.1, w: size.0, h: size.1 };
            assert!(inside(&place(size, min, FULL_HD, Some(near), &[near_rect], 32), &FULL_HD), "{near:?}");
        }
        let tiny = Rect { x: 0, y: 0, w: 640, h: 400 };
        for r in open(3, tiny, 1.0, true) {
            assert!(inside(&r, &tiny), "{r:?}");
        }
    }

    /// Over a window filling the screen nothing better is found: in front, inside, in full size.
    #[test]
    fn next_to_a_window_over_the_whole_screen() {
        let (size, min) = sizes(1.0);
        let r = place(size, min, FULL_HD, Some((0, 0)), &[FULL_HD], 32);
        assert!(inside(&r, &FULL_HD) && (r.w, r.h) == size, "{r:?}");
    }

    /// The first window: centred, at most 96 % of the area.
    #[test]
    fn centred_alone() {
        let r = place((2000, 1100), (776, 519), FULL_HD, None, &[], 32);
        assert_eq!((r.w, r.h), (1843, 990));
        assert_eq!((r.x, r.y), (38, 21));
    }
}
