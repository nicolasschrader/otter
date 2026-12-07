import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

/**
 * Lets the React Native text input inside paste images (Paste in its menu, ⌘V), as files for
 * the message to attach. Like the web composer, an image on the clipboard attaches even with
 * text beside it; text alone pastes as text.
 */
final class ImagePasteView: ExpoView, UITextPasteDelegate {
  let onPasteImage = EventDispatcher()
  let onPasteFailed = EventDispatcher()
  private weak var textView: UITextView?
  private var originalPasteConfiguration: UIPasteConfiguration?

  override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
    super.mountChildComponentView(childComponentView, index: index)
    attachTextView()
  }

  override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
    if let textView, textView.isDescendant(of: childComponentView) { detach() }
    super.unmountChildComponentView(childComponentView, index: index)
  }

  // A text input becomes multiline (a UITextView) as its props arrive, which may be after it mounts.
  override func layoutSubviews() {
    super.layoutSubviews()
    attachTextView()
  }

  private func attachTextView() {
    if let textView, textView.isDescendant(of: self) { return }
    detach()
    guard let view = Self.firstTextView(in: self) else { return }
    textView = view
    originalPasteConfiguration = view.pasteConfiguration
    let types = view.pasteConfiguration?.acceptableTypeIdentifiers ?? [UTType.text.identifier]
    view.pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: types + [UTType.image.identifier])
    view.pasteDelegate = self
  }

  // React Native recycles its text inputs: one leaves as it came.
  private func detach() {
    textView?.pasteDelegate = nil
    textView?.pasteConfiguration = originalPasteConfiguration
    textView = nil
    originalPasteConfiguration = nil
  }

  func textPasteConfigurationSupporting(
    _ textPasteConfigurationSupporting: UITextPasteConfigurationSupporting,
    transform item: UITextPasteItem
  ) {
    let provider = item.itemProvider
    guard ChatImages.isImage(provider) else {
      item.setDefaultResult()
      return
    }
    item.setNoResult()
    attach([provider])
  }

  // UITextView offers no Paste for a clipboard without text, whatever its paste configuration:
  // the menu and ⌘V look further up the responder chain, and find it here.
  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(paste(_:)) {
      return textView?.isFirstResponder == true && UIPasteboard.general.hasImages
    }
    return super.canPerformAction(action, withSender: sender)
  }

  override func paste(_ sender: Any?) {
    attach(UIPasteboard.general.itemProviders.filter(ChatImages.isImage))
  }

  private func attach(_ providers: [NSItemProvider]) {
    Task { @MainActor [weak self] in
      for provider in providers {
        let file: [String: Any]
        do {
          file = try await ChatImages.file(from: provider).record
        } catch {
          self?.onPasteFailed.callAsFunction(["message": error.localizedDescription])
          return
        }
        self?.onPasteImage.callAsFunction(file)
      }
    }
  }

  private static func firstTextView(in view: UIView) -> UITextView? {
    if let textView = view as? UITextView { return textView }
    for subview in view.subviews {
      if let found = firstTextView(in: subview) { return found }
    }
    return nil
  }
}
