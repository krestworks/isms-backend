"use strict";
/**
 * Cross-station scoping (IDOR) — a Manager assigned to Station A must not be
 * able to read or mutate records belonging to Station B, even though they
 * hold the exact same RBAC permission a Station-B manager would use for the
 * same action. Before this fix, nearly every module's update/delete handler
 * fetched a record by id and mutated it directly with no ownership check at
 * all — this file exercises one representative endpoint per fixed controller
 * to prove requireModuleEnabled()-adjacent canAccessStation() checks are
 * actually wired in, not just present in one sampled function.
 */

const { app, request, resetTestDb } = require("./helpers");
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

let adminToken;
let stationA, stationB;
let managerAToken, managerBToken;

beforeAll(async () => {
  await resetTestDb();

  const ad = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
  adminToken = ad.body.data.accessToken;

  const stRes = await request(app)
    .get("/api/v1/stations")
    .set("Authorization", `Bearer ${adminToken}`);
  stationA = stRes.body.data[0].id;

  const stBRes = await request(app)
    .post("/api/v1/stations")
    .set("Authorization", `Bearer ${adminToken}`)
    .send({ name: `Scoping Test Station B ${Date.now()}`, type: "Branch" });
  stationB = stBRes.body.data.id;
  // New stations default to HR-only — enable everything this file touches.
  for (const mod of ["fuel", "lpg", "water", "auto", "carwash", "pos"]) {
    await request(app)
      .put(`/api/v1/stations/${stationB}/modules/${mod}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isEnabled: true });
  }

  // Re-use the seeded manager as "Manager A" (homeLocation already = stationA).
  const mgA = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
  managerAToken = mgA.body.data.accessToken;

  // Create a second Manager assigned to Station B via the invite flow —
  // inviteToken is stored in plaintext, so it can be read directly from the DB.
  const bEmail = `scoping.managerb.${Date.now()}@isms.co.ke`;
  await request(app)
    .post("/api/v1/users")
    .set("Authorization", `Bearer ${adminToken}`)
    .send({
      email: bEmail, name: "Manager B", activeRole: "Manager",
      roles: ["Manager", "Employee"], homeLocation: stationB, sendInvite: true,
    });
  const createdB = await prisma.user.findUnique({ where: { email: bEmail } });
  await request(app)
    .post("/api/v1/auth/invite/accept")
    .send({ token: createdB.inviteToken, password: "ManagerB@123" });
  const mgB = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: bEmail, password: "ManagerB@123" });
  managerBToken = mgB.body.data.accessToken;
}, 120_000);

afterAll(async () => { await prisma.$disconnect(); });

function asA(method, url) { return request(app)[method](url).set("Authorization", `Bearer ${managerAToken}`).set("x-station-id", stationA); }
function asB(method, url) { return request(app)[method](url).set("Authorization", `Bearer ${managerBToken}`).set("x-station-id", stationB); }

describe("Cross-station scoping — fuel", () => {
  test("Manager B cannot update a fuel tank created at Station A", async () => {
    const tank = await asA("post", "/api/v1/fuel/tanks").send({ name: "Scoping Tank", fuelType: "Diesel", capacity: 1000 });
    expect(tank.status).toBe(201);

    const res = await asB("put", `/api/v1/fuel/tanks/${tank.body.data.id}`).send({ status: "maintenance" });
    expect(res.status).toBe(403);
  });

  test("Fuel sale receipt PDF is scoped to its own station", async () => {
    const sale = await asA("post", "/api/v1/fuel/sales").send({
      pumpNumber: 9, fuelType: "Diesel", litres: 5, pricePerLitre: 180, amount: 900, netAmount: 900,
      paymentMethod: "Cash", date: "2026-01-15",
    });
    expect(sale.status).toBe(201);

    // The canAccessStation() check runs before any PDF work, so this proves the
    // scoping guard fires — the actual PDF render (Puppeteer) isn't exercised
    // here since its ESM entry point crashes under Jest's CJS loader (see the
    // comment atop services/pdfService.js); that path is exercised manually
    // via a running server instead.
    const denied = await asB("get", `/api/v1/fuel/sales/${sale.body.data.id}/receipt.pdf`);
    expect(denied.status).toBe(403);
  });
});

describe("Cross-station scoping — lpg", () => {
  test("Manager B cannot update a cylinder created at Station A", async () => {
    const cyl = await asA("post", "/api/v1/lpg/cylinders").send({ serialNo: `SCOPE-${Date.now()}`, size: "13kg" });
    expect(cyl.status).toBe(201);

    const res = await asB("put", `/api/v1/lpg/cylinders/${cyl.body.data.id}`).send({ condition: "damaged" });
    expect(res.status).toBe(403);
  });

  test("LPG sale receipt PDF is scoped to its own station", async () => {
    const cyl = await asA("post", "/api/v1/lpg/cylinders").send({ serialNo: `SCOPE-SALE-${Date.now()}`, size: "6kg", status: "available" });
    expect(cyl.status).toBe(201);
    const sale = await asA("post", "/api/v1/lpg/sales").send({
      date: "2026-01-15", cylinderSize: "6kg", quantity: 1, unitPrice: 1500,
    });
    expect(sale.status).toBe(201);

    const denied = await asB("get", `/api/v1/lpg/sales/${sale.body.data.id}/receipt.pdf`);
    expect(denied.status).toBe(403);
  });
});

describe("Cross-station scoping — water", () => {
  test("Manager B cannot update a production record created at Station A", async () => {
    const prod = await asA("post", "/api/v1/water/production").send({ date: "2026-01-15", litresProduced: 500 });
    expect(prod.status).toBe(201);

    const res = await asB("put", `/api/v1/water/production/${prod.body.data.id}`).send({ litresProduced: 999 });
    expect(res.status).toBe(403);
  });

  test("Water sale receipt PDF is scoped to its own station", async () => {
    const prod = await asA("post", "/api/v1/water/production").send({ date: "2026-01-15", litresProduced: 200 });
    expect(prod.status).toBe(201);
    const sale = await asA("post", "/api/v1/water/sales").send({ date: "2026-01-15", litres: 20, pricePerLitre: 50 });
    expect(sale.status).toBe(201);

    const denied = await asB("get", `/api/v1/water/sales/${sale.body.data.id}/receipt.pdf`);
    expect(denied.status).toBe(403);
  });
});

describe("Cross-station scoping — auto", () => {
  test("Manager B cannot update a service record created at Station A", async () => {
    const rec = await asA("post", "/api/v1/auto/service-records").send({
      date: "2026-01-15", vehicleReg: "KAA 001A", customerName: "Scope Test", serviceType: "Oil Change",
    });
    expect(rec.status).toBe(201);

    const res = await asB("put", `/api/v1/auto/service-records/${rec.body.data.id}`).send({ status: "completed" });
    expect(res.status).toBe(403);
  });

  test("Auto bill receipt PDF is scoped to its own station", async () => {
    const bill = await asA("post", "/api/v1/auto/bills").send({
      date: "2026-01-15", customerName: "Scope Test", vehicleReg: "KAA 003C", labourCharges: 1000,
    });
    expect(bill.status).toBe(201);

    const denied = await asB("get", `/api/v1/auto/bills/${bill.body.data.id}/receipt.pdf`);
    expect(denied.status).toBe(403);
  });
});

describe("Cross-station scoping — carwash", () => {
  test("Manager B cannot update a sale created at Station A", async () => {
    const sale = await asA("post", "/api/v1/carwash/sales").send({ date: "2026-01-15", vehicleReg: "KAA 002B", washPackage: "Basic" });
    expect(sale.status).toBe(201);

    const res = await asB("put", `/api/v1/carwash/sales/${sale.body.data.id}`).send({ status: "void" });
    expect(res.status).toBe(403);
  });

  test("Carwash sale receipt PDF is scoped to its own station", async () => {
    const sale = await asA("post", "/api/v1/carwash/sales").send({ date: "2026-01-15", vehicleReg: "KAA 004D", washPackage: "Premium", amount: 500 });
    expect(sale.status).toBe(201);

    const denied = await asB("get", `/api/v1/carwash/sales/${sale.body.data.id}/receipt.pdf`);
    expect(denied.status).toBe(403);
  });
});

describe("Cross-station scoping — inventory", () => {
  test("Manager B cannot read or update an inventory item created at Station A", async () => {
    const item = await asA("post", "/api/v1/inventory/items").send({ name: `Scope Item ${Date.now()}`, category: "general" });
    expect(item.status).toBe(201);

    const getRes = await asB("get", `/api/v1/inventory/items/${item.body.data.id}`);
    expect(getRes.status).toBe(403);

    const putRes = await asB("put", `/api/v1/inventory/items/${item.body.data.id}`).send({ currentQty: 999 });
    expect(putRes.status).toBe(403);
  });
});

describe("Cross-station scoping — clients (CRM)", () => {
  test("Manager B cannot update a client created at Station A", async () => {
    const client = await asA("post", "/api/v1/crm/clients").send({ name: `Scope Client ${Date.now()}` });
    expect(client.status).toBe(201);

    const res = await asB("put", `/api/v1/crm/clients/${client.body.data.id}`).send({ name: "Hijacked" });
    expect(res.status).toBe(403);
  });
});

describe("Station module toggle — permission boundary", () => {
  test("Manager (no stations.manage) cannot toggle any station's modules", async () => {
    const res = await asB("put", `/api/v1/stations/${stationA}/modules/fuel`).send({ isEnabled: false });
    expect(res.status).toBe(403);
  });

  test("Admin CAN toggle modules for a station in their own account", async () => {
    const res = await request(app)
      .put(`/api/v1/stations/${stationB}/modules/fuel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isEnabled: false });
    expect(res.status).toBe(200);
    // restore for hygiene
    await request(app)
      .put(`/api/v1/stations/${stationB}/modules/fuel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isEnabled: true });
  });
});
