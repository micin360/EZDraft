//! Secrets of the user in the system keychain (#285, D-193): Windows Credential Manager through the `keyring`
//! crate. One store for every feature that needs a key – the Zotero key now, the machine translation's (#360)
//! later. The page gets three narrow commands only: put a secret in (`secret_set`), take it out
//! (`secret_delete`) and ask whether there is one (`secret_has`). There is no command that reads it: a
//! feature uses it inside this crate (`with_secret`) in its own command with its one fixed address
//! (`zotero_get`) and gives the page only the result.
//!
//! A secret's value is never logged, never part of an error (`SecretError` is a code without text), never
//! written anywhere but the keychain. Calls into the keychain go one at a time (the Windows store does not
//! keep concurrent calls in order).
//!
//! The keychain's service is the running app's identifier (its Tauri config): the app keeps its secrets under
//! `org.aidraft.app`, a test build with another identifier (`org.aidraft.app.test`, D-195) under its own – the
//! two never share a key.

use std::sync::Mutex;

/// The fixed list of secrets; each has its shape and is used by its own feature only.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretName {
    /// A Zotero Web API key (read-only, checked by the page with Zotero – D-193).
    Zotero,
    /// The machine translation's key (#360) – its command for using it comes with that feature.
    Translate,
}

impl SecretName {
    /// The keychain's account of the secret.
    pub fn account(self) -> &'static str {
        match self {
            SecretName::Zotero => "zotero",
            SecretName::Translate => "translate",
        }
    }

    /// The secret's shape: Zotero's keys are 24 letters and digits; others printable ASCII, 8–200 characters.
    pub fn valid(self, value: &str) -> bool {
        match self {
            SecretName::Zotero => value.len() == 24 && value.bytes().all(|b| b.is_ascii_alphanumeric()),
            SecretName::Translate => (8..=200).contains(&value.len()) && value.bytes().all(|b| (0x21..=0x7e).contains(&b)),
        }
    }
}

/// What can go wrong – a code only (serialised as `invalid`, `missing` …), never the value or a message of
/// the keychain (it could name it).
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretError {
    Invalid,
    Missing,
    Unavailable,
    /// No keychain on this system (only Windows is supported now).
    #[cfg_attr(windows, allow(dead_code))]
    Unsupported,
}

/// A keychain (the system's, or one in memory in the tests).
pub trait Store: Send + Sync {
    fn set(&self, account: &str, value: &str) -> Result<(), SecretError>;
    fn get(&self, account: &str) -> Result<String, SecretError>;
    fn delete(&self, account: &str) -> Result<(), SecretError>;
}

/// The system keychain: Windows Credential Manager (a generic credential per secret) under the app's service.
pub struct SystemStore {
    #[cfg_attr(not(windows), allow(dead_code))]
    service: String,
}

impl SystemStore {
    /// The store of an app with this identifier (its keychain service).
    pub fn for_identifier(identifier: &str) -> Self {
        SystemStore { service: identifier.to_owned() }
    }
    /// The store of the running app: its identifier from its Tauri config.
    pub fn of_app<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Self {
        Self::for_identifier(&app.config().identifier)
    }
    /// The keychain's service the secrets are kept under.
    pub fn service(&self) -> &str {
        &self.service
    }
}

#[cfg(windows)]
impl SystemStore {
    fn entry(&self, account: &str) -> Result<keyring::Entry, SecretError> {
        if self.service.is_empty() {
            return Err(SecretError::Unavailable);
        }
        keyring::Entry::new(&self.service, account).map_err(|_| SecretError::Unavailable)
    }
}

#[cfg(windows)]
impl Store for SystemStore {
    fn set(&self, account: &str, value: &str) -> Result<(), SecretError> {
        self.entry(account)?.set_password(value).map_err(|_| SecretError::Unavailable)
    }
    fn get(&self, account: &str) -> Result<String, SecretError> {
        match self.entry(account)?.get_password() {
            Ok(v) => Ok(v),
            Err(keyring::Error::NoEntry) => Err(SecretError::Missing),
            Err(_) => Err(SecretError::Unavailable),
        }
    }
    fn delete(&self, account: &str) -> Result<(), SecretError> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(SecretError::Unavailable),
        }
    }
}

/// Elsewhere (only Windows is supported now): no keychain – nothing is stored.
#[cfg(not(windows))]
impl Store for SystemStore {
    fn set(&self, _account: &str, _value: &str) -> Result<(), SecretError> {
        Err(SecretError::Unsupported)
    }
    fn get(&self, _account: &str) -> Result<String, SecretError> {
        Err(SecretError::Unsupported)
    }
    fn delete(&self, _account: &str) -> Result<(), SecretError> {
        Err(SecretError::Unsupported)
    }
}

/// One call into the keychain at a time.
static LOCK: Mutex<()> = Mutex::new(());

fn locked<T>(f: impl FnOnce() -> Result<T, SecretError>) -> Result<T, SecretError> {
    let _g = LOCK.lock().map_err(|_| SecretError::Unavailable)?;
    f()
}

pub fn set_in(store: &dyn Store, name: SecretName, value: &str) -> Result<(), SecretError> {
    if !name.valid(value) {
        return Err(SecretError::Invalid);
    }
    locked(|| store.set(name.account(), value))
}

pub fn delete_in(store: &dyn Store, name: SecretName) -> Result<(), SecretError> {
    locked(|| store.delete(name.account()))
}

pub fn has_in(store: &dyn Store, name: SecretName) -> Result<bool, SecretError> {
    match locked(|| store.get(name.account())) {
        Ok(v) => Ok(name.valid(&v)),
        Err(SecretError::Missing) => Ok(false),
        Err(e) => Err(e),
    }
}

/// Gives the secret to `f` (this crate's own use – never to the page). A stored value of a wrong shape
/// counts as none.
pub fn with_secret_in<T>(store: &dyn Store, name: SecretName, f: impl FnOnce(&str) -> T) -> Result<T, SecretError> {
    let v = locked(|| store.get(name.account()))?;
    if !name.valid(&v) {
        return Err(SecretError::Missing);
    }
    Ok(f(&v))
}

pub(crate) fn with_secret<T>(store: &SystemStore, name: SecretName, f: impl FnOnce(&str) -> T) -> Result<T, SecretError> {
    with_secret_in(store, name, f)
}

// ------------------------------------------------------------------ the page's commands (blocking work off the main thread)

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, SecretError> + Send + 'static) -> Result<T, SecretError> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| SecretError::Unavailable)?
}

/// Puts a secret into the keychain (replaces the one there).
#[tauri::command]
pub async fn secret_set<R: tauri::Runtime>(app: tauri::AppHandle<R>, name: SecretName, value: String) -> Result<(), SecretError> {
    let store = SystemStore::of_app(&app);
    blocking(move || set_in(&store, name, &value)).await
}

/// Takes a secret out of the keychain (none there = done).
#[tauri::command]
pub async fn secret_delete<R: tauri::Runtime>(app: tauri::AppHandle<R>, name: SecretName) -> Result<(), SecretError> {
    let store = SystemStore::of_app(&app);
    blocking(move || delete_in(&store, name)).await
}

/// Whether the keychain has the secret – never its value.
#[tauri::command]
pub async fn secret_has<R: tauri::Runtime>(app: tauri::AppHandle<R>, name: SecretName) -> Result<bool, SecretError> {
    let store = SystemStore::of_app(&app);
    blocking(move || has_in(&store, name)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[derive(Default)]
    struct Mem(Mutex<HashMap<String, String>>);
    impl Store for Mem {
        fn set(&self, account: &str, value: &str) -> Result<(), SecretError> {
            self.0.lock().unwrap().insert(account.into(), value.into());
            Ok(())
        }
        fn get(&self, account: &str) -> Result<String, SecretError> {
            self.0.lock().unwrap().get(account).cloned().ok_or(SecretError::Missing)
        }
        fn delete(&self, account: &str) -> Result<(), SecretError> {
            self.0.lock().unwrap().remove(account);
            Ok(())
        }
    }

    // A made-up key of the right shape (never a real one).
    const FAKE: &str = "AbCdEfGhIjKlMnOpQrStUv12";

    #[test]
    fn shapes() {
        assert!(SecretName::Zotero.valid(FAKE));
        for bad in ["", "short", "AbCdEfGhIjKlMnOpQrStUv1", "AbCdEfGhIjKlMnOpQrStUv123", "AbCdEfGhIjKlMnOpQrStU-12", "AbCdEfGhIjKlMnOpQrStUv1ž"] {
            assert!(!SecretName::Zotero.valid(bad), "{bad}");
        }
        assert!(SecretName::Translate.valid("abc-123:XYZ"));
        assert!(!SecretName::Translate.valid("with space 123"));
        assert!(!SecretName::Translate.valid("1234567"));
        assert!(!SecretName::Translate.valid(&"x".repeat(201)));
    }

    #[test]
    fn set_has_use_delete() {
        let m = Mem::default();
        assert_eq!(has_in(&m, SecretName::Zotero), Ok(false));
        assert_eq!(set_in(&m, SecretName::Zotero, "bad key"), Err(SecretError::Invalid));
        assert_eq!(has_in(&m, SecretName::Zotero), Ok(false));
        set_in(&m, SecretName::Zotero, FAKE).unwrap();
        assert_eq!(has_in(&m, SecretName::Zotero), Ok(true));
        assert_eq!(has_in(&m, SecretName::Translate), Ok(false));
        assert_eq!(with_secret_in(&m, SecretName::Zotero, |v| v.len()), Ok(24));
        assert_eq!(with_secret_in(&m, SecretName::Translate, |v| v.len()), Err(SecretError::Missing));
        delete_in(&m, SecretName::Zotero).unwrap();
        assert_eq!(has_in(&m, SecretName::Zotero), Ok(false));
        assert_eq!(delete_in(&m, SecretName::Zotero), Ok(()));
    }

    #[test]
    fn a_wrong_value_in_the_keychain_counts_as_none() {
        let m = Mem::default();
        m.set("zotero", "not a key").unwrap();
        assert_eq!(has_in(&m, SecretName::Zotero), Ok(false));
        assert_eq!(with_secret_in(&m, SecretName::Zotero, |_| ()), Err(SecretError::Missing));
    }

    #[test]
    fn errors_carry_no_value() {
        // The page sees only these codes.
        let all = [SecretError::Invalid, SecretError::Missing, SecretError::Unavailable, SecretError::Unsupported];
        let json: Vec<String> = all.iter().map(|e| serde_json::to_string(e).unwrap()).collect();
        assert_eq!(json, ["\"invalid\"", "\"missing\"", "\"unavailable\"", "\"unsupported\""]);
        assert!(!format!("{:?}", all).contains(FAKE));
    }

    #[test]
    fn names_from_the_page() {
        assert_eq!(serde_json::from_str::<SecretName>("\"zotero\"").unwrap(), SecretName::Zotero);
        assert_eq!(serde_json::from_str::<SecretName>("\"translate\"").unwrap(), SecretName::Translate);
        assert!(serde_json::from_str::<SecretName>("\"google\"").is_err());
    }

    #[test]
    fn the_service_is_the_app_identifier() {
        // The app keeps its secrets under its own identifier; a test build (another identifier) under its own.
        assert_eq!(SystemStore::for_identifier("org.aidraft.app").service(), "org.aidraft.app");
        assert_eq!(SystemStore::for_identifier("org.aidraft.app.test").service(), "org.aidraft.app.test");
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"], "org.aidraft.app", "the installed app's secrets stay where they are");
    }
}
