"use strict";
/****
 * Business Accounts tests — SuperAdmin creates accounts, invites Admin,
 * account status management, and access-control checks.
 */

jest.mock("../src/services/emailService", () => ({
  sendInviteEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendPasswordResetEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendPayslipEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendInvoiceEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendEmailVerificationEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendLoginOtpEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
}));

const { app, request } = require("./helpers");

let superAdminToken;
let adminToken;
let managerToken;
let createdAccountId;
let adminUserId;

beforeAll(async () => {
  const sa = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "superadmin@isms.co.ke", password: "SuperAdmin@1234" });
  superAdminToken = sa.body.data.accessToken;

  const ad = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
  adminToken = ad.body.data.accessToken;

  const mg = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
  managerToken = mg.body.data.accessToken;
});

// ── POST /accounts ────────────────────────────────────────────────────────────

describe("POST /api/v1/accounts", () => {
  test("SuperAdmin creates a new account + sends invite to Admin", async () => {
    const res = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "Test Petrol Co",
        contactEmail: "ops@testpetrol.co.ke",
        adminName: "David Kamau",
        adminEmail: "david@testpetrol.co.ke",
        adminPhone: "+254700111222",
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.account.name).toBe("Test Petrol Co");
    expect(res.body.data.adminUser.status).toBe("Pending");
    expect(res.body.emailSent).toBe(true);

    createdAccountId = res.body.data.account.id;
    adminUserId      = res.body.data.adminUser.id;
  });

  test("returns 422 when required fields missing", async () => {
    const res = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ name: "Incomplete Co" }); // missing adminName + adminEmail

    expect(res.status).toBe(422);
  });

  test("returns 409 when admin email already exists", async () => {
    const res = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "Duplicate Admin Co",
        adminName: "Admin User",
        adminEmail: "admin@isms.co.ke", // already seeded
      });

    expect(res.status).toBe(409);
  });

  test("Admin cannot create accounts (403)", async () => {
    const res = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "Should Fail", adminName: "X", adminEmail: "x@fail.co" });

    expect(res.status).toBe(403);
  });

  test("Manager cannot create accounts (403)", async () => {
    const res = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Should Fail", adminName: "X", adminEmail: "x2@fail.co" });

    expect(res.status).toBe(403);
  });

  test("unauthenticated request returns 401", async () => {
    const res = await request(app)
      .post("/api/v1/accounts")
      .send({ name: "X", adminName: "Y", adminEmail: "y@co.ke" });

    expect(res.status).toBe(401);
  });
});

// ── GET /accounts ─────────────────────────────────────────────────────────────

describe("GET /api/v1/accounts", () => {
  test("SuperAdmin sees all accounts", async () => {
    const res = await request(app)
      .get("/api/v1/accounts")
      .set("Authorization", `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Admin cannot list accounts (403)", async () => {
    const res = await request(app)
      .get("/api/v1/accounts")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(403);
  });
});

// ── GET /accounts/:id ─────────────────────────────────────────────────────────

describe("GET /api/v1/accounts/:id", () => {
  test("SuperAdmin gets account detail with users + stations", async () => {
    const res = await request(app)
      .get(`/api/v1/accounts/${createdAccountId}`)
      .set("Authorization", `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe("Test Petrol Co");
    expect(Array.isArray(res.body.data.users)).toBe(true);
    // The invited admin user should appear
    expect(res.body.data.users.some(u => u.id === adminUserId)).toBe(true);
  });

  test("returns 404 for non-existent account", async () => {
    const res = await request(app)
      .get("/api/v1/accounts/nonexistentid123")
      .set("Authorization", `Bearer ${superAdminToken}`);

    expect(res.status).toBe(404);
  });
});

// ── PUT /accounts/:id ─────────────────────────────────────────────────────────

describe("PUT /api/v1/accounts/:id", () => {
  test("SuperAdmin updates account name", async () => {
    const res = await request(app)
      .put(`/api/v1/accounts/${createdAccountId}`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ name: "Test Petrol Co Updated" });

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe("Test Petrol Co Updated");
  });
});

// ── PUT /accounts/:id/status ──────────────────────────────────────────────────

describe("PUT /api/v1/accounts/:id/status", () => {
  test("SuperAdmin suspends account", async () => {
    const res = await request(app)
      .put(`/api/v1/accounts/${createdAccountId}/status`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ status: "Suspended" });

    expect(res.status).toBe(200);
  });

  test("returns 422 for invalid status", async () => {
    const res = await request(app)
      .put(`/api/v1/accounts/${createdAccountId}/status`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ status: "Deleted" });

    expect(res.status).toBe(422);
  });

  test("SuperAdmin can restore account to Active", async () => {
    const res = await request(app)
      .put(`/api/v1/accounts/${createdAccountId}/status`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ status: "Active" });

    expect(res.status).toBe(200);
  });
});

// ── POST /accounts/:id/resend-invite ─────────────────────────────────────────

describe("POST /api/v1/accounts/:id/resend-invite", () => {
  test("SuperAdmin resends invite to Pending admin", async () => {
    const res = await request(app)
      .post(`/api/v1/accounts/${createdAccountId}/resend-invite`)
      .set("Authorization", `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.emailSent).toBe(true);
  });
});
