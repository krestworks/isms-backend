"use strict";
/**
 * Clients (CRM) module tests — client profiles, coupons, cross-module client
 * orders, and permission checks.
 *
 * Note: Attendant has zero `clients.*` permissions in the seeded role matrix
 * (see prisma/seed.js ATTENDANT_CODES), so every clients route is a 403 for
 * that role.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let clientId;
let couponId;
let orderId;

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
    const res = await request(app).get("/api/v1/crm/clients");
    expect(res.status).toBe(401);
  });
});

// ── Clients ───────────────────────────────────────────────────────────────────

describe("Client profiles", () => {
  test("name is required", async () => {
    const res = await api(adminToken).post("/api/v1/crm/clients").send({ phone: "+254700000000" });
    expect(res.status).toBe(400);
  });

  test("Admin creates a client with module tags", async () => {
    const res = await api(adminToken).post("/api/v1/crm/clients").send({
      name: "Kiambu Estates Ltd", phone: "+254700111222", type: "Corporate", modules: ["Fuel", "Water"],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.modules).toEqual(["Fuel", "Water"]);
    clientId = res.body.data.id;
  });

  test("Manager lists clients with modules parsed back to an array", async () => {
    const res = await api(managerToken).get("/api/v1/crm/clients");
    expect(res.status).toBe(200);
    const client = res.body.data.find(c => c.id === clientId);
    expect(Array.isArray(client.modules)).toBe(true);
  });

  test("Attendant cannot view clients (403 — no clients.* permissions)", async () => {
    const res = await api(attendantToken).get("/api/v1/crm/clients");
    expect(res.status).toBe(403);
  });

  test("Attendant cannot create a client (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/crm/clients").send({ name: "X" });
    expect(res.status).toBe(403);
  });

  test("Manager updates a client's status", async () => {
    const res = await api(managerToken).put(`/api/v1/crm/clients/${clientId}`).send({ status: "suspended" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("suspended");
  });
});

// ── Coupons ───────────────────────────────────────────────────────────────────

describe("Client coupons", () => {
  test("code, validFrom, and validTo are required", async () => {
    const res = await api(adminToken).post("/api/v1/crm/coupons").send({ module: "Fuel" });
    expect(res.status).toBe(400);
  });

  test("Admin issues a coupon and the code is upper-cased", async () => {
    const res = await api(adminToken).post("/api/v1/crm/coupons").send({
      code: "save10", module: "Water", discountType: "Percentage", discountValue: 10,
      validFrom: "2026-01-01", validTo: "2026-12-31",
    });
    expect(res.status).toBe(201);
    expect(res.body.data.code).toBe("SAVE10");
    couponId = res.body.data.id;
  });

  test("Manager lists coupons", async () => {
    const res = await api(managerToken).get("/api/v1/crm/coupons");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot view coupons (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/crm/coupons");
    expect(res.status).toBe(403);
  });

  test("Attendant cannot issue a coupon (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/crm/coupons").send({ code: "X", validFrom: "2026-01-01", validTo: "2026-12-31" });
    expect(res.status).toBe(403);
  });

  test("Manager deactivates a coupon", async () => {
    const res = await api(managerToken).put(`/api/v1/crm/coupons/${couponId}`).send({ status: "inactive" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("inactive");
  });
});

// ── Client Orders ─────────────────────────────────────────────────────────────

describe("Client orders", () => {
  test("clientName and description are required", async () => {
    const res = await api(managerToken).post("/api/v1/crm/orders").send({ module: "Water" });
    expect(res.status).toBe(400);
  });

  test("Manager creates a cross-module client order", async () => {
    const res = await api(managerToken).post("/api/v1/crm/orders").send({
      clientId, clientName: "Kiambu Estates Ltd", module: "Water", description: "Bulk water delivery", amount: 35000,
    });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("pending");
    orderId = res.body.data.id;
  });

  test("Admin lists orders with pagination meta", async () => {
    const res = await api(adminToken).get("/api/v1/crm/orders");
    expect(res.status).toBe(200);
    expect(res.body.meta).toHaveProperty("total");
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot view orders (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/crm/orders");
    expect(res.status).toBe(403);
  });

  test("Attendant cannot create an order (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/crm/orders").send({ clientName: "X", description: "Y" });
    expect(res.status).toBe(403);
  });

  test("Manager progresses the order to completed", async () => {
    const res = await api(managerToken).put(`/api/v1/crm/orders/${orderId}`).send({ status: "completed" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("completed");
  });

  test("Admin requests order deletion; Manager approves and it is removed", async () => {
    const res = await api(adminToken).delete(`/api/v1/crm/orders/${orderId}`);
    expect(res.status).toBe(202);
    const approveRes = await api(managerToken).post(`/api/v1/approvals/${res.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);
    const list = await api(adminToken).get("/api/v1/crm/orders");
    expect(list.body.data.some(o => o.id === orderId)).toBe(false);
  });
});
