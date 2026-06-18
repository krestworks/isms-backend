"use strict";
/**
 * Stations module tests — CRUD and admin-only enforcement.
 */

const { app, request } = require("./helpers");

let adminToken;
let managerToken;
let createdStationId;

beforeAll(async () => {
  const ad = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
  adminToken = ad.body.data.accessToken;

  const mg = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "manager@isms.co.ke", password: "Manager@1234" });
  managerToken = mg.body.data.accessToken;
});

describe("Stations CRUD", () => {
  test("Admin creates a station", async () => {
    const res = await request(app)
      .post("/api/v1/stations")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "Test Branch", type: "Branch", city: "Nairobi", address: "1 Main St" });

    expect(res.status).toBe(201);
    expect(res.body.data.name).toBe("Test Branch");
    createdStationId = res.body.data.id;
  });

  test("Admin lists all stations", async () => {
    const res = await request(app)
      .get("/api/v1/stations")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(2);
  });

  test("Admin gets a single station", async () => {
    const res = await request(app)
      .get(`/api/v1/stations/${createdStationId}`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe("Test Branch");
  });

  test("Admin updates a station", async () => {
    const res = await request(app)
      .put(`/api/v1/stations/${createdStationId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ city: "Mombasa" });

    expect(res.status).toBe(200);
    expect(res.body.data.city).toBe("Mombasa");
  });

  test("Manager cannot create stations (403)", async () => {
    const res = await request(app)
      .post("/api/v1/stations")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ name: "Manager Branch", type: "Branch" });

    expect(res.status).toBe(403);
  });

  test("Manager cannot update stations (403)", async () => {
    const res = await request(app)
      .put(`/api/v1/stations/${createdStationId}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .send({ city: "Kisumu" });

    expect(res.status).toBe(403);
  });

  test("Admin soft-deletes a station", async () => {
    const res = await request(app)
      .delete(`/api/v1/stations/${createdStationId}`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
  });

  test("Admin restores a soft-deleted station", async () => {
    const res = await request(app)
      .post(`/api/v1/stations/${createdStationId}/restore`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
  });

  test("returns 404 for non-existent station", async () => {
    const res = await request(app)
      .get("/api/v1/stations/nonexistentidabc")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(404);
  });
});
