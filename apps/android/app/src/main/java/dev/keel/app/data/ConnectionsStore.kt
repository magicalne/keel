package dev.keel.app.data

import android.content.Context
import android.net.Uri
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Serializable
data class SavedConnection(
  val id: String,
  val name: String,
  val httpUrl: String,
  val token: String,
) {
  fun wsUrl(path: String = "/ws"): String {
    val base = httpUrl.trimEnd('/')
      .replaceFirst("https://", "wss://")
      .replaceFirst("http://", "ws://")
    return "$base$path"
  }
}

object PairLinkParser {
  /** Parse `http://192.168.1.42:8790/?pair=<token>` or `http://10.0.2.2:8790/?pair=<token>`. */
  fun parse(rawInput: String, fallbackName: String = "Keel PC"): SavedConnection? {
    val trimmed = rawInput.trim()
    if (trimmed.isEmpty()) return null
    val uri = runCatching { Uri.parse(trimmed) }.getOrNull() ?: return null
    val scheme = uri.scheme ?: return null
    val host = uri.host ?: return null
    if (scheme != "http" && scheme != "https") return null
    val token = uri.getQueryParameter("pair")?.takeIf { it.isNotBlank() } ?: return null
    val portPart = if (uri.port != -1) ":${uri.port}" else ""
    val baseUrl = "$scheme://$host$portPart"
    val id = "$host$portPart"
    return SavedConnection(
      id = id,
      name = fallbackName.ifBlank { host },
      httpUrl = baseUrl,
      token = token,
    )
  }
}

class ConnectionsStore(context: Context) {
  private val prefs = context.getSharedPreferences("keel_store", Context.MODE_PRIVATE)
  private val json = Json { ignoreUnknownKeys = true }

  fun loadConnections(): List<SavedConnection> {
    val raw = prefs.getString(KEY_CONNECTIONS, null) ?: return emptyList()
    return runCatching { json.decodeFromString<List<SavedConnection>>(raw) }.getOrDefault(emptyList())
  }

  fun saveConnections(list: List<SavedConnection>) {
    prefs.edit().putString(KEY_CONNECTIONS, json.encodeToString(list)).apply()
  }

  fun activeConnectionId(): String? = prefs.getString(KEY_ACTIVE_ID, null)

  fun setActiveConnectionId(id: String?) {
    prefs.edit().putString(KEY_ACTIVE_ID, id).apply()
  }

  fun loadThemeId(): String = prefs.getString(KEY_THEME, "obsidian") ?: "obsidian"

  fun saveThemeId(themeId: String) {
    prefs.edit().putString(KEY_THEME, themeId).apply()
  }

  companion object {
    private const val KEY_CONNECTIONS = "connections"
    private const val KEY_ACTIVE_ID = "active_id"
    private const val KEY_THEME = "theme_id"
  }
}
