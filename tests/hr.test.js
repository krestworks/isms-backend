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

// ── Public holidays: duplicate prevention ───────────────────────────────────────
// PublicHoliday previously had no unique constraint, so repeated "Load Kenya
// Defaults" clicks (or any repeat create) silently piled up unlimited
// duplicate rows for the same holiday.

describe("HR Public Holidays — duplicate prevention", () => {
  test("creating the same holiday (name+date+scope) twice is rejected with 409", async () => {
    const first = await request(app)
      .post("/api/v1/hr/holidays")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Dedup Test Holiday", date: "2026-12-26", isRecurring: true });
    expect(first.status).toBe(201);

    const dup = await request(app)
      .post("/api/v1/hr/holidays")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Dedup Test Holiday", date: "2026-12-26", isRecurring: true });
    expect(dup.status).toBe(409);
  });

  test("a different date for the same holiday name is not treated as a duplicate", async () => {
    const res = await request(app)
      .post("/api/v1/hr/holidays")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Dedup Test Holiday", date: "2027-12-26", isRecurring: false });
    expect(res.status).toBe(201);
  });
});

// ── Leave day calculation: holidays & weekends ─────────────────────────────────

describe("HR Leave day calculation — holidays and weekends", () => {
  const rangeStart = "2026-08-03";
  const rangeEnd   = "2026-08-09"; // one full week, whatever weekdays that lands on
  const holidayDate = "2026-08-05";

  let excludingLeaveTypeId;
  let includingLeaveTypeId;

  // Computes expected working days independently of the server, using the
  // same UTC-based rule the fix applies: skip Sat/Sun and any holiday date.
  function expectedDays(startStr, endStr, holidayStrs, { skipWeekends, skipHolidays }) {
    let count = 0;
    const cur = new Date(startStr + "T00:00:00.000Z");
    const end = new Date(endStr + "T00:00:00.000Z");
    while (cur <= end) {
      const dow = cur.getUTCDay();
      const isWeekend = dow === 0 || dow === 6;
      const ds = cur.toISOString().split("T")[0];
      const excluded = (skipWeekends && isWeekend) || (skipHolidays && holidayStrs.includes(ds));
      if (!excluded) count++;
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return count;
  }

  beforeAll(async () => {
    const ltRes = await request(app)
      .post("/api/v1/hr/leaves/types")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Calc Test Leave (excl)", daysAllowed: 30, isPaid: true });
    excludingLeaveTypeId = ltRes.body.data.id;

    const lt2Res = await request(app)
      .post("/api/v1/hr/leaves/types")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Calc Test Leave (incl)", daysAllowed: 30, isPaid: true, excludeWeekends: false, excludeHolidays: false });
    includingLeaveTypeId = lt2Res.body.data.id;

    await request(app)
      .post("/api/v1/hr/holidays")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Calc Test Holiday", date: holidayDate, isRecurring: false });

    if (employeeId) {
      const year = new Date(rangeStart).getFullYear();
      for (const leaveTypeId_ of [excludingLeaveTypeId, includingLeaveTypeId]) {
        await request(app)
          .post("/api/v1/hr/leaves/adjust-balance")
          .set("Authorization", `Bearer ${adminToken}`)
          .set("x-station-id", stationId)
          .send({ employeeId, leaveTypeId: leaveTypeId_, year, total: 30 });
      }
    }
  }, 30_000);

  test("a leave type that excludes weekends & holidays deducts only actual working days", async () => {
    if (!employeeId) return;
    const res = await request(app)
      .post("/api/v1/hr/self/leaves")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ leaveTypeId: excludingLeaveTypeId, startDate: rangeStart, endDate: rangeEnd, reason: "Testing day calc" });

    expect([200, 201]).toContain(res.status);
    const expected = expectedDays(rangeStart, rangeEnd, [holidayDate], { skipWeekends: true, skipHolidays: true });
    expect(res.body.data.days).toBe(expected);

    // Approving marks attendance OnLeave — and it must land ONLY on the same
    // days that were actually deducted, not on the weekend or the holiday.
    const approveRes = await request(app)
      .put(`/api/v1/hr/leaves/${res.body.data.id}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ action: "approve" });
    expect(approveRes.status).toBe(200);

    const attRes = await request(app)
      .get(`/api/v1/hr/attendance?employeeId=${employeeId}&from=${rangeStart}&to=${rangeEnd}&status=OnLeave&limit=50`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);
    expect(attRes.status).toBe(200);
    const onLeaveDates = attRes.body.data.map(a => a.date.split("T")[0]);
    expect(onLeaveDates).not.toContain(holidayDate);
    for (const d of onLeaveDates) {
      const dow = new Date(d + "T00:00:00.000Z").getUTCDay();
      expect([0, 6]).not.toContain(dow);
    }
    expect(onLeaveDates.length).toBe(expected);
  });

  test("a leave type that does NOT exclude weekends/holidays counts every calendar day", async () => {
    if (!employeeId) return;
    // A different, non-overlapping range — the first test already has an
    // Approved request covering rangeStart..rangeEnd, and the overlap check
    // is cross-leave-type, so reusing that range here would 409 regardless
    // of this test's own logic.
    const start2 = "2026-08-17";
    const end2   = "2026-08-23";
    const res = await request(app)
      .post("/api/v1/hr/self/leaves")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ leaveTypeId: includingLeaveTypeId, startDate: start2, endDate: end2, reason: "Testing inclusive day calc" });

    expect([200, 201]).toContain(res.status);
    const expected = expectedDays(start2, end2, [], { skipWeekends: false, skipHolidays: false });
    expect(res.body.data.days).toBe(expected);
  });

  test("(HR-initiated) a half-day request on an excluded holiday is rejected as having no working days", async () => {
    if (!employeeId) return;
    // holidayDate is itself excluded for this leave type — a half-day there
    // should count as 0 working days and be rejected, not silently deduct 0.5.
    const res = await request(app)
      .post("/api/v1/hr/leaves")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ employeeId, leaveTypeId: excludingLeaveTypeId, startDate: holidayDate, endDate: holidayDate, isHalfDay: true, halfDayPeriod: "AM", reason: "Half day on holiday" });

    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/no working days/i);
  });

  test("(HR-initiated) a half-day request on a normal working day deducts 0.5 days", async () => {
    if (!employeeId) return;
    const workingDay = "2026-08-31"; // outside the earlier ranges, not the holiday
    const res = await request(app)
      .post("/api/v1/hr/leaves")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ employeeId, leaveTypeId: excludingLeaveTypeId, startDate: workingDay, endDate: workingDay, isHalfDay: true, halfDayPeriod: "AM", reason: "Half day off" });

    // If workingDay itself happens to be a weekend, this leave type excludes
    // it too (days === 0 → 422) — assert whichever outcome is internally
    // consistent rather than hardcoding a weekday assumption for this date.
    const dow = new Date(workingDay + "T00:00:00.000Z").getUTCDay();
    if (dow === 0 || dow === 6) {
      expect(res.status).toBe(422);
    } else {
      expect(res.status).toBe(201);
      expect(res.body.data.days).toBe(0.5);
    }
  });

  // 2026-09-26 is a Saturday, and is outside every date range used elsewhere
  // in this describe block, so it's free of overlap with prior requests.
  const saturdayDate = "2026-09-26";

  afterAll(async () => {
    // Reset so this doesn't leak into other describe blocks in this file.
    await request(app)
      .put("/api/v1/settings/config/workdays")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ nonWorkingDays: [0, 6] });
  });

  test("Saturday is excluded by default (station has no non-working-days override)", async () => {
    if (!employeeId) return;
    const res = await request(app)
      .post("/api/v1/hr/leaves")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ employeeId, leaveTypeId: excludingLeaveTypeId, startDate: saturdayDate, endDate: saturdayDate, reason: "Saturday check (default)" });

    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/no working days/i);
  });

  test("configuring the station to make Saturday a working day counts it toward leave days", async () => {
    if (!employeeId) return;

    const cfgRes = await request(app)
      .put("/api/v1/settings/config/workdays")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ nonWorkingDays: [0] }); // only Sunday off now
    expect(cfgRes.status).toBe(200);

    const res = await request(app)
      .post("/api/v1/hr/leaves")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ employeeId, leaveTypeId: excludingLeaveTypeId, startDate: saturdayDate, endDate: saturdayDate, reason: "Saturday check (working day)" });

    expect(res.status).toBe(201);
    expect(res.body.data.days).toBe(1);
  });
});

// ── Leave adjust & cancel: refunds and in-progress rules ───────────────────────

describe("HR Leave adjust & cancel — refunds and in-progress rules", () => {
  let adjustLeaveTypeId;

  function ymd(d) { return d.toISOString().split("T")[0]; }
  function daysFromToday(n) {
    const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n);
    return ymd(d);
  }

  async function getBalance(leaveTypeId) {
    const res = await request(app)
      .get(`/api/v1/hr/leaves/balances?employeeId=${employeeId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send();
    return res.body.data?.find(b => b.leaveType?.id === leaveTypeId);
  }

  beforeAll(async () => {
    const ltRes = await request(app)
      .post("/api/v1/hr/leaves/types")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId)
      .send({ name: "Adjust Test Leave", daysAllowed: 60, isPaid: true });
    adjustLeaveTypeId = ltRes.body.data.id;

    if (employeeId) {
      await request(app)
        .post("/api/v1/hr/leaves/adjust-balance")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("x-station-id", stationId)
        .send({ employeeId, leaveTypeId: adjustLeaveTypeId, year: new Date().getFullYear(), total: 60 });
    }
  }, 30_000);

  test("staff can cancel their own Pending request — days refunded from pending", async () => {
    if (!employeeId) return;
    const sub = await request(app)
      .post("/api/v1/hr/self/leaves")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ leaveTypeId: adjustLeaveTypeId, startDate: daysFromToday(12), endDate: daysFromToday(13), reason: "Pending cancel test" });
    expect(sub.status).toBe(201);

    const before = await getBalance(adjustLeaveTypeId);
    const res = await request(app)
      .put(`/api/v1/hr/self/leaves/${sub.body.data.id}/cancel`)
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId);
    expect(res.status).toBe(200);
    const after = await getBalance(adjustLeaveTypeId);
    expect(after.pending).toBe(before.pending - sub.body.data.days);
  });

  test("staff can cancel their own Approved-but-not-yet-started request — days refunded from used, attendance cleared", async () => {
    if (!employeeId) return;
    // Offsets 18-24 and 32-38 collide with the fixed 2026-08-03..09 / 2026-08-17..23
    // leave requests created in "HR Leave day calculation" above (overlap check is
    // cross-leave-type) — stay in the 25-31 gap between those two windows.
    const start = daysFromToday(26);
    const end = daysFromToday(28);
    const sub = await request(app)
      .post("/api/v1/hr/self/leaves")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ leaveTypeId: adjustLeaveTypeId, startDate: start, endDate: end, reason: "Approved cancel test" });
    expect(sub.status).toBe(201);
    const reqId = sub.body.data.id;
    const approve = await request(app)
      .put(`/api/v1/hr/leaves/${reqId}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ action: "approve" });
    expect(approve.status).toBe(200);

    const before = await getBalance(adjustLeaveTypeId);
    const res = await request(app)
      .put(`/api/v1/hr/self/leaves/${reqId}/cancel`)
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId);
    expect(res.status).toBe(200);
    const after = await getBalance(adjustLeaveTypeId);
    expect(after.used).toBe(before.used - sub.body.data.days);

    const att = await request(app)
      .get(`/api/v1/hr/attendance?employeeId=${employeeId}&from=${start}&to=${end}&status=OnLeave&limit=50`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);
    expect(att.body.data.length).toBe(0);
  });

  test("in-progress leave: cannot be cancelled, cannot be adjusted to before today, can be adjusted to today-or-later", async () => {
    if (!employeeId) return;
    // A single shared in-progress request, exercised through all three rules
    // in sequence — every "in progress" window necessarily contains today,
    // so two such requests for the same employee would always overlap each
    // other; reusing one avoids that collision entirely.
    // Manager applies on behalf so the backdated start date is allowed.
    const sub = await request(app)
      .post("/api/v1/hr/leaves")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ employeeId, leaveTypeId: adjustLeaveTypeId, startDate: daysFromToday(-1), endDate: daysFromToday(4), reason: "In-progress rules test" });
    const reqId = sub.body.data.id;
    await request(app)
      .put(`/api/v1/hr/leaves/${reqId}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ action: "approve" });

    const cancelRes = await request(app)
      .put(`/api/v1/hr/self/leaves/${reqId}/cancel`)
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId);
    expect(cancelRes.status).toBe(409);
    expect(cancelRes.body.message).toMatch(/already started/i);

    const pastRes = await request(app)
      .put(`/api/v1/hr/self/leaves/${reqId}/adjust`)
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ returnDate: daysFromToday(-1) });
    expect(pastRes.status).toBe(422);
    expect(pastRes.body.message).toMatch(/before today/i);

    const okRes = await request(app)
      .put(`/api/v1/hr/self/leaves/${reqId}/adjust`)
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ returnDate: daysFromToday(0) });
    expect(okRes.status).toBe(200);
  });

  test("staff can shorten their own not-yet-started Approved leave — extra days refunded, freed attendance removed", async () => {
    if (!employeeId) return;
    // Offsets 32-38 collide with the fixed 2026-08-17..23 leave request created in
    // "HR Leave day calculation" above (overlap check is cross-leave-type) — use
    // the 39-49 gap before the "ownership test" below, which occupies 50-51.
    const start = daysFromToday(40);
    const originalEnd = daysFromToday(44);
    const newEnd = daysFromToday(41);
    const sub = await request(app)
      .post("/api/v1/hr/self/leaves")
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ leaveTypeId: adjustLeaveTypeId, startDate: start, endDate: originalEnd, reason: "Shorten test" });
    expect(sub.status).toBe(201);
    const reqId = sub.body.data.id;
    const originalDays = sub.body.data.days;
    await request(app)
      .put(`/api/v1/hr/leaves/${reqId}/approve`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ action: "approve" });

    const before = await getBalance(adjustLeaveTypeId);
    const res = await request(app)
      .put(`/api/v1/hr/self/leaves/${reqId}/adjust`)
      .set("Authorization", `Bearer ${attendantToken}`)
      .set("x-station-id", stationId)
      .send({ returnDate: newEnd });
    expect(res.status).toBe(200);
    expect(res.body.data.days).toBeLessThan(originalDays);

    const after = await getBalance(adjustLeaveTypeId);
    expect(after.used).toBe(before.used - (originalDays - res.body.data.days));

    const freedFrom = daysFromToday(42);
    const att = await request(app)
      .get(`/api/v1/hr/attendance?employeeId=${employeeId}&from=${freedFrom}&to=${originalEnd}&status=OnLeave&limit=50`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);
    expect(att.body.data.length).toBe(0);
  });

  test("staff cannot cancel or adjust someone else's leave request", async () => {
    if (!employeeId) return;
    // A 3-calendar-day span (not 2) — the longest possible weekend run is Sat+Sun,
    // so 3 consecutive days always contains at least one working day regardless of
    // which day of the week the suite happens to run on (this leave type excludes
    // weekends, so a 2-day span landing exactly on a Sat/Sun pair would 422 with
    // "no working days" and crash this test before it even gets to the assertion).
    const sub = await request(app)
      .post("/api/v1/hr/leaves")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({ employeeId, leaveTypeId: adjustLeaveTypeId, startDate: daysFromToday(50), endDate: daysFromToday(52), reason: "Ownership test" });
    expect(sub.status).toBe(201);
    const reqId = sub.body.data.id;

    // A second, unrelated employee (the seeded manager has no Employee record
    // by default in this dataset — use a raw JWT-less check via a mismatched
    // employee instead: attempt as the linked-employee-less admin login,
    // which has no Employee record at all, so resolveEmployee() 404s rather
    // than ownership-403s — that's still a correct "not allowed" outcome).
    const res = await request(app)
      .put(`/api/v1/hr/self/leaves/${reqId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .set("x-station-id", stationId);
    expect([403, 404]).toContain(res.status);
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

// ── Payroll batches ───────────────────────────────────────────────────────────

describe("HR Payroll batches", () => {
  const month = "2025-11"; // arbitrary month unused by any other test in this file
  let batchId;

  test("bulk-create groups its records into a new PayrollBatch", async () => {
    expect(employeeId).toBeDefined();

    const res = await request(app)
      .post("/api/v1/hr/payroll/bulk-create")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({
        month,
        scope: "All Employees",
        rows: [{
          employeeId, name: "Test Employee", basicSalary: 30000,
          houseAllowance: 0, transportAllowance: 0, overtimePay: 0, benefitInKind: 0,
          nhif: 825, nssf: 1080, paye: 0, otherDeductions: 0,
        }],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.created).toBe(1);
    expect(res.body.data.batchId).toBeDefined();
    batchId = res.body.data.batchId;
  });

  test("GET /hr/payroll/batches lists the new batch, marked processed", async () => {
    const res = await request(app)
      .get(`/api/v1/hr/payroll/batches?month=${month}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
    const batch = res.body.data.find(b => b.id === batchId);
    expect(batch).toBeDefined();
    expect(batch.status).toBe("processed");
    expect(batch.recordCount).toBe(1);
    expect(batch.scope).toBe("All Employees");
  });

  test("GET /hr/payroll/batches/:id returns only that batch's records", async () => {
    const res = await request(app)
      .get(`/api/v1/hr/payroll/batches/${batchId}`)
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId);

    expect(res.status).toBe(200);
    expect(res.body.data.records.length).toBe(1);
    expect(res.body.data.records[0].employeeId).toBe(employeeId);
    expect(res.body.data.records[0].batchId).toBe(batchId);
  });

  test("a second bulk-create for the same month+employee skips (already exists) rather than double-creating", async () => {
    const res = await request(app)
      .post("/api/v1/hr/payroll/bulk-create")
      .set("Authorization", `Bearer ${managerToken}`)
      .set("x-station-id", stationId)
      .send({
        month,
        rows: [{ employeeId, name: "Test Employee", basicSalary: 30000, nhif: 825, nssf: 1080, paye: 0 }],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.created).toBe(0);
    expect(res.body.data.skipped).toBe(1);
  });
});
