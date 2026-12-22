//! A panic of the app written down on this device only (D-184, issue #362): a short technical record (time,
//! version, system, the panic's message and place in the code) in the app's own data folder – never a
//! project's content, never sent anywhere. At the next start the page takes the records into its error
//! log (src/crashlog.ts), where the user can copy them or send them by e-mail themselves.
//!
//! The hook runs before the process ends, also with `panic = "abort"` (the release profile).

use std::path::{Path, PathBuf};

/// The folder in the app's local data (`app_local_data_dir`).
pub const DIR: &str = "crashes";
/// At most this many records are kept (the oldest go first).
const MAX_FILES: usize = 10;
/// At most this many bytes of a record.
const MAX_BYTES: usize = 8 * 1024;

/// A record's file name: `panic-<ms since 1970, 16 digits>.txt` (sorted by name = by time).
pub fn file_name(ms: u128) -> String {
    format!("panic-{ms:016}.txt")
}

/// Only a record's own name (never a path, nothing else in the folder).
pub fn valid_name(name: &str) -> bool {
    let Some(digits) = name.strip_prefix("panic-").and_then(|n| n.strip_suffix(".txt")) else { return false };
    (1..=20).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
}

/// The text of a record, at most `MAX_BYTES` (cut on a character boundary).
pub fn record(version: &str, message: &str, place: &str, thread: &str) -> String {
    let text = format!(
        "verze: {version}\nsystém: {} {}\nvlákno: {thread}\nmísto: {place}\nchyba: {message}\n",
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    cut(&text, MAX_BYTES)
}

fn cut(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_owned();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

/// Writes a record and keeps only the newest `MAX_FILES`.
pub fn write(dir: &Path, ms: u128, text: &str) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(file_name(ms));
    std::fs::write(&path, cut(text, MAX_BYTES))?;
    let mut names = names(dir);
    if names.len() > MAX_FILES {
        names.sort();
        for old in &names[..names.len() - MAX_FILES] {
            let _ = std::fs::remove_file(dir.join(old));
        }
    }
    Ok(path)
}

/// The records' names in the folder (none when it doesn't exist).
fn names(dir: &Path) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    rd.filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|n| valid_name(n)).collect()
}

/// Every record, oldest first: `[{ "name", "text" }]` (the page removes them with `clear` once kept).
pub fn take(dir: &Path) -> Vec<serde_json::Value> {
    let mut names = names(dir);
    names.sort();
    names
        .into_iter()
        .filter_map(|n| {
            let bytes = std::fs::read(dir.join(&n)).ok()?;
            let text = String::from_utf8_lossy(&bytes[..bytes.len().min(MAX_BYTES)]).into_owned();
            Some(serde_json::json!({ "name": n, "text": text }))
        })
        .collect()
}

/// Removes the records the page has kept; any other name is ignored.
pub fn clear(dir: &Path, names: &[String]) {
    for n in names.iter().filter(|n| valid_name(n)) {
        let _ = std::fs::remove_file(dir.join(n));
    }
}

/// The longest e-mail link built (the page keeps it within 1 900 characters – src/crashlog.ts `MAILTO_MAX`).
pub const MAIL_MAX: usize = 2000;

/// `encodeURIComponent` (the page's `mailtoOf`): everything but `A–Z a–z 0–9 - _ . ! ~ * ' ( )` as UTF-8 `%XX`.
pub fn encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A recipient the link may name: '' (the user fills it in) or a plain address (src/crashlog.ts `validRecipient`).
pub fn valid_recipient(to: &str) -> bool {
    if to.is_empty() {
        return true;
    }
    let Some((local, domain)) = to.split_once('@') else { return false };
    let tld = domain.rsplit('.').next().unwrap_or("");
    !local.is_empty()
        && local.bytes().all(|b| b.is_ascii_alphanumeric() || b"._%+-".contains(&b))
        && domain.contains('.')
        && domain.bytes().all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
        && tld.len() >= 2
        && tld.bytes().all(|b| b.is_ascii_alphabetic())
}

/// The mailto: link of the error log's e-mail, built here (the page has no general mailto: permission, D-184
/// G4): every part encoded, so nothing but a recipient, a subject and a body reaches the mail program.
pub fn mailto(to: &str, subject: &str, body: &str) -> Result<String, String> {
    if !valid_recipient(to) {
        return Err("neplatná adresa příjemce".into());
    }
    let url = format!("mailto:{}?subject={}&body={}", encode_component(to), encode_component(subject), encode_component(body));
    if url.len() > MAIL_MAX {
        return Err("zpráva je příliš dlouhá".into());
    }
    Ok(url)
}

/// The panic's message (a `&str` or a `String` payload; anything else unnamed).
fn payload(p: &(dyn std::any::Any + Send)) -> String {
    p.downcast_ref::<&str>().map(|s| (*s).to_owned()).or_else(|| p.downcast_ref::<String>().cloned()).unwrap_or_else(|| "(bez popisu)".into())
}

fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// From now on a panic is written to `dir` before the default hook runs.
pub fn install_hook(dir: PathBuf, version: String) {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let place = info.location().map(|l| format!("{}:{}", l.file(), l.line())).unwrap_or_default();
        let thread = std::thread::current().name().unwrap_or("?").to_owned();
        let _ = write(&dir, now_ms(), &record(&version, &payload(info.payload()), &place, &thread));
        prev(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ezd-crashlog-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn names_are_records_only() {
        assert!(valid_name(&file_name(1_700_000_000_000)));
        assert_eq!(file_name(5), "panic-0000000000000005.txt");
        for bad in ["panic-.txt", "panic-12a.txt", "../panic-1.txt", "panic-1.txt/..", "x-1.txt", "panic-1.log", "PANIC-1.txt", "panic-123456789012345678901.txt"] {
            assert!(!valid_name(bad), "{bad}");
        }
    }

    #[test]
    fn a_record_is_short_and_says_where() {
        let r = record("1.2.3", "boom", "src/lib.rs:10", "main");
        assert!(r.contains("verze: 1.2.3") && r.contains("chyba: boom") && r.contains("místo: src/lib.rs:10"));
        let long = record("1", &"ž".repeat(10_000), "", "");
        assert!(long.len() <= MAX_BYTES);
        assert!(std::str::from_utf8(long.as_bytes()).is_ok());
    }

    #[test]
    fn written_taken_and_cleared() {
        let d = temp("rw");
        assert!(take(&d).is_empty());
        write(&d, 2, "second").unwrap();
        write(&d, 1, "first").unwrap();
        std::fs::write(d.join("other.txt"), "not a record").unwrap();
        let all = take(&d);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0]["text"], "first");
        assert_eq!(all[1]["name"], file_name(2));
        clear(&d, &[file_name(1), "other.txt".into(), "../x".into()]);
        let left = take(&d);
        assert_eq!(left.len(), 1);
        assert_eq!(left[0]["text"], "second");
        assert!(d.join("other.txt").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn only_the_newest_records_are_kept() {
        let d = temp("cap");
        for ms in 1..=(MAX_FILES as u128 + 3) {
            write(&d, ms, "x").unwrap();
        }
        let all = take(&d);
        assert_eq!(all.len(), MAX_FILES);
        assert_eq!(all[0]["name"], file_name(4));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_mail_link_is_encoded_and_bounded() {
        assert_eq!(encode_component("a b\"č&=?\n(x)!"), "a%20b%22%C4%8D%26%3D%3F%0A(x)!");
        assert_eq!(mailto("", "Záznam", "ř").unwrap(), "mailto:?subject=Z%C3%A1znam&body=%C5%99");
        assert_eq!(mailto("podpora@example.org", "s", "b").unwrap(), "mailto:podpora%40example.org?subject=s&body=b");
        for bad in ["a", "a@b", "a@b.c1", "a b@c.org", "a@b.org?attach=x", "\"a\"@b.org", "@b.org", "a@b.o"] {
            assert!(mailto(bad, "s", "b").is_err(), "{bad}");
        }
        assert!(mailto("", "s", &"x".repeat(MAIL_MAX)).is_err());
    }

    #[test]
    fn a_payload_is_named() {
        assert_eq!(payload(&"text"), "text");
        assert_eq!(payload(&String::from("owned")), "owned");
        assert_eq!(payload(&5_i32), "(bez popisu)");
    }
}
