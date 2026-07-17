"use strict";
// Self-service HR controller — employee portal endpoints.
// Requires only authentication (JWT). No hr.* permission codes needed.
// Each function scopes itself to the caller's own Employee record via userId.
const prisma = require("../config/prisma");
const { calcWorkingDays, cancelLeaveRequestCore, adjustLeaveRequestCore } = require("./hrLeavesController");
const { buildPayslipBodyHtml } = require("./hrPayrollController");
const { getBrandingForStation, wrapPrintHtml } = require("../utils/printDoc");
const { htmlToPdfBuffer } = require("../services/pdfService");

const EMPLOYEE_INCLUDE = {
  user: { select: { id: true, name: true, email: true, phone: true, activeRole: true, status: true } },
  department: { select: { id: true, name: true } },
  jobTitle: { select: { id: true, title: true, grade: true } },
};

async function resolveEmployee(userId) {
  return prisma.employee.findUnique({ where: { userId }, include: EMPLOYEE_INCLUDE });
}

// ── GET /hr/self/me ───────────────────────────────────────────────────────────

async function getMe(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) {
      return res.status(404).json({ success: false, message: "No employee record linked to your account. Contact HR." });
    }
    res.json({
      success: true,
      data: {
        id: emp.id,
        employeeNumber: emp.employeeNumber,
        stationId: emp.stationId,
        employmentType: emp.employmentType,
        contractType: emp.contractType,
        startDate: emp.startDate,
        endDate: emp.endDate,
        gender: emp.gender,
        nationalId: emp.nationalId,
        dateOfBirth: emp.dateOfBirth,
        address: emp.address,
        emergencyContact: emp.emergencyContact ? JSON.parse(emp.emergencyContact) : null,
        bankDetails:      emp.bankDetails      ? JSON.parse(emp.bankDetails)      : null,
        salaryGrade: emp.salaryGrade,
        basicSalary: emp.basicSalary,
        status: emp.status,
        user: emp.user,
        department: emp.department,
        jobTitle: emp.jobTitle,
        createdAt: emp.createdAt,
        updatedAt: emp.updatedAt,
      },
    });
  } catch (err) { next(err); }
}

// ── GET /hr/self/attendance ───────────────────────────────────────────────────

async function getMyAttendance(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const { from, to, page = "1", limit = "60" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 60));

    const where = { employeeId: emp.id };
    if (from || to) {
      where.date = {};
      if (from) where.date.gte = new Date(from);
      if (to)   where.date.lte = new Date(to);
    }

    const [records, total] = await prisma.$transaction([
      prisma.attendance.findMany({
        where, orderBy: { date: "desc" },
        skip: (pageNum - 1) * limitNum, take: limitNum,
      }),
      prisma.attendance.count({ where }),
    ]);

    res.json({ success: true, data: records, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) { next(err); }
}

// ── POST /hr/self/attendance/checkin ─────────────────────────────────────────

async function checkIn(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const existing = await prisma.attendance.findUnique({
      where: { employeeId_date: { employeeId: emp.id, date: today } },
    });
    if (existing?.checkIn) return res.status(409).json({ success: false, message: "You have already checked in today" });

    const record = await prisma.attendance.upsert({
      where: { employeeId_date: { employeeId: emp.id, date: today } },
      update: { checkIn: now, status: "Present" },
      create: { employeeId: emp.id, date: today, checkIn: now, status: "Present" },
    });

    res.json({ success: true, message: "Checked in", data: record });
  } catch (err) { next(err); }
}

// ── POST /hr/self/attendance/checkout ────────────────────────────────────────

async function checkOut(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const existing = await prisma.attendance.findUnique({
      where: { employeeId_date: { employeeId: emp.id, date: today } },
    });
    if (!existing?.checkIn) return res.status(409).json({ success: false, message: "You have not checked in today" });
    if (existing.checkOut)  return res.status(409).json({ success: false, message: "You have already checked out today" });

    const record = await prisma.attendance.update({
      where: { id: existing.id },
      data: { checkOut: now, status: "Present" },
    });

    res.json({ success: true, message: "Checked out", data: record });
  } catch (err) { next(err); }
}

// ── GET /hr/self/leaves ───────────────────────────────────────────────────────

async function getMyLeaves(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const { status, page = "1", limit = "50" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));

    const where = { employeeId: emp.id };
    if (status) where.status = status;

    const [requests, total] = await prisma.$transaction([
      prisma.leaveRequest.findMany({
        where,
        include: { leaveType: { select: { id: true, name: true, isPaid: true } } },
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum, take: limitNum,
      }),
      prisma.leaveRequest.count({ where }),
    ]);

    res.json({ success: true, data: requests, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) { next(err); }
}

// ── GET /hr/self/leaves/types ─────────────────────────────────────────────────

async function getLeaveTypes(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const types = await prisma.leaveType.findMany({
      where: { OR: [{ stationId: emp.stationId }, { stationId: "global" }], isActive: true },
      orderBy: { name: "asc" },
    });

    res.json({ success: true, data: types });
  } catch (err) { next(err); }
}

// ── GET /hr/self/leaves/balances ──────────────────────────────────────────────

async function getMyLeaveBalances(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    const balances = await prisma.leaveBalance.findMany({
      where: { employeeId: emp.id, year },
      include: { leaveType: { select: { id: true, name: true, isPaid: true, daysAllowed: true } } },
    });

    const data = balances.map(b => ({
      leaveType: b.leaveType,
      year: b.year,
      total: b.total,
      used: b.used,
      pending: b.pending,
      available: b.total - b.used - b.pending,
    }));

    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// ── POST /hr/self/leaves ──────────────────────────────────────────────────────

async function submitLeave(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });
    if (emp.status !== "Active") return res.status(409).json({ success: false, message: "Only active employees can submit leave requests" });

    const { leaveTypeId, startDate, endDate, reason } = req.body;
    if (!leaveTypeId || !startDate || !endDate) {
      return res.status(422).json({ success: false, message: "leaveTypeId, startDate, and endDate are required" });
    }

    const start = new Date(startDate);
    const end   = new Date(endDate);
    if (end < start) return res.status(422).json({ success: false, message: "endDate must be on or after startDate" });

    const leaveType = await prisma.leaveType.findUnique({ where: { id: leaveTypeId } });
    if (!leaveType || !leaveType.isActive) return res.status(404).json({ success: false, message: "Leave type not found or inactive" });

    // Same weekend/holiday exclusion rules as the HR/manager-initiated path
    // (hrLeavesController.submitLeaveRequest) — this used to be a hardcoded
    // "skip Sat/Sun, never skip holidays" copy that ignored the leave type's
    // own excludeWeekends/excludeHolidays policy entirely.
    const days = await calcWorkingDays(leaveType, start, end, emp.stationId, false);
    if (days === 0) return res.status(422).json({ success: false, message: "The selected date range contains no working days" });

    const year = start.getFullYear();
    const balance = await prisma.leaveBalance.findUnique({
      where: { employeeId_leaveTypeId_year: { employeeId: emp.id, leaveTypeId, year } },
    });
    if (!balance) return res.status(409).json({ success: false, message: `No ${leaveType.name} balance found for ${year}. Contact HR to allocate leave.` });

    const available = balance.total - balance.used - balance.pending;
    if (days > available) {
      return res.status(409).json({ success: false, message: `Insufficient balance. Requested: ${days} days, Available: ${available} days` });
    }

    const overlap = await prisma.leaveRequest.findFirst({
      where: {
        employeeId: emp.id,
        status: { in: ["Pending", "Approved"] },
        OR: [{ startDate: { lte: end }, endDate: { gte: start } }],
      },
    });
    if (overlap) return res.status(409).json({ success: false, message: "You have an overlapping leave request for this period" });

    const [request] = await prisma.$transaction([
      prisma.leaveRequest.create({
        data: { employeeId: emp.id, leaveTypeId, startDate: start, endDate: end, days, reason: reason || null, status: "Pending" },
        include: { leaveType: { select: { id: true, name: true, isPaid: true } } },
      }),
      prisma.leaveBalance.update({
        where: { employeeId_leaveTypeId_year: { employeeId: emp.id, leaveTypeId, year } },
        data: { pending: { increment: days } },
      }),
    ]);

    res.status(201).json({ success: true, message: "Leave request submitted", data: request });
  } catch (err) { next(err); }
}

// ── PUT /hr/self/leaves/:id/cancel ───────────────────────────────────────────

// Cancel your own leave request — a Pending request any time, or an Approved
// request only if it hasn't started yet (days refunded either way). Once a
// leave is under way, use adjustLeave to set an earlier return date instead
// — cancelLeaveRequestCore() enforces this and refunds the balance; shared
// with the HR/manager route (hrLeavesController.cancelLeaveRequest) so both
// paths agree on the rules.
async function cancelLeave(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const request = await prisma.leaveRequest.findUnique({ where: { id: req.params.id } });
    if (!request) return res.status(404).json({ success: false, message: "Leave request not found" });
    if (request.employeeId !== emp.id) return res.status(403).json({ success: false, message: "Not your leave request" });

    await cancelLeaveRequestCore(request.id);
    res.json({ success: true, message: "Leave request cancelled" });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ success: false, message: err.message });
    next(err);
  }
}

// Adjust your own leave request's return date — shorten it (days refunded)
// any time before it's over, or extend it (subject to balance availability).
// Once the leave is in progress, the new return date can't be before today.
// Shared core with the HR/manager route so both agree on the rules.
async function adjustLeave(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const request = await prisma.leaveRequest.findUnique({ where: { id: req.params.id } });
    if (!request) return res.status(404).json({ success: false, message: "Leave request not found" });
    if (request.employeeId !== emp.id) return res.status(403).json({ success: false, message: "Not your leave request" });

    const { returnDate, note } = req.body;
    const updated = await adjustLeaveRequestCore(request.id, { returnDate, note });
    res.json({ success: true, message: "Leave request adjusted", data: updated });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ success: false, message: err.message });
    next(err);
  }
}

// ── GET /hr/self/shifts ───────────────────────────────────────────────────────

async function getMyShifts(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const { from, to, page = "1", limit = "60" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 60));

    const where = { employeeId: emp.id };
    if (from || to) {
      where.date = {};
      if (from) where.date.gte = new Date(from);
      if (to)   where.date.lte = new Date(to);
    }

    const [assignments, total] = await prisma.$transaction([
      prisma.shiftAssignment.findMany({
        where,
        include: { shiftPattern: { select: { id: true, name: true, startTime: true, endTime: true } } },
        orderBy: { date: "desc" },
        skip: (pageNum - 1) * limitNum, take: limitNum,
      }),
      prisma.shiftAssignment.count({ where }),
    ]);

    res.json({ success: true, data: assignments, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) { next(err); }
}

// ── GET /hr/self/disciplinary ─────────────────────────────────────────────────

async function getMyDisciplinary(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const records = await prisma.disciplinaryRecord.findMany({
      where: { employeeId: emp.id },
      orderBy: { createdAt: "desc" },
    });

    res.json({ success: true, data: records });
  } catch (err) { next(err); }
}

// ── GET /hr/self/documents ────────────────────────────────────────────────────

async function getMyDocuments(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const docs = await prisma.employeeDocument.findMany({
      where: { employeeId: emp.id },
      select: {
        id: true, employeeId: true, type: true, fileName: true, fileSize: true,
        expiresOn: true, status: true, notes: true, caseId: true,
        uploadedBy: true, uploadedAt: true,
      },
      orderBy: { uploadedAt: "desc" },
    });

    res.json({ success: true, data: docs });
  } catch (err) { next(err); }
}

// ── GET /hr/self/payroll ──────────────────────────────────────────────────────

async function getMyPayroll(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const { page = "1", limit = "24" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(60, Math.max(1, parseInt(limit, 10) || 24));

    const where = { employeeId: emp.id };
    const [records, total] = await prisma.$transaction([
      prisma.payroll.findMany({
        where,
        include: { employee: { select: { id: true, kraPin: true } } },
        orderBy: { month: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      prisma.payroll.count({ where }),
    ]);

    res.json({ success: true, data: records, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) { next(err); }
}

// ── GET /hr/self/payroll/:id/pdf ────────────────────────────────────────────────

async function getMyPayrollPdf(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const rec = await prisma.payroll.findUnique({
      where: { id: req.params.id },
      include: {
        employee: {
          select: {
            id: true, employeeNumber: true, kraPin: true, name: true,
            user:       { select: { name: true, email: true } },
            department: { select: { name: true } },
            jobTitle:   { select: { title: true } },
          },
        },
      },
    });
    if (!rec || rec.employeeId !== emp.id) return res.status(404).json({ success: false, message: "Payroll record not found" });

    const empRecord = rec.employee;
    const name = empRecord?.user?.name ?? empRecord?.name ?? "Employee";
    const bodyHtml = buildPayslipBodyHtml({ rec, emp: empRecord, name });
    const branding = await getBrandingForStation(rec.stationId);
    const html = wrapPrintHtml({
      docTitle: "PAYSLIP", docRef: `${empRecord.employeeNumber ?? "—"}/${rec.month}`, docDate: `Period: ${rec.month}`,
      branding, bodyHtml,
    });
    const pdf = await htmlToPdfBuffer(html);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="payslip-${rec.month}.pdf"`);
    res.send(pdf);
  } catch (err) { next(err); }
}

// ── GET /hr/self/performance ──────────────────────────────────────────────────

async function getMyPerformance(req, res, next) {
  try {
    const emp = await resolveEmployee(req.user.sub);
    if (!emp) return res.status(404).json({ success: false, message: "No employee record linked to your account" });

    const { page = "1", limit = "50" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));

    const where = { employeeId: emp.id };
    const [tasks, total] = await prisma.$transaction([
      prisma.performanceTask.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      prisma.performanceTask.count({ where }),
    ]);

    res.json({ success: true, data: tasks, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) { next(err); }
}

// ── GET /hr/self/notifications ────────────────────────────────────────────────

async function getMyNotifications(req, res, next) {
  try {
    const { unreadOnly, page = "1", limit = "30" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 30));
    const where = { userId: req.user.sub };
    if (unreadOnly === "true") where.isRead = false;

    const [notifs, total, unreadCount] = await prisma.$transaction([
      prisma.notification.findMany({
        where, orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum, take: limitNum,
      }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId: req.user.sub, isRead: false } }),
    ]);

    res.json({ success: true, data: notifs, unreadCount, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) { next(err); }
}

// ── PUT /hr/self/notifications/:id/read ─────────────────────────────────────

async function markNotificationRead(req, res, next) {
  try {
    const notif = await prisma.notification.findUnique({ where: { id: req.params.id } });
    if (!notif) return res.status(404).json({ success: false, message: "Notification not found" });
    if (notif.userId !== req.user.sub) return res.status(403).json({ success: false, message: "Access denied" });

    await prisma.notification.update({ where: { id: notif.id }, data: { isRead: true, readAt: new Date() } });
    res.json({ success: true });
  } catch (err) { next(err); }
}

// ── PUT /hr/self/notifications/mark-all-read ──────────────────────────────────

async function markAllNotificationsRead(req, res, next) {
  try {
    await prisma.notification.updateMany({
      where: { userId: req.user.sub, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    res.json({ success: true });
  } catch (err) { next(err); }
}

// ── DELETE /hr/self/notifications ─────────────────────────────────────────────

async function clearNotifications(req, res, next) {
  try {
    await prisma.notification.deleteMany({ where: { userId: req.user.sub, isRead: true } });
    res.json({ success: true });
  } catch (err) { next(err); }
}

module.exports = {
  getMe,
  getMyAttendance, checkIn, checkOut,
  getMyLeaves, getLeaveTypes, getMyLeaveBalances, submitLeave, cancelLeave, adjustLeave,
  getMyShifts,
  getMyDisciplinary,
  getMyDocuments,
  getMyPayroll,
  getMyPayrollPdf,
  getMyPerformance,
  getMyNotifications, markNotificationRead, markAllNotificationsRead, clearNotifications,
};
