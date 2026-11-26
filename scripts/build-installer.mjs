/**
 * Compiles the Windows agent and wraps it in an Inno Setup installer.
 *
 * Output: agent/build/SupportIQ-Agent-Setup.exe
 * The portal hands this file to the customer and appends their pairing details,
 * which the installer reads back out of its own exe.
 *
 * Requires Inno Setup 6 or 7 (https://jrsoftware.org/isdl.php). Set
 * INNO_SETUP_ISCC to use a compiler outside the default install folders.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { signFile, signingConfigured } from "./sign-exe.mjs";

if (process.platform !== "win32") {
  console.error("The SupportIQ Agent installer is Windows-only; build it on Windows.");
  process.exit(1);
}

const root = process.cwd();
const script = path.join(root, "agent", "installer", "SupportIQ-Agent.iss");
const setupExe = path.join(root, "agent", "build", "SupportIQ-Agent-Setup.exe");

const candidates = [
  process.env.INNO_SETUP_ISCC,
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Inno Setup 6", "ISCC.exe"),
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Inno Setup 6", "ISCC.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Inno Setup 7", "ISCC.exe"),
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Inno Setup 7", "ISCC.exe"),
  path.join(process.env.LOCALAPPDATA || "", "Programs", "Inno Setup 6", "ISCC.exe"),
].filter(Boolean);

const iscc = candidates.find((candidate) => fs.existsSync(candidate));
if (!iscc) {
  console.error(
    "Could not find the Inno Setup compiler (ISCC.exe). Install Inno Setup 6 from\n" +
      "https://jrsoftware.org/isdl.php or set INNO_SETUP_ISCC to its path.",
  );
  process.exit(1);
}

const routeSource = fs.readFileSync(
  path.join(root, "server", "routes", "agent.routes.js"),
  "utf8",
);
const version = /export const AGENT_VERSION = "([^"]+)"/.exec(routeSource)?.[1];
if (!version) {
  console.error("Could not read AGENT_VERSION from server/routes/agent.routes.js.");
  process.exit(1);
}

console.log("Building the agent…");
execFileSync(process.execPath, [path.join(root, "scripts", "build-agent.mjs")], {
  stdio: "inherit",
});

console.log(`Compiling the installer with Inno Setup ${version}…`);
execFileSync(iscc, [`/DAppVersion=${version}`, script], { stdio: "inherit", cwd: root });

if (!fs.existsSync(setupExe)) {
  console.error("Inno Setup finished without producing agent/build/SupportIQ-Agent-Setup.exe.");
  process.exit(1);
}

// The server never modifies this file; it only renames the download, so the
// signature stays valid for the customer.
if (signingConfigured()) {
  signFile(setupExe);
} else {
  console.log("Code signing skipped (SUPPORTIQ_SIGN_PFX is not set).");
}

console.log(
  `Built ${path.relative(root, setupExe)} (${Math.round(fs.statSync(setupExe).size / 1024)} KB)`,
);
