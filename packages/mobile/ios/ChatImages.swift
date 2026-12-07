import Foundation
import ImageIO
import UniformTypeIdentifiers

/**
 * Images a chat message carries: the small JPEG its turn keeps, and pasted or HEIC images as
 * files to attach, in the app's temporary folder until the composer is done with them.
 */
enum ChatImages {
  struct Failure: LocalizedError {
    var message: String
    var errorDescription: String? { message }
  }

  /** An image file made for the composer. */
  struct Made: Sendable {
    var url: URL
    var type: UTType
    var size: Int

    var record: [String: Any] {
      let ext = url.pathExtension
      return [
        "uri": url.absoluteString,
        "name": "Pasted image.\(ext)",
        "type": type.preferredMIMEType ?? "image/png",
        "size": size,
      ]
    }
  }

  /** What agents take (GIF, JPEG, PNG and WebP) and how big (chat-attachments.ts's `MAX_IMAGE_BYTES`). */
  private static let kept: [UTType] = [.png, .jpeg, .gif, .webP]
  private static let maxBytes = 10 * 1024 * 1024
  private static let maxSide = 4096
  // The JavaScript side (chat-images.ts) deletes only what's in here.
  private static var folder: URL {
    FileManager.default.temporaryDirectory.appending(path: "Pasted", directoryHint: .isDirectory)
  }

  /** A `data:image/jpeg` URL of the image at a `file://` or `data:` URL, its longest side at most `maxSide`, or nil when it isn't one. */
  static func thumbnail(of uri: String, maxSide: Int) -> String? {
    let source: CGImageSource?
    if uri.hasPrefix("data:") {
      guard let comma = uri.firstIndex(of: ","), uri[..<comma].hasSuffix(";base64"),
            let data = Data(base64Encoded: String(uri[uri.index(after: comma)...])) else { return nil }
      source = CGImageSourceCreateWithData(data as CFData, nil)
    } else {
      guard let url = URL(string: uri), url.isFileURL else { return nil }
      source = CGImageSourceCreateWithURL(url as CFURL, nil)
    }
    guard let source, let image = downsampled(source, maxSide: maxSide),
          let jpeg = encoded(image, as: .jpeg, quality: 0.7) else { return nil }
    return "data:image/jpeg;base64,\(jpeg.base64EncodedString())"
  }

  /** The image at a `file://` URL (a HEIC photo) as agents take it: made smaller as PNG or JPEG. */
  static func attachable(_ uri: String) throws -> Made {
    guard let url = URL(string: uri), url.isFileURL,
          let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
      throw Failure(message: "Couldn't read that image.")
    }
    return try write(smaller(source))
  }

  /**
   * The image an item provider holds, written to a file in the app's temporary folder: as it came
   * when agents take its type and it fits, else made smaller as PNG (keeping transparency) or JPEG.
   * Read from a file where the provider has one, so a big image is never in memory whole.
   */
  static func file(from provider: NSItemProvider) async throws -> Made {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    guard let type = types.first(where: { kept.contains($0) }) ?? types.first(where: { $0.conforms(to: .image) }) else {
      throw Failure(message: "Couldn't paste that image.")
    }
    if let made = try await fromFile(type, of: provider) { return made }
    let data = try await load(type, from: provider)
    if kept.contains(type), data.count <= maxBytes { return try write(data, as: type) }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
      throw Failure(message: "Couldn't read that image.")
    }
    return try write(smaller(source))
  }

  static func isImage(_ provider: NSItemProvider) -> Bool {
    provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
  }

  /** Deletes what's been in the temporary folder longer than `age`: what a composer that closed mid-paste, or a crash, left. */
  static func sweep(olderThan age: TimeInterval) {
    let manager = FileManager.default
    guard let files = try? manager.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: [.contentModificationDateKey], options: [.skipsHiddenFiles]
    ) else { return }
    let cutoff = Date().addingTimeInterval(-age)
    for file in files {
      let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
      if let modified, modified > cutoff { continue }
      try? manager.removeItem(at: file)
    }
  }

  /** Deletes an image this made for the composer, and nothing else: a UUID-named file right in its folder. */
  static func discard(_ url: URL) {
    guard url.isFileURL else { return }
    let file = url.standardizedFileURL.resolvingSymlinksInPath()
    let directory = folder.standardizedFileURL.resolvingSymlinksInPath()
    guard file.deletingLastPathComponent().path == directory.path,
          UUID(uuidString: file.deletingPathExtension().lastPathComponent) != nil else { return }
    try? FileManager.default.removeItem(at: file)
  }

  /** nil when the provider has no file for the type, to read its data instead. */
  private static func fromFile(_ type: UTType, of provider: NSItemProvider) async throws -> Made? {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Made?, Error>) in
      // The file is the provider's only until this returns.
      _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
        guard let url else { return continuation.resume(returning: nil) }
        do {
          continuation.resume(returning: try copied(url, as: type))
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }

  private static func copied(_ url: URL, as type: UTType) throws -> Made {
    let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? Int.max
    if kept.contains(type), size <= maxBytes {
      let file = try newFile(type)
      try FileManager.default.copyItem(at: url, to: file)
      return Made(url: file, type: type, size: size)
    }
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
      throw Failure(message: "Couldn't read that image.")
    }
    return try write(smaller(source))
  }

  private static func load(_ type: UTType, from provider: NSItemProvider) async throws -> Data {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, error in
        if let data {
          continuation.resume(returning: data)
        } else if let error {
          continuation.resume(throwing: error)
        } else {
          continuation.resume(throwing: Failure(message: "Couldn't paste that image."))
        }
      }
    }
  }

  private static func smaller(_ source: CGImageSource) throws -> (Data, UTType) {
    guard let image = downsampled(source, maxSide: maxSide) else {
      throw Failure(message: "Couldn't read that image.")
    }
    let opaque = [CGImageAlphaInfo.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo)
    if !opaque, let png = encoded(image, as: .png), png.count <= maxBytes { return (png, .png) }
    guard let jpeg = encoded(image, as: .jpeg, quality: 0.85), jpeg.count <= maxBytes else {
      throw Failure(message: "That image is too large to attach.")
    }
    return (jpeg, .jpeg)
  }

  /** Decoded no bigger than it's needed, turned as its EXIF orientation says. */
  private static func downsampled(_ source: CGImageSource, maxSide: Int) -> CGImage? {
    CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxSide,
    ] as CFDictionary)
  }

  private static func encoded(_ image: CGImage, as type: UTType, quality: Double = 1) -> Data? {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(destination, image, [
      kCGImageDestinationLossyCompressionQuality: quality,
      kCGImageDestinationBackgroundColor: CGColor(gray: 1, alpha: 1),
    ] as CFDictionary)
    return CGImageDestinationFinalize(destination) ? data as Data : nil
  }

  private static func newFile(_ type: UTType) throws -> URL {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder.appending(path: "\(UUID().uuidString).\(type.preferredFilenameExtension ?? "png")")
  }

  private static func write(_ encoded: (Data, UTType)) throws -> Made {
    try write(encoded.0, as: encoded.1)
  }

  private static func write(_ data: Data, as type: UTType) throws -> Made {
    let file = try newFile(type)
    try data.write(to: file, options: .atomic)
    return Made(url: file, type: type, size: data.count)
  }
}
