// @ts-check
// What decides whether a change needs a new build or ships as an update (scripts/ios-runtime.ts).
// Expo's fingerprint leaves out what this app puts into its native project itself: the
// notification extension (@bacons/apple-targets) and the patches pnpm applies to native packages.

/** @type {import('expo/fingerprint').Config} */
module.exports = {
  // Expo's balanced preset, and `extra` too: what's there (the PostHog key) is read by JavaScript,
  // which an update carries, never by native code.
  sourceSkips: [
    "PackageJsonAndroidAndIosScriptsIfNotContainRun",
    "ExpoConfigVersions",
    "ExpoConfigRuntimeVersionIfString",
    "EasJson",
    "Easignore",
    "AutolinkingConfigPaths",
    "ExpoConfigExtraSection",
  ],
  extraSources: [
    { type: "dir", filePath: "targets", reasons: ["appleTargets"] },
    { type: "dir", filePath: "../../patches", reasons: ["pnpmPatches"] },
  ],
};
