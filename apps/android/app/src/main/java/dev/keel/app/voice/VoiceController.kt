package dev.keel.app.voice

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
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
  val state: String = "idle", // idle | listening | thinking | speaking
  val committedCaption: String = "",
  val tentativeCaption: String = "",
  val rmsLevel: Float = 0f,
  val engineLabel: String = "Parakeet + Silero VAD",
  val error: String? = null,
)

/**
 * Lightweight LAN voice controller: streams 16 kHz mono PCM16 to PC voice-sidecar,
 * plays 24 kHz PCM16 TTS replies, and flushes AudioTrack immediately on barge-in.
 */
class VoiceController(
  private val onFinalTranscript: (String) -> Unit,
) {
  private val json = Json {
    ignoreUnknownKeys = true
    encodeDefaults = false
    explicitNulls = false
    classDiscriminator = "type"
  }
  private val http = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build()

  private val _ui = MutableStateFlow(VoiceUiState())
  val ui: StateFlow<VoiceUiState> = _ui.asStateFlow()

  private var socket: WebSocket? = null
  private val recording = AtomicBoolean(false)
  private var audioTrack: AudioTrack? = null
  private var echoCanceler: AcousticEchoCanceler? = null

  fun start(connection: SavedConnection, mode: String = "vad") {
    stop()
    _ui.value = VoiceUiState(active = true, mode = mode, state = "listening")

    val req = Request.Builder().url(connection.wsUrl("/voice")).build()
    socket = http.newWebSocket(
      req,
      object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          send(VoiceClientFrameDto.Hello(token = connection.token, client = "android", mode = mode))
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
          val frame = runCatching {
            json.decodeFromString<VoiceServerFrameDto>(text)
          }.getOrNull() ?: return
          when (frame) {
            is VoiceServerFrameDto.VoiceHelloOk -> {
              val stt = frame.stt.label ?: "STT"
              val tts = frame.tts.label ?: "TTS"
              _ui.update {
                it.copy(
                  state = "listening",
                  engineLabel = "$stt · $tts",
                  error = null,
                )
              }
              startCaptureLoop()
            }
            is VoiceServerFrameDto.VoiceHelloFail -> {
              _ui.update { it.copy(error = frame.error) }
            }
            is VoiceServerFrameDto.VoiceState -> {
              _ui.update { it.copy(state = frame.state) }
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
          val arr = bytes.toByteArray()
          audioTrack?.write(arr, 0, arr.size)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
          _ui.update {
            it.copy(
              active = true,
              state = "idle",
              error = t.message ?: "Voice link unavailable",
            )
          }
        }
      },
    )
  }

  fun setMode(connection: SavedConnection, mode: String) {
    if (_ui.value.mode == mode && _ui.value.active) return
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
    recording.set(false)
    socket?.close(1000, "voice stopped")
    socket = null
    releaseAudioTrack()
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
        )
      }.getOrNull() ?: return@thread

      runCatching {
        if (AcousticEchoCanceler.isAvailable()) {
          echoCanceler = AcousticEchoCanceler.create(rec.audioSessionId)?.apply {
            enabled = true
          }
        }
      }

      val buffer = ByteArray(chunkSamples * 2)
      runCatching {
        rec.startRecording()
        while (recording.get()) {
          val read = rec.read(buffer, 0, buffer.size)
          if (read > 0) {
            socket?.send(buffer.toByteString(0, read))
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
      }
      runCatching {
        echoCanceler?.release()
        echoCanceler = null
        rec.stop()
        rec.release()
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
