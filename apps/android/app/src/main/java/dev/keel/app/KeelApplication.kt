package dev.keel.app

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import dev.keel.app.data.KeelClient
import dev.keel.app.protocol.ClientCommandDto
import dev.keel.app.voice.DictationController
import dev.keel.app.voice.VoiceController

/**
 * Process-scoped holder for Keel's LAN control socket and voice session so
 * Activity pause/recreation or screen-off transitions never tear down active voice.
 */
class KeelApplication : Application() {
  lateinit var client: KeelClient
    private set
  lateinit var voiceController: VoiceController
    private set
  lateinit var dictationController: DictationController
    private set

  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    client = KeelClient()
    voiceController = VoiceController(applicationContext) { transcript ->
      client.send(ClientCommandDto.Chat(text = transcript, source = "voice", sessionId = "meta"))
    }
    dictationController = DictationController()
    registerNetworkReconnectWatcher()
  }

  private fun registerNetworkReconnectWatcher() {
    val cm = getSystemService(ConnectivityManager::class.java) ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        client.reconnectNowIfNeeded()
        voiceController.reconnectNowIfNeeded()
      }

      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
        if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
          client.reconnectNowIfNeeded()
          voiceController.reconnectNowIfNeeded()
        }
      }
    }
    runCatching {
      cm.registerDefaultNetworkCallback(callback)
      networkCallback = callback
    }
  }

  override fun onTerminate() {
    networkCallback?.let { cb ->
      runCatching {
        getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb)
      }
    }
    networkCallback = null
    super.onTerminate()
  }

  companion object {
    lateinit var instance: KeelApplication
      private set
  }
}
