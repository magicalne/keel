package dev.keel.app.data

import android.os.Handler
import android.os.Looper
import dev.keel.app.protocol.ClientCommandDto
import dev.keel.app.protocol.ServerProjectionEventDto
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

@Serializable
data class PathCompletionDto(
  val path: String,
  val displayPath: String,
  val name: String,
  val isGit: Boolean = false,
)

@Serializable
private data class PathCompletionResponseDto(
  val ok: Boolean = false,
  val entries: List<PathCompletionDto> = emptyList(),
)

class KeelClient {
  private val json = Json {
    ignoreUnknownKeys = true
    encodeDefaults = false
    explicitNulls = false
    classDiscriminator = "type"
  }
  private val http = OkHttpClient.Builder()
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .pingInterval(5, TimeUnit.SECONDS)
    .build()
  private val handler = Handler(Looper.getMainLooper())

  private val _state = MutableStateFlow(KeelUiState())
  val state: StateFlow<KeelUiState> = _state.asStateFlow()

  private var currentConnection: SavedConnection? = null
  private var socket: WebSocket? = null
  private var closed = false
  private var retryDelayMs = 800L

  fun connect(connection: SavedConnection) {
    disconnect()
    closed = false
    currentConnection = connection
    retryDelayMs = 800L
    openSocket(connection)
  }

  private fun openSocket(connection: SavedConnection) {
    if (closed) return
    _state.update { it.copy(linkStatus = LinkStatus.CONNECTING, linkError = null) }
    val req = Request.Builder().url(connection.wsUrl("/ws")).build()
    socket = http.newWebSocket(
      req,
      object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          retryDelayMs = 800L
          send(ClientCommandDto.Hello(token = connection.token, client = "android"))
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
          val ev = runCatching {
            json.decodeFromString<ServerProjectionEventDto>(text)
          }.getOrNull() ?: return
          _state.update { KeelStateReducer.reduce(it, ev) }
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
          handleDisconnect(if (code == 4001) "Invalid pairing token" else null)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
          handleDisconnect(t.message ?: "Connection lost")
        }
      },
    )
  }

  private fun handleDisconnect(err: String?) {
    if (closed) return
    _state.update {
      it.copy(
        linkStatus = if (err == "Invalid pairing token") LinkStatus.ERROR else LinkStatus.CONNECTING,
        linkError = err,
        statusText = if (err == "Invalid pairing token") err else "reconnecting…",
      )
    }
    if (err == "Invalid pairing token") return
    val conn = currentConnection ?: return
    val delay = retryDelayMs
    retryDelayMs = (retryDelayMs * 2).coerceAtMost(8000L)
    handler.postDelayed({ openSocket(conn) }, delay)
  }

  fun disconnect() {
    closed = true
    handler.removeCallbacksAndMessages(null)
    socket?.close(1000, "client disconnect")
    socket = null
    _state.update { it.copy(linkStatus = LinkStatus.DISCONNECTED) }
  }

  fun send(cmd: ClientCommandDto) {
    val payload = json.encodeToString<ClientCommandDto>(cmd)
    socket?.send(payload)
  }

  fun clearNotice() {
    _state.update { it.copy(lastNotice = null) }
  }

  suspend fun completePaths(prefix: String): List<PathCompletionDto> = withContext(Dispatchers.IO) {
    val conn = currentConnection ?: return@withContext emptyList()
    val encoded = URLEncoder.encode(prefix, "UTF-8")
    val url = "${conn.httpUrl.trimEnd('/')}/api/fs/complete?prefix=$encoded"
    val req = Request.Builder()
      .url(url)
      .header("Authorization", "Bearer ${conn.token}")
      .get()
      .build()
    val shortHttp = http.newBuilder()
      .connectTimeout(2, TimeUnit.SECONDS)
      .readTimeout(2, TimeUnit.SECONDS)
      .build()
    runCatching {
      shortHttp.newCall(req).execute().use { resp ->
        if (!resp.isSuccessful) return@use emptyList()
        val body = resp.body?.string() ?: return@use emptyList()
        json.decodeFromString<PathCompletionResponseDto>(body).entries
      }
    }.getOrDefault(emptyList())
  }
}
