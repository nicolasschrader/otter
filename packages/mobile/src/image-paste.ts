import { requireNativeView } from "expo";
import type { ComponentType } from "react";
import { View, type ViewProps } from "react-native";

import type { PastedImage } from "./native.ts";

type ImagePasteProps = ViewProps & {
  /** A paste began; `onPasteEnd` follows once each of its images has arrived or failed. */
  onPasteStart?: () => void;
  onPasteImage?: (event: { nativeEvent: PastedImage }) => void;
  onPasteFailed?: (event: { nativeEvent: { message: string } }) => void;
  onPasteEnd?: () => void;
};

/**
 * Wraps a TextInput so Paste and ⌘V attach images (ios/ImagePasteView.swift); an app built
 * before it pastes text only.
 */
export const ImagePaste: ComponentType<ImagePasteProps> = globalThis.expo?.getViewConfig(
  "OtterMobile",
  "ImagePasteView",
)
  ? requireNativeView<ImagePasteProps>("OtterMobile", "ImagePasteView")
  : View;
