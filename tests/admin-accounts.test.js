import assert from "node:assert/strict";
import test from "node:test";
import adminRouter from "../server/routes/admin.routes.js";
import { db } from "../server/db.js";

function runRoute({ url, method, user, params = {}, body = {} }) {
  return new Promise((resolve) => {
    let finished = false;
    const done = (status, payload) => {
      if (!finished) {
        finished = true;
        resolve({ status, body: payload });
      }
    };

    const req = { user, query: {}, params, url, method, headers: {}, body };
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
    };

    adminRouter.handle(req, res, (error) => {
      if (error) done(500, { error: error.message });
      else done(res.statusCode, res.body);
    });
  });
}

function activeUser(role) {
  return db.prepare("SELECT * FROM users WHERE role = ? AND active = 1 ORDER BY id LIMIT 1").get(role);
}

test("admin can create another admin account", async () => {
  const admin = activeUser("admin");
  const email = `new-admin-${Date.now()}@supportiq.test`;

  try {
    const created = await runRoute({
      url: "/admins",
      method: "POST",
      user: admin,
      body: { name: "Test Administrator", email, password: "admin-pass-123" },
    });

    assert.equal(created.status, 201);
    assert.equal(created.body.admin.email, email);
    assert.equal(created.body.admin.active, true);

    const row = db.prepare("SELECT role, active FROM users WHERE email = ?").get(email);
    assert.equal(row.role, "admin");
    assert.equal(row.active, 1);

    const listed = await runRoute({ url: "/admins", method: "GET", user: admin });
    assert.equal(listed.status, 200);
    assert.ok(listed.body.admins.some((item) => item.email === email));
  } finally {
    db.prepare("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = ?)").run(email);
    db.prepare("DELETE FROM users WHERE email = ?").run(email);
  }
});

test("customer cannot create another admin account", async () => {
  const customer = activeUser("customer");
  const email = `blocked-admin-${Date.now()}@supportiq.test`;

  const response = await runRoute({
    url: "/admins",
    method: "POST",
    user: customer,
    body: { name: "Blocked Administrator", email, password: "admin-pass-123" },
  });

  assert.equal(response.status, 403);
  assert.equal(db.prepare("SELECT id FROM users WHERE email = ?").get(email), undefined);
});
