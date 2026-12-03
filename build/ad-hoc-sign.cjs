'use strict';

// Runs after the app is assembled, in this order:
//  1. Flip Electron's fuses. runAsNode stays on because the `avenue` command and MCP server run the app binary as
//     plain Node; the other switches close doors an attacker could use (NODE_OPTIONS, --inspect, unpacked app code).
//  2. Sign ad hoc (macOS). Without a paid Apple Developer ID the app cannot be notarised, but Apple silicon kills an
//     unsigned or modified bundle. An ad-hoc signature makes it an ordinary unidentified-developer app that opens
//     with right-click > Open (or System Settings > Privacy & Security > Open Anyway). The signature must come last,
//     because flipping fuses rewrites the framework.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

exports.default = async function afterPack(context) {
  const { electronPlatformName: platform, appOutDir } = context;
  const productName = context.packager.appInfo.productFilename;
  const app = path.join(appOutDir, `${productName}.app`);
  const target = platform === 'darwin' ? app : path.join(appOutDir, `${productName}.exe`);
  await flipFuses(target, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: false,
    [FuseV1Options.RunAsNode]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  });
  if (platform === 'darwin') execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
