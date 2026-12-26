package app.action0.plugin

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.RadioButton
import android.widget.RadioGroup
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat

/**
 * What an Inbox widget shows: all inboxes or one account, all mail or only
 * unread. The launcher opens it: when a widget is added (before Android 12),
 * or from a long press on it.
 */
class InboxWidgetSettings : AppCompatActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val id = intent.getIntExtra(
      AppWidgetManager.EXTRA_APPWIDGET_ID,
      AppWidgetManager.INVALID_APPWIDGET_ID
    )
    val answer = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
    // Leaving without Done: a widget being added isn't.
    setResult(Activity.RESULT_CANCELED, answer)
    val info = AppWidgetManager.getInstance(this)?.getAppWidgetInfo(id)
    if (info?.provider != WidgetKind.MAIL.component(this)) {
      finish()
      return
    }
    setTitle(R.string.action0_widget_settings)
    setContentView(R.layout.action0_widget_settings)
    val accounts = findViewById<RadioGroup>(R.id.action0_widget_accounts)
    val unread = findViewById<SwitchCompat>(R.id.action0_widget_only_unread)
    val choice = Widgets.choice(this, id)
    unread.isChecked = savedInstanceState?.getBoolean("unread") ?: choice.unreadOnly

    // The accounts' keys by the radio buttons' ids (0: all inboxes).
    val keys = mutableListOf<String?>(null)
    val picked = savedInstanceState?.getInt("account")
    fun add(label: String, key: String?, index: Int) {
      accounts.addView(
        RadioButton(this).apply {
          this.id = index + 1
          text = label
          minHeight = resources.getDimensionPixelSize(R.dimen.action0_widget_touch)
          isChecked = picked?.let { it == index + 1 } ?: (key == choice.account)
        }
      )
    }
    add(getString(R.string.action0_widget_all_inboxes), null, 0)
    Thread {
      val feed = Widgets.feed(this)
      runOnUiThread {
        if (isDestroyed) return@runOnUiThread
        for (mailbox in feed?.mail.orEmpty()) {
          keys.add(mailbox.key)
          add(mailbox.email, mailbox.key, keys.lastIndex)
        }
      }
    }.start()

    findViewById<Button>(R.id.action0_widget_cancel).setOnClickListener { finish() }
    findViewById<Button>(R.id.action0_widget_done).setOnClickListener {
      val checked = accounts.checkedRadioButtonId
      // None: the accounts haven't been read yet.
      val account = if (checked < 1) choice.account else keys[checked - 1]
      Widgets.choose(this, id, InboxChoice(account, unread.isChecked))
      setResult(Activity.RESULT_OK, answer)
      val app = applicationContext
      Widgets.loading = true
      Background.refreshWidgets(app)
      Thread {
        Widgets.changed(app)
        Widgets.draw(app)
      }.start()
      finish()
    }
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    findViewById<RadioGroup>(R.id.action0_widget_accounts)?.let {
      outState.putInt("account", it.checkedRadioButtonId)
    }
    findViewById<SwitchCompat>(R.id.action0_widget_only_unread)?.let {
      outState.putBoolean("unread", it.isChecked)
    }
  }
}
