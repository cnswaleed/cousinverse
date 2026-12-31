import Foundation

let kSampleRate = 16000.0
let kFrameSamples = 960
let kFrameBytes = 4 + kFrameSamples / 2

/// IMA ADPCM. The frame layout is shared with server/src/adpcm.js and Adpcm.kt.
struct Adpcm {
  private var _value = 0
  private var _index = 0

  private static let shift = [-1, -1, -1, -1, 2, 4, 6, 8]
  private static let steps = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107,
    118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
    1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894,
    6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
    32767
  ]

  mutating func encode(_ samples: ArraySlice<Int16>) -> Data {
    var _out = [UInt8](repeating: 0, count: kFrameBytes)
    let _start = UInt16(bitPattern: Int16(_value))
    _out[0] = UInt8(_start & 0xff)
    _out[1] = UInt8(_start >> 8)
    _out[2] = UInt8(_index)
    for (_i, _sample) in samples.enumerated() {
      let _step = Adpcm.steps[_index]
      var _diff = Int(_sample) - _value
      var _nibble = 0
      if _diff < 0 {
        _nibble = 8
        _diff = -_diff
      }
      if _diff >= _step {
        _nibble |= 4
        _diff -= _step
      }
      if _diff >= _step >> 1 {
        _nibble |= 2
        _diff -= _step >> 1
      }
      if _diff >= _step >> 2 { _nibble |= 1 }
      apply(_nibble)
      _out[4 + _i / 2] |= UInt8(_i % 2 == 1 ? _nibble << 4 : _nibble)
    }
    return Data(_out)
  }

  mutating func decode(_ frame: [UInt8]) -> [Float] {
    _value = Int(Int16(bitPattern: UInt16(frame[0]) | UInt16(frame[1]) << 8))
    _index = min(88, Int(frame[2]))
    return (0..<kFrameSamples).map { i in
      let _byte = Int(frame[4 + i / 2])
      apply(i % 2 == 1 ? _byte >> 4 : _byte & 15)
      return Float(_value) / 32768
    }
  }

  private mutating func apply(_ nibble: Int) {
    let _step = Adpcm.steps[_index]
    var _diff = _step >> 3
    if nibble & 4 != 0 { _diff += _step }
    if nibble & 2 != 0 { _diff += _step >> 1 }
    if nibble & 1 != 0 { _diff += _step >> 2 }
    _value = max(-32768, min(32767, nibble & 8 != 0 ? _value - _diff : _value + _diff))
    _index = max(0, min(88, _index + Adpcm.shift[nibble & 7]))
  }
}
