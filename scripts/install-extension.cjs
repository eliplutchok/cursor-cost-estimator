// Installs the built VSIX into Cursor by locating the `cursor` CLI.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const vsix = path.join(__dirname, "..", "cursor-cost-estimator.vsix");
if (!fs.existsSync(vsix)) {
  console.error("VSIX not found. Run `npm run package` first.");
  process.exit(1);
}

const candidates = [
  "cursor",
  "/Applications/Cursor.app/Contents/Resources/app/bin/cursor",
  path.join(os.homedir(), ".local", "bin", "cursor"),
];

for (const bin of candidates) {
  try {
    execFileSync(bin, ["--install-extension", vsix, "--force"], { stdio: "inherit" });
    console.log("\nInstalled. Reload Cursor (Developer: Reload Window) to activate.");
    process.exit(0);
  } catch {
    // Try the next candidate.
  }
}

console.error(
  "Could not find the 'cursor' CLI. Install the VSIX manually: Command Palette -> 'Extensions: Install from VSIX...'.",
);
process.exit(1);
