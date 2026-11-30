//! Writing a local project file safely (#69, #70, D-075).
//!
//! Every write and rename of a project file takes a short lock of the operating system on a helper
//! file in the app's data folder (`locks/v1-<hash of the real path>.lock`), so two running instances
//! of the app (their WebViews may not share Web Locks) never interleave. Under it the write checks
//! the condition it was decided under (`Expect`), writes a temporary file next to the project,
//! flushes it and renames it over the project: the file is always the whole old or the whole new
//! version (a crash, a full disk or a power cut in the middle leaves the old one).
//!
//! Only `std` (+ `serde_json` for the project check): testable with `rustc --test` without Tauri.
//! The lock is held only inside one call – never across calls, so it can't leak.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// What the caller decided against.
#[derive(Debug, Clone, PartialEq)]
pub enum Expect {
    /// A new file: written only if none is there.
    Absent,
    /// An existing file (its time unknown): never re-created if it vanished.
    Exists,
    /// An existing file with this time of change (ms, as the fs plugin reports it).
    Mtime(String),
}

impl Expect {
    pub fn parse(s: &str) -> Option<Expect> {
        match s {
            "absent" => Some(Expect::Absent),
            "exists" => Some(Expect::Exists),
            _ => s.strip_prefix("mtime:").map(|m| Expect::Mtime(m.to_string())),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// Written; `atomic` false = written in place (the folder doesn't allow a new file).
    Written { mtime: String, atomic: bool },
    /// Renamed (the new path).
    Renamed { dir: String, file: String },
    /// Only the folder renamed and its way back failed: the project is at `dir`/`file` now (#72).
    Half { dir: String, file: String, why: String },
    /// The file differs from what was decided against (its time now, if it is there).
    Changed { mtime: Option<String> },
    /// A file is there although none was expected (or the target of a rename exists).
    Exists,
    /// The file (or its folder) is not there: never re-created.
    Missing,
    /// Another instance holds the file (lock or, on Windows, the file itself) – try again later.
    Busy,
    /// The file is write-protected or belongs to another user: never replaced.
    ReadOnly,
    /// The file there (or the content) is not a project: nothing written.
    NotProject,
    /// The path is not allowed (outside the permitted folders, not a project file name …).
    Forbidden(String),
}

impl Outcome {
    /// As sent to the web view: `{"kind": …, …}`.
    pub fn to_json(&self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Outcome::Written { mtime, atomic } => json!({ "kind": "written", "mtime": mtime, "atomic": atomic }),
            Outcome::Renamed { dir, file } => json!({ "kind": "renamed", "dir": dir, "file": file }),
            Outcome::Half { dir, file, why } => json!({ "kind": "half", "dir": dir, "file": file, "why": why }),
            Outcome::Changed { mtime } => json!({ "kind": "changed", "mtime": mtime }),
            Outcome::Exists => json!({ "kind": "exists" }),
            Outcome::Missing => json!({ "kind": "missing" }),
            Outcome::Busy => json!({ "kind": "busy" }),
            Outcome::ReadOnly => json!({ "kind": "readonly" }),
            Outcome::NotProject => json!({ "kind": "notproject" }),
            Outcome::Forbidden(why) => json!({ "kind": "forbidden", "why": why }),
        }
    }
}

/// Where the lock files live (None = no OS lock, only the conditions) and how long to wait for one.
pub struct Locks<'a> {
    pub dir: Option<&'a Path>,
    pub wait: Duration,
}

/// Time of change in ms – exactly as tauri-plugin-fs reports it (`stat().mtime`), "0" when unknown.
pub fn mtime_ms(meta: &fs::Metadata) -> String {
    match meta.modified() {
        Ok(t) => t
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or_else(|e| e.duration().as_millis() as u64)
            .to_string(),
        Err(_) => "0".to_string(),
    }
}

/// A project file name: one plain name ending in `.json`, not hidden, nothing Windows treats specially.
pub fn check_name(file: &str) -> Result<(), String> {
    let lower = file.to_lowercase();
    if file.is_empty() || file.starts_with('.') || file.ends_with(' ') {
        return Err("neplatný název souboru".into());
    }
    if file.chars().any(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()) {
        return Err("neplatný znak v názvu souboru".into());
    }
    if !lower.ends_with(".json") {
        return Err("jen soubory projektu (.json)".into());
    }
    let stem = lower.split('.').next().unwrap_or("").trim_end();
    let reserved = matches!(stem, "con" | "prn" | "aux" | "nul")
        || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        return Err("rezervovaný název souboru".into());
    }
    Ok(())
}

/// An absolute folder without `.` / `..` (the caller gives plain paths; anything else is refused).
fn check_dir(dir: &Path) -> Result<(), String> {
    if !dir.is_absolute() {
        return Err("cesta není absolutní".into());
    }
    if dir.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err("cesta obsahuje . nebo ..".into());
    }
    let s = dir.to_string_lossy();
    if s.starts_with(r"\\.\") || s.to_ascii_lowercase().starts_with(r"\\?\globalroot") {
        return Err("cesta k zařízení".into());
    }
    Ok(())
}

/// The real path of `dir`/`file`: the folder resolved (symlinks, 8.3 names, letter case on Windows);
/// a file that is a symlink is followed (the link stays, its target is written) – the target must be
/// a project file name too. Err(Missing) when the folder isn't there.
pub fn resolve(dir: &Path, file: &str) -> Result<PathBuf, Outcome> {
    check_dir(dir).map_err(Outcome::Forbidden)?;
    check_name(file).map_err(Outcome::Forbidden)?;
    let real_dir = match fs::canonicalize(dir) {
        Ok(d) => d,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(Outcome::Missing),
        Err(_) => return Err(Outcome::Missing),
    };
    let target = real_dir.join(file);
    match fs::symlink_metadata(&target) {
        Ok(m) if m.file_type().is_symlink() => {
            let real = fs::canonicalize(&target).map_err(|_| Outcome::Missing)?;
            let name = real.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            check_name(&name).map_err(Outcome::Forbidden)?;
            Ok(real)
        }
        Ok(m) if !m.is_file() => Err(Outcome::Forbidden("není to soubor".into())),
        _ => Ok(target),
    }
}

/// FNV-1a 64 – stable across Rust versions (two app versions running at once share the lock).
fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// Name of the lock file of a real path (letter case unified: a shared lock only makes writes wait).
pub fn lock_name(real: &Path) -> String {
    format!("v1-{:016x}.lock", fnv1a64(real.to_string_lossy().to_lowercase().as_bytes()))
}

/// Takes the OS lock of `real` (waits up to `locks.wait`). Ok(None) = no locking possible here
/// (no lock folder, a file system without locks): the conditions still apply.
fn lock(locks: &Locks, real: &Path) -> Result<Option<File>, Outcome> {
    let Some(dir) = locks.dir else { return Ok(None) };
    if fs::create_dir_all(dir).is_err() {
        return Ok(None);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    let mut opts = OpenOptions::new();
    opts.create(true).write(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let Ok(f) = opts.open(dir.join(lock_name(real))) else { return Ok(None) };
    let start = Instant::now();
    loop {
        match f.try_lock() {
            Ok(()) => return Ok(Some(f)),
            Err(fs::TryLockError::WouldBlock) => {
                if start.elapsed() >= locks.wait {
                    return Err(Outcome::Busy);
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(fs::TryLockError::Error(_)) => return Ok(None), // unsupported here (some network drives)
        }
    }
}

/// Content that is an EZDraft project (a JSON object with a `blocks` array).
pub fn is_project(bytes: &[u8]) -> bool {
    matches!(serde_json::from_slice::<serde_json::Value>(bytes), Ok(serde_json::Value::Object(o)) if o.get("blocks").map_or(false, |b| b.is_array()))
}

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn temp_path(real: &Path) -> PathBuf {
    let name = real.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
    // Not ending in .json (never taken for a project), not hidden on Windows (the attribute would move to the project).
    real.with_file_name(format!(".{}.{}-{}-{}.tmp", name, std::process::id(), nanos, COUNTER.fetch_add(1, Ordering::Relaxed)))
}

/// Windows: another program (antivirus, cloud sync) may hold the file for a moment.
fn transient(e: &io::Error) -> bool {
    cfg!(windows) && matches!(e.raw_os_error(), Some(5) | Some(32) | Some(33))
}

fn rename_retry(from: &Path, to: &Path) -> io::Result<()> {
    let mut tries = 0;
    loop {
        match fs::rename(from, to) {
            Err(e) if transient(&e) && tries < 10 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(100));
            }
            r => return r,
        }
    }
}

fn sync_dir(_dir: &Path) {
    // The rename itself durable (best effort: some file systems refuse it).
    #[cfg(unix)]
    if let Ok(d) = File::open(_dir) {
        let _ = d.sync_all();
    }
}

fn written(real: &Path, atomic: bool) -> Outcome {
    match fs::metadata(real) {
        Ok(m) => Outcome::Written { mtime: mtime_ms(&m), atomic },
        Err(_) => Outcome::Written { mtime: "0".into(), atomic },
    }
}

/// Writes `data` to `dir`/`file` under the OS lock if `expect` still holds (see the module comment).
/// `allowed`: whether the real path may be written (the permitted folders). Errors other than the
/// outcomes come back as `Err` (shown as „not saved“; the file is untouched).
pub fn write(locks: &Locks, dir: &Path, file: &str, data: &[u8], expect: &Expect, allowed: &dyn Fn(&Path) -> bool) -> io::Result<Outcome> {
    let real = match resolve(dir, file) {
        Ok(r) => r,
        Err(o) => return Ok(o),
    };
    if !allowed(&real) {
        return Ok(Outcome::Forbidden("mimo povolené složky".into()));
    }
    if !is_project(data) {
        return Ok(Outcome::NotProject);
    }
    let _guard = match lock(locks, &real) {
        Ok(g) => g,
        Err(o) => return Ok(o),
    };
    let meta = match fs::metadata(&real) {
        Ok(m) => Some(m),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    match (expect, &meta) {
        (Expect::Absent, Some(_)) => return Ok(Outcome::Exists),
        (Expect::Exists | Expect::Mtime(_), None) => return Ok(Outcome::Missing),
        (Expect::Mtime(v), Some(m)) if *v != mtime_ms(m) => return Ok(Outcome::Changed { mtime: Some(mtime_ms(m)) }),
        _ => {}
    }
    let parent = real.parent().unwrap_or(Path::new("/")).to_path_buf();

    let Some(meta) = meta else {
        // A new file: created only if still none is there; nothing to keep whole.
        let mut f = match OpenOptions::new().write(true).create_new(true).open(&real) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Ok(Outcome::Exists),
            Err(e) => return Err(e),
        };
        f.write_all(data)?;
        f.sync_all()?;
        sync_dir(&parent);
        return Ok(written(&real, false));
    };

    if meta.permissions().readonly() {
        return Ok(Outcome::ReadOnly);
    }
    // Never write over something that isn't a project (a wrong path must not destroy another file).
    // Skipped for a file whose time the caller knows (it read it as a project).
    if !matches!(expect, Expect::Mtime(_)) {
        let mut buf = Vec::new();
        File::open(&real)?.read_to_end(&mut buf)?;
        if !is_project(&buf) {
            return Ok(Outcome::NotProject);
        }
    }

    let tmp = temp_path(&real);
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut t = match opts.open(&tmp) {
        Ok(t) => t,
        Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
            // The folder doesn't allow a new file (a shared folder): written in place, as before – the
            // project is saved (decided by the user, D-075), just not atomically.
            let mut f = OpenOptions::new().write(true).truncate(true).open(&real)?;
            f.write_all(data)?;
            f.sync_all()?;
            return Ok(written(&real, false));
        }
        Err(e) => return Err(e),
    };
    let done = (|| -> io::Result<Option<Outcome>> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            // Another user's file is never replaced by one of ours.
            if t.metadata()?.uid() != meta.uid() {
                return Ok(Some(Outcome::ReadOnly));
            }
        }
        t.write_all(data)?;
        t.sync_all()?;
        drop(t);
        #[cfg(unix)]
        fs::set_permissions(&tmp, meta.permissions())?;
        match rename_retry(&tmp, &real) {
            Ok(()) => Ok(None),
            Err(e) if transient(&e) => Ok(Some(Outcome::Busy)),
            Err(e) => Err(e),
        }
    })();
    match done {
        Ok(None) => {
            sync_dir(&parent);
            Ok(written(&real, true))
        }
        Ok(Some(o)) => {
            let _ = fs::remove_file(&tmp);
            Ok(o)
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// Renames a project under the OS lock of its old path (#69): `to_dir` Some = the project folder moves
/// to `to_dir` (and the file in it is renamed to `to_file`), None = only the file is renamed in its
/// folder. A folder renamed but its file not: the folder goes back; that failing too -> Half (#72).
pub fn rename(locks: &Locks, dir: &Path, file: &str, to_dir: Option<&Path>, to_file: &str, allowed: &dyn Fn(&Path) -> bool) -> io::Result<Outcome> {
    let real = match resolve(dir, file) {
        Ok(r) => r,
        Err(o) => return Ok(o),
    };
    if let Err(why) = check_name(to_file) {
        return Ok(Outcome::Forbidden(why));
    }
    if !allowed(&real) {
        return Ok(Outcome::Forbidden("mimo povolené složky".into()));
    }
    let _guard = match lock(locks, &real) {
        Ok(g) => g,
        Err(o) => return Ok(o),
    };
    if !real.exists() {
        return Ok(Outcome::Missing);
    }
    let real_dir = real.parent().unwrap_or(Path::new("/")).to_path_buf();
    let real_file = real.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    match to_dir {
        None => {
            let target = real_dir.join(to_file);
            if !allowed(&target) {
                return Ok(Outcome::Forbidden("mimo povolené složky".into()));
            }
            if fs::symlink_metadata(&target).is_ok() {
                return Ok(Outcome::Exists);
            }
            fs::rename(&real, &target)?;
            sync_dir(&real_dir);
            Ok(Outcome::Renamed { dir: real_dir.to_string_lossy().into(), file: to_file.into() })
        }
        Some(to_dir) => {
            if let Err(why) = check_dir(to_dir) {
                return Ok(Outcome::Forbidden(why));
            }
            // The folder moves within its parent only.
            let (Some(parent), Some(name)) = (real_dir.parent(), to_dir.file_name()) else {
                return Ok(Outcome::Forbidden("neplatná složka".into()));
            };
            let new_dir = parent.join(name);
            if !allowed(&new_dir.join(to_file)) {
                return Ok(Outcome::Forbidden("mimo povolené složky".into()));
            }
            if fs::symlink_metadata(&new_dir).is_ok() {
                return Ok(Outcome::Exists);
            }
            fs::rename(&real_dir, &new_dir)?;
            match fs::rename(new_dir.join(&real_file), new_dir.join(to_file)) {
                Ok(()) => {
                    sync_dir(parent);
                    Ok(Outcome::Renamed { dir: new_dir.to_string_lossy().into(), file: to_file.into() })
                }
                Err(e) => match fs::rename(&new_dir, &real_dir) {
                    Ok(()) => Err(e),
                    Err(_) => Ok(Outcome::Half { dir: new_dir.to_string_lossy().into(), file: real_file, why: e.to_string() }),
                },
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier};

    const P: &[u8] = br#"{"format":"aidraft","blocks":[{"id":"b1","type":"action","text":"A"}]}"#;
    const Q: &[u8] = br#"{"format":"aidraft","blocks":[{"id":"b1","type":"action","text":"B"}]}"#;
    fn any(_: &Path) -> bool {
        true
    }

    struct T(PathBuf);
    impl T {
        fn new(tag: &str) -> T {
            let d = std::env::temp_dir().join(format!("aidraft-lf-{}-{}-{}", tag, std::process::id(), COUNTER.fetch_add(1, Ordering::Relaxed)));
            let _ = fs::remove_dir_all(&d);
            fs::create_dir_all(d.join("proj")).unwrap();
            fs::create_dir_all(d.join("locks")).unwrap();
            T(fs::canonicalize(d).unwrap())
        }
        fn proj(&self) -> PathBuf {
            self.0.join("proj")
        }
        fn locks(&self) -> Locks<'_> {
            Locks { dir: Some(Box::leak(self.0.join("locks").into_boxed_path())), wait: Duration::from_millis(200) }
        }
        fn read(&self, f: &str) -> Vec<u8> {
            fs::read(self.proj().join(f)).unwrap()
        }
        fn leftovers(&self) -> Vec<String> {
            fs::read_dir(self.proj()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).filter(|n| n.ends_with(".tmp")).collect()
        }
    }
    impl Drop for T {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn mtime(t: &T, f: &str) -> String {
        mtime_ms(&fs::metadata(t.proj().join(f)).unwrap())
    }

    #[test]
    fn conditions() {
        let t = T::new("cond");
        let l = t.locks();
        assert!(matches!(write(&l, &t.proj(), "p.json", P, &Expect::Exists, &any).unwrap(), Outcome::Missing));
        assert!(!t.proj().join("p.json").exists(), "a missing file is never created");
        assert!(matches!(write(&l, &t.proj(), "p.json", P, &Expect::Absent, &any).unwrap(), Outcome::Written { .. }));
        assert_eq!(write(&l, &t.proj(), "p.json", Q, &Expect::Absent, &any).unwrap(), Outcome::Exists);
        assert_eq!(t.read("p.json"), P, "an existing file is never overwritten as new");
        let m = mtime(&t, "p.json");
        assert!(matches!(write(&l, &t.proj(), "p.json", Q, &Expect::Mtime("1".into()), &any).unwrap(), Outcome::Changed { mtime: Some(ref x) } if *x == m));
        assert_eq!(t.read("p.json"), P);
        match write(&l, &t.proj(), "p.json", Q, &Expect::Mtime(m.clone()), &any).unwrap() {
            Outcome::Written { mtime, atomic } => {
                assert!(atomic);
                assert_eq!(mtime, self::mtime(&t, "p.json"), "the time returned is the file's");
            }
            o => panic!("{o:?}"),
        }
        assert_eq!(t.read("p.json"), Q);
        assert!(t.leftovers().is_empty(), "no temporary file left");
        assert!(matches!(write(&l, &t.proj(), "p.json", Q, &Expect::Exists, &any).unwrap(), Outcome::Written { .. }));
    }

    #[test]
    fn refuses() {
        let t = T::new("ref");
        let l = t.locks();
        fs::write(t.proj().join("settings.json"), br#"{"theme":"dark"}"#).unwrap();
        assert_eq!(write(&l, &t.proj(), "settings.json", P, &Expect::Exists, &any).unwrap(), Outcome::NotProject);
        assert_eq!(fs::read(t.proj().join("settings.json")).unwrap(), br#"{"theme":"dark"}"#);
        assert_eq!(write(&l, &t.proj(), "n.json", b"{\"x\":1}", &Expect::Absent, &any).unwrap(), Outcome::NotProject);
        for bad in ["x.txt", ".h.json", "a/b.json", "x:y.json", "CON.json", "com1.json", ""] {
            assert!(matches!(write(&l, &t.proj(), bad, P, &Expect::Absent, &any).unwrap(), Outcome::Forbidden(_)), "{bad}");
        }
        assert!(matches!(write(&l, Path::new("rel"), "p.json", P, &Expect::Absent, &any).unwrap(), Outcome::Forbidden(_)));
        assert!(matches!(write(&l, &t.proj().join("..").join("proj"), "p.json", P, &Expect::Absent, &any).unwrap(), Outcome::Forbidden(_)));
        assert!(matches!(write(&l, &t.proj(), "p.json", P, &Expect::Absent, &|_| false).unwrap(), Outcome::Forbidden(_)));
        assert!(!t.proj().join("p.json").exists());
        assert_eq!(write(&l, &t.proj().join("gone"), "p.json", P, &Expect::Exists, &any).unwrap(), Outcome::Missing);
        fs::write(t.proj().join("ro.json"), P).unwrap();
        let mut perm = fs::metadata(t.proj().join("ro.json")).unwrap().permissions();
        perm.set_readonly(true);
        fs::set_permissions(t.proj().join("ro.json"), perm).unwrap();
        assert_eq!(write(&l, &t.proj(), "ro.json", Q, &Expect::Exists, &any).unwrap(), Outcome::ReadOnly);
        assert_eq!(t.read("ro.json"), P);
    }

    #[cfg(unix)]
    #[test]
    fn keeps_mode_and_symlink() {
        use std::os::unix::fs::PermissionsExt;
        let t = T::new("mode");
        let l = t.locks();
        fs::write(t.proj().join("p.json"), P).unwrap();
        fs::set_permissions(t.proj().join("p.json"), fs::Permissions::from_mode(0o640)).unwrap();
        write(&l, &t.proj(), "p.json", Q, &Expect::Exists, &any).unwrap();
        assert_eq!(fs::metadata(t.proj().join("p.json")).unwrap().permissions().mode() & 0o777, 0o640);
        std::os::unix::fs::symlink(t.proj().join("p.json"), t.proj().join("link.json")).unwrap();
        assert!(matches!(write(&l, &t.proj(), "link.json", P, &Expect::Exists, &any).unwrap(), Outcome::Written { .. }));
        assert!(fs::symlink_metadata(t.proj().join("link.json")).unwrap().file_type().is_symlink(), "the link stays");
        assert_eq!(t.read("p.json"), P, "its target was written");
        std::os::unix::fs::symlink("/etc/hostname", t.proj().join("out.json")).unwrap();
        assert!(matches!(write(&l, &t.proj(), "out.json", P, &Expect::Exists, &any).unwrap(), Outcome::Forbidden(_)));
    }

    #[test]
    fn busy_while_another_holds_the_lock() {
        let t = T::new("busy");
        fs::write(t.proj().join("p.json"), P).unwrap();
        let real = resolve(&t.proj(), "p.json").unwrap();
        let held = OpenOptions::new().create(true).write(true).truncate(false).open(t.0.join("locks").join(lock_name(&real))).unwrap();
        held.lock().unwrap();
        let start = Instant::now();
        assert_eq!(write(&t.locks(), &t.proj(), "p.json", Q, &Expect::Exists, &any).unwrap(), Outcome::Busy);
        assert!(start.elapsed() >= Duration::from_millis(200));
        assert_eq!(t.read("p.json"), P);
        held.unlock().unwrap();
        assert!(matches!(write(&t.locks(), &t.proj(), "p.json", Q, &Expect::Exists, &any).unwrap(), Outcome::Written { .. }));
    }

    #[test]
    fn two_writers_never_both_pass_the_check() {
        let t = T::new("race");
        write(&t.locks(), &t.proj(), "p.json", P, &Expect::Absent, &any).unwrap();
        let m = mtime(&t, "p.json");
        std::thread::sleep(Duration::from_millis(20)); // a later write gets a later time
        let b = Arc::new(Barrier::new(8));
        let lock_dir = t.0.join("locks");
        let proj = t.proj();
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let (b, m, lock_dir, proj) = (b.clone(), m.clone(), lock_dir.clone(), proj.clone());
                std::thread::spawn(move || {
                    b.wait();
                    let l = Locks { dir: Some(&lock_dir), wait: Duration::from_secs(5) };
                    write(&l, &proj, "p.json", Q, &Expect::Mtime(m), &any).unwrap()
                })
            })
            .collect();
        let won = handles.into_iter().map(|h| h.join().unwrap()).filter(|o| matches!(o, Outcome::Written { .. })).count();
        assert_eq!(won, 1, "only one writer decided against the same version may write");
    }

    #[test]
    fn lock_names() {
        let a = lock_name(Path::new("/Home/A/P.json"));
        assert_eq!(a, lock_name(Path::new("/home/a/p.json")));
        assert_ne!(a, lock_name(Path::new("/home/a/q.json")));
        assert_eq!(lock_name(Path::new("/a")), format!("v1-{:016x}.lock", fnv1a64(b"/a")));
        assert_eq!(fnv1a64(b"a"), 0xaf63dc4c8601ec8c, "FNV-1a 64 test vector – the key must never change");
    }

    #[test]
    fn renames() {
        let t = T::new("ren");
        let l = t.locks();
        let pd = t.proj().join("P");
        fs::create_dir_all(&pd).unwrap();
        fs::write(pd.join("P.aidraft.json"), P).unwrap();
        // the folder and its file
        let o = rename(&l, &pd, "P.aidraft.json", Some(&t.proj().join("R")), "R.aidraft.json", &any).unwrap();
        assert!(matches!(o, Outcome::Renamed { ref file, .. } if file == "R.aidraft.json"));
        assert!(!pd.exists() && t.proj().join("R").join("R.aidraft.json").exists());
        assert_eq!(rename(&l, &pd, "P.aidraft.json", Some(&t.proj().join("S")), "S.aidraft.json", &any).unwrap(), Outcome::Missing);
        // only the file
        fs::write(t.proj().join("x.json"), P).unwrap();
        assert!(matches!(rename(&l, &t.proj(), "x.json", None, "y.json", &any).unwrap(), Outcome::Renamed { .. }));
        assert!(!t.proj().join("x.json").exists() && t.proj().join("y.json").exists());
        fs::write(t.proj().join("z.json"), P).unwrap();
        assert_eq!(rename(&l, &t.proj(), "y.json", None, "z.json", &any).unwrap(), Outcome::Exists, "never over another file");
        assert!(matches!(rename(&l, &t.proj(), "y.json", None, "y.txt", &any).unwrap(), Outcome::Forbidden(_)));
        // a folder whose file can't be renamed: back as it was
        let a = t.proj().join("A");
        fs::create_dir_all(a.join("A.aidraft.json")).unwrap(); // the target name taken by a folder inside
        fs::write(a.join("A.json"), P).unwrap();
        assert!(rename(&l, &a, "A.json", Some(&t.proj().join("B")), "A.aidraft.json", &any).is_err());
        assert!(a.join("A.json").exists() && !t.proj().join("B").exists(), "the folder went back");
    }
}
