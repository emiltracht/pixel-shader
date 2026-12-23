// electron-builder's afterPack (package.json "build"): the macOS app leaves out the camera,
// microphone and Bluetooth prompts Electron's Info.plist carries. The app never asks for them
// (main.mjs allows only the clipboard and fullscreen).
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");

const UNUSED = [
  "NSAudioCaptureUsageDescription",
  "NSBluetoothAlwaysUsageDescription",
  "NSBluetoothPeripheralUsageDescription",
  "NSCameraUsageDescription",
  "NSMicrophoneUsageDescription",
];

exports.default = async function afterPack({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== "darwin") return;
  const plist = join(appOutDir, `${packager.appInfo.productFilename}.app`, "Contents", "Info.plist");
  for (const key of UNUSED) {
    try {
      execFileSync("plutil", ["-remove", key, plist], { stdio: "ignore" });
    } catch {} // not there (the universal app's plist comes from one that's done already)
  }
};
