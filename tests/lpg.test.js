"use strict";
/**
 * LPG module tests — cylinder registry, stock-aware sales (deduct/restore on
 * void), refills, suppliers, orders, invoices, and permission checks.
 *
 * Note: Attendant has zero `lpg.*` permissions in the seeded role matrix
 * (see prisma/seed.js ATTENDANT_CODES), so every lpg route is a 403 for
 * that role.
 */

jest.mock("../src/services/emailService", () => ({
  sendInviteEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendPasswordResetEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendPayslipEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendInvoiceEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendEmailVerificationEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
  sendLoginOtpEmail: jest.fn().mockResolvedValue({ sent: true, messageId: "mock" }),
}));

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let cylinderId;
let saleId;
let supplierId;
let orderId;
let invoiceId;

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

// ── Summary ───────────────────────────────────────────────────────────────────

describe("GET /api/v1/lpg/summary", () => {
  test("Manager can view LPG summary", async () => {
    const res = await api(managerToken).get("/api/v1/lpg/summary");
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty("totalCylinders");
  });

  test("Attendant cannot view LPG summary (403 — no lpg.* permissions)", async () => {
    const res = await api(attendantToken).get("/api/v1/lpg/summary");
    expect(res.status).toBe(403);
  });

  test("unauthenticated returns 401", async () => {
    const res = await request(app).get("/api/v1/lpg/summary");
    expect(res.status).toBe(401);
  });
});

// ── Cylinders ─────────────────────────────────────────────────────────────────

describe("LPG cylinders CRUD", () => {
  test("serial number is required", async () => {
    const res = await api(adminToken).post("/api/v1/lpg/cylinders").send({ size: "13kg" });
    expect(res.status).toBe(400);
  });

  test("Admin registers a cylinder", async () => {
    const res = await api(adminToken).post("/api/v1/lpg/cylinders").send({
      serialNo: "LPG-13KG-0001", size: "13kg", weight: 13, condition: "full", sellingPrice: 2800,
    });
    expect(res.status).toBe(201);
    cylinderId = res.body.data.id;
  });

  test("duplicate serial number at the same station is rejected (409)", async () => {
    const res = await api(adminToken).post("/api/v1/lpg/cylinders").send({ serialNo: "LPG-13KG-0001", size: "13kg" });
    expect(res.status).toBe(409);
  });

  test("Manager lists cylinders", async () => {
    const res = await api(managerToken).get("/api/v1/lpg/cylinders");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot view cylinders (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/lpg/cylinders");
    expect(res.status).toBe(403);
  });

  test("Manager updates a cylinder's condition", async () => {
    const res = await api(managerToken).put(`/api/v1/lpg/cylinders/${cylinderId}`).send({ condition: "empty" });
    expect(res.status).toBe(200);
    expect(res.body.data.condition).toBe("empty");
  });
});

// ── Sales — stock-aware deduction and void restoration ─────────────────────────

describe("LPG sales", () => {
  test("selling a size with zero available cylinders is rejected (422)", async () => {
    const res = await api(managerToken).post("/api/v1/lpg/sales").send({
      date: new Date().toISOString().split("T")[0], cylinderSize: "50kg", unitPrice: 9500,
    });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/insufficient stock/i);
  });

  test("date, cylinderSize, and unitPrice are required", async () => {
    const res = await api(managerToken).post("/api/v1/lpg/sales").send({ date: new Date().toISOString().split("T")[0] });
    expect(res.status).toBe(400);
  });

  test("Manager records a sale, which marks the available cylinder as sold", async () => {
    const res = await api(managerToken).post("/api/v1/lpg/sales").send({
      date: new Date().toISOString().split("T")[0], customer: "Jane Wanjiru", cylinderSize: "13kg",
      quantity: 1, unitPrice: 2800, exchangeType: "New",
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalAmount).toBe(2800);
    saleId = res.body.data.id;

    const cyl = await api(adminToken).get(`/api/v1/lpg/cylinders`);
    const sold = cyl.body.data.find(c => c.id === cylinderId);
    expect(sold.status).toBe("sold");
  });

  test("selling another 13kg cylinder now fails — none left available (422)", async () => {
    const res = await api(managerToken).post("/api/v1/lpg/sales").send({
      date: new Date().toISOString().split("T")[0], cylinderSize: "13kg", unitPrice: 2800,
    });
    expect(res.status).toBe(422);
  });

  test("Admin can view LPG sales", async () => {
    const res = await api(adminToken).get("/api/v1/lpg/sales");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test("Attendant cannot record a sale (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/lpg/sales").send({
      date: new Date().toISOString().split("T")[0], cylinderSize: "13kg", unitPrice: 2800,
    });
    expect(res.status).toBe(403);
  });

  test("Manager requests a void; Admin (a different user) approves it, which restores the cylinder", async () => {
    const reqRes = await api(managerToken).delete(`/api/v1/lpg/sales/${saleId}`);
    expect(reqRes.status).toBe(202);

    const approveRes = await api(adminToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);

    const cyl = await api(adminToken).get(`/api/v1/lpg/cylinders`);
    const restored = cyl.body.data.find(c => c.id === cylinderId);
    expect(restored.status).toBe("available");
  });

  test("Attendant cannot void a sale (403)", async () => {
    const resale = await api(managerToken).post("/api/v1/lpg/sales").send({
      date: new Date().toISOString().split("T")[0], cylinderSize: "13kg", unitPrice: 2800,
    });
    const res = await api(attendantToken).delete(`/api/v1/lpg/sales/${resale.body.data.id}`);
    expect(res.status).toBe(403);
  });
});

// ── Refills ───────────────────────────────────────────────────────────────────

describe("LPG refills", () => {
  test("date, cylinderSize, and supplier are required", async () => {
    const res = await api(managerToken).post("/api/v1/lpg/refills").send({ cylinderSize: "13kg" });
    expect(res.status).toBe(400);
  });

  test("Manager logs a refill and totalCost is computed", async () => {
    const res = await api(managerToken).post("/api/v1/lpg/refills").send({
      date: new Date().toISOString().split("T")[0], cylinderSize: "13kg", quantity: 20, costPerUnit: 2000, supplier: "Kenya Gas Distributors Ltd",
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalCost).toBe(40000);
  });

  test("Admin lists refills", async () => {
    const res = await api(adminToken).get("/api/v1/lpg/refills");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot log a refill (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/lpg/refills").send({
      date: new Date().toISOString().split("T")[0], cylinderSize: "13kg", supplier: "X",
    });
    expect(res.status).toBe(403);
  });
});

// ── Suppliers ─────────────────────────────────────────────────────────────────

describe("LPG suppliers", () => {
  test("name is required", async () => {
    const res = await api(adminToken).post("/api/v1/lpg/suppliers").send({ phone: "+254700000000" });
    expect(res.status).toBe(400);
  });

  test("Admin creates a supplier", async () => {
    const res = await api(adminToken).post("/api/v1/lpg/suppliers").send({ name: "Kenya Gas Distributors Ltd", phone: "+254700111222" });
    expect(res.status).toBe(201);
    supplierId = res.body.data.id;
  });

  test("duplicate supplier name at the same station is rejected (409)", async () => {
    const res = await api(adminToken).post("/api/v1/lpg/suppliers").send({ name: "Kenya Gas Distributors Ltd" });
    expect(res.status).toBe(409);
  });

  test("Manager updates supplier status", async () => {
    const res = await api(managerToken).put(`/api/v1/lpg/suppliers/${supplierId}`).send({ status: "inactive" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("inactive");
  });

  test("Attendant cannot create a supplier (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/lpg/suppliers").send({ name: "X" });
    expect(res.status).toBe(403);
  });
});

// ── Orders ────────────────────────────────────────────────────────────────────

describe("LPG orders", () => {
  test("date, client, and unitPrice are required", async () => {
    const res = await api(managerToken).post("/api/v1/lpg/orders").send({ date: new Date().toISOString().split("T")[0] });
    expect(res.status).toBe(400);
  });

  test("Manager creates a client order", async () => {
    const res = await api(managerToken).post("/api/v1/lpg/orders").send({
      date: new Date().toISOString().split("T")[0], client: "Kiambu Diner", clientPhone: "+254700333444",
      cylinderSize: "13kg", quantity: 3, unitPrice: 2800,
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalAmount).toBe(8400);
    expect(res.body.data.orderStatus).toBe("pending");
    orderId = res.body.data.id;
  });

  test("Admin lists orders", async () => {
    const res = await api(adminToken).get("/api/v1/lpg/orders");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Manager progresses the order to delivered — converts into a sale once cylinder stock exists", async () => {
    // Delivery now checks real cylinder availability (the stock constraint moved
    // from order-creation time to delivery time), so seed enough stock first.
    for (let i = 0; i < 3; i++) {
      await api(managerToken).post("/api/v1/lpg/cylinders").send({ serialNo: `ORDER-DELIVER-${Date.now()}-${i}`, size: "13kg" });
    }

    const res = await api(managerToken).put(`/api/v1/lpg/orders/${orderId}`).send({
      orderStatus: "delivered", paymentStatus: "paid",
    });
    expect(res.status).toBe(200);
    expect(res.body.data.orderStatus).toBe("delivered");
    expect(res.body.data.saleId).toBeTruthy();
  });

  test("Attendant cannot create an order (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/lpg/orders").send({
      date: new Date().toISOString().split("T")[0], client: "X", unitPrice: 100,
    });
    expect(res.status).toBe(403);
  });
});

// ── Invoices ──────────────────────────────────────────────────────────────────

describe("LPG invoices", () => {
  test("date and client are required", async () => {
    const res = await api(managerToken).post("/api/v1/lpg/invoices").send({ date: new Date().toISOString().split("T")[0] });
    expect(res.status).toBe(400);
  });

  test("Manager issues an invoice and totals are computed (16% VAT by default)", async () => {
    const res = await api(managerToken).post("/api/v1/lpg/invoices").send({
      date: new Date().toISOString().split("T")[0],
      client: "Kiambu Diner",
      items: [{ description: "13kg Cylinder Refill", qty: 3, unitPrice: 2800 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.subtotal).toBe(8400);
    expect(res.body.data.vatAmount).toBe(1344);
    expect(res.body.data.totalAmount).toBe(9744);
    invoiceId = res.body.data.id;
  });

  test("Admin lists invoices with items parsed back to an array", async () => {
    const res = await api(adminToken).get("/api/v1/lpg/invoices");
    expect(res.status).toBe(200);
    const invoice = res.body.data.find(i => i.id === invoiceId);
    expect(Array.isArray(invoice.items)).toBe(true);
  });

  test("Attendant cannot issue an invoice (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/lpg/invoices").send({
      date: new Date().toISOString().split("T")[0], client: "X",
    });
    expect(res.status).toBe(403);
  });

  test("Manager marks an invoice paid", async () => {
    const res = await api(managerToken).put(`/api/v1/lpg/invoices/${invoiceId}`).send({ paymentStatus: "paid" });
    expect(res.status).toBe(200);
    expect(res.body.data.paymentStatus).toBe("paid");
  });

  test("Manager emails the invoice", async () => {
    const res = await api(managerToken).post(`/api/v1/lpg/invoices/${invoiceId}/email`).send({ email: "client@example.com" });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test("emailing an invoice without a recipient address is rejected (422)", async () => {
    const res = await api(managerToken).post(`/api/v1/lpg/invoices/${invoiceId}/email`).send({});
    expect(res.status).toBe(422);
  });

  test("Attendant cannot email an invoice (403)", async () => {
    const res = await api(attendantToken).post(`/api/v1/lpg/invoices/${invoiceId}/email`).send({ email: "client@example.com" });
    expect(res.status).toBe(403);
  });

  test("Admin requests invoice deletion; Manager approves and it is removed", async () => {
    const res = await api(adminToken).delete(`/api/v1/lpg/invoices/${invoiceId}`);
    expect(res.status).toBe(202);
    const approveRes = await api(managerToken).post(`/api/v1/approvals/${res.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);
    const list = await api(adminToken).get("/api/v1/lpg/invoices");
    expect(list.body.data.some(i => i.id === invoiceId)).toBe(false);
  });
});
