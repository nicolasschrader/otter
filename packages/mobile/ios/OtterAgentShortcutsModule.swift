import ExpoModulesCore

/**
 * What a shortcut asked of Otter Agents (its App Intents, in the app's target: New Chat), held
 * until the screens take it: on a cold launch the intent runs before JavaScript has started.
 */
@MainActor
public enum AgentShortcuts {
  static var pending: String?
  static weak var module: OtterAgentShortcutsModule?

  public static func request(_ action: String) {
    pending = action
    module?.sendEvent("request")
  }
}

public final class OtterAgentShortcutsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OtterAgentShortcuts")
    Events("request")

    OnCreate {
      Task { @MainActor in AgentShortcuts.module = self }
    }

    AsyncFunction("take") { () -> String? in
      await MainActor.run {
        defer { AgentShortcuts.pending = nil }
        return AgentShortcuts.pending
      }
    }
  }
}
