"use strict";
/**
 * Users module tests — CRUD, role assignment, status, invite flow,
 * and permission boundary checks (Admin vs Manager).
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

let adminToken;
let managerToken;
let attendantToken;
let createdUserId;

beforeAll(async () => {
  const ad = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
  adminToken = ad.body.data.accessToken;

  const mg = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
  managerToken = mg.body.data.accessToken;

  const at = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
  attendantToken = at.body.data.accessToken;
});

// ── GET /users ────────────────────────────────────────────────────────────────

describe("GET /api/v1/users", () => {
  test("Admin lists users", async () => {
    const res = await request(app)
      .get("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBeGreaterThanOrEqual(3);
    // Meta pagination
    expect(res.body.meta.total).toBeGreaterThanOrEqual(3);
  });

  test("Attendant cannot list users (403)", async () => {
    const res = await request(app)
      .get("/api/v1/users")
      .set("Authorization", `Bearer ${attendantToken}`);

    expect(res.status).toBe(403);
  });

  test("unauthenticated returns 401", async () => {
    const res = await request(app).get("/api/v1/users");
    expect(res.status).toBe(401);
  });

  test("supports ?status= filter", async () => {
    const res = await request(app)
      .get("/api/v1/users?status=Active")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    res.body.data.forEach(u => expect(u.status).toBe("Active"));
  });
});

// ── POST /users ───────────────────────────────────────────────────────────────

describe("POST /api/v1/users", () => {
  test("Admin creates user with password", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        email: "newuser.pw@isms.co.ke",
        name: "New User PW",
        password: "NewPass@1",
        activeRole: "Attendant",
        roles: ["Attendant", "Employee"],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.email).toBe("newuser.pw@isms.co.ke");
    expect(res.body.data.status).toBe("Active");
    createdUserId = res.body.data.id;
  });

  test("Admin creates user with invite flow (sendInvite: true)", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        email: "invite.user@isms.co.ke",
        name: "Invite User",
        activeRole: "Manager",
        sendInvite: true,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("Pending");
    expect(res.body.emailSent).toBe(true);
  });

  test("Admin creates user without password also triggers invite", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        email: "nopw.user@isms.co.ke",
        name: "No PW User",
        activeRole: "Employee",
      });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("Pending");
    expect(res.body.emailSent).toBe(true);
  });

  test("returns 409 for duplicate email", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        email: "newuser.pw@isms.co.ke",
        name: "Dup",
        password: "Pass@1234",
        activeRole: "Employee",
      });

    expect(res.status).toBe(409);
  });

  test("returns 422 for invalid email", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ email: "notanemail", name: "X", password: "Pass@1234", activeRole: "Employee" });

    expect(res.status).toBe(422);
  });

  test("returns 422 for weak password", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ email: "weak@isms.co.ke", name: "Weak", password: "abc", activeRole: "Employee" });

    expect(res.status).toBe(422);
  });

  test("Attendant cannot create users (403)", async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${attendantToken}`)
      .send({ email: "x@x.co", name: "X", password: "Pass@1234", activeRole: "Employee" });

    expect(res.status).toBe(403);
  });
});

// ── GET /users/:id ────────────────────────────────────────────────────────────

describe("GET /api/v1/users/:id", () => {
  test("Admin gets user by ID with permissions", async () => {
    const res = await request(app)
      .get(`/api/v1/users/${createdUserId}`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(createdUserId);
    expect(Array.isArray(res.body.data.permissions)).toBe(true);
  });

  test("returns 404 for non-existent user", async () => {
    const res = await request(app)
      .get("/api/v1/users/nonexistentid")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(404);
  });
});

// ── PUT /users/:id ────────────────────────────────────────────────────────────

describe("PUT /api/v1/users/:id", () => {
  test("Admin updates user name", async () => {
    const res = await request(app)
      .put(`/api/v1/users/${createdUserId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "Updated Name" });

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe("Updated Name");
  });
});

// ── PUT /users/:id/roles ──────────────────────────────────────────────────────

describe("PUT /api/v1/users/:id/roles", () => {
  test("Admin assigns new roles", async () => {
    const res = await request(app)
      .put(`/api/v1/users/${createdUserId}/roles`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ roles: ["Manager", "Employee"] });

    expect(res.status).toBe(200);
    expect(res.body.data.roles).toEqual(expect.arrayContaining(["Manager", "Employee"]));
  });

  test("returns 422 for invalid role name", async () => {
    const res = await request(app)
      .put(`/api/v1/users/${createdUserId}/roles`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ roles: ["GodMode"] });

    expect(res.status).toBe(422);
  });

  test("returns 422 for empty roles array", async () => {
    const res = await request(app)
      .put(`/api/v1/users/${createdUserId}/roles`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ roles: [] });

    expect(res.status).toBe(422);
  });
});

// ── PUT /users/:id/status ─────────────────────────────────────────────────────

describe("PUT /api/v1/users/:id/status", () => {
  test("Admin deactivates a user", async () => {
    const res = await request(app)
      .put(`/api/v1/users/${createdUserId}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ status: "Inactive" });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("Inactive");
  });

  test("Admin re-activates the user", async () => {
    const res = await request(app)
      .put(`/api/v1/users/${createdUserId}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ status: "Active" });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("Active");
  });

  test("returns 422 for invalid status", async () => {
    const res = await request(app)
      .put(`/api/v1/users/${createdUserId}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ status: "Deleted" });

    expect(res.status).toBe(422);
  });
});

// ── POST /users/:id/resend-invite ─────────────────────────────────────────────

describe("POST /api/v1/users/:id/resend-invite", () => {
  let pendingUserId;

  beforeAll(async () => {
    const res = await request(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        email: "resend.invite@isms.co.ke",
        name: "Resend Test",
        activeRole: "Employee",
        sendInvite: true,
      });
    pendingUserId = res.body.data.id;
  });

  test("Admin resends invite to pending user", async () => {
    const res = await request(app)
      .post(`/api/v1/users/${pendingUserId}/resend-invite`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.emailSent).toBe(true);
  });

  test("returns 400 when user is already active", async () => {
    const res = await request(app)
      .post(`/api/v1/users/${createdUserId}/resend-invite`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(400);
  });
});
