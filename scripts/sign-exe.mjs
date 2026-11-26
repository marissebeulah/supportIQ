/**
 * Signs the agent and setup exes with an Authenticode certificate.
 *
 * Set SUPPORTIQ_SIGN_PFX to a .pfx file and SUPPORTIQ_SIGN_PASSWORD to its
 * password before running npm run build:agent or npm run build:installer.
 * SUPPORTIQ_SIGN_TIMESTAMP overrides the timestamp server; set it to an empty
 * string to skip timestamping.
 *
 * A CA-issued certificate (OV/EV or a cloud signing service) is what gives the
 * file a trusted publisher and builds SmartScreen reputation. A self-signed
 * certificate only proves the file was not changed; Windows still warns.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const PFX = process.env.SUPPORTIQ_SIGN_PFX;
const PASSWORD = process.env.SUPPORTIQ_SIGN_PASSWORD ?? "";
const TIMESTAMP =
  process.env.SUPPORTIQ_SIGN_TIMESTAMP === undefined
    ? "http://timestamp.digicert.com"
    : process.env.SUPPORTIQ_SIGN_TIMESTAMP;

export function signingConfigured() {
  return Boolean(PFX);
}

/** Signs one file. Returns false when signing is not configured. */
export function signFile(file) {
  if (!PFX) return false;
  if (!fs.existsSync(PFX)) {
    throw new Error(`SUPPORTIQ_SIGN_PFX points at a missing file: ${PFX}`);
  }
  if (!fs.existsSync(file)) {
    throw new Error(`Cannot sign a missing file: ${file}`);
  }

  const quote = (value) => String(value).replace(/'/g, "''");
  const timestamp = TIMESTAMP ? `-TimestampServer '${quote(TIMESTAMP)}'` : "";
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `$cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2('${quote(PFX)}', '${quote(PASSWORD)}')`,
    `$sig = Set-AuthenticodeSignature -FilePath '${quote(file)}' -Certificate $cert -HashAlgorithm SHA256 ${timestamp}`,
    "if ($sig.SignerCertificate -eq $null) { throw 'No Authenticode signature was applied.' }",
    "Write-Output ('  Signature: ' + $sig.Status + ' (' + $sig.SignerCertificate.Subject + ')')",
  ].join("; ");

  execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", command], {
    stdio: "inherit",
  });
  console.log(`Signed ${path.relative(process.cwd(), file)}`);
  return true;
}

const invokedDirectly =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  if (!PFX) {
    console.error("Set SUPPORTIQ_SIGN_PFX and SUPPORTIQ_SIGN_PASSWORD first.");
    process.exit(1);
  }
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error("Usage: node scripts/sign-exe.mjs <file> [file...]");
    process.exit(1);
  }
  for (const file of files) signFile(path.resolve(file));
}
