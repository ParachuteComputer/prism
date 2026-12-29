package computer.parachute.prism

// After the MainActivity.kt of Parachute's Contacts and Comms (AGPL-3.0-only)

import android.content.res.Configuration
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsCompat.Type

class MainActivity : TauriActivity() {
  private var web: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Edge to edge, the page would draw under the bars, the cutout and the keyboard, and older web views don't tell it so. The window
    // keeps clear of them instead, and says they are used up, so a web view that does tell doesn't leave the room twice
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(getColor(R.color.ground))
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val room = insets.getInsets(Type.systemBars() or Type.displayCutout() or Type.ime())
      view.setPadding(room.left, room.top, room.right, room.bottom)
      WindowInsetsCompat.Builder(insets)
        .setInsets(Type.systemBars(), Insets.NONE).setInsets(Type.displayCutout(), Insets.NONE).setInsets(Type.ime(), Insets.NONE).build()
    }
  }

  // a web view is white until its page draws
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    web = webView
    webView.setBackgroundColor(getColor(R.color.ground))
  }

  // light to dark doesn't build the window again; the clock and the bars' buttons have to turn too
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    enableEdgeToEdge()
    findViewById<View>(android.R.id.content).setBackgroundColor(getColor(R.color.ground))
    web?.setBackgroundColor(getColor(R.color.ground))
  }

  override fun onResume() {
    super.onResume()
    // the newest is asked first, and Tauri adds its own whenever it likes
    back.remove()
    onBackPressedDispatcher.addCallback(back)
  }

  /**
   * Back closes what the page has open, or goes to the page before (apps/web/src/direct/app.ts). With nothing left the app steps aside and
   * stays warm: to finish the window would take the program with it, and a sign-in that waits for the browser.
   */
  private val back = object : OnBackPressedCallback(true) {
    private var asked = false

    override fun handleOnBackPressed() {
      val page = web
      // a page that hasn't answered the last one isn't asked again
      if (page == null || asked) return leave()
      asked = true
      page.evaluateJavascript("window.prismBack?.() === true") { closed -> if (asked && closed != "true") leave(); asked = false }
    }

    private fun leave() {
      asked = false
      moveTaskToBack(true)
    }
  }
}
