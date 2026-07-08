"use strict";
/**
 * Fuel module tests — tanks, sales recording, deliveries, and permission checks.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let tankId;
let saleId;

beforeAll(async () => {
  await resetTestDb();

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

  // Resolve the seeded station
  const stRes = await request(app)
    .get("/api/v1/stations")
    .set("Authorization", `Bearer ${adminToken}`);
  stationId = stRes.body.data?.[0]?.id;
}, 120_000);

function stationHeader(token) {
  return request(app).set("Authorization", `Bearer ${token}`).set("x-station-id", stationId);
}

// ── Summary ───────────────────────────────────────────────────────────────────

describe("GET /api/v1/fuel/summary", () => {
  test("Attendant can view fuel summary", async () => {
    const res = await request(app)
      .get("/api/v1/fuel/summary")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
  });

  test("unauthenticated returns 401", async () => {
    const res = await request(app).get("/api/v1/fuel/summary");
    expect(res.status).toBe(401);
  });
});

// ── Tanks ─────────────────────────────────────────────────────────────────────

describe("Fuel tanks CRUD", () => {
  test("Admin creates a fuel tank", async () => {
    const res = await request(app)
      .post("/api/v1/fuel/tanks")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({
        name: "Tank A",
        fuelType: "Super",
        capacity: 10000,
        currentLevel: 5000,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.name).toBe("Tank A");
    tankId = res.body.data.id;
  });

  test("Admin lists fuel tanks", async () => {
    const res = await request(app)
      .get("/api/v1/fuel/tanks")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Manager can view tanks", async () => {
    const res = await request(app)
      .get("/api/v1/fuel/tanks")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
  });

  test("Attendant can view tanks", async () => {
    const res = await request(app)
      .get("/api/v1/fuel/tanks")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
  });

  test("Manager updates tank details", async () => {
    const res = await request(app)
      .put(`/api/v1/fuel/tanks/${tankId}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ currentLevel: 4500 });

    expect(res.status).toBe(200);
  });
});

// ── Fuel sales ────────────────────────────────────────────────────────────────

describe("Fuel sales", () => {
  test("Attendant records a fuel sale", async () => {
    const res = await request(app)
      .post("/api/v1/fuel/sales")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({
        tankId,
        pumpNumber: 1,
        fuelType: "Super",
        litres: 20,
        pricePerLitre: 180,
        amount: 3600,
        netAmount: 3600,
        paymentMethod: "Cash",
        date: new Date().toISOString().split("T")[0],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.litres).toBe(20);
    saleId = res.body.data.id;
  });

  test("Attendant can view fuel sales", async () => {
    const res = await request(app)
      .get("/api/v1/fuel/sales")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test("Manager requests a void — creates a pending approval, does not execute immediately", async () => {
    const res = await request(app)
      .delete(`/api/v1/fuel/sales/${saleId}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(202);
    expect(res.body.data.status).toBe("pending");

    // A different user (Admin) must approve before it takes effect (see approvals.test.js
    // for the full two-person-approval workflow — this just confirms fuel routes through it).
    const approveRes = await request(app)
      .post(`/api/v1/approvals/${res.body.data.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId);
    expect(approveRes.status).toBe(200);
  });

  test("Attendant cannot void a sale (403)", async () => {
    // Record a new sale to try to void
    const newSale = await request(app)
      .post("/api/v1/fuel/sales")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({
        pumpNumber: 2,
        fuelType: "Diesel",
        litres: 10,
        pricePerLitre: 175,
        amount: 1750,
        netAmount: 1750,
        paymentMethod: "Cash",
        date: new Date().toISOString().split("T")[0],
      });
    const newSaleId = newSale.body.data?.id;

    const res = await request(app)
      .delete(`/api/v1/fuel/sales/${newSaleId}`)
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(403);
  });
});

// ── Fuel deliveries ───────────────────────────────────────────────────────────

describe("Fuel deliveries", () => {
  let deliveryId;

  test("Manager records a fuel delivery", async () => {
    const res = await request(app)
      .post("/api/v1/fuel/deliveries")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({
        tankId,
        litres: 5000,
        supplier: "Total Kenya",
        date: new Date().toISOString().split("T")[0],
      });

    expect(res.status).toBe(201);
    deliveryId = res.body.data.id;
  });

  test("Manager lists deliveries", async () => {
    const res = await request(app)
      .get("/api/v1/fuel/deliveries")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test("Attendant cannot record deliveries (403)", async () => {
    const res = await request(app)
      .post("/api/v1/fuel/deliveries")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ tankId, litres: 1000, date: new Date().toISOString() });

    expect(res.status).toBe(403);
  });
});
