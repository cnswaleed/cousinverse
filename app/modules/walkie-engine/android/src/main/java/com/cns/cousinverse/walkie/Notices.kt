package com.cns.cousinverse.walkie

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent

object Notices {
  const val PLAYING_ID = 41
  const val EXTRA_TAB = "cousinverse_tab"
  private const val CHANNEL_LIVE = "walkie_live"
  private const val CHANNEL_MISSED = "walkie_missed"
  private const val CHANNEL_FAMILY = "family"

  private fun manager(context: Context): NotificationManager {
    val _manager = context.getSystemService(NotificationManager::class.java)
    _manager.createNotificationChannels(
      listOf(
        // Low: the voice itself is the alert.
        NotificationChannel(CHANNEL_LIVE, "Walkie: talking now", NotificationManager.IMPORTANCE_LOW),
        NotificationChannel(CHANNEL_MISSED, "Walkie: missed talks", NotificationManager.IMPORTANCE_DEFAULT),
        NotificationChannel(CHANNEL_FAMILY, "Chat, events and photos", NotificationManager.IMPORTANCE_HIGH)
      )
    )
    return _manager
  }

  private fun builder(context: Context, channel: String, title: String, text: String, tab: String): Notification.Builder {
    val _open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      putExtra(EXTRA_TAB, tab)
    }
    val _pending = _open?.let {
      PendingIntent.getActivity(context, tab.hashCode(), it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    return Notification.Builder(context, channel)
      .setSmallIcon(R.drawable.walkie_notification)
      .setColor(0xFF005B63.toInt())
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(Notification.BigTextStyle().bigText(text))
      .setContentIntent(_pending)
      .setAutoCancel(true)
  }

  fun playing(context: Context, name: String): Notification {
    manager(context)
    return builder(context, CHANNEL_LIVE, name, "Talking on the walkie", "walkie")
      .setOngoing(true)
      .setCategory(Notification.CATEGORY_CALL)
      .build()
  }

  fun missed(context: Context, talkId: Long, name: String) {
    val _notice = builder(context, CHANNEL_MISSED, name, "Talked on the walkie. Tap to listen.", "walkie").build()
    manager(context).notify("talk", talkId.toInt(), _notice)
  }

  fun message(context: Context, title: String, body: String, tab: String?) {
    val _notice = builder(context, CHANNEL_FAMILY, title, body, tab ?: "chat").build()
    manager(context).notify("family", (System.currentTimeMillis() % 1_000_000).toInt(), _notice)
  }
}
