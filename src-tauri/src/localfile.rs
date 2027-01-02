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
    /// A new file in a new folder made with it (#765): `Exists` when the folder is there already.
    NewFolder,
    /// An existing file (its time unknown): never re-created if it vanished.
    Exists,
    /// An existing file with this time of change (ms, as the fs plugin reports it).
    Mtime(String),
    /// Replace a damaged file (#27) – only if it is still exactly the one the user agreed to replace
    /// (time of change, length, FNV-1a hash) and still not JSON; its bytes are kept first as a copy
    /// next to it, named with `label` (the local time, from the web view).
    Damaged { mtime: String, len: u64, hash: String, label: String },
}

impl Expect {
    pub fn parse(s: &str) -> Option<Expect> {
        match s {
            "absent" => Some(Expect::Absent),
            "newfolder" => Some(Expect::NewFolder),
            "exists" => Some(Expect::Exists),
            _ => {
                if let Some(m) = s.strip_prefix("mtime:") {
                    return Some(Expect::Mtime(m.to_string()));
                }
                // damaged:<mtime>:<len>:<hash>:<label>
                let mut it = s.strip_prefix("damaged:")?.splitn(4, ':');
                let (mtime, len, hash, label) = (it.next()?, it.next()?.parse().ok()?, it.next()?, it.next()?);
                let label_ok = !label.is_empty() && label.len() <= 32 && label.chars().all(|c| c.is_ascii_digit() || c == '-' || c == ' ');
                let hash_ok = hash.len() == 16 && hash.chars().all(|c| c.is_ascii_hexdigit());
                (!mtime.is_empty() && mtime.chars().all(|c| c.is_ascii_digit()) && hash_ok && label_ok)
                    .then(|| Expect::Damaged { mtime: mtime.into(), len, hash: hash.to_ascii_lowercase(), label: label.into() })
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// Written; `atomic` false = written in place (the folder doesn't allow a new file); `copy` = the
    /// name of the kept copy of a replaced damaged file (#27).
    Written { mtime: String, atomic: bool, copy: Option<String> },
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
    /// The file there is not JSON at all – a damaged project (cut short, emptied): nothing written. The
    /// caller may ask the user and replace exactly this content with `Expect::Damaged` (#27).
    Damaged { mtime: String, len: u64, hash: String },
    /// The damaged file could not be kept as a copy: nothing written (#27).
    CopyFailed(String),
    /// The path is not allowed (outside the permitted folders, not a project file name …).
    Forbidden(String),
}

/// Outside the permitted folders (the web view's `OUTSIDE_SCOPE`, src/local/access.ts – a test keeps them equal).
pub const OUTSIDE_SCOPE: &str = "mimo povolené složky";
/// The damaged file's copy would be outside the permitted folders.
pub const COPY_OUTSIDE_SCOPE: &str = "sem kopii aplikace uložit nesmí";

impl Outcome {
    /// As sent to the web view: `{"kind": …, …}`.
    pub fn to_json(&self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Outcome::Written { mtime, atomic, copy } => json!({ "kind": "written", "mtime": mtime, "atomic": atomic, "copy": copy }),
            Outcome::Renamed { dir, file } => json!({ "kind": "renamed", "dir": dir, "file": file }),
            Outcome::Half { dir, file, why } => json!({ "kind": "half", "dir": dir, "file": file, "why": why }),
            Outcome::Changed { mtime } => json!({ "kind": "changed", "mtime": mtime }),
            Outcome::Exists => json!({ "kind": "exists" }),
            Outcome::Missing => json!({ "kind": "missing" }),
            Outcome::Busy => json!({ "kind": "busy" }),
            Outcome::ReadOnly => json!({ "kind": "readonly" }),
            Outcome::NotProject => json!({ "kind": "notproject" }),
            Outcome::Damaged { mtime, len, hash } => json!({ "kind": "damaged", "mtime": mtime, "len": len, "hash": hash }),
            // `scope`: only access is missing – the user may confirm it in a dialog and try again (#115).
            Outcome::CopyFailed(why) if why == COPY_OUTSIDE_SCOPE => json!({ "kind": "copyfailed", "why": why, "scope": true }),
            Outcome::CopyFailed(why) => json!({ "kind": "copyfailed", "why": why }),
            Outcome::Forbidden(why) if why == OUTSIDE_SCOPE => json!({ "kind": "forbidden", "why": why, "scope": true }),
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
            if !real.is_file() {
                return Err(Outcome::Forbidden("není to soubor".into()));
            }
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

/// What a file holds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Found {
    Project,
    /// Valid JSON that isn't a project (another program's file): never replaced.
    OtherJson,
    /// Not JSON at all (cut short, emptied, zeros after a power cut …): a damaged project, if it was one (#27).
    NotJson,
}

/// A UTF-8 byte order mark (an editor may add it) is ignored, as the web view's text decoder does.
fn without_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes)
}

pub fn classify(bytes: &[u8]) -> Found {
    match serde_json::from_slice::<serde_json::Value>(without_bom(bytes)) {
        Ok(serde_json::Value::Object(o)) if o.get("blocks").is_some_and(|b| b.is_array()) => Found::Project,
        Ok(_) => Found::OtherJson,
        Err(_) => Found::NotJson,
    }
}

/// Content that is an EZDraft project (a JSON object with a `blocks` array).
pub fn is_project(bytes: &[u8]) -> bool {
    classify(bytes) == Found::Project
}

/// The token of a damaged file's content the user agrees to replace (#27).
fn content_hash(bytes: &[u8]) -> String {
    format!("{:016x}", fnv1a64(bytes))
}

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn temp_path(real: &Path) -> PathBuf {
    temp_named(real, "tmp")
}

fn temp_named(real: &Path, ext: &str) -> PathBuf {
    let name = real.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
    // Not ending in .json (never taken for a project), not hidden on Windows (the attribute would move to the project).
    real.with_file_name(format!(".{}.{}-{}-{}.{}", name, std::process::id(), nanos, COUNTER.fetch_add(1, Ordering::Relaxed), ext))
}

/// Windows: another program (antivirus, cloud sync) may hold the file for a moment (sharing / lock
/// violation, access denied while it is open; ReplaceFileW: 1175 the old file not removable, 1176 the new
/// one not movable, 1177 the old one at the backup name – each put back first, see `replace_via`).
fn transient(e: &io::Error) -> bool {
    cfg!(windows) && matches!(e.raw_os_error(), Some(5) | Some(32) | Some(33) | Some(1175) | Some(1176) | Some(1177))
}

// Tests only: the next write of a temporary / new file fails after part of it is written (a full disk);
// a project rename fails at its 2nd step (the file in the moved folder) and, if set, its way back too.
#[cfg(test)]
thread_local! {
    static FAIL_WRITE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static FAIL_COPY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static FAIL_RESTORE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static FAIL_CUT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static FAIL_RENAME: std::cell::Cell<(bool, bool)> = const { std::cell::Cell::new((false, false)) };
}

fn injected(_back: bool) -> io::Result<()> {
    #[cfg(test)]
    if FAIL_RENAME.with(|c| if _back { c.get().1 } else { c.get().0 }) {
        return Err(io::Error::other("přejmenování selhalo (test)"));
    }
    Ok(())
}

fn write_data(f: &mut File, data: &[u8]) -> io::Result<()> {
    #[cfg(test)]
    if FAIL_WRITE.with(|c| c.replace(false)) {
        f.write_all(&data[..data.len() / 2])?;
        return Err(io::Error::other("disk je plný (test)"));
    }
    f.write_all(data)?;
    f.sync_all()
}

/// A new file put in place whole: a link to the written temporary file – fails if a file is there
/// (never overwritten, unlike rename). Ok(false) = links not supported here (FAT, some network drives).
fn link_new(tmp: &Path, real: &Path) -> io::Result<bool> {
    match fs::hard_link(tmp, real) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Err(e),
        Err(e) if matches!(e.kind(), io::ErrorKind::Unsupported | io::ErrorKind::PermissionDenied) || e.raw_os_error().is_some_and(|c| [1, 18, 38, 45, 50, 95].contains(&c)) => Ok(false),
        Err(e) => Err(e),
    }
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

fn written(real: &Path, atomic: bool, copy: Option<String>) -> Outcome {
    match fs::metadata(real) {
        Ok(m) => Outcome::Written { mtime: mtime_ms(&m), atomic, copy },
        Err(_) => Outcome::Written { mtime: "0".into(), atomic, copy },
    }
}

/// A new project: its folder and the file in it, in one step the page can't be closed in the middle of (#765).
/// A failed write takes the folder back – only the one made here and only while it is empty (`remove_dir`).
fn write_new_folder(locks: &Locks, dir: &Path, file: &str, data: &[u8], allowed: &dyn Fn(&Path) -> bool) -> io::Result<Outcome> {
    if let Err(why) = check_dir(dir).and_then(|_| check_name(file)) {
        return Ok(Outcome::Forbidden(why));
    }
    let (Some(parent), Some(name)) = (dir.parent(), dir.file_name()) else {
        return Ok(Outcome::Forbidden("chybí název složky".into()));
    };
    let Ok(parent) = fs::canonicalize(parent) else { return Ok(Outcome::Missing) };
    // `write` checks it again; asked here first: nothing is made outside the permitted folders, not even for a moment.
    if !allowed(&parent.join(name).join(file)) {
        return Ok(Outcome::Forbidden(OUTSIDE_SCOPE.into()));
    }
    match fs::create_dir(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Ok(Outcome::Exists),
        Err(e) => return Err(e),
    }
    let res = write(locks, dir, file, data, &Expect::Absent, allowed);
    if !matches!(res, Ok(Outcome::Written { .. })) {
        let _ = fs::remove_dir(dir);
    }
    res
}

/// Writes `data` to `dir`/`file` under the OS lock if `expect` still holds (see the module comment).
/// `allowed`: whether the real path may be written (the permitted folders). Errors other than the
/// outcomes come back as `Err` (shown as „not saved“; the file is untouched).
pub fn write(locks: &Locks, dir: &Path, file: &str, data: &[u8], expect: &Expect, allowed: &dyn Fn(&Path) -> bool) -> io::Result<Outcome> {
    if *expect == Expect::NewFolder {
        return write_new_folder(locks, dir, file, data, allowed);
    }
    let real = match resolve(dir, file) {
        Ok(r) => r,
        Err(o) => return Ok(o),
    };
    if !allowed(&real) {
        return Ok(Outcome::Forbidden(OUTSIDE_SCOPE.into()));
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
        (Expect::Exists | Expect::Mtime(_) | Expect::Damaged { .. }, None) => return Ok(Outcome::Missing),
        (Expect::Mtime(v) | Expect::Damaged { mtime: v, .. }, Some(m)) if *v != mtime_ms(m) => return Ok(Outcome::Changed { mtime: Some(mtime_ms(m)) }),
        _ => {}
    }
    let parent = real.parent().unwrap_or(Path::new("/")).to_path_buf();

    let Some(meta) = meta else {
        // A new file: written whole into a temporary file, then linked in place – only if still none
        // is there; a failed write leaves nothing behind (never a half file that isn't a project).
        let tmp = temp_path(&real);
        let res = (|| -> io::Result<Outcome> {
            let mut t = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
            write_data(&mut t, data)?;
            drop(t);
            match link_new(&tmp, &real) {
                Ok(true) => Ok(written(&real, true, None)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(Outcome::Exists),
                Err(e) => Err(e),
                Ok(false) => {
                    // No links here: created directly, removed again if writing fails.
                    let mut f = match OpenOptions::new().write(true).create_new(true).open(&real) {
                        Ok(f) => f,
                        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Ok(Outcome::Exists),
                        Err(e) => return Err(e),
                    };
                    if let Err(e) = write_data(&mut f, data) {
                        drop(f);
                        let _ = fs::remove_file(&real);
                        return Err(e);
                    }
                    Ok(written(&real, false, None))
                }
            }
        })();
        let _ = fs::remove_file(&tmp);
        if matches!(res, Ok(Outcome::Written { .. })) {
            sync_dir(&parent);
        }
        return res;
    };

    if meta.permissions().readonly() {
        return Ok(Outcome::ReadOnly);
    }
    // Never write over something that isn't a project (a wrong path must not destroy another file);
    // a damaged project only when the user agreed to replace exactly this content (#27).
    let orig = File::open(&real)?;
    let mut old = Vec::new();
    (&orig).read_to_end(&mut old)?;
    let damaged = Outcome::Damaged { mtime: mtime_ms(&meta), len: old.len() as u64, hash: content_hash(&old) };
    // The label of the copy to keep (the user agreed to replace exactly this damaged content).
    let mut keep = None;
    match (classify(&old), expect) {
        // Repaired meanwhile (another instance wrote it): decided again, merged as usual.
        (Found::Project, Expect::Damaged { .. }) => return Ok(Outcome::Changed { mtime: Some(mtime_ms(&meta)) }),
        (Found::Project, _) => {}
        (Found::OtherJson, _) => return Ok(Outcome::NotProject),
        (Found::NotJson, Expect::Damaged { len, hash, label, .. }) => {
            if *len != old.len() as u64 || *hash != content_hash(&old) {
                return Ok(Outcome::Changed { mtime: Some(mtime_ms(&meta)) });
            }
            keep = Some(label.as_str());
        }
        (Found::NotJson, _) => return Ok(damaged),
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
        // Replacing a damaged file: never in place (no copy could be kept here either).
        Err(e) if e.kind() == io::ErrorKind::PermissionDenied && keep.is_some() => return Ok(Outcome::CopyFailed(e.to_string())),
        Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
            // The folder doesn't allow a new file (a shared folder): written in place, as before – the
            // project is saved (decided by the user, D-075), just not atomically.
            drop(orig);
            write_in_place(&real, &old, data)?;
            return Ok(written(&real, false, None));
        }
        Err(e) => return Err(e),
    };
    let mut copy = None;
    let mut orig = Some(orig);
    let done = (|| -> io::Result<Option<Outcome>> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            // Another user's file is never replaced by one of ours (checked before any copy is kept).
            if t.metadata()?.uid() != meta.uid() {
                return Ok(Some(Outcome::ReadOnly));
            }
        }
        if let Some(label) = keep {
            match keep_copy(&real, &old, label, allowed) {
                Ok(name) => copy = Some(name),
                Err(why) => return Ok(Some(Outcome::CopyFailed(why))),
            }
        }
        // What the file system keeps beside the content (#73) – before the data: its flush covers it too.
        // The original closed then: nothing of ours holds it while it is replaced (Windows).
        if let Some(o) = orig.take() {
            copy_meta(&o, &t, &meta);
        }
        write_data(&mut t, data)?;
        drop(t);
        #[cfg(unix)]
        fs::set_permissions(&tmp, meta.permissions())?; // last: exactly the original's mode (and ACL mask)
        match replace(&tmp, &real) {
            Ok(()) => Ok(None),
            Err(Replace::Missing) => Ok(Some(Outcome::Missing)),
            // Neither the new nor the old version is at the project's name: both kept, never removed.
            Err(Replace::Stranded(e)) => Err(e),
            // Windows: access denied even after the retries = protected (ACL), not busy – never retried forever.
            Err(Replace::Io(e)) if transient(&e) && e.raw_os_error() == Some(5) => Ok(Some(Outcome::ReadOnly)),
            Err(Replace::Io(e)) if transient(&e) => Ok(Some(Outcome::Busy)),
            Err(Replace::Io(e)) => Err(e),
        }
    })();
    drop(orig);
    match done {
        Ok(None) => {
            sync_dir(&parent);
            Ok(written(&real, true, copy))
        }
        Ok(Some(o)) => {
            let _ = fs::remove_file(&tmp);
            Ok(o)
        }
        Err(e) => {
            // A stranded replace keeps its temporary file (it may be the only whole copy).
            if !e.get_ref().is_some_and(|i| i.is::<StrandedErr>()) {
                let _ = fs::remove_file(&tmp);
            }
            Err(e)
        }
    }
}

/// Keeps a damaged file's bytes next to it before it is replaced (#27): `<name> (poškozený <label>).txt`,
/// ` (2)` … on a clash – never over an existing file, never a project file name (`.txt`: the app never
/// takes it for a project, any text editor opens it). The name on success; the reason otherwise.
fn keep_copy(real: &Path, bytes: &[u8], label: &str, allowed: &dyn Fn(&Path) -> bool) -> Result<String, String> {
    let name = real.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let stem = name.strip_suffix(".json").or_else(|| name.strip_suffix(".JSON")).unwrap_or(&name).to_string();
    for n in 1..100 {
        let copy_name = if n == 1 { format!("{stem} (poškozený {label}).txt") } else { format!("{stem} (poškozený {label}) ({n}).txt") };
        let path = real.with_file_name(&copy_name);
        if !allowed(&path) {
            return Err(COPY_OUTSIDE_SCOPE.into());
        }
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600); // the project's content: readable only by its owner
        }
        let mut f = match opts.open(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        };
        if let Err(e) = write_copy(&mut f, bytes) {
            drop(f);
            let _ = fs::remove_file(&path);
            return Err(e.to_string());
        }
        sync_dir(real.parent().unwrap_or(Path::new("/")));
        return Ok(copy_name);
    }
    Err("příliš mnoho kopií".into())
}

fn write_copy(f: &mut File, bytes: &[u8]) -> io::Result<()> {
    #[cfg(test)]
    if FAIL_COPY.with(|c| c.replace(false)) {
        f.write_all(&bytes[..bytes.len() / 2])?;
        return Err(io::Error::other("disk je plný (test)"));
    }
    f.write_all(bytes)?;
    f.sync_all()
}

/// Written in place (a folder without the right to create a file): never emptied first (#27). A longer
/// version first grows the file by spaces (valid after JSON) – a full disk shows before any content
/// changes; a failed write puts the old bytes back.
fn write_in_place(real: &Path, old: &[u8], data: &[u8]) -> io::Result<()> {
    use std::io::{Seek, SeekFrom};
    let mut f = OpenOptions::new().write(true).open(real)?;
    if data.len() > old.len() {
        let grow = (|| -> io::Result<()> {
            f.seek(SeekFrom::Start(old.len() as u64))?;
            write_data(&mut f, &vec![b' '; data.len() - old.len()])
        })();
        if let Err(e) = grow {
            let _ = f.set_len(old.len() as u64).and_then(|_| f.sync_all());
            return Err(e);
        }
    }
    let res = (|| -> io::Result<()> {
        f.seek(SeekFrom::Start(0))?;
        // A shorter version padded with spaces to the old length first: interrupted before the cut, the
        // file is still the whole new JSON (with spaces after it).
        if data.len() < old.len() {
            write_data(&mut f, &[data, &vec![b' '; old.len() - data.len()]].concat())?;
        } else {
            write_data(&mut f, data)?;
        }
        #[cfg(test)]
        if FAIL_CUT.with(|c| c.replace(false)) {
            return Err(io::Error::other("přerušeno (test)"));
        }
        f.set_len(data.len() as u64)?;
        f.sync_all()
    })();
    if let Err(e) = res {
        #[cfg(test)]
        if FAIL_RESTORE.with(|c| c.replace(false)) {
            return Err(e);
        }
        let _ = f.seek(SeekFrom::Start(0)).and_then(|_| f.write_all(old)).and_then(|_| f.set_len(old.len() as u64)).and_then(|_| f.sync_all());
        return Err(e);
    }
    Ok(())
}

/// A replace that left neither version at the project's name (Windows, both ways back failed).
#[derive(Debug)]
struct StrandedErr(String);
impl std::fmt::Display for StrandedErr {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for StrandedErr {}

enum Replace {
    Io(io::Error),
    /// The project file vanished meanwhile: never re-created (D-074).
    Missing,
    Stranded(io::Error),
}

/// Puts the written temporary file in place of the project. Windows: ReplaceFileW (keeps the file's
/// ACL, attributes, streams, creation time – #73); elsewhere a rename over it.
fn replace(tmp: &Path, real: &Path) -> Result<(), Replace> {
    #[cfg(windows)]
    {
        let bak = temp_named(real, "bak.tmp");
        replace_via(tmp, real, &bak, &mut || sys::replace_file(real, tmp, &bak))
    }
    #[cfg(not(windows))]
    rename_retry(tmp, real).map_err(Replace::Io)
}

/// What to do after a failed ReplaceFileW (its documented states, the backup name always given).
#[derive(Debug, PartialEq)]
enum Step {
    /// Held by another program; nothing moved.
    Retry,
    /// 1177: the old file is at the backup name, the new one at its temporary name.
    Restore,
    /// The project file isn't there.
    Missing,
    /// Not supported here (FAT, some network drives), or the new file couldn't be moved (1176, nothing
    /// moved with a backup name): both names unchanged – a plain rename, as before #73.
    Fallback,
}

fn after_replace(code: Option<i32>) -> Step {
    match code {
        Some(5 | 32 | 33 | 1175) => Step::Retry,
        Some(1177) => Step::Restore,
        Some(2 | 3) => Step::Missing,
        _ => Step::Fallback,
    }
}

#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn replace_via(tmp: &Path, real: &Path, bak: &Path, call: &mut dyn FnMut() -> io::Result<()>) -> Result<(), Replace> {
    let mut tries = 0;
    loop {
        let e = match call() {
            Ok(()) => {
                let _ = fs::remove_file(bak);
                return Ok(());
            }
            Err(e) => e,
        };
        match after_replace(e.raw_os_error()) {
            Step::Retry if tries < 10 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(100));
            }
            Step::Retry => return Err(Replace::Io(e)),
            Step::Missing => return Err(Replace::Missing),
            Step::Fallback => return rename_retry(tmp, real).map_err(Replace::Io),
            Step::Restore => {
                // The new version to the project's name (saved, metadata lost) – or else the old one back.
                if fs::rename(tmp, real).is_ok() {
                    let _ = fs::remove_file(bak);
                    return Ok(());
                }
                if fs::rename(bak, real).is_ok() {
                    return Err(Replace::Io(e));
                }
                let why = format!("soubor projektu se nepodařilo nahradit; nová verze je v „{}“, původní v „{}“", tmp.display(), bak.display());
                return Err(Replace::Stranded(io::Error::other(StrandedErr(why))));
            }
        }
    }
}

/// What the file system keeps beside the content (#73): the group (Linux, macOS), extended attributes
/// and the ACL (Linux, macOS; Windows: ReplaceFileW). Best effort – never stops a save.
fn copy_meta(_orig: &File, _tmp: &File, _meta: &fs::Metadata) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let Ok(m) = _tmp.metadata() {
            if m.gid() != _meta.gid() {
                let _ = std::os::unix::fs::fchown(_tmp, None, Some(_meta.gid()));
            }
        }
    }
    sys::copy_attrs(_orig, _tmp);
}

/// Platform calls (#73) – declared here, no extra crate: std links these system libraries anyway.
#[cfg(any(target_os = "linux", target_os = "android"))]
mod sys {
    use std::ffi::{c_char, c_int, c_void, CString};
    use std::fs::File;
    use std::os::fd::AsRawFd;

    unsafe extern "C" {
        fn flistxattr(fd: c_int, list: *mut c_char, size: usize) -> isize;
        fn fgetxattr(fd: c_int, name: *const c_char, value: *mut c_void, size: usize) -> isize;
        fn fsetxattr(fd: c_int, name: *const c_char, value: *const c_void, size: usize, flags: c_int) -> c_int;
    }
    const ERANGE: i32 = 34;

    /// The user's attributes and the access ACL – never `security.*` (the SELinux label is the folder's
    /// policy), `trusted.*` (needs privileges) or the default ACL (only folders have one).
    pub(super) fn wanted(name: &[u8]) -> bool {
        name.starts_with(b"user.") || name == b"system.posix_acl_access"
    }

    /// Calls `f(buf)` with a buffer of the size `f(empty)` reports; grown again if the value grew meanwhile.
    fn sized(mut f: impl FnMut(*mut c_void, usize) -> isize) -> Option<Vec<u8>> {
        for _ in 0..3 {
            let n = f(std::ptr::null_mut(), 0);
            if n < 0 {
                return None;
            }
            let mut buf = vec![0u8; n as usize];
            if n == 0 {
                return Some(buf);
            }
            let m = f(buf.as_mut_ptr().cast(), buf.len());
            if m >= 0 {
                buf.truncate(m as usize);
                return Some(buf);
            }
            if std::io::Error::last_os_error().raw_os_error() != Some(ERANGE) {
                return None;
            }
        }
        None
    }

    pub fn copy_attrs(from: &File, to: &File) {
        let (src, dst) = (from.as_raw_fd(), to.as_raw_fd());
        // SAFETY: the buffers passed are exactly as long as the sizes given; the fds are open files.
        let Some(names) = sized(|p, n| unsafe { flistxattr(src, p.cast(), n) }) else { return };
        for name in names.split(|b| *b == 0).filter(|n| !n.is_empty() && wanted(n)) {
            let Ok(c) = CString::new(name) else { continue };
            let Some(value) = sized(|p, n| unsafe { fgetxattr(src, c.as_ptr(), p, n) }) else { continue };
            // Errors (unsupported here, not permitted, too big) are ignored: metadata never stops a save.
            unsafe { fsetxattr(dst, c.as_ptr(), value.as_ptr().cast(), value.len(), 0) };
        }
    }
}

#[cfg(target_os = "macos")]
mod sys {
    use std::ffi::{c_int, c_void};
    use std::fs::File;
    use std::os::fd::AsRawFd;

    unsafe extern "C" {
        fn fcopyfile(from: c_int, to: c_int, state: *mut c_void, flags: u32) -> c_int;
    }
    const COPYFILE_ACL: u32 = 1 << 0;
    const COPYFILE_XATTR: u32 = 1 << 2;

    /// Finder tags and comments (extended attributes) and the ACL – never COPYFILE_STAT (it would copy
    /// the old time of change, which the app compares). On volumes without native extended attributes
    /// (FAT, exFAT, some network drives) macOS keeps them in `._` files – only the ones already there.
    pub fn copy_attrs(from: &File, to: &File) {
        // SAFETY: a plain call on open fds; a null state is allowed.
        unsafe {
            fcopyfile(from.as_raw_fd(), to.as_raw_fd(), std::ptr::null_mut(), COPYFILE_ACL | COPYFILE_XATTR);
        }
    }
}

#[cfg(windows)]
mod sys {
    use std::ffi::c_void;
    use std::fs::{File, OpenOptions};
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn ReplaceFileW(replaced: *const u16, replacement: *const u16, backup: *const u16, flags: u32, exclude: *mut c_void, reserved: *mut c_void) -> i32;
        fn GetFileInformationByHandleEx(file: *mut c_void, class: i32, info: *mut c_void, size: u32) -> i32;
        fn SetFileInformationByHandle(file: *mut c_void, class: i32, info: *const c_void, size: u32) -> i32;
    }

    /// FILE_ID_INFO: the volume and the file's number on it – the same only for names of one file.
    #[repr(C)]
    #[derive(Default, PartialEq)]
    struct FileId {
        volume: u64,
        id: [u8; 16],
    }
    /// FILE_STANDARD_INFO.
    #[repr(C)]
    #[derive(Default)]
    struct Standard {
        allocated: i64,
        end: i64,
        links: u32,
        delete_pending: u8,
        directory: u8,
    }
    const FILE_STANDARD_INFO: i32 = 1;
    const FILE_DISPOSITION_INFO: i32 = 4;
    const FILE_ID_INFO: i32 = 18;

    fn info<T: Default>(f: &File, class: i32) -> io::Result<T> {
        let mut out = T::default();
        // SAFETY: an open handle; `out` is a plain structure of this class (repr(C)) with its size.
        let ok = unsafe { GetFileInformationByHandleEx(f.as_raw_handle(), class, (&mut out as *mut T).cast(), size_of::<T>() as u32) };
        if ok != 0 { Ok(out) } else { Err(io::Error::last_os_error()) }
    }

    /// Takes the name `old` away when it and `new` are two names (hard links) of one file (#841). The name is taken
    /// through the very handle that was compared: a file put there by another program meanwhile is never touched. False, or
    /// an error (a file system that can't tell, a write-protected file …) = both stay.
    pub fn drop_second_name(old: &Path, new: &Path) -> io::Result<bool> {
        const DELETE: u32 = 0x0001_0000;
        const FILE_READ_ATTRIBUTES: u32 = 0x80;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        let open = |p: &Path, access: u32| OpenOptions::new().access_mode(access).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(p);
        let o = open(old, DELETE | FILE_READ_ATTRIBUTES)?;
        let n = open(new, FILE_READ_ATTRIBUTES)?;
        if info::<FileId>(&o, FILE_ID_INFO)? != info::<FileId>(&n, FILE_ID_INFO)? || info::<Standard>(&n, FILE_STANDARD_INFO)?.links < 2 {
            return Ok(false);
        }
        let yes = 1u8; // FILE_DISPOSITION_INFO { DeleteFile: TRUE }
        // SAFETY: an open handle with the DELETE right; the structure is the one byte.
        let ok = unsafe { SetFileInformationByHandle(o.as_raw_handle(), FILE_DISPOSITION_INFO, (&yes as *const u8).cast(), 1) };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        // (The name goes with its last handle – a moment later when another program, e.g. an antivirus, has it open.)
        Ok(true)
    }

    const REPLACEFILE_IGNORE_MERGE_ERRORS: u32 = 0x2;
    const REPLACEFILE_IGNORE_ACL_ERRORS: u32 = 0x4;

    /// ReplaceFileW carries the metadata over (see `replace`).
    pub fn copy_attrs(_from: &File, _to: &File) {}

    fn wide(p: &Path) -> Vec<u16> {
        p.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    /// `real` replaced by `tmp`, the old file at `bak` until it is removed – always given, so every
    /// failure leaves both versions under a known name.
    pub fn replace_file(real: &Path, tmp: &Path, bak: &Path) -> io::Result<()> {
        let (r, t, b) = (wide(real), wide(tmp), wide(bak));
        // SAFETY: NUL-terminated wide strings that outlive the call; the reserved pointers are null.
        let ok = unsafe { ReplaceFileW(r.as_ptr(), t.as_ptr(), b.as_ptr(), REPLACEFILE_IGNORE_MERGE_ERRORS | REPLACEFILE_IGNORE_ACL_ERRORS, std::ptr::null_mut(), std::ptr::null_mut()) };
        if ok != 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos", windows)))]
mod sys {
    pub fn copy_attrs(_from: &std::fs::File, _to: &std::fs::File) {}
}

/// Elsewhere a name can only be removed by its path, where another file may have come meanwhile: both stay (#841).
#[cfg(not(windows))]
fn drop_second_name(_old: &Path, _new: &Path) -> io::Result<bool> {
    Ok(false)
}
#[cfg(windows)]
use sys::drop_second_name;

/// Both names are in the folder, written exactly so (never one entry reached by two spellings).
fn listed(dir: &Path, a: &str, b: &str) -> bool {
    let Ok(names) = fs::read_dir(dir) else { return false };
    let names: Vec<_> = names.flatten().map(|e| e.file_name()).collect();
    a != b && [a, b].iter().all(|n| names.iter().any(|x| x == n))
}

/// Renames a project under the OS lock of its old path (#69): `to_dir` Some = the project folder moves
/// to `to_dir` (and the file in it is renamed to `to_file`), None = only the file is renamed in its
/// folder. Never over an existing file or folder; never through a symbolic link (the link's target –
/// possibly someone else's folder – would move); only a real project folder (its file named after it)
/// is moved. A folder renamed but its file not: the folder goes back; that failing too -> Half (#72).
pub fn rename(locks: &Locks, dir: &Path, file: &str, to_dir: Option<&Path>, to_file: &str, allowed: &dyn Fn(&Path) -> bool) -> io::Result<Outcome> {
    if let Err(why) = check_dir(dir).and_then(|_| check_name(file)).and_then(|_| check_name(to_file)) {
        return Ok(Outcome::Forbidden(why));
    }
    const LINK: &str = "projekt je za symbolickým odkazem – přejmenujte ho ve správci souborů";
    let is_link = |p: &Path| fs::symlink_metadata(p).map(|m| m.file_type().is_symlink()).unwrap_or(false);
    if to_dir.is_some() && is_link(dir) {
        return Ok(Outcome::Forbidden(LINK.into()));
    }
    let real_dir = match fs::canonicalize(dir) {
        Ok(d) => d,
        Err(_) => return Ok(Outcome::Missing),
    };
    let real = real_dir.join(file);
    match fs::symlink_metadata(&real) {
        Err(_) => return Ok(Outcome::Missing),
        Ok(m) if m.file_type().is_symlink() => return Ok(Outcome::Forbidden(LINK.into())),
        Ok(m) if !m.is_file() => return Ok(Outcome::Forbidden("není to soubor".into())),
        Ok(_) => {}
    }
    if !allowed(&real) {
        return Ok(Outcome::Forbidden(OUTSIDE_SCOPE.into()));
    }
    let _guard = match lock(locks, &real) {
        Ok(g) => g,
        Err(o) => return Ok(o),
    };
    if !real.is_file() {
        return Ok(Outcome::Missing);
    }
    let same = |a: &str, b: &str| a.to_lowercase() == b.to_lowercase();
    match to_dir {
        None => {
            let target = real_dir.join(to_file);
            if !allowed(&target) {
                return Ok(Outcome::Forbidden(OUTSIDE_SCOPE.into()));
            }
            if fs::symlink_metadata(&target).is_ok() && !same(file, to_file) {
                // The app ended between the two steps below (#841): the old name goes now – only when both surely
                // are one file, and never under a write of the new name.
                let _to = match lock(locks, &target) {
                    Ok(g) => g,
                    Err(o) => return Ok(o),
                };
                if !listed(&real_dir, file, to_file) || !drop_second_name(&real, &target).unwrap_or(false) {
                    return Ok(Outcome::Exists);
                }
                return Ok(Outcome::Renamed { dir: real_dir.to_string_lossy().into(), file: to_file.into() });
            }
            // A link first (fails if a file appeared meanwhile – never overwritten), then the old name removed.
            match link_new(&real, &target) {
                Ok(true) => fs::remove_file(&real)?,
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Ok(Outcome::Exists),
                Err(e) => return Err(e),
                Ok(false) => fs::rename(&real, &target)?,
            }
            sync_dir(&real_dir);
            Ok(Outcome::Renamed { dir: real_dir.to_string_lossy().into(), file: to_file.into() })
        }
        Some(to_dir) => {
            if let Err(why) = check_dir(to_dir) {
                return Ok(Outcome::Forbidden(why));
            }
            // Only a project folder: its file is named after it (never e.g. Documents with a project in it).
            let folder = real_dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let mut buf = Vec::new();
            File::open(&real)?.read_to_end(&mut buf)?;
            if !same(file, &format!("{folder}.aidraft.json")) || !is_project(&buf) {
                return Ok(Outcome::Forbidden("není to složka projektu".into()));
            }
            // The folder moves within its parent only.
            let (Some(parent), Some(name)) = (real_dir.parent(), to_dir.file_name()) else {
                return Ok(Outcome::Forbidden("neplatná složka".into()));
            };
            let new_dir = parent.join(name);
            if !allowed(&new_dir.join(to_file)) {
                return Ok(Outcome::Forbidden(OUTSIDE_SCOPE.into()));
            }
            // Neither the new folder nor a file of the new name inside the folder may be there already.
            if fs::symlink_metadata(&new_dir).is_ok() && !same(&folder, &name.to_string_lossy()) {
                return Ok(Outcome::Exists);
            }
            if !same(file, to_file) && fs::symlink_metadata(real_dir.join(to_file)).is_ok() {
                return Ok(Outcome::Exists);
            }
            fs::rename(&real_dir, &new_dir)?;
            let renamed = if let Err(e) = injected(false) {
                Err(e)
            } else if same(file, to_file) {
                fs::rename(new_dir.join(file), new_dir.join(to_file))
            } else {
                match link_new(&new_dir.join(file), &new_dir.join(to_file)) {
                    Ok(true) => fs::remove_file(new_dir.join(file)),
                    Ok(false) => fs::rename(new_dir.join(file), new_dir.join(to_file)),
                    Err(e) => Err(e),
                }
            };
            match renamed {
                Ok(()) => {
                    sync_dir(parent);
                    Ok(Outcome::Renamed { dir: new_dir.to_string_lossy().into(), file: to_file.into() })
                }
                Err(e) => match injected(true).and_then(|_| fs::rename(&new_dir, &real_dir)) {
                    Ok(()) => Err(e),
                    Err(_) => Ok(Outcome::Half { dir: new_dir.to_string_lossy().into(), file: file.into(), why: e.to_string() }),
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
            Outcome::Written { mtime, atomic, .. } => {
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
    fn a_new_folder_is_made_with_its_file_or_not_at_all() {
        let t = T::new("newdir");
        let l = t.locks();
        let d = t.0.join("Nový film");
        assert_eq!(Expect::parse("newfolder"), Some(Expect::NewFolder));
        assert!(matches!(write(&l, &d, "p.json", P, &Expect::NewFolder, &any).unwrap(), Outcome::Written { .. }));
        assert_eq!(fs::read(d.join("p.json")).unwrap(), P);
        // The folder is there already: nothing written into it, nothing removed
        assert_eq!(write(&l, &d, "q.json", Q, &Expect::NewFolder, &any).unwrap(), Outcome::Exists);
        assert!(d.join("p.json").exists() && !d.join("q.json").exists());
        let empty = t.0.join("prázdná");
        fs::create_dir(&empty).unwrap();
        assert_eq!(write(&l, &empty, "p.json", P, &Expect::NewFolder, &any).unwrap(), Outcome::Exists);
        assert!(empty.exists(), "a folder of somebody else stays, empty too");
        // Refused: no folder
        let e = t.0.join("jiný");
        assert_eq!(write(&l, &e, "p.json", P, &Expect::NewFolder, &|_| false).unwrap(), Outcome::Forbidden(OUTSIDE_SCOPE.into()));
        assert_eq!(write(&l, &e, "p.json", b"{}", &Expect::NewFolder, &any).unwrap(), Outcome::NotProject);
        assert!(matches!(write(&l, &e, "p.txt", P, &Expect::NewFolder, &any).unwrap(), Outcome::Forbidden(_)));
        assert_eq!(write(&l, &t.0.join("není").join("x"), "p.json", P, &Expect::NewFolder, &any).unwrap(), Outcome::Missing);
        assert!(!e.exists());
        // The write fails once the folder is made (another instance holds the file's lock): the folder goes
        let held = lock(&l, &fs::canonicalize(&t.0).unwrap().join("jiný").join("p.json")).unwrap();
        assert_eq!(write(&l, &e, "p.json", P, &Expect::NewFolder, &any).unwrap(), Outcome::Busy);
        assert!(!e.exists(), "no empty folder left");
        drop(held);
        assert!(matches!(write(&l, &e, "p.json", P, &Expect::NewFolder, &any).unwrap(), Outcome::Written { .. }));
    }

    /// Only missing access is marked `scope` (the web view may ask for it, #115) – its own test, so it
    /// runs on Windows too (`refuses` stops early there: a canonical `\\?\` path keeps a literal `..`).
    #[test]
    fn only_missing_access_is_marked_scope() {
        let t = T::new("scope");
        let l = t.locks();
        let outside = write(&l, &t.proj(), "p.json", P, &Expect::Absent, &|_| false).unwrap();
        assert_eq!(outside.to_json(), serde_json::json!({ "kind": "forbidden", "why": OUTSIDE_SCOPE, "scope": true }));
        assert_eq!(Outcome::Forbidden("není to soubor".into()).to_json().get("scope"), None);
        assert_eq!(Outcome::CopyFailed(COPY_OUTSIDE_SCOPE.into()).to_json()["scope"], serde_json::Value::Bool(true));
        assert_eq!(Outcome::CopyFailed("disk".into()).to_json().get("scope"), None);
        assert!(include_str!("../../src/local/access.ts").contains(&format!("'{OUTSIDE_SCOPE}'")), "the web view knows the text");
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
        // Built as text: `join("..")` on a verbatim path (`\\?\`, Windows canonical) pops the folder at once.
        let sep = std::path::MAIN_SEPARATOR;
        let proj = t.proj().to_string_lossy().into_owned();
        let plain = proj.trim_start_matches(r"\\?\");
        for up in [format!("{plain}{sep}..{sep}proj"), format!("{proj}{sep}..{sep}proj")] {
            assert!(matches!(write(&l, Path::new(&up), "p.json", P, &Expect::Absent, &any).unwrap(), Outcome::Forbidden(_)), "{up}");
        }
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
        fs::write(t.0.join("notes.txt"), b"x").unwrap();
        std::os::unix::fs::symlink(t.0.join("notes.txt"), t.proj().join("out.json")).unwrap();
        assert!(matches!(write(&l, &t.proj(), "out.json", P, &Expect::Exists, &any).unwrap(), Outcome::Forbidden(_)));
        fs::create_dir_all(t.0.join("adir.json")).unwrap();
        std::os::unix::fs::symlink(t.0.join("adir.json"), t.proj().join("todir.json")).unwrap();
        assert!(matches!(write(&l, &t.proj(), "todir.json", P, &Expect::Exists, &any).unwrap(), Outcome::Forbidden(_)), "a link to a folder");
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
        // never over a file of the new name inside the folder (G4)
        let v = t.proj().join("V");
        fs::create_dir_all(&v).unwrap();
        fs::write(v.join("V.aidraft.json"), P).unwrap();
        fs::write(v.join("W.aidraft.json"), Q).unwrap();
        assert_eq!(rename(&l, &v, "V.aidraft.json", Some(&t.proj().join("W")), "W.aidraft.json", &any).unwrap(), Outcome::Exists);
        assert_eq!((fs::read(v.join("V.aidraft.json")).unwrap(), fs::read(v.join("W.aidraft.json")).unwrap()), (P.to_vec(), Q.to_vec()));
        // never onto an existing folder
        fs::create_dir_all(t.proj().join("Taken")).unwrap();
        assert_eq!(rename(&l, &v, "V.aidraft.json", Some(&t.proj().join("Taken")), "Taken.aidraft.json", &any).unwrap(), Outcome::Exists);
        assert!(v.join("V.aidraft.json").exists());
        // only a project folder moves (never e.g. Documents with a project file in it)
        fs::write(t.proj().join("loose.aidraft.json"), P).unwrap();
        assert!(matches!(rename(&l, &t.proj(), "loose.aidraft.json", Some(&t.0.join("Moved")), "Moved.aidraft.json", &any).unwrap(), Outcome::Forbidden(_)));
        assert!(t.proj().join("loose.aidraft.json").exists() && !t.0.join("Moved").exists());
    }

    /// The app ended with the project under both names (#841): the next rename to the new one takes the old one away –
    /// only when they are one file.
    #[test]
    fn a_second_name_goes_only_when_it_is_the_same_file() {
        let t = T::new("two");
        let l = t.locks();
        let d = t.proj();
        let go = |a: &str, b: &str| rename(&l, &d, a, None, b, &any).unwrap();
        fs::write(d.join("new.json"), P).unwrap();
        fs::hard_link(d.join("new.json"), d.join("old.json")).unwrap();
        if cfg!(windows) {
            assert!(matches!(go("old.json", "new.json"), Outcome::Renamed { ref file, .. } if file == "new.json"));
            assert!(!d.join("old.json").exists());
        } else {
            assert_eq!(go("old.json", "new.json"), Outcome::Exists, "can't be told safely: both stay");
        }
        assert_eq!(t.read("new.json"), P, "the project whole");
        // another file with the very same content, also one with a second name of its own elsewhere
        fs::write(d.join("copy.json"), P).unwrap();
        assert_eq!(go("copy.json", "new.json"), Outcome::Exists);
        fs::hard_link(d.join("copy.json"), d.join("copy 2.json")).unwrap();
        fs::hard_link(d.join("new.json"), t.0.join("elsewhere.json")).unwrap();
        assert_eq!(go("copy.json", "new.json"), Outcome::Exists);
        // saved since: two files, the older one stays
        fs::hard_link(d.join("new.json"), d.join("before.json")).unwrap();
        assert!(matches!(write(&l, &d, "new.json", Q, &Expect::Exists, &any).unwrap(), Outcome::Written { atomic: true, .. }));
        assert_eq!(go("before.json", "new.json"), Outcome::Exists);
        assert_eq!((t.read("before.json"), t.read("copy.json"), t.read("new.json")), (P.to_vec(), P.to_vec(), Q.to_vec()));
        // never the only name, however it is written
        let _ = go("new.json", "NEW.json");
        assert_eq!(fs::read(d.join("new.json")).or_else(|_| fs::read(d.join("NEW.json"))).unwrap(), Q);
        // outside the permitted folders nothing goes
        fs::hard_link(d.join("copy.json"), d.join("copy 3.json")).unwrap();
        let only_old = |p: &Path| !p.ends_with("copy 3.json");
        assert!(matches!(rename(&l, &d, "copy.json", None, "copy 3.json", &only_old).unwrap(), Outcome::Forbidden(_)));
        assert!(d.join("copy.json").exists());
    }

    #[test]
    fn rename_goes_back_or_reports_half() {
        let t = T::new("half");
        let l = t.locks();
        let a = t.proj().join("A");
        fs::create_dir_all(&a).unwrap();
        fs::write(a.join("A.aidraft.json"), P).unwrap();
        FAIL_RENAME.with(|c| c.set((true, false)));
        assert!(rename(&l, &a, "A.aidraft.json", Some(&t.proj().join("B")), "B.aidraft.json", &any).is_err());
        assert!(a.join("A.aidraft.json").exists() && !t.proj().join("B").exists(), "the folder went back");
        FAIL_RENAME.with(|c| c.set((true, true)));
        let o = rename(&l, &a, "A.aidraft.json", Some(&t.proj().join("B")), "B.aidraft.json", &any).unwrap();
        FAIL_RENAME.with(|c| c.set((false, false)));
        assert!(matches!(o, Outcome::Half { ref file, .. } if file == "A.aidraft.json"), "{o:?}");
        assert!(t.proj().join("B").join("A.aidraft.json").exists() && !a.exists(), "where it really is: the new folder, the old file name");
    }

    #[test]
    fn a_failed_write_leaves_the_old_file_whole() {
        let t = T::new("fail");
        let l = t.locks();
        fs::write(t.proj().join("p.json"), P).unwrap();
        FAIL_WRITE.with(|c| c.set(true));
        assert!(write(&l, &t.proj(), "p.json", Q, &Expect::Exists, &any).is_err());
        assert_eq!(t.read("p.json"), P, "the old version whole");
        assert!(t.leftovers().is_empty(), "the temporary file removed");
        // a new file: nothing left behind (never a half file that isn't a project)
        FAIL_WRITE.with(|c| c.set(true));
        assert!(write(&l, &t.proj(), "new.json", Q, &Expect::Absent, &any).is_err());
        assert!(!t.proj().join("new.json").exists() && t.leftovers().is_empty());
        assert!(matches!(write(&l, &t.proj(), "new.json", Q, &Expect::Absent, &any).unwrap(), Outcome::Written { atomic: true, .. }));
        assert_eq!(t.read("new.json"), Q);
    }

    #[test]
    fn mtime_does_not_skip_the_project_check() {
        let t = T::new("mt");
        let l = t.locks();
        fs::write(t.proj().join("settings.json"), br#"{"theme":"dark"}"#).unwrap();
        let m = mtime(&t, "settings.json");
        assert_eq!(write(&l, &t.proj(), "settings.json", P, &Expect::Mtime(m), &any).unwrap(), Outcome::NotProject);
    }

    #[cfg(unix)]
    #[test]
    fn rename_never_through_a_link() {
        let t = T::new("rlink");
        let l = t.locks();
        let other = t.0.join("Docs");
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join("X.aidraft.json"), P).unwrap();
        let p = t.proj().join("P");
        fs::create_dir_all(&p).unwrap();
        std::os::unix::fs::symlink(other.join("X.aidraft.json"), p.join("P.aidraft.json")).unwrap();
        assert!(matches!(rename(&l, &p, "P.aidraft.json", Some(&t.proj().join("R")), "R.aidraft.json", &any).unwrap(), Outcome::Forbidden(_)));
        assert!(other.join("X.aidraft.json").exists() && p.exists(), "nothing moved");
        // a linked project folder
        let real = t.0.join("RealFolder");
        fs::create_dir_all(&real).unwrap();
        fs::write(real.join("L.aidraft.json"), P).unwrap();
        std::os::unix::fs::symlink(&real, t.proj().join("L")).unwrap();
        assert!(matches!(rename(&l, &t.proj().join("L"), "L.aidraft.json", Some(&t.proj().join("M")), "M.aidraft.json", &any).unwrap(), Outcome::Forbidden(_)));
        assert!(real.join("L.aidraft.json").exists());
    }

    #[cfg(unix)]
    #[test]
    fn written_in_place_where_no_new_file_may_be_created() {
        use std::os::unix::fs::PermissionsExt;
        let t = T::new("inplace");
        let l = t.locks();
        fs::write(t.proj().join("p.json"), P).unwrap();
        fs::set_permissions(t.proj(), fs::Permissions::from_mode(0o555)).unwrap();
        // root may create files anyway: the case can't happen there
        let probe = t.proj().join(".probe");
        let root = fs::write(&probe, b"").is_ok();
        let _ = fs::remove_file(&probe);
        let o = write(&l, &t.proj(), "p.json", Q, &Expect::Exists, &any).unwrap();
        fs::set_permissions(t.proj(), fs::Permissions::from_mode(0o755)).unwrap();
        if !root {
            assert!(matches!(o, Outcome::Written { atomic: false, .. }), "{o:?}");
        }
        assert_eq!(t.read("p.json"), Q);
    }

    /// The token a caller gets for a damaged file (as from `Outcome::Damaged`).
    fn damaged_token(t: &T, f: &str, label: &str) -> Expect {
        match write(&t.locks(), &t.proj(), f, P, &Expect::Exists, &any).unwrap() {
            Outcome::Damaged { mtime, len, hash } => Expect::Damaged { mtime, len, hash, label: label.into() },
            o => panic!("{o:?}"),
        }
    }
    fn copies(t: &T) -> Vec<String> {
        let mut v: Vec<_> = fs::read_dir(t.proj()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).filter(|n| n.contains("poškozený")).collect();
        v.sort();
        v
    }

    #[test]
    fn classifies() {
        assert_eq!(classify(P), Found::Project);
        assert_eq!(classify(&[b"\xEF\xBB\xBF".as_slice(), P].concat()), Found::Project, "a byte order mark is ignored");
        assert_eq!(classify(br#"{"theme":"dark"}"#), Found::OtherJson);
        assert_eq!(classify(br#"{"blocks":"x"}"#), Found::OtherJson);
        assert_eq!(classify(b"[1,2]"), Found::OtherJson);
        for bad in [&P[..P.len() / 2], b"".as_slice(), b"   ", &[0u8; 64], &[0xff, 0xfe, 0x00], b"// x\n{}"] {
            assert_eq!(classify(bad), Found::NotJson, "{bad:?}");
        }
        assert!(is_project(&[P, b"      ".as_slice()].concat()), "spaces after the JSON (an in-place write) are fine");
    }

    #[test]
    fn parses_damaged_expect() {
        assert_eq!(
            Expect::parse("damaged:123:45:00000000000000AB:2026-12-01 14-03-22"),
            Some(Expect::Damaged { mtime: "123".into(), len: 45, hash: "00000000000000ab".into(), label: "2026-12-01 14-03-22".into() })
        );
        for bad in ["damaged:", "damaged:1:2:00000000000000ab:", "damaged::2:00000000000000ab:x1", "damaged:1:x:00000000000000ab:1", "damaged:1:2:ab:1", "damaged:1:2:00000000000000ab:../x", "damaged:1:2:00000000000000ab:a/b"] {
            assert_eq!(Expect::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_damaged_file_is_reported_never_written_without_consent() {
        let t = T::new("dmg");
        let l = t.locks();
        let cut = &P[..P.len() / 2];
        fs::write(t.proj().join("p.json"), cut).unwrap();
        let m = mtime(&t, "p.json");
        for e in [Expect::Exists, Expect::Mtime(m.clone())] {
            match write(&l, &t.proj(), "p.json", Q, &e, &any).unwrap() {
                Outcome::Damaged { mtime, len, hash } => {
                    assert_eq!((mtime, len, hash), (m.clone(), cut.len() as u64, content_hash(cut)));
                }
                o => panic!("{o:?}"),
            }
        }
        assert_eq!(t.read("p.json"), cut, "untouched");
        assert!(copies(&t).is_empty() && t.leftovers().is_empty(), "no copy without consent");
        // valid JSON that isn't a project is never offered for replacing – not even with a token
        fs::write(t.proj().join("s.json"), br#"{"theme":"dark"}"#).unwrap();
        let e = Expect::Damaged { mtime: mtime(&t, "s.json"), len: 16, hash: content_hash(br#"{"theme":"dark"}"#), label: "1".into() };
        assert_eq!(write(&l, &t.proj(), "s.json", Q, &e, &any).unwrap(), Outcome::NotProject);
        assert_eq!(t.read("s.json"), br#"{"theme":"dark"}"#);
    }

    #[test]
    fn replaces_a_damaged_file_after_keeping_a_copy() {
        let t = T::new("rep");
        let l = t.locks();
        let cut = &P[..P.len() / 2];
        fs::write(t.proj().join("Film.aidraft.json"), cut).unwrap();
        let e = damaged_token(&t, "Film.aidraft.json", "2026-12-01 14-03-22");
        match write(&l, &t.proj(), "Film.aidraft.json", Q, &e, &any).unwrap() {
            Outcome::Written { atomic: true, copy: Some(c), mtime } => {
                assert_eq!(c, "Film.aidraft (poškozený 2026-12-01 14-03-22).txt");
                assert_eq!(mtime, self::mtime(&t, "Film.aidraft.json"));
            }
            o => panic!("{o:?}"),
        }
        assert_eq!(t.read("Film.aidraft.json"), Q);
        assert_eq!(t.read("Film.aidraft (poškozený 2026-12-01 14-03-22).txt"), cut, "the copy is the damaged bytes exactly");
        assert!(check_name("Film.aidraft (poškozený 2026-12-01 14-03-22).txt").is_err(), "never a project file name");
        assert!(t.leftovers().is_empty());
        // the same token again: the file is a project now -> changed, nothing more kept
        assert!(matches!(write(&l, &t.proj(), "Film.aidraft.json", P, &e, &any).unwrap(), Outcome::Changed { .. }));
        assert_eq!(copies(&t).len(), 1);
        // a clash: an existing file of the copy's name stays, the next copy gets (2)
        fs::write(t.proj().join("Film.aidraft.json"), b"{\"bl").unwrap();
        let e = damaged_token(&t, "Film.aidraft.json", "2026-12-01 14-03-22");
        assert!(matches!(write(&l, &t.proj(), "Film.aidraft.json", Q, &e, &any).unwrap(), Outcome::Written { copy: Some(ref c), .. } if c == "Film.aidraft (poškozený 2026-12-01 14-03-22) (2).txt"));
        assert_eq!(t.read("Film.aidraft (poškozený 2026-12-01 14-03-22).txt"), cut);
        assert_eq!(t.read("Film.aidraft (poškozený 2026-12-01 14-03-22) (2).txt"), b"{\"bl");
        // an empty file (a power cut) is damaged too
        fs::write(t.proj().join("e.json"), b"").unwrap();
        let e = damaged_token(&t, "e.json", "1");
        assert!(matches!(write(&l, &t.proj(), "e.json", Q, &e, &any).unwrap(), Outcome::Written { copy: Some(_), .. }));
        assert_eq!(t.read("e (poškozený 1).txt"), b"");
    }

    #[test]
    fn replaces_only_exactly_what_was_agreed() {
        let t = T::new("agreed");
        let l = t.locks();
        fs::write(t.proj().join("p.json"), &P[..10]).unwrap();
        let e = damaged_token(&t, "p.json", "1");
        std::thread::sleep(Duration::from_millis(20));
        // another damaged content meanwhile (a new time)
        fs::write(t.proj().join("p.json"), &P[..12]).unwrap();
        assert!(matches!(write(&l, &t.proj(), "p.json", Q, &e, &any).unwrap(), Outcome::Changed { .. }));
        // the same time, other bytes (a coarse clock): the length / hash still differ
        let Expect::Damaged { len, hash, label, .. } = e.clone() else { unreachable!() };
        let same_time = Expect::Damaged { mtime: mtime(&t, "p.json"), len, hash, label };
        assert!(matches!(write(&l, &t.proj(), "p.json", Q, &same_time, &any).unwrap(), Outcome::Changed { .. }));
        // repaired meanwhile (another instance wrote a project)
        let e = damaged_token(&t, "p.json", "1");
        std::thread::sleep(Duration::from_millis(20));
        fs::write(t.proj().join("p.json"), P).unwrap();
        assert!(matches!(write(&l, &t.proj(), "p.json", Q, &e, &any).unwrap(), Outcome::Changed { .. }));
        assert_eq!(t.read("p.json"), P);
        assert!(copies(&t).is_empty(), "nothing kept, nothing replaced");
        // repaired within the same time of change (a coarse clock): still never replaced
        fs::write(t.proj().join("p.json"), &P[..10]).unwrap();
        let e = damaged_token(&t, "p.json", "1");
        let at = fs::metadata(t.proj().join("p.json")).unwrap().modified().unwrap();
        fs::write(t.proj().join("p.json"), P).unwrap();
        File::options().write(true).open(t.proj().join("p.json")).unwrap().set_modified(at).unwrap();
        assert!(matches!(write(&l, &t.proj(), "p.json", Q, &e, &any).unwrap(), Outcome::Changed { .. }));
        assert_eq!(t.read("p.json"), P);
        // gone meanwhile: never re-created
        fs::write(t.proj().join("p.json"), &P[..10]).unwrap();
        let e = damaged_token(&t, "p.json", "1");
        fs::remove_file(t.proj().join("p.json")).unwrap();
        assert_eq!(write(&l, &t.proj(), "p.json", Q, &e, &any).unwrap(), Outcome::Missing);
        assert!(!t.proj().join("p.json").exists());
        // write-protected: no copy either
        fs::write(t.proj().join("ro.json"), &P[..10]).unwrap();
        let e = damaged_token(&t, "ro.json", "1");
        let mut perm = fs::metadata(t.proj().join("ro.json")).unwrap().permissions();
        perm.set_readonly(true);
        fs::set_permissions(t.proj().join("ro.json"), perm).unwrap();
        assert_eq!(write(&l, &t.proj(), "ro.json", Q, &e, &any).unwrap(), Outcome::ReadOnly);
        assert!(copies(&t).is_empty());
    }

    #[test]
    fn a_failed_copy_writes_nothing() {
        let t = T::new("nocopy");
        let l = t.locks();
        let cut = &P[..P.len() / 2];
        fs::write(t.proj().join("p.json"), cut).unwrap();
        let e = damaged_token(&t, "p.json", "1");
        FAIL_COPY.with(|c| c.set(true));
        assert!(matches!(write(&l, &t.proj(), "p.json", Q, &e, &any).unwrap(), Outcome::CopyFailed(_)));
        assert_eq!(t.read("p.json"), cut);
        assert!(copies(&t).is_empty(), "the half copy removed");
        // the copy's place not allowed (a file picked in a dialog): nothing written
        let only_project = |p: &Path| p.extension().is_some_and(|x| x == "json");
        assert!(matches!(write(&l, &t.proj(), "p.json", Q, &e, &only_project).unwrap(), Outcome::CopyFailed(_)));
        assert_eq!(t.read("p.json"), cut);
        // the copy made, then the write fails: the old file whole, the copy kept
        FAIL_WRITE.with(|c| c.set(true));
        assert!(write(&l, &t.proj(), "p.json", Q, &e, &any).is_err());
        assert_eq!(t.read("p.json"), cut);
        assert_eq!(t.read("p (poškozený 1).txt"), cut);
        assert!(t.leftovers().is_empty());
    }

    #[test]
    fn eight_replacers_keep_one_copy() {
        let t = T::new("race8");
        fs::write(t.proj().join("p.json"), &P[..10]).unwrap();
        let e = damaged_token(&t, "p.json", "1");
        let b = Arc::new(Barrier::new(8));
        let lock_dir = t.0.join("locks");
        let proj = t.proj();
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let (b, e, lock_dir, proj) = (b.clone(), e.clone(), lock_dir.clone(), proj.clone());
                std::thread::spawn(move || {
                    b.wait();
                    let l = Locks { dir: Some(&lock_dir), wait: Duration::from_secs(5) };
                    write(&l, &proj, "p.json", Q, &e, &any).unwrap()
                })
            })
            .collect();
        let won = handles.into_iter().map(|h| h.join().unwrap()).filter(|o| matches!(o, Outcome::Written { .. })).count();
        assert_eq!(won, 1);
        assert_eq!(copies(&t).len(), 1);
    }

    #[test]
    fn writes_a_project_with_a_byte_order_mark() {
        let t = T::new("bom");
        fs::write(t.proj().join("p.json"), [b"\xEF\xBB\xBF".as_slice(), P].concat()).unwrap();
        assert!(matches!(write(&t.locks(), &t.proj(), "p.json", Q, &Expect::Exists, &any).unwrap(), Outcome::Written { .. }));
        assert_eq!(t.read("p.json"), Q);
    }

    #[test]
    fn in_place_never_cuts_the_file() {
        let t = T::new("inpl");
        let f = t.proj().join("p.json");
        let long = format!(r#"{{"blocks":[{{"t":"{}"}}]}}"#, "a longer version ".repeat(20)).into_bytes();
        let long = long.as_slice();
        assert!(long.len() > P.len());
        fs::write(&f, P).unwrap();
        // longer: the growing fails (a full disk) -> the old version whole
        FAIL_WRITE.with(|c| c.set(true));
        assert!(write_in_place(&f, P, long).is_err());
        assert_eq!(fs::read(&f).unwrap(), P);
        // the content write fails -> the old bytes back
        fs::write(&f, long).unwrap();
        FAIL_WRITE.with(|c| c.set(true));
        assert!(write_in_place(&f, long, P).is_err());
        assert_eq!(fs::read(&f).unwrap(), long);
        // shorter, interrupted after the content (the old bytes can't be put back either): still valid JSON
        FAIL_WRITE.with(|c| c.set(false));
        FAIL_RESTORE.with(|c| c.set(true));
        FAIL_CUT.with(|c| c.set(true));
        assert!(write_in_place(&f, long, P).is_err());
        assert!(is_project(&fs::read(&f).unwrap()), "padded with spaces: the whole new version");
        write_in_place(&f, long, P).unwrap();
        assert_eq!(fs::read(&f).unwrap(), P, "shorter: cut to the new length");
        write_in_place(&f, P, long).unwrap();
        assert_eq!(fs::read(&f).unwrap(), long);
    }

    #[test]
    fn replace_file_states() {
        assert_eq!(after_replace(Some(32)), Step::Retry);
        assert_eq!(after_replace(Some(1175)), Step::Retry);
        assert_eq!(after_replace(Some(1177)), Step::Restore);
        assert_eq!(after_replace(Some(2)), Step::Missing);
        assert_eq!(after_replace(Some(1176)), Step::Fallback);
        assert_eq!(after_replace(Some(1)), Step::Fallback);
        let t = T::new("rf");
        let (real, tmp, bak) = (t.proj().join("p.json"), t.proj().join("n.tmp"), t.proj().join("b.tmp"));
        let reset = || {
            fs::write(&real, P).unwrap();
            fs::write(&tmp, Q).unwrap();
            let _ = fs::remove_file(&bak);
        };
        // 1177: the old file moved to the backup name -> the new one put in place
        reset();
        let r = replace_via(&tmp, &real, &bak, &mut || {
            fs::rename(&real, &bak)?;
            Err(io::Error::from_raw_os_error(1177))
        });
        assert!(r.is_ok());
        assert_eq!(fs::read(&real).unwrap(), Q);
        assert!(!bak.exists() && !tmp.exists());
        // unsupported here: a plain rename
        reset();
        assert!(replace_via(&tmp, &real, &bak, &mut || Err(io::Error::from_raw_os_error(1))).is_ok());
        assert_eq!(fs::read(&real).unwrap(), Q);
        // vanished: never re-created
        reset();
        fs::remove_file(&real).unwrap();
        assert!(matches!(replace_via(&tmp, &real, &bak, &mut || Err(io::Error::from_raw_os_error(2))), Err(Replace::Missing)));
        assert!(!real.exists());
        // 1177 and the new file can't be moved (gone): the old one back
        reset();
        let r = replace_via(&tmp, &real, &bak, &mut || {
            fs::rename(&real, &bak)?;
            fs::remove_file(&tmp)?;
            Err(io::Error::from_raw_os_error(1177))
        });
        assert!(matches!(r, Err(Replace::Io(_))));
        assert_eq!(fs::read(&real).unwrap(), P, "the old version back at its name");
        // success: the backup removed
        reset();
        assert!(replace_via(&tmp, &real, &bak, &mut || {
            fs::write(&bak, P)?;
            fs::rename(&tmp, &real)
        })
        .is_ok());
        assert!(!bak.exists());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn keeps_extended_attributes() {
        use std::ffi::{c_char, c_int, c_void, CString};
        use std::os::unix::ffi::OsStrExt;
        unsafe extern "C" {
            fn setxattr(path: *const c_char, name: *const c_char, value: *const c_void, size: usize, flags: c_int) -> c_int;
            fn getxattr(path: *const c_char, name: *const c_char, value: *mut c_void, size: usize) -> isize;
        }
        let t = T::new("xattr");
        let f = t.proj().join("p.json");
        fs::write(&f, P).unwrap();
        let cp = CString::new(f.as_os_str().as_bytes()).unwrap();
        let bin: Vec<u8> = (0..1000u32).map(|i| (i * 7) as u8).collect(); // ext4 keeps all of a file's xattrs in one block
        let attrs: [(&str, &[u8]); 3] = [("user.ezdraft.qa", b"hello"), ("user.ezdraft.bin", &bin), ("user.ezdraft.empty", b"")];
        for (n, v) in attrs {
            let cn = CString::new(n).unwrap();
            if unsafe { setxattr(cp.as_ptr(), cn.as_ptr(), v.as_ptr().cast(), v.len(), 0) } != 0 {
                let e = io::Error::last_os_error();
                assert_eq!(e.raw_os_error(), Some(95), "setting {n}: {e}"); // only "not supported here" skips
                eprintln!("SKIP: no user xattrs here ({e})");
                return;
            }
        }
        let ino = |p: &Path| std::os::unix::fs::MetadataExt::ino(&fs::metadata(p).unwrap());
        let before = ino(&f);
        assert!(matches!(write(&t.locks(), &t.proj(), "p.json", Q, &Expect::Exists, &any).unwrap(), Outcome::Written { atomic: true, .. }));
        assert_ne!(ino(&f), before, "replaced atomically (a new file)");
        assert_eq!(t.read("p.json"), Q);
        for (n, v) in attrs {
            let cn = CString::new(n).unwrap();
            let mut buf = vec![0u8; 8192];
            let got = unsafe { getxattr(cp.as_ptr(), cn.as_ptr(), buf.as_mut_ptr().cast(), buf.len()) };
            assert!(got >= 0, "{n} kept");
            assert_eq!(&buf[..got as usize], v, "{n}");
        }
        assert!(sys::wanted(b"user.x") && sys::wanted(b"system.posix_acl_access"));
        assert!(!sys::wanted(b"security.selinux") && !sys::wanted(b"trusted.x") && !sys::wanted(b"system.posix_acl_default"));
    }
    #[cfg(unix)]
    #[test]
    fn keeps_the_group() {
        use std::os::unix::fs::MetadataExt;
        let t = T::new("grp");
        let f = t.proj().join("p.json");
        fs::write(&f, P).unwrap();
        let mine = fs::metadata(&f).unwrap().gid();
        let other = if mine == 12345 { 12346 } else { 12345 };
        if std::os::unix::fs::chown(&f, None, Some(other)).is_err() {
            eprintln!("SKIP: may not change the group here");
            return;
        }
        assert!(matches!(write(&t.locks(), &t.proj(), "p.json", Q, &Expect::Exists, &any).unwrap(), Outcome::Written { atomic: true, .. }));
        assert_eq!(fs::metadata(&f).unwrap().gid(), other, "the shared folder's group kept");
    }
    #[test]
    fn in_place_grows_before_touching_the_content() {
        let t = T::new("grow");
        let f = t.proj().join("p.json");
        let long = format!(r#"{{"blocks":[{{"t":"{}"}}]}}"#, "a longer version ".repeat(20)).into_bytes();
        let long = long.as_slice();
        assert!(long.len() > P.len());
        fs::write(&f, P).unwrap();
        // the disk fills while growing; putting old bytes back would fail too: the content was never touched
        FAIL_WRITE.with(|c| c.set(true));
        FAIL_RESTORE.with(|c| c.set(true));
        assert!(write_in_place(&f, P, long).is_err());
        FAIL_RESTORE.with(|c| c.set(false));
        assert_eq!(fs::read(&f).unwrap(), P);
    }

    #[test]
    fn a_stranded_replace_keeps_both_versions() {
        let t = T::new("strand");
        let (real, tmp, bak) = (t.proj().join("p.json"), t.proj().join("n.tmp"), t.proj().join("b.tmp"));
        fs::write(&real, P).unwrap();
        fs::write(&tmp, Q).unwrap();
        // 1177, and neither way back works (a folder took the project's name meanwhile)
        let r = replace_via(&tmp, &real, &bak, &mut || {
            fs::rename(&real, &bak)?;
            fs::create_dir(&real)?;
            fs::write(real.join("x"), b"x")?;
            Err(io::Error::from_raw_os_error(1177))
        });
        assert!(matches!(r, Err(Replace::Stranded(ref e)) if e.to_string().contains("n.tmp") && e.to_string().contains("b.tmp")));
        assert_eq!((fs::read(&tmp).unwrap(), fs::read(&bak).unwrap()), (Q.to_vec(), P.to_vec()), "both versions kept");
    }

    #[cfg(unix)]
    #[test]
    fn another_users_damaged_file_gets_no_copy() {
        let t = T::new("owner");
        let f = t.proj().join("p.json");
        fs::write(&f, &P[..10]).unwrap();
        let e = damaged_token(&t, "p.json", "1");
        if std::os::unix::fs::chown(&f, Some(12345), None).is_err() {
            eprintln!("SKIP: may not change the owner here");
            return;
        }
        assert_eq!(write(&t.locks(), &t.proj(), "p.json", Q, &e, &any).unwrap(), Outcome::ReadOnly);
        assert!(copies(&t).is_empty() && t.leftovers().is_empty(), "no copy, no temporary file");
        assert_eq!(t.read("p.json"), &P[..10]);
    }

    #[cfg(unix)]
    #[test]
    fn the_copy_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let t = T::new("priv");
        fs::write(t.proj().join("p.json"), &P[..10]).unwrap();
        let e = damaged_token(&t, "p.json", "1");
        assert!(matches!(write(&t.locks(), &t.proj(), "p.json", Q, &e, &any).unwrap(), Outcome::Written { copy: Some(_), .. }));
        assert_eq!(fs::metadata(t.proj().join("p (poškozený 1).txt")).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
