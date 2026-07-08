"use strict";
/**
 * Central inventory module tests — suppliers, items (+ stock adjustment),
 * stock movement ledger, purchase orders, goods receipts (posting updates
 * stock and linked PO status), dashboard, and permission checks.
 *
 * Note: Attendant has zero `inventory.*` permissions in the seeded role
 * matrix (see prisma/seed.js ATTENDANT_CODES), so every inventory route is
 * a 403 for that role.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let supplierId;
let itemId;
let poId;
let grnId;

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
    const res = await request(app).get("/api/v1/inventory/dashboard");
    expect(res.status).toBe(401);
  });
});

// ── Suppliers ─────────────────────────────────────────────────────────────────

describe("Inventory suppliers", () => {
  test("name is required", async () => {
    const res = await api(adminToken).post("/api/v1/inventory/suppliers").send({ phone: "+254700000000" });
    expect(res.status).toBe(400);
  });

  test("Admin creates a supplier", async () => {
    const res = await api(adminToken).post("/api/v1/inventory/suppliers").send({
      name: "Highland Distributors Ltd", category: "general", phone: "+254700111222",
    });
    expect(res.status).toBe(201);
    supplierId = res.body.data.id;
  });

  test("Manager lists suppliers", async () => {
    const res = await api(managerToken).get("/api/v1/inventory/suppliers");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot view suppliers (403 — no inventory.* permissions)", async () => {
    const res = await api(attendantToken).get("/api/v1/inventory/suppliers");
    expect(res.status).toBe(403);
  });

  test("Attendant cannot create a supplier (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/inventory/suppliers").send({ name: "X" });
    expect(res.status).toBe(403);
  });
});

// ── Items ─────────────────────────────────────────────────────────────────────

describe("Inventory items", () => {
  test("name is required", async () => {
    const res = await api(adminToken).post("/api/v1/inventory/items").send({ category: "general" });
    expect(res.status).toBe(400);
  });

  test("Admin creates an item", async () => {
    const res = await api(adminToken).post("/api/v1/inventory/items").send({
      name: "A4 Printer Paper (Ream)", category: "general", unit: "reams",
      currentQty: 50, reorderLevel: 10, costPrice: 450, sellingPrice: 600, supplierId,
    });
    expect(res.status).toBe(201);
    itemId = res.body.data.id;
  });

  test("duplicate item name at the same station is rejected (409)", async () => {
    const res = await api(adminToken).post("/api/v1/inventory/items").send({ name: "A4 Printer Paper (Ream)" });
    expect(res.status).toBe(409);
  });

  test("Manager lists items with pagination meta", async () => {
    const res = await api(managerToken).get("/api/v1/inventory/items");
    expect(res.status).toBe(200);
    expect(res.body.meta).toHaveProperty("total");
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Admin fetches a single item", async () => {
    const res = await api(adminToken).get(`/api/v1/inventory/items/${itemId}`);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(itemId);
  });

  test("Attendant cannot view items (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/inventory/items");
    expect(res.status).toBe(403);
  });

  test("Manager updates an item's reorder level", async () => {
    const res = await api(managerToken).put(`/api/v1/inventory/items/${itemId}`).send({ reorderLevel: 15 });
    expect(res.status).toBe(200);
    expect(res.body.data.reorderLevel).toBe(15);
  });
});

// ── Stock adjustment ──────────────────────────────────────────────────────────

describe("Inventory stock adjustment", () => {
  test("issuing stock decreases currentQty and logs a movement", async () => {
    const res = await api(managerToken).post(`/api/v1/inventory/items/${itemId}/adjust`).send({
      type: "issue", qty: 20, reference: "Internal use", notes: "Office supplies",
    });
    expect(res.status).toBe(200);
    expect(res.body.data.currentQty).toBe(30);
  });

  test("stock cannot go negative — issuing more than available floors at 0", async () => {
    const res = await api(managerToken).post(`/api/v1/inventory/items/${itemId}/adjust`).send({
      type: "issue", qty: 999,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.currentQty).toBe(0);
  });

  test("a positive adjustment increases currentQty", async () => {
    const res = await api(managerToken).post(`/api/v1/inventory/items/${itemId}/adjust`).send({
      type: "adjustment", qty: 25, notes: "Recount correction",
    });
    expect(res.status).toBe(200);
    expect(res.body.data.currentQty).toBe(25);
  });

  test("Attendant cannot adjust stock (403)", async () => {
    const res = await api(attendantToken).post(`/api/v1/inventory/items/${itemId}/adjust`).send({ type: "adjustment", qty: 5 });
    expect(res.status).toBe(403);
  });

  test("movements list reflects the adjustments", async () => {
    const res = await api(adminToken).get(`/api/v1/inventory/movements?itemId=${itemId}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(3);
  });
});

// ── Purchase Orders ───────────────────────────────────────────────────────────

describe("Inventory purchase orders", () => {
  test("at least one item is required", async () => {
    const res = await api(managerToken).post("/api/v1/inventory/po").send({ supplierName: "Highland Distributors Ltd" });
    expect(res.status).toBe(400);
  });

  test("Manager creates a purchase order and totals are computed", async () => {
    const res = await api(managerToken).post("/api/v1/inventory/po").send({
      supplierId, supplierName: "Highland Distributors Ltd",
      items: [{ itemId, itemName: "A4 Printer Paper (Ream)", orderedQty: 50, unitCost: 450 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalAmount).toBe(22500);
    expect(res.body.data.status).toBe("draft");
    poId = res.body.data.id;
  });

  test("Admin lists purchase orders", async () => {
    const res = await api(adminToken).get("/api/v1/inventory/po");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Admin fetches a single PO with items included", async () => {
    const res = await api(adminToken).get(`/api/v1/inventory/po/${poId}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.items)).toBe(true);
  });

  test("Attendant cannot create a purchase order (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/inventory/po").send({ items: [{ itemName: "X", orderedQty: 1, unitCost: 1 }] });
    expect(res.status).toBe(403);
  });

  test("Manager marks the PO as sent", async () => {
    const res = await api(managerToken).put(`/api/v1/inventory/po/${poId}`).send({ status: "sent" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("sent");
  });
});

// ── Goods Receipts ────────────────────────────────────────────────────────────

describe("Inventory goods receipts", () => {
  test("at least one item is required", async () => {
    const res = await api(managerToken).post("/api/v1/inventory/grn").send({ poId });
    expect(res.status).toBe(400);
  });

  test("Manager creates a GRN against the PO (partial receipt)", async () => {
    const res = await api(managerToken).post("/api/v1/inventory/grn").send({
      poId, supplierName: "Highland Distributors Ltd",
      items: [{ itemId, itemName: "A4 Printer Paper (Ream)", expectedQty: 50, receivedQty: 30, unitCost: 450 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalAmount).toBe(13500);
    expect(res.body.data.status).toBe("pending");
    grnId = res.body.data.id;
  });

  test("Admin lists GRNs", async () => {
    const res = await api(adminToken).get("/api/v1/inventory/grn");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot create a GRN (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/inventory/grn").send({ items: [{ itemName: "X", receivedQty: 1 }] });
    expect(res.status).toBe(403);
  });

  test("posting the GRN increases item stock, logs a movement, and marks the PO partial (30 of 50 received)", async () => {
    const before = await api(adminToken).get(`/api/v1/inventory/items/${itemId}`);
    const qtyBefore = before.body.data.currentQty;

    const res = await api(managerToken).post(`/api/v1/inventory/grn/${grnId}/post`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("posted");

    const after = await api(adminToken).get(`/api/v1/inventory/items/${itemId}`);
    expect(after.body.data.currentQty).toBe(qtyBefore + 30);

    const po = await api(adminToken).get(`/api/v1/inventory/po/${poId}`);
    expect(po.body.data.status).toBe("partial");
    expect(po.body.data.items[0].receivedQty).toBe(30);
  });

  test("posting an already-posted GRN is rejected (409)", async () => {
    const res = await api(managerToken).post(`/api/v1/inventory/grn/${grnId}/post`);
    expect(res.status).toBe(409);
  });

  test("Attendant cannot post a GRN (403)", async () => {
    const res = await api(attendantToken).post(`/api/v1/inventory/grn/${grnId}/post`);
    expect(res.status).toBe(403);
  });
});

// ── Dashboard ─────────────────────────────────────────────────────────────────

describe("GET /api/v1/inventory/dashboard", () => {
  test("Admin can view the dashboard summary", async () => {
    const res = await api(adminToken).get("/api/v1/inventory/dashboard");
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty("totalItems");
    expect(res.body.data).toHaveProperty("lowStockItems");
  });

  test("Attendant cannot view the dashboard (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/inventory/dashboard");
    expect(res.status).toBe(403);
  });
});
