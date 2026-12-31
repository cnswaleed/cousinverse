// Hands the microphone sound to the page in small pieces.
class VoiceInput extends AudioWorkletProcessor {
  process(inputs) {
    const _channel = inputs[0]?.[0];
    if (_channel) this.port.postMessage(_channel.slice());
    return true;
  }
}
registerProcessor('voice-input', VoiceInput);
