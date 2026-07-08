"use strict";
/**
 * Recruitment / careers module tests — slug-based public job board URLs and
 * origin+expiry-scoped API keys for embedding the job board externally.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let stationId;
let accountId;
let accountSlug;
let jobId;

beforeAll(async () => {
  await resetTestDb();

  const ad = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "admin@isms.co.ke", password: "Admin@1234" });
  adminToken = ad.body.data.accessToken;
  accountId  = ad.body.data.user.accountId;

  const stRes = await request(app)
    .get("/api/v1/stations")
    .set("Authorization", `Bearer ${adminToken}`);
  stationId = stRes.body.data?.[0]?.id;

  const acctRes = await request(app)
    .get("/api/v1/auth/my-account")
    .set("Authorization", `Bearer ${adminToken}`);
  accountSlug = acctRes.body.data.slug;

  const jobRes = await request(app)
    .post("/api/v1/hr/recruitment/jobs")
    .set("Authorization", `Bearer ${adminToken}`)
    .set("x-station-id", stationId)
    .send({ title: "Station Attendant", description: "Pump fuel and serve customers." });
  jobId = jobRes.body.data.id;

  await request(app)
    .post(`/api/v1/hr/recruitment/jobs/${jobId}/publish`)
    .set("Authorization", `Bearer ${adminToken}`)
    .set("x-station-id", stationId);
}, 120_000);

describe("Public job board — slug-based URL", () => {
  test("account has a slug generated at creation", () => {
    expect(accountSlug).toBeTruthy();
    expect(accountSlug).toMatch(/^[a-z0-9-]+$/);
  });

  test("GET /public/:slug/jobs lists the published job", async () => {
    const res = await request(app).get(`/api/v1/public/${accountSlug}/jobs`);
    expect(res.status).toBe(200);
    expect(res.body.data.some(j => j.id === jobId)).toBe(true);
  });

  test("GET /public/:accountId/jobs (raw id) still works — backward compat", async () => {
    const res = await request(app).get(`/api/v1/public/${accountId}/jobs`);
    expect(res.status).toBe(200);
    expect(res.body.data.some(j => j.id === jobId)).toBe(true);
  });

  test("an unknown slug returns 404", async () => {
    const res = await request(app).get("/api/v1/public/not-a-real-business/jobs");
    expect(res.status).toBe(404);
  });
});

describe("Careers external API keys", () => {
  let rawKey;
  let keyId;

  test("Admin creates an API key scoped to an origin with an expiry", async () => {
    const res = await request(app)
      .post("/api/v1/hr/recruitment/api-keys")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "Marketing site", allowedOrigin: "https://example.com", expiresAt: "2027-01-01" });

    expect(res.status).toBe(201);
    expect(res.body.data.key).toBeDefined();
    rawKey = res.body.data.key;
    keyId  = res.body.data.id;
  });

  test("embed endpoint works with the key from the allowed origin", async () => {
    const res = await request(app)
      .get(`/api/v1/public/embed/${accountSlug}/jobs`)
      .set("Authorization", `Bearer ${rawKey}`)
      .set("Origin", "https://example.com");
    expect(res.status).toBe(200);
    expect(res.body.data.some(j => j.id === jobId)).toBe(true);
  });

  test("embed endpoint rejects a request from a different origin", async () => {
    const res = await request(app)
      .get(`/api/v1/public/embed/${accountSlug}/jobs`)
      .set("Authorization", `Bearer ${rawKey}`)
      .set("Origin", "https://not-the-allowed-site.com");
    expect(res.status).toBe(403);
  });

  test("embed endpoint rejects a missing/invalid key", async () => {
    const res = await request(app)
      .get(`/api/v1/public/embed/${accountSlug}/jobs`)
      .set("Origin", "https://example.com");
    expect(res.status).toBe(401);
  });

  test("Admin revokes the key, and it no longer works", async () => {
    const revokeRes = await request(app)
      .delete(`/api/v1/hr/recruitment/api-keys/${keyId}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(revokeRes.status).toBe(200);

    const useRes = await request(app)
      .get(`/api/v1/public/embed/${accountSlug}/jobs`)
      .set("Authorization", `Bearer ${rawKey}`)
      .set("Origin", "https://example.com");
    expect(useRes.status).toBe(401);
  });

  test("Attendant (no hr.recruitment.manage) cannot create or list API keys", async () => {
    const at = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "attendant@isms.co.ke", password: "Attend@1234" });

    const listRes = await request(app)
      .get("/api/v1/hr/recruitment/api-keys")
      .set("Authorization", `Bearer ${at.body.data.accessToken}`);
    expect(listRes.status).toBe(403);
  });
});
