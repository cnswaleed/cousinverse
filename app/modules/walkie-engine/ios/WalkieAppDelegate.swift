import ExpoModulesCore
import UserNotifications

/// Starts the engine as early as possible, so a push to a closed app finds it ready.
public class WalkieAppDelegate: ExpoAppDelegateSubscriber, UNUserNotificationCenterDelegate {
  public func application(
    _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    UNUserNotificationCenter.current().delegate = self
    WalkieEngine.shared.boot()
    return true
  }

  public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    WalkieEngine.shared.setAlertToken(deviceToken)
  }

  public func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    WalkieEngine.shared.openTab = response.notification.request.content.userInfo["tab"] as? String
    completionHandler()
  }
}
