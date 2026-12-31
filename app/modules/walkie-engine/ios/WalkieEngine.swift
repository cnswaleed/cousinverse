import AVFoundation
import PushToTalk
import UIKit
import UserNotifications

/// The walkie. Apple's PushToTalk framework starts the app for it, even after a force quit or a restart.
/// Everything here runs on the main thread.
final class WalkieEngine: NSObject {
  static let shared = WalkieEngine()

  private final class Talk {
    let id: Int
    let name: String
    let replay: Bool
    var received = 0
    var skip = 0
    var ended = false
    var playing = false

    init(id: Int, name: String, replay: Bool) {
      self.id = id
      self.name = name
      self.replay = replay
    }
  }

  var listener: (([String: Any?]) -> Void)?
  /// False in builds signed with a free Apple ID. Those talk and listen only while the app is open.
  private let _closedAppAllowed = Bundle.main.object(forInfoDictionaryKey: "WalkieClosedApp") as? Bool ?? true
  var openTab: String?
  private var _state: [String: Any?] = ["phase": "offline"]

  private var _manager: PTChannelManager?
  private var _creatingManager = false
  private var _wantsJoin = false
  private var _joined = false
  private var _sessionActive = false
  private var _ownSession = false
  private var _pressed = false
  private var _askedToTransmit = false
  // Kept between launches: a push may start the app before iOS repeats a token.
  private var _pttToken: String? {
    get { UserDefaults.standard.string(forKey: "walkie.pttToken") }
    set { UserDefaults.standard.set(newValue, forKey: "walkie.pttToken") }
  }
  private var _alertToken: String? {
    get { UserDefaults.standard.string(forKey: "walkie.alertToken") }
    set { UserDefaults.standard.set(newValue, forKey: "walkie.alertToken") }
  }

  private var _session: URLSession?
  private var _socket: URLSessionWebSocketTask?
  private var _greeted = false
  private var _retries = 0
  private var _pingTimer: Timer?

  private var _queue: [Talk] = []
  private var _current: Talk?
  private var _player: VoicePlayer?
  private var _codec = Adpcm()
  private var _recorder: VoiceRecorder?
  private var _wantsTalk = false
  private var _granted = false
  private var _lastLevelAt = Date.distantPast
  private var _visible = false
  private var _background: UIBackgroundTaskIdentifier = .invalid

  // MARK: - Start

  /// Must run on every launch, including launches caused by a push.
  func boot() {
    let _center = NotificationCenter.default
    _center.addObserver(self, selector: #selector(appShown), name: UIApplication.didBecomeActiveNotification, object: nil)
    _center.addObserver(self, selector: #selector(appHidden), name: UIApplication.didEnterBackgroundNotification, object: nil)
    if WalkieStore.enabled && WalkieStore.token != nil { createManager() }
  }

  @objc private func appShown() {
    _visible = true
    connect()
    if WalkieStore.enabled && WalkieStore.token != nil { join() }
  }

  @objc private func appHidden() {
    _visible = false
    scheduleIdle()
  }

  private func createManager() {
    guard _closedAppAllowed, _manager == nil, !_creatingManager else { return }
    _creatingManager = true
    prepareSession()
    PTChannelManager.channelManager(delegate: self, restorationDelegate: self) { [weak self] manager, error in
      DispatchQueue.main.async {
        guard let self else { return }
        self._creatingManager = false
        self._manager = manager
        if let error { NSLog("[Walkie] Push to Talk is not available: \(error.localizedDescription)") }
        self._joined = manager?.activeChannelUUID != nil
        if self._wantsJoin { self.join() }
        self.pump()
      }
    }
  }

  /// iOS lets people join only while the app is open. After that the channel survives restarts.
  private func join() {
    _wantsJoin = true
    guard let _manager else { return createManager() }
    guard _visible, _manager.activeChannelUUID == nil else {
      _joined = _manager.activeChannelUUID != nil
      return
    }
    _manager.requestJoinChannel(channelUUID: WalkieStore.channelUUID, descriptor: descriptor())
  }

  private func leave() {
    _wantsJoin = false
    if let _uuid = _manager?.activeChannelUUID { _manager?.leaveChannel(channelUUID: _uuid) }
  }

  private func descriptor() -> PTChannelDescriptor {
    PTChannelDescriptor(name: "The Cousinverse", image: nil)
  }

  private func prepareSession() {
    // The category only. Push to Talk switches the session on and off.
    try? AVAudioSession.sharedInstance().setCategory(
      .playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth, .duckOthers])
  }

  // MARK: - Called by the app

  func state() -> [String: Any?] {
    var _copy = _state
    _copy["pushReady"] = _joined && _pttToken != nil
    return _copy
  }

  func configure(server: String, token: String, deviceId: String) {
    WalkieStore.server = server.hasSuffix("/") ? String(server.dropLast()) : server
    WalkieStore.token = token
    WalkieStore.deviceId = deviceId
    closeSocket()
    if _closedAppAllowed { UIApplication.shared.registerForRemoteNotifications() }
    uploadDevice()
    if UIApplication.shared.applicationState == .active { appShown() }
  }

  func clear() {
    leave()
    stopEverything()
    WalkieStore.token = nil
    WalkieStore.enabled = false
    WalkieStore.played = []
    emit("offline")
  }

  func setEnabled(_ value: Bool) {
    WalkieStore.enabled = value
    if value {
      if WalkieStore.token != nil { join() }
    } else {
      _queue = []
      _player?.stop()
      leave()
    }
  }

  func startTalking() {
    guard !_wantsTalk else { return }
    if let _current, !_current.ended, !_current.replay {
      return emit("receiving", _current, error: "\(_current.name) is talking. Wait for the end.")
    }
    guard _greeted else {
      connect()
      return emit("connecting", error: "Still connecting. Try again in a moment.")
    }
    stopCurrent()
    _pressed = true
    if let _uuid = _manager?.activeChannelUUID {
      _askedToTransmit = true
      emit("requesting")
      _manager?.requestBeginTransmitting(channelUUID: _uuid)
    } else {
      // Walkie off, or Push to Talk refused: talking still works while the app is open.
      activateOwnSession()
      beginTalk()
    }
  }

  func stopTalking() {
    _pressed = false
    if let _uuid = _manager?.activeChannelUUID, !_ownSession {
      _manager?.stopTransmitting(channelUUID: _uuid)
    }
    endTalk(tellServer: true)
  }

  func replay(id: Int, name: String) {
    guard !_wantsTalk else { return }
    _queue.removeAll { $0.id == id }
    _queue.insert(Talk(id: id, name: name, replay: true), at: 0)
    connect()
    if _current != nil { stopCurrent() }
    pump()
  }

  func stopPlaying() {
    _queue = []
    stopCurrent()
  }

  // MARK: - Connection

  private func connect() {
    guard _socket == nil, let _server = WalkieStore.server, let _token = WalkieStore.token else { return }
    guard let _url = URL(string: _server.replacingOccurrences(of: "http", with: "ws", options: .anchored) + "/ws/walkie") else {
      return emit("offline", error: "The server address is not right.")
    }
    if _current == nil && !_wantsTalk { emit("connecting") }
    if _session == nil { _session = URLSession(configuration: .default, delegate: nil, delegateQueue: .main) }
    let _task = _session!.webSocketTask(with: _url)
    _socket = _task
    _task.resume()
    sendJson(["t": "hello", "token": _token, "deviceId": WalkieStore.deviceId ?? ""])
    listen(_task)
    _pingTimer?.invalidate()
    _pingTimer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self, weak _task] _ in
      guard let _task else { return }
      _task.sendPing { error in
        if error != nil { DispatchQueue.main.async { self?.lost(_task) } }
      }
    }
  }

  private func listen(_ task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      DispatchQueue.main.async {
        guard let self, self._socket === task else { return }
        switch result {
        case .success(.string(let text)):
          if let _json = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] { self.onControl(_json) }
          self.listen(task)
        case .success(.data(let data)):
          self.onVoice([UInt8](data))
          self.listen(task)
        case .success:
          self.listen(task)
        case .failure:
          self.lost(task)
        }
      }
    }
  }

  private func lost(_ task: URLSessionWebSocketTask) {
    guard _socket === task else { return }
    let _code = task.closeCode.rawValue
    task.cancel()
    _socket = nil
    _greeted = false
    if _wantsTalk { finishTransmission() }
    if _code == 4001 {
      // Signed out or removed from the family.
      clear()
      return emit("signedOut")
    }
    if _current == nil { emit("connecting", error: "No connection to the family server.") }
    guard needsConnection else { return }
    let _wait = min(0.5 * pow(2, Double(min(_retries, 5))), 12)
    _retries += 1
    DispatchQueue.main.asyncAfter(deadline: .now() + _wait) { [weak self] in
      if self?.needsConnection == true { self?.connect() }
    }
  }

  private var needsConnection: Bool { _visible || _wantsTalk || _current != nil || !_queue.isEmpty }

  private func closeSocket() {
    _pingTimer?.invalidate()
    let _old = _socket
    _socket = nil
    _greeted = false
    _old?.cancel(with: .normalClosure, reason: nil)
  }

  private func sendJson(_ message: [String: Any]) {
    guard let _data = try? JSONSerialization.data(withJSONObject: message), let _text = String(data: _data, encoding: .utf8) else { return }
    _socket?.send(.string(_text)) { _ in }
  }

  private func onControl(_ message: [String: Any]) {
    let _id = message["talkId"] as? Int ?? 0
    let _name = message["name"] as? String ?? "A cousin"
    switch message["t"] as? String {
    case "ready":
      _greeted = true
      _retries = 0
      if _wantsTalk {
        sendJson(["t": "floor"]) // Talking began from the lock screen, before the line was up.
      } else if let _current, _current.playing, !_current.ended {
        // The line dropped mid-talk. The server starts over, so skip what was already played.
        _current.skip = _current.received
        _current.received = 0
        sendJson(["t": "play", "talkId": _current.id])
      } else if _current == nil {
        emit("ready")
        pump()
      } else {
        playIfReady()
      }
    case "talk":
      sendJson(["t": "ack", "talkId": _id])
      if WalkieStore.enabled { enqueue(Talk(id: _id, name: _name, replay: false)) }
    case "talk_end", "gone":
      guard let _current, _current.id == _id else { return }
      _current.ended = true
      _player?.finish()
    case "granted":
      guard _wantsTalk else { return sendJson(["t": "end"]) } // Released before the answer came.
      _granted = true
      recordIfReady()
    case "busy":
      finishTransmission()
      emit("ready", error: "\(_name) is talking. Wait for the end.")
    case "cut":
      finishTransmission()
      emit("ready", error: message["reason"] as? String == "limit" ? "One minute is the limit. Press again to go on." : nil)
    default:
      break
    }
  }

  private func onVoice(_ packet: [UInt8]) {
    guard let _current, packet.count == 4 + kFrameBytes else { return }
    let _id = packet[0..<4].reduce(0) { $0 << 8 | Int($1) }
    guard _id == _current.id else { return }
    _current.received += 1
    guard _current.received > _current.skip else { return }
    let _samples = _codec.decode(Array(packet[4...]))
    _player?.feed(_samples)
    let _sum = _samples.reduce(0.0) { $0 + Double($1) * Double($1) }
    onLevel(min(1, (_sum / Double(_samples.count)).squareRoot() * 5.4))
  }

  // MARK: - Playing

  private func enqueue(_ talk: Talk) {
    guard talk.id != _current?.id, !_queue.contains(where: { $0.id == talk.id }), !WalkieStore.played.contains(talk.id) else { return }
    _queue.append(talk)
    pump()
  }

  private func pump() {
    guard _current == nil, !_wantsTalk else { return }
    guard !_queue.isEmpty else {
      if let _uuid = _manager?.activeChannelUUID { _manager?.setActiveRemoteParticipant(nil, channelUUID: _uuid) { _ in } }
      releaseOwnSession()
      return scheduleIdle()
    }
    let _talk = _queue.removeFirst()
    _current = _talk
    if !_talk.replay { WalkieStore.played += [_talk.id] }
    holdBackground()
    emit("receiving", _talk)
    if let _manager, let _uuid = _manager.activeChannelUUID {
      // The system switches the audio on, then calls didActivate.
      _manager.setActiveRemoteParticipant(PTParticipant(name: _talk.name, image: nil), channelUUID: _uuid) { [weak self] error in
        guard let error else { return }
        NSLog("[Walkie] Speaker refused: \(error.localizedDescription)")
        DispatchQueue.main.async {
          guard let self, self._current === _talk, !_talk.playing else { return }
          self.played(_talk, ok: false)
        }
      }
    } else if _visible {
      activateOwnSession()
    }
    playIfReady()
    DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in
      guard let self, self._current === _talk, _talk.received == 0 else { return }
      self.notifyMissed(_talk)
      if let _player = self._player { _player.stop() } else { self.played(_talk, ok: false) }
    }
  }

  /// Needs all three: a talk, the audio switched on, and the line up.
  private func playIfReady() {
    guard let _current, !_current.playing, _greeted, _sessionActive || _ownSession else { return }
    _current.playing = true
    let _new = VoicePlayer { [weak self] ok in self?.played(_current, ok: ok) }
    _player = _new
    do {
      try _new.start()
      sendJson(["t": "play", "talkId": _current.id])
    } catch {
      NSLog("[Walkie] Playback failed: \(error.localizedDescription)")
      notifyMissed(_current)
      _new.stop()
    }
  }

  private func played(_ talk: Talk, ok: Bool) {
    guard _current === talk else { return }
    if ok && talk.received > 0 { sendJson(["t": "heard", "talkId": talk.id]) }
    _current = nil
    _player = nil
    onLevel(0)
    if !_wantsTalk { emit(_greeted ? "ready" : "connecting") }
    pump()
  }

  private func stopCurrent() {
    guard let _current else { return }
    if let _player { _player.stop() } else { played(_current, ok: false) }
  }

  private func notifyMissed(_ talk: Talk) {
    guard !_visible else { return }
    let _content = UNMutableNotificationContent()
    _content.title = talk.name
    _content.body = "Talked on the walkie. Tap to listen."
    _content.userInfo = ["tab": "walkie"]
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "talk-\(talk.id)", content: _content, trigger: nil))
  }

  // MARK: - Talking

  private func beginTalk() {
    _wantsTalk = true
    _granted = false
    emit("requesting")
    if _greeted { sendJson(["t": "floor"]) } else { connect() }
  }

  private func recordIfReady() {
    guard _wantsTalk, _granted, _recorder == nil, _sessionActive || _ownSession else { return }
    let _new = VoiceRecorder { [weak self] frame, level in
      guard let self, self._recorder != nil else { return }
      self._socket?.send(.data(frame)) { _ in }
      self.onLevel(level)
    }
    do {
      try _new.start()
      _recorder = _new
      emit("talking")
    } catch {
      NSLog("[Walkie] Recording failed: \(error.localizedDescription)")
      sendJson(["t": "end"])
      finishTransmission()
      emit("ready", error: "The microphone is busy or blocked.")
    }
  }

  private func endTalk(tellServer: Bool) {
    guard _wantsTalk else { return }
    // Without a grant there is nothing to end yet; "granted" answers with "end" by itself.
    if tellServer && _granted { sendJson(["t": "end"]) }
    _wantsTalk = false
    _granted = false
    _recorder?.stop()
    _recorder = nil
    onLevel(0)
    releaseOwnSession()
    emit(_greeted ? "ready" : "connecting")
    pump()
  }

  private func finishTransmission() {
    if let _uuid = _manager?.activeChannelUUID, !_ownSession { _manager?.stopTransmitting(channelUUID: _uuid) }
    endTalk(tellServer: false)
  }

  // MARK: - Audio session without Push to Talk

  private func activateOwnSession() {
    prepareSession()
    _ownSession = (try? AVAudioSession.sharedInstance().setActive(true)) != nil
  }

  private func releaseOwnSession() {
    guard _ownSession, _current == nil, !_wantsTalk else { return }
    _ownSession = false
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  // MARK: - Going quiet

  private func holdBackground() {
    guard _background == .invalid else { return }
    _background = UIApplication.shared.beginBackgroundTask(withName: "walkie") { [weak self] in self?.dropBackground() }
  }

  private func dropBackground() {
    guard _background != .invalid else { return }
    UIApplication.shared.endBackgroundTask(_background)
    _background = .invalid
  }

  private func scheduleIdle() {
    guard !_visible else { return dropBackground() }
    holdBackground()
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
      guard let self, !self.needsConnection else { return }
      self.closeSocket()
      self.dropBackground()
    }
  }

  private func stopEverything() {
    _queue = []
    stopCurrent()
    finishTransmission()
    closeSocket()
  }

  // MARK: - Telling the app and the server

  private func onLevel(_ level: Double) {
    guard level == 0 || Date().timeIntervalSince(_lastLevelAt) > 0.1 else { return }
    _lastLevelAt = Date()
    listener?(["level": level])
  }

  private func emit(_ phase: String, _ talk: Talk? = nil, error: String? = nil) {
    _state = ["phase": phase, "name": talk?.name, "talkId": talk?.id, "error": error]
    listener?(state())
  }

  func setAlertToken(_ token: Data) {
    _alertToken = token.map { String(format: "%02x", $0) }.joined()
    uploadDevice()
  }

  private func uploadDevice() {
    guard let _server = WalkieStore.server, let _token = WalkieStore.token, let _url = URL(string: _server + "/api/devices") else { return }
    // Until iOS has handed over a token there is nothing to register, and a blank would erase the old one.
    guard _pttToken != nil || _alertToken != nil || !WalkieStore.enabled else { return }
    var _request = URLRequest(url: _url)
    _request.httpMethod = "PUT"
    _request.setValue("Bearer \(_token)", forHTTPHeaderField: "authorization")
    let _body: [String: Any] = [
      "deviceId": WalkieStore.deviceId ?? "", "platform": "ios",
      "pushToken": (_alertToken as Any?) ?? NSNull(), "pttToken": (_pttToken as Any?) ?? NSNull()
    ]
    _request.httpBody = try? JSONSerialization.data(withJSONObject: _body)
    URLSession.shared.dataTask(with: _request) { [weak self] _, _, error in
      guard error != nil else { return }
      DispatchQueue.main.asyncAfter(deadline: .now() + 20) { if self?._visible == true { self?.uploadDevice() } }
    }.resume()
  }
}

// MARK: - Push to Talk

extension WalkieEngine: PTChannelManagerDelegate, PTChannelRestorationDelegate {
  func channelDescriptor(restoredChannelUUID channelUUID: UUID) -> PTChannelDescriptor {
    descriptor()
  }

  func channelManager(_ channelManager: PTChannelManager, didJoinChannel channelUUID: UUID, reason: PTChannelJoinReason) {
    DispatchQueue.main.async {
      self._joined = true
      self.listener?(self.state())
    }
  }

  func channelManager(_ channelManager: PTChannelManager, didLeaveChannel channelUUID: UUID, reason: PTChannelLeaveReason) {
    DispatchQueue.main.async {
      self._joined = false
      self._pttToken = nil
      self._sessionActive = false
      self.uploadDevice()
      self.listener?(self.state())
    }
  }

  func channelManager(_ channelManager: PTChannelManager, failedToJoinChannel channelUUID: UUID, error: Error) {
    NSLog("[Walkie] Could not join: \(error.localizedDescription)")
    DispatchQueue.main.async {
      self._joined = channelManager.activeChannelUUID != nil
      self.listener?(self.state())
    }
  }

  func channelManager(_ channelManager: PTChannelManager, receivedEphemeralPushToken pushToken: Data) {
    DispatchQueue.main.async {
      self._pttToken = pushToken.map { String(format: "%02x", $0) }.joined()
      self.uploadDevice()
      self.listener?(self.state())
    }
  }

  func incomingPushResult(channelManager: PTChannelManager, channelUUID: UUID, pushPayload: [String: Any]) -> PTPushResult {
    let _name = pushPayload["name"] as? String ?? "A cousin"
    let _id = pushPayload["talkId"] as? Int ?? 0
    DispatchQueue.main.async {
      self.holdBackground()
      if self._manager == nil { self._manager = channelManager }
      self.connect()
      if _id > 0 { self.enqueue(Talk(id: _id, name: _name, replay: false)) }
      // Already played over the open line: tell iOS that nobody is speaking any more.
      if self._current == nil { self.pump() }
    }
    return .activeRemoteParticipant(PTParticipant(name: _name, image: nil))
  }

  func channelManager(
    _ channelManager: PTChannelManager, channelUUID: UUID, didBeginTransmittingFrom source: PTChannelTransmitRequestSource
  ) {
    DispatchQueue.main.async {
      let _ours = self._askedToTransmit
      self._askedToTransmit = false
      // A quick tap: the button was already up before iOS began to transmit.
      guard self._pressed || !_ours else { return channelManager.stopTransmitting(channelUUID: channelUUID) }
      self.holdBackground()
      self.beginTalk()
    }
  }

  func channelManager(
    _ channelManager: PTChannelManager, channelUUID: UUID, didEndTransmittingFrom source: PTChannelTransmitRequestSource
  ) {
    DispatchQueue.main.async {
      if self._wantsTalk { self.endTalk(tellServer: true) } else { self.emit(self._greeted ? "ready" : "connecting") }
    }
  }

  func channelManager(_ channelManager: PTChannelManager, failedToBeginTransmittingInChannel channelUUID: UUID, error: Error) {
    DispatchQueue.main.async {
      self._askedToTransmit = false
      self.emit("ready", error: "iPhone did not allow talking right now.")
    }
  }

  func channelManager(_ channelManager: PTChannelManager, didActivate audioSession: AVAudioSession) {
    DispatchQueue.main.async {
      self._sessionActive = true
      self.playIfReady()
      self.recordIfReady()
    }
  }

  func channelManager(_ channelManager: PTChannelManager, didDeactivate audioSession: AVAudioSession) {
    DispatchQueue.main.async { self._sessionActive = false }
  }
}
