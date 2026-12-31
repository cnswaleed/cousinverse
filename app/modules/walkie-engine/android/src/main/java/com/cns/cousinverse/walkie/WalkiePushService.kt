package com.cns.cousinverse.walkie

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/** Android starts this for a push even when the app was swiped away. */
class WalkiePushService : FirebaseMessagingService() {
  override fun onNewToken(token: String) {
    WalkieEngine.init(this)
    WalkieEngine.uploadDevice()
  }

  override fun onMessageReceived(message: RemoteMessage) {
    WalkieEngine.init(this)
    val _data = message.data
    when (_data["type"]) {
      "walkie" -> {
        val _id = _data["talkId"]?.toLongOrNull() ?: return
        val _name = _data["name"] ?: "A cousin"
        if (!WalkieEngine.isEnabled) return
        val _speaks = WalkieEngine.isVisible || WalkieEngine.canSpeakNow()
        if (!_speaks || !WalkieService.start(this, _name, _id)) Notices.missed(this, _id, _name)
      }
      "notify" -> if (!WalkieEngine.isVisible) {
        Notices.message(this, _data["title"] ?: return, _data["body"] ?: "", _data["tab"])
      }
    }
  }
}
