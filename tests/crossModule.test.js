"use strict";
/**
 * Cross-module integration tests:
 *   - Part A: Central inventory sync (BizProduct/AutoPart/FuelTank <-> InventoryItem, both directions)
 *   - Part B: Finance auto-posting from sales (Fuel/LPG/Water/Carwash/Business) + reversal on void
 *   - Part C: Client stats (totalSpent/visits) auto-update from ClientOrder
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let stationId;

beforeAll(async () => {
  await resetTestDb();

  const ad = await request(app).post("/api/v1/auth/login").send({ email: "admin@isms.co.ke", password: "Admin@1234" });
  adminToken = ad.body.data.accessToken;

  const mg = await request(app).post("/api/v1/auth/login").send({ email: "manager@isms.co.ke", password: "Manager@1234" });
  managerToken = mg.body.data.accessToken;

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

async function findInventoryItemBySource(sourceModule, sourceId) {
  const res = await api(adminToken).get("/api/v1/inventory/items");
  return res.body.data.find(i => i.sourceModule === sourceModule && i.sourceId === sourceId);
}

// ── Part A: Central inventory sync ────────────────────────────────────────────

describe("Central inventory sync — Business", () => {
  let businessId, productId;

  test("creating a BizProduct creates a linked InventoryItem", async () => {
    const biz = await api(adminToken).post("/api/v1/biz/businesses").send({ type: "mart", name: "Sync Test Mart" });
    businessId = biz.body.data.id;

    const product = await api(adminToken).post("/api/v1/biz/products").send({
      businessId, name: "Sync Test Soda", price: 100, costPrice: 60, stockQty: 50, reorderLevel: 5,
    });
    productId = product.body.data.id;

    const item = await findInventoryItemBySource("business", productId);
    expect(item).toBeTruthy();
    expect(item.currentQty).toBe(50);
    expect(item.name).toBe("Sync Test Soda");
  });

  test("adjusting stock in Business updates the linked InventoryItem", async () => {
    await api(adminToken).post("/api/v1/biz/products/adjust-stock").send({
      productId, type: "purchase_in", qty: 20, notes: "Restock",
    });
    const item = await findInventoryItemBySource("business", productId);
    expect(item.currentQty).toBe(70);
  });

  test("adjusting stock centrally pushes back down to BizProduct", async () => {
    const item = await findInventoryItemBySource("business", productId);
    // Central inventory's adjustStock is delta-based even for type "adjustment"
    // (unlike Biz's own adjustStock, which treats "adjustment" as an absolute
    // set) — pre-existing, unrelated behavior; not something this sync changes.
    await api(adminToken).post(`/api/v1/inventory/items/${item.id}/adjust`).send({ type: "adjustment", qty: 40 });

    const products = await api(adminToken).get(`/api/v1/biz/products?businessId=${businessId}`);
    const product = products.body.data.find(p => p.id === productId);
    expect(product.stockQty).toBe(item.currentQty + 40);
  });

  test("deleting the BizProduct removes the linked InventoryItem", async () => {
    const reqRes = await api(adminToken).delete(`/api/v1/biz/products/${productId}`);
    expect(reqRes.status).toBe(202);
    const approveRes = await api(managerToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);
    const item = await findInventoryItemBySource("business", productId);
    expect(item).toBeUndefined();
  });
});

describe("Central inventory sync — Auto", () => {
  let partId;

  test("creating an AutoPart creates a linked InventoryItem", async () => {
    const part = await api(adminToken).post("/api/v1/auto/parts").send({
      name: "Sync Test Brake Pads", category: "Brakes", stockQty: 30, buyingPrice: 500, sellingPrice: 800,
    });
    partId = part.body.data.id;

    const item = await findInventoryItemBySource("auto", partId);
    expect(item).toBeTruthy();
    expect(item.currentQty).toBe(30);
  });

  test("updating the AutoPart's stock updates the linked InventoryItem", async () => {
    await api(adminToken).put(`/api/v1/auto/parts/${partId}`).send({ stockQty: 25 });
    const item = await findInventoryItemBySource("auto", partId);
    expect(item.currentQty).toBe(25);
  });

  test("central adjustment pushes back down to AutoPart", async () => {
    const item = await findInventoryItemBySource("auto", partId);
    await api(adminToken).post(`/api/v1/inventory/items/${item.id}/adjust`).send({ type: "adjustment", qty: 10 });
    const parts = await api(adminToken).get("/api/v1/auto/parts");
    expect(parts.body.data.find(p => p.id === partId).stockQty).toBe(item.currentQty + 10);
  });
});

describe("Central inventory sync — Fuel", () => {
  let tankId;

  test("creating a FuelTank creates a linked InventoryItem in litres", async () => {
    const tank = await api(adminToken).post("/api/v1/fuel/tanks").send({
      name: "Sync Test Tank", fuelType: "Diesel", capacity: 10000, currentLevel: 4000,
    });
    tankId = tank.body.data.id;

    const item = await findInventoryItemBySource("fuel", tankId);
    expect(item).toBeTruthy();
    expect(item.currentQty).toBe(4000);
    expect(item.unit).toBe("litres");
  });

  test("recording a dip reading updates the linked InventoryItem", async () => {
    await api(adminToken).post(`/api/v1/fuel/tanks/${tankId}/dip`).send({ reading: 3500 });
    const item = await findInventoryItemBySource("fuel", tankId);
    expect(item.currentQty).toBe(3500);
  });

  test("recording a fuel sale decrements the linked InventoryItem too", async () => {
    await api(managerToken).post("/api/v1/fuel/sales").send({
      tankId, pumpNumber: 1, fuelType: "Diesel", litres: 100, pricePerLitre: 180,
      amount: 18000, netAmount: 18000, paymentMethod: "Cash", date: new Date().toISOString().split("T")[0],
    });
    const item = await findInventoryItemBySource("fuel", tankId);
    expect(item.currentQty).toBe(3400);
  });
});

describe("Central inventory sync — LPG (computed per-size cylinder count)", () => {
  const size = "SyncTest13kg";

  test("registering cylinders creates a linked InventoryItem counting available stock", async () => {
    for (let i = 0; i < 3; i++) {
      await api(adminToken).post("/api/v1/lpg/cylinders").send({
        serialNo: `SYNC-${size}-${i}`, size, sellingPrice: 2800, buyingPrice: 2200,
      });
    }
    const item = await findInventoryItemBySource("lpg", `${stationId}:${size}`);
    expect(item).toBeTruthy();
    expect(item.currentQty).toBe(3);
    expect(item.unit).toBe("cylinders");
  });

  test("a sale decrements the linked InventoryItem", async () => {
    await api(managerToken).post("/api/v1/lpg/sales").send({
      date: new Date().toISOString().split("T")[0], cylinderSize: size, unitPrice: 2800,
    });
    const item = await findInventoryItemBySource("lpg", `${stationId}:${size}`);
    expect(item.currentQty).toBe(2);
  });

  test("voiding the sale restores the linked InventoryItem count", async () => {
    const saleRes = await api(adminToken).get("/api/v1/lpg/sales");
    const sale = saleRes.body.data.find(s => s.cylinderSize === size && s.paymentStatus !== "voided");
    const reqRes = await api(adminToken).delete(`/api/v1/lpg/sales/${sale.id}`);
    expect(reqRes.status).toBe(202);
    const approveRes = await api(managerToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);

    const item = await findInventoryItemBySource("lpg", `${stationId}:${size}`);
    expect(item.currentQty).toBe(3);
  });

  test("deleting a cylinder decrements the linked InventoryItem", async () => {
    const cylRes = await api(adminToken).get("/api/v1/lpg/cylinders");
    const cyl = cylRes.body.data.find(c => c.size === size && c.status === "available");
    const reqRes = await api(adminToken).delete(`/api/v1/lpg/cylinders/${cyl.id}`);
    expect(reqRes.status).toBe(202);
    const approveRes = await api(managerToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);

    const item = await findInventoryItemBySource("lpg", `${stationId}:${size}`);
    expect(item.currentQty).toBe(2);
  });
});

// ── Part B: Finance auto-posting ──────────────────────────────────────────────

describe("Finance auto-posting from sales", () => {
  let tankId, fuelSaleId;

  test("recording a paid fuel sale auto-posts a FinanceRevenue row", async () => {
    const tank = await api(adminToken).post("/api/v1/fuel/tanks").send({
      name: "Finance Test Tank", fuelType: "Super", capacity: 10000, currentLevel: 5000,
    });
    tankId = tank.body.data.id;

    const sale = await api(managerToken).post("/api/v1/fuel/sales").send({
      tankId, pumpNumber: 2, fuelType: "Super", litres: 30, pricePerLitre: 190,
      amount: 5700, netAmount: 5700, paymentMethod: "Cash", date: new Date().toISOString().split("T")[0],
    });
    fuelSaleId = sale.body.data.id;

    const revenue = await api(adminToken).get("/api/v1/finance/revenue?module=Fuel");
    const posted = revenue.body.data.find(r => r.reference === sale.body.data.receiptNo);
    expect(posted).toBeTruthy();
    expect(posted.amount).toBe(5700);
    expect(posted.status).toBe("completed");
  });

  test("voiding the sale (via approval) reverses the FinanceRevenue row", async () => {
    const requestRes = await api(managerToken).delete(`/api/v1/fuel/sales/${fuelSaleId}`);
    expect(requestRes.status).toBe(202);
    const approveRes = await api(adminToken).post(`/api/v1/approvals/${requestRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);

    const revenue = await api(adminToken).get("/api/v1/finance/revenue?module=Fuel&status=reversed");
    const reversed = revenue.body.data.find(r => r.reference === approveRes.body.data.result.receiptNo);
    expect(reversed).toBeTruthy();
    expect(reversed.status).toBe("reversed");
  });

  test("a reversed revenue row is excluded from P&L", async () => {
    const pl = await api(managerToken).get("/api/v1/finance/pl");
    const fuelRow = pl.body.data.byModule.find(m => m.module === "Fuel");
    // An earlier describe block ("Central inventory sync — Fuel") posted an
    // unvoided 18,000 sale — that one should still count. The 5,700 sale
    // voided just above should not. 18000 + 0 = 18000, not 18000 + 5700.
    expect(fuelRow?.revenue ?? 0).toBe(18000);
  });

  test("a Business POS sale auto-posts revenue, and voiding it reverses that too", async () => {
    const biz = await api(adminToken).post("/api/v1/biz/businesses").send({ type: "pharmacy", name: "Finance Test Pharmacy" });
    const product = await api(adminToken).post("/api/v1/biz/products").send({
      businessId: biz.body.data.id, name: "Finance Test Item", price: 200, stockQty: 10,
    });
    const sale = await api(managerToken).post("/api/v1/biz/sales").send({
      businessId: biz.body.data.id,
      items: [{ productId: product.body.data.id, name: "Finance Test Item", qty: 2, unitPrice: 200, totalPrice: 400 }],
      subtotal: 400, totalAmount: 400, paymentMethod: "Cash", amountPaid: 400,
    });
    const saleRef = sale.body.data.saleRef;

    const revenue = await api(adminToken).get("/api/v1/finance/revenue?module=Business");
    expect(revenue.body.data.find(r => r.reference === saleRef)).toBeTruthy();

    const requestRes = await api(managerToken).post(`/api/v1/biz/sales/${sale.body.data.id}/void`);
    const approveRes = await api(adminToken).post(`/api/v1/approvals/${requestRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);

    const revenueAfter = await api(adminToken).get("/api/v1/finance/revenue?module=Business&status=reversed");
    expect(revenueAfter.body.data.find(r => r.reference === saleRef)).toBeTruthy();
  });

  test("a Business expense auto-posts a FinanceExpense row", async () => {
    const biz = await api(adminToken).post("/api/v1/biz/businesses").send({ type: "restaurant", name: "Finance Test Diner" });
    await api(adminToken).post("/api/v1/biz/expenses").send({
      businessId: biz.body.data.id, description: "Cleaning supplies", amount: 1500, category: "Operations",
    });
    const expenses = await api(adminToken).get("/api/v1/finance/expenses?module=Business");
    expect(expenses.body.data.some(e => e.description === "Cleaning supplies" && e.amount === 1500)).toBe(true);
  });
});

// ── Part C: Client stats from ClientOrder ─────────────────────────────────────

describe("Client stats auto-update from ClientOrder", () => {
  let clientId;

  test("creating a completed order immediately increments totalSpent/visits", async () => {
    const client = await api(adminToken).post("/api/v1/crm/clients").send({ name: "Cross Module Client" });
    clientId = client.body.data.id;

    await api(managerToken).post("/api/v1/crm/orders").send({
      clientId, clientName: "Cross Module Client", module: "Fuel", description: "Bulk fuel order",
      amount: 5000, status: "completed",
    });

    const updated = await api(adminToken).get("/api/v1/crm/clients");
    const c = updated.body.data.find(x => x.id === clientId);
    expect(c.totalSpent).toBe(5000);
    expect(c.visits).toBe(1);
  });

  test("a pending order does NOT increment stats until it transitions to completed", async () => {
    const order = await api(managerToken).post("/api/v1/crm/orders").send({
      clientId, clientName: "Cross Module Client", module: "Water", description: "Water delivery", amount: 3000, status: "pending",
    });

    let c = (await api(adminToken).get("/api/v1/crm/clients")).body.data.find(x => x.id === clientId);
    expect(c.totalSpent).toBe(5000); // unchanged

    await api(managerToken).put(`/api/v1/crm/orders/${order.body.data.id}`).send({ status: "completed" });
    c = (await api(adminToken).get("/api/v1/crm/clients")).body.data.find(x => x.id === clientId);
    expect(c.totalSpent).toBe(8000);
    expect(c.visits).toBe(2);
  });

  test("updating an already-completed order again does not double-increment", async () => {
    const orders = await api(adminToken).get("/api/v1/crm/orders");
    const order = orders.body.data.find(o => o.clientId === clientId && o.status === "completed" && o.amount === 3000);

    await api(managerToken).put(`/api/v1/crm/orders/${order.id}`).send({ notes: "just a note update" });
    const c = (await api(adminToken).get("/api/v1/crm/clients")).body.data.find(x => x.id === clientId);
    expect(c.totalSpent).toBe(8000); // unchanged
    expect(c.visits).toBe(2);
  });
});
