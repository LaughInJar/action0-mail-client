package app.action0.plugin

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The key of the account vault (`accounts.vault`, written by Rust). It's
 * kept in the app's preferences, encrypted with an AES key that lives in
 * the Android Keystore and never leaves it.
 */
object VaultKey {
  private const val ALIAS = "action0-vault"
  private const val PREFERENCES = "action0"
  private const val ENTRY = "vault-key"

  /**
   * The vault's key (base64), or null if there's none yet, or none that can
   * be opened: the app's data came back from a backup, but the Keystore's
   * key never leaves its phone. A new key (and an empty vault) then takes
   * its place. A Keystore that only fails right now throws instead, so the
   * accounts aren't given up for that.
   */
  fun load(context: Context): String? {
    val stored = preferences(context).getString(ENTRY, null) ?: return null
    val wrapping = keystoreKey() ?: return null
    return try {
      val bytes = Base64.decode(stored, Base64.NO_WRAP)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, wrapping, GCMParameterSpec(128, bytes, 0, 12))
      val key = cipher.doFinal(bytes, 12, bytes.size - 12)
      Base64.encodeToString(key, Base64.NO_WRAP)
    } catch (_: AEADBadTagException) {
      null
    }
  }

  /** Keeps the vault's key (base64). */
  fun save(context: Context, key: String) {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, wrappingKey())
    val sealed = cipher.iv + cipher.doFinal(Base64.decode(key, Base64.NO_WRAP))
    preferences(context)
      .edit()
      .putString(ENTRY, Base64.encodeToString(sealed, Base64.NO_WRAP))
      .apply()
  }

  private fun preferences(context: Context) =
    context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  /** The Keystore's key, if this phone has one for action0. */
  private fun keystoreKey(): SecretKey? {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    return store.getKey(ALIAS, null) as? SecretKey
  }

  private fun wrappingKey(): SecretKey {
    keystoreKey()?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(
        ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return generator.generateKey()
  }
}
