"use strict";
/**
 * Auth module tests — covers login, logout, token refresh, invite flow,
 * password reset, role-switching, rate-limiting stubs, and error paths.
 */

const { app, request, resetTestDb } = require("./helpers");

beforeAll(async () => {
  await resetTestDb();
}, 120_000);

// ── 1. Login ──────────────────────────────────────────────────────────────────

describe("POST /api/v1/auth/login", () => {
  test("returns 200 + accessToken for valid admin credentials", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.accessToken).toBeDefined();
    expect(res.body.data.user.activeRole).toBe("Admin");
    expect(res.body.data.user.permissions).toEqual(
      expect.arrayContaining(["stations.view", "business.setup.manage"])
    );
  });

  test("returns 200 + token for SuperAdmin", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "superadmin@isms.co.ke", password: "SuperAdmin@1234" });

    expect(res.status).toBe(200);
    expect(res.body.data.user.activeRole).toBe("SuperAdmin");
    expect(res.body.data.user.permissions).toEqual(
      expect.arrayContaining(["accounts.view", "accounts.create", "accounts.manage"])
    );
  });

  test("returns 200 for Manager — no business.setup.manage permission", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });

    expect(res.status).toBe(200);
    expect(res.body.data.user.permissions).not.toContain("business.setup.manage");
    expect(res.body.data.user.permissions).not.toContain("stations.view");
  });

  test("returns 401 for wrong password", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "WrongPass" });

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  test("returns 401 for unknown email", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "nobody@isms.co.ke", password: "Whatever1" });

    expect(res.status).toBe(401);
  });

  test("returns 422 for missing fields", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke" });

    expect(res.status).toBe(422);
  });

  test("sets refresh_token httpOnly cookie on success", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });

    const cookies = res.headers["set-cookie"] || [];
    expect(cookies.some(c => c.startsWith("refresh_token="))).toBe(true);
    expect(cookies.some(c => c.includes("HttpOnly"))).toBe(true);
  });
});

// ── 2. GET /me ────────────────────────────────────────────────────────────────

describe("GET /api/v1/auth/me", () => {
  let token;
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    token = res.body.data.accessToken;
  });

  test("returns current user profile", async () => {
    const res = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe("admin@isms.co.ke");
  });

  test("returns 401 without token", async () => {
    const res = await request(app).get("/api/v1/auth/me");
    expect(res.status).toBe(401);
  });

  test("returns 401 with malformed token", async () => {
    const res = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", "Bearer not.a.valid.jwt");
    expect(res.status).toBe(401);
  });
});

// ── 3. Token refresh ──────────────────────────────────────────────────────────

describe("POST /api/v1/auth/refresh", () => {
  let cookie;
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
    cookie = res.headers["set-cookie"];
  });

  test("issues a new accessToken using the refresh cookie", async () => {
    const res = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeDefined();
  });

  test("returns 401 when no cookie is sent", async () => {
    const res = await request(app).post("/api/v1/auth/refresh");
    expect(res.status).toBe(401);
  });
});

// ── 4. Logout ─────────────────────────────────────────────────────────────────

describe("POST /api/v1/auth/logout", () => {
  test("revokes the session and clears the cookie", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });

    const { accessToken } = loginRes.body.data;
    const cookie = loginRes.headers["set-cookie"];

    const logoutRes = await request(app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${accessToken}`)
      .set("Cookie", cookie);

    expect(logoutRes.status).toBe(200);

    // Refresh with the same cookie should now fail
    const refreshRes = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", cookie);
    expect(refreshRes.status).toBe(401);
  });
});

// ── 5. Switch role ────────────────────────────────────────────────────────────

describe("PUT /api/v1/auth/switch-role", () => {
  let token;
  let managerToken; // token after switching to Manager
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    token = res.body.data.accessToken;
  });

  // Restore admin back to Admin role so subsequent test suites are not affected.
  // Use managerToken if available (since the DB now says activeRole=Manager and
  // the old token's role claim may mismatch). The user still holds the Admin role
  // in their roles[] array, so switch-back is always allowed.
  afterAll(async () => {
    const t = managerToken || token;
    if (!t) return;
    await request(app)
      .put("/api/v1/auth/switch-role")
      .set("Authorization", `Bearer ${t}`)
      .send({ role: "Admin" });
  });

  test("switches to Manager role (Admin has that role too)", async () => {
    const res = await request(app)
      .put("/api/v1/auth/switch-role")
      .set("Authorization", `Bearer ${token}`)
      .send({ role: "Manager" });

    expect(res.status).toBe(200);
    expect(res.body.data.user.activeRole).toBe("Manager");
    managerToken = res.body.data.accessToken; // capture the new Manager JWT
  });

  test("returns 403 for a role the user does not have", async () => {
    const res = await request(app)
      .put("/api/v1/auth/switch-role")
      .set("Authorization", `Bearer ${token}`)
      .send({ role: "Attendant" });

    expect(res.status).toBe(403);
  });

  test("returns 422 for an invalid role name", async () => {
    const res = await request(app)
      .put("/api/v1/auth/switch-role")
      .set("Authorization", `Bearer ${token}`)
      .send({ role: "GodMode" });

    expect(res.status).toBe(422);
  });
});

// ── 6. Change password ────────────────────────────────────────────────────────

describe("PUT /api/v1/auth/change-password", () => {
  test("changes password and revokes all sessions", async () => {
    // Login as attendant
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    const token = loginRes.body.data.accessToken;
    const cookie = loginRes.headers["set-cookie"];

    // Change password
    const changeRes = await request(app)
      .put("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ currentPassword: "Attend@1234", newPassword: "Attend@5678" });

    expect(changeRes.status).toBe(200);

    // Old refresh token should be revoked
    const refreshRes = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", cookie);
    expect(refreshRes.status).toBe(401);

    // Restore password so other tests still work
    const loginRes2 = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@5678" });
    const token2 = loginRes2.body.data.accessToken;
    await request(app)
      .put("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${token2}`)
      .send({ currentPassword: "Attend@5678", newPassword: "Attend@1234" });
  });

  test("returns 400 for wrong current password", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    const token = loginRes.body.data.accessToken;

    const res = await request(app)
      .put("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ currentPassword: "WrongPass1", newPassword: "NewPass@123" });

    expect(res.status).toBe(400);
  });
});

// ── 7. Invite flow ────────────────────────────────────────────────────────────

describe("Invite activation flow", () => {
  let inviteToken;
  let adminToken;

  beforeAll(async () => {
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    adminToken = login.body.data.accessToken;

    // Create user with invite
    const createRes = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        email: "invite.test@isms.co.ke",
        name: "Invite Test",
        activeRole: "Employee",
        sendInvite: true,
      });

    expect(createRes.status).toBe(201);
    inviteToken = createRes.body.dev_invite_link?.split("token=")[1];
  });

  test("GET /auth/invite/:token returns user info for valid token", async () => {
    expect(inviteToken).toBeDefined();
    const res = await request(app).get(`/api/v1/auth/invite/${inviteToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.email).toBe("invite.test@isms.co.ke");
    expect(res.body.data.activeRole).toBe("Employee");
  });

  test("GET /auth/invite/:token returns 400 for bogus token", async () => {
    const res = await request(app).get("/api/v1/auth/invite/deadbeef000000");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_INVITE");
  });

  test("invited user cannot log in before activating", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "invite.test@isms.co.ke", password: "SomePass@123" });
    // Status is Pending → 403 ACCOUNT_PENDING, or 401 if somehow found
    expect([401, 403]).toContain(res.status);
  });

  test("POST /auth/invite/accept activates the account", async () => {
    const res = await request(app)
      .post("/api/v1/auth/invite/accept")
      .send({ token: inviteToken, password: "Activated@1" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test("user can log in after activation", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "invite.test@isms.co.ke", password: "Activated@1" });

    expect(res.status).toBe(200);
    expect(res.body.data.user.status).toBe("Active");
  });

  test("same invite token cannot be reused", async () => {
    const res = await request(app)
      .post("/api/v1/auth/invite/accept")
      .send({ token: inviteToken, password: "AnotherPass@1" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_INVITE");
  });

  test("POST /auth/invite/accept returns 422 for missing fields", async () => {
    const res = await request(app)
      .post("/api/v1/auth/invite/accept")
      .send({ token: "sometoken" }); // missing password

    expect(res.status).toBe(422);
  });

  test("POST /auth/invite/accept returns 422 for short password", async () => {
    const res = await request(app)
      .post("/api/v1/auth/invite/accept")
      .send({ token: "sometoken", password: "abc" });

    expect(res.status).toBe(422);
  });
});

// ── 8. Password reset ─────────────────────────────────────────────────────────

describe("Password reset flow", () => {
  test("POST /password/reset always returns 200 (prevents email enumeration)", async () => {
    const res = await request(app)
      .post("/api/v1/auth/password/reset")
      .send({ email: "nobody@nowhere.com" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test("POST /password/reset returns dev_otp in dev mode for real user", async () => {
    const res = await request(app)
      .post("/api/v1/auth/password/reset")
      .send({ email: "manager@isms.co.ke" });

    expect(res.status).toBe(200);
    // In dev mode (no AT_API_KEY) the OTP is returned
    expect(res.body.dev_otp).toMatch(/^\d{6}$/);
  });

  test("POST /password/confirm returns 400 for invalid OTP", async () => {
    const res = await request(app)
      .post("/api/v1/auth/password/confirm")
      .send({ token: "000000", password: "NewPass@123" });

    expect(res.status).toBe(400);
  });
});
