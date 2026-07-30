"use strict";
/**
 * Module activation gating — previously a station's "Fuel"/"LPG"/etc. module
 * toggle (Settings → HR Setup → Station Modules) only affected whether the
 * frontend *showed* the module; nothing on the backend checked it, so a
 * disabled module's routes worked exactly as if it were enabled. This tests
 * the new requireModuleEnabled() gate applied to fuel/lpg/water/carwash/
 * auto/biz(pos)/finance route files.
 *
 * Note: the base seed (seed.js) now enables every module for the seeded
 * station (it represents an already-operational demo business — every other
 * module test file's resetTestDb() depends on this), so these tests
 * explicitly disable a module first rather than relying on a "disabled by
 * default" starting state.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let stationId;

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

  const stRes = await request(app)
    .get("/api/v1/stations")
    .set("Authorization", `Bearer ${adminToken}`);
  stationId = stRes.body.data?.[0]?.id;
}, 60_000);

afterAll(async () => {
  // Leave the station in its seeded (fully enabled) state for hygiene.
  for (const mod of ["fuel", "pos"]) {
    await request(app)
      .put(`/api/v1/stations/${stationId}/modules/${mod}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isEnabled: true });
  }
});

describe("Module activation gating", () => {
  test("disabling the fuel module blocks a non-admin with 403 MODULE_DISABLED", async () => {
    const disableRes = await request(app)
      .put(`/api/v1/stations/${stationId}/modules/fuel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isEnabled: false });
    expect(disableRes.status).toBe(200);

    const res = await request(app)
      .get("/api/v1/fuel/summary")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("MODULE_DISABLED");
  });

  test("Admin bypasses the module gate even when disabled", async () => {
    const res = await request(app)
      .get("/api/v1/fuel/summary")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
  });

  test("re-enabling the module via PUT /stations/:id/modules/fuel unblocks the non-admin", async () => {
    const enableRes = await request(app)
      .put(`/api/v1/stations/${stationId}/modules/fuel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isEnabled: true });
    expect(enableRes.status).toBe(200);

    const res = await request(app)
      .get("/api/v1/fuel/summary")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);
    expect(res.status).toBe(200);
  });

  test("the HR module can never be disabled and is always accessible", async () => {
    const res = await request(app)
      .get("/api/v1/hr/setup/departments")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);
    expect(res.status).toBe(200);
  });

  test("business/POS module (biz.js) is gated the same way", async () => {
    await request(app)
      .put(`/api/v1/stations/${stationId}/modules/pos`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isEnabled: false });

    const before = await request(app)
      .get("/api/v1/biz/suppliers")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);
    expect(before.status).toBe(403);
    expect(before.body.code).toBe("MODULE_DISABLED");

    await request(app)
      .put(`/api/v1/stations/${stationId}/modules/pos`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isEnabled: true });

    const after = await request(app)
      .get("/api/v1/biz/suppliers")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);
    // /biz/suppliers itself requires a businessId query param (400 without
    // one) — irrelevant to this test, which only cares that the module gate
    // (403 MODULE_DISABLED) is no longer what's blocking the request.
    expect(after.status).not.toBe(403);
    expect(after.body.code).not.toBe("MODULE_DISABLED");
  });

  test("a freshly created station (no module rows configured) defaults to HR-only", async () => {
    const stRes = await request(app)
      .post("/api/v1/stations")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "Module Gate Test Station", type: "Branch" });
    expect(stRes.status).toBe(201);
    const newStationId = stRes.body.data.id;

    // Admin itself bypasses the gate, so use it to prove the *stored default*
    // is HR-only by reading the modules list rather than needing a second
    // non-admin user assigned to this brand-new station.
    const modRes = await request(app)
      .get(`/api/v1/stations/${newStationId}/modules`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(modRes.status).toBe(200);
    const fuelModule = modRes.body.data.find(m => m.module === "fuel");
    const hrModule = modRes.body.data.find(m => m.module === "hr");
    expect(fuelModule.isEnabled).toBe(false);
    expect(hrModule.isEnabled).toBe(true);
  });
});
