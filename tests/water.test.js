"use strict";
/**
 * Water module tests — equipment, production, stock-aware sales, orders,
 * distribution, invoices, and permission checks.
 *
 * Note: Attendant has zero `water.*` permissions in the seeded role matrix
 * (see prisma/seed.js ATTENDANT_CODES), so every water route is a 403 for
 * that role — this is exercised as the permission boundary throughout.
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
let equipmentId;
let productionId;
let saleId;
let orderId;
let distributionId;
let invoiceId;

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

function stationHeader(token) {
  const withAuth = (test) => test.set("Authorization", `Bearer ${token}`).set("x-station-id", stationId);
  return {
    get: (url) => withAuth(request(app).get(url)),
    post: (url) => withAuth(request(app).post(url)),
    put: (url) => withAuth(request(app).put(url)),
    delete: (url) => withAuth(request(app).delete(url)),
  };
}

// ── Summary ───────────────────────────────────────────────────────────────────

describe("GET /api/v1/water/summary", () => {
  test("Admin can view water summary", async () => {
    const res = await stationHeader(adminToken).get("/api/v1/water/summary");
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty("availableWater");
  });

  test("Manager can view water summary", async () => {
    const res = await stationHeader(managerToken).get("/api/v1/water/summary");
    expect(res.status).toBe(200);
  });

  test("Attendant cannot view water summary (403 — no water.* permissions)", async () => {
    const res = await stationHeader(attendantToken).get("/api/v1/water/summary");
    expect(res.status).toBe(403);
  });

  test("unauthenticated returns 401", async () => {
    const res = await request(app).get("/api/v1/water/summary");
    expect(res.status).toBe(401);
  });

  test("Admin without x-station-id header gets 400 (no station context)", async () => {
    const res = await request(app)
      .get("/api/v1/water/summary")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(400);
  });
});

// ── Equipment ─────────────────────────────────────────────────────────────────

describe("Water equipment CRUD", () => {
  test("Admin registers a piece of equipment", async () => {
    const res = await stationHeader(adminToken).post("/api/v1/water/equipment").send({
      name: "RO Filtration Unit 1",
      type: "Reverse Osmosis",
      serialNo: "RO-1001",
      location: "Production Bay A",
    });
    expect(res.status).toBe(201);
    expect(res.body.data.name).toBe("RO Filtration Unit 1");
    equipmentId = res.body.data.id;
  });

  test("name and type are required", async () => {
    const res = await stationHeader(adminToken).post("/api/v1/water/equipment").send({ name: "No Type" });
    expect(res.status).toBe(400);
  });

  test("Manager lists equipment", async () => {
    const res = await stationHeader(managerToken).get("/api/v1/water/equipment");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot view equipment (403)", async () => {
    const res = await stationHeader(attendantToken).get("/api/v1/water/equipment");
    expect(res.status).toBe(403);
  });

  test("Manager updates equipment status", async () => {
    const res = await stationHeader(managerToken).put(`/api/v1/water/equipment/${equipmentId}`).send({ status: "under_maintenance" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("under_maintenance");
  });

  test("Attendant cannot register equipment (403)", async () => {
    const res = await stationHeader(attendantToken).post("/api/v1/water/equipment").send({ name: "X", type: "Y" });
    expect(res.status).toBe(403);
  });
});

// ── Sales before any production — stock guard ─────────────────────────────────

describe("Water sales — insufficient stock guard (no production logged yet)", () => {
  test("selling water before any production is logged is rejected (422)", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/sales").send({
      date: new Date().toISOString().split("T")[0],
      litres: 500,
      pricePerLitre: 8,
    });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/insufficient water stock/i);
  });
});

// ── Production ────────────────────────────────────────────────────────────────

describe("Water production", () => {
  test("date and litresProduced are required", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/production").send({ shift: "Morning" });
    expect(res.status).toBe(400);
  });

  test("Manager logs a production batch", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/production").send({
      date: new Date().toISOString().split("T")[0],
      shift: "Morning",
      litresProduced: 5000,
      litresWasted: 200,
      operator: "John Mwangi",
      machineId: equipmentId,
    });
    expect(res.status).toBe(201);
    expect(res.body.data.netOutput).toBe(4800);
    productionId = res.body.data.id;
  });

  test("Admin lists production batches", async () => {
    const res = await stationHeader(adminToken).get("/api/v1/water/production");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot log production (403)", async () => {
    const res = await stationHeader(attendantToken).post("/api/v1/water/production").send({
      date: new Date().toISOString().split("T")[0],
      litresProduced: 1000,
    });
    expect(res.status).toBe(403);
  });

  test("Manager updates a production batch and netOutput is recomputed", async () => {
    const res = await stationHeader(managerToken).put(`/api/v1/water/production/${productionId}`).send({
      litresProduced: 6000,
      litresWasted: 100,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.netOutput).toBe(5900);
  });
});

// ── Sales — now that stock is available ───────────────────────────────────────

describe("Water sales", () => {
  test("date, litres, and pricePerLitre are required", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/sales").send({ date: new Date().toISOString().split("T")[0] });
    expect(res.status).toBe(400);
  });

  test("Manager records a water sale within available stock", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/sales").send({
      date: new Date().toISOString().split("T")[0],
      customer: "Jane Wanjiru",
      litres: 500,
      pricePerLitre: 8,
      paymentMethod: "M-Pesa",
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalAmount).toBe(4000);
    saleId = res.body.data.id;
  });

  test("selling more than the remaining available stock is rejected (422)", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/sales").send({
      date: new Date().toISOString().split("T")[0],
      litres: 999999,
      pricePerLitre: 8,
    });
    expect(res.status).toBe(422);
  });

  test("Admin can view water sales", async () => {
    const res = await stationHeader(adminToken).get("/api/v1/water/sales");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test("Attendant cannot record a sale (403)", async () => {
    const res = await stationHeader(attendantToken).post("/api/v1/water/sales").send({
      date: new Date().toISOString().split("T")[0],
      litres: 10,
      pricePerLitre: 8,
    });
    expect(res.status).toBe(403);
  });

  test("Manager requests a void; Admin (a different user) approves it", async () => {
    const reqRes = await stationHeader(managerToken).delete(`/api/v1/water/sales/${saleId}`);
    expect(reqRes.status).toBe(202);

    const approveRes = await stationHeader(adminToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);
  });

  test("a voided sale's litres are returned to available stock", async () => {
    const res = await stationHeader(adminToken).get("/api/v1/water/summary");
    expect(res.status).toBe(200);
    // netOutput logged so far: 5900. Only the voided sale was made, so all of it should be available again.
    expect(res.body.data.availableWater).toBe(5900);
  });
});

// ── Orders ────────────────────────────────────────────────────────────────────

describe("Water orders", () => {
  test("date, client, and litres are required", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/orders").send({ date: new Date().toISOString().split("T")[0] });
    expect(res.status).toBe(400);
  });

  test("Manager creates a client order", async () => {
    // Kept within the 5900L available from the "Water production" describe block above
    // (orders now draw from the same shared stock pool as sales — see waterController's
    // getAvailableWater — so this can no longer request more than what's been produced).
    const res = await stationHeader(managerToken).post("/api/v1/water/orders").send({
      date: new Date().toISOString().split("T")[0],
      client: "Kiambu Estates Ltd",
      clientPhone: "+254700111222",
      litres: 2000,
      pricePerLitre: 3.5,
      deliveryAddress: "Kiambu Road, Nairobi",
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalAmount).toBe(7000);
    expect(res.body.data.orderStatus).toBe("pending");
    orderId = res.body.data.id;
  });

  test("Admin lists orders", async () => {
    const res = await stationHeader(adminToken).get("/api/v1/water/orders");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Manager progresses an order through its lifecycle", async () => {
    const processing = await stationHeader(managerToken).put(`/api/v1/water/orders/${orderId}`).send({ orderStatus: "processing" });
    expect(processing.body.data.orderStatus).toBe("processing");

    const dispatched = await stationHeader(managerToken).put(`/api/v1/water/orders/${orderId}`).send({ orderStatus: "dispatched" });
    expect(dispatched.body.data.orderStatus).toBe("dispatched");

    const delivered = await stationHeader(managerToken).put(`/api/v1/water/orders/${orderId}`).send({
      orderStatus: "delivered", paymentStatus: "paid", deliveryDate: new Date().toISOString().split("T")[0],
    });
    expect(delivered.status).toBe(200);
    expect(delivered.body.data.orderStatus).toBe("delivered");
    expect(delivered.body.data.paymentStatus).toBe("paid");
  });

  test("Attendant cannot create an order (403)", async () => {
    const res = await stationHeader(attendantToken).post("/api/v1/water/orders").send({
      date: new Date().toISOString().split("T")[0], client: "X", litres: 100,
    });
    expect(res.status).toBe(403);
  });

  test("recording an order never blocks on stock — the constraint applies only at delivery", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/orders").send({
      date: new Date().toISOString().split("T")[0], client: "Overreach Ltd", litres: 999999, pricePerLitre: 3.5,
    });
    expect(res.status).toBe(201);

    const delivered = await stationHeader(managerToken).put(`/api/v1/water/orders/${res.body.data.id}`).send({ orderStatus: "delivered" });
    expect(delivered.status).toBe(422);

    // Cancel so this oversized order doesn't linger and skew other assertions in this file.
    await stationHeader(managerToken).put(`/api/v1/water/orders/${res.body.data.id}`).send({ orderStatus: "cancelled" });
  });

  test("Manager cancels an order", async () => {
    const created = await stationHeader(managerToken).post("/api/v1/water/orders").send({
      date: new Date().toISOString().split("T")[0], client: "Cancel Test Client", litres: 200, pricePerLitre: 3.5,
    });
    const cancelId = created.body.data.id;
    const res = await stationHeader(managerToken).put(`/api/v1/water/orders/${cancelId}`).send({ orderStatus: "cancelled" });
    expect(res.status).toBe(200);
    expect(res.body.data.orderStatus).toBe("cancelled");
  });
});

// ── Distribution ──────────────────────────────────────────────────────────────

describe("Water distribution", () => {
  test("date and litresLoaded are required", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/distribution").send({ vehicle: "KAA 123B" });
    expect(res.status).toBe(400);
  });

  test("delivered litres cannot exceed loaded litres (422)", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/distribution").send({
      date: new Date().toISOString().split("T")[0], litresLoaded: 100, litresDelivered: 200,
    });
    expect(res.status).toBe(422);
  });

  test("loading more than the remaining available stock is rejected (422)", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/distribution").send({
      date: new Date().toISOString().split("T")[0], litresLoaded: 999999,
    });
    expect(res.status).toBe(422);
  });

  test("Manager records a distribution run", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/distribution").send({
      date: new Date().toISOString().split("T")[0],
      vehicle: "KAA 123B",
      driver: "Peter Otieno",
      destination: "Ruiru",
      litresLoaded: 3000,
      litresDelivered: 2950,
      client: "Ruiru Estates",
    });
    expect(res.status).toBe(201);
    distributionId = res.body.data.id;
  });

  test("Admin lists distribution runs", async () => {
    const res = await stationHeader(adminToken).get("/api/v1/water/distribution");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot record distribution (403)", async () => {
    const res = await stationHeader(attendantToken).post("/api/v1/water/distribution").send({
      date: new Date().toISOString().split("T")[0], litresLoaded: 100,
    });
    expect(res.status).toBe(403);
  });

  test("Manager marks a distribution run complete", async () => {
    const res = await stationHeader(managerToken).put(`/api/v1/water/distribution/${distributionId}`).send({ status: "completed", arrivalTime: "10:30" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("completed");
  });
});

// ── Invoices ──────────────────────────────────────────────────────────────────

describe("Water invoices", () => {
  test("date and client are required", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/invoices").send({ date: new Date().toISOString().split("T")[0] });
    expect(res.status).toBe(400);
  });

  test("Manager issues an invoice and VAT is computed at 16%", async () => {
    const res = await stationHeader(managerToken).post("/api/v1/water/invoices").send({
      date: new Date().toISOString().split("T")[0],
      client: "Kiambu Estates Ltd",
      items: [{ description: "Bulk water supply", litres: 10000, rate: 3.5 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.subtotal).toBe(35000);
    expect(res.body.data.vatAmount).toBe(5600);
    expect(res.body.data.totalAmount).toBe(40600);
    invoiceId = res.body.data.id;
  });

  test("Admin lists invoices with items parsed back to an array", async () => {
    const res = await stationHeader(adminToken).get("/api/v1/water/invoices");
    expect(res.status).toBe(200);
    const invoice = res.body.data.find(i => i.id === invoiceId);
    expect(Array.isArray(invoice.items)).toBe(true);
  });

  test("Attendant cannot issue an invoice (403)", async () => {
    const res = await stationHeader(attendantToken).post("/api/v1/water/invoices").send({
      date: new Date().toISOString().split("T")[0], client: "X",
    });
    expect(res.status).toBe(403);
  });

  test("Manager marks an invoice paid", async () => {
    const res = await stationHeader(managerToken).put(`/api/v1/water/invoices/${invoiceId}`).send({ status: "paid" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("paid");
  });

  test("Manager emails the invoice", async () => {
    const res = await stationHeader(managerToken).post(`/api/v1/water/invoices/${invoiceId}/email`).send({ email: "client@example.com" });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test("emailing an invoice without a recipient address is rejected (422)", async () => {
    const res = await stationHeader(managerToken).post(`/api/v1/water/invoices/${invoiceId}/email`).send({});
    expect(res.status).toBe(422);
  });

  test("Attendant cannot email an invoice (403)", async () => {
    const res = await stationHeader(attendantToken).post(`/api/v1/water/invoices/${invoiceId}/email`).send({ email: "client@example.com" });
    expect(res.status).toBe(403);
  });

  test("Admin requests invoice deletion; Manager approves and it is removed", async () => {
    const res = await stationHeader(adminToken).delete(`/api/v1/water/invoices/${invoiceId}`);
    expect(res.status).toBe(202);
    const approveRes = await stationHeader(managerToken).post(`/api/v1/approvals/${res.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);
    const list = await stationHeader(adminToken).get("/api/v1/water/invoices");
    expect(list.body.data.some(i => i.id === invoiceId)).toBe(false);
  });
});
