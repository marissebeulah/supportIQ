/**
 * Compiles the native Windows agent with the .NET Framework compiler that ships
 * with Windows. Output: agent/build/SupportIQ-Agent.exe
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { signFile, signingConfigured } from "./sign-exe.mjs";

const root = process.cwd();
const srcDir = path.join(root, "agent", "src");
const outDir = path.join(root, "agent", "build");
const outFile = path.join(outDir, "SupportIQ-Agent.exe");
const iconFile = path.join(root, "agent", "assets", "supportiq.ico");

if (process.platform !== "win32") {
  console.error("The SupportIQ Agent is a Windows app; build it on Windows.");
  process.exit(1);
}

const windir = process.env.WINDIR || "C:\\Windows";
const candidates = [
  process.env.SUPPORTIQ_CSC,
  path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
  path.join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
].filter(Boolean);

const csc = candidates.find((candidate) => fs.existsSync(candidate));
if (!csc) {
  console.error(
    "Could not find csc.exe. Install the .NET Framework 4.x developer tools, or set SUPPORTIQ_CSC.",
  );
  process.exit(1);
}

const sources = fs
  .readdirSync(srcDir)
  .filter((name) => name.endsWith(".cs"))
  .map((name) => path.join(srcDir, name));
if (sources.length === 0) {
  console.error("No agent sources found in agent/src.");
  process.exit(1);
}

if (!fs.existsSync(iconFile)) {
  console.error("Missing agent/assets/supportiq.ico. Run: node scripts/make-icon.mjs");
  process.exit(1);
}

const routeSource = fs.readFileSync(
  path.join(root, "server", "routes", "agent.routes.js"),
  "utf8",
);
const agentVersion = /export const AGENT_VERSION = "([^"]+)"/.exec(routeSource)?.[1];
if (!agentVersion) {
  console.error("Could not read AGENT_VERSION from server/routes/agent.routes.js.");
  process.exit(1);
}
const versionParts = agentVersion.split(".");
while (versionParts.length < 4) versionParts.push("0");
const fileVersion = versionParts.slice(0, 4).join(".");

fs.mkdirSync(outDir, { recursive: true });

// csc reads the exe's FileVersion from assembly attributes, not a switch.
const assemblyInfo = path.join(outDir, "AssemblyInfo.g.cs");
fs.writeFileSync(
  assemblyInfo,
  `using System.Reflection;

[assembly: AssemblyTitle("SupportIQ Agent")]
[assembly: AssemblyDescription("SupportIQ remote support agent")]
[assembly: AssemblyCompany("SupportIQ")]
[assembly: AssemblyProduct("SupportIQ Agent")]
[assembly: AssemblyCopyright("Copyright SupportIQ")]
[assembly: AssemblyInformationalVersion("${agentVersion}")]
[assembly: AssemblyFileVersion("${fileVersion}")]
[assembly: AssemblyVersion("${fileVersion}")]
`,
);
sources.push(assemblyInfo);

const args = [
  "/nologo",
  "/target:winexe",
  "/platform:anycpu",
  "/optimize+",
  "/warn:4",
  `/win32manifest:${path.join(srcDir, "app.manifest")}`,
  `/win32icon:${iconFile}`,
  "/r:System.dll",
  "/r:System.Core.dll",
  "/r:System.Drawing.dll",
  "/r:System.Windows.Forms.dll",
  "/r:System.Web.Extensions.dll",
  `/out:${outFile}`,
  ...sources,
];

execFileSync(csc, args, { stdio: "inherit", cwd: root });

if (signingConfigured()) {
  signFile(outFile);
} else {
  console.log("Code signing skipped (SUPPORTIQ_SIGN_PFX is not set).");
}

const size = fs.statSync(outFile).size;
console.log(`Built ${path.relative(root, outFile)} (${Math.round(size / 1024)} KB)`);
