import Foundation
import ImageIO
import UniformTypeIdentifiers

/** Images a chat message carries: the small JPEG its turn keeps, and pasted images as files to attach. */
enum ChatImages {
  struct Failure: LocalizedError {
    var message: String
    var errorDescription: String? { message }
  }

  /** What agents take (GIF, JPEG, PNG and WebP) and how big (chat-attachments.ts's `MAX_IMAGE_BYTES`). */
  private static let kept: [UTType] = [.png, .jpeg, .gif, .webP]
  private static let maxBytes = 10 * 1024 * 1024
  private static let maxSide = 4096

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

  /**
   * The image an item provider holds, written to a file in the app's temporary folder: as it came
   * when agents take its type and it fits, else made smaller as PNG (keeping transparency) or JPEG.
   */
  static func file(from provider: NSItemProvider) async throws -> [String: Any] {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    if let type = types.first(where: { kept.contains($0) }) {
      let data = try await load(type, from: provider)
      if data.count <= maxBytes { return try write(data, as: type) }
      return try write(smaller(data))
    }
    guard let type = types.first(where: { $0.conforms(to: .image) }) else {
      throw Failure(message: "Couldn't paste that image.")
    }
    return try write(smaller(try await load(type, from: provider)))
  }

  static func isImage(_ provider: NSItemProvider) -> Bool {
    provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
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

  private static func smaller(_ data: Data) throws -> (Data, UTType) {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = downsampled(source, maxSide: maxSide) else {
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

  private static func write(_ encoded: (Data, UTType)) throws -> [String: Any] {
    try write(encoded.0, as: encoded.1)
  }

  private static func write(_ data: Data, as type: UTType) throws -> [String: Any] {
    let folder = FileManager.default.temporaryDirectory.appending(path: "Pasted", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let ext = type.preferredFilenameExtension ?? "png"
    let file = folder.appending(path: "\(UUID().uuidString).\(ext)")
    try data.write(to: file, options: .atomic)
    return [
      "uri": file.absoluteString,
      "name": "Pasted image.\(ext)",
      "type": type.preferredMIMEType ?? "image/png",
      "size": data.count,
    ]
  }
}
