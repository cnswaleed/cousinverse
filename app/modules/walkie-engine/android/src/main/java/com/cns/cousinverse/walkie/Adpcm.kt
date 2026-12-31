package com.cns.cousinverse.walkie

const val SAMPLE_RATE = 16000
const val FRAME_SAMPLES = 960
const val FRAME_BYTES = 4 + FRAME_SAMPLES / 2

/** IMA ADPCM. The frame layout is shared with server/src/adpcm.js and Adpcm.swift. */
class Adpcm {
  private var _value = 0
  private var _index = 0

  fun encode(samples: ShortArray): ByteArray {
    val _out = ByteArray(FRAME_BYTES)
    _out[0] = _value.toByte()
    _out[1] = (_value shr 8).toByte()
    _out[2] = _index.toByte()
    for (_i in 0 until FRAME_SAMPLES) {
      val _step = STEPS[_index]
      var _diff = samples[_i] - _value
      var _nibble = 0
      if (_diff < 0) {
        _nibble = 8
        _diff = -_diff
      }
      if (_diff >= _step) {
        _nibble = _nibble or 4
        _diff -= _step
      }
      if (_diff >= _step shr 1) {
        _nibble = _nibble or 2
        _diff -= _step shr 1
      }
      if (_diff >= _step shr 2) _nibble = _nibble or 1
      apply(_nibble)
      val _at = 4 + (_i shr 1)
      _out[_at] = (_out[_at].toInt() or if (_i and 1 == 1) _nibble shl 4 else _nibble).toByte()
    }
    return _out
  }

  /** Reads one frame that starts at [offset]. */
  fun decode(data: ByteArray, offset: Int): ShortArray {
    _value = ((data[offset + 1].toInt() shl 8) or (data[offset].toInt() and 0xff)).toShort().toInt()
    _index = (data[offset + 2].toInt() and 0xff).coerceAtMost(88)
    return ShortArray(FRAME_SAMPLES) { i ->
      val _byte = data[offset + 4 + (i shr 1)].toInt()
      apply(if (i and 1 == 1) (_byte shr 4) and 15 else _byte and 15)
      _value.toShort()
    }
  }

  private fun apply(nibble: Int) {
    val _step = STEPS[_index]
    var _diff = _step shr 3
    if (nibble and 4 != 0) _diff += _step
    if (nibble and 2 != 0) _diff += _step shr 1
    if (nibble and 1 != 0) _diff += _step shr 2
    _value = (if (nibble and 8 != 0) _value - _diff else _value + _diff).coerceIn(-32768, 32767)
    _index = (_index + SHIFT[nibble and 7]).coerceIn(0, 88)
  }

  private companion object {
    val SHIFT = intArrayOf(-1, -1, -1, -1, 2, 4, 6, 8)
    val STEPS = intArrayOf(
      7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107,
      118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
      1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894,
      6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
      32767
    )
  }
}

/** Loudness from 0 to 1, for the ring around the speaker. */
fun levelOf(samples: ShortArray): Double {
  var _sum = 0.0
  for (_sample in samples) _sum += _sample.toDouble() * _sample
  return (Math.sqrt(_sum / samples.size) / 6000.0).coerceAtMost(1.0)
}
