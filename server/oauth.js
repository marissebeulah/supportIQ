import crypto from "node:crypto";
import { db, nowIso } from "./db.js";

/**
 * "Sign in with Google / Facebook" for customers.
 *
 * This is a plain OAuth 2.0 authorization-code flow with PKCE, so no extra
 * dependency is needed: we send the browser to the provider, exchange the code
 * for an access token over TLS, and read the profile with that token. The
 * profile's verified email is what links the sign-in to a SupportIQ account.
 */

// Accounts created by a social sign-in can't be used with the password form.
// This marker never contains the "salt:hash" shape verifyPassword() looks for.
const OAUTH_PASSWORD = "!oauth";
const STATE_COOKIE = "siq_oauth";
const STATE_TTL_MS = 10 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class OAuthError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "OAuthError";
    this.code = code;
  }
}

async function readJson(response, what) {
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    throw new OAuthError("failed", `${what} failed (${response.status}).`);
  }
  return payload;
}

function httpsUrlOrNull(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export const PROVIDERS = {
  google: {
    id: "google",
    label: "Google",
    scope: "openid email profile",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    clientId: () => process.env.GOOGLE_CLIENT_ID ?? "",
    clientSecret: () => process.env.GOOGLE_CLIENT_SECRET ?? "",
    async exchange({ code, redirectUri, verifier, clientId, clientSecret }) {
      const body = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret,
        code_verifier: verifier,
      });
      const response = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body,
      });
      const payload = await readJson(response, "Google token exchange");
      if (!payload.access_token) throw new OAuthError("failed", "Google did not return an access token.");
      return payload.access_token;
    },
    async profile(accessToken) {
      const response = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      });
      const raw = await readJson(response, "Google profile request");
      return {
        subject: String(raw.sub ?? ""),
        email: raw.email,
        emailVerified: raw.email_verified !== false,
        name: raw.name,
        avatarUrl: raw.picture,
      };
    },
  },
  facebook: {
    id: "facebook",
    label: "Facebook",
    scope: "email,public_profile",
    authorizeUrl: "https://www.facebook.com/v21.0/dialog/oauth",
    clientId: () => process.env.FACEBOOK_APP_ID ?? "",
    clientSecret: () => process.env.FACEBOOK_APP_SECRET ?? "",
    async exchange({ code, redirectUri, verifier, clientId, clientSecret }) {
      const url = new URL("https://graph.facebook.com/v21.0/oauth/access_token");
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("client_secret", clientSecret);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("code", code);
      url.searchParams.set("code_verifier", verifier);
      const response = await fetch(url, { headers: { accept: "application/json" } });
      const payload = await readJson(response, "Facebook token exchange");
      if (!payload.access_token) throw new OAuthError("failed", "Facebook did not return an access token.");
      return payload.access_token;
    },
    async profile(accessToken) {
      const url = new URL("https://graph.facebook.com/v21.0/me");
      url.searchParams.set("fields", "id,name,email,picture.type(large)");
      url.searchParams.set("access_token", accessToken);
      const raw = await readJson(await fetch(url, { headers: { accept: "application/json" } }), "Facebook profile request");
      return {
        subject: String(raw.id ?? ""),
        email: raw.email,
        // Facebook only returns the address the person confirmed at signup.
        emailVerified: true,
        name: raw.name,
        avatarUrl: raw.picture?.data?.url,
      };
    },
  },
};

export function getProvider(id) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, id) ? PROVIDERS[id] : null;
}

export function providerStatus(provider) {
  return {
    id: provider.id,
    label: provider.label,
    configured: Boolean(provider.clientId() && provider.clientSecret()),
  };
}

export function listProviders() {
  return Object.values(PROVIDERS).map(providerStatus);
}

export function publicBaseUrl(req) {
  const configured = (process.env.APP_BASE_URL ?? "").replace(/\/+$/, "");
  if (configured) return configured;
  // In development the browser talks to the Vite server, which proxies /api to
  // Express without rewriting the host, so the request already carries the
  // origin the customer is looking at (http://localhost:5173). Over HTTPS only
  // the forwarded header knows the real scheme, and the redirect URI must match
  // what was registered with the provider exactly.
  const forwarded = String(req.headers?.["x-forwarded-proto"] ?? "")
    .split(",")[0]
    .trim();
  const protocol = forwarded === "https" || forwarded === "http" ? forwarded : req.protocol;
  return `${protocol}://${req.get("host")}`;
}

export function callbackUrl(req, providerId) {
  return `${publicBaseUrl(req)}/api/auth/oauth/${providerId}/callback`;
}

/** Starts a flow: one state token plus a PKCE verifier, kept in an httpOnly cookie. */
export function beginFlow(provider, req) {
  const state = crypto.randomBytes(24).toString("hex");
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const redirectUri = callbackUrl(req, provider.id);
  const authorize = new URL(provider.authorizeUrl);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("client_id", provider.clientId());
  authorize.searchParams.set("redirect_uri", redirectUri);
  authorize.searchParams.set("scope", provider.scope);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");
  if (provider.id === "google") authorize.searchParams.set("prompt", "select_account");
  return {
    state,
    verifier,
    redirectUri,
    url: authorize.toString(),
    // The redirect URI travels with the flow so the token exchange uses the
    // exact same value the provider saw, even behind a proxy.
    cookie: Buffer.from(
      JSON.stringify({ state, verifier, provider: provider.id, redirectUri }),
    ).toString("base64url"),
  };
}

export function readStateCookie(cookies) {
  const raw = cookies?.[STATE_COOKIE];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!parsed?.state || !parsed?.verifier || !parsed?.provider || !parsed?.redirectUri) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function stateMatches(expected, received) {
  const a = Buffer.from(String(expected ?? ""));
  const b = Buffer.from(String(received ?? ""));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const STATE_COOKIE_NAME = STATE_COOKIE;
export const STATE_COOKIE_MAX_AGE = STATE_TTL_MS;

function cleanName(profile, email) {
  const name = String(profile.name ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
  if (name.length >= 2) return name.slice(0, 80);
  return email.split("@")[0].slice(0, 80) || "SupportIQ customer";
}

/**
 * Turns a provider profile into a signed-in user. An existing account with the
 * same verified email is reused (so a customer who registered with a password
 * keeps their ticket history); otherwise a customer account is created.
 */
export function signInWithProfile(providerId, profile) {
  const email = String(profile.email ?? "").trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email) || profile.emailVerified === false) {
    return { error: "email" };
  }
  if (!profile.subject) return { error: "failed" };

  const avatarUrl = httpsUrlOrNull(profile.avatarUrl);
  const subject = String(profile.subject).slice(0, 200);
  const existing = db.prepare("SELECT * FROM users WHERE email = ?").get(email);

  if (existing) {
    if (!existing.active) return { error: "inactive" };
    // Only fill in what is still empty, so a profile edit in SupportIQ wins.
    db.prepare(
      `UPDATE users
          SET oauth_provider = COALESCE(oauth_provider, ?),
              oauth_subject = COALESCE(oauth_subject, ?),
              avatar_url = COALESCE(avatar_url, ?)
        WHERE id = ?`,
    ).run(providerId, subject, avatarUrl, existing.id);
    return { user: db.prepare("SELECT * FROM users WHERE id = ?").get(existing.id) };
  }

  let created;
  try {
    created = db
      .prepare(
        `INSERT INTO users (name, email, password_hash, role, created_at, oauth_provider, oauth_subject, avatar_url)
         VALUES (?, ?, ?, 'customer', ?, ?, ?, ?)`,
      )
      .run(cleanName(profile, email), email, OAUTH_PASSWORD, nowIso(), providerId, subject, avatarUrl);
  } catch (error) {
    // Two simultaneous sign-ins for one new email: use whichever landed first.
    if (!String(error?.code ?? "").includes("CONSTRAINT")) throw error;
    const raced = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    if (!raced) throw error;
    return { user: raced };
  }
  return { user: db.prepare("SELECT * FROM users WHERE id = ?").get(Number(created.lastInsertRowid)) };
}

export function clearStateCookieOptions(secure = process.env.COOKIE_SECURE === "1") {
  return { httpOnly: true, sameSite: "lax", secure, path: "/api/auth/oauth" };
}
