import fs from "node:fs";
import path from "node:path";

/**
 * Loads the project's `.env` file into `process.env`.
 *
 * Deployment platforms inject real environment variables, so a value that is
 * already set always wins over the file: shell and platform configuration stays
 * authoritative, and `.env` only fills in what is missing (the same rule dotenv
 * uses). Importing this module is enough; it runs on import.
 */

const ENV_PATH = path.resolve(process.cwd(), ".env");

function unquote(raw) {
  const value = raw.trim();
  if (value.length < 2) return value;
  const quote = value[0];
  if (quote !== '"' && quote !== "'") return value;
  if (!value.endsWith(quote)) return value;
  const inner = value.slice(1, -1);
  // Double-quoted values support the usual escapes; single-quoted ones are literal.
  return quote === '"' ? inner.replace(/\\n/g, "\n").replace(/\\"/g, '"') : inner;
}

export function loadEnvFile(file = ENV_PATH) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // No .env is normal: the process environment is expected to provide values.
    return {};
  }

  const loaded = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!match) continue;
    const [, key, raw] = match;
    // An unquoted `#` starts a trailing comment; inside quotes it is literal.
    const value = /^["']/.test(raw.trim()) ? unquote(raw) : unquote(raw).replace(/\s+#.*$/, "");
    loaded[key] = value;
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return loaded;
}

loadEnvFile();
