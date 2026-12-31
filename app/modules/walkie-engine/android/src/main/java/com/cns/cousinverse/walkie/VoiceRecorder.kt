package com.cns.cousinverse.walkie

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import kotlin.concurrent.thread

/** Records until [stop] and hands over one encoded frame every 60 ms. */
class VoiceRecorder(
  private val onFrame: (ByteArray, Double) -> Unit,
  private val onEnd: (Boolean) -> Unit
) {
  @Volatile private var _running = true

  fun start() = thread(name = "walkie-recorder", priority = Thread.MAX_PRIORITY) { run() }

  fun stop() {
    _running = false
  }

  @SuppressLint("MissingPermission") // The app checks the microphone permission before it calls startTalking.
  private fun run() {
    var _record: AudioRecord? = null
    var _ok = true
    try {
      val _minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
      _record = AudioRecord(
        MediaRecorder.AudioSource.MIC,
        SAMPLE_RATE,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
        maxOf(_minimum, FRAME_SAMPLES * 2 * 4)
      )
      check(_record.state == AudioRecord.STATE_INITIALIZED) { "The microphone is not available" }
      if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(_record.audioSessionId)?.setEnabled(true)
      if (AutomaticGainControl.isAvailable()) AutomaticGainControl.create(_record.audioSessionId)?.setEnabled(true)
      _record.startRecording()
      val _encoder = Adpcm()
      val _samples = ShortArray(FRAME_SAMPLES)
      while (_running) {
        var _filled = 0
        while (_filled < FRAME_SAMPLES) {
          val _count = _record.read(_samples, _filled, FRAME_SAMPLES - _filled)
          check(_count > 0) { "The microphone stopped ($_count)" }
          _filled += _count
        }
        onFrame(_encoder.encode(_samples), levelOf(_samples))
      }
    } catch (error: Exception) {
      android.util.Log.w("Walkie", "Recording failed", error)
      _ok = false
    } finally {
      try {
        _record?.release()
      } catch (_: Exception) {
      }
      onEnd(_ok)
    }
  }
}
