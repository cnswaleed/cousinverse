import AVFoundation
import ExpoModulesCore
import UserNotifications

public class WalkieEngineModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WalkieEngine")
    Events("onChange")

    OnCreate {
      DispatchQueue.main.async { [weak self] in
        WalkieEngine.shared.listener = { state in self?.sendEvent("onChange", state) }
      }
    }
    OnDestroy {
      DispatchQueue.main.async { WalkieEngine.shared.listener = nil }
    }

    Function("getState") { () -> [String: Any?] in
      onMain { WalkieEngine.shared.state() }
    }
    Function("configure") { (server: String, token: String, deviceId: String) in
      DispatchQueue.main.async { WalkieEngine.shared.configure(server: server, token: token, deviceId: deviceId) }
    }
    Function("clear") {
      DispatchQueue.main.async { WalkieEngine.shared.clear() }
    }
    Function("setEnabled") { (value: Bool) in
      DispatchQueue.main.async { WalkieEngine.shared.setEnabled(value) }
    }
    Function("setLoud") { (_: Bool) in
      // Push to Talk already plays through the silent switch, so iPhone needs no such setting.
    }
    Function("startTalking") {
      DispatchQueue.main.async { WalkieEngine.shared.startTalking() }
    }
    Function("stopTalking") {
      DispatchQueue.main.async { WalkieEngine.shared.stopTalking() }
    }
    Function("replay") { (talkId: Double, name: String) in
      DispatchQueue.main.async { WalkieEngine.shared.replay(id: Int(talkId), name: name) }
    }
    Function("stopPlaying") {
      DispatchQueue.main.async { WalkieEngine.shared.stopPlaying() }
    }
    Function("takeTab") { () -> String? in
      onMain {
        let _tab = WalkieEngine.shared.openTab
        WalkieEngine.shared.openTab = nil
        return _tab
      }
    }
    Function("phoneSetup") { () -> [String: Any] in
      ["batteryFree": true, "maker": "Apple", "needsAutostart": false]
    }
    Function("openBatterySettings") { () -> Bool in false }
    Function("openAutostartSettings") { () -> Bool in false }

    AsyncFunction("askMicrophone") { (promise: Promise) in
      AVAudioSession.sharedInstance().requestRecordPermission { granted in promise.resolve(granted) }
    }
    AsyncFunction("askNotifications") { (promise: Promise) in
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
        promise.resolve(granted)
      }
    }
  }
}

private func onMain<T>(_ body: () -> T) -> T {
  Thread.isMainThread ? body() : DispatchQueue.main.sync(execute: body)
}
