// IMA ADPCM, 16 kHz mono. The Kotlin and Swift engines use the same frame layout:
//   int16 LE start value | uint8 step index | uint8 0 | 480 bytes, low nibble first
export const SAMPLE_RATE = 16000;
export const FRAME_SAMPLES = 960; // 60 ms
export const FRAME_BYTES = 4 + FRAME_SAMPLES / 2;
export const FRAME_MS = 60;

const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
  1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132,
  7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const INDEX_SHIFT = [-1, -1, -1, -1, 2, 4, 6, 8];

function applyNibble(state, nibble) {
  const _step = STEPS[state.index];
  let _diff = _step >> 3;
  if (nibble & 4) _diff += _step;
  if (nibble & 2) _diff += _step >> 1;
  if (nibble & 1) _diff += _step >> 2;
  const _next = nibble & 8 ? state.value - _diff : state.value + _diff;
  state.value = Math.max(-32768, Math.min(32767, _next));
  state.index = Math.max(0, Math.min(88, state.index + INDEX_SHIFT[nibble & 7]));
}

export function encodeFrame(samples, state) {
  const _out = Buffer.alloc(FRAME_BYTES);
  _out.writeInt16LE(state.value, 0);
  _out[2] = state.index;
  for (let _i = 0; _i < FRAME_SAMPLES; _i++) {
    const _step = STEPS[state.index];
    let _diff = samples[_i] - state.value;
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
    applyNibble(state, _nibble);
    _out[4 + (_i >> 1)] |= _i & 1 ? _nibble << 4 : _nibble;
  }
  return _out;
}

/** Decodes any number of whole frames. Every frame carries its own start state. */
export function decodeFrames(data) {
  const _count = Math.floor(data.length / FRAME_BYTES);
  const _pcm = new Int16Array(_count * FRAME_SAMPLES);
  for (let _f = 0; _f < _count; _f++) {
    const _at = _f * FRAME_BYTES;
    const _state = { value: data.readInt16LE(_at), index: Math.min(88, data[_at + 2]) };
    for (let _i = 0; _i < FRAME_SAMPLES; _i++) {
      const _byte = data[_at + 4 + (_i >> 1)];
      applyNibble(_state, _i & 1 ? _byte >> 4 : _byte & 15);
      _pcm[_f * FRAME_SAMPLES + _i] = _state.value;
    }
  }
  return _pcm;
}
