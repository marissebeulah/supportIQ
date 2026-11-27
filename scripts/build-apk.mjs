/**
 * Builds the SupportIQ Android app (an APK) with the Android SDK command-line
 * tools, without Gradle. Output: android/build/SupportIQ-<version>.apk
 *
 * Needs a JDK 17 and Android SDK build-tools 34 + platform 34. Both are looked
 * up in the usual places, then in .tools/ (see README).
 *
 * Signing: set SUPPORTIQ_APK_KEYSTORE (plus SUPPORTIQ_APK_STOREPASS,
 * SUPPORTIQ_APK_KEYPASS, SUPPORTIQ_APK_ALIAS) to sign with a release key.
 * Otherwise a local debug key is created once in android/.keystore, so installs
 * can be upgraded in place.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = process.cwd();
const androidDir = path.join(root, "android");
const srcDir = path.join(androidDir, "src");
const resDir = path.join(androidDir, "res");
const manifest = path.join(androidDir, "AndroidManifest.xml");
const outDir = path.join(androidDir, "build");
const workDir = path.join(outDir, "work");
const isWindows = process.platform === "win32";
const exe = (name) => (isWindows ? `${name}.exe` : name);

const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const [major = 0, minor = 0, patch = 0] = version.split(".").map((part) => parseInt(part, 10) || 0);
const versionCode = major * 10000 + minor * 100 + patch;
const minSdk = 24;
const targetSdk = 34;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function packagesIn(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

function newest(names) {
  return names.sort((a, b) => {
    const parse = (name) => name.replace(/^[^0-9]*/, "").split(/[.\-+ ]/).map((n) => parseInt(n, 10) || 0);
    const left = parse(a);
    const right = parse(b);
    for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
      const diff = (left[i] ?? 0) - (right[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return 0;
  })[names.length - 1];
}

function findSdk() {
  const candidates = [
    process.env.SUPPORTIQ_ANDROID_SDK,
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(root, ".tools", "android-sdk"),
    isWindows ? path.join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk") : path.join(process.env.HOME ?? "", "Android", "Sdk"),
  ].filter(Boolean);
  const sdk = candidates.find((candidate) => fs.existsSync(path.join(candidate, "build-tools")));
  if (!sdk) {
    fail("Android SDK not found. Set ANDROID_HOME, or install the SDK into .tools/android-sdk (see README).");
  }
  return sdk;
}

function findJdk() {
  const tools = path.join(root, ".tools");
  const local = fs.existsSync(tools)
    ? packagesIn(tools).filter((name) => name.startsWith("jdk-"))
    : [];
  const candidates = [
    process.env.SUPPORTIQ_JDK,
    process.env.JAVA_HOME,
    ...local.map((name) => path.join(tools, name)),
  ].filter(Boolean);
  const jdk = candidates.find((candidate) => fs.existsSync(path.join(candidate, "bin", exe("javac"))));
  if (!jdk) {
    fail("A JDK 17 was not found. Set JAVA_HOME or SUPPORTIQ_JDK (the Android build needs Java 11 or newer).");
  }
  return jdk;
}

const sdk = findSdk();
const jdk = findJdk();
const buildToolsDir = path.join(sdk, "build-tools", newest(packagesIn(path.join(sdk, "build-tools"))));
const platformDir = path.join(sdk, "platforms", `android-${targetSdk}`);
const androidJar = path.join(platformDir, "android.jar");

if (!fs.existsSync(androidJar)) {
  fail(`Missing ${androidJar}. Install it with: sdkmanager "platforms;android-${targetSdk}"`);
}

// d8 and apksigner ship as .bat files on Windows; aapt2 and zipalign are exes.
const tool = (name) => {
  const binary = path.join(buildToolsDir, exe(name));
  if (fs.existsSync(binary)) return binary;
  const script = path.join(buildToolsDir, `${name}.bat`);
  return fs.existsSync(script) ? script : binary;
};
const javaTool = (name) => path.join(jdk, "bin", exe(name));

// d8.bat and apksigner.bat call whichever java is on PATH, so hand them the
// JDK we picked instead of an older system one.
const toolEnv = {
  ...process.env,
  JAVA_HOME: jdk,
  PATH: [path.join(jdk, "bin"), process.env.PATH ?? ""].join(path.delimiter),
};

function run(command, args, cwd = root) {
  if (isWindows && command.toLowerCase().endsWith(".bat")) {
    execFileSync("cmd.exe", ["/c", command, ...args], { stdio: "inherit", cwd, env: toolEnv });
    return;
  }
  execFileSync(command, args, { stdio: "inherit", cwd, env: toolEnv });
}

fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });

const sources = [];
const collect = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full);
    else if (entry.name.endsWith(".java")) sources.push(full);
  }
};
collect(srcDir);
if (sources.length === 0) fail("No Android sources found in android/src.");

// 1. Resources and manifest.
const compiledRes = path.join(workDir, "resources.zip");
run(tool("aapt2"), ["compile", "--dir", resDir, "-o", compiledRes]);

const unsignedApk = path.join(workDir, "unsigned.apk");
run(tool("aapt2"), [
  "link",
  "-o", unsignedApk,
  "-I", androidJar,
  "--manifest", manifest,
  "-R", compiledRes,
  "--min-sdk-version", String(minSdk),
  "--target-sdk-version", String(targetSdk),
  "--version-code", String(versionCode),
  "--version-name", version,
]);

// 2. Java sources to dex.
const classesDir = path.join(workDir, "classes");
fs.mkdirSync(classesDir, { recursive: true });
run(javaTool("javac"), [
  "--release", "11",
  "-classpath", androidJar,
  "-d", classesDir,
  "-encoding", "UTF-8",
  ...sources,
]);

const classesJar = path.join(workDir, "classes.jar");
run(javaTool("jar"), ["cf", classesJar, "-C", classesDir, "."]);

const dexDir = path.join(workDir, "dex");
fs.mkdirSync(dexDir, { recursive: true });
run(tool("d8"), ["--lib", androidJar, "--min-api", String(minSdk), "--output", dexDir, classesJar]);

run(javaTool("jar"), ["uf", unsignedApk, "-C", dexDir, "classes.dex"]);

// 3. Align and sign.
const alignedApk = path.join(workDir, "aligned.apk");
run(tool("zipalign"), ["-f", "-p", "4", unsignedApk, alignedApk]);

const storePass = process.env.SUPPORTIQ_APK_STOREPASS ?? "supportiq";
const keyPass = process.env.SUPPORTIQ_APK_KEYPASS ?? storePass;
const alias = process.env.SUPPORTIQ_APK_ALIAS ?? "supportiq";
let keystore = process.env.SUPPORTIQ_APK_KEYSTORE ? path.resolve(process.env.SUPPORTIQ_APK_KEYSTORE) : null;

if (keystore) {
  if (!fs.existsSync(keystore)) fail(`SUPPORTIQ_APK_KEYSTORE does not exist: ${keystore}`);
} else {
  keystore = path.join(androidDir, ".keystore", "supportiq-debug.jks");
  if (!fs.existsSync(keystore)) {
    fs.mkdirSync(path.dirname(keystore), { recursive: true });
    run(javaTool("keytool"), [
      "-genkeypair",
      "-keystore", keystore,
      "-storepass", storePass,
      "-keypass", keyPass,
      "-alias", alias,
      "-keyalg", "RSA",
      "-keysize", "2048",
      "-validity", "10000",
      "-dname", "CN=SupportIQ, O=SupportIQ, C=US",
    ]);
    console.log("Created a local signing key in android/.keystore (debug installs only).");
  }
}

const outFile = path.join(outDir, `SupportIQ-${version}.apk`);
run(tool("apksigner"), [
  "sign",
  "--ks", keystore,
  "--ks-pass", `pass:${storePass}`,
  "--key-pass", `pass:${keyPass}`,
  "--ks-key-alias", alias,
  "--out", outFile,
  alignedApk,
]);
run(tool("apksigner"), ["verify", "--print-certs", outFile]);

const size = fs.statSync(outFile).size;
console.log(`Built ${path.relative(root, outFile)} (${Math.round(size / 1024)} KB, version ${version}, code ${versionCode})`);
