/**
 * Renders public/favicon.svg into agent/assets/supportiq.ico.
 *
 * The Windows agent build and the Inno Setup installer both use this file as
 * their application icon, so the logo the customer sees in the portal is the
 * same one on the downloaded setup file, the installed app, and its tray icon.
 *
 * Rendering uses the locally installed Chrome/Edge in headless mode; no image
 * library is required. Re-run with: node scripts/make-icon.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = process.cwd();
const svgPath = path.join(root, "public", "favicon.svg");
const outDir = path.join(root, "agent", "assets");
const outFile = path.join(outDir, "supportiq.ico");
const SIZES = [256, 128, 64, 48, 32, 24, 16];
const HEADPHONES =
  '<path d="M3 11h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Zm0 0a9 9 0 1 1 18 0m0 0v5a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3Z"/>' +
  '<path d="M21 16v2a4 4 0 0 1-4 4h-5"/>';

const browsers = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
].filter((candidate) => fs.existsSync(candidate));

if (browsers.length === 0) {
  console.error("Chrome or Edge is required to render the SupportIQ icon.");
  process.exit(1);
}
if (!fs.existsSync(svgPath)) {
  console.error(`Missing ${path.relative(root, svgPath)}.`);
  process.exit(1);
}

const browser = browsers[0];
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "supportiq-icon-"));
const svgUrl = new URL(`file:///${svgPath.replace(/\\/g, "/")}`).href;
const pngs = [];
for (const size of SIZES) {
  // Explicit pixel sizing keeps the artwork at the requested size even though
  // headless Chrome enforces a minimum layout viewport width.
  const htmlPath = path.join(workDir, `icon-${size}.html`);
  fs.writeFileSync(
    htmlPath,
    `<!doctype html><meta charset="utf-8">
<style>html,body{margin:0;background:transparent;overflow:hidden}
img{display:block;width:${size}px;height:${size}px}</style>
<img src="${svgUrl}" alt="">`,
  );
  const pngPath = path.join(workDir, `icon-${size}.png`);
  execFileSync(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--default-background-color=00000000",
      `--user-data-dir=${path.join(workDir, "profile")}`,
      `--window-size=${size},${size}`,
      `--screenshot=${pngPath}`,
      new URL(`file:///${htmlPath.replace(/\\/g, "/")}`).href,
    ],
    { stdio: "ignore", timeout: 60_000 },
  );
  if (!fs.existsSync(pngPath)) {
    console.error(`Chrome did not produce a ${size}px render.`);
    process.exit(1);
  }
  pngs.push({ size, data: fs.readFileSync(pngPath) });
}

// ICO container with PNG-compressed frames (supported since Windows Vista).
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(pngs.length, 4);

let offset = 6 + pngs.length * 16;
const entries = pngs.map(({ size, data }) => {
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size === 256 ? 0 : size, 0); // 0 means 256
  entry.writeUInt8(size === 256 ? 0 : size, 1);
  entry.writeUInt8(0, 2); // palette size
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // colour planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(data.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += data.length;
  return entry;
});

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outFile, Buffer.concat([header, ...entries, ...pngs.map((png) => png.data)]));

/* Inno Setup's wizard artwork. BMP is the only format it accepts, so render
   with Chrome and convert with System.Drawing (Windows-only build). */
function screenshot(html, width, height, name) {
  const htmlPath = path.join(workDir, `${name}.html`);
  const pngPath = path.join(workDir, `${name}.png`);
  fs.writeFileSync(htmlPath, html);
  execFileSync(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      `--user-data-dir=${path.join(workDir, "profile")}`,
      `--window-size=${width},${height}`,
      `--screenshot=${pngPath}`,
      new URL(`file:///${htmlPath.replace(/\\/g, "/")}`).href,
    ],
    { stdio: "ignore", timeout: 60_000 },
  );
  return pngPath;
}

function toBmp(pngPath, name) {
  const bmpPath = path.join(outDir, `${name}.bmp`);
  const quote = (value) => value.replace(/'/g, "''");
  const command =
    "Add-Type -AssemblyName System.Drawing; " +
    `$img=[System.Drawing.Image]::FromFile('${quote(pngPath)}'); ` +
    `$img.Save('${quote(bmpPath)}', [System.Drawing.Imaging.ImageFormat]::Bmp); ` +
    "$img.Dispose()";
  execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", command], {
    stdio: "ignore",
  });
  return bmpPath;
}

const largePng = screenshot(
  `<!doctype html><meta charset="utf-8">
<style>
html,body{margin:0;width:164px;height:314px;overflow:hidden;background:#0c4b3d}
.card{position:relative;width:164px;height:314px;background:linear-gradient(165deg,#1f8a70 0%,#0c4b3d 72%);font-family:'Segoe UI',Arial,sans-serif}
.logo{display:flex;justify-content:center;padding-top:34px}
h1{margin:22px 0 0;text-align:center;color:#effaf5;font-size:23px;font-weight:600;letter-spacing:.2px}
p{margin:8px 16px 0;text-align:center;color:rgba(239,250,245,.74);font-size:10.5px;line-height:1.55}
.rule{width:34px;height:2px;margin:20px auto 0;border-radius:2px;background:rgba(239,250,245,.35)}
.foot{position:absolute;left:0;right:0;bottom:20px;text-align:center;color:rgba(239,250,245,.72);font-size:9px;letter-spacing:.08em;text-transform:uppercase}
</style>
<div class="card">
<div class="logo">
<svg width="112" height="112" viewBox="0 0 24 24" fill="none" stroke="#effaf5" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${HEADPHONES}</svg>
</div>
<h1>SupportIQ</h1>
<p>Remote support agent<br>for Windows 10 and 11</p>
<div class="rule"></div>
<div class="foot">Secure remote support</div>
</div>`,
  164,
  314,
  "wizard-large",
);

toBmp(largePng, "wizard-large");

const smallPng = screenshot(
  `<!doctype html><meta charset="utf-8">
<style>html,body{margin:0;width:55px;height:55px;background:#fff;display:grid;place-items:center}
img{display:block;width:44px;height:44px}</style>
<img src="${svgUrl}" alt="">`,
  55,
  55,
  "wizard-small",
);

toBmp(smallPng, "wizard-small");

fs.rmSync(workDir, { recursive: true, force: true });

console.log(`Wrote ${path.relative(root, outFile)} (${SIZES.join(", ")} px)`);
console.log(`Wrote agent/assets/wizard-large.bmp and wizard-small.bmp`);
