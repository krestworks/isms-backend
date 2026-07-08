"use strict";
/**
 * Per-module audit/history trail — GET /audit?module=X returns only rows
 * tagged with that module (populated today by the approval workflow), scoped
 * to the caller's own account, and requires audit.view.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let tankId;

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
    delete: (url) => withAuth(request(app).delete(url)),
  };
}

describe("GET /audit", () => {
  test("requires authentication", async () => {
    const res = await request(app).get("/api/v1/audit?module=fuel");
    expect(res.status).toBe(401);
  });

  test("Attendant lacks audit.view (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/audit?module=fuel");
    expect(res.status).toBe(403);
  });

  test("module query param is required (400)", async () => {
    const res = await api(adminToken).get("/api/v1/audit");
    expect(res.status).toBe(400);
  });

  test("a fuel tank void request+approval produces module-scoped rows visible here", async () => {
    const tank = await api(adminToken).post("/api/v1/fuel/tanks").send({ name: "Audit Tank", fuelType: "Super", capacity: 5000, currentLevel: 1000 });
    tankId = tank.body.data.id;

    const saleRes = await api(adminToken).post("/api/v1/fuel/sales").send({
      tankId, pumpNumber: 1, fuelType: "Super", litres: 10, pricePerLitre: 180,
      amount: 1800, netAmount: 1800, paymentMethod: "Cash",
      date: new Date().toISOString().split("T")[0],
    });
    const saleId = saleRes.body.data.id;

    const reqRes = await api(adminToken).delete(`/api/v1/fuel/sales/${saleId}`).send({ reason: "test" });
    expect(reqRes.status).toBe(202);
    const approveRes = await api(managerToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);

    const res = await api(managerToken).get("/api/v1/audit?module=fuel");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    const rows = res.body.data.filter(r => r.entityId === saleId);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every(r => r.module === "fuel")).toBe(true);
    expect(rows.some(r => r.action === "approval_requested")).toBe(true);
    expect(rows.some(r => r.action === "approval_approved")).toBe(true);
    expect(rows[0].user).toBeTruthy();
  });

  test("a different module's query does not include the fuel rows", async () => {
    const res = await api(managerToken).get("/api/v1/audit?module=lpg");
    expect(res.status).toBe(200);
    expect(res.body.data.every(r => r.module === "lpg")).toBe(true);
  });

  test("entityId filter narrows results", async () => {
    const all = await api(managerToken).get("/api/v1/audit?module=fuel");
    const anyId = all.body.data[0]?.entityId;
    if (anyId) {
      const res = await api(managerToken).get(`/api/v1/audit?module=fuel&entityId=${anyId}`);
      expect(res.status).toBe(200);
      expect(res.body.data.every(r => r.entityId === anyId)).toBe(true);
    }
  });
});
