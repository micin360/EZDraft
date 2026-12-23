//! Reading Zotero from the desktop app (#285, D-193): one command, `zotero_get`, that sends a GET to one of two
//! fixed addresses – Zotero's Web API (`https://api.zotero.org`, with the key from the keychain, secrets.rs)
//! or the Zotero program on this computer (`http://127.0.0.1:23119/api`, its local API – never with the key).
//! The page gives only the source, the path and the query; both are checked here against the few requests
//! the feature needs (src/zotero.ts checks the same). No redirects (the key goes to its one address only),
//! no proxy for the local program, a time limit, an answer of at most 5 MB. The page gets the status, the
//! body and the headers of Zotero's limits – the key's own info without the key (Zotero repeats it) and
//! without the account's name. The page's CSP and the http plugin's scope are not widened for this.

use crate::secrets::{self, SecretError, SecretName};
use tauri_plugin_http::reqwest;

pub const WEB: &str = "https://api.zotero.org";
pub const LOCAL: &str = "http://127.0.0.1:23119/api";
/// At most this big an answer.
pub const MAX_BYTES: usize = 5 * 1024 * 1024;
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Web,
    Local,
}

/// What went wrong – a code only (the page has the texts).
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ZoteroError {
    Refused,
    NoKey,
    Offline,
    NotRunning,
    Timeout,
    TooBig,
    Unsupported,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    status: u16,
    body: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    backoff: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retry_after: Option<u64>,
}

fn is_key(s: &str) -> bool {
    s.len() == 8 && s.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}
fn is_num(s: &str, max: usize) -> bool {
    (1..=max).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
}

/// A path the feature asks for: a library's items, collections and groups (and the key's info on the web).
pub fn path_ok(source: Source, path: &str) -> bool {
    if path == "/keys/current" {
        return source == Source::Web;
    }
    let Some(rest) = path.strip_prefix('/') else { return false };
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.len() < 3 || !(parts[0] == "users" || parts[0] == "groups") || !is_num(parts[1], 12) {
        return false;
    }
    match &parts[2..] {
        ["groups"] => parts[0] == "users",
        ["items"] | ["items", "top"] | ["collections"] | ["collections", "top"] => true,
        ["items", k, "children"] | ["collections", k, "collections"] | ["collections", k, "items"] => is_key(k),
        ["collections", k, "items", "top"] => is_key(k),
        _ => false,
    }
}

/// The query: only known parameters, each once, each by its rule; at most 10.
pub fn query_ok(query: &[(String, String)]) -> bool {
    if query.len() > 10 {
        return false;
    }
    let mut seen: Vec<&str> = Vec::new();
    for (k, v) in query {
        if seen.contains(&k.as_str()) {
            return false;
        }
        seen.push(k);
        let ok = match k.as_str() {
            "format" => matches!(v.as_str(), "json" | "keys" | "versions"),
            "include" => matches!(v.as_str(), "data" | "csljson" | "data,csljson"),
            "limit" => is_num(v, 3) && v.parse::<u32>().map_or(false, |n| (1..=100).contains(&n)),
            "start" => is_num(v, 7),
            "since" => is_num(v, 15),
            "itemKey" => {
                let keys: Vec<&str> = v.split(',').collect();
                (1..=50).contains(&keys.len()) && keys.iter().all(|k| is_key(k))
            }
            "itemType" => {
                let t = v.strip_prefix('-').unwrap_or(v);
                (1..=30).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_alphabetic())
            }
            "q" => (1..=200).contains(&v.chars().count()) && !v.chars().any(|c| c.is_control()),
            "qmode" => matches!(v.as_str(), "titleCreatorYear" | "everything"),
            "sort" => matches!(v.as_str(), "title" | "dateModified" | "dateAdded" | "creator" | "date"),
            "direction" => matches!(v.as_str(), "asc" | "desc"),
            _ => false,
        };
        if !ok {
            return false;
        }
    }
    true
}

/// The key's info without the key and the account's name: `{ userID, access }` only.
pub fn key_info_only(body: &str) -> String {
    let Ok(serde_json::Value::Object(v)) = serde_json::from_str::<serde_json::Value>(body) else {
        return "{}".into();
    };
    let mut out = serde_json::Map::new();
    if let Some(id) = v.get("userID").filter(|x| x.is_number() || x.is_string()) {
        out.insert("userID".into(), id.clone());
    }
    if let Some(a) = v.get("access").filter(|x| x.is_object()) {
        out.insert("access".into(), a.clone());
    }
    serde_json::Value::Object(out).to_string()
}

/// A header of whole seconds / a count (an HTTP date or anything else = none).
pub fn header_num(v: Option<&str>) -> Option<u64> {
    let t = v?.trim();
    if is_num(t, 15) {
        t.parse().ok()
    } else {
        None
    }
}

fn client(source: Source) -> Result<reqwest::Client, ZoteroError> {
    let b = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(TIMEOUT).connect_timeout(std::time::Duration::from_secs(10));
    let b = if source == Source::Local { b.no_proxy() } else { b };
    b.build().map_err(|_| ZoteroError::Offline)
}

fn send_error(source: Source, e: &reqwest::Error) -> ZoteroError {
    if e.is_timeout() {
        ZoteroError::Timeout
    } else if source == Source::Local && e.is_connect() {
        ZoteroError::NotRunning
    } else {
        ZoteroError::Offline
    }
}

/// The request for one GET: the source's fixed address, the checked path and query, and the key's header for
/// the web only – never for the local program (whatever listens on its port gets no key).
pub fn request(client: &reqwest::Client, source: Source, path: &str, query: &[(String, String)], key: Option<&str>) -> Result<reqwest::Request, ZoteroError> {
    if !path_ok(source, path) || !query_ok(query) {
        return Err(ZoteroError::Refused);
    }
    let base = if source == Source::Web { WEB } else { LOCAL };
    let url = reqwest::Url::parse_with_params(&format!("{base}{path}"), query).map_err(|_| ZoteroError::Refused)?;
    let mut req = client.get(url).header("Zotero-API-Version", "3");
    if source == Source::Web {
        let mut value = reqwest::header::HeaderValue::from_str(key.ok_or(ZoteroError::NoKey)?).map_err(|_| ZoteroError::NoKey)?;
        value.set_sensitive(true);
        req = req.header("Zotero-API-Key", value);
    }
    req.build().map_err(|_| ZoteroError::Refused)
}

/// The body as the page gets it: the key's own info without the key and the account's name.
pub fn page_body(path: &str, text: String) -> String {
    if path == "/keys/current" {
        key_info_only(&text)
    } else {
        text
    }
}

/// One GET to Zotero (see the module's comment).
#[tauri::command]
pub async fn zotero_get<R: tauri::Runtime>(app: tauri::AppHandle<R>, source: Source, path: String, query: Vec<(String, String)>) -> Result<Reply, ZoteroError> {
    if cfg!(mobile) {
        return Err(ZoteroError::Unsupported);
    }
    if !path_ok(source, &path) || !query_ok(&query) {
        return Err(ZoteroError::Refused);
    }
    let client = client(source)?;
    let req = if source == Source::Web {
        // The key is read from the keychain only here and goes only into this request's header.
        let store = secrets::SystemStore::of_app(&app);
        let key = tauri::async_runtime::spawn_blocking(move || secrets::with_secret(&store, SecretName::Zotero, |k| k.to_owned()))
            .await
            .map_err(|_| ZoteroError::NoKey)?
            .map_err(|e| if e == SecretError::Unsupported { ZoteroError::Unsupported } else { ZoteroError::NoKey })?;
        request(&client, source, &path, &query, Some(&key))?
    } else {
        request(&client, source, &path, &query, None)?
    };
    let mut res = client.execute(req).await.map_err(|e| send_error(source, &e))?;
    if res.content_length().map_or(false, |n| n > MAX_BYTES as u64) {
        return Err(ZoteroError::TooBig);
    }
    let h = |name: &str| header_num(res.headers().get(name).and_then(|v| v.to_str().ok()));
    let (total, version, backoff, retry_after) = (h("Total-Results"), h("Last-Modified-Version"), h("Backoff"), h("Retry-After"));
    let status = res.status().as_u16();
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| send_error(source, &e))? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err(ZoteroError::TooBig);
        }
        bytes.extend_from_slice(&chunk);
    }
    let body = page_body(&path, String::from_utf8_lossy(&bytes).into_owned());
    Ok(Reply { status, body, total, version, backoff, retry_after })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(k, v)| ((*k).into(), (*v).into())).collect()
    }

    #[test]
    fn paths() {
        for p in [
            "/users/12345/items",
            "/users/0/items/top",
            "/groups/987/items/ABCD2345/children",
            "/users/1/collections",
            "/users/1/collections/top",
            "/groups/2/collections/ABCD2345/collections",
            "/groups/2/collections/ABCD2345/items",
            "/users/1/collections/ABCD2345/items/top",
            "/users/1/groups",
        ] {
            assert!(path_ok(Source::Web, p), "{p}");
            assert!(path_ok(Source::Local, p), "{p}");
        }
        assert!(path_ok(Source::Web, "/keys/current"));
        assert!(!path_ok(Source::Local, "/keys/current"));
        for p in [
            "",
            "/",
            "users/1/items",
            "/users/1/items/",
            "/users/x/items",
            "/users/1234567890123/items",
            "/groups/1/groups",
            "/users/1/items/abcd2345/children",
            "/users/1/items/ABCD234/children",
            "/users/1/items/ABCD2345",
            "/users/1/items/ABCD2345/file",
            "/users/1/searches",
            "/users/1/../keys/current",
            "/users/1/items?x=1",
            "/users/1/items#a",
            "//evil.example/users/1/items",
            "/users/1/collections/ABCD2345/items/top/x",
            "/keys/abc",
            "/users/1/collections/abcd2345/items/top",
            "/users/1/collections/ABCD234/items/top",
            "/users/1/collections/abcd2345/collections",
            "/users/1/collections/abcd2345/items",
        ] {
            assert!(!path_ok(Source::Web, p), "{p}");
        }
    }

    #[test]
    fn queries() {
        assert!(query_ok(&q(&[("format", "json"), ("include", "data,csljson"), ("limit", "100"), ("start", "200"), ("q", "Čapek & spol.")])));
        assert!(query_ok(&q(&[("itemKey", "ABCD2345,EFGH6789"), ("itemType", "-attachment"), ("sort", "title"), ("direction", "asc")])));
        assert!(query_ok(&[]));
        for bad in [
            q(&[("format", "atom")]),
            q(&[("limit", "101")]),
            q(&[("limit", "0")]),
            q(&[("start", "-1")]),
            q(&[("itemKey", "abcd2345")]),
            q(&[("itemKey", "")]),
            q(&[("q", "a\nb")]),
            q(&[("q", "")]),
            q(&[("key", "AbCdEfGhIjKlMnOpQrStUv12")]),
            q(&[("format", "json"), ("format", "keys")]),
            q(&[("include", "bib")]),
            q(&[("itemType", "a b")]),
            q(&[("since", "x")]),
            q(&[("qmode", "all")]),
            q(&[("sort", "random")]),
            q(&[("direction", "up")]),
            q(&[("q", "a\u{7f}b")]),
            q(&[("q", "a\u{85}b")]),
        ] {
            assert!(!query_ok(&bad), "{bad:?}");
        }
        let fifty = vec!["ABCD2345"; 50].join(",");
        assert!(query_ok(&q(&[("itemKey", fifty.as_str())])));
        let fifty_one = vec!["ABCD2345"; 51].join(",");
        assert!(!query_ok(&q(&[("itemKey", fifty_one.as_str())])));
        let eleven: Vec<(String, String)> = (0..11).map(|i| (format!("k{i}"), "x".into())).collect();
        assert!(!query_ok(&eleven));
    }

    #[test]
    fn the_key_never_comes_back() {
        let body = r#"{"key":"AbCdEfGhIjKlMnOpQrStUv12","userID":12345,"username":"someone","displayName":"Some One","access":{"user":{"library":true,"write":false}}}"#;
        let out = key_info_only(body);
        assert!(!out.contains("AbCdEfGhIjKlMnOpQrStUv12"));
        assert!(!out.contains("someone"));
        assert!(!out.contains("Some One"));
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["userID"], 12345);
        assert_eq!(v["access"]["user"]["library"], true);
        assert_eq!(key_info_only("not json"), "{}");
        assert_eq!(key_info_only("[1,2]"), "{}");
    }

    #[test]
    fn headers() {
        assert_eq!(header_num(Some("120")), Some(120));
        assert_eq!(header_num(Some(" 5 ")), Some(5));
        assert_eq!(header_num(Some("Wed, 21 Oct 2015 07:28:00 GMT")), None);
        assert_eq!(header_num(Some("-1")), None);
        assert_eq!(header_num(None), None);
    }

    #[test]
    fn the_addresses_are_fixed() {
        assert_eq!(WEB, "https://api.zotero.org");
        assert_eq!(LOCAL, "http://127.0.0.1:23119/api");
        let url = reqwest::Url::parse_with_params(&format!("{WEB}/users/1/items"), &q(&[("q", "a&b=c#d")])).unwrap();
        assert_eq!(url.host_str(), Some("api.zotero.org"));
        assert_eq!(url.path(), "/users/1/items");
        assert_eq!(url.fragment(), None);
    }

    #[test]
    fn errors_are_codes() {
        assert_eq!(serde_json::to_string(&ZoteroError::NotRunning).unwrap(), "\"not-running\"");
        assert_eq!(serde_json::to_string(&ZoteroError::NoKey).unwrap(), "\"no-key\"");
        assert_eq!(serde_json::to_string(&ZoteroError::TooBig).unwrap(), "\"too-big\"");
    }

    const FAKE: &str = "FAKEFAKEFAKEFAKEFAKE0000";

    #[test]
    fn the_local_program_never_gets_the_key() {
        let c = client(Source::Local).unwrap();
        let r = request(&c, Source::Local, "/users/0/items/top", &q(&[("limit", "1")]), Some(FAKE)).unwrap();
        assert_eq!(r.url().host_str(), Some("127.0.0.1"));
        assert_eq!(r.url().port(), Some(23119));
        assert_eq!(r.url().path(), "/api/users/0/items/top");
        assert!(r.headers().get("Zotero-API-Key").is_none());
        assert!(!format!("{:?}", r.headers()).contains(FAKE));
        assert!(!r.url().as_str().contains(FAKE));
    }

    #[test]
    fn the_web_gets_the_key_in_a_sensitive_header_only() {
        let c = client(Source::Web).unwrap();
        let r = request(&c, Source::Web, "/users/1/items", &q(&[("q", "x")]), Some(FAKE)).unwrap();
        assert_eq!(r.url().host_str(), Some("api.zotero.org"));
        assert_eq!(r.url().scheme(), "https");
        let h = r.headers().get("Zotero-API-Key").unwrap();
        assert!(h.is_sensitive());
        assert_eq!(h.to_str().unwrap(), FAKE);
        assert!(!r.url().as_str().contains(FAKE));
        assert_eq!(request(&c, Source::Web, "/users/1/items", &[], None).unwrap_err(), ZoteroError::NoKey);
        assert_eq!(request(&c, Source::Web, "/users/1/items/ABCD2345/file", &[], Some(FAKE)).unwrap_err(), ZoteroError::Refused);
        assert_eq!(request(&c, Source::Local, "/keys/current", &[], None).unwrap_err(), ZoteroError::Refused);
        assert_eq!(request(&c, Source::Web, "/users/1/items", &q(&[("key", FAKE)]), Some(FAKE)).unwrap_err(), ZoteroError::Refused);
    }

    #[test]
    fn the_page_never_gets_the_key_back() {
        let body = format!(r#"{{"key":"{FAKE}","userID":1,"username":"x","access":{{}}}}"#);
        assert!(!page_body("/keys/current", body.clone()).contains(FAKE));
        assert_eq!(page_body("/users/1/items", "[]".into()), "[]");
    }
}
