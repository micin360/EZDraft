//! Project libraries (D-164, issue #368): folders with projects the user added in Nastavení, outside
//! Documents, Desktop and Downloads. Their files are opened and saved without the once-per-run
//! confirmation of D-097 – the folder is granted at every start, as the fixed folders are.
//!
//! Only a folder the user has just picked in the folder dialog of the same window can be added (as
//! `grant_folder`, D-126 – the page never names a folder it gets access to); the list lives in the app's
//! config folder (`libraries.json`), never in the page's storage. A folder that is gone is kept in the list
//! (an unplugged disk) but not granted. Removing one takes it off the list at once; the access granted in
//! this run ends with it (the scope can't take a grant back).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const FILE: &str = "libraries.json";
/// More would only be a mistake (and a long list to grant at every start).
pub const MAX: usize = 32;

#[derive(Default)]
pub struct Libraries {
    file: Option<PathBuf>,
    dirs: Mutex<Vec<PathBuf>>,
}

/// A path compared as the system does: case-insensitively on Windows and macOS, without a trailing separator.
fn key(p: &Path) -> String {
    let s = p.to_string_lossy();
    let s = s.trim_end_matches(['/', '\\']);
    if cfg!(any(windows, target_os = "macos")) {
        s.to_lowercase()
    } else {
        s.to_string()
    }
}

/// A drive, a share or a Unix path – never a device or a `\\?\` path (`\\.\pipe\…`), as D-161's arguments.
fn plain(p: &Path) -> bool {
    match p.components().next() {
        Some(std::path::Component::Prefix(prefix)) => matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::UNC(..)),
        _ => true,
    }
}

/// The stored list: `{"v":1,"dirs":[…]}`; anything else (missing, damaged) = none. Only absolute paths,
/// each once, at most `MAX`.
pub fn parse(text: &str) -> Vec<PathBuf> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else { return Vec::new() };
    let mut out: Vec<PathBuf> = Vec::new();
    for d in v["dirs"].as_array().into_iter().flatten().filter_map(|d| d.as_str()) {
        let p = PathBuf::from(d);
        if p.is_absolute() && plain(&p) && !out.iter().any(|o| key(o) == key(&p)) && out.len() < MAX {
            out.push(p);
        }
    }
    out
}

pub fn serialize(dirs: &[PathBuf]) -> String {
    let list: Vec<String> = dirs.iter().filter_map(|d| d.to_str().map(str::to_owned)).collect();
    serde_json::json!({ "v": 1, "dirs": list }).to_string()
}

/// Added at the end; false = already there (or the list is full – `full`).
pub fn add(dirs: &mut Vec<PathBuf>, p: PathBuf) -> Result<bool, &'static str> {
    if dirs.iter().any(|o| key(o) == key(&p)) {
        return Ok(false);
    }
    if !p.is_absolute() || !plain(&p) {
        return Err("tuto složku nejde přidat jako knihovnu");
    }
    if dirs.len() >= MAX {
        return Err("knihoven je příliš mnoho – nejdřív některou odeberte");
    }
    dirs.push(p);
    Ok(true)
}

/// False = not in the list.
pub fn remove(dirs: &mut Vec<PathBuf>, p: &Path) -> bool {
    let before = dirs.len();
    dirs.retain(|o| key(o) != key(p));
    dirs.len() != before
}

/// Written whole or not at all (a temporary file renamed over it).
fn save(file: &Path, dirs: &[PathBuf]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(serialize(dirs).as_bytes())?;
        // On the disk before it replaces the list (a power cut never leaves an empty list).
        f.sync_all()?;
    }
    std::fs::rename(&tmp, file)
}

impl Libraries {
    /// Read at the start (`file` = None: nowhere to keep them – none, and adding fails).
    pub fn load(file: Option<PathBuf>) -> Self {
        let dirs = file.as_deref().and_then(|f| std::fs::read_to_string(f).ok()).map(|t| parse(&t)).unwrap_or_default();
        Libraries { file, dirs: Mutex::new(dirs) }
    }

    pub fn dirs(&self) -> Vec<PathBuf> {
        self.dirs.lock().map(|d| d.clone()).unwrap_or_default()
    }

    /// The list for the page: each folder and whether it is there now.
    pub fn to_json(&self) -> serde_json::Value {
        let list: Vec<serde_json::Value> = self
            .dirs()
            .iter()
            .filter_map(|d| Some(serde_json::json!({ "path": d.to_str()?, "available": d.is_dir() })))
            .collect();
        serde_json::Value::Array(list)
    }

    /// Adds and stores `p` (the stored list unchanged when it can't be written). True = new.
    pub fn add(&self, p: PathBuf) -> Result<bool, String> {
        self.change(|dirs| add(dirs, p).map_err(str::to_owned))
    }

    pub fn remove(&self, p: &Path) -> Result<bool, String> {
        self.change(|dirs| Ok(remove(dirs, p)))
    }

    fn change(&self, f: impl FnOnce(&mut Vec<PathBuf>) -> Result<bool, String>) -> Result<bool, String> {
        let file = self.file.as_deref().ok_or("knihovny tu nejde uložit")?;
        let mut dirs = self.dirs.lock().map_err(|e| e.to_string())?;
        let mut next = dirs.clone();
        let changed = f(&mut next)?;
        if changed {
            save(file, &next).map_err(|e| format!("seznam knihoven se nepodařilo uložit: {e}"))?;
            *dirs = next;
        }
        Ok(changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    const A: &str = r"D:\Scénáře";
    #[cfg(not(windows))]
    const A: &str = "/srv/Scénáře";
    #[cfg(windows)]
    const B: &str = r"\\server\share\Film";
    #[cfg(not(windows))]
    const B: &str = "/mnt/share/Film";

    #[test]
    fn the_stored_list() {
        let dirs = vec![PathBuf::from(A), PathBuf::from(B)];
        assert_eq!(parse(&serialize(&dirs)), dirs);
        for bad in ["", "{", "[]", r#"{"dirs":"x"}"#, r#"{"dirs":[1,null]}"#] {
            assert!(parse(bad).is_empty(), "{bad}");
        }
        // Relative paths and repeats never come in.
        let text = serde_json::json!({ "v": 1, "dirs": ["relativni", A, A, format!("{A}/")] }).to_string();
        assert_eq!(parse(&text), vec![PathBuf::from(A)]);
        #[cfg(windows)]
        assert!(parse(&serde_json::json!({ "dirs": [r"\\.\pipe\x", r"\\?\C:\x"] }).to_string()).is_empty(), "never a device path");
        let many: Vec<String> = (0..MAX + 5).map(|i| format!("{A}{i}")).collect();
        assert_eq!(parse(&serde_json::json!({ "dirs": many }).to_string()).len(), MAX);
    }

    #[test]
    fn add_and_remove() {
        let mut dirs = Vec::new();
        assert_eq!(add(&mut dirs, PathBuf::from(A)), Ok(true));
        assert_eq!(add(&mut dirs, PathBuf::from(format!("{A}/"))), Ok(false), "the same folder");
        #[cfg(windows)]
        assert_eq!(add(&mut dirs, PathBuf::from(A.to_uppercase())), Ok(false), "case on Windows");
        assert_eq!(add(&mut dirs, PathBuf::from(B)), Ok(true));
        assert!(remove(&mut dirs, Path::new(A)));
        assert!(!remove(&mut dirs, Path::new(A)));
        assert_eq!(dirs, vec![PathBuf::from(B)]);
        assert!(add(&mut dirs, PathBuf::from("relativni")).is_err());
        #[cfg(windows)]
        assert!(add(&mut dirs, PathBuf::from(r"\\.\pipe\x")).is_err());
        let mut full: Vec<PathBuf> = (0..MAX).map(|i| PathBuf::from(format!("{A}{i}"))).collect();
        assert!(add(&mut full, PathBuf::from(B)).is_err());
    }

    #[test]
    fn stored_and_read_again() {
        let dir = std::env::temp_dir().join(format!("ezd-lib-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let file = dir.join("cfg").join(FILE);
        let l = Libraries::load(Some(file.clone()));
        assert!(l.dirs().is_empty());
        assert_eq!(l.add(PathBuf::from(A)), Ok(true));
        assert_eq!(l.add(PathBuf::from(B)), Ok(true));
        assert_eq!(Libraries::load(Some(file.clone())).dirs(), vec![PathBuf::from(A), PathBuf::from(B)], "after a restart");
        assert_eq!(l.remove(Path::new(B)), Ok(true));
        assert_eq!(Libraries::load(Some(file.clone())).dirs(), vec![PathBuf::from(A)]);
        assert!(!dir.join("cfg").join("libraries.json.tmp").exists(), "no temporary file left");
        // Nowhere to keep them: adding fails, nothing kept.
        let none = Libraries::load(None);
        assert!(none.add(PathBuf::from(A)).is_err());
        assert!(none.dirs().is_empty());
        // A list that can't be written stays as it was.
        let blocked = dir.join("blocked");
        std::fs::write(&blocked, "x").unwrap();
        let l2 = Libraries::load(Some(blocked.join(FILE)));
        assert!(l2.add(PathBuf::from(A)).is_err());
        assert!(l2.dirs().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_page_sees_whether_a_folder_is_there() {
        let here = std::env::temp_dir();
        let l = Libraries { file: None, dirs: Mutex::new(vec![here.clone(), here.join("ezd-nikde-neni")]) };
        let v = l.to_json();
        assert_eq!(v[0]["available"], true);
        assert_eq!(v[1]["available"], false);
        assert_eq!(v[1]["path"], here.join("ezd-nikde-neni").to_str().unwrap());
    }
}
