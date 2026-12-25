package dev.keel.app.voice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.content.ContextCompat
import dev.keel.app.KeelApplication
import dev.keel.app.MainActivity
import dev.keel.app.R

/**
 * Foreground microphone service keeping live voice and LAN sockets alive when
 * the screen turns off or the app is backgrounded. Holds a partial WakeLock and
 * WifiLock for the active voice session and triggers instant reconnect on screen wake.
 */
class KeelVoiceService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null
  private var screenReceiver: BroadcastReceiver? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    ensureChannel()
    val started = try {
      val notification = buildNotification("Listening — tap to return")
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      } else {
        startForeground(NOTIF_ID, notification)
      }
      true
    } catch (_: SecurityException) {
      false
    }
    if (!started) {
      stopSelf()
      return
    }

    runCatching {
      wakeLock = getSystemService(PowerManager::class.java)
        ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "keel:voice")
        ?.apply { acquire(LOCK_TIMEOUT_MS) }
    }
    runCatching {
      val wifiMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        WifiManager.WIFI_MODE_FULL_LOW_LATENCY
      } else {
        @Suppress("DEPRECATION")
        WifiManager.WIFI_MODE_FULL_HIGH_PERF
      }
      wifiLock = applicationContext.getSystemService(WifiManager::class.java)
        ?.createWifiLock(wifiMode, "keel:voice-wifi")
        ?.apply { acquire() }
    }

    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context?, intent: Intent?) {
        if (intent?.action == Intent.ACTION_SCREEN_ON) {
          runCatching {
            KeelApplication.instance.client.reconnectNowIfNeeded()
            KeelApplication.instance.voiceController.reconnectNowIfNeeded()
          }
        }
      }
    }
    runCatching {
      ContextCompat.registerReceiver(
        this,
        receiver,
        IntentFilter(Intent.ACTION_SCREEN_ON),
        ContextCompat.RECEIVER_NOT_EXPORTED,
      )
      screenReceiver = receiver
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        runCatching { KeelApplication.instance.voiceController.stop() }
        stopSelf()
        return START_NOT_STICKY
      }
      ACTION_UPDATE_STATUS -> {
        val status = intent.getStringExtra(EXTRA_STATUS) ?: "Listening — tap to return"
        getSystemService(NotificationManager::class.java)?.notify(NOTIF_ID, buildNotification(status))
      }
      else -> {
        val status = intent?.getStringExtra(EXTRA_STATUS)
        if (!status.isNullOrBlank()) {
          getSystemService(NotificationManager::class.java)?.notify(NOTIF_ID, buildNotification(status))
        }
      }
    }
    return START_STICKY
  }

  override fun onDestroy() {
    screenReceiver?.let { r ->
      runCatching { unregisterReceiver(r) }
    }
    screenReceiver = null
    runCatching { wakeLock?.takeIf { it.isHeld }?.release() }
    wakeLock = null
    runCatching { wifiLock?.takeIf { it.isHeld }?.release() }
    wifiLock = null
    super.onDestroy()
  }

  private fun ensureChannel() {
    val nm = getSystemService(NotificationManager::class.java) ?: return
    if (nm.getNotificationChannel(CHANNEL_ID) == null) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, "Keel Live Voice", NotificationManager.IMPORTANCE_LOW).apply {
          description = "Keeps LAN voice session active while the screen is off"
        },
      )
    }
  }

  private fun buildNotification(statusText: String): Notification {
    val openIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val openPending = PendingIntent.getActivity(
      this,
      0,
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val stopIntent = Intent(this, KeelVoiceService::class.java).apply {
      action = ACTION_STOP
    }
    val stopPending = PendingIntent.getService(
      this,
      1,
      stopIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    return Notification.Builder(this, CHANNEL_ID)
      .setContentTitle("Keel Live Voice")
      .setContentText(statusText)
      .setSmallIcon(R.drawable.ic_stat_keel)
      .setContentIntent(openPending)
      .setOngoing(true)
      .addAction(
        Notification.Action.Builder(null, "Stop", stopPending).build(),
      )
      .build()
  }

  companion object {
    const val CHANNEL_ID = "keel_voice"
    const val NOTIF_ID = 4107
    const val LOCK_TIMEOUT_MS = 6L * 60L * 60L * 1000L
    const val ACTION_UPDATE_STATUS = "dev.keel.app.voice.UPDATE_STATUS"
    const val ACTION_STOP = "dev.keel.app.voice.STOP"
    const val EXTRA_STATUS = "status"

    fun start(context: Context, status: String = "Listening — tap to return") {
      val intent = Intent(context, KeelVoiceService::class.java).apply {
        putExtra(EXTRA_STATUS, status)
      }
      runCatching {
        ContextCompat.startForegroundService(context, intent)
      }
    }

    fun updateStatus(context: Context, status: String) {
      val intent = Intent(context, KeelVoiceService::class.java).apply {
        action = ACTION_UPDATE_STATUS
        putExtra(EXTRA_STATUS, status)
      }
      runCatching {
        context.startService(intent)
      }
    }

    fun stop(context: Context) {
      runCatching {
        context.stopService(Intent(context, KeelVoiceService::class.java))
      }
    }
  }
}
