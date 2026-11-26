import assert from "node:assert/strict";
import test from "node:test";
import { setupFileName } from "../server/routes/agent.routes.js";

// Mirrors ReadPairingFromName in agent/installer/SupportIQ-Agent.iss: the setup
// decodes its own filename instead of reading an appended payload, so the
// signed exe stays byte-for-byte identical to the build.
function decodeSetupName(name) {
  const prefix = "SupportIQ-Agent-Setup-";
  if (name.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) return null;
  let body = name.slice(prefix.length);
  if (body.slice(-4).toLowerCase() === ".exe") body = body.slice(0, -4);
  const dash = body.lastIndexOf("-");
  if (dash === -1) return null;
  const code = body.slice(dash + 1, dash + 9);
  if (!/^[A-Z0-9]{8}$/.test(code)) return null;
  const hex = body.slice(0, dash);
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  return { serverUrl: Buffer.from(hex, "hex").toString("utf8"), code };
}

test("setup download name carries the server and pairing code", () => {
  const name = setupFileName("http://localhost:3001", "Y7MLPAS4");
  assert.equal(name, "SupportIQ-Agent-Setup-687474703a2f2f6c6f63616c686f73743a33303031-Y7MLPAS4.exe");
  assert.deepEqual(decodeSetupName(name), {
    serverUrl: "http://localhost:3001",
    code: "Y7MLPAS4",
  });
});

test("setup download name round-trips https URLs with a path", () => {
  const serverUrl = "https://support.northwind.co:8443/api";
  const name = setupFileName(serverUrl, "AB12CD34");
  assert.deepEqual(decodeSetupName(name), { serverUrl, code: "AB12CD34" });
});

test("setup download name is safe as a download filename", () => {
  const name = setupFileName("https://support.example.com", "ZX98YU76");
  assert.match(name, /^[A-Za-z0-9.-]+$/);
  assert.ok(!/[\\/:*?"<>| ]/.test(name));
});

test("browser duplicate suffix does not break pairing", () => {
  const name = setupFileName("http://10.0.0.5:3001", "QQ11WW22");
  const duplicated = name.replace(/\.exe$/, " (1).exe");
  assert.deepEqual(decodeSetupName(duplicated), {
    serverUrl: "http://10.0.0.5:3001",
    code: "QQ11WW22",
  });
});

test("malformed names are rejected instead of pairing wrongly", () => {
  assert.equal(decodeSetupName("SupportIQ-Agent-Setup.exe"), null);
  assert.equal(decodeSetupName("SupportIQ-Agent-Setup-zzzz-ABCDEFGH.exe"), null);
  assert.equal(decodeSetupName("SupportIQ-Agent-Setup-616263-short.exe"), null);
  assert.equal(decodeSetupName("SupportIQ-Agent-Setup-616263-abcdefgh.exe"), null);
});
