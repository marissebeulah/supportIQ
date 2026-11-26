import assert from "node:assert/strict";
import test from "node:test";
import authRouter from "../server/routes/auth.routes.js";
import { hashPassword, verifyPassword } from "../server/auth.js";
import { db, nowIso } from "../server/db.js";

function runRoute({ url, method, user, sessionToken = null, body = {} }) {
  return new Promise((resolve) => {
    let finished = false;
    const done = (status, payload) => {
      if (!finished) {
        finished = true;
        resolve({ status, body: payload });
      }
    };

    const req = { user, sessionToken, query: {}, params: {}, url, method, headers: {}, body };
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        done(this.statusCode, payload);
        return this;
      },
      setHeader(name, value) {
        this.headers[name] = value;
      },
      cookie() {
        return this;
      },
      clearCookie() {
        return this;
      },
    };

    authRouter.handle(req, res, (error) => {
      if (error) done(500, { error: error.message });
      else done(res.statusCode, res.body);
    });
  });
}

function createAdmin(label, password) {
  const email = `${label}-${Date.now()}-${Math.random().toString(16).slice(2)}@supportiq.test`;
  const result = db
    .prepare(
      `INSERT INTO users (name, email, password_hash, role, active, created_at)
       VALUES (?, ?, ?, 'admin', 1, ?)`,
    )
    .run(`Test ${label}`, email, hashPassword(password), nowIso());
  return {
    id: Number(result.lastInsertRowid),
    email,
    password,
  };
}

function createSession(userId, token) {
  db.prepare(
    "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
  ).run(token, userId, nowIso(), new Date(Date.now() + 60_000).toISOString());
}

function cleanup(ids, tokens) {
  for (const token of tokens) db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  for (const id of ids) db.prepare("DELETE FROM users WHERE id = ?").run(id);
}

test("an admin can change only their own password", async () => {
  const currentAdmin = createAdmin("current", "old-password-123");
  const otherAdmin = createAdmin("other", "other-password-123");
  const currentToken = `current-${Date.now()}`;
  const staleToken = `stale-${Date.now()}`;
  const otherToken = `other-${Date.now()}`;
  createSession(currentAdmin.id, currentToken);
  createSession(currentAdmin.id, staleToken);
  createSession(otherAdmin.id, otherToken);

  try {
    const currentRow = db.prepare("SELECT * FROM users WHERE id = ?").get(currentAdmin.id);
    const response = await runRoute({
      url: "/change-password",
      method: "POST",
      user: currentRow,
      sessionToken: currentToken,
      body: {
        currentPassword: currentAdmin.password,
        newPassword: "new-password-456",
        userId: otherAdmin.id,
      },
    });

    assert.equal(response.status, 200);

    const updated = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(currentAdmin.id);
    assert.equal(verifyPassword("new-password-456", updated.password_hash), true);
    assert.equal(verifyPassword(currentAdmin.password, updated.password_hash), false);

    const other = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(otherAdmin.id);
    assert.equal(verifyPassword(otherAdmin.password, other.password_hash), true);

    const session = db.prepare("SELECT token FROM sessions WHERE token = ?").get(currentToken);
    assert.ok(session, "the session used for the password change should stay signed in");
    const staleSession = db.prepare("SELECT token FROM sessions WHERE token = ?").get(staleToken);
    assert.equal(staleSession, undefined);
    const otherSession = db.prepare("SELECT token FROM sessions WHERE token = ?").get(otherToken);
    assert.ok(otherSession, "another admin's session must be untouched");
  } finally {
    cleanup([currentAdmin.id, otherAdmin.id], [currentToken, staleToken, otherToken]);
  }
});

test("the current password must be correct", async () => {
  const admin = createAdmin("wrong-current", "old-password-123");
  const token = `wrong-${Date.now()}`;
  createSession(admin.id, token);

  try {
    const row = db.prepare("SELECT * FROM users WHERE id = ?").get(admin.id);
    const response = await runRoute({
      url: "/change-password",
      method: "POST",
      user: row,
      sessionToken: token,
      body: { currentPassword: "not-the-password", newPassword: "new-password-456" },
    });

    assert.equal(response.status, 400);
    assert.match(response.body.error, /current password is incorrect/i);

    const unchanged = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(admin.id);
    assert.equal(verifyPassword(admin.password, unchanged.password_hash), true);
  } finally {
    cleanup([admin.id], [token]);
  }
});
