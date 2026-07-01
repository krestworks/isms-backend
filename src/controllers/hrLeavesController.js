"use strict";
const prisma = require("../config/prisma");
const { resolveStation, canAccessStation, stationScopeWhere } = require("../middleware/station");
const { notify } = require("../services/notificationService");

// ── helpers ───────────────────────────────────────────────────────────────────

/** Generate a sequential human-readable leave reference. e.g. LV-202606-0001 */
async function generateLeaveRef(startDate) {
  const d    = new Date(startDate);
  const yy   = d.getFullYear();
  const mm   = String(d.getMonth() + 1).padStart(2, "0");
  const prefix = `LV-${yy}${mm}`;

  // Count existing leave requests in this year-month to get next sequence
  const from = new Date(yy, d.getMonth(), 1);
  const to   = new Date(yy, d.getMonth() + 1, 0, 23, 59, 59, 999);
  const count = await prisma.leaveRequest.count({ where: { createdAt: { gte: from, lte: to } } });

  return `${prefix}-${String(count + 1).padStart(4, "0")}`;
}

/** Count working days between two dates, respecting leave type policy */
async function calcWorkingDays(leaveType, start, end, stationId, isHalfDay) {
  if (isHalfDay) return 0.5;

  const holidays = leaveType.excludeHolidays
    ? await prisma.publicHoliday.findMany({
        where: { OR: [{ stationId }, { stationId: "global" }] },
      })
    : [];

  const holidaySet = new Set();
  for (const h of holidays) {
    const hDate = new Date(h.date);
    if (h.isRecurring) {
      const cursor2 = new Date(start);
      while (cursor2 <= end) {
        const yr = cursor2.getFullYear();
        const d  = new Date(Date.UTC(yr, hDate.getUTCMonth(), hDate.getUTCDate()));
        holidaySet.add(d.toISOString().split("T")[0]);
        cursor2.setDate(cursor2.getDate() + 1);
      }
    } else {
      holidaySet.add(new Date(h.date).toISOString().split("T")[0]);
    }
  }

  let days = 0;
  const cursor = new Date(start);
  while (cursor <= end) {
    const dow     = cursor.getDay();
    const dateStr = cursor.toISOString().split("T")[0];
    const isWeekend = dow === 0 || dow === 6;
    if (!(leaveType.excludeWeekends && isWeekend) && !holidaySet.has(dateStr)) days++;
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

// ── Leave Types ───────────────────────────────────────────────────────────────

async function listLeaveTypes(req, res, next) {
  try {
    const where = await stationScopeWhere(req, { includeGlobal: true });
    const types = await prisma.leaveType.findMany({ where, orderBy: { name: "asc" } });
    res.json({ success: true, data: types });
  } catch (err) { next(err); }
}

async function createLeaveType(req, res, next) {
  try {
    const stationId = (await resolveStation(req)) || "global";
    const {
      name, daysAllowed = 21, isPaid = true,
      carryOver, carryOverMax, noticeDays, maxConsecutive,
      minTenureMonths, genderRestriction, accrualType,
      excludeHolidays, excludeWeekends, requiresDocument,
    } = req.body;
    if (!name) return res.status(422).json({ success: false, message: "name is required" });

    const lt = await prisma.leaveType.create({
      data: {
        name: name.trim(), daysAllowed: parseInt(daysAllowed, 10), isPaid: Boolean(isPaid), stationId,
        carryOver:        carryOver       !== undefined ? Boolean(carryOver)            : undefined,
        carryOverMax:     carryOverMax     !== undefined ? parseInt(carryOverMax, 10)    : undefined,
        noticeDays:       noticeDays       !== undefined ? parseInt(noticeDays, 10)      : undefined,
        maxConsecutive:   maxConsecutive   !== undefined ? parseInt(maxConsecutive, 10)  : undefined,
        minTenureMonths:  minTenureMonths  !== undefined ? parseInt(minTenureMonths, 10) : undefined,
        genderRestriction: genderRestriction || null,
        accrualType:      accrualType || undefined,
        excludeHolidays:  excludeHolidays !== undefined ? Boolean(excludeHolidays) : undefined,
        excludeWeekends:  excludeWeekends !== undefined ? Boolean(excludeWeekends) : undefined,
        requiresDocument: requiresDocument !== undefined ? Boolean(requiresDocument) : undefined,
      },
    });
    res.status(201).json({ success: true, message: "Leave type created", data: lt });
  } catch (err) {
    if (err.code === "P2002") return res.status(409).json({ success: false, message: "A leave type with this name already exists for this station" });
    next(err);
  }
}

async function updateLeaveType(req, res, next) {
  try {
    const lt = await prisma.leaveType.findUnique({ where: { id: req.params.id } });
    if (!lt) return res.status(404).json({ success: false, message: "Leave type not found" });
    if (!await canAccessStation(req, lt.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    const {
      name, daysAllowed, isPaid, isActive,
      carryOver, carryOverMax, noticeDays, maxConsecutive,
      minTenureMonths, genderRestriction, accrualType,
      excludeHolidays, excludeWeekends, requiresDocument,
    } = req.body;

    const updated = await prisma.leaveType.update({
      where: { id: req.params.id },
      data: {
        name:             name            ? name.trim()                          : undefined,
        daysAllowed:      daysAllowed     !== undefined ? parseInt(daysAllowed, 10)        : undefined,
        isPaid:           isPaid          !== undefined ? Boolean(isPaid)                  : undefined,
        isActive:         isActive        !== undefined ? Boolean(isActive)                : undefined,
        carryOver:        carryOver       !== undefined ? Boolean(carryOver)               : undefined,
        carryOverMax:     carryOverMax     !== undefined ? parseInt(carryOverMax, 10)       : undefined,
        noticeDays:       noticeDays       !== undefined ? parseInt(noticeDays, 10)         : undefined,
        maxConsecutive:   maxConsecutive   !== undefined ? parseInt(maxConsecutive, 10)     : undefined,
        minTenureMonths:  minTenureMonths  !== undefined ? parseInt(minTenureMonths, 10)    : undefined,
        genderRestriction: genderRestriction !== undefined ? (genderRestriction || null)   : undefined,
        accrualType:      accrualType     !== undefined ? accrualType                      : undefined,
        excludeHolidays:  excludeHolidays !== undefined ? Boolean(excludeHolidays)         : undefined,
        excludeWeekends:  excludeWeekends !== undefined ? Boolean(excludeWeekends)         : undefined,
        requiresDocument: requiresDocument !== undefined ? Boolean(requiresDocument)       : undefined,
      },
    });
    res.json({ success: true, message: "Leave type updated", data: updated });
  } catch (err) {
    if (err.code === "P2002") return res.status(409).json({ success: false, message: "A leave type with this name already exists for this station" });
    next(err);
  }
}

async function deleteLeaveType(req, res, next) {
  try {
    const lt = await prisma.leaveType.findUnique({
      where: { id: req.params.id },
      include: { _count: { select: { requests: true, balances: true } } },
    });
    if (!lt) return res.status(404).json({ success: false, message: "Leave type not found" });
    if (!await canAccessStation(req, lt.stationId)) return res.status(403).json({ success: false, message: "Access denied" });
    if (lt._count.requests > 0) return res.status(409).json({ success: false, message: "Cannot delete: leave type has existing requests" });

    await prisma.$transaction([
      prisma.leaveBalance.deleteMany({ where: { leaveTypeId: req.params.id } }),
      prisma.leaveType.delete({ where: { id: req.params.id } }),
    ]);
    res.json({ success: true, message: "Leave type deleted" });
  } catch (err) { next(err); }
}

// ── Leave Balances ────────────────────────────────────────────────────────────

async function getLeaveBalances(req, res, next) {
  try {
    const { employeeId, year: qYear } = req.query;
    const year = parseInt(qYear, 10) || new Date().getFullYear();
    const isManager = ["Admin", "Manager", "LocationHead"].includes(req.user.activeRole);

    // Manager with no employeeId filter — return ALL employees' balances for the station
    if (!employeeId && isManager) {
      const stationWhere = await stationScopeWhere(req);
      const balances = await prisma.leaveBalance.findMany({
        where: { year, employee: stationWhere },
        include: {
          leaveType: { select: { id: true, name: true, isPaid: true, daysAllowed: true } },
          employee: {
            select: {
              id: true, employeeNumber: true,
              user: { select: { id: true, name: true, email: true } },
              department: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: [{ employee: { employeeNumber: "asc" } }, { leaveType: { name: "asc" } }],
      });
      const data = balances.map(b => ({
        leaveType: b.leaveType, year: b.year, total: b.total, used: b.used, pending: b.pending,
        available: b.total - b.used - b.pending, employee: b.employee,
      }));
      return res.json({ success: true, data });
    }

    const callerEmployee = await prisma.employee.findUnique({ where: { userId: req.user.sub } });
    const scopedEmployeeId = employeeId || callerEmployee?.id;

    if (!scopedEmployeeId) return res.status(422).json({ success: false, message: "employeeId is required" });

    const emp = await prisma.employee.findUnique({ where: { id: scopedEmployeeId } });
    if (!emp) return res.status(404).json({ success: false, message: "Employee not found" });

    if (!isManager && callerEmployee?.id !== scopedEmployeeId) return res.status(403).json({ success: false, message: "Access denied" });
    if (!await canAccessStation(req, emp.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    const balances = await prisma.leaveBalance.findMany({
      where: { employeeId: scopedEmployeeId, year },
      include: { leaveType: { select: { id: true, name: true, isPaid: true, daysAllowed: true } } },
    });

    const data = balances.map(b => ({
      leaveType: b.leaveType, year: b.year, total: b.total, used: b.used, pending: b.pending,
      available: b.total - b.used - b.pending,
    }));
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// ── Leave Requests ────────────────────────────────────────────────────────────

async function listLeaveRequests(req, res, next) {
  try {
    const { status, employeeId, page = "1", limit = "25" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));

    const callerEmployee = await prisma.employee.findUnique({ where: { userId: req.user.sub } });
    const isManager = ["Admin", "Manager", "LocationHead"].includes(req.user.activeRole);

    const where = {};
    if (status) where.status = status;

    if (!isManager && callerEmployee) {
      where.employeeId = callerEmployee.id;
    } else if (employeeId) {
      where.employeeId = employeeId;
    } else {
      const scopeWhere = await stationScopeWhere(req);
      if (Object.keys(scopeWhere).length > 0) where.employee = scopeWhere;
    }

    const [requests, total] = await prisma.$transaction([
      prisma.leaveRequest.findMany({
        where,
        include: {
          employee: { include: { user: { select: { id: true, name: true, email: true } } } },
          leaveType: { select: { id: true, name: true, isPaid: true } },
        },
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      prisma.leaveRequest.count({ where }),
    ]);

    res.json({ success: true, data: requests, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) { next(err); }
}

// ── Core policy validation ─────────────────────────────────────────────────────
async function validateLeavePolicy(leaveType, employee, start, end, isHalfDay, isByManager) {
  const errors = [];

  // Notice period — skip if manager is applying for employee (allows backdating)
  if (!isByManager && leaveType.noticeDays > 0) {
    const minStart = new Date();
    minStart.setDate(minStart.getDate() + leaveType.noticeDays);
    minStart.setHours(0, 0, 0, 0);
    if (start < minStart) {
      errors.push(`This leave type requires at least ${leaveType.noticeDays} day(s) notice. Earliest start: ${minStart.toISOString().split("T")[0]}`);
    }
  }

  // Gender restriction
  if (leaveType.genderRestriction) {
    if (!employee.gender || employee.gender.toLowerCase() !== leaveType.genderRestriction.toLowerCase()) {
      errors.push(`This leave type is only available for ${leaveType.genderRestriction} employees`);
    }
  }

  // Minimum tenure
  if (leaveType.minTenureMonths > 0 && employee.startDate) {
    const tenureMonths = (Date.now() - new Date(employee.startDate).getTime()) / (1000 * 60 * 60 * 24 * 30.44);
    if (tenureMonths < leaveType.minTenureMonths) {
      errors.push(`At least ${leaveType.minTenureMonths} month(s) of service required for this leave`);
    }
  }

  return errors;
}

async function submitLeaveRequest(req, res, next) {
  try {
    const {
      leaveTypeId, startDate, endDate, reason,
      employeeId: reqEmployeeId,   // HR can specify which employee
      isHalfDay = false, halfDayPeriod,
      allowBackdate = false,       // HR override to allow backdating
    } = req.body;

    if (!leaveTypeId || !startDate || !endDate) {
      return res.status(422).json({ success: false, message: "leaveTypeId, startDate, and endDate are required" });
    }

    const isManager = ["Admin", "Manager", "LocationHead"].includes(req.user.activeRole);

    // Resolve which employee this leave is for
    let targetEmployee;
    let isByManager = false;
    if (reqEmployeeId && isManager) {
      // HR/Manager applying for a specific employee
      targetEmployee = await prisma.employee.findUnique({ where: { id: reqEmployeeId } });
      if (!targetEmployee) return res.status(404).json({ success: false, message: "Employee not found" });
      if (!await canAccessStation(req, targetEmployee.stationId)) return res.status(403).json({ success: false, message: "Access denied" });
      isByManager = true;
    } else {
      targetEmployee = await prisma.employee.findUnique({ where: { userId: req.user.sub } });
      if (!targetEmployee) return res.status(404).json({ success: false, message: "No employee record linked to your account" });
    }

    if (targetEmployee.status !== "Active") {
      return res.status(409).json({ success: false, message: "Only active employees can submit leave requests" });
    }

    const start = new Date(startDate);
    const end   = new Date(endDate);
    if (end < start) return res.status(422).json({ success: false, message: "endDate must be on or after startDate" });

    const leaveType = await prisma.leaveType.findUnique({ where: { id: leaveTypeId } });
    if (!leaveType || !leaveType.isActive) return res.status(404).json({ success: false, message: "Leave type not found or inactive" });

    // Backdating check — managers/HR can override
    if (!isByManager && !allowBackdate) {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      if (start < today) {
        return res.status(422).json({ success: false, message: "Cannot backdate leave requests. Contact HR to apply backdated leave." });
      }
    }

    // Policy validation
    const policyErrors = await validateLeavePolicy(leaveType, targetEmployee, start, end, isHalfDay, isByManager || allowBackdate);
    if (policyErrors.length) return res.status(422).json({ success: false, message: policyErrors[0] });

    // Calculate working days
    const days = await calcWorkingDays(leaveType, start, end, targetEmployee.stationId, isHalfDay);

    if (days === 0) return res.status(422).json({ success: false, message: "The selected date range contains no working days" });

    // Max consecutive check (skip for half-day)
    if (!isHalfDay && leaveType.maxConsecutive > 0 && days > leaveType.maxConsecutive) {
      return res.status(422).json({ success: false, message: `This leave type allows max ${leaveType.maxConsecutive} consecutive day(s) per request` });
    }

    const year = start.getFullYear();
    const balance = await prisma.leaveBalance.findUnique({
      where: { employeeId_leaveTypeId_year: { employeeId: targetEmployee.id, leaveTypeId, year } },
    });
    if (!balance) return res.status(409).json({ success: false, message: `No ${leaveType.name} balance found for ${year}` });

    const available = balance.total - balance.used - balance.pending;
    if (days > available) {
      return res.status(409).json({ success: false, message: `Insufficient balance. Requested: ${days} days, Available: ${available} days` });
    }

    // Overlap check
    const overlap = await prisma.leaveRequest.findFirst({
      where: {
        employeeId: targetEmployee.id,
        status: { in: ["Pending", "Approved"] },
        OR: [{ startDate: { lte: end }, endDate: { gte: start } }],
      },
    });
    if (overlap) return res.status(409).json({ success: false, message: "An overlapping leave request exists for this period" });

    const leaveRef = await generateLeaveRef(start);

    const [request] = await prisma.$transaction([
      prisma.leaveRequest.create({
        data: {
          leaveRef,
          employeeId: targetEmployee.id,
          leaveTypeId,
          startDate: start,
          endDate: end,
          days,
          isHalfDay: Boolean(isHalfDay),
          halfDayPeriod: isHalfDay ? (halfDayPeriod || "AM") : null,
          reason: reason || null,
          status: "Pending",
          appliedBy: isByManager ? req.user.sub : null,
        },
        include: { leaveType: { select: { id: true, name: true, isPaid: true } } },
      }),
      prisma.leaveBalance.update({
        where: { employeeId_leaveTypeId_year: { employeeId: targetEmployee.id, leaveTypeId, year } },
        data: { pending: { increment: days } },
      }),
    ]);

    res.status(201).json({ success: true, message: "Leave request submitted", data: request });
  } catch (err) { next(err); }
}

async function getLeaveRequest(req, res, next) {
  try {
    const request = await prisma.leaveRequest.findUnique({
      where: { id: req.params.id },
      include: {
        employee: { include: { user: { select: { id: true, name: true, email: true, phone: true } } } },
        leaveType: true,
      },
    });
    if (!request) return res.status(404).json({ success: false, message: "Leave request not found" });

    const callerEmployee = await prisma.employee.findUnique({ where: { userId: req.user.sub } });
    const isManager = ["Admin", "Manager", "LocationHead"].includes(req.user.activeRole);

    if (!isManager && request.employeeId !== callerEmployee?.id) return res.status(403).json({ success: false, message: "Access denied" });
    if (isManager && !await canAccessStation(req, request.employee.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    res.json({ success: true, data: request });
  } catch (err) { next(err); }
}

async function approveLeaveRequest(req, res, next) {
  try {
    const { id } = req.params;
    const { action, note } = req.body;

    if (!["approve", "reject"].includes(action)) return res.status(422).json({ success: false, message: "action must be 'approve' or 'reject'" });

    const request = await prisma.leaveRequest.findUnique({ where: { id }, include: { employee: true } });
    if (!request) return res.status(404).json({ success: false, message: "Leave request not found" });
    if (request.status !== "Pending") return res.status(409).json({ success: false, message: `Request is already ${request.status.toLowerCase()}` });

    if (!await canAccessStation(req, request.employee.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    const newStatus = action === "approve" ? "Approved" : "Rejected";
    const year = request.startDate.getFullYear();

    const [updated] = await prisma.$transaction([
      prisma.leaveRequest.update({
        where: { id },
        data: { status: newStatus, approvedBy: req.user.sub, approvedAt: new Date(), note: note || null },
      }),
      prisma.leaveBalance.update({
        where: { employeeId_leaveTypeId_year: { employeeId: request.employeeId, leaveTypeId: request.leaveTypeId, year } },
        data: action === "approve"
          ? { used: { increment: request.days }, pending: { decrement: request.days } }
          : { pending: { decrement: request.days } },
      }),
    ]);

    // When approved, mark attendance for those days as OnLeave
    if (action === "approve") {
      const records = [];
      const cursor = new Date(request.startDate);
      while (cursor <= request.endDate) {
        const dayDate = new Date(cursor); dayDate.setHours(0, 0, 0, 0);
        records.push({ employeeId: request.employeeId, date: dayDate });
        cursor.setDate(cursor.getDate() + 1);
      }
      // Upsert attendance as OnLeave for each approved day
      await Promise.all(records.map(r =>
        prisma.attendance.upsert({
          where: { employeeId_date: r },
          update: { status: "OnLeave", note: `Leave ref: ${request.leaveRef || request.id}` },
          create: { ...r, status: "OnLeave", note: `Leave ref: ${request.leaveRef || request.id}` },
        }).catch(() => {}) // non-critical
      ));
    }

    // Notify the employee
    if (request.employee?.userId) {
      const ref = request.leaveRef || request.id.slice(-8).toUpperCase();
      if (action === "approve") {
        await notify(request.employee.userId, {
          type: "leave_approved",
          title: "Leave Approved",
          message: `Your leave request ${ref} has been approved.${note ? ` Note: ${note}` : ""}`,
          link: "/employee-portal/leave",
        });
      } else {
        await notify(request.employee.userId, {
          type: "leave_rejected",
          title: "Leave Rejected",
          message: `Your leave request ${ref} has been rejected.${note ? ` Reason: ${note}` : ""}`,
          link: "/employee-portal/leave",
        });
      }
    }

    res.json({ success: true, message: `Leave request ${newStatus.toLowerCase()}`, data: updated });
  } catch (err) { next(err); }
}

async function cancelLeaveRequest(req, res, next) {
  try {
    const { id } = req.params;
    const request = await prisma.leaveRequest.findUnique({ where: { id }, include: { employee: true } });
    if (!request) return res.status(404).json({ success: false, message: "Leave request not found" });

    const callerEmployee = await prisma.employee.findUnique({ where: { userId: req.user.sub } });
    const isManager = ["Admin", "Manager", "LocationHead"].includes(req.user.activeRole);

    if (!isManager && request.employeeId !== callerEmployee?.id) return res.status(403).json({ success: false, message: "Access denied" });
    if (isManager && !await canAccessStation(req, request.employee.stationId)) return res.status(403).json({ success: false, message: "Access denied" });
    if (!["Pending", "Approved"].includes(request.status)) return res.status(409).json({ success: false, message: `Cannot cancel a ${request.status.toLowerCase()} request` });

    const year = request.startDate.getFullYear();
    const wasApproved = request.status === "Approved";

    await prisma.$transaction([
      prisma.leaveRequest.update({ where: { id }, data: { status: "Cancelled" } }),
      prisma.leaveBalance.update({
        where: { employeeId_leaveTypeId_year: { employeeId: request.employeeId, leaveTypeId: request.leaveTypeId, year } },
        data: wasApproved ? { used: { decrement: request.days } } : { pending: { decrement: request.days } },
      }),
    ]);

    res.json({ success: true, message: "Leave request cancelled" });
  } catch (err) { next(err); }
}

// ── Adjust leave request days (HR sets return date to shorten leave) ─────────
async function adjustLeaveRequest(req, res, next) {
  try {
    const { id } = req.params;
    const { returnDate, note } = req.body;

    if (!returnDate) return res.status(422).json({ success: false, message: "returnDate is required" });

    const request = await prisma.leaveRequest.findUnique({
      where: { id },
      include: { employee: true, leaveType: true },
    });
    if (!request) return res.status(404).json({ success: false, message: "Leave request not found" });
    if (!["Pending", "Approved"].includes(request.status)) {
      return res.status(409).json({ success: false, message: "Only Pending or Approved requests can be adjusted" });
    }
    if (!await canAccessStation(req, request.employee.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    const newEnd = new Date(returnDate);
    if (newEnd < new Date(request.startDate)) return res.status(422).json({ success: false, message: "Return date must be after start date" });

    const newDays = await calcWorkingDays(request.leaveType, new Date(request.startDate), newEnd, request.employee.stationId, request.isHalfDay);
    const oldDays = request.days;
    const diff    = oldDays - newDays; // positive = days freed up

    const year = new Date(request.startDate).getFullYear();

    const updated = await prisma.$transaction(async tx => {
      const upd = await tx.leaveRequest.update({
        where: { id },
        data: { endDate: newEnd, days: newDays, note: note || request.note },
      });
      if (diff !== 0) {
        if (request.status === "Approved") {
          await tx.leaveBalance.update({
            where: { employeeId_leaveTypeId_year: { employeeId: request.employeeId, leaveTypeId: request.leaveTypeId, year } },
            data: { used: { decrement: diff } },
          });
        } else {
          await tx.leaveBalance.update({
            where: { employeeId_leaveTypeId_year: { employeeId: request.employeeId, leaveTypeId: request.leaveTypeId, year } },
            data: { pending: { decrement: diff } },
          });
        }
      }
      return upd;
    });

    // Notify employee
    if (request.employee?.userId) {
      const ref = request.leaveRef || id.slice(-8).toUpperCase();
      await notify(request.employee.userId, {
        type: "leave_adjusted",
        title: "Leave Days Adjusted",
        message: `Your leave ${ref} has been adjusted from ${oldDays} to ${newDays} day(s). Return date: ${returnDate}.${note ? ` Note: ${note}` : ""}`,
        link: "/employee-portal/leave",
      });
    }

    res.json({ success: true, message: "Leave request adjusted", data: updated });
  } catch (err) { next(err); }
}

// ── Leave adjustment (HR manually adjusts balance) ─────────────────────────────
async function adjustLeaveBalance(req, res, next) {
  try {
    const { employeeId, leaveTypeId, year, total, note } = req.body;
    if (!employeeId || !leaveTypeId || total === undefined) {
      return res.status(422).json({ success: false, message: "employeeId, leaveTypeId, and total are required" });
    }
    const emp = await prisma.employee.findUnique({ where: { id: employeeId } });
    if (!emp) return res.status(404).json({ success: false, message: "Employee not found" });
    if (!await canAccessStation(req, emp.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    const yr = parseInt(year, 10) || new Date().getFullYear();

    const balance = await prisma.leaveBalance.upsert({
      where: { employeeId_leaveTypeId_year: { employeeId, leaveTypeId, year: yr } },
      update: { total: parseFloat(total) },
      create: { employeeId, leaveTypeId, year: yr, total: parseFloat(total), used: 0, pending: 0 },
    });

    // Notify the employee
    if (emp.userId) {
      const lt = await prisma.leaveType.findUnique({ where: { id: leaveTypeId }, select: { name: true } });
      await notify(emp.userId, {
        type: "leave_adjusted",
        title: "Leave Entitlement Updated",
        message: `Your ${lt?.name || "leave"} entitlement has been updated to ${total} day(s) for ${yr}.${note ? ` Note: ${note}` : ""}`,
        link: "/employee-portal/leave",
      });
    }

    res.json({ success: true, message: `Balance adjusted${note ? `: ${note}` : ""}`, data: balance });
  } catch (err) { next(err); }
}

// ── Export leave requests as CSV ─────────────────────────────────────────────

async function exportLeaves(req, res, next) {
  try {
    const { status, employeeId, from, to } = req.query;

    const where = {};
    if (status) where.status = status;
    if (employeeId) {
      where.employeeId = employeeId;
    } else {
      const scopeWhere = await stationScopeWhere(req);
      if (Object.keys(scopeWhere).length > 0) where.employee = scopeWhere;
    }
    if (from || to) {
      where.startDate = {};
      if (from) where.startDate.gte = new Date(from);
      if (to)   where.startDate.lte = new Date(to);
    }

    const requests = await prisma.leaveRequest.findMany({
      where,
      include: {
        employee: { include: { user: { select: { name: true, email: true } } } },
        leaveType: { select: { name: true, isPaid: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    const rows = requests.map(r => ({
      Reference:    r.leaveRef || r.id.slice(-8).toUpperCase(),
      Employee:     r.employee?.user?.name || r.employee?.name || "—",
      Email:        r.employee?.user?.email || "—",
      "Leave Type": r.leaveType?.name || "—",
      Paid:         r.leaveType?.isPaid ? "Yes" : "No",
      "Start Date": r.startDate.toISOString().split("T")[0],
      "End Date":   r.endDate.toISOString().split("T")[0],
      Days:         r.days,
      "Half Day":   r.isHalfDay ? r.halfDayPeriod || "Yes" : "No",
      Status:       r.status,
      Reason:       r.reason || "",
      "Applied On": r.createdAt.toISOString().split("T")[0],
      Note:         r.note || "",
    }));

    if (rows.length === 0) {
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", "attachment; filename=leaves.csv");
      return res.send("No records found\n");
    }

    const headers = Object.keys(rows[0]);
    const csv = [
      headers.join(","),
      ...rows.map(row =>
        headers.map(h => {
          const val = String(row[h] ?? "").replace(/"/g, '""');
          return `"${val}"`;
        }).join(",")
      ),
    ].join("\n");

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename=leaves-${Date.now()}.csv`);
    res.send(csv);
  } catch (err) { next(err); }
}

// ── Leave slip (printable summary) ───────────────────────────────────────────

async function getLeaveSlip(req, res, next) {
  try {
    const request = await prisma.leaveRequest.findUnique({
      where: { id: req.params.id },
      include: {
        employee: {
          include: {
            user: { select: { name: true, email: true } },
            department: { select: { name: true } },
            jobTitle: { select: { title: true } },
          },
        },
        leaveType: true,
      },
    });
    if (!request) return res.status(404).json({ success: false, message: "Leave request not found" });

    const callerEmployee = await prisma.employee.findUnique({ where: { userId: req.user.sub } });
    const isManager = ["Admin", "Manager", "LocationHead"].includes(req.user.activeRole);

    if (!isManager && request.employeeId !== callerEmployee?.id) return res.status(403).json({ success: false, message: "Access denied" });

    const empName = request.employee?.user?.name || request.employee?.name || "—";
    const ref     = request.leaveRef || request.id.slice(-8).toUpperCase();

    // Return JSON — frontend renders the slip
    res.json({
      success: true,
      data: {
        ref,
        employee: {
          name:       empName,
          number:     request.employee?.employeeNumber,
          department: request.employee?.department?.name || "—",
          jobTitle:   request.employee?.jobTitle?.title || "—",
          email:      request.employee?.user?.email || "—",
        },
        leaveType:    request.leaveType?.name,
        isPaid:       request.leaveType?.isPaid,
        startDate:    request.startDate.toISOString().split("T")[0],
        endDate:      request.endDate.toISOString().split("T")[0],
        days:         request.days,
        isHalfDay:    request.isHalfDay,
        halfDayPeriod: request.halfDayPeriod,
        reason:       request.reason,
        status:       request.status,
        note:         request.note,
        appliedOn:    request.createdAt.toISOString().split("T")[0],
        approvedOn:   request.approvedAt?.toISOString().split("T")[0] || null,
      },
    });
  } catch (err) { next(err); }
}

module.exports = {
  listLeaveTypes, createLeaveType, updateLeaveType, deleteLeaveType,
  getLeaveBalances, adjustLeaveBalance,
  listLeaveRequests, submitLeaveRequest, getLeaveRequest,
  approveLeaveRequest, cancelLeaveRequest, adjustLeaveRequest,
  exportLeaves, getLeaveSlip,
};
