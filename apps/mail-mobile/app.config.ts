import type { ExpoConfig } from "expo/config";
import { version } from "./package.json";

const production = process.env.OTTER_APP_VARIANT === "production";
const bundleIdentifier = production ? "dev.otterware.mail" : "dev.otterware.mail.dev";
const googleClientId = production
  ? "997327858649-vcvktkdnrs6p8c31ucsp1oeia7l8taho.apps.googleusercontent.com"
  : "997327858649-0dfa4knnv1ur7021dn1ojuovoj1i3ed8.apps.googleusercontent.com";
const icon = "./assets/Assets.xcassets/AppIcon.appiconset";

const projectId = "2fbe5710-15c4-4415-a161-6653afc1db9e";
/**
 * The native app's fingerprint, which a release build and the updates published for it share
 * (scripts/ios-runtime.ts): an update reaches only the builds whose native code it runs on.
 */
const runtimeVersion = process.env.OTTER_MAIL_RUNTIME_VERSION;

const config: ExpoConfig = {
  name: "Otter Mail",
  slug: "otter-mail",
  owner: "otterware-app",
  // PostHog's public project key and host (docs/analytics.md): release builds and their updates only.
  extra: {
    eas: { projectId },
    ...(production && process.env.OTTER_POSTHOG_KEY
      ? {
          posthogKey: process.env.OTTER_POSTHOG_KEY.trim(),
          posthogHost: process.env.OTTER_POSTHOG_HOST?.trim() || "https://eu.i.posthog.com",
        }
      : {}),
  },
  version: process.env.OTTER_MAIL_RELEASE_VERSION ?? version,
  runtimeVersion: runtimeVersion ?? { policy: "appVersion" },
  // Checked at launch and on coming back after a while, and applied when the app next leaves
  // (@otter/mobile/updates), as T3 Code's app does.
  updates: {
    enabled: Boolean(runtimeVersion),
    url: `https://u.expo.dev/${projectId}`,
    checkAutomatically: "ON_LOAD",
    fallbackToCacheTimeout: 0,
    requestHeaders: { "expo-channel-name": "production" },
  },
  platforms: ["ios"],
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  scheme: [bundleIdentifier, "ottermail-notifications", "mailto"],
  ios: {
    bundleIdentifier,
    buildNumber: process.env.OTTER_MAIL_RELEASE_BUILD,
    appleTeamId: "838JVGY7W4",
    deploymentTarget: "27.0",
    supportsTablet: false,
    icon: production
      ? {
          light: `${icon}/icon-1024.png`,
          dark: `${icon}/icon-dark-1024.png`,
          tinted: `${icon}/icon-tinted-1024.png`,
        }
      : "./assets/Assets.xcassets/AppIconDev.appiconset/icon-1024.png",
    infoPlist: {
      GoogleClientID: googleClientId,
      LSApplicationQueriesSchemes: ["dev.otterware.agents", "dev.otterware.agents.dev"],
    },
    config: { usesNonExemptEncryption: false },
  },
  plugins: [
    "expo-router",
    "expo-background-task",
    "./plugins/with-mail-auth.cjs",
    "./plugins/with-mail-notifications.cjs",
    "@bacons/apple-targets",
    ["expo-font", { fonts: ["../../packages/ui-native/fonts/InterVariable.ttf"] }],
    "expo-image",
    [
      "expo-image-picker",
      { photosPermission: false, cameraPermission: false, microphonePermission: false },
    ],
    "expo-status-bar",
    // Release builds upload their source maps and dSYMs (scripts/release-ios.ts); others never do.
    [
      "@sentry/react-native/expo",
      {
        organization: "otterware-app",
        project: "otter-mail-ios",
        disableAutoUpload: !process.env.SENTRY_AUTH_TOKEN,
      },
    ],
  ],
};

export default config;
