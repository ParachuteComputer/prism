package computer.parachute.prism

import android.app.Activity
import android.content.ContentValues
import android.provider.MediaStore.Downloads as Shelf
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import kotlin.concurrent.thread

@InvokeArg
class Kept {
  lateinit var name: String
  lateinit var mime: String
  lateinit var data: String
}

/** Rust's way to the phone's Downloads (src/files.rs), which needs no permission since Android 10. The page can't call it: no capability names it. */
@TauriPlugin
class Downloads(private val activity: Activity) : Plugin(activity) {
  @Command
  fun save(invoke: Invoke) {
    val file = invoke.parseArgs(Kept::class.java)
    thread { // never on the window's
      val shelf = activity.contentResolver
      var at: android.net.Uri? = null
      try {
        // Pending: no other app sees half a file. Android gives a taken name a number of its own
        val row = ContentValues().apply { put(Shelf.DISPLAY_NAME, file.name); put(Shelf.MIME_TYPE, file.mime); put(Shelf.IS_PENDING, 1) }
        at = shelf.insert(Shelf.EXTERNAL_CONTENT_URI, row) ?: throw java.io.IOException("Downloads didn't take it")
        shelf.openOutputStream(at)!!.use { it.write(Base64.decode(file.data, Base64.DEFAULT)) }
        shelf.update(at, ContentValues().apply { put(Shelf.IS_PENDING, 0) }, null, null)
        val name = shelf.query(at, arrayOf(Shelf.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
        invoke.resolve(JSObject().apply { put("name", name ?: file.name) })
      } catch (e: Exception) {
        at?.let { runCatching { shelf.delete(it, null, null) } }
        invoke.reject("The file couldn't be saved (${e.message}).")
      }
    }
  }
}
