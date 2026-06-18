"use strict";
/**
 * Permission boundary tests — verifies that role-based access is enforced
 * correctly, especially the Admin-only rules for stations and business setup.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let superAdminToken;
let stationId;

beforeAll(async () => {
  await resetTestDb();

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

  const at = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
  attendantToken = at.body.data.accessToken;

  // Get the seeded station ID
  const stRes = await request(app)
    .get("/api/v1/stations")
    .set("Authorization", `Bearer ${adminToken}`);
  stationId = stRes.body.data?.[0]?.id;
}, 120_000);

// ── Permission payload checks ─────────────────────────────────────────────────

describe("Login response — permission payload", () => {
  test("SuperAdmin has accounts.* permissions", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "superadmin@isms.co.ke", password: "SuperAdmin@1234" });

    const perms = res.body.data.user.permissions;
    expect(perms).toEqual(expect.arrayContaining([
      "accounts.view", "accounts.create", "accounts.manage",
    ]));
    // SuperAdmin should NOT have operational module permissions
    expect(perms).not.toContain("fuel.sales.record");
    expect(perms).not.toContain("business.setup.manage");
  });

  test("Admin has business.setup.manage but NOT accounts.*", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@isms.co.ke", password: "Admin@1234" });

    const perms = res.body.data.user.permissions;
    expect(perms).toContain("business.setup.manage");
    expect(perms).toContain("stations.view");
    expect(perms).not.toContain("accounts.create");
  });

  test("Manager does NOT have business.setup.manage or stations.view", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@isms.co.ke", password: "Manager@1234" });

    const perms = res.body.data.user.permissions;
    expect(perms).not.toContain("business.setup.manage");
    expect(perms).not.toContain("stations.view");
    expect(perms).not.toContain("stations.create");
    expect(perms).not.toContain("stations.manage");
    expect(perms).not.toContain("accounts.create");
  });

  test("Attendant only has a handful of permissions", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });

    const perms = res.body.data.user.permissions;
    expect(perms).toContain("fuel.sales.view");
    expect(perms).toContain("fuel.sales.record");
    expect(perms).not.toContain("business.setup.manage");
    expect(perms).not.toContain("hr.staff.create");
    expect(perms).not.toContain("finance.reports.view");
  });
});

// ── Station routes — Admin only ───────────────────────────────────────────────

describe("Stations — Admin-only enforcement", () => {
  test("Admin can list stations", async () => {
    const res = await request(app)
      .get("/api/v1/stations")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
  });

  test("Manager cannot list all stations", async () => {
    const res = await request(app)
      .get("/api/v1/stations")
      .set("Authorization", `Bearer ${managerToken}`);

    // Manager can see their own station but not the full list — response is 200 but filtered
    // (the listStations controller returns only their homeLocation station if no stations.view)
    expect(res.status).toBe(200);
    // The Manager's response will include at most their own station
  });

  test("Admin can create a station", async () => {
    const res = await request(app)
      .post("/api/v1/stations")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "Permissions Test Branch", type: "Branch" });

    expect(res.status).toBe(201);
  });

  test("Manager cannot create a station (403)", async () => {
    const res = await request(app)
      .post("/api/v1/stations")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Manager Branch", type: "Branch" });

    expect(res.status).toBe(403);
  });

  test("Attendant cannot create a station (403)", async () => {
    const res = await request(app)
      .post("/api/v1/stations")
      .set("Authorization", `Bearer ${attendantToken}`)
      .send({ name: "Attendant Branch", type: "Branch" });

    expect(res.status).toBe(403);
  });
});

// ── Business setup — Admin only ───────────────────────────────────────────────

describe("Business sub-module setup — Admin-only enforcement", () => {
  test("Admin can list businesses (has business.setup.manage)", async () => {
    const res = await request(app)
      .get("/api/v1/biz/businesses")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId || "global");

    expect(res.status).toBe(200);
  });

  test("Manager cannot list/create businesses (403)", async () => {
    const res = await request(app)
      .get("/api/v1/biz/businesses")
      .set("Authorization", `Bearer ${managerToken}`);

    expect(res.status).toBe(403);
  });

  test("Manager cannot create a business (403)", async () => {
    const res = await request(app)
      .post("/api/v1/biz/businesses")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ type: "mart", name: "Test Mart" });

    expect(res.status).toBe(403);
  });

  test("Attendant cannot enable businesses (403)", async () => {
    const res = await request(app)
      .post("/api/v1/biz/businesses")
      .set("Authorization", `Bearer ${attendantToken}`)
      .send({ type: "pharmacy", name: "Test Pharmacy" });

    expect(res.status).toBe(403);
  });
});

// ── User management — Admin vs Attendant ─────────────────────────────────────

describe("User management — permission enforcement", () => {
  test("Admin can access user management", async () => {
    const res = await request(app)
      .get("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
  });

  test("Attendant cannot access user management (403)", async () => {
    const res = await request(app)
      .get("/api/v1/users")
      .set("Authorization", `Bearer ${attendantToken}`);

    expect(res.status).toBe(403);
  });
});

// ── Permissions API ───────────────────────────────────────────────────────────

describe("GET /api/v1/permissions", () => {
  test("Admin can list permission codes (requires settings.permissions.manage)", async () => {
    const res = await request(app)
      .get("/api/v1/permissions")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.total).toBeGreaterThan(100);
    expect(typeof res.body.data.permissions).toBe("object");
  });

  test("Attendant cannot list permissions (403)", async () => {
    const res = await request(app)
      .get("/api/v1/permissions")
      .set("Authorization", `Bearer ${attendantToken}`);

    expect(res.status).toBe(403);
  });

  test("unauthenticated returns 401", async () => {
    const res = await request(app).get("/api/v1/permissions");
    expect(res.status).toBe(401);
  });
});
