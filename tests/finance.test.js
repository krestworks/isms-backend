"use strict";
/**
 * Finance module tests — revenue, expenses, P&L aggregation, budgets,
 * budget-vs-actual variance, and permission checks.
 *
 * Note: Attendant has zero `finance.*` permissions in the seeded role matrix
 * (see prisma/seed.js ATTENDANT_CODES), so every finance route is a 403 for
 * that role.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let revenueId;
let expenseId;

const today = new Date();
const year = today.getFullYear();
const month = today.getMonth() + 1;
const monthStr = String(month).padStart(2, "0");
const dateStr = `${year}-${monthStr}-15`;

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
    const res = await request(app).get("/api/v1/finance/revenue");
    expect(res.status).toBe(401);
  });
});

// ── Revenue ───────────────────────────────────────────────────────────────────

describe("Finance revenue", () => {
  test("description and amount are required", async () => {
    const res = await api(managerToken).post("/api/v1/finance/revenue").send({ module: "Water" });
    expect(res.status).toBe(400);
  });

  test("Manager records a revenue entry", async () => {
    const res = await api(managerToken).post("/api/v1/finance/revenue").send({
      date: dateStr, module: "Water", category: "Bulk sales", description: "Water delivery to Kiambu Estates",
      amount: 35000, paymentMethod: "M-Pesa", status: "completed",
    });
    expect(res.status).toBe(201);
    revenueId = res.body.data.id;
  });

  test("Admin lists revenue entries", async () => {
    const res = await api(adminToken).get("/api/v1/finance/revenue");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot view revenue (403 — no finance.* permissions)", async () => {
    const res = await api(attendantToken).get("/api/v1/finance/revenue");
    expect(res.status).toBe(403);
  });

  test("Attendant cannot record revenue (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/finance/revenue").send({ description: "X", amount: 100 });
    expect(res.status).toBe(403);
  });

  test("Manager edits a revenue entry", async () => {
    const res = await api(managerToken).put(`/api/v1/finance/revenue/${revenueId}`).send({ amount: 36000 });
    expect(res.status).toBe(200);
    expect(res.body.data.amount).toBe(36000);
  });
});

// ── Expenses ──────────────────────────────────────────────────────────────────

describe("Finance expenses", () => {
  test("description and amount are required", async () => {
    const res = await api(managerToken).post("/api/v1/finance/expenses").send({ module: "Water" });
    expect(res.status).toBe(400);
  });

  test("Manager records an expense", async () => {
    const res = await api(managerToken).post("/api/v1/finance/expenses").send({
      date: dateStr, module: "Water", category: "Fuel & transport", vendor: "Shell Kiambu", description: "Delivery truck fuel",
      amount: 4000, paymentMethod: "Cash", status: "paid",
    });
    expect(res.status).toBe(201);
    expenseId = res.body.data.id;
  });

  test("Admin lists expenses", async () => {
    const res = await api(adminToken).get("/api/v1/finance/expenses");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot create an expense (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/finance/expenses").send({ description: "X", amount: 100 });
    expect(res.status).toBe(403);
  });

  test("Manager edits an expense", async () => {
    const res = await api(managerToken).put(`/api/v1/finance/expenses/${expenseId}`).send({ amount: 4500 });
    expect(res.status).toBe(200);
    expect(res.body.data.amount).toBe(4500);
  });

  test("Attendant cannot delete an expense (403)", async () => {
    const res = await api(attendantToken).delete(`/api/v1/finance/expenses/${expenseId}`);
    expect(res.status).toBe(403);
  });
});

// ── P&L aggregation ───────────────────────────────────────────────────────────

describe("GET /api/v1/finance/pl", () => {
  test("Manager views profit & loss aggregated by module", async () => {
    const res = await api(managerToken).get(`/api/v1/finance/pl?from=${year}-${monthStr}-01&to=${year}-${monthStr}-28`);
    expect(res.status).toBe(200);
    const waterRow = res.body.data.byModule.find(m => m.module === "Water");
    expect(waterRow.revenue).toBe(36000);
    expect(waterRow.cogs).toBe(4500);
    expect(res.body.data.grossProfit).toBeGreaterThanOrEqual(waterRow.revenue - waterRow.cogs);
  });

  test("Attendant cannot view P&L (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/finance/pl");
    expect(res.status).toBe(403);
  });
});

// ── Budgets ───────────────────────────────────────────────────────────────────

describe("Finance budgets", () => {
  test("year, month, module, and metric are required", async () => {
    const res = await api(adminToken).post("/api/v1/finance/budgets").send({ module: "Water" });
    expect(res.status).toBe(400);
  });

  test("Admin sets a budget target", async () => {
    const res = await api(adminToken).post("/api/v1/finance/budgets").send({
      year, month, module: "Water", metric: "Revenue", amount: 500000,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.amount).toBe(500000);
  });

  test("posting again for the same year/month/module/metric upserts (updates) the amount", async () => {
    const res = await api(adminToken).post("/api/v1/finance/budgets").send({
      year, month, module: "Water", metric: "Revenue", amount: 550000,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.amount).toBe(550000);

    const list = await api(managerToken).get(`/api/v1/finance/budgets?year=${year}&month=${month}`);
    const waterBudgets = list.body.data.filter(b => b.module === "Water" && b.metric === "Revenue");
    expect(waterBudgets.length).toBe(1);
  });

  test("Manager lists budgets", async () => {
    const res = await api(managerToken).get("/api/v1/finance/budgets");
    expect(res.status).toBe(200);
  });

  test("Attendant cannot set a budget (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/finance/budgets").send({ year, month, module: "Water", metric: "Revenue", amount: 1 });
    expect(res.status).toBe(403);
  });
});

// ── Variance ──────────────────────────────────────────────────────────────────

describe("GET /api/v1/finance/variance", () => {
  test("year and month are required", async () => {
    const res = await api(managerToken).get("/api/v1/finance/variance");
    expect(res.status).toBe(400);
  });

  test("Manager views budget-vs-actual variance for Water", async () => {
    const res = await api(managerToken).get(`/api/v1/finance/variance?year=${year}&month=${month}`);
    expect(res.status).toBe(200);
    const waterRevenueRow = res.body.data.rows.find(r => r.module === "Water" && r.metric === "Revenue");
    expect(waterRevenueRow.budget).toBe(550000);
    expect(waterRevenueRow.actual).toBe(36000);
  });

  test("Attendant cannot view variance (403)", async () => {
    const res = await api(attendantToken).get(`/api/v1/finance/variance?year=${year}&month=${month}`);
    expect(res.status).toBe(403);
  });
});
