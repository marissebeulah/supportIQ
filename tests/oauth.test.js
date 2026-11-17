import assert from "node:assert/strict";
import test from "node:test";
import oauthRouter from "../server/routes/oauth.routes.js";
import { db, nowIso } from "../server/db.js";
import { hashPassword } from "../server/auth.js";

// A real Google/Facebook app is needed for live sign-in, so this suite plays the
// provider's part: the token and profile endpoints are the only network calls.
process.env.GOOGLE_CLIENT_ID = "test-google-client";
process.env.GOOGLE_CLIENT_SECRET = "test-google-secret";
process.env.APP_BASE_URL = "http://localhost:3001";
delete process.env.FACEBOOK_APP_ID;
delete process.env.FACEBOOK_APP_SECRET;

const EMAIL = `oauth-test-${Date.now()}@example.com`;
const PASSWORD_EMAIL = `oauth-test-existing-${Date.now()}@example.com`;

function runRoute({ url, method = "GET", headers = {}, body = {} }) {
  return new Promise((resolve) => {
    let finished = false;
    const cookies = {};
    const done = () => {
      if (finished) return;
      finished = true;
      resolve({
        status: res.statusCode,
        body: res.body,
        location: res.location,
        cookies,
      });
    };
    // Express's req.query getter is not on this plain object, so parse it here.
    const query = {};
    const queryIndex = url.indexOf("?");
    if (queryIndex !== -1) {
      for (const pair of url.slice(queryIndex + 1).split("&")) {
        const [key, value = ""] = pair.split("=");
        query[decodeURIComponent(key)] = decodeURIComponent(value.replace(/\+/g, " "));
      }
    }
    const req = { url, method, headers: { ...headers }, body, query };
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      location: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        done();
        return this;
      },
      setHeader(name, value) {
        this.headers[name] = value;
      },
      cookie(name, value, options = {}) {
        cookies[name] = { value, options };
        this.headers["Set-Cookie"] = [...(this.headers["Set-Cookie"] ?? []), `${name}=${value}`];
        return this;
      },
      clearCookie(name) {
        delete cookies[name];
        return this;
      },
      redirect(status, target) {
        this.statusCode = status;
        this.location = target;
        done();
        return this;
      },
      end(payload = null) {
        this.body = payload;
        done();
        return this;
      },
    };
    try {
      oauthRouter(req, res, (error) => {
        res.statusCode = 500;
        res.body = { error: String(error?.message ?? error) };
        done();
      });
    } catch (error) {
      res.statusCode = 500;
      res.body = { error: String(error?.message ?? error) };
      done();
    }
  });
}

function stubProvider({ email = EMAIL, name = "OAuth Tester", picture = "https://lh3.googleusercontent.com/a/photo.png" } = {}) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input instanceof URL ? input.href : input);
    calls.push(url);
    const json = (payload) =>
      new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("oauth2.googleapis.com/token")) {
      const params = new URLSearchParams(String(init.body ?? ""));
      assert.equal(params.get("grant_type"), "authorization_code");
      assert.equal(params.get("code"), "test-code");
      assert.ok(params.get("code_verifier"), "PKCE verifier must be sent");
      return json({ access_token: "test-access-token", token_type: "Bearer" });
    }
    if (url.includes("openidconnect.googleapis.com/v1/userinfo")) {
      assert.equal(init.headers.authorization, "Bearer test-access-token");
      return json({ sub: "google-subject-1", email, email_verified: true, name, picture });
    }
    throw new Error(`Unexpected request to ${url}`);
  };
  return calls;
}

async function startFlow() {
  const start = await runRoute({ url: "/google/start" });
  assert.equal(start.status, 302);
  assert.ok(start.location.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"));
  const authorize = new URL(start.location);
  return {
    state: authorize.searchParams.get("state"),
    redirectUri: authorize.searchParams.get("redirect_uri"),
    cookie: start.cookies.siq_oauth,
  };
}

function cleanup() {
  db.prepare("DELETE FROM users WHERE email LIKE 'oauth-test-%'").run();
}

test("lists configured providers and hides the ones without credentials", async () => {
  const res = await runRoute({ url: "/providers" });
  assert.equal(res.status, 200);
  const google = res.body.providers.find((entry) => entry.id === "google");
  const facebook = res.body.providers.find((entry) => entry.id === "facebook");
  assert.equal(google.configured, true);
  assert.equal(facebook.configured, false);
});

test("start sends PKCE parameters and remembers the flow in a cookie", async () => {
  const flow = await startFlow();
  assert.ok(flow.state);
  assert.equal(flow.redirectUri, "http://localhost:3001/api/auth/oauth/google/callback");
  assert.ok(flow.cookie);
  assert.equal(flow.cookie.value.length > 20, true);

  const start = await runRoute({ url: "/google/start" });
  const authorize = new URL(start.location);
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorize.searchParams.get("scope"), "openid email profile");
  assert.equal(authorize.searchParams.get("client_id"), "test-google-client");
});

test("callback creates a customer account with the provider details and signs them in", async () => {
  cleanup();
  stubProvider();
  const flow = await startFlow();
  const callback = await runRoute({
    url: `/google/callback?code=test-code&state=${flow.state}`,
    headers: { cookie: `siq_oauth=${flow.cookie.value}` },
  });

  assert.equal(callback.status, 302);
  assert.equal(callback.location, "/login?oauth=1");
  assert.ok(callback.cookies.siq_session?.value, "a SupportIQ session must be created");
  assert.equal(callback.cookies.siq_oauth, undefined, "the state cookie is single use");

  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(EMAIL);
  assert.ok(user, "the account is created on first sign-in");
  assert.equal(user.role, "customer");
  assert.equal(user.name, "OAuth Tester");
  assert.equal(user.oauth_provider, "google");
  assert.equal(user.oauth_subject, "google-subject-1");
  assert.equal(user.avatar_url, "https://lh3.googleusercontent.com/a/photo.png");
  // Social accounts keep a marker instead of a password, so the password form
  // can never sign in to them.
  assert.equal(user.password_hash, "!oauth");

  const session = db.prepare("SELECT * FROM sessions WHERE token = ?").get(callback.cookies.siq_session.value);
  assert.equal(session.user_id, user.id);
});

test("signing in again reuses the same account instead of duplicating it", async () => {
  cleanup();
  stubProvider();
  const first = await startFlow();
  await runRoute({
    url: `/google/callback?code=test-code&state=${first.state}`,
    headers: { cookie: `siq_oauth=${first.cookie.value}` },
  });

  stubProvider({ name: "Renamed At Google" });
  const second = await startFlow();
  const callback = await runRoute({
    url: `/google/callback?code=test-code&state=${second.state}`,
    headers: { cookie: `siq_oauth=${second.cookie.value}` },
  });
  assert.equal(callback.location, "/login?oauth=1");

  const rows = db.prepare("SELECT * FROM users WHERE email = ?").all(EMAIL);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "OAuth Tester", "the name saved in SupportIQ is not overwritten");
});

test("links to an existing password account by verified email", async () => {
  cleanup();
  const created = db
    .prepare(
      `INSERT INTO users (name, email, password_hash, role, created_at)
       VALUES (?, ?, ?, 'customer', ?)`,
    )
    .run("Password Customer", PASSWORD_EMAIL, hashPassword("support123"), nowIso());

  stubProvider({ email: PASSWORD_EMAIL, name: "Password Customer At Google" });
  const flow = await startFlow();
  const callback = await runRoute({
    url: `/google/callback?code=test-code&state=${flow.state}`,
    headers: { cookie: `siq_oauth=${flow.cookie.value}` },
  });
  assert.equal(callback.location, "/login?oauth=1");

  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(PASSWORD_EMAIL);
  assert.equal(user.id, Number(created.lastInsertRowid));
  assert.equal(user.oauth_provider, "google");
  // The original password still works: signing in with Google links, it does
  // not replace the credentials.
  assert.match(user.password_hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
});

test("refuses a callback whose state does not match the cookie", async () => {
  cleanup();
  stubProvider();
  const flow = await startFlow();
  const callback = await runRoute({
    url: `/google/callback?code=test-code&state=not-the-same-state`,
    headers: { cookie: `siq_oauth=${flow.cookie.value}` },
  });
  assert.equal(callback.status, 302);
  assert.equal(callback.location, "/login?oauth_error=state");
  assert.equal(callback.cookies.siq_session, undefined);
  assert.equal(db.prepare("SELECT id FROM users WHERE email = ?").get(EMAIL), undefined);
});

test("refuses a callback without the state cookie", async () => {
  const res = await runRoute({ url: "/google/callback?code=test-code&state=whatever" });
  assert.equal(res.location, "/login?oauth_error=state");
});

test("a provider without credentials explains itself instead of failing on the provider page", async () => {
  const start = await runRoute({ url: "/facebook/start" });
  assert.equal(start.status, 302);
  assert.equal(start.location, "/login?oauth_error=not_configured");
  assert.equal(start.cookies.siq_oauth, undefined);

  const callback = await runRoute({ url: "/facebook/callback?code=abc&state=abc" });
  assert.equal(callback.location, "/login?oauth_error=not_configured");
});

test("a provider account without a shareable email is rejected", async () => {
  cleanup();
  stubProvider({ email: "" });
  const flow = await startFlow();
  const callback = await runRoute({
    url: `/google/callback?code=test-code&state=${flow.state}`,
    headers: { cookie: `siq_oauth=${flow.cookie.value}` },
  });
  assert.equal(callback.location, "/login?oauth_error=email");
  assert.equal(callback.cookies.siq_session, undefined);
  assert.equal(db.prepare("SELECT id FROM users WHERE email = ?").get(EMAIL), undefined);
});

test("an unverified provider email is rejected", async () => {
  cleanup();
  globalThis.fetch = async (input) => {
    const url = String(input instanceof URL ? input.href : input);
    const json = (payload) =>
      new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("oauth2.googleapis.com/token")) return json({ access_token: "test-access-token" });
    return json({ sub: "google-subject-2", email: EMAIL, email_verified: false });
  };
  const flow = await startFlow();
  const callback = await runRoute({
    url: `/google/callback?code=test-code&state=${flow.state}`,
    headers: { cookie: `siq_oauth=${flow.cookie.value}` },
  });
  assert.equal(callback.location, "/login?oauth_error=email");
});

test("a cancelled sign-in is reported as denied", async () => {
  const res = await runRoute({ url: "/google/callback?error=access_denied" });
  assert.equal(res.location, "/login?oauth_error=denied");
});

test.after(() => {
  cleanup();
});
