import AppIntents
internal import OtterMobile

/** Opens Otter Agents on a new chat with the selected agent, ready to type: for the Action Button. */
struct NewChatIntent: AppIntent {
  static let title: LocalizedStringResource = "New Chat"
  static let description = IntentDescription("Opens a new chat with your agent, ready to type.")
  static let supportedModes: IntentModes = .foreground(.immediate)

  @MainActor
  func perform() async throws -> some IntentResult {
    AgentShortcuts.request("new-chat")
    return .result()
  }
}

struct AgentShortcutsProvider: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: NewChatIntent(),
      phrases: [
        "New chat in \(.applicationName)",
        "Start a chat in \(.applicationName)",
        "Ask \(.applicationName)",
      ],
      shortTitle: "New Chat",
      systemImageName: "square.and.pencil"
    )
  }
}
