package com.cns.cousinverse.walkie

import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import com.google.firebase.messaging.FirebaseMessaging
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject

/**
 * The walkie. It lives outside React Native, so a push can start it while the app is closed.
 * All state changes happen on the "walkie" thread.
 */
@SuppressLint("StaticFieldLeak") // Holds the application context only.
object WalkieEngine {
  private data class Talk(val id: Long, val name: String, val replay: Boolean, val woken: Boolean) {
    var received = 0
    var skip = 0
    var ended = false
  }

  private const val TAG = "Walkie"
  private const val WAKE_LIMIT_MS = 25_000L
  private const val LINGER_MS = 6_000L

  private lateinit var _context: Context
  private var _ready = false
  private val _handler by lazy { Handler(HandlerThread("walkie").apply { start() }.looper) }
  private val _http by lazy {
    OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).pingInterval(20, TimeUnit.SECONDS).build()
  }
  private val _prefs by lazy { _context.getSharedPreferences("walkie", Context.MODE_PRIVATE) }
  private val _audio by lazy { _context.getSystemService(Context.AUDIO_SERVICE) as AudioManager }

  private var _socket: WebSocket? = null
  private var _greeted = false
  private var _retries = 0
  private val _queue = ArrayDeque<Talk>()
  private var _current: Talk? = null
  private var _player: VoicePlayer? = null
  private var _recorder: VoiceRecorder? = null
  private var _focus: AudioFocusRequest? = null
  private var _wantsTalk = false
  private var _talking = false
  private var _lastLevelAt = 0L

  @Volatile var isVisible = false
    private set
  @Volatile var needsService = false
    private set
  @Volatile private var _pushReady = false
  @Volatile var listener: ((Map<String, Any?>) -> Unit)? = null
  @Volatile private var _state: Map<String, Any?> = mapOf("phase" to "offline")

  fun init(context: Context) {
    if (_ready) return
    _context = context.applicationContext
    _ready = true
  }

  val isEnabled get() = _ready && _prefs.getBoolean("enabled", false) && _prefs.contains("token")
  fun state(): Map<String, Any?> = _state + mapOf("pushReady" to _pushReady)

  // ---- Called by the app ----

  fun configure(server: String, token: String, deviceId: String) = _handler.post {
    _prefs.edit().putString("server", server.trimEnd('/')).putString("token", token).putString("deviceId", deviceId).apply()
    closeSocket()
    uploadDevice()
    if (isVisible) connect()
  }

  fun clear() = _handler.post {
    stopEverything()
    _prefs.edit().clear().apply()
    emit("offline")
  }

  fun setEnabled(value: Boolean) = _handler.post {
    _prefs.edit().putBoolean("enabled", value).apply()
    if (!value) {
      _queue.clear()
      _player?.stop()
    }
  }

  fun setLoud(value: Boolean) = _handler.post { _prefs.edit().putBoolean("loud", value).apply() }

  fun setVisible(value: Boolean) {
    isVisible = value
    _handler.post {
      if (value) {
        _handler.removeCallbacks(_goIdle)
        connect()
      } else {
        stopTalkingNow()
        scheduleIdle()
      }
    }
  }

  fun startTalking() = _handler.post {
    if (_talking || _wantsTalk) return@post
    val _playing = _current
    if (_playing != null && !_playing.ended && !_playing.replay) {
      return@post emit("receiving", _playing, error = "${_playing.name} is talking. Wait for the end.")
    }
    if (!_greeted) {
      connect()
      return@post emit("connecting", error = "Still connecting. Try again in a moment.")
    }
    _player?.stop()
    _wantsTalk = true
    emit("requesting")
    send("floor")
  }

  fun stopTalking() = _handler.post { stopTalkingNow() }

  fun replay(id: Long, name: String) = _handler.post {
    if (_talking || _wantsTalk) return@post
    _queue.removeAll { it.id == id }
    _queue.addFirst(Talk(id, name, replay = true, woken = false))
    if (_current != null) _player?.stop() else pump()
    connect()
  }

  fun stopPlaying() = _handler.post {
    _queue.clear()
    _player?.stop()
  }

  // ---- Called by the push service ----

  /** The phone was woken by a push. Returns false when it must stay silent. */
  fun canSpeakNow(): Boolean {
    if (_audio.mode != AudioManager.MODE_NORMAL) return false // in a phone call
    if (_audio.getStreamVolume(stream()) == 0) return false
    val _filter = _context.getSystemService(NotificationManager::class.java).currentInterruptionFilter
    return _filter == NotificationManager.INTERRUPTION_FILTER_ALL || _filter == NotificationManager.INTERRUPTION_FILTER_UNKNOWN
  }

  fun wake(id: Long, name: String) = _handler.post {
    needsService = true
    enqueue(Talk(id, name, replay = false, woken = true))
    connect()
    _handler.postDelayed({
      // No network, or the talk never arrived: say so instead of failing silently.
      if (_current?.id == id && _current?.received == 0 || _queue.any { it.id == id && _current == null }) {
        Notices.missed(_context, id, name)
        _queue.removeAll { it.id == id }
        if (_current?.id == id) _player?.stop()
        scheduleIdle()
      }
    }, WAKE_LIMIT_MS)
    scheduleIdle()
  }

  // ---- Connection ----

  private fun connect() {
    if (_socket != null) return
    val _server = _prefs.getString("server", null) ?: return
    val _token = _prefs.getString("token", null) ?: return
    if (_current == null) emit("connecting")
    val _request = try {
      Request.Builder().url("${_server.replaceFirst("http", "ws")}/ws/walkie").build()
    } catch (error: IllegalArgumentException) {
      return emit("offline", error = "The server address is not right.")
    }
    _socket = _http.newWebSocket(_request, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        val _hello = JSONObject().put("t", "hello").put("token", _token).put("deviceId", _prefs.getString("deviceId", ""))
        webSocket.send(_hello.toString())
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        _handler.post { if (webSocket === _socket) onControl(JSONObject(text)) }
      }

      override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        _handler.post { if (webSocket === _socket) onVoice(bytes.toByteArray()) }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(1000, null)
        _handler.post { onLost(webSocket, code) }
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        _handler.post { onLost(webSocket, 0) }
      }
    })
  }

  private fun onLost(socket: WebSocket, code: Int) {
    if (socket !== _socket) return
    _socket = null
    _greeted = false
    if (_wantsTalk || _talking) endRecording()
    if (code == 4001) {
      // Signed out or removed from the family.
      stopEverything()
      _prefs.edit().remove("token").apply()
      return emit("signedOut")
    }
    if (_current == null) emit("connecting", error = "No connection to the family server.")
    if (isVisible || _current != null || _queue.isNotEmpty()) {
      val _wait = minOf(500L shl minOf(_retries, 5), 12_000L)
      _retries++
      _handler.removeCallbacks(_reconnect)
      _handler.postDelayed(_reconnect, _wait)
    }
  }

  private val _reconnect = Runnable { if (isVisible || _current != null || _queue.isNotEmpty()) connect() }

  private fun closeSocket() {
    val _old = _socket
    _socket = null
    _greeted = false
    _old?.close(1000, null)
  }

  private fun send(type: String, talkId: Long? = null) {
    val _message = JSONObject().put("t", type)
    if (talkId != null) _message.put("talkId", talkId)
    _socket?.send(_message.toString())
  }

  private fun onControl(message: JSONObject) {
    val _id = message.optLong("talkId")
    when (message.optString("t")) {
      "ready" -> {
        _greeted = true
        _retries = 0
        val _playing = _current
        if (_playing == null) {
          emit("ready")
          pump()
        } else if (!_playing.ended) {
          // The line dropped mid-talk. The server starts over, so skip what was already played.
          _playing.skip = _playing.received
          _playing.received = 0
          send("play", _playing.id)
        }
      }
      "talk" -> {
        send("ack", _id)
        if (_prefs.getBoolean("enabled", false)) enqueue(Talk(_id, message.optString("name"), replay = false, woken = false))
      }
      "talk_end", "gone" -> {
        val _playing = _current ?: return
        if (_playing.id != _id) return
        _playing.ended = true
        _player?.finish()
      }
      "granted" -> {
        if (!_wantsTalk) return send("end") // The button was released before the answer came.
        beginRecording()
      }
      "busy" -> {
        _wantsTalk = false
        emit("ready", error = "${message.optString("name")} is talking. Wait for the end.")
      }
      "cut" -> {
        endRecording()
        val _why = if (message.optString("reason") == "limit") "One minute is the limit. Press again to go on." else null
        emit("ready", error = _why)
      }
    }
  }

  private fun onVoice(packet: ByteArray) {
    val _playing = _current ?: return
    if (packet.size != 4 + FRAME_BYTES) return
    val _id = ((packet[0].toLong() and 0xff) shl 24) or ((packet[1].toLong() and 0xff) shl 16) or
      ((packet[2].toLong() and 0xff) shl 8) or (packet[3].toLong() and 0xff)
    if (_id != _playing.id) return
    _playing.received++
    if (_playing.received > _playing.skip) _player?.feed(packet)
  }

  // ---- Playing ----

  private fun enqueue(talk: Talk) {
    if (talk.id == _current?.id || _queue.any { it.id == talk.id } || wasPlayed(talk.id)) return
    _queue.addLast(talk)
    pump()
  }

  private fun pump() {
    if (_current != null || _wantsTalk || _talking || !_greeted) return
    val _talk = _queue.removeFirstOrNull() ?: return scheduleIdle()
    if (!takeFocus()) {
      Notices.missed(_context, _talk.id, _talk.name)
      return pump()
    }
    _handler.removeCallbacks(_goIdle)
    _current = _talk
    if (!_talk.replay) markPlayed(_talk.id)
    needsService = true
    WalkieService.start(_context, _talk.name)
    val _new = VoicePlayer(attributes(), ::onLevel) { ok -> _handler.post { onPlayed(_talk, ok) } }
    _player = _new
    _new.start()
    emit("receiving", _talk)
    send("play", _talk.id)
  }

  private fun onPlayed(talk: Talk, ok: Boolean) {
    if (_current !== talk) return
    if (ok && talk.received > 0) send("heard", talk.id)
    else if (!ok && talk.woken && !isVisible && talk.received == 0) Notices.missed(_context, talk.id, talk.name)
    _current = null
    _player = null
    dropFocus()
    if (_wantsTalk || _talking) return
    emit(if (_greeted) "ready" else "connecting")
    if (_queue.isEmpty()) scheduleIdle() else pump()
  }

  private fun stream() = if (_prefs.getBoolean("loud", false)) AudioManager.STREAM_ALARM else AudioManager.STREAM_MUSIC

  private fun attributes(): AudioAttributes = AudioAttributes.Builder()
    .setUsage(if (_prefs.getBoolean("loud", false)) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_MEDIA)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()

  private fun takeFocus(): Boolean {
    val _request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
      .setAudioAttributes(attributes())
      .setOnAudioFocusChangeListener({ change -> if (change == AudioManager.AUDIOFOCUS_LOSS) stopPlaying() }, _handler)
      .build()
    // While the app is closed its service must be running before Android hands out audio focus.
    if (_audio.requestAudioFocus(_request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
    _focus = _request
    return true
  }

  private fun dropFocus() {
    _focus?.let { _audio.abandonAudioFocusRequest(it) }
    _focus = null
  }

  private fun played(): List<Long> {
    val _list = JSONArray(_prefs.getString("played", "[]"))
    return List(_list.length()) { _list.getLong(it) }
  }

  private fun wasPlayed(id: Long) = id in played()

  private fun markPlayed(id: Long) {
    _prefs.edit().putString("played", JSONArray((played() + id).takeLast(60)).toString()).apply()
  }

  // ---- Talking ----

  private fun beginRecording() {
    _wantsTalk = false
    _talking = true
    lateinit var _mine: VoiceRecorder
    _mine = VoiceRecorder(
      { frame, level ->
        _handler.post {
          if (_recorder === _mine) {
            _socket?.send(frame.toByteString())
            onLevel(level)
          }
        }
      },
      { ok ->
        _handler.post {
          if (_recorder === _mine) {
            endRecording()
            send("end")
            emit("ready", error = if (ok) null else "The microphone is busy or blocked.")
            pump()
          }
        }
      }
    )
    _recorder = _mine
    _mine.start()
    emit("talking")
  }

  private fun stopTalkingNow() {
    if (_wantsTalk) {
      _wantsTalk = false
      emit("ready")
      pump()
    }
    // The recorder sends its last frame first; its onEnd then releases the line.
    _recorder?.stop()
  }

  private fun endRecording() {
    _wantsTalk = false
    _talking = false
    val _old = _recorder
    _recorder = null
    _old?.stop()
  }

  // ---- Going quiet ----

  private val _goIdle = Runnable {
    if (_current == null && _queue.isEmpty()) {
      needsService = false
      WalkieService.finish()
      if (!isVisible) closeSocket()
    }
  }

  private fun scheduleIdle() {
    if (_current != null || _queue.isNotEmpty()) return
    _handler.removeCallbacks(_goIdle)
    // Stay a moment: an answer usually follows.
    _handler.postDelayed(_goIdle, if (isVisible) 500 else LINGER_MS)
  }

  private fun stopEverything() {
    _queue.clear()
    _player?.stop()
    endRecording()
    closeSocket()
    scheduleIdle()
  }

  // ---- Telling the app and the server ----

  private fun onLevel(level: Double) {
    val _now = System.currentTimeMillis()
    if (level > 0 && _now - _lastLevelAt < 100) return
    _lastLevelAt = _now
    listener?.invoke(mapOf("level" to level))
  }

  private fun emit(phase: String, talk: Talk? = null, error: String? = null) {
    _state = mapOf("phase" to phase, "name" to talk?.name, "talkId" to talk?.id?.toDouble(), "error" to error)
    listener?.invoke(state())
  }

  /** Sends this phone's push address to the family server. */
  fun uploadDevice() {
    try {
      FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
        _pushReady = task.isSuccessful
        putDevice(if (task.isSuccessful) task.result else null)
      }
    } catch (error: IllegalStateException) {
      Log.w(TAG, "Firebase is not set up in this build, so a closed app cannot be woken")
      _pushReady = false
      putDevice(null)
    }
  }

  private fun putDevice(pushToken: String?) {
    val _server = _prefs.getString("server", null) ?: return
    val _token = _prefs.getString("token", null) ?: return
    val _body = JSONObject()
      .put("deviceId", _prefs.getString("deviceId", ""))
      .put("platform", "android")
      .put("pushToken", pushToken ?: JSONObject.NULL)
    val _request = Request.Builder()
      .url("$_server/api/devices")
      .header("authorization", "Bearer $_token")
      .put(_body.toString().toRequestBody("application/json".toMediaType()))
      .build()
    _http.newCall(_request).enqueue(object : Callback {
      override fun onFailure(call: Call, e: java.io.IOException) {
        Log.w(TAG, "Could not register this phone", e)
        _handler.postDelayed({ if (isVisible) uploadDevice() }, 20_000)
      }

      override fun onResponse(call: Call, response: Response) = response.close()
    })
  }
}
