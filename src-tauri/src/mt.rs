//! Machine translation from the desktop app (#360, D-196): one command, `mt_translate`, that sends the texts of
//! one scene to the user's chosen service with the user's own key – DeepL (`https://api-free.deepl.com` for a
//! Free key, `https://api.deepl.com` otherwise) or Google Cloud Translation (`https://translation.googleapis.com`).
//! The key is read from the keychain (secrets.rs, `translate`) only here and goes only into this one request's
//! header – never into the address, an answer, an error or a log. The page gives only the service, the two
//! languages and the texts; all are checked here (src/mt.ts checks the same). Only POST to the service's one
//! fixed path, no redirects, a time limit, at most 1 MB of answer. Errors are codes without the service's text
//! (it could repeat the texts or the key). The page's CSP and the http plugin's scope are not widened for this.

use crate::secrets::{self, SecretError, SecretName};
use tauri_plugin_http::reqwest;

pub const DEEPL_FREE: &str = "https://api-free.deepl.com/v2/translate";
pub const DEEPL_PRO: &str = "https://api.deepl.com/v2/translate";
pub const GOOGLE: &str = "https://translation.googleapis.com/language/translate/v2";
/// At most this many texts in one call (DeepL takes 50).
pub const MAX_TEXTS: usize = 50;
/// At most this many characters of all the texts of one call (the page splits a longer scene).
pub const MAX_CHARS: usize = 30_000;
/// At most this big an answer.
pub const MAX_BYTES: usize = 1024 * 1024;
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Deepl,
    Google,
}

/// What went wrong – a code only (the page has the texts).
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MtError {
    /// The request itself is not allowed (a language, too many texts …).
    Refused,
    NoKey,
    /// The service refused the key (401 / 403).
    BadKey,
    /// The account's characters are used up (DeepL 456, Google 403 limits) or too many requests (429).
    Quota,
    /// The service does not take this pair of languages or this request (400).
    Rejected,
    /// The service failed (5xx) or answered something unexpected.
    Service,
    Offline,
    Timeout,
    TooBig,
    Unsupported,
    /// Another call is running (one at a time).
    Busy,
}

/// A language as the service takes it: DeepL `DE`, `EN-GB`, `PT-BR`, `ZH-HANS`; Google `de`, `pt-BR`, `zh-CN`.
pub fn lang_ok(provider: Provider, tag: &str) -> bool {
    let (base, region) = match tag.split_once('-') {
        Some((b, r)) => (b, Some(r)),
        None => (tag, None),
    };
    let region_ok = |r: &str, upper: bool| (2..=4).contains(&r.len()) && r.bytes().all(|b| b.is_ascii_alphabetic() && (!upper || b.is_ascii_uppercase()));
    match provider {
        Provider::Deepl => base.len() == 2 && base.bytes().all(|b| b.is_ascii_uppercase()) && region.map_or(true, |r| region_ok(r, true)),
        Provider::Google => (2..=3).contains(&base.len()) && base.bytes().all(|b| b.is_ascii_lowercase()) && region.map_or(true, |r| region_ok(r, false)),
    }
}

/// The texts of one call: 1–50, each with some text, none with control characters but line breaks and tabs,
/// at most 30 000 characters together.
pub fn texts_ok(texts: &[String]) -> bool {
    if texts.is_empty() || texts.len() > MAX_TEXTS {
        return false;
    }
    let mut n = 0usize;
    for t in texts {
        if t.trim().is_empty() || t.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
            return false;
        }
        n += t.chars().count();
    }
    n <= MAX_CHARS
}

/// A DeepL key's shape: a UUID (hex 8-4-4-4-12), a Free account's with `:fx`.
pub fn looks_deepl(key: &str) -> bool {
    let k = key.strip_suffix(":fx").unwrap_or(key);
    let parts: Vec<&str> = k.split('-').collect();
    parts.len() == 5 && parts.iter().zip([8, 4, 4, 4, 12]).all(|(p, n)| p.len() == n && p.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// A Google API key's shape: it starts with `AIza`.
pub fn looks_google(key: &str) -> bool {
    key.starts_with("AIza")
}

/// A key that plainly belongs to the other service is never sent (it would go to another company).
pub fn key_fits(provider: Provider, key: &str) -> bool {
    match provider {
        Provider::Deepl => !looks_google(key),
        Provider::Google => !looks_deepl(key),
    }
}

/// DeepL's address by the key: a Free account's key ends with `:fx`.
pub fn deepl_url(key: &str) -> &'static str {
    if key.ends_with(":fx") {
        DEEPL_FREE
    } else {
        DEEPL_PRO
    }
}

fn client() -> Result<reqwest::Client, MtError> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .https_only(true)
        .timeout(TIMEOUT)
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|_| MtError::Offline)
}

/// The request of one call: the service's fixed address, a JSON body with the texts and the languages, and the
/// key in a sensitive header (never in the address).
pub fn request(client: &reqwest::Client, provider: Provider, source: &str, target: &str, texts: &[String], key: &str) -> Result<reqwest::Request, MtError> {
    if !lang_ok(provider, source) || !lang_ok(provider, target) || !texts_ok(texts) {
        return Err(MtError::Refused);
    }
    if !key_fits(provider, key) {
        return Err(MtError::BadKey);
    }
    let (url, header, value, body) = match provider {
        Provider::Deepl => (
            deepl_url(key),
            "Authorization",
            format!("DeepL-Auth-Key {key}"),
            serde_json::json!({ "text": texts, "source_lang": source, "target_lang": target, "preserve_formatting": true }),
        ),
        Provider::Google => (GOOGLE, "X-goog-api-key", key.to_owned(), serde_json::json!({ "q": texts, "source": source, "target": target, "format": "text" })),
    };
    let mut v = reqwest::header::HeaderValue::from_str(&value).map_err(|_| MtError::NoKey)?;
    v.set_sensitive(true);
    client
        .post(url)
        .header(header, v)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body.to_string())
        .build()
        .map_err(|_| MtError::Refused)
}

/// An unsuccessful status as a code.
pub fn status_error(_provider: Provider, status: u16) -> MtError {
    match status {
        // Google answers 403 both for a bad key and for a used-up daily limit: the page names both for Google.
        401 | 403 => MtError::BadKey,
        429 | 456 => MtError::Quota,
        400 | 404 | 413 | 414 => MtError::Rejected,
        _ => MtError::Service,
    }
}

/// The translated texts of an answer, in the order sent; anything else (another count, not text) = Service.
pub fn parse(provider: Provider, body: &str, count: usize) -> Result<Vec<String>, MtError> {
    let v: serde_json::Value = serde_json::from_str(body).map_err(|_| MtError::Service)?;
    let (list, field) = match provider {
        Provider::Deepl => (v.get("translations"), "text"),
        Provider::Google => (v.get("data").and_then(|d| d.get("translations")), "translatedText"),
    };
    let list = list.and_then(|l| l.as_array()).ok_or(MtError::Service)?;
    if list.len() != count {
        return Err(MtError::Service);
    }
    list.iter().map(|x| x.get(field).and_then(|t| t.as_str()).map(str::to_owned).ok_or(MtError::Service)).collect()
}

/// One call at a time (the page calls one after another; a second one at once is refused).
static BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
struct Running;
impl Running {
    fn start() -> Result<Running, MtError> {
        if BUSY.swap(true, std::sync::atomic::Ordering::SeqCst) {
            Err(MtError::Busy)
        } else {
            Ok(Running)
        }
    }
}
impl Drop for Running {
    fn drop(&mut self) {
        BUSY.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

fn send_error(e: &reqwest::Error) -> MtError {
    if e.is_timeout() {
        MtError::Timeout
    } else {
        MtError::Offline
    }
}

/// Translates the texts of one call (see the module's comment).
#[tauri::command]
pub async fn mt_translate<R: tauri::Runtime>(app: tauri::AppHandle<R>, provider: Provider, source: String, target: String, texts: Vec<String>) -> Result<Vec<String>, MtError> {
    if cfg!(mobile) {
        return Err(MtError::Unsupported);
    }
    if !lang_ok(provider, &source) || !lang_ok(provider, &target) || !texts_ok(&texts) {
        return Err(MtError::Refused);
    }
    let _running = Running::start()?;
    let client = client()?;
    // The key is read from the keychain only here and goes only into this request's header.
    let store = secrets::SystemStore::of_app(&app);
    let key = tauri::async_runtime::spawn_blocking(move || secrets::with_secret(&store, SecretName::Translate, |k| k.to_owned()))
        .await
        .map_err(|_| MtError::NoKey)?
        .map_err(|e| if e == SecretError::Unsupported { MtError::Unsupported } else { MtError::NoKey })?;
    let req = request(&client, provider, &source, &target, &texts, &key)?;
    drop(key);
    let mut res = client.execute(req).await.map_err(|e| send_error(&e))?;
    let status = res.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(status_error(provider, status));
    }
    if res.content_length().map_or(false, |n| n > MAX_BYTES as u64) {
        return Err(MtError::TooBig);
    }
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| send_error(&e))? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err(MtError::TooBig);
        }
        bytes.extend_from_slice(&chunk);
    }
    parse(provider, &String::from_utf8_lossy(&bytes), texts.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Made-up keys of the right shape (never real ones).
    const FAKE_FREE: &str = "00000000-0000-0000-0000-000000000000:fx";
    const FAKE_PRO: &str = "00000000-0000-0000-0000-000000000000";
    const FAKE_GOOGLE: &str = "FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE000";

    fn t(xs: &[&str]) -> Vec<String> {
        xs.iter().map(|x| (*x).to_owned()).collect()
    }

    #[test]
    fn languages() {
        for ok in ["DE", "EN-GB", "PT-BR", "ZH-HANS", "CS"] {
            assert!(lang_ok(Provider::Deepl, ok), "{ok}");
        }
        for bad in ["de", "EN-gb", "ENG", "E", "", "DE-", "DE-X", "DE-ABCDE", "DE\"", "DE&x=1"] {
            assert!(!lang_ok(Provider::Deepl, bad), "{bad}");
        }
        for ok in ["de", "pt-BR", "zh-CN", "fil", "cs"] {
            assert!(lang_ok(Provider::Google, ok), "{ok}");
        }
        for bad in ["DE", "d", "deut", "", "pt-", "pt-B", "pt-BR-x", "de\"", "de?x"] {
            assert!(!lang_ok(Provider::Google, bad), "{bad}");
        }
    }

    #[test]
    fn texts() {
        assert!(texts_ok(&t(&["Dobré ráno.", "PETR\n(tiše)\tAhoj."])));
        assert!(!texts_ok(&[]));
        assert!(!texts_ok(&t(&["  "])));
        assert!(!texts_ok(&t(&["a\u{0}b"])));
        assert!(!texts_ok(&t(&["a\rb"])));
        assert!(texts_ok(&vec!["x".to_owned(); MAX_TEXTS]));
        assert!(!texts_ok(&vec!["x".to_owned(); MAX_TEXTS + 1]));
        assert!(texts_ok(&[ "ž".repeat(MAX_CHARS) ]));
        assert!(!texts_ok(&[ "ž".repeat(MAX_CHARS), "x".to_owned() ]));
    }

    #[test]
    fn the_addresses_are_fixed() {
        assert_eq!(DEEPL_FREE, "https://api-free.deepl.com/v2/translate");
        assert_eq!(DEEPL_PRO, "https://api.deepl.com/v2/translate");
        assert_eq!(GOOGLE, "https://translation.googleapis.com/language/translate/v2");
        assert_eq!(deepl_url(FAKE_FREE), DEEPL_FREE);
        assert_eq!(deepl_url(FAKE_PRO), DEEPL_PRO);
    }

    fn body_of(r: &reqwest::Request) -> serde_json::Value {
        serde_json::from_slice(r.body().unwrap().as_bytes().unwrap()).unwrap()
    }

    #[test]
    fn deepl_gets_the_key_in_a_sensitive_header_only() {
        let c = client().unwrap();
        let r = request(&c, Provider::Deepl, "CS", "EN-GB", &t(&["Dobré ráno."]), FAKE_FREE).unwrap();
        assert_eq!(r.method(), reqwest::Method::POST);
        assert_eq!(r.url().as_str(), DEEPL_FREE);
        let h = r.headers().get("Authorization").unwrap();
        assert!(h.is_sensitive());
        assert_eq!(h.to_str().unwrap(), format!("DeepL-Auth-Key {FAKE_FREE}"));
        assert!(!r.url().as_str().contains(FAKE_FREE));
        let b = body_of(&r);
        assert_eq!(b["text"][0], "Dobré ráno.");
        assert_eq!(b["source_lang"], "CS");
        assert_eq!(b["target_lang"], "EN-GB");
        assert!(!b.to_string().contains(FAKE_FREE));
        let pro = request(&c, Provider::Deepl, "CS", "DE", &t(&["x"]), FAKE_PRO).unwrap();
        assert_eq!(pro.url().host_str(), Some("api.deepl.com"));
    }

    #[test]
    fn google_gets_the_key_in_a_sensitive_header_only() {
        let c = client().unwrap();
        let r = request(&c, Provider::Google, "cs", "de", &t(&["Dobré ráno.", "Tma."]), FAKE_GOOGLE).unwrap();
        assert_eq!(r.url().as_str(), GOOGLE);
        assert_eq!(r.url().scheme(), "https");
        let h = r.headers().get("X-goog-api-key").unwrap();
        assert!(h.is_sensitive());
        assert!(!r.url().as_str().contains(FAKE_GOOGLE));
        let b = body_of(&r);
        assert_eq!(b["q"][1], "Tma.");
        assert_eq!(b["format"], "text");
        assert!(!b.to_string().contains(FAKE_GOOGLE));
    }

    #[test]
    fn a_request_the_page_may_not_make_is_refused() {
        let c = client().unwrap();
        assert_eq!(request(&c, Provider::Deepl, "cs", "DE", &t(&["x"]), FAKE_PRO).unwrap_err(), MtError::Refused);
        assert_eq!(request(&c, Provider::Google, "cs", "de", &[], FAKE_GOOGLE).unwrap_err(), MtError::Refused);
        assert_eq!(request(&c, Provider::Google, "cs", "de\",\"x", &t(&["x"]), FAKE_GOOGLE).unwrap_err(), MtError::Refused);
        assert_eq!(request(&c, Provider::Google, "cs", "de", &t(&["x"]), "bad\nkey").unwrap_err(), MtError::NoKey);
    }

    #[test]
    fn a_key_of_the_other_service_is_never_sent() {
        let c = client().unwrap();
        assert!(looks_deepl(FAKE_FREE) && looks_deepl(FAKE_PRO) && !looks_deepl(FAKE_GOOGLE));
        let google_shaped = "AIzaFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE000";
        assert_eq!(request(&c, Provider::Deepl, "CS", "DE", &t(&["x"]), google_shaped).unwrap_err(), MtError::BadKey);
        assert_eq!(request(&c, Provider::Google, "cs", "de", &t(&["x"]), FAKE_FREE).unwrap_err(), MtError::BadKey);
        assert_eq!(request(&c, Provider::Google, "cs", "de", &t(&["x"]), google_shaped).unwrap().url().as_str(), GOOGLE);
    }

    #[test]
    fn one_call_at_a_time() {
        let a = Running::start().unwrap();
        assert_eq!(Running::start().err(), Some(MtError::Busy));
        drop(a);
        assert!(Running::start().is_ok());
    }

    #[test]
    fn answers() {
        assert_eq!(parse(Provider::Deepl, r#"{"translations":[{"detected_source_language":"CS","text":"Good morning."},{"text":"Dark."}]}"#, 2), Ok(t(&["Good morning.", "Dark."])));
        assert_eq!(parse(Provider::Google, r#"{"data":{"translations":[{"translatedText":"Guten Morgen."}]}}"#, 1), Ok(t(&["Guten Morgen."])));
        assert_eq!(parse(Provider::Deepl, r#"{"translations":[{"text":"x"}]}"#, 2), Err(MtError::Service));
        assert_eq!(parse(Provider::Deepl, r#"{"translations":[{"text":1}]}"#, 1), Err(MtError::Service));
        assert_eq!(parse(Provider::Google, "<html>", 1), Err(MtError::Service));
        assert_eq!(parse(Provider::Google, r#"{"translations":[{"text":"x"}]}"#, 1), Err(MtError::Service));
    }

    #[test]
    fn statuses_are_codes_without_text() {
        assert_eq!(status_error(Provider::Deepl, 403), MtError::BadKey);
        assert_eq!(status_error(Provider::Google, 401), MtError::BadKey);
        assert_eq!(status_error(Provider::Deepl, 456), MtError::Quota);
        assert_eq!(status_error(Provider::Google, 429), MtError::Quota);
        assert_eq!(status_error(Provider::Deepl, 400), MtError::Rejected);
        assert_eq!(status_error(Provider::Google, 503), MtError::Service);
        assert_eq!(serde_json::to_string(&MtError::BadKey).unwrap(), "\"bad-key\"");
        assert_eq!(serde_json::to_string(&MtError::NoKey).unwrap(), "\"no-key\"");
        assert_eq!(serde_json::to_string(&MtError::TooBig).unwrap(), "\"too-big\"");
        assert_eq!(serde_json::from_str::<Provider>("\"deepl\"").unwrap(), Provider::Deepl);
        assert!(serde_json::from_str::<Provider>("\"https://evil.example\"").is_err());
    }
}
