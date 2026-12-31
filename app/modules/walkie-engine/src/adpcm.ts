/** IMA ADPCM. The frame layout is shared with server/src/adpcm.js, Adpcm.kt and Adpcm.swift. */
export const SAMPLE_RATE = 16000;
export const FRAME_SAMPLES = 960;
export const FRAME_BYTES = 4 + FRAME_SAMPLES / 2;

const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
  1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132,
  7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const SHIFT = [-1, -1, -1, -1, 2, 4, 6, 8];

export class Adpcm {
  private _value = 0;
  private _index = 0;

  /** Encodes one frame of samples between -1 and 1. */
  encode(samples: Float32Array): Uint8Array<ArrayBuffer> {
    const _out = new Uint8Array(FRAME_BYTES);
    new DataView(_out.buffer).setInt16(0, this._value, true);
    _out[2] = this._index;
    for (let _i = 0; _i < FRAME_SAMPLES; _i++) {
      const _step = STEPS[this._index];
      let _diff = Math.round(Math.max(-1, Math.min(1, samples[_i])) * 32767) - this._value;
      let _nibble = 0;
      if (_diff < 0) {
        _nibble = 8;
        _diff = -_diff;
      }
      if (_diff >= _step) {
        _nibble |= 4;
        _diff -= _step;
      }
      if (_diff >= _step >> 1) {
        _nibble |= 2;
        _diff -= _step >> 1;
      }
      if (_diff >= _step >> 2) _nibble |= 1;
      this.apply(_nibble);
      _out[4 + (_i >> 1)] |= _i & 1 ? _nibble << 4 : _nibble;
    }
    return _out;
  }

  decode(frame: Uint8Array): Float32Array<ArrayBuffer> {
    this._value = ((frame[0] | (frame[1] << 8)) << 16) >> 16;
    this._index = Math.min(88, frame[2]);
    const _out = new Float32Array(FRAME_SAMPLES);
    for (let _i = 0; _i < FRAME_SAMPLES; _i++) {
      const _byte = frame[4 + (_i >> 1)];
      this.apply(_i & 1 ? _byte >> 4 : _byte & 15);
      _out[_i] = this._value / 32768;
    }
    return _out;
  }

  private apply(nibble: number) {
    const _step = STEPS[this._index];
    let _diff = _step >> 3;
    if (nibble & 4) _diff += _step;
    if (nibble & 2) _diff += _step >> 1;
    if (nibble & 1) _diff += _step >> 2;
    this._value = Math.max(-32768, Math.min(32767, nibble & 8 ? this._value - _diff : this._value + _diff));
    this._index = Math.max(0, Math.min(88, this._index + SHIFT[nibble & 7]));
  }
}

/** Brings microphone sound of any rate to 16 kHz frames. */
export class FrameMaker {
  private _step: number;
  private _position = 0;
  private _sum = 0;
  private _count = 0;
  private _frame = new Float32Array(FRAME_SAMPLES);
  private _filled = 0;

  constructor(rate: number, private _onFrame: (samples: Float32Array) => void) {
    this._step = SAMPLE_RATE / rate;
  }

  push(samples: Float32Array) {
    for (const _sample of samples) {
      this._sum += _sample;
      this._count++;
      this._position += this._step;
      // Averaging the samples in between also softens tones that 16 kHz cannot carry.
      while (this._position >= 1) {
        this._position -= 1;
        this._frame[this._filled++] = this._count ? this._sum / this._count : _sample;
        this._sum = 0;
        this._count = 0;
        if (this._filled === FRAME_SAMPLES) {
          this._onFrame(this._frame);
          this._filled = 0;
        }
      }
    }
  }
}

export function levelOf(samples: Float32Array) {
  let _sum = 0;
  for (const _sample of samples) _sum += _sample * _sample;
  return Math.min(1, Math.sqrt(_sum / samples.length) * 5.4);
}
