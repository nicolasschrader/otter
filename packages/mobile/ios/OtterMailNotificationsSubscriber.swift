import ExpoModulesCore
import UIKit
import UserNotifications

/** The relay's silent push for mail read or deleted elsewhere: Otter Mail removes its alerts. */
public final class OtterMailNotificationsSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completion: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    guard let topic = Bundle.main.bundleIdentifier,
          topic == "dev.otterware.mail" || topic == "dev.otterware.mail.dev",
          let otter = userInfo["otter"] as? [String: Any], otter["kind"] as? String == "mail-clear",
          let user = otter["userId"] as? String, let email = (otter["email"] as? String)?.lowercased(),
          let ids = otter["messageIds"] as? [String], user == Self.configuredUser() else {
      return completion(.noData)
    }
    Task { @MainActor in
      let center = UNUserNotificationCenter.current()
      let gone = Set(ids)
      let shown = await center.deliveredNotifications().filter {
        guard let alert = $0.request.content.userInfo["otter"] as? [String: Any],
              let id = alert["messageId"] as? String else { return false }
        return (alert["email"] as? String)?.lowercased() == email && gone.contains(id)
      }
      center.removeDeliveredNotifications(withIdentifiers: shown.map(\.request.identifier))
      completion(shown.isEmpty ? .noData : .newData)
    }
  }

  /** Who this iPhone's alerts are for, as the app last told its notification extension. */
  private static func configuredUser() -> String? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "NotificationAppGroup") as? String,
          let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
          let data = try? Data(contentsOf: container.appending(path: "Notifications/configuration.json")),
          let configuration = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    return configuration["userId"] as? String
  }
}
