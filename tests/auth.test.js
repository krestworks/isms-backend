"use strict";
/**
 * Auth module tests — covers login, logout, token refresh, invite flow,
 * password reset, role-switching, rate-limiting stubs, and error paths.
 */

// Real send functions hit the network — mock them so tests capture the raw
// token/OTP that was handed to the mail/SMS provider instead of relying on
// the API echoing it back (that echo path no longer exists in production).
jest.mock("../src/services/emailService", () => ({
  sendInviteEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendPasswordResetEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendPayslipEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendInvoiceEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendEmailVerificationEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendLoginOtpEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
}));
jest.mock("../src/services/smsService", () => ({
  sendSMS: jest.fn().mockResolvedValue({ sent: true }),
}));

const { app, request, resetTestDb } = require("./helpers");
const { PrismaClient } = require("@prisma/client");
const emailService = require("../src/services/emailService");
const { sendSMS } = require("../src/services/smsService");
const prisma = new PrismaClient();

/** Raw arg passed to the most recent call of a mocked send function (0-indexed). */
function lastArg(mockFn, argIndex) {
  const calls = mockFn.mock.calls;
  return calls.length ? calls[calls.length - 1][argIndex] : undefined;
}

beforeAll(async () => {
  await resetTestDb();
}, 120_000);

afterAll(async () => { await prisma.$disconnect(); });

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

// ── 6b. Re-authentication (confirm current password) ───────────────────────────
// Used by sensitive UI actions (e.g. business account activate/suspend/
// deactivate) that need proof-of-presence beyond just holding a valid session.

describe("POST /api/v1/auth/password/verify", () => {
  test("returns 200 for the correct current password", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    const token = loginRes.body.data.accessToken;

    const res = await request(app)
      .post("/api/v1/auth/password/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({ password: "Admin@1234" });
    expect(res.status).toBe(200);
  });

  test("returns 403 for the wrong password (not 401 — must not look like a dead session)", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    const token = loginRes.body.data.accessToken;

    const res = await request(app)
      .post("/api/v1/auth/password/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({ password: "WrongPassword1" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("INCORRECT_PASSWORD");
  });

  test("returns 422 when no password is sent", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    const token = loginRes.body.data.accessToken;

    const res = await request(app)
      .post("/api/v1/auth/password/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(res.status).toBe(422);
  });

  test("returns 401 without a valid session", async () => {
    const res = await request(app)
      .post("/api/v1/auth/password/verify")
      .send({ password: "Admin@1234" });
    expect(res.status).toBe(401);
  });

  test("a wrong-password attempt does not kill the session — the same token still works afterward", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    const token = loginRes.body.data.accessToken;

    const wrong = await request(app)
      .post("/api/v1/auth/password/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({ password: "WrongPassword1" });
    expect(wrong.status).toBe(403);

    const stillWorks = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(stillWorks.status).toBe(200);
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
    const created = await prisma.user.findUnique({ where: { email: "invite.test@isms.co.ke" } });
    inviteToken = created.inviteToken;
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

// ── 7b. Standalone email verification (direct-password accounts) ──────────────

describe("Standalone email verification flow", () => {
  let adminToken;
  let verifyToken;

  beforeAll(async () => {
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    adminToken = login.body.data.accessToken;
  });

  test("a directly-created (no invite) user cannot log in until verified", async () => {
    const createRes = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        email: "directpw.test@isms.co.ke",
        name: "Direct Password Test",
        password: "DirectPw@123",
        activeRole: "Employee",
      });
    expect(createRes.status).toBe(201);
    expect(emailService.sendEmailVerificationEmail).toHaveBeenCalled();
    verifyToken = lastArg(emailService.sendEmailVerificationEmail, 2);
    expect(verifyToken).toBeDefined();

    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "directpw.test@isms.co.ke", password: "DirectPw@123" });
    expect(loginRes.status).toBe(403);
    expect(loginRes.body.code).toBe("EMAIL_NOT_VERIFIED");
  });

  test("POST /verify-email/resend issues a fresh token and re-sends the verification email", async () => {
    const res = await request(app)
      .post("/api/v1/auth/verify-email/resend")
      .send({ email: "directpw.test@isms.co.ke" });
    expect(res.status).toBe(200);
    // Resending issues a fresh token and invalidates the one from creation —
    // capture it so the "verify with the real token" test below uses a live one.
    verifyToken = lastArg(emailService.sendEmailVerificationEmail, 2);
    expect(verifyToken).toBeDefined();
  });

  test("POST /verify-email/resend for an unknown or already-verified email still returns 200 (no enumeration)", async () => {
    const callsBefore = emailService.sendEmailVerificationEmail.mock.calls.length;
    const res = await request(app)
      .post("/api/v1/auth/verify-email/resend")
      .send({ email: "nobody-at-all@isms.co.ke" });
    expect(res.status).toBe(200);
    expect(emailService.sendEmailVerificationEmail.mock.calls.length).toBe(callsBefore);
  });

  test("POST /verify-email with a bogus token is rejected", async () => {
    const res = await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ token: "not-a-real-token" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_VERIFY_TOKEN");
  });

  test("POST /verify-email with the real token verifies, and login now succeeds", async () => {
    expect(verifyToken).toBeDefined();
    const verifyRes = await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ token: verifyToken });
    expect(verifyRes.status).toBe(200);

    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "directpw.test@isms.co.ke", password: "DirectPw@123" });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.accessToken).toBeDefined();
  });
});

// ── 7c. Login OTP (per-role, admin-configurable) ───────────────────────────────

describe("Login OTP flow", () => {
  let adminToken;
  let attendantRoleId;

  beforeAll(async () => {
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    adminToken = login.body.data.accessToken;

    const roles = await request(app)
      .get("/api/v1/permissions/roles")
      .set("Authorization", `Bearer ${adminToken}`);
    attendantRoleId = roles.body.data.find(r => r.name === "Attendant").id;
  });

  afterAll(async () => {
    // Restore the default so this doesn't leak into other test files.
    await request(app)
      .put(`/api/v1/permissions/roles/${attendantRoleId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ requiresOtpLogin: false });
  });

  test("roles default to requiresOtpLogin: false", async () => {
    const roles = await request(app)
      .get("/api/v1/permissions/roles")
      .set("Authorization", `Bearer ${adminToken}`);
    const attendant = roles.body.data.find(r => r.name === "Attendant");
    expect(attendant.requiresOtpLogin).toBe(false);
  });

  test("Admin can flip requiresOtpLogin on for a role", async () => {
    const res = await request(app)
      .put(`/api/v1/permissions/roles/${attendantRoleId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ requiresOtpLogin: true });
    expect(res.status).toBe(200);
    expect(res.body.data.requiresOtpLogin).toBe(true);
  });

  test("logging in as a user whose role requires OTP returns a challenge instead of tokens", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    expect(res.status).toBe(200);
    expect(res.body.requiresOtp).toBe(true);
    expect(res.body.data.otpChallenge).toBeDefined();
    expect(res.body.data.accessToken).toBeUndefined();
    expect(emailService.sendLoginOtpEmail).toHaveBeenCalled();
    expect(lastArg(emailService.sendLoginOtpEmail, 2)).toMatch(/^\d{6}$/);
  });

  test("wrong OTP is rejected", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    const { otpChallenge } = loginRes.body.data;

    const res = await request(app)
      .post("/api/v1/auth/login/otp")
      .send({ otpChallenge, otp: "000000" });
    expect(res.status).toBe(401);
  });

  test("correct OTP completes login and issues real tokens", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    const { otpChallenge } = loginRes.body.data;
    const dev_otp = lastArg(emailService.sendLoginOtpEmail, 2);

    const res = await request(app)
      .post("/api/v1/auth/login/otp")
      .send({ otpChallenge, otp: dev_otp });
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeDefined();
    expect(res.body.data.user.activeRole).toBe("Attendant");
  });

  test("an already-used OTP cannot be replayed", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    const { otpChallenge } = loginRes.body.data;
    const dev_otp = lastArg(emailService.sendLoginOtpEmail, 2);

    const first = await request(app).post("/api/v1/auth/login/otp").send({ otpChallenge, otp: dev_otp });
    expect(first.status).toBe(200);

    const replay = await request(app).post("/api/v1/auth/login/otp").send({ otpChallenge, otp: dev_otp });
    expect(replay.status).toBe(401);
  });

  test("the OTP challenge token cannot be used as a real Bearer access token (bypassing OTP)", async () => {
    // The challenge is handed to the client before OTP is verified — it must
    // never work as a substitute for a real access token on a normal API route,
    // or the entire OTP requirement would be bypassable by just reusing it.
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    const { otpChallenge } = loginRes.body.data;
    expect(otpChallenge).toBeDefined();

    const res = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${otpChallenge}`);
    expect(res.status).toBe(401);
  });

  test("once turned back off, login for that role returns tokens directly again", async () => {
    await request(app)
      .put(`/api/v1/permissions/roles/${attendantRoleId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ requiresOtpLogin: false });

    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    expect(res.status).toBe(200);
    expect(res.body.requiresOtp).toBeUndefined();
    expect(res.body.data.accessToken).toBeDefined();
  });

  test("login OTP is delivered by email, not SMS", async () => {
    await request(app)
      .put(`/api/v1/permissions/roles/${attendantRoleId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ requiresOtpLogin: true });

    const smsCallsBefore = sendSMS.mock.calls.length;
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    expect(res.body.requiresOtp).toBe(true);
    expect(lastArg(emailService.sendLoginOtpEmail, 2)).toMatch(/^\d{6}$/);
    expect(sendSMS.mock.calls.length).toBe(smsCallsBefore);

    await request(app)
      .put(`/api/v1/permissions/roles/${attendantRoleId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ requiresOtpLogin: false });
  });
});

// ── 7d. Trust this device — skips OTP on a future login from the same client ───

describe("Trusted device — skips login OTP", () => {
  let adminToken, attendantRoleId;
  const agent = request.agent(app); // persists cookies (trusted_device) across requests

  beforeAll(async () => {
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    adminToken = login.body.data.accessToken;

    const roles = await request(app)
      .get("/api/v1/permissions/roles")
      .set("Authorization", `Bearer ${adminToken}`);
    attendantRoleId = roles.body.data.find(r => r.name === "Attendant").id;

    await request(app)
      .put(`/api/v1/permissions/roles/${attendantRoleId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ requiresOtpLogin: true });
  });

  afterAll(async () => {
    await request(app)
      .put(`/api/v1/permissions/roles/${attendantRoleId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ requiresOtpLogin: false });
  });

  test("completing OTP with trustDevice:true sets a trusted_device cookie", async () => {
    const loginRes = await agent
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    const { otpChallenge } = loginRes.body.data;
    const dev_otp = lastArg(emailService.sendLoginOtpEmail, 2);

    const otpRes = await agent
      .post("/api/v1/auth/login/otp")
      .send({ otpChallenge, otp: dev_otp, trustDevice: true });
    expect(otpRes.status).toBe(200);
    expect(otpRes.headers["set-cookie"].some(c => c.startsWith("trusted_device="))).toBe(true);
  });

  test("a later login from the same (trusted) client skips the OTP challenge", async () => {
    const res = await agent
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    expect(res.status).toBe(200);
    expect(res.body.requiresOtp).toBeUndefined();
    expect(res.body.data.accessToken).toBeDefined();
  });

  test("a client without the trusted_device cookie still gets challenged", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    expect(res.status).toBe(200);
    expect(res.body.requiresOtp).toBe(true);
  });
});

// ── 7e. Quick-unlock PIN (POS lock screen) ──────────────────────────────────────

describe("Quick-unlock PIN", () => {
  let token;

  beforeAll(async () => {
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
    token = login.body.data.accessToken;
  });

  test("verifying a PIN before one is set returns NO_PIN_SET", async () => {
    const res = await request(app)
      .post("/api/v1/auth/pin/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({ pin: "1234" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("NO_PIN_SET");
  });

  test("setting a PIN requires the current password", async () => {
    const res = await request(app)
      .put("/api/v1/auth/pin")
      .set("Authorization", `Bearer ${token}`)
      .send({ pin: "4321" });
    expect(res.status).toBe(422);
  });

  test("setting a PIN with the wrong password is rejected", async () => {
    const res = await request(app)
      .put("/api/v1/auth/pin")
      .set("Authorization", `Bearer ${token}`)
      .send({ pin: "4321", currentPassword: "WrongPass" });
    expect(res.status).toBe(400);
  });

  test("sets a PIN, then verifies with it", async () => {
    const setRes = await request(app)
      .put("/api/v1/auth/pin")
      .set("Authorization", `Bearer ${token}`)
      .send({ pin: "4321", currentPassword: "Manager@1234" });
    expect(setRes.status).toBe(200);

    const wrong = await request(app)
      .post("/api/v1/auth/pin/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({ pin: "0000" });
    // 403, not 401 — a wrong PIN must not look like a dead/expired session to
    // the frontend's generic API client (see authController.verifyPin).
    expect(wrong.status).toBe(403);
    expect(wrong.body.code).toBe("INCORRECT_PIN");

    const right = await request(app)
      .post("/api/v1/auth/pin/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({ pin: "4321" });
    expect(right.status).toBe(200);
  });

  test("clearing the PIN removes it", async () => {
    const clearRes = await request(app)
      .delete("/api/v1/auth/pin")
      .set("Authorization", `Bearer ${token}`);
    expect(clearRes.status).toBe(200);

    const verifyRes = await request(app)
      .post("/api/v1/auth/pin/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({ pin: "4321" });
    expect(verifyRes.status).toBe(409);
  });
});

// ── 7f. Active sessions (self-service) + admin force logout ────────────────────

describe("Active sessions & force logout", () => {
  test("GET /auth/sessions lists the current session, flagged as current", async () => {
    const agent = request.agent(app);
    const loginRes = await agent
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
    const token = loginRes.body.data.accessToken;

    const res = await agent
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.data.some(s => s.current)).toBe(true);
  });

  test("a user without settings.sessions.manage cannot revoke another user's session", async () => {
    // Attendant has no session-management permission at all — unlike Manager,
    // who legitimately can manage sessions for users at their own station
    // (that's the feature under test elsewhere in this file).
    const loginA = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    const loginB = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });

    const sessionsB = await request(app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${loginB.body.data.accessToken}`);
    const targetId = sessionsB.body.data[0].id;

    const res = await request(app)
      .delete(`/api/v1/auth/sessions/${targetId}`)
      .set("Authorization", `Bearer ${loginA.body.data.accessToken}`);
    expect(res.status).toBe(404);
  });

  test("Manager can revoke a session for a user at their own station (settings.sessions.manage)", async () => {
    const managerLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });

    const attendantLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });

    const sessionsAll = await request(app)
      .get("/api/v1/auth/sessions/all")
      .set("Authorization", `Bearer ${managerLogin.body.data.accessToken}`);
    expect(sessionsAll.status).toBe(200);
    const target = sessionsAll.body.data.find(s => s.user.email === "attendant@isms.co.ke");
    expect(target).toBeDefined();

    const revokeRes = await request(app)
      .delete(`/api/v1/auth/sessions/${target.id}`)
      .set("Authorization", `Bearer ${managerLogin.body.data.accessToken}`);
    expect(revokeRes.status).toBe(200);

    // The attendant's refresh cookie for that session no longer works.
    const refreshRes = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", attendantLogin.headers["set-cookie"]);
    expect(refreshRes.status).toBe(401);
  });

  test("Attendant (no settings.sessions.manage) gets 403 from GET /auth/sessions/all", async () => {
    const attendantLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });

    const res = await request(app)
      .get("/api/v1/auth/sessions/all")
      .set("Authorization", `Bearer ${attendantLogin.body.data.accessToken}`);
    expect(res.status).toBe(403);
  });

  test("Admin force-logout revokes every active session for a user", async () => {
    const adminLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
    const adminToken = adminLogin.body.data.accessToken;

    const targetLoginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    const targetCookie = targetLoginRes.headers["set-cookie"];
    const targetUserId = targetLoginRes.body.data.user.id;

    const forceRes = await request(app)
      .delete(`/api/v1/users/${targetUserId}/sessions`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(forceRes.status).toBe(200);

    // The now-revoked refresh cookie can no longer mint a fresh access token.
    const refreshRes = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", targetCookie);
    expect(refreshRes.status).toBe(401);
  });

  test("GET /auth/session/check detects a revoked session immediately, even with a still-valid access token", async () => {
    const agent = request.agent(app);
    const loginRes = await agent
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
    const { accessToken } = loginRes.body.data;

    const okRes = await agent
      .get("/api/v1/auth/session/check")
      .set("Authorization", `Bearer ${accessToken}`);
    expect(okRes.status).toBe(200);

    const sessions = await agent
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${accessToken}`);
    const sessionId = sessions.body.data[0].id;

    const managerLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
    await request(app)
      .delete(`/api/v1/auth/sessions/${sessionId}`)
      .set("Authorization", `Bearer ${managerLogin.body.data.accessToken}`);

    // The access token itself is still cryptographically valid and unexpired —
    // only the underlying session was revoked — so this must still catch it.
    const revokedRes = await agent
      .get("/api/v1/auth/session/check")
      .set("Authorization", `Bearer ${accessToken}`);
    expect(revokedRes.status).toBe(401);
    expect(revokedRes.body.code).toBe("SESSION_REVOKED");
  });
});

// ── 7g. Refresh-token rotation: reuse grace window & absolute session cap ──────

describe("Refresh rotation — reuse grace window & absolute session cap", () => {
  test("two near-simultaneous refreshes with the same token both succeed (race, not theft)", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
    const cookie = loginRes.headers["set-cookie"];

    const [first, second] = await Promise.all([
      request(app).post("/api/v1/auth/refresh").set("Cookie", cookie),
      request(app).post("/api/v1/auth/refresh").set("Cookie", cookie),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
  });

  test("reusing a rotated token well after the grace window revokes every session", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
    const cookie = loginRes.headers["set-cookie"];

    const first = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie);
    expect(first.status).toBe(200);

    // Backdate the parent token's rotatedAt past the grace window to simulate
    // a real replay (an attacker presenting a token long after it was rotated
    // out), rather than a legitimate concurrent-request race.
    const rawOld = cookie[0].split(";")[0].split("=")[1];
    const crypto = require("crypto");
    const oldHash = crypto.createHash("sha256").update(rawOld).digest("hex");
    await prisma.refreshToken.update({
      where: { tokenHash: oldHash },
      data: { rotatedAt: new Date(Date.now() - 60_000) },
    });

    const replay = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie);
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe("TOKEN_REUSE");

    // Confirm the blast radius — the second (legitimately rotated) child token
    // from the first refresh above is now revoked too.
    const rawNew = first.headers["set-cookie"][0].split(";")[0].split("=")[1];
    const newHash = crypto.createHash("sha256").update(rawNew).digest("hex");
    const child = await prisma.refreshToken.findUnique({ where: { tokenHash: newHash } });
    expect(child.revoked).toBe(true);
  });

  test("a session past the absolute lifetime cap is rejected even though it hasn't expired", async () => {
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
    const cookie = loginRes.headers["set-cookie"];

    const raw = cookie[0].split(";")[0].split("=")[1];
    const crypto = require("crypto");
    const hash = crypto.createHash("sha256").update(raw).digest("hex");
    await prisma.refreshToken.update({
      where: { tokenHash: hash },
      data: { sessionCreatedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) },
    });

    const res = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("SESSION_MAX_AGE");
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

  test("POST /password/reset sends a 6-digit OTP via SMS for a real user", async () => {
    const res = await request(app)
      .post("/api/v1/auth/password/reset")
      .send({ email: "manager@isms.co.ke" });

    expect(res.status).toBe(200);
    const smsBody = lastArg(sendSMS, 1);
    expect(smsBody).toMatch(/\d{6}/);
  });

  test("POST /password/confirm returns 400 for invalid OTP", async () => {
    const res = await request(app)
      .post("/api/v1/auth/password/confirm")
      .send({ token: "000000", password: "NewPass@123" });

    expect(res.status).toBe(400);
  });
});
