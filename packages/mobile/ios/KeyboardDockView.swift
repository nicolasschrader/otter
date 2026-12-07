import ExpoModulesCore
import UIKit

/** Positions a React Native footer with the system keyboard's own layout and animation. */
final class KeyboardDockView: ExpoView {
  private final class ContentView: UIView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
      let hit = super.hitTest(point, with: event)
      return hit === self ? nil : hit
    }
  }

  private let content = ContentView()
  private var keyboardLimit: NSLayoutConstraint?

  var clearance: CGFloat = 0 {
    didSet { updateClearance() }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)

    content.translatesAutoresizingMaskIntoConstraints = false
    addSubview(content)

    keyboardLayoutGuide.usesBottomSafeArea = false
    let atRest = content.bottomAnchor.constraint(equalTo: bottomAnchor)
    atRest.priority = .defaultHigh
    let keyboardLimit = content.bottomAnchor.constraint(lessThanOrEqualTo: keyboardLayoutGuide.topAnchor)
    self.keyboardLimit = keyboardLimit
    NSLayoutConstraint.activate([
      content.leadingAnchor.constraint(equalTo: leadingAnchor),
      content.trailingAnchor.constraint(equalTo: trailingAnchor),
      content.heightAnchor.constraint(equalTo: heightAnchor),
      atRest,
      keyboardLimit,
    ])
    updateClearance()
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    updateClearance()
  }

  private func updateClearance() {
    // The React Native footer already reserves the bottom safe area and tray height.
    keyboardLimit?.constant = safeAreaInsets.bottom + clearance
  }

  override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
    content.insertSubview(childComponentView, at: index)
  }

  override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
    childComponentView.removeFromSuperview()
  }
}
