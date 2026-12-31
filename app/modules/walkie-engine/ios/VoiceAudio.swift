import AVFoundation

/// Plays one talk. Use from the main thread, after the audio session is active.
final class VoicePlayer {
  private let _engine = AVAudioEngine()
  private let _node = AVAudioPlayerNode()
  private let _format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: kSampleRate, channels: 1, interleaved: false)!
  private var _pending = 0
  private var _held: [[Float]] = []
  private var _started = false
  private var _ending = false
  private var _closed = false
  private let _onDone: (Bool) -> Void

  init(onDone: @escaping (Bool) -> Void) {
    _onDone = onDone
  }

  func start() throws {
    _engine.attach(_node)
    _engine.connect(_node, to: _engine.mainMixerNode, format: _format)
    try _engine.start()
  }

  func feed(_ samples: [Float]) {
    guard !_closed else { return }
    guard _started else {
      _held.append(samples)
      if _held.count >= 4 { flush() } // 240 ms of buffer hides network jitter
      return
    }
    schedule(samples)
  }

  func finish() {
    _ending = true
    if !_started { flush() }
    checkDone()
  }

  func stop() {
    close(ok: false)
  }

  private func flush() {
    _started = true
    _node.play()
    _held.forEach(schedule)
    _held = []
  }

  private func schedule(_ samples: [Float]) {
    guard let _buffer = AVAudioPCMBuffer(pcmFormat: _format, frameCapacity: AVAudioFrameCount(samples.count)),
          let _channel = _buffer.floatChannelData?[0] else { return }
    _buffer.frameLength = AVAudioFrameCount(samples.count)
    for (_i, _sample) in samples.enumerated() { _channel[_i] = _sample }
    _pending += 1
    _node.scheduleBuffer(_buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      DispatchQueue.main.async {
        self?._pending -= 1
        self?.checkDone()
      }
    }
  }

  private func checkDone() {
    if _ending && _pending <= 0 { close(ok: true) }
  }

  private func close(ok: Bool) {
    guard !_closed else { return }
    _closed = true
    _node.stop()
    _engine.stop()
    _onDone(ok)
  }
}

/// Records until stop() and hands over one encoded frame every 60 ms, on the main thread.
final class VoiceRecorder {
  private let _engine = AVAudioEngine()
  private let _queue = DispatchQueue(label: "walkie.recorder")
  private var _codec = Adpcm()
  private var _samples: [Int16] = []
  private let _onFrame: (Data, Double) -> Void

  init(onFrame: @escaping (Data, Double) -> Void) {
    _onFrame = onFrame
  }

  func start() throws {
    let _input = _engine.inputNode
    let _from = _input.outputFormat(forBus: 0)
    guard _from.sampleRate > 0,
          let _to = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: kSampleRate, channels: 1, interleaved: true),
          let _converter = AVAudioConverter(from: _from, to: _to) else {
      throw NSError(domain: "Walkie", code: 1, userInfo: [NSLocalizedDescriptionKey: "The microphone is not available"])
    }
    _input.installTap(onBus: 0, bufferSize: 2048, format: _from) { [weak self] buffer, _ in
      let _capacity = AVAudioFrameCount(Double(buffer.frameLength) * kSampleRate / _from.sampleRate) + 32
      guard let _out = AVAudioPCMBuffer(pcmFormat: _to, frameCapacity: _capacity) else { return }
      var _given = false
      var _error: NSError?
      _converter.convert(to: _out, error: &_error) { _, status in
        if _given {
          status.pointee = .noDataNow
          return nil
        }
        _given = true
        status.pointee = .haveData
        return buffer
      }
      guard _error == nil, let _data = _out.int16ChannelData?[0] else { return }
      let _chunk = Array(UnsafeBufferPointer(start: _data, count: Int(_out.frameLength)))
      self?._queue.async { self?.collect(_chunk) }
    }
    _engine.prepare()
    try _engine.start()
  }

  private func collect(_ chunk: [Int16]) {
    _samples += chunk
    while _samples.count >= kFrameSamples {
      let _frame = _samples[_samples.startIndex..<(_samples.startIndex + kFrameSamples)]
      let _sum = _frame.reduce(0.0) { $0 + Double($1) * Double($1) }
      let _level = min(1, (_sum / Double(kFrameSamples)).squareRoot() / 6000)
      let _data = _codec.encode(_frame)
      _samples.removeFirst(kFrameSamples)
      DispatchQueue.main.async { self._onFrame(_data, _level) }
    }
  }

  func stop() {
    _engine.inputNode.removeTap(onBus: 0)
    _engine.stop()
  }
}
