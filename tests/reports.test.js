"use strict";
/**
 * Reports module tests — report templates, generated reports, scheduled
 * reports, the custom report builder, and permission checks.
 *
 * Note: Attendant has zero `reports.*` permissions in the seeded role matrix
 * (see prisma/seed.js ATTENDANT_CODES), so every reports route is a 403 for
 * that role.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let templateId;
let generatedId;
let scheduledId;

beforeAll(async () => {
  await resetTestDb();

  const ad = await request(app).post("/api/v1/auth/login").send({ email: "admin@isms.co.ke", password: "Admin@1234" });
  adminToken = ad.body.data.accessToken;

  const mg = await request(app).post("/api/v1/auth/login").send({ email: "manager@isms.co.ke", password: "Manager@1234" });
  managerToken = mg.body.data.accessToken;

  const at = await request(app).post("/api/v1/auth/login").send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
  attendantToken = at.body.data.accessToken;

  const stRes = await request(app).get("/api/v1/stations").set("Authorization", `Bearer ${adminToken}`);
  stationId = stRes.body.data?.[0]?.id;
}, 120_000);

function api(token) {
  const withAuth = (test) => test.set("Authorization", `Bearer ${token}`).set("x-station-id", stationId);
  return {
    get: (url) => withAuth(request(app).get(url)),
    post: (url) => withAuth(request(app).post(url)),
    put: (url) => withAuth(request(app).put(url)),
    delete: (url) => withAuth(request(app).delete(url)),
  };
}

describe("unauthenticated access", () => {
  test("returns 401 with no token", async () => {
    const res = await request(app).get("/api/v1/reports/templates");
    expect(res.status).toBe(401);
  });
});

// ── Templates ─────────────────────────────────────────────────────────────────

describe("Report templates", () => {
  test("name is required", async () => {
    const res = await api(managerToken).post("/api/v1/reports/templates").send({ module: "Fuel" });
    expect(res.status).toBe(400);
  });

  test("Manager creates a report template", async () => {
    const res = await api(managerToken).post("/api/v1/reports/templates").send({
      name: "Daily Operations Summary", module: "All", frequency: "daily", sections: "sales,attendance,stock",
    });
    expect(res.status).toBe(201);
    templateId = res.body.data.id;
  });

  test("Admin lists templates", async () => {
    const res = await api(adminToken).get("/api/v1/reports/templates");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot view templates (403 — no reports.* permissions)", async () => {
    const res = await api(attendantToken).get("/api/v1/reports/templates");
    expect(res.status).toBe(403);
  });

  test("Attendant cannot create a template (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/reports/templates").send({ name: "X" });
    expect(res.status).toBe(403);
  });

  test("Manager updates a template's frequency", async () => {
    const res = await api(managerToken).put(`/api/v1/reports/templates/${templateId}`).send({ frequency: "weekly" });
    expect(res.status).toBe(200);
    expect(res.body.data.frequency).toBe("weekly");
  });
});

// ── Generated reports ─────────────────────────────────────────────────────────

describe("Generated reports", () => {
  test("title and period are required", async () => {
    const res = await api(managerToken).post("/api/v1/reports/generated").send({ type: "daily" });
    expect(res.status).toBe(400);
  });

  test("Manager generates a report", async () => {
    const res = await api(managerToken).post("/api/v1/reports/generated").send({
      title: "Daily Sales Report", type: "daily", module: "Fuel", period: new Date().toISOString().split("T")[0],
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toHaveProperty("generatedAt");
    generatedId = res.body.data.id;
  });

  test("Admin lists generated reports", async () => {
    const res = await api(adminToken).get("/api/v1/reports/generated");
    expect(res.status).toBe(200);
    const report = res.body.data.find(r => r.id === generatedId);
    expect(report).toHaveProperty("generatedAt");
  });

  test("Attendant cannot view generated reports (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/reports/generated");
    expect(res.status).toBe(403);
  });

  test("Attendant cannot generate a report (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/reports/generated").send({ title: "X", period: "2026-01-01" });
    expect(res.status).toBe(403);
  });

  test("Manager updates a generated report's status", async () => {
    const res = await api(managerToken).put(`/api/v1/reports/generated/${generatedId}`).send({ status: "archived" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("archived");
  });
});

// ── Scheduled reports ─────────────────────────────────────────────────────────

describe("Scheduled reports", () => {
  test("name, type, frequency, and recipients are required", async () => {
    const res = await api(adminToken).post("/api/v1/reports/scheduled").send({ type: "summary" });
    expect(res.status).toBe(400);
  });

  test("Admin creates a scheduled report job", async () => {
    const res = await api(adminToken).post("/api/v1/reports/scheduled").send({
      name: "Weekly Management Digest", type: "summary", frequency: "weekly", recipients: "admin@isms.co.ke",
    });
    expect(res.status).toBe(201);
    scheduledId = res.body.data.id;
  });

  test("Manager lists scheduled reports", async () => {
    const res = await api(managerToken).get("/api/v1/reports/scheduled");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot manage scheduled reports (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/reports/scheduled").send({ name: "X", type: "Y", frequency: "Z", recipients: "a@b.com" });
    expect(res.status).toBe(403);
  });

  test("Admin pauses a scheduled report", async () => {
    const res = await api(adminToken).put(`/api/v1/reports/scheduled/${scheduledId}`).send({ status: "paused" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("paused");
  });

  test("Admin deletes a scheduled report", async () => {
    const res = await api(adminToken).delete(`/api/v1/reports/scheduled/${scheduledId}`);
    expect([200, 204]).toContain(res.status);
  });
});

// ── Custom report builder ─────────────────────────────────────────────────────

describe("POST /api/v1/reports/build", () => {
  test("unknown module is rejected (400)", async () => {
    const res = await api(managerToken).post("/api/v1/reports/build").send({ module: "NotARealModule" });
    expect(res.status).toBe(400);
  });

  test("Manager builds a report for a known module — unsanitized fields are dropped", async () => {
    const res = await api(managerToken).post("/api/v1/reports/build").send({
      module: "Fuel", fields: ["date", "litres", "__proto__", "notARealField"],
    });
    expect(res.status).toBe(200);
    expect(res.body.data.columns).toEqual(["date", "litres"]);
    expect(Array.isArray(res.body.data.rows)).toBe(true);
  });

  test("omitting fields defaults to every available field for the module", async () => {
    const res = await api(managerToken).post("/api/v1/reports/build").send({ module: "Water" });
    expect(res.status).toBe(200);
    expect(res.body.data.columns).toContain("litresProduced");
  });

  test("Attendant cannot use the report builder (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/reports/build").send({ module: "Fuel" });
    expect(res.status).toBe(403);
  });
});
