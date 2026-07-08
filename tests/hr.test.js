"use strict";
/**
 * HR module tests — departments, job titles, employee onboarding,
 * leave management, shift assignments, and attendance recording.
 */

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let departmentId;
let jobTitleId;
let employeeId;
let leaveTypeId;
let leaveRequestId;
let shiftPatternId;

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

// ── Departments ───────────────────────────────────────────────────────────────

describe("HR Departments", () => {
  test("Admin creates a department", async () => {
    const res = await request(app)
      .post("/api/v1/hr/setup/departments")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Operations", description: "Ops team" });

    expect(res.status).toBe(201);
    departmentId = res.body.data.id;
  });

  test("Manager can view departments", async () => {
    const res = await request(app)
      .get("/api/v1/hr/setup/departments")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test("returns 422 for missing department name", async () => {
    const res = await request(app)
      .post("/api/v1/hr/setup/departments")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({});

    expect(res.status).toBe(422);
  });
});

// ── Job titles ────────────────────────────────────────────────────────────────

describe("HR Job Titles", () => {
  test("Admin creates a job title", async () => {
    const res = await request(app)
      .post("/api/v1/hr/setup/job-titles")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ title: "Senior Attendant", departmentId, grade: "G2" });

    expect(res.status).toBe(201);
    jobTitleId = res.body.data.id;
  });

  test("Manager can view job titles", async () => {
    const res = await request(app)
      .get("/api/v1/hr/setup/job-titles")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
  });
});

// ── Shift patterns ────────────────────────────────────────────────────────────

describe("HR Shift Patterns", () => {
  test("Admin creates a shift pattern", async () => {
    const res = await request(app)
      .post("/api/v1/hr/shifts")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Morning Shift", startTime: "06:00", endTime: "14:00", isDefault: true });

    expect(res.status).toBe(201);
    shiftPatternId = res.body.data.id;
  });

  test("Manager can view shifts", async () => {
    const res = await request(app)
      .get("/api/v1/hr/shifts")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
  });

  test("returns 422 for invalid time format", async () => {
    const res = await request(app)
      .post("/api/v1/hr/shifts")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Bad Shift", startTime: "6am", endTime: "2pm" });

    expect(res.status).toBe(422);
  });
});

// ── Leave types ───────────────────────────────────────────────────────────────

describe("HR Leave Types", () => {
  test("Admin creates a leave type", async () => {
    const res = await request(app)
      .post("/api/v1/hr/leaves/types")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Annual Leave", daysAllowed: 21, isPaid: true });

    expect(res.status).toBe(201);
    leaveTypeId = res.body.data.id;
  });

  test("returns 422 for missing leave type name", async () => {
    const res = await request(app)
      .post("/api/v1/hr/leaves/types")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ daysAllowed: 5 });

    expect(res.status).toBe(422);
  });
});

// ── Employee onboarding ───────────────────────────────────────────────────────

describe("HR Employee onboarding", () => {
  let attendantDbUser;

  beforeAll(async () => {
    // Get the seeded attendant's user ID
    const users = await request(app)
      .get("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`);
    attendantDbUser = users.body.data.find(u => u.email === "attendant@isms.co.ke");
  });

  test("Manager onboards an employee", async () => {
    const res = await request(app)
      .post("/api/v1/hr/employees")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({
        userId: attendantDbUser?.id,
        stationId,
        departmentId,
        jobTitleId,
        employmentType: "FullTime",
        contractType: "Permanent",
        startDate: "2025-01-15",
        nationalId: "12345678",
        gender: "Male",
        paymentMethod: "Cash",
        basicSalary: 30000,
      });

    // If employee record already exists (seeded), expect 409 or 200
    expect([200, 201, 409]).toContain(res.status);
    if (res.status === 201) {
      employeeId = res.body.data.id;
    }
  });

  test("Manager can list employees", async () => {
    const res = await request(app)
      .get("/api/v1/hr/employees")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);

    // Pick first employee for downstream tests if we didn't create one
    if (!employeeId && res.body.data.length > 0) {
      employeeId = res.body.data[0].id;
    }
  });

  test("Attendant cannot list employees (403)", async () => {
    const res = await request(app)
      .get("/api/v1/hr/employees")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(403);
  });
});

// ── Leave requests ────────────────────────────────────────────────────────────

describe("HR Leave requests", () => {
  test("Employee submits a leave request", async () => {
    // Skip if we have no employee record
    if (!employeeId) { return; }

    // Use self-service endpoint — no extra permission required, uses req.user.sub to find employee
    const res = await request(app)
      .post("/api/v1/hr/self/leaves")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({
        leaveTypeId,
        startDate: "2026-07-01",
        endDate: "2026-07-05",
        reason: "Family matter",
      });

    expect([200, 201]).toContain(res.status);
    leaveRequestId = res.body.data?.id;
  });

  test("Manager approves the leave request", async () => {
    if (!leaveRequestId) { return; }

    const res = await request(app)
      .put(`/api/v1/hr/leaves/${leaveRequestId}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ action: "approve", note: "Approved by manager" });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("Approved");
  });
});

// ── Attendance ────────────────────────────────────────────────────────────────

describe("HR Attendance", () => {
  test("Manager records attendance", async () => {
    if (!employeeId) { return; }

    const res = await request(app)
      .post("/api/v1/hr/attendance/manual")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({
        employeeId,
        date: "2026-06-17",
        checkIn: "2026-06-17T06:05:00.000Z",
        status: "Present",
      });

    expect([200, 201]).toContain(res.status);
  });

  test("Manager can list attendance records", async () => {
    const res = await request(app)
      .get("/api/v1/hr/attendance")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });
});
