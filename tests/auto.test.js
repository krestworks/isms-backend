"use strict";
/**
 * Automotive module tests — service records (job cards), billing, invoices,
 * parts, service pricing, technicians, and permission checks.
 *
 * Note: Attendant has zero `auto.*` permissions in the seeded role matrix
 * (see prisma/seed.js ATTENDANT_CODES), so every auto route is a 403 for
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
let serviceRecordId;
let billId;
let invoiceId;
let partId;
let pricingId;
let technicianId;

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
    const res = await request(app).get("/api/v1/auto/service-records");
    expect(res.status).toBe(401);
  });
});

// ── Service records (job cards) ────────────────────────────────────────────────

describe("Auto service records", () => {
  test("date, vehicleReg, customerName, and serviceType are required", async () => {
    const res = await api(managerToken).post("/api/v1/auto/service-records").send({ vehicleReg: "KAA 123B" });
    expect(res.status).toBe(400);
  });

  test("Manager creates a service record", async () => {
    const res = await api(managerToken).post("/api/v1/auto/service-records").send({
      date: new Date().toISOString().split("T")[0], vehicleReg: "KAA 123B", vehicleMake: "Toyota",
      customerName: "Jane Wanjiru", customerPhone: "+254700111222", serviceType: "Oil Change",
    });
    expect(res.status).toBe(201);
    serviceRecordId = res.body.data.id;
  });

  test("Admin lists service records", async () => {
    const res = await api(adminToken).get("/api/v1/auto/service-records");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot view service records (403 — no auto.* permissions)", async () => {
    const res = await api(attendantToken).get("/api/v1/auto/service-records");
    expect(res.status).toBe(403);
  });

  test("Attendant cannot create a service record (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/auto/service-records").send({
      date: new Date().toISOString().split("T")[0], vehicleReg: "X", customerName: "Y", serviceType: "Z",
    });
    expect(res.status).toBe(403);
  });

  test("Manager updates a service record's status", async () => {
    const res = await api(managerToken).put(`/api/v1/auto/service-records/${serviceRecordId}`).send({ status: "completed" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("completed");
  });
});

// ── Billing ───────────────────────────────────────────────────────────────────

describe("Auto billing", () => {
  test("date, customerName, and vehicleReg are required", async () => {
    const res = await api(managerToken).post("/api/v1/auto/bills").send({ customerName: "X" });
    expect(res.status).toBe(400);
  });

  test("Manager creates a bill and totals are computed", async () => {
    const res = await api(managerToken).post("/api/v1/auto/bills").send({
      date: new Date().toISOString().split("T")[0], customerName: "Jane Wanjiru", vehicleReg: "KAA 123B",
      labourCharges: 1500, partsCost: 800, discount: 100, paidAmount: 1000,
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalAmount).toBe(2200);
    expect(res.body.data.balance).toBe(1200);
    billId = res.body.data.id;
  });

  test("Admin lists bills", async () => {
    const res = await api(adminToken).get("/api/v1/auto/bills");
    expect(res.status).toBe(200);
  });

  test("Attendant cannot create a bill (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/auto/bills").send({
      date: new Date().toISOString().split("T")[0], customerName: "X", vehicleReg: "Y",
    });
    expect(res.status).toBe(403);
  });

  test("Manager settles the outstanding balance", async () => {
    const res = await api(managerToken).put(`/api/v1/auto/bills/${billId}`).send({ paidAmount: 2200, paymentStatus: "paid" });
    expect(res.status).toBe(200);
    expect(res.body.data.balance).toBe(0);
  });
});

// ── Invoices ──────────────────────────────────────────────────────────────────

describe("Auto invoices", () => {
  test("date and client are required", async () => {
    const res = await api(managerToken).post("/api/v1/auto/invoices").send({ date: new Date().toISOString().split("T")[0] });
    expect(res.status).toBe(400);
  });

  test("Manager issues an invoice and VAT is computed at 16%", async () => {
    const res = await api(managerToken).post("/api/v1/auto/invoices").send({
      date: new Date().toISOString().split("T")[0], client: "Jane Wanjiru", vehicleReg: "KAA 123B",
      items: [{ description: "Labour", qty: 1, rate: 1500 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.subtotal).toBe(1500);
    expect(res.body.data.vatAmount).toBe(240);
    expect(res.body.data.totalAmount).toBe(1740);
    invoiceId = res.body.data.id;
  });

  test("Admin lists invoices with items parsed back to an array", async () => {
    const res = await api(adminToken).get("/api/v1/auto/invoices");
    expect(res.status).toBe(200);
    const invoice = res.body.data.find(i => i.id === invoiceId);
    expect(Array.isArray(invoice.items)).toBe(true);
  });

  test("Attendant cannot issue an invoice (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/auto/invoices").send({
      date: new Date().toISOString().split("T")[0], client: "X",
    });
    expect(res.status).toBe(403);
  });

  test("Manager emails the invoice", async () => {
    const res = await api(managerToken).post(`/api/v1/auto/invoices/${invoiceId}/email`).send({ email: "client@example.com" });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test("emailing an invoice without a recipient address is rejected (422)", async () => {
    const res = await api(managerToken).post(`/api/v1/auto/invoices/${invoiceId}/email`).send({});
    expect(res.status).toBe(422);
  });

  test("Attendant cannot email an invoice (403)", async () => {
    const res = await api(attendantToken).post(`/api/v1/auto/invoices/${invoiceId}/email`).send({ email: "client@example.com" });
    expect(res.status).toBe(403);
  });
});

// ── Parts ─────────────────────────────────────────────────────────────────────

describe("Auto parts inventory", () => {
  test("name and category are required", async () => {
    const res = await api(adminToken).post("/api/v1/auto/parts").send({ name: "Brake Pads" });
    expect(res.status).toBe(400);
  });

  test("Admin registers a part", async () => {
    const res = await api(adminToken).post("/api/v1/auto/parts").send({
      name: "Brake Pads", category: "Brakes", buyingPrice: 1500, sellingPrice: 2500, stockQty: 20,
    });
    expect(res.status).toBe(201);
    partId = res.body.data.id;
  });

  test("Manager lists parts", async () => {
    const res = await api(managerToken).get("/api/v1/auto/parts");
    expect(res.status).toBe(200);
  });

  test("Attendant cannot view parts (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/auto/parts");
    expect(res.status).toBe(403);
  });

  test("Manager adjusts part stock", async () => {
    const res = await api(managerToken).put(`/api/v1/auto/parts/${partId}`).send({ stockQty: 15 });
    expect(res.status).toBe(200);
    expect(res.body.data.stockQty).toBe(15);
  });
});

// ── Service pricing ───────────────────────────────────────────────────────────

describe("Auto service pricing", () => {
  test("serviceName and category are required", async () => {
    const res = await api(adminToken).post("/api/v1/auto/pricing").send({ serviceName: "Oil Change" });
    expect(res.status).toBe(400);
  });

  test("Admin sets service pricing and totalPrice is computed", async () => {
    const res = await api(adminToken).post("/api/v1/auto/pricing").send({
      serviceName: "Oil Change", category: "Maintenance", labourCost: 500, partsEstimate: 1500,
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalPrice).toBe(2000);
    pricingId = res.body.data.id;
  });

  test("Manager lists pricing", async () => {
    const res = await api(managerToken).get("/api/v1/auto/pricing");
    expect(res.status).toBe(200);
  });

  test("Attendant cannot manage pricing (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/auto/pricing").send({ serviceName: "X", category: "Y" });
    expect(res.status).toBe(403);
  });

  test("Manager updates pricing", async () => {
    const res = await api(managerToken).put(`/api/v1/auto/pricing/${pricingId}`).send({ labourCost: 600 });
    expect(res.status).toBe(200);
    expect(res.body.data.totalPrice).toBe(2100);
  });
});

// ── Technicians ───────────────────────────────────────────────────────────────

describe("Auto technicians", () => {
  test("name is required", async () => {
    const res = await api(adminToken).post("/api/v1/auto/technicians").send({ phone: "+254700000000" });
    expect(res.status).toBe(400);
  });

  test("Admin registers a technician", async () => {
    const res = await api(adminToken).post("/api/v1/auto/technicians").send({ name: "Peter Otieno", specialization: "Engine" });
    expect(res.status).toBe(201);
    technicianId = res.body.data.id;
  });

  test("Manager lists technicians", async () => {
    const res = await api(managerToken).get("/api/v1/auto/technicians");
    expect(res.status).toBe(200);
  });

  test("Attendant cannot manage technicians (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/auto/technicians").send({ name: "X" });
    expect(res.status).toBe(403);
  });

  test("Manager updates a technician's status", async () => {
    const res = await api(managerToken).put(`/api/v1/auto/technicians/${technicianId}`).send({ status: "on_leave" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("on_leave");
  });

  test("Admin deletes a technician", async () => {
    const res = await api(adminToken).delete(`/api/v1/auto/technicians/${technicianId}`);
    expect([200, 204]).toContain(res.status);
  });
});
