package dev.keel.app.voice

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.os.Handler
import android.os.Looper
import dev.keel.app.data.SavedConnection
import dev.keel.app.protocol.VoiceClientFrameDto
import dev.keel.app.protocol.VoiceServerFrameDto
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.math.sqrt

data class VoiceUiState(
  val active: Boolean = false,
  val mode: String = "vad",
  val state: String = "idle", // idle | connecting | reconnecting | listening | thinking | speaking
  val committedCaption: String = "",
  val tentativeCaption: String = "",
  val rmsLevel: Float = 0f,
  val engineLabel: String = "Parakeet + Silero VAD",
  val error: String? = null,
)

/**
 * Process-scoped LAN voice controller: streams 16 kHz mono PCM16 to PC voice-sidecar,
 * plays TTS replies at engine sample rate, flushes AudioTrack immediately on barge-in,
 * keeps running under KeelVoiceService when the screen is off, and auto-reconnects
 * across transient drops or screen-wake events.
 */
class VoiceController(
  private val appContext: Context,
  private val onFinalTranscript: (String) -> Unit,
) {
  private val json = Json {
    ignoreUnknownKeys = true
    encodeDefaults = false
    explicitNulls = false
    classDiscriminator = "type"
  }
  private val http = OkHttpClient.Builder()
    .connectTimeout(5, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .pingInterval(15, TimeUnit.SECONDS)
    .build()
  private val handler = Handler(Looper.getMainLooper())

  private val _ui = MutableStateFlow(VoiceUiState())
  val ui: StateFlow<VoiceUiState> = _ui.asStateFlow()

  @Volatile
  private var socket: WebSocket? = null
  private val wsLive = AtomicBoolean(false)
  private val recording = AtomicBoolean(false)
  private var audioTrack: AudioTrack? = null
  private var echoCanceler: AcousticEchoCanceler? = null

  @Volatile
  private var activeConnection: SavedConnection? = null
  @Volatile
  private var activeMode: String = "vad"
  @Volatile
  private var stoppedByUser = true
  private var retryDelayMs = 800L

  fun start(connection: SavedConnection, mode: String = "vad") {
    stoppedByUser = false
    activeConnection = connection
    activeMode = mode
    retryDelayMs = 800L
    handler.removeCallbacksAndMessages(null)
    KeelVoiceService.start(appContext, "Connecting voice…")
    _ui.value = VoiceUiState(active = true, mode = mode, state = "connecting")
    openVoiceSocket(connection, mode)
  }

  private fun openVoiceSocket(connection: SavedConnection, mode: String) {
    if (stoppedByUser) return
    val prev = socket
    socket = null
    wsLive.set(false)
    runCatching { prev?.close(1000, "reconnect") }

    val req = Request.Builder().url(connection.wsUrl("/voice")).build()
    lateinit var created: WebSocket
    created = http.newWebSocket(
      req,
      object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          if (webSocket !== socket) return
          send(VoiceClientFrameDto.Hello(token = connection.token, client = "android", mode = mode))
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
          if (webSocket !== socket) return
          val frame = runCatching {
            json.decodeFromString<VoiceServerFrameDto>(text)
          }.getOrNull() ?: return
          when (frame) {
            is VoiceServerFrameDto.VoiceHelloOk -> {
              retryDelayMs = 800L
              wsLive.set(true)
              val stt = frame.stt.label ?: "STT"
              val tts = frame.tts.label ?: "TTS"
              val statusLabel = if (mode == "ptt") "Push-to-Talk ready" else "Listening (Hands-Free)"
              _ui.update {
                it.copy(
                  active = true,
                  state = "listening",
                  engineLabel = "$stt · $tts",
                  error = null,
                )
              }
              KeelVoiceService.updateStatus(appContext, statusLabel)
              startCaptureLoop()
            }
            is VoiceServerFrameDto.VoiceHelloFail -> {
              wsLive.set(false)
              _ui.update { it.copy(state = "idle", error = frame.error) }
              KeelVoiceService.updateStatus(appContext, "Voice auth error")
            }
            is VoiceServerFrameDto.VoiceState -> {
              _ui.update { it.copy(state = frame.state) }
              val notifText = when (frame.state) {
                "speaking" -> "Speaking reply…"
                "thinking" -> "Thinking…"
                else -> if (activeMode == "ptt") "Push-to-Talk ready" else "Listening (Hands-Free)"
              }
              KeelVoiceService.updateStatus(appContext, notifText)
            }
            is VoiceServerFrameDto.SttPartial -> {
              _ui.update {
                it.copy(committedCaption = frame.committed, tentativeCaption = frame.tentative)
              }
            }
            is VoiceServerFrameDto.SttFinal -> {
              _ui.update {
                it.copy(committedCaption = frame.text, tentativeCaption = "")
              }
              onFinalTranscript(frame.text)
            }
            is VoiceServerFrameDto.TtsStart -> prepareAudioTrack(frame.rate)
            is VoiceServerFrameDto.TtsEnd -> {
              if (frame.interrupted) {
                flushAudioTrack()
              } else {
                send(VoiceClientFrameDto.PlaybackDone)
              }
            }
            is VoiceServerFrameDto.VoiceError -> {
              _ui.update { it.copy(error = frame.message) }
            }
            is VoiceServerFrameDto.Vad -> Unit
          }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
          if (webSocket !== socket) return
          val arr = bytes.toByteArray()
          audioTrack?.write(arr, 0, arr.size)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
          if (webSocket !== socket) return
          wsLive.set(false)
          if (!stoppedByUser) scheduleReconnect("Voice link closed")
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
          if (webSocket !== socket) return
          wsLive.set(false)
          if (!stoppedByUser) scheduleReconnect(t.message ?: "Voice link unavailable")
        }
      },
    )
    socket = created
  }

  private fun scheduleReconnect(@Suppress("UNUSED_PARAMETER") reason: String) {
    val conn = activeConnection ?: return
    if (stoppedByUser) return
    _ui.update {
      it.copy(
        active = true,
        state = "reconnecting",
        error = "Reconnecting voice…",
      )
    }
    KeelVoiceService.updateStatus(appContext, "Reconnecting voice…")
    val delay = retryDelayMs
    retryDelayMs = (retryDelayMs * 2).coerceAtMost(8000L)
    handler.removeCallbacksAndMessages(null)
    handler.postDelayed({
      if (!stoppedByUser && activeConnection == conn) {
        openVoiceSocket(conn, activeMode)
      }
    }, delay)
  }

  fun reconnectNowIfNeeded() {
    val conn = activeConnection ?: return
    if (stoppedByUser || wsLive.get()) return
    handler.post {
      if (stoppedByUser || wsLive.get() || activeConnection != conn) return@post
      handler.removeCallbacksAndMessages(null)
      retryDelayMs = 800L
      openVoiceSocket(conn, activeMode)
    }
  }

  fun setMode(connection: SavedConnection, mode: String) {
    if (_ui.value.mode == mode && _ui.value.active && wsLive.get()) return
    start(connection, mode = mode)
  }

  fun pttStart() {
    send(VoiceClientFrameDto.PttStart)
    _ui.update { it.copy(state = "listening") }
  }

  fun pttEnd() {
    send(VoiceClientFrameDto.PttEnd)
    _ui.update { it.copy(state = "thinking") }
  }

  fun interrupt() {
    flushAudioTrack()
    send(VoiceClientFrameDto.Interrupt)
    _ui.update { it.copy(state = "listening") }
  }

  fun stop() {
    stoppedByUser = true
    wsLive.set(false)
    recording.set(false)
    activeConnection = null
    handler.removeCallbacksAndMessages(null)
    val prev = socket
    socket = null
    runCatching { prev?.close(1000, "voice stopped") }
    releaseAudioTrack()
    KeelVoiceService.stop(appContext)
    _ui.value = VoiceUiState(active = false)
  }

  private fun send(frame: VoiceClientFrameDto) {
    socket?.send(json.encodeToString<VoiceClientFrameDto>(frame))
  }

  @SuppressLint("MissingPermission")
  private fun startCaptureLoop() {
    if (!recording.compareAndSet(false, true)) return
    thread(name = "keel-mic") {
      val sampleRate = 16000
      val chunkSamples = 1600 // 100ms
      val minBuf = AudioRecord.getMinBufferSize(
        sampleRate,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
      ).coerceAtLeast(chunkSamples * 2)
      val buffer = ByteArray(chunkSamples * 2)

      try {
        while (recording.get()) {
          val rec = runCatching {
            AudioRecord(
              MediaRecorder.AudioSource.VOICE_COMMUNICATION,
              sampleRate,
              AudioFormat.CHANNEL_IN_MONO,
              AudioFormat.ENCODING_PCM_16BIT,
              minBuf,
            ).takeIf { it.state == AudioRecord.STATE_INITIALIZED }
          }.getOrNull() ?: runCatching {
            AudioRecord(
              MediaRecorder.AudioSource.MIC,
              sampleRate,
              AudioFormat.CHANNEL_IN_MONO,
              AudioFormat.ENCODING_PCM_16BIT,
              minBuf,
            ).takeIf { it.state == AudioRecord.STATE_INITIALIZED }
          }.getOrNull()

          if (rec == null) {
            Thread.sleep(350)
            continue
          }

          runCatching {
            if (AcousticEchoCanceler.isAvailable()) {
              echoCanceler = AcousticEchoCanceler.create(rec.audioSessionId)?.apply {
                enabled = true
              }
            }
          }

          try {
            rec.startRecording()
            while (recording.get()) {
              val read = rec.read(buffer, 0, buffer.size)
              if (read < 0) {
                // OS interrupted audio capture (e.g. screen-off policy or phone call) -> recover cleanly.
                break
              }
              if (read > 0) {
                if (wsLive.get()) {
                  socket?.send(buffer.toByteString(0, read))
                }
                var sumSq = 0.0
                var i = 0
                while (i + 1 < read) {
                  val sample = ((buffer[i + 1].toInt() shl 8) or (buffer[i].toInt() and 0xff)).toShort()
                  val norm = sample / 32768.0
                  sumSq += norm * norm
                  i += 2
                }
                val rms = sqrt(sumSq / (read / 2).coerceAtLeast(1)).toFloat().coerceIn(0f, 1f)
                _ui.update { it.copy(rmsLevel = (rms * 4f).coerceIn(0.08f, 1f)) }
              }
            }
          } catch (_: Exception) {
            // Re-acquire AudioRecord if session is still active.
          } finally {
            runCatching {
              echoCanceler?.release()
              echoCanceler = null
            }
            runCatching { rec.stop() }
            runCatching { rec.release() }
          }

          if (recording.get()) {
            Thread.sleep(350)
          }
        }
      } finally {
        recording.set(false)
      }
    }
  }

  private fun prepareAudioTrack(sampleRate: Int) {
    releaseAudioTrack()
    val minBuf = AudioTrack.getMinBufferSize(
      sampleRate,
      AudioFormat.CHANNEL_OUT_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    ).coerceAtLeast(sampleRate / 5)
    audioTrack = AudioTrack.Builder()
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_ASSISTANT)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build(),
      )
      .setAudioFormat(
        AudioFormat.Builder()
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .setSampleRate(sampleRate)
          .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
          .build(),
      )
      .setBufferSizeInBytes(minBuf)
      .setTransferMode(AudioTrack.MODE_STREAM)
      .build().also { it.play() }
  }

  private fun flushAudioTrack() {
    runCatching {
      audioTrack?.pause()
      audioTrack?.flush()
      audioTrack?.play()
    }
  }

  private fun releaseAudioTrack() {
    runCatching {
      audioTrack?.stop()
      audioTrack?.release()
    }
    audioTrack = null
  }
}
