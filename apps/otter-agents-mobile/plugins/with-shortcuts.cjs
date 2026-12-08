const fs = require("node:fs");
const path = require("node:path");
const { IOSConfig, withXcodeProject } = require("expo/config-plugins");

// App Intents in the app's own target, where Xcode extracts their metadata for Shortcuts and the
// Action Button (a pod's static library would hide them).
const files = ["NewChatIntent.swift"];

module.exports = (config) =>
  withXcodeProject(config, (mod) => {
    const { projectRoot, platformProjectRoot, projectName } = mod.modRequest;
    const target = IOSConfig.XcodeUtils.getApplicationNativeTarget({
      project: mod.modResults,
      projectName,
    });
    for (const file of files) {
      fs.copyFileSync(
        path.join(projectRoot, "shortcuts", file),
        path.join(platformProjectRoot, projectName, file),
      );
      const filepath = `${projectName}/${file}`;
      if (mod.modResults.hasFile(filepath)) continue;
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath,
        groupName: projectName,
        project: mod.modResults,
        targetUuid: target.uuid,
      });
    }
    return mod;
  });
