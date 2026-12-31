import { Mp3Encoder } from '@breezystack/lamejs';
import { decodeFrames, SAMPLE_RATE } from './adpcm.js';

/** MP3 is what WhatsApp shows as a playable voice clip, on both Android and iPhone. */
export function toMp3(adpcm) {
  const _pcm = decodeFrames(adpcm);
  const _encoder = new Mp3Encoder(1, SAMPLE_RATE, 48);
  const _parts = [];
  for (let _at = 0; _at < _pcm.length; _at += 1152) _parts.push(Buffer.from(_encoder.encodeBuffer(_pcm.subarray(_at, _at + 1152))));
  _parts.push(Buffer.from(_encoder.flush()));
  return Buffer.concat(_parts);
}
