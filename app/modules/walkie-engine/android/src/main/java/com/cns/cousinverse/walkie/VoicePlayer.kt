package com.cns.cousinverse.walkie

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** Plays one talk on its own thread. Frames may arrive in a burst or live. */
class VoicePlayer(
  private val attributes: AudioAttributes,
  private val onLevel: (Double) -> Unit,
  private val onDone: (Boolean) -> Unit
) {
  private val _queue = LinkedBlockingQueue<ShortArray>()
  @Volatile private var _stopped = false
  private val _decoder = Adpcm()

  fun start() = thread(name = "walkie-player") { run() }

  /** [packet] is a server packet: 4 bytes of talk number, then one voice frame. */
  fun feed(packet: ByteArray) = _queue.put(_decoder.decode(packet, 4))

  fun finish() = _queue.put(END)

  fun stop() {
    _stopped = true
    _queue.put(END)
  }

  private fun run() {
    var _track: AudioTrack? = null
    var _ok = false
    try {
      val _minimum = AudioTrack.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
      _track = AudioTrack.Builder()
        .setAudioAttributes(attributes)
        .setAudioFormat(
          AudioFormat.Builder()
            .setSampleRate(SAMPLE_RATE)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .build()
        )
        .setBufferSizeInBytes(maxOf(_minimum, FRAME_SAMPLES * 2 * 4))
        .setTransferMode(AudioTrack.MODE_STREAM)
        .build()

      // The chirp warns people that a voice is coming, and hides the network buffer.
      val _chirp = chirp()
      _track.play()
      _track.write(_chirp, 0, _chirp.size)
      var _written = _chirp.size

      while (!_stopped) {
        val _samples = _queue.poll(MAX_WAIT_SECONDS, TimeUnit.SECONDS) ?: break
        if (_samples === END) {
          _ok = !_stopped
          break
        }
        onLevel(levelOf(_samples))
        _written += maxOf(0, _track.write(_samples, 0, _samples.size))
      }
      if (_ok) {
        // A short buffer only starts to sound once it is full or stopped.
        _track.stop()
        val _until = System.currentTimeMillis() + 3000
        while (!_stopped && _track.playbackHeadPosition < _written && System.currentTimeMillis() < _until) Thread.sleep(20)
      }
    } catch (error: Exception) {
      android.util.Log.w("Walkie", "Playback failed", error)
      _ok = false
    } finally {
      try {
        _track?.release()
      } catch (_: Exception) {
      }
      onLevel(0.0)
      onDone(_ok)
    }
  }

  private fun chirp(): ShortArray {
    val _length = SAMPLE_RATE * 260 / 1000
    val _half = SAMPLE_RATE * 80 / 1000
    return ShortArray(_length) { i ->
      if (i >= _half * 2) return@ShortArray 0
      val _frequency = if (i < _half) 880.0 else 1320.0
      val _inside = i % _half
      val _fade = minOf(_inside, _half - _inside, 160) / 160.0
      (Math.sin(2 * Math.PI * _frequency * i / SAMPLE_RATE) * 7000 * _fade).toInt().toShort()
    }
  }

  private companion object {
    val END = ShortArray(0)
    const val MAX_WAIT_SECONDS = 12L
  }
}
