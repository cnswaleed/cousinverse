package com.cns.cousinverse.walkie

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log

/** Keeps the phone awake and lets Android play the voice while the app is closed. */
class WalkieService : Service() {
  private var _wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    _instance = this
    _wakeLock = (getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cousinverse:walkie")
      .apply { setReferenceCounted(false) }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val _name = intent?.getStringExtra(EXTRA_NAME) ?: "The Cousinverse"
    try {
      val _notification = Notices.playing(this, _name)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(Notices.PLAYING_ID, _notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
      } else {
        startForeground(Notices.PLAYING_ID, _notification)
      }
    } catch (error: Exception) {
      Log.w("Walkie", "Android refused the background service", error)
      stopSelf()
      return START_NOT_STICKY
    }
    _wakeLock?.acquire(3 * 60_000L)
    WalkieEngine.init(this)
    val _talkId = intent?.getLongExtra(EXTRA_TALK, 0L) ?: 0L
    // Only now is the app allowed to take the audio, so the talk starts from here.
    if (_talkId > 0) WalkieEngine.wake(_talkId, _name) else if (!WalkieEngine.needsService) end()
    return START_NOT_STICKY
  }

  private fun end() {
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    if (_instance === this) _instance = null
    _wakeLock?.release()
    super.onDestroy()
  }

  companion object {
    private const val EXTRA_NAME = "name"
    private const val EXTRA_TALK = "talkId"
    @Volatile private var _instance: WalkieService? = null

    /** Returns false when Android does not allow the service to start now. */
    fun start(context: Context, name: String, wakeTalkId: Long = 0L): Boolean = try {
      val _intent = Intent(context, WalkieService::class.java).putExtra(EXTRA_NAME, name).putExtra(EXTRA_TALK, wakeTalkId)
      context.startForegroundService(_intent)
      true
    } catch (error: IllegalStateException) {
      Log.w("Walkie", "Background start not allowed", error)
      false
    }

    fun finish() {
      Handler(Looper.getMainLooper()).post { if (!WalkieEngine.needsService) _instance?.end() }
    }
  }
}
