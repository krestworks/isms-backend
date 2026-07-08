"use strict";
/**
 * Carwash module tests — sales, bookings, staff, queue, packages, and
 * permission checks.
 *
 * Note: Attendant has zero `carwash.*` permissions in the seeded role matrix
 * (see prisma/seed.js ATTENDANT_CODES), so every carwash route is a 403 for
 * that role.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let packageId;
let saleId;
let bookingId;
let staffId;
let queueId;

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
    const res = await request(app).get("/api/v1/carwash/sales");
    expect(res.status).toBe(401);
  });
});

// ── Packages ──────────────────────────────────────────────────────────────────

describe("Carwash packages", () => {
  test("name is required", async () => {
    const res = await api(adminToken).post("/api/v1/carwash/packages").send({ price: 300 });
    expect(res.status).toBe(400);
  });

  test("Admin creates a package", async () => {
    const res = await api(adminToken).post("/api/v1/carwash/packages").send({
      name: "Full Interior & Exterior", price: 700, duration: 45,
    });
    expect(res.status).toBe(201);
    packageId = res.body.data.id;
  });

  test("Manager lists packages", async () => {
    const res = await api(managerToken).get("/api/v1/carwash/packages");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot view packages (403 — no carwash.* permissions)", async () => {
    const res = await api(attendantToken).get("/api/v1/carwash/packages");
    expect(res.status).toBe(403);
  });

  test("Attendant cannot create a package (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/carwash/packages").send({ name: "X" });
    expect(res.status).toBe(403);
  });

  test("Manager updates a package's price", async () => {
    const res = await api(managerToken).put(`/api/v1/carwash/packages/${packageId}`).send({ price: 750 });
    expect(res.status).toBe(200);
    expect(res.body.data.price).toBe(750);
  });
});

// ── Staff ─────────────────────────────────────────────────────────────────────

describe("Carwash staff", () => {
  test("name is required", async () => {
    const res = await api(adminToken).post("/api/v1/carwash/staff").send({ phone: "+254700000000" });
    expect(res.status).toBe(400);
  });

  test("Admin registers a staff member", async () => {
    const res = await api(adminToken).post("/api/v1/carwash/staff").send({ name: "Peter Otieno", role: "Washer" });
    expect(res.status).toBe(201);
    staffId = res.body.data.id;
  });

  test("Manager lists staff", async () => {
    const res = await api(managerToken).get("/api/v1/carwash/staff");
    expect(res.status).toBe(200);
  });

  test("Attendant cannot manage staff (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/carwash/staff").send({ name: "X" });
    expect(res.status).toBe(403);
  });

  test("Manager updates staff status", async () => {
    const res = await api(managerToken).put(`/api/v1/carwash/staff/${staffId}`).send({ status: "off_duty" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("off_duty");
  });
});

// ── Queue ─────────────────────────────────────────────────────────────────────

describe("Carwash queue", () => {
  test("date, vehicleReg, and washPackage are required", async () => {
    const res = await api(managerToken).post("/api/v1/carwash/queue").send({ date: new Date().toISOString().split("T")[0] });
    expect(res.status).toBe(400);
  });

  test("Manager adds a vehicle to the queue", async () => {
    const res = await api(managerToken).post("/api/v1/carwash/queue").send({
      date: new Date().toISOString().split("T")[0], vehicleReg: "KAA 123B", washPackage: "Full Interior & Exterior", amount: 700,
    });
    expect(res.status).toBe(201);
    queueId = res.body.data.id;
    expect(res.body.data.status).toBe("waiting");
  });

  test("Admin lists the queue", async () => {
    const res = await api(adminToken).get("/api/v1/carwash/queue");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot manage the queue (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/carwash/queue").send({
      date: new Date().toISOString().split("T")[0], vehicleReg: "X", washPackage: "Y",
    });
    expect(res.status).toBe(403);
  });

  test("Manager marks a queued vehicle in progress", async () => {
    const res = await api(managerToken).put(`/api/v1/carwash/queue/${queueId}`).send({ status: "in_progress", assignedTo: staffId });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("in_progress");
  });
});

// ── Bookings ──────────────────────────────────────────────────────────────────

describe("Carwash bookings", () => {
  test("date, client, vehicleReg, and washPackage are required", async () => {
    const res = await api(managerToken).post("/api/v1/carwash/bookings").send({ date: new Date().toISOString().split("T")[0] });
    expect(res.status).toBe(400);
  });

  test("Manager creates a booking", async () => {
    const res = await api(managerToken).post("/api/v1/carwash/bookings").send({
      date: new Date().toISOString().split("T")[0], time: "10:00", client: "Jane Wanjiru", phone: "+254700111222",
      vehicleReg: "KBB 456C", washPackage: "Full Interior & Exterior",
    });
    expect(res.status).toBe(201);
    bookingId = res.body.data.id;
    expect(res.body.data.status).toBe("pending");
  });

  test("Admin lists bookings", async () => {
    const res = await api(adminToken).get("/api/v1/carwash/bookings");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Attendant cannot view bookings (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/carwash/bookings");
    expect(res.status).toBe(403);
  });

  test("Manager confirms a booking", async () => {
    const res = await api(managerToken).put(`/api/v1/carwash/bookings/${bookingId}`).send({ status: "confirmed" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("confirmed");
  });

  test("Manager cancels a booking", async () => {
    const res = await api(managerToken).delete(`/api/v1/carwash/bookings/${bookingId}`);
    expect([200, 204]).toContain(res.status);
  });

  test("Attendant cannot cancel a booking (403)", async () => {
    const created = await api(managerToken).post("/api/v1/carwash/bookings").send({
      date: new Date().toISOString().split("T")[0], client: "X", vehicleReg: "Y", washPackage: "Full Interior & Exterior",
    });
    const res = await api(attendantToken).delete(`/api/v1/carwash/bookings/${created.body.data.id}`);
    expect(res.status).toBe(403);
  });
});

// ── Sales ─────────────────────────────────────────────────────────────────────

describe("Carwash sales", () => {
  test("date, vehicleReg, and washPackage are required", async () => {
    const res = await api(managerToken).post("/api/v1/carwash/sales").send({ date: new Date().toISOString().split("T")[0] });
    expect(res.status).toBe(400);
  });

  test("Manager records a sale", async () => {
    const res = await api(managerToken).post("/api/v1/carwash/sales").send({
      date: new Date().toISOString().split("T")[0], vehicleReg: "KAA 123B", washPackage: "Full Interior & Exterior",
      amount: 700, paymentMethod: "M-Pesa",
    });
    expect(res.status).toBe(201);
    expect(res.body.data.amount).toBe(700);
    saleId = res.body.data.id;
  });

  test("Admin can view sales", async () => {
    const res = await api(adminToken).get("/api/v1/carwash/sales");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test("Attendant cannot record a sale (403)", async () => {
    const res = await api(attendantToken).post("/api/v1/carwash/sales").send({
      date: new Date().toISOString().split("T")[0], vehicleReg: "X", washPackage: "Y",
    });
    expect(res.status).toBe(403);
  });

  test("Manager requests a void; Admin (a different user) approves it", async () => {
    const reqRes = await api(managerToken).delete(`/api/v1/carwash/sales/${saleId}`);
    expect(reqRes.status).toBe(202);

    const approveRes = await api(adminToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);
  });

  test("Attendant cannot void a sale (403)", async () => {
    const resale = await api(managerToken).post("/api/v1/carwash/sales").send({
      date: new Date().toISOString().split("T")[0], vehicleReg: "KAA 123B", washPackage: "Full Interior & Exterior", amount: 700,
    });
    const res = await api(attendantToken).delete(`/api/v1/carwash/sales/${resale.body.data.id}`);
    expect(res.status).toBe(403);
  });
});
