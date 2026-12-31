import Foundation
import Security

/// What the engine must know when a push starts the app without its screens.
enum WalkieStore {
  private static let _defaults = UserDefaults.standard
  private static let _account = "cousinverse.walkie.token"

  static var server: String? {
    get { _defaults.string(forKey: "walkie.server") }
    set { _defaults.set(newValue, forKey: "walkie.server") }
  }
  static var deviceId: String? {
    get { _defaults.string(forKey: "walkie.deviceId") }
    set { _defaults.set(newValue, forKey: "walkie.deviceId") }
  }
  static var enabled: Bool {
    get { _defaults.bool(forKey: "walkie.enabled") }
    set { _defaults.set(newValue, forKey: "walkie.enabled") }
  }
  static var played: [Int] {
    get { _defaults.array(forKey: "walkie.played") as? [Int] ?? [] }
    set { _defaults.set(Array(newValue.suffix(60)), forKey: "walkie.played") }
  }
  static var channelUUID: UUID {
    if let _text = _defaults.string(forKey: "walkie.channel"), let _uuid = UUID(uuidString: _text) { return _uuid }
    let _new = UUID()
    _defaults.set(_new.uuidString, forKey: "walkie.channel")
    return _new
  }

  /// Kept in the keychain, readable after the first unlock so a locked phone can still connect.
  static var token: String? {
    get {
      var _result: AnyObject?
      let _query: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword, kSecAttrAccount: _account, kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne
      ]
      guard SecItemCopyMatching(_query as CFDictionary, &_result) == errSecSuccess, let _data = _result as? Data else { return nil }
      return String(data: _data, encoding: .utf8)
    }
    set {
      let _item: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrAccount: _account]
      SecItemDelete(_item as CFDictionary)
      guard let _data = newValue?.data(using: .utf8) else { return }
      var _new = _item
      _new[kSecValueData] = _data
      _new[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      SecItemAdd(_new as CFDictionary, nil)
    }
  }
}
