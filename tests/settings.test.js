"use strict";
/**
 * Settings module tests — per-station config blobs, VAT rate schedule, and
 * permission checks.
 *
 * Note: Attendant has zero `settings.*` permissions in the seeded role
 * matrix, so every settings route is a 403 for that role. Manager has
 * `settings.view` and `settings.station.configure` but NOT `settings.edit`
 * (see prisma/seed.js MANAGER_DENIED) — so Manager can view/configure
 * station config but cannot manage the VAT rate schedule.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let vatRateId;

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
    const res = await request(app).get("/api/v1/settings/vat-rates");
    expect(res.status).toBe(401);
  });
});

// ── Station config ────────────────────────────────────────────────────────────

describe("Station config sections", () => {
  test("GET on an unset section returns an empty object", async () => {
    const res = await api(adminToken).get("/api/v1/settings/config/business");
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({});
  });

  test("Admin sets a config section", async () => {
    const res = await api(adminToken).put("/api/v1/settings/config/business").send({
      name: "Krestworks Solutions", taxPin: "P123456789A",
    });
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe("Krestworks Solutions");
  });

  test("GET now reflects the saved section", async () => {
    const res = await api(managerToken).get("/api/v1/settings/config/business");
    expect(res.status).toBe(200);
    expect(res.body.data.taxPin).toBe("P123456789A");
  });

  test("Manager can also configure station sections (has settings.station.configure)", async () => {
    const res = await api(managerToken).put("/api/v1/settings/config/receipt").send({ footer: "Thank you for your business" });
    expect(res.status).toBe(200);
    expect(res.body.data.footer).toBe("Thank you for your business");
  });

  test("Attendant cannot view config (403 — no settings.* permissions)", async () => {
    const res = await api(attendantToken).get("/api/v1/settings/config/business");
    expect(res.status).toBe(403);
  });

  test("Attendant cannot set config (403)", async () => {
    const res = await api(attendantToken).put("/api/v1/settings/config/business").send({ name: "X" });
    expect(res.status).toBe(403);
  });
});

// ── VAT rates ─────────────────────────────────────────────────────────────────

describe("VAT rate schedule", () => {
  test("name is required", async () => {
    const res = await api(adminToken).post("/api/v1/settings/vat-rates").send({ rate: 16 });
    expect(res.status).toBe(400);
  });

  test("Admin creates a VAT rate", async () => {
    const res = await api(adminToken).post("/api/v1/settings/vat-rates").send({
      name: "Standard Rate", rate: 16, appliesTo: "General",
    });
    expect(res.status).toBe(201);
    vatRateId = res.body.data.id;
  });

  test("Manager can view VAT rates (has settings.view)", async () => {
    const res = await api(managerToken).get("/api/v1/settings/vat-rates");
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test("Manager cannot create a VAT rate — lacks settings.edit (403)", async () => {
    const res = await api(managerToken).post("/api/v1/settings/vat-rates").send({ name: "Zero Rate", rate: 0 });
    expect(res.status).toBe(403);
  });

  test("Attendant cannot view VAT rates (403)", async () => {
    const res = await api(attendantToken).get("/api/v1/settings/vat-rates");
    expect(res.status).toBe(403);
  });

  test("Admin updates a VAT rate", async () => {
    const res = await api(adminToken).put(`/api/v1/settings/vat-rates/${vatRateId}`).send({ rate: 18 });
    expect(res.status).toBe(200);
    expect(res.body.data.rate).toBe(18);
  });

  test("Manager cannot update a VAT rate (403)", async () => {
    const res = await api(managerToken).put(`/api/v1/settings/vat-rates/${vatRateId}`).send({ rate: 20 });
    expect(res.status).toBe(403);
  });

  test("Admin requests a VAT rate deletion — it is not deleted immediately (requires a second approver)", async () => {
    const res = await api(adminToken).delete(`/api/v1/settings/vat-rates/${vatRateId}`);
    expect(res.status).toBe(202);
    const stillThere = await api(adminToken).get("/api/v1/settings/vat-rates");
    expect(stillThere.body.data.some(v => v.id === vatRateId)).toBe(true);
  });
});
