//! Where refresh tokens (and the AI assistant's keys) are kept: encrypted
//! (XChaCha20-Poly1305) in files of the app's data folder, with the key in
//! the OS keychain (on Android: wrapped by the Android Keystore). Keychains
//! limit an entry's size (Windows: 2560 bytes), so only the key goes there,
//! and all vault files share it. Without a keychain, nothing is written:
//! accounts stay signed in until the app quits. A keychain that's locked, or
//! not running yet, when the app starts can be asked again
//! ([`vault_unlock`]): the vaults then read their files and keep what was
//! added meanwhile.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand::RngCore;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::oauth::providers::{Client, Provider};

/// An account as kept between starts.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredAccount {
    pub provider: Provider,
    pub client: Client,
    pub refresh_token: String,
    /// The scopes granted.
    pub scopes: Vec<String>,
    pub email: String,
    #[serde(default)]
    pub tenant: Option<String>,
}

/// Why the key can't be had.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyError {
    /// The keychain is locked, or the user refused access: asking again may
    /// open its dialog.
    Locked,
    /// There's no keychain, or it isn't running (yet).
    Unavailable,
}

/// Where the key is kept.
pub trait KeyStore: Send + Sync {
    /// The key, if there is one yet.
    fn load(&self) -> Result<Option<Vec<u8>>, KeyError>;
    fn save(&self, key: &[u8]) -> Result<(), KeyError>;
}

/// A key that's already known (the background check gets it from Kotlin).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub struct FixedKey(pub Vec<u8>);

impl KeyStore for FixedKey {
    fn load(&self) -> Result<Option<Vec<u8>>, KeyError> {
        Ok(Some(self.0.clone()))
    }

    fn save(&self, _key: &[u8]) -> Result<(), KeyError> {
        Err(KeyError::Unavailable)
    }
}

/// The OS keychain (Secret Service, Keychain, Credential Manager).
#[cfg(desktop)]
pub struct OsKeyStore {
    pub service: String,
}

#[cfg(desktop)]
impl OsKeyStore {
    /// Does `work` with the key's entry in the keychain. (`keyring` starts
    /// its store once and remembers a failure for good; on Linux a Secret
    /// Service that came up later is reached through a store of our own.)
    fn with_entry<T>(
        &self,
        work: impl Fn(&dyn SecretEntry) -> keyring::Result<T>,
    ) -> keyring::Result<T> {
        match keyring::Entry::new(&self.service, KEY_ENTRY) {
            Ok(entry) => work(&entry),
            #[cfg(target_os = "linux")]
            Err(keyring::Error::NoDefaultStore) => {
                if keyring_core::get_default_store().is_none() {
                    keyring_core::set_default_store(
                        zbus_secret_service_keyring_store::Store::new()?
                    );
                }
                work(&keyring_core::Entry::new(&self.service, KEY_ENTRY)?)
            }
            Err(error) => Err(error),
        }
    }
}

/// The key's name in the keychain.
#[cfg(desktop)]
const KEY_ENTRY: &str = "vault-key";

/// What's needed of a keychain entry (`keyring` wraps `keyring-core`'s).
#[cfg(desktop)]
trait SecretEntry {
    fn secret(&self) -> keyring::Result<Vec<u8>>;
    fn keep(&self, secret: &[u8]) -> keyring::Result<()>;
}

#[cfg(desktop)]
impl SecretEntry for keyring::Entry {
    fn secret(&self) -> keyring::Result<Vec<u8>> {
        self.get_secret()
    }
    fn keep(&self, secret: &[u8]) -> keyring::Result<()> {
        self.set_secret(secret)
    }
}

#[cfg(target_os = "linux")]
impl SecretEntry for keyring_core::Entry {
    fn secret(&self) -> keyring::Result<Vec<u8>> {
        self.get_secret()
    }
    fn keep(&self, secret: &[u8]) -> keyring::Result<()> {
        self.set_secret(secret)
    }
}

/// What a keychain's failure means. Only Linux's says whether it's locked;
/// elsewhere asking again may always open a dialog (macOS).
#[cfg(desktop)]
fn key_error(error: &keyring::Error) -> KeyError {
    if cfg!(target_os = "linux") && !matches!(error, keyring::Error::NoStorageAccess(_)) {
        KeyError::Unavailable
    } else {
        KeyError::Locked
    }
}

#[cfg(desktop)]
impl KeyStore for OsKeyStore {
    fn load(&self) -> Result<Option<Vec<u8>>, KeyError> {
        match self.with_entry(|entry| entry.secret()) {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(key_error(&error)),
        }
    }

    fn save(&self, key: &[u8]) -> Result<(), KeyError> {
        self.with_entry(|entry| entry.keep(key))
            .map_err(|error| key_error(&error))
    }
}

/// One key for several vault files: loaded, or made and saved, once on
/// first use, so two files never end up with different keys. A failure is
/// remembered too (the keychain may ask the user each time) until
/// [`SharedKey::retry`].
pub struct SharedKey {
    keys: Box<dyn KeyStore>,
    key: Mutex<Option<Result<Vec<u8>, KeyError>>>,
}

impl SharedKey {
    pub fn new(keys: Box<dyn KeyStore>) -> Self {
        Self {
            keys,
            key: Mutex::new(None),
        }
    }

    /// The key; asks the keychain again if it couldn't be had before.
    pub fn retry(&self) -> Result<Vec<u8>, KeyError> {
        let mut key = self.key.lock().expect("key lock");
        if let Some(Ok(key)) = key.as_ref() {
            return Ok(key.clone());
        }
        key.insert(vault_key(self.keys.as_ref())).clone()
    }

    /// Why the key couldn't be had, if it was asked for.
    pub fn failure(&self) -> Option<KeyError> {
        match self.key.lock().expect("key lock").as_ref() {
            Some(Err(error)) => Some(*error),
            _ => None,
        }
    }
}

impl KeyStore for SharedKey {
    fn load(&self) -> Result<Option<Vec<u8>>, KeyError> {
        self.key
            .lock()
            .expect("key lock")
            .get_or_insert_with(|| vault_key(self.keys.as_ref()))
            .clone()
            .map(Some)
    }

    fn save(&self, _key: &[u8]) -> Result<(), KeyError> {
        // Never asked: `load` always has a key, or fails.
        Err(KeyError::Unavailable)
    }
}

/// The key in `keys`, or a new one saved there.
fn vault_key(keys: &dyn KeyStore) -> Result<Vec<u8>, KeyError> {
    match keys.load()? {
        Some(key) if key.len() == 32 => Ok(key),
        _ => {
            let mut key = vec![0u8; 32];
            rand::rng().fill_bytes(&mut key);
            keys.save(&key).map(|()| key)
        }
    }
}

const MAGIC: &[u8; 4] = b"A0V1";
const NONCE: usize = 24;

/// The accounts, by key (`gmail:<email>`, `microsoft:<email>`).
pub type Accounts = BTreeMap<String, StoredAccount>;

/// What a vault file can hold: its entries, by key.
pub trait Entry: Clone + Serialize + DeserializeOwned + Send {}

impl<T: Clone + Serialize + DeserializeOwned + Send> Entry for T {}

/// A vault file's entries, by key (accounts: `StoredAccount`s).
pub struct Vault<T = StoredAccount> {
    path: PathBuf,
    state: Mutex<State<T>>,
}

struct State<T> {
    /// `None` without a keychain: nothing is written.
    key: Option<Vec<u8>>,
    entries: BTreeMap<String, T>,
    /// Entries removed while the file couldn't be read: they mustn't come
    /// back from it.
    removed: BTreeSet<String>,
}

/// A vault opened on first use: on Android its key comes from the Kotlin
/// side, which can only be asked once the app runs.
pub struct LazyVault<T = StoredAccount> {
    path: PathBuf,
    keys: Arc<dyn KeyStore>,
    vault: OnceLock<Vault<T>>,
}

impl<T: Entry> LazyVault<T> {
    pub fn new(path: PathBuf, keys: Arc<dyn KeyStore>) -> Self {
        Self {
            path,
            keys,
            vault: OnceLock::new(),
        }
    }

    /// The vault, opened now if it isn't yet. (On Android: not from the
    /// main thread, which the Kotlin side answers on.)
    pub fn get(&self) -> &Vault<T> {
        self.vault
            .get_or_init(|| Vault::open(self.path.clone(), self.keys.as_ref()))
    }
}

/// A vault of any kind, as far as unlocking goes.
trait Lockable {
    fn locked(&self) -> bool;
    fn unlock(&self, key: &[u8]);
}

impl<T: Entry> Lockable for LazyVault<T> {
    fn locked(&self) -> bool {
        self.get().locked()
    }

    fn unlock(&self, key: &[u8]) {
        self.get().unlock(key);
    }
}

impl<T: Entry> Vault<T> {
    /// Opens the vault at `path` with the key from `keys` (making one if
    /// there's none). A file that can't be read is started over.
    pub fn open(path: PathBuf, keys: &dyn KeyStore) -> Self {
        let key = vault_key(keys).ok();
        let entries = key
            .as_deref()
            .and_then(|key| read(&path, key))
            .unwrap_or_default();
        Self {
            path,
            state: Mutex::new(State {
                key,
                entries,
                removed: BTreeSet::new(),
            }),
        }
    }

    fn state(&self) -> MutexGuard<'_, State<T>> {
        self.state.lock().expect("vault lock")
    }

    /// True if entries are kept between starts.
    pub fn persistent(&self) -> bool {
        self.state().key.is_some()
    }

    /// True if there are entries from earlier starts that can't be read,
    /// because the key can't be had.
    pub fn locked(&self) -> bool {
        self.state().key.is_none() && self.path.exists()
    }

    /// Reads the file with `key`, now that it can be had. What was added,
    /// changed or removed meanwhile counts, and is written.
    pub fn unlock(&self, key: &[u8]) {
        let mut state = self.state();
        if state.key.is_some() {
            return;
        }
        let mut entries: BTreeMap<String, T> = read(&self.path, key).unwrap_or_default();
        let changed = !state.entries.is_empty() || !state.removed.is_empty();
        for key in std::mem::take(&mut state.removed) {
            entries.remove(&key);
        }
        entries.append(&mut state.entries);
        state.entries = entries;
        state.key = Some(key.to_vec());
        if changed {
            self.write(&state);
        }
    }

    pub fn get(&self, key: &str) -> Option<T> {
        self.state().entries.get(key).cloned()
    }

    pub fn all(&self) -> BTreeMap<String, T> {
        self.state().entries.clone()
    }

    pub fn put(&self, key: &str, entry: T) {
        let mut state = self.state();
        state.entries.insert(key.to_string(), entry);
        self.write(&state);
    }

    /// Changes an entry if it's still there, and returns it. For whatever
    /// takes a while (a login being renewed): the account may have been
    /// signed out meanwhile, and must not come back. `change` runs while
    /// the vault is locked, so it must not use it.
    pub fn update(&self, key: &str, change: impl FnOnce(&mut T)) -> Option<T> {
        let mut state = self.state();
        let entry = state.entries.get_mut(key)?;
        change(entry);
        let changed = entry.clone();
        self.write(&state);
        Some(changed)
    }

    pub fn remove(&self, key: &str) -> Option<T> {
        let mut state = self.state();
        let removed = state.entries.remove(key);
        if state.key.is_none() {
            state.removed.insert(key.to_string());
        }
        self.write(&state);
        removed
    }

    fn write(&self, state: &State<T>) {
        let Some(key) = &state.key else { return };
        let _ = write(&self.path, key, &state.entries);
    }
}

/// What's in the file at `path`, if `key` opens it.
pub(crate) fn read<T: DeserializeOwned>(path: &Path, key: &[u8]) -> Option<T> {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| decrypt(key, &bytes))
}

/// Writes `content` to the file at `path`, encrypted with `key`: a sibling
/// first that's then renamed, so a crash never leaves half a file.
pub(crate) fn write<T: Serialize>(path: &Path, key: &[u8], content: &T) -> std::io::Result<()> {
    let bytes = encrypt(key, content);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, bytes)?;
    restrict(&temporary);
    std::fs::rename(&temporary, path)
}

/// Whether what earlier starts kept can be read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultState {
    /// The keychain can't be read, so neither can the sign-ins kept.
    pub locked: bool,
    /// The keychain isn't running (yet): asking again opens no dialog.
    pub waiting: bool,
}

fn vault_state_of(keys: &SharedKey, vaults: &[&dyn Lockable]) -> VaultState {
    let locked = vaults.iter().any(|vault| vault.locked());
    VaultState {
        locked,
        waiting: locked && keys.failure() == Some(KeyError::Unavailable),
    }
}

/// Asks the keychain again and opens the vaults if it answers. `quiet`:
/// only if it wasn't running before, so its dialog doesn't come back after
/// the user closed it.
fn unlock_all(keys: &SharedKey, vaults: &[&dyn Lockable], quiet: bool) -> VaultState {
    let state = vault_state_of(keys, vaults);
    if !state.locked || (quiet && !state.waiting) {
        return state;
    }
    if let Ok(key) = keys.retry() {
        for vault in vaults {
            vault.unlock(&key);
        }
    }
    vault_state_of(keys, vaults)
}

/// Runs `work` with the app's four vaults, away from the async threads (the
/// keychain may wait for the user).
async fn with_vaults(
    app: AppHandle,
    work: impl FnOnce(&SharedKey, &[&dyn Lockable]) -> VaultState + Send + 'static,
) -> Result<VaultState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        work(
            &app.state::<Arc<SharedKey>>(),
            &[
                app.state::<crate::oauth::Auth>().lazy_vault(),
                app.state::<crate::imap::Imap>().lazy_vault(),
                app.state::<crate::caldav::Caldav>().lazy_vault(),
                app.state::<crate::ai::Ai>().lazy_vault(),
            ],
        )
    })
    .await
    .map_err(|e| e.to_string())
}

/// Whether the sign-ins of earlier starts can be read.
#[tauri::command]
pub async fn vault_state(app: AppHandle) -> Result<VaultState, String> {
    with_vaults(app, vault_state_of).await
}

/// Asks the keychain again. Once nothing is locked any more, the UI starts
/// over with the accounts.
#[tauri::command]
pub async fn vault_unlock(app: AppHandle, quiet: bool) -> Result<VaultState, String> {
    let before = vault_state(app.clone()).await?;
    let after = with_vaults(app.clone(), move |keys, vaults| {
        unlock_all(keys, vaults, quiet)
    })
    .await?;
    // The IMAP accounts' Inboxes weren't watched yet.
    #[cfg(desktop)]
    if before.locked && !after.locked {
        crate::imap::watch_inboxes(&app);
    }
    #[cfg(not(desktop))]
    let _ = before;
    Ok(after)
}

#[cfg(unix)]
fn restrict(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn restrict(_path: &std::path::Path) {}

/// `content` as a vault file's bytes.
fn encrypt<T: Serialize>(key: &[u8], content: &T) -> Vec<u8> {
    let cipher = XChaCha20Poly1305::new_from_slice(key).expect("32-byte key");
    let mut nonce = [0u8; NONCE];
    rand::rng().fill_bytes(&mut nonce);
    let plain = serde_json::to_vec(content).expect("content serializes");
    let sealed = cipher
        .encrypt(XNonce::from_slice(&nonce), plain.as_slice())
        .expect("encryption works");
    [MAGIC.as_slice(), &nonce, &sealed].concat()
}

fn decrypt<T: DeserializeOwned>(key: &[u8], bytes: &[u8]) -> Option<T> {
    let rest = bytes.strip_prefix(MAGIC.as_slice())?;
    if rest.len() < NONCE {
        return None;
    }
    let (nonce, sealed) = rest.split_at(NONCE);
    let cipher = XChaCha20Poly1305::new_from_slice(key).ok()?;
    let plain = cipher.decrypt(XNonce::from_slice(nonce), sealed).ok()?;
    serde_json::from_slice(&plain).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A keychain in memory (`None`: there's no keychain).
    struct MemoryKeys(Mutex<Option<Option<Vec<u8>>>>);

    impl KeyStore for MemoryKeys {
        fn load(&self) -> Result<Option<Vec<u8>>, KeyError> {
            self.0.lock().unwrap().clone().ok_or(KeyError::Unavailable)
        }
        fn save(&self, key: &[u8]) -> Result<(), KeyError> {
            let mut slot = self.0.lock().unwrap();
            match &mut *slot {
                Some(stored) => {
                    *stored = Some(key.to_vec());
                    Ok(())
                }
                None => Err(KeyError::Unavailable),
            }
        }
    }

    fn account() -> StoredAccount {
        StoredAccount {
            provider: Provider::Microsoft,
            client: Client {
                id: "client".into(),
                secret: None,
            },
            refresh_token: "r".repeat(3000),
            scopes: vec!["Mail.ReadWrite".into()],
            email: "max@contoso.com".into(),
            tenant: Some("t".into()),
        }
    }

    fn temp_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("action0-vault-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir.join("accounts.vault")
    }

    #[test]
    fn keeps_accounts_encrypted_between_starts() {
        let path = temp_path("roundtrip");
        let keys = MemoryKeys(Mutex::new(Some(None)));
        let vault: Vault = Vault::open(path.clone(), &keys);
        assert!(vault.persistent());
        vault.put("microsoft:max@contoso.com", account());

        let bytes = std::fs::read(&path).unwrap();
        assert!(bytes.starts_with(MAGIC));
        assert!(!String::from_utf8_lossy(&bytes).contains("rrrr"));

        let again: Vault = Vault::open(path.clone(), &keys);
        assert_eq!(again.get("microsoft:max@contoso.com"), Some(account()));
        again.remove("microsoft:max@contoso.com");
        assert!(Vault::<StoredAccount>::open(path, &keys).all().is_empty());
    }

    #[test]
    fn changes_only_what_is_still_there() {
        let path = temp_path("update");
        let keys = MemoryKeys(Mutex::new(Some(None)));
        let vault: Vault<String> = Vault::open(path.clone(), &keys);
        vault.put("a", "old".into());
        assert_eq!(
            vault.update("a", |value| value.push_str("er")),
            Some("older".into())
        );
        vault.remove("a");
        assert_eq!(vault.update("a", |value| value.push('!')), None);
        assert!(Vault::<String>::open(path, &keys).all().is_empty());
    }

    #[test]
    fn writes_nothing_without_a_keychain() {
        let path = temp_path("nokeychain");
        let vault: Vault = Vault::open(path.clone(), &MemoryKeys(Mutex::new(None)));
        assert!(!vault.persistent());
        vault.put("gmail:a@b.c", account());
        assert_eq!(vault.get("gmail:a@b.c"), Some(account()));
        assert!(!path.exists());
    }

    #[test]
    fn starts_over_with_another_key() {
        let path = temp_path("otherkey");
        let vault: Vault = Vault::open(path.clone(), &MemoryKeys(Mutex::new(Some(None))));
        vault.put("gmail:a@b.c", account());
        let other: Vault = Vault::open(path, &MemoryKeys(Mutex::new(Some(None))));
        assert!(other.all().is_empty());
    }

    /// Counts how often the keychain is asked.
    struct CountingKeys {
        keys: MemoryKeys,
        loads: std::sync::atomic::AtomicUsize,
        saves: std::sync::atomic::AtomicUsize,
    }

    impl KeyStore for Arc<CountingKeys> {
        fn load(&self) -> Result<Option<Vec<u8>>, KeyError> {
            self.loads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            self.keys.load()
        }
        fn save(&self, key: &[u8]) -> Result<(), KeyError> {
            self.saves.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            self.keys.save(key)
        }
    }

    #[test]
    fn two_files_share_one_key() {
        use std::sync::atomic::Ordering;
        let accounts_path = temp_path("shared");
        let other_path = accounts_path.with_file_name("ai.vault");
        let counting = Arc::new(CountingKeys {
            keys: MemoryKeys(Mutex::new(Some(None))),
            loads: Default::default(),
            saves: Default::default(),
        });
        let shared: Arc<dyn KeyStore> = Arc::new(SharedKey::new(Box::new(counting.clone())));
        let accounts: LazyVault = LazyVault::new(accounts_path.clone(), shared.clone());
        let others: LazyVault<String> = LazyVault::new(other_path.clone(), shared);
        accounts.get().put("gmail:a@b.c", account());
        others.get().put("claude", "sk-secret".into());
        // Asked once, and only one key was made.
        assert_eq!(counting.loads.load(Ordering::SeqCst), 1);
        assert_eq!(counting.saves.load(Ordering::SeqCst), 1);
        assert!(
            !String::from_utf8_lossy(&std::fs::read(&other_path).unwrap()).contains("sk-secret")
        );

        // Next start: both open with the kept key.
        let shared: Arc<dyn KeyStore> = Arc::new(SharedKey::new(Box::new(counting.clone())));
        let accounts: Vault = Vault::open(accounts_path, shared.as_ref());
        let others: Vault<String> = Vault::open(other_path, shared.as_ref());
        assert_eq!(accounts.get("gmail:a@b.c"), Some(account()));
        assert_eq!(others.get("claude"), Some("sk-secret".into()));
        assert_eq!(counting.saves.load(Ordering::SeqCst), 1);
    }

    /// A keychain that can be locked, not running, or open.
    struct TestKeychain {
        answer: Mutex<Result<Vec<u8>, KeyError>>,
        asked: std::sync::atomic::AtomicUsize,
    }

    impl KeyStore for Arc<TestKeychain> {
        fn load(&self) -> Result<Option<Vec<u8>>, KeyError> {
            self.asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            self.answer.lock().unwrap().clone().map(Some)
        }
        fn save(&self, _key: &[u8]) -> Result<(), KeyError> {
            Err(KeyError::Unavailable)
        }
    }

    /// The vaults of an app started while the keychain answers `failure`,
    /// with an account kept by an earlier start.
    fn started_with(
        name: &str,
        failure: KeyError,
    ) -> (Arc<TestKeychain>, Arc<SharedKey>, LazyVault, PathBuf) {
        let path = temp_path(name);
        let key = vec![7u8; 32];
        let earlier: Vault = Vault::open(path.clone(), &FixedKey(key));
        earlier.put("gmail:a@b.c", account());
        earlier.put("gmail:gone@b.c", account());
        let keychain = Arc::new(TestKeychain {
            answer: Mutex::new(Err(failure)),
            asked: Default::default(),
        });
        let shared = Arc::new(SharedKey::new(Box::new(keychain.clone())));
        let vault: LazyVault = LazyVault::new(path.clone(), shared.clone());
        (keychain, shared, vault, path)
    }

    #[test]
    fn a_locked_keychain_can_be_asked_again() {
        let (keychain, shared, vault, path) = started_with("locked", KeyError::Locked);
        let vaults: [&dyn Lockable; 1] = [&vault];
        let locked = VaultState {
            locked: true,
            waiting: false,
        };
        assert_eq!(vault_state_of(&shared, &vaults), locked);
        assert!(!vault.get().persistent());

        // Meanwhile one account signs in again, another one is removed.
        let mut renewed = account();
        renewed.refresh_token = "renewed".into();
        vault.get().put("microsoft:new@b.c", renewed.clone());
        vault.get().remove("gmail:gone@b.c");
        let file = std::fs::read(&path).unwrap();

        // Quietly it isn't asked (its dialog would open), nor by using the vault.
        let asked = || keychain.asked.load(std::sync::atomic::Ordering::SeqCst);
        assert_eq!(asked(), 1);
        assert_eq!(unlock_all(&shared, &vaults, true), locked);
        assert_eq!(asked(), 1);
        // Still locked: nothing is lost.
        assert_eq!(unlock_all(&shared, &vaults, false), locked);
        assert_eq!(asked(), 2);
        assert_eq!(std::fs::read(&path).unwrap(), file);

        *keychain.answer.lock().unwrap() = Ok(vec![7u8; 32]);
        assert_eq!(
            unlock_all(&shared, &vaults, false),
            VaultState {
                locked: false,
                waiting: false
            }
        );
        assert!(vault.get().persistent());
        assert_eq!(vault.get().get("gmail:a@b.c"), Some(account()));
        assert_eq!(vault.get().get("microsoft:new@b.c"), Some(renewed.clone()));
        assert_eq!(vault.get().get("gmail:gone@b.c"), None);

        // And it's all there at the next start.
        let next: Vault = Vault::open(path, &FixedKey(vec![7u8; 32]));
        assert_eq!(next.all().len(), 2);
        assert_eq!(next.get("microsoft:new@b.c"), Some(renewed));
    }

    #[test]
    fn a_keychain_that_starts_later_is_asked_quietly() {
        let (keychain, shared, vault, _) = started_with("later", KeyError::Unavailable);
        let vaults: [&dyn Lockable; 1] = [&vault];
        let waiting = VaultState {
            locked: true,
            waiting: true,
        };
        assert_eq!(vault_state_of(&shared, &vaults), waiting);
        assert_eq!(unlock_all(&shared, &vaults, true), waiting);
        *keychain.answer.lock().unwrap() = Ok(vec![7u8; 32]);
        assert!(!unlock_all(&shared, &vaults, true).locked);
        assert_eq!(vault.get().get("gmail:a@b.c"), Some(account()));
    }

    #[test]
    fn nothing_is_locked_without_earlier_sign_ins() {
        let shared = Arc::new(SharedKey::new(Box::new(MemoryKeys(Mutex::new(None)))));
        let vault: LazyVault = LazyVault::new(temp_path("fresh"), shared.clone());
        vault.get().put("gmail:a@b.c", account());
        assert!(!vault_state_of(&shared, &[&vault]).locked);
    }

    #[test]
    fn a_shared_key_without_a_keychain_keeps_nothing() {
        let shared = SharedKey::new(Box::new(MemoryKeys(Mutex::new(None))));
        let vault: Vault<String> = Vault::open(temp_path("sharednone"), &shared);
        assert!(!vault.persistent());
    }
}
