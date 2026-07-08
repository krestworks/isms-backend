"use strict";
/**
 * Business / POS module tests — verifies that only Admin can enable
 * sub-businesses, and that Managers/Attendants can operate them once enabled.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let businessId;
let categoryId;
let productId;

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

  const stRes = await request(app)
    .get("/api/v1/stations")
    .set("Authorization", `Bearer ${adminToken}`);
  stationId = stRes.body.data?.[0]?.id;
}, 120_000);

// ── Enable sub-business (Admin only) ─────────────────────────────────────────

describe("POST /api/v1/biz/businesses — Admin-only sub-business enablement", () => {
  test("Admin enables a mart sub-business", async () => {
    const res = await request(app)
      .post("/api/v1/biz/businesses")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ type: "mart", name: "Westside Mart", taxRate: 16 });

    expect(res.status).toBe(201);
    expect(res.body.data.type).toBe("mart");
    businessId = res.body.data.id;
  });

  test("Manager cannot enable a sub-business (403)", async () => {
    const res = await request(app)
      .post("/api/v1/biz/businesses")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ type: "pharmacy", name: "Test Pharmacy" });

    expect(res.status).toBe(403);
  });

  test("Attendant cannot enable a sub-business (403)", async () => {
    const res = await request(app)
      .post("/api/v1/biz/businesses")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ type: "pharmacy", name: "Att Pharmacy" });

    expect(res.status).toBe(403);
  });
});

// ── Product catalog (Manager can manage) ─────────────────────────────────────

describe("Biz products — Manager can manage", () => {
  test("Manager creates a category", async () => {
    const res = await request(app)
      .post("/api/v1/biz/categories")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ businessId, name: "Beverages" });

    expect(res.status).toBe(201);
    categoryId = res.body.data.id;
  });

  test("Manager creates a product", async () => {
    const res = await request(app)
      .post("/api/v1/biz/products")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({
        businessId,
        categoryId,
        name: "Mineral Water 500ml",
        price: 50,
        costPrice: 30,
        stockQty: 100,
        unit: "pcs",
      });

    expect(res.status).toBe(201);
    productId = res.body.data.id;
  });

  test("Attendant can view products", async () => {
    const res = await request(app)
      .get("/api/v1/biz/products")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .query({ businessId });

    expect(res.status).toBe(200);
  });

  test("Attendant cannot create products (403)", async () => {
    const res = await request(app)
      .post("/api/v1/biz/products")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ businessId, name: "Chips", price: 20, stockQty: 50, unit: "pcs" });

    expect(res.status).toBe(403);
  });
});

// ── POS sales (Attendant can process) ────────────────────────────────────────

describe("Biz POS sales", () => {
  let saleId;

  test("Attendant processes a POS sale", async () => {
    const res = await request(app)
      .post("/api/v1/biz/sales")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({
        businessId,
        items: [{ productId, name: "Mineral Water 500ml", qty: 2, unitPrice: 50, discount: 0, totalPrice: 100 }],
        subtotal: 100,
        totalAmount: 116,
        taxRate: 16,
        taxAmount: 16,
        paymentMethod: "Cash",
        amountPaid: 116,
        change: 0,
        cashier: "Attendant",
      });

    expect(res.status).toBe(201);
    expect(res.body.data.totalAmount).toBe(116);
    saleId = res.body.data.id;
  });

  test("Manager can view sales", async () => {
    const res = await request(app)
      .get("/api/v1/biz/sales")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .query({ businessId });

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test("Manager requests a void; Admin (a different user) approves it", async () => {
    const reqRes = await request(app)
      .post(`/api/v1/biz/sales/${saleId}/void`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);
    expect(reqRes.status).toBe(202);

    const approveRes = await request(app)
      .post(`/api/v1/approvals/${reqRes.body.data.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId);
    expect(approveRes.status).toBe(200);
  });

  test("Attendant cannot void a sale (403)", async () => {
    // Create a fresh sale to try to void
    const newSale = await request(app)
      .post("/api/v1/biz/sales")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({
        businessId,
        items: [{ productId, name: "Mineral Water 500ml", qty: 1, unitPrice: 50, discount: 0, totalPrice: 50 }],
        subtotal: 50,
        totalAmount: 58,
        taxRate: 16,
        taxAmount: 8,
        paymentMethod: "Cash",
        amountPaid: 58,
        change: 0,
      });
    const newSaleId = newSale.body.data?.id;

    const voidRes = await request(app)
      .post(`/api/v1/biz/sales/${newSaleId}/void`)
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId);

    expect(voidRes.status).toBe(403);
  });
});

// ── Stock management (Manager only) ──────────────────────────────────────────

describe("Biz stock management", () => {
  test("Manager adjusts stock", async () => {
    const res = await request(app)
      .post("/api/v1/biz/products/adjust-stock")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ productId, type: "adjustment", qty: 10, notes: "Recount" });

    expect(res.status).toBe(200);
  });

  test("Attendant cannot adjust stock (403)", async () => {
    const res = await request(app)
      .post("/api/v1/biz/products/adjust-stock")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ productId, type: "adjustment", qty: 5, notes: "Error" });

    expect(res.status).toBe(403);
  });
});
