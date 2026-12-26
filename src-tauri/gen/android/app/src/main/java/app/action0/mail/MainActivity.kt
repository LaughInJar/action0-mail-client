package app.action0.mail

import android.content.Intent
import android.os.Bundle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // Android brings the activity back after it had ended the app, with the
    // intent that opened it first: that link was followed back then.
    if (savedInstanceState != null) intent = Intent(Intent.ACTION_MAIN)
    // The page draws under the system bars; action0's plugin tells it how
    // much the navigation bar and the keyboard cover.
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onNewIntent(intent: Intent) {
    // Right after such a start action0's plugin isn't loaded yet; it finds
    // the link (from a notification, a widget, a share) here then.
    setIntent(intent)
    super.onNewIntent(intent)
  }
}
