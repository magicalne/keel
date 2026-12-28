package dev.keel.app.voice

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Build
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
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread
import kotlin.math.sqrt

data class VoiceUiState(
  val active: Boolean = false,
  val mode: String = "vad",
  val state: String = "idle", // idle | connecting | reconnecting | listening | thinking | speaking
  val committedCaption: String = "",
  val tentativeCaption: String = "",
  val vadSpeaking: Boolean = false,
  val hasPendingTurn: Boolean = false,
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
  private val audioTrackLock = Any()
  @Volatile
  private var audioTrack: AudioTrack? = null
  private var echoCanceler: AcousticEchoCanceler? = null
  private var noiseSuppressor: NoiseSuppressor? = null

  private val playbackQueue = LinkedBlockingQueue<Pair<Long, ByteArray>>()
  private val playbackGen = AtomicLong(0L)
  private val playerRunning = AtomicBoolean(false)
  private val ttsPlaying = AtomicBoolean(false)
  private val ttsPaused = AtomicBoolean(false)
  private val pauseMonitor = Object()
  @Volatile
  private var currentTtsSampleRate: Int = 24000
  @Volatile
  private var playerThread: Thread? = null

  private val audioManager: AudioManager? = appContext.getSystemService(AudioManager::class.java)
  private var savedAudioMode: Int? = null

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
    configureCommunicationAudio()
    KeelVoiceService.start(appContext, "Connecting voice…")
    _ui.value = VoiceUiState(active = true, mode = mode, state = "connecting")
    openVoiceSocket(connection, mode)
  }

  private fun configureCommunicationAudio() {
    val am = audioManager ?: return
    runCatching {
      if (savedAudioMode == null) {
        savedAudioMode = am.mode
      }
      am.mode = AudioManager.MODE_IN_COMMUNICATION
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val devices = am.availableCommunicationDevices
        val external = devices.firstOrNull { d ->
          d.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
            d.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
            d.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            d.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            d.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
        val target = external ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
        if (target != null) {
          am.setCommunicationDevice(target)
        }
      } else {
        @Suppress("DEPRECATION")
        if (!am.isWiredHeadsetOn && !am.isBluetoothScoOn) {
          @Suppress("DEPRECATION")
          am.isSpeakerphoneOn = true
        }
      }
    }
  }

  private fun restoreAudioMode() {
    val am = audioManager ?: return
    runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        am.clearCommunicationDevice()
      } else {
        @Suppress("DEPRECATION")
        am.isSpeakerphoneOn = false
      }
      am.mode = savedAudioMode ?: AudioManager.MODE_NORMAL
      savedAudioMode = null
    }
  }

  private fun currentPlayedMs(): Long? {
    synchronized(audioTrackLock) {
      val track = audioTrack ?: return null
      val frames = runCatching { track.playbackHeadPosition.toLong() and 0xffffffffL }.getOrNull()
        ?: return null
      return (frames * 1000L) / currentTtsSampleRate.coerceAtLeast(1)
    }
  }

  private fun notifyPauseMonitor() {
    synchronized(pauseMonitor) {
      pauseMonitor.notifyAll()
    }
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
              if (frame.state == "listening" && ttsPlaying.get()) {
                return
              }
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
                it.copy(
                  committedCaption = frame.committed,
                  tentativeCaption = frame.tentative,
                  hasPendingTurn = frame.committed.isNotBlank() || frame.tentative.isNotBlank(),
                )
              }
            }
            is VoiceServerFrameDto.SttFinal -> {
              _ui.update {
                it.copy(
                  committedCaption = frame.text,
                  tentativeCaption = "",
                  vadSpeaking = false,
                  hasPendingTurn = false,
                )
              }
              onFinalTranscript(frame.text)
            }
            is VoiceServerFrameDto.TtsStart -> {
              ttsPaused.set(false)
              notifyPauseMonitor()
              playbackGen.incrementAndGet()
              playbackQueue.clear()
              prepareAudioTrack(frame.rate)
              if (audioTrack != null) {
                ttsPlaying.set(true)
                _ui.update { it.copy(hasPendingTurn = false) }
                ensurePlayerThread()
              } else {
                ttsPlaying.set(false)
              }
            }
            is VoiceServerFrameDto.TtsPause -> {
              ttsPaused.set(true)
              synchronized(audioTrackLock) {
                runCatching { audioTrack?.pause() }
              }
              _ui.update { it.copy(state = "listening", hasPendingTurn = true) }
              val label = if (activeMode == "ptt") "Push-to-Talk ready" else "Listening (Hands-Free)"
              KeelVoiceService.updateStatus(appContext, label)
            }
            is VoiceServerFrameDto.TtsResume -> {
              ttsPaused.set(false)
              synchronized(audioTrackLock) {
                runCatching { audioTrack?.play() }
              }
              notifyPauseMonitor()
              _ui.update { it.copy(state = "speaking", hasPendingTurn = false) }
              KeelVoiceService.updateStatus(appContext, "Speaking reply…")
            }
            is VoiceServerFrameDto.TtsEnd -> {
              if (frame.interrupted) {
                ttsPaused.set(false)
                notifyPauseMonitor()
                flushAudioTrack()
                if (_ui.value.state == "speaking") {
                  _ui.update { it.copy(state = "listening") }
                }
              } else if (ttsPlaying.get()) {
                playbackQueue.offer(playbackGen.get() to ByteArray(0))
                ensurePlayerThread()
              } else {
                send(VoiceClientFrameDto.PlaybackDone)
              }
            }
            is VoiceServerFrameDto.VoiceError -> {
              _ui.update { it.copy(error = frame.message) }
            }
            is VoiceServerFrameDto.Vad -> {
              _ui.update {
                it.copy(
                  vadSpeaking = frame.speaking,
                  hasPendingTurn = if (frame.speaking && activeMode == "vad") true else it.hasPendingTurn,
                )
              }
            }
          }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
          if (webSocket !== socket) return
          if (ttsPlaying.get()) {
            playbackQueue.offer(playbackGen.get() to bytes.toByteArray())
          }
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
    val playedMs = currentPlayedMs()
    ttsPaused.set(false)
    notifyPauseMonitor()
    flushAudioTrack()
    send(VoiceClientFrameDto.Interrupt(playedMs = playedMs))
    _ui.update { it.copy(state = "listening", hasPendingTurn = false) }
  }

  fun commitUtterance() {
    send(VoiceClientFrameDto.Commit)
    _ui.update { it.copy(state = "thinking", vadSpeaking = false, hasPendingTurn = false) }
  }

  fun stop() {
    stoppedByUser = true
    wsLive.set(false)
    recording.set(false)
    ttsPaused.set(false)
    notifyPauseMonitor()
    activeConnection = null
    handler.removeCallbacksAndMessages(null)
    val prev = socket
    socket = null
    runCatching { prev?.close(1000, "voice stopped") }
    stopPlayerThread()
    releaseAudioTrack()
    restoreAudioMode()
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
          runCatching {
            if (NoiseSuppressor.isAvailable()) {
              noiseSuppressor = NoiseSuppressor.create(rec.audioSessionId)?.apply {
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
            runCatching {
              noiseSuppressor?.release()
              noiseSuppressor = null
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

  private fun ensurePlayerThread() {
    if (!playerRunning.compareAndSet(false, true)) return
    val t = thread(name = "keel-tts-player", isDaemon = true, start = false) {
      val self = Thread.currentThread()
      try {
        while (playerRunning.get() && playerThread === self) {
          if (ttsPaused.get()) {
            synchronized(pauseMonitor) {
              while (ttsPaused.get() && playerRunning.get() && playerThread === self) {
                try {
                  pauseMonitor.wait(200)
                } catch (_: InterruptedException) {
                  return@thread
                }
              }
            }
            continue
          }

          val item = try {
            playbackQueue.poll(200, TimeUnit.MILLISECONDS)
          } catch (_: InterruptedException) {
            break
          } ?: continue

          val (gen, data) = item
          if (gen != playbackGen.get()) continue

          if (data.isEmpty()) {
            if (gen == playbackGen.get()) {
              ttsPlaying.set(false)
              send(VoiceClientFrameDto.PlaybackDone)
              if (_ui.value.state == "speaking") {
                _ui.update { it.copy(state = "listening") }
                val label = if (activeMode == "ptt") "Push-to-Talk ready" else "Listening (Hands-Free)"
                KeelVoiceService.updateStatus(appContext, label)
              }
            }
            continue
          }

          val track = audioTrack ?: continue
          var offset = 0
          while (offset < data.size && playerRunning.get() && gen == playbackGen.get()) {
            if (ttsPaused.get()) {
              synchronized(pauseMonitor) {
                while (ttsPaused.get() && playerRunning.get() && playerThread === self && gen == playbackGen.get()) {
                  try {
                    pauseMonitor.wait(200)
                  } catch (_: InterruptedException) {
                    return@thread
                  }
                }
              }
              if (!playerRunning.get() || gen != playbackGen.get()) break
              continue
            }
            val chunkLen = (data.size - offset).coerceAtMost(4800)
            val written = runCatching {
              track.write(data, offset, chunkLen, AudioTrack.WRITE_NON_BLOCKING)
            }.getOrDefault(-1)
            if (written < 0) break
            if (written == 0) {
              try {
                Thread.sleep(10L)
              } catch (_: InterruptedException) {
                return@thread
              }
              continue
            }
            offset += written
          }
        }
      } finally {
        if (playerThread === self) {
          playerRunning.set(false)
          playerThread = null
        }
      }
    }
    playerThread = t
    t.start()
  }

  private fun stopPlayerThread() {
    playerRunning.set(false)
    ttsPaused.set(false)
    notifyPauseMonitor()
    playerThread?.interrupt()
    playerThread = null
  }

  private fun prepareAudioTrack(sampleRate: Int) {
    currentTtsSampleRate = sampleRate
    synchronized(audioTrackLock) {
      runCatching {
        audioTrack?.pause()
        audioTrack?.flush()
        audioTrack?.stop()
        audioTrack?.release()
      }
      audioTrack = null
      val minBuf = AudioTrack.getMinBufferSize(
        sampleRate,
        AudioFormat.CHANNEL_OUT_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
      ).coerceAtLeast(sampleRate / 5)
      audioTrack = runCatching {
        AudioTrack.Builder()
          .setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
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
      }.getOrNull()
    }
  }

  private fun flushAudioTrack() {
    playbackGen.incrementAndGet()
    playbackQueue.clear()
    ttsPlaying.set(false)
    ttsPaused.set(false)
    notifyPauseMonitor()
    synchronized(audioTrackLock) {
      runCatching {
        audioTrack?.pause()
        audioTrack?.flush()
      }
    }
  }

  private fun releaseAudioTrack() {
    playbackGen.incrementAndGet()
    playbackQueue.clear()
    ttsPlaying.set(false)
    ttsPaused.set(false)
    notifyPauseMonitor()
    synchronized(audioTrackLock) {
      runCatching {
        audioTrack?.pause()
        audioTrack?.flush()
        audioTrack?.stop()
        audioTrack?.release()
      }
      audioTrack = null
    }
  }
}
