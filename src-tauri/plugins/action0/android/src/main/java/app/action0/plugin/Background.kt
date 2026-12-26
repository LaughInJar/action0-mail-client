package app.action0.plugin

import android.accounts.Account
import android.content.Context
import android.os.Build
import android.util.Log
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.Scope
import com.google.android.gms.tasks.Tasks
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * The periodic check for new mail while the app isn't open (which also
 * fills the widgets), Send later's job, and the widgets' Refresh.
 */
object Background {
  private const val WORK = "action0-mail-check"
  private const val SEND = "action0-send-later"
  private const val REFRESH = "action0-widgets"
  private const val PREFERENCES = "action0-background"
  private const val NOTIFY = "notify"

  /** Notes whether new mail is notified, and starts or stops the check for it. */
  fun schedule(context: Context, notify: Boolean) {
    context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit()
      .putBoolean(NOTIFY, notify)
      .apply()
    schedule(context)
  }

  /**
   * Starts (or keeps) the check every 15 minutes or so, or stops it: it
   * runs for notifications and for widgets.
   */
  fun schedule(context: Context) {
    val work = WorkManager.getInstance(context)
    val notify = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
      .getBoolean(NOTIFY, false)
    if (!notify && !Widgets.any(context)) {
      work.cancelUniqueWork(WORK)
      return
    }
    val request = PeriodicWorkRequestBuilder<MailCheckWorker>(15, TimeUnit.MINUTES)
      .setConstraints(
        Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
      )
      .build()
    work.enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, request)
  }

  /**
   * Runs the check once at `at` (epoch ms) to send scheduled mail, or
   * cancels that (null). The system decides the exact time (Doze).
   */
  fun scheduleSend(context: Context, at: Long?) {
    val work = WorkManager.getInstance(context)
    if (at == null) {
      work.cancelUniqueWork(SEND)
      return
    }
    val delay = (at - System.currentTimeMillis()).coerceAtLeast(0)
    val request = OneTimeWorkRequestBuilder<MailCheckWorker>()
      .setInitialDelay(delay, TimeUnit.MILLISECONDS)
      .setConstraints(
        Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
      )
      .build()
    work.enqueueUniqueWork(SEND, ExistingWorkPolicy.REPLACE, request)
  }

  /**
   * Fills the widgets now. Without waiting for a network: offline it ends
   * at once, and the widgets show what they had.
   */
  fun refreshWidgets(context: Context) {
    val request = OneTimeWorkRequestBuilder<WidgetWorker>()
      .apply {
        // Before Android 12 this would need a notification.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
          setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
      }
      .build()
    WorkManager.getInstance(context)
      .enqueueUniqueWork(REFRESH, ExistingWorkPolicy.REPLACE, request)
  }
}

/** The Google accounts' tokens, from Play services: silently, never a screen. */
private class GoogleAccess(context: Context, dataDir: String, key: String) {
  /** Access tokens by account. */
  val tokens = JSONObject()

  /** Accounts that need the user: skipped until the app is opened. */
  val signIn = JSONArray()

  init {
    val accounts = JSONArray(Native.accounts(dataDir, key))
    for (i in 0 until accounts.length()) {
      val account = accounts.getJSONObject(i)
      if (account.getString("provider") != "google") continue
      val scopes = account.getJSONArray("scopes")
      val request = AuthorizationRequest.builder()
        .setRequestedScopes((0 until scopes.length()).map { Scope(scopes.getString(it)) })
        .setAccount(Account(account.getString("email"), "com.google"))
        .build()
      try {
        val result = Tasks.await(
          Identity.getAuthorizationClient(context).authorize(request),
          30,
          TimeUnit.SECONDS
        )
        if (result.hasResolution()) signIn.put(account.getString("key"))
        else tokens.put(account.getString("key"), result.accessToken)
      } catch (error: Exception) {
        Log.w("action0", "No Google token in the background", error)
      }
    }
  }
}

/** Loads what the widgets show and draws them (not on the main thread). */
private fun fillWidgets(context: Context, key: String, google: GoogleAccess) {
  Native.refreshWidgets(
    context.dataDir.absolutePath,
    key,
    JSONObject().put("tokens", google.tokens).put("signIn", google.signIn).toString(),
    Widgets.has(context, WidgetKind.MAIL),
    Widgets.has(context, WidgetKind.AGENDA),
    Widgets.hasUnread(context)
  )
  // The last widget may have gone meanwhile.
  Widgets.forget(context)
}

/** The widgets' Refresh, also right after one was added. */
class WidgetWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val context = applicationContext
    try {
      val key = VaultKey.load(context)
      if (key != null && Widgets.any(context)) {
        Native.load()
        fillWidgets(context, key, GoogleAccess(context, context.dataDir.absolutePath, key))
      }
    } catch (error: Exception) {
      Log.w("action0", "The widgets couldn't be filled", error)
    } finally {
      // Another Refresh took over: it says when it's done.
      if (!isStopped) Widgets.loading = false
      Widgets.draw(context)
    }
    return Result.success()
  }
}

/**
 * One check: Google tokens from Play services, the rest in Rust, then the
 * notifications, and last the widgets. When the system runs it is up
 * to the system (battery, Doze); the app's own sync covers it while open.
 */
class MailCheckWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    if (AppState.foreground) {
      // The app sends while it's open; the job only keeps its time.
      Native.load()
      val next = Native.nextSend(applicationContext.dataDir.absolutePath)
      if (next >= 0) Background.scheduleSend(applicationContext, next)
      return Result.success()
    }
    try {
      check()
    } catch (error: Exception) {
      // The next period tries again.
      Log.w("action0", "Background check failed", error)
    }
    return Result.success()
  }

  private fun check() {
    val context = applicationContext
    val key = VaultKey.load(context) ?: return
    Native.load()
    val dataDir = context.dataDir.absolutePath
    val google = GoogleAccess(context, dataDir, key)
    val notices = JSONArray(Native.check(dataDir, key, google.tokens.toString()))
    // More scheduled mail to come: the job runs again then.
    val next = Native.nextSend(dataDir)
    Background.scheduleSend(context, if (next < 0) null else next)
    for (i in 0 until notices.length()) {
      val notice = notices.getJSONObject(i)
      Notifications.post(
        context,
        notice.getString("tag"),
        notice.getString("title"),
        notice.getString("body"),
        notice.getString("url")
      )
    }
    if (Widgets.any(context)) {
      fillWidgets(context, key, google)
      Widgets.draw(context)
    }
  }
}
