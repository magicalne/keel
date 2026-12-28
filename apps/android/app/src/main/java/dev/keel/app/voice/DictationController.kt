package dev.keel.app.voice

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import dev.keel.app.data.SavedConnection
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.math.sqrt

data class DictationUiState(
  val recording: Boolean = false,
  val transcribing: Boolean = false,
  val cancelling: Boolean = false,
  val elapsedMs: Long = 0L,
  val rmsLevel: Float = 0f,
  val error: String? = null,
)

@Serializable
private data class TranscribeResponseDto(
  val ok: Boolean = false,
  val transcript: String? = null,
  val error: String? = null,
)

/**
 * Lightweight inline press-and-hold dictation recorder.
 * Records 16 kHz mono PCM16 directly in memory without foreground-service
 * notifications or MODE_IN_COMMUNICATION switching, then uploads WAV to
 * POST /api/voice so the transcript lands straight in the composer input box.
 */
class DictationController {
  private val json = Json { ignoreUnknownKeys = true }
  private val http = OkHttpClient.Builder()
    .connectTimeout(5, TimeUnit.SECONDS)
    .readTimeout(15, TimeUnit.SECONDS)
    .build()
  private val mainHandler = Handler(Looper.getMainLooper())

  private val _ui = MutableStateFlow(DictationUiState())
  val ui: StateFlow<DictationUiState> = _ui.asStateFlow()

  private val recording = AtomicBoolean(false)
  private val cancelling = AtomicBoolean(false)
  private val cancelled = AtomicBoolean(false)
  private val busy = AtomicBoolean(false)

  fun start(
    connection: SavedConnection,
    onTranscript: (String) -> Unit,
    onShortTap: () -> Unit = {},
    onError: (String) -> Unit = {},
    onBeforeStart: () -> Unit = {},
  ) {
    if (!busy.compareAndSet(false, true)) return
    onBeforeStart()
    cancelled.set(false)
    cancelling.set(false)
    recording.set(true)
    _ui.value = DictationUiState(recording = true)

    thread(name = "keel-dictate", isDaemon = true) {
      val pcmOut = ByteArrayOutputStream(SAMPLE_RATE * 2 * 4)
      val startMs = System.currentTimeMillis()
      var durationMs = 0L
      var initError: String? = null

      try {
        val chunkSamples = 800 // 50ms at 16 kHz
        val minBuf = AudioRecord.getMinBufferSize(
          SAMPLE_RATE,
          AudioFormat.CHANNEL_IN_MONO,
          AudioFormat.ENCODING_PCM_16BIT,
        ).coerceAtLeast(chunkSamples * 2)
        val buffer = ByteArray(chunkSamples * 2)

        @SuppressLint("MissingPermission")
        val rec = runCatching {
          AudioRecord(
            MediaRecorder.AudioSource.MIC,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            minBuf,
          ).takeIf { it.state == AudioRecord.STATE_INITIALIZED }
        }.getOrNull()

        if (rec == null) {
          initError = "Microphone unavailable"
        } else {
          try {
            rec.startRecording()
            while (recording.get() && !cancelled.get()) {
              val read = rec.read(buffer, 0, buffer.size)
              if (read < 0) break
              if (read > 0) {
                pcmOut.write(buffer, 0, read)
                durationMs = System.currentTimeMillis() - startMs
                var sumSq = 0.0
                var i = 0
                while (i + 1 < read) {
                  val sample = ((buffer[i + 1].toInt() shl 8) or (buffer[i].toInt() and 0xff)).toShort()
                  val norm = sample / 32768.0
                  sumSq += norm * norm
                  i += 2
                }
                val rms = sqrt(sumSq / (read / 2).coerceAtLeast(1)).toFloat().coerceIn(0f, 1f)
                _ui.update {
                  it.copy(
                    elapsedMs = durationMs,
                    rmsLevel = (rms * 5f).coerceIn(0.08f, 1f),
                  )
                }
                if (durationMs >= MAX_DURATION_MS) {
                  recording.set(false)
                  break
                }
              }
            }
          } catch (e: Exception) {
            initError = e.message ?: "Recording failed"
          } finally {
            runCatching { rec.stop() }
            runCatching { rec.release() }
          }
        }

        if (durationMs == 0L) {
          durationMs = System.currentTimeMillis() - startMs
        }

        if (cancelled.get() || cancelling.get()) {
          _ui.value = DictationUiState()
          return@thread
        }

        if (initError != null) {
          _ui.value = DictationUiState(error = initError)
          mainHandler.post { onError(initError!!) }
          return@thread
        }

        val pcmBytes = pcmOut.toByteArray()
        if (durationMs < MIN_DURATION_MS || pcmBytes.size < SAMPLE_RATE / 4) {
          _ui.value = DictationUiState()
          mainHandler.post { onShortTap() }
          return@thread
        }

        _ui.value = DictationUiState(transcribing = true)
        val wavBytes = encodeWav(pcmBytes, SAMPLE_RATE, 1, 16)
        val url = "${connection.httpUrl.trimEnd('/')}/api/voice"
        val req = Request.Builder()
          .url(url)
          .header("Authorization", "Bearer ${connection.token}")
          .post(wavBytes.toRequestBody("audio/wav".toMediaType()))
          .build()

        val result = runCatching {
          http.newCall(req).execute().use { resp ->
            val body = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
              val errMsg = runCatching {
                json.decodeFromString<TranscribeResponseDto>(body).error
              }.getOrNull() ?: "Transcription failed (HTTP ${resp.code})"
              Result.failure<String>(IllegalStateException(errMsg))
            } else {
              val dto = json.decodeFromString<TranscribeResponseDto>(body)
              if (dto.ok) {
                Result.success(dto.transcript.orEmpty().trim())
              } else {
                Result.failure(IllegalStateException(dto.error ?: "Transcription failed"))
              }
            }
          }
        }.getOrElse { Result.failure(it) }

        result.fold(
          onSuccess = { transcript ->
            _ui.value = DictationUiState()
            if (transcript.isNotBlank()) {
              mainHandler.post { onTranscript(transcript) }
            }
          },
          onFailure = { err ->
            val msg = err.message ?: "Transcription failed"
            _ui.value = DictationUiState(error = msg)
            mainHandler.post { onError(msg) }
          },
        )
      } finally {
        recording.set(false)
        busy.set(false)
      }
    }
  }

  fun setCancelling(cancel: Boolean) {
    cancelling.set(cancel)
    _ui.update { if (it.recording) it.copy(cancelling = cancel) else it }
  }

  fun finish() {
    if (cancelling.get()) {
      cancelled.set(true)
    }
    recording.set(false)
  }

  fun cancel() {
    cancelled.set(true)
    cancelling.set(true)
    recording.set(false)
    _ui.value = DictationUiState()
  }

  private fun encodeWav(
    pcmData: ByteArray,
    sampleRate: Int,
    channels: Int,
    bitsPerSample: Int,
  ): ByteArray {
    val byteRate = sampleRate * channels * bitsPerSample / 8
    val blockAlign = channels * bitsPerSample / 8
    val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    header.put("RIFF".toByteArray(Charsets.US_ASCII))
    header.putInt(36 + pcmData.size)
    header.put("WAVE".toByteArray(Charsets.US_ASCII))
    header.put("fmt ".toByteArray(Charsets.US_ASCII))
    header.putInt(16)
    header.putShort(1) // PCM
    header.putShort(channels.toShort())
    header.putInt(sampleRate)
    header.putInt(byteRate)
    header.putShort(blockAlign.toShort())
    header.putShort(bitsPerSample.toShort())
    header.put("data".toByteArray(Charsets.US_ASCII))
    header.putInt(pcmData.size)
    return header.array() + pcmData
  }

  companion object {
    const val SAMPLE_RATE = 16000
    const val MIN_DURATION_MS = 250L
    const val MAX_DURATION_MS = 120_000L
  }
}
