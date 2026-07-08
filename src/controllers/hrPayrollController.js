"use strict";
const prisma = require("../config/prisma");
const { resolveStation, canAccessStation, stationScopeWhere } = require("../middleware/station");
const { KE_BANK_BRANCHES } = require("../data/keBankBranches");
const { sendPayslipEmail }   = require("../services/emailService");
const { getAccountStationIds } = require("../middleware/station");

const EMPLOYEE_SELECT = {
  id: true,
  employeeNumber: true,
  stationId: true,
  kraPin: true,
  name: true, // set only when there's no linked user — see hrEmployeesController's fallback pattern
  user: { select: { id: true, name: true } },
  department: { select: { id: true, name: true } },
  jobTitle: { select: { id: true, title: true } },
};

// ── GET /hr/payroll ───────────────────────────────────────────────────────────

async function listPayrolls(req, res, next) {
  try {
    const { employeeId, month, status, page = "1", limit = "50" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));

    const where = await stationScopeWhere(req);
    if (employeeId) where.employeeId = employeeId;
    if (month)      where.month      = month;
    if (status)     where.status     = status;

    const [payrolls, total] = await prisma.$transaction([
      prisma.payroll.findMany({
        where,
        include: { employee: { select: EMPLOYEE_SELECT } },
        orderBy: [{ month: "desc" }, { createdAt: "desc" }],
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      prisma.payroll.count({ where }),
    ]);

    res.json({ success: true, data: payrolls, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) {
    next(err);
  }
}

// ── POST /hr/payroll ──────────────────────────────────────────────────────────

async function createPayroll(req, res, next) {
  try {
    const stationId = await resolveStation(req);
    const {
      employeeId, month,
      basicSalary = 0, houseAllowance = 0, transportAllowance = 0, overtimePay = 0,
      benefitInKind = 0,
      nhif = 0, nssf = 0, paye = 0, otherDeductions = 0,
      status = "pending", payDate,
    } = req.body;

    if (!employeeId) return res.status(422).json({ success: false, message: "employeeId is required" });
    if (!month)      return res.status(422).json({ success: false, message: "month is required (YYYY-MM)" });

    const emp = await prisma.employee.findUnique({ where: { id: employeeId } });
    if (!emp) return res.status(404).json({ success: false, message: "Employee not found" });
    if (!await canAccessStation(req, emp.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const gross = basicSalary + houseAllowance + transportAllowance + overtimePay;
    const deductions = nhif + nssf + paye + otherDeductions;
    const net = gross - deductions;

    const payroll = await prisma.payroll.create({
      data: {
        stationId: stationId || emp.stationId,
        employeeId,
        month,
        basicSalary:        parseFloat(basicSalary),
        houseAllowance:     parseFloat(houseAllowance),
        transportAllowance: parseFloat(transportAllowance),
        overtimePay:        parseFloat(overtimePay),
        benefitInKind:      parseFloat(benefitInKind),
        grossPay:           gross,
        nhif:               parseFloat(nhif),
        nssf:               parseFloat(nssf),
        paye:               parseFloat(paye),
        otherDeductions:    parseFloat(otherDeductions),
        totalDeductions:    deductions,
        netPay:             net,
        status,
        payDate: payDate || null,
      },
      include: { employee: { select: EMPLOYEE_SELECT } },
    });

    res.status(201).json({ success: true, data: payroll });
  } catch (err) {
    if (err.code === "P2002") return res.status(409).json({ success: false, message: "Payroll for this employee and month already exists" });
    next(err);
  }
}

// ── PUT /hr/payroll/:id ───────────────────────────────────────────────────────

async function updatePayroll(req, res, next) {
  try {
    const { id } = req.params;
    const rec = await prisma.payroll.findUnique({ where: { id } });
    if (!rec) return res.status(404).json({ success: false, message: "Payroll record not found" });
    if (!await canAccessStation(req, rec.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const {
      basicSalary, houseAllowance, transportAllowance, overtimePay,
      benefitInKind,
      nhif, nssf, paye, otherDeductions,
      status, payDate,
    } = req.body;

    const bs  = basicSalary        !== undefined ? parseFloat(basicSalary)        : rec.basicSalary;
    const ha  = houseAllowance     !== undefined ? parseFloat(houseAllowance)     : rec.houseAllowance;
    const ta  = transportAllowance !== undefined ? parseFloat(transportAllowance) : rec.transportAllowance;
    const op  = overtimePay        !== undefined ? parseFloat(overtimePay)        : rec.overtimePay;
    const bik = benefitInKind      !== undefined ? parseFloat(benefitInKind)      : (rec.benefitInKind ?? 0);
    const nh  = nhif               !== undefined ? parseFloat(nhif)               : rec.nhif;
    const ns  = nssf               !== undefined ? parseFloat(nssf)               : rec.nssf;
    const pa  = paye               !== undefined ? parseFloat(paye)               : rec.paye;
    const od  = otherDeductions    !== undefined ? parseFloat(otherDeductions)    : rec.otherDeductions;

    const gross      = bs + ha + ta + op;
    const deductions = nh + ns + pa + od;

    const updated = await prisma.payroll.update({
      where: { id },
      data: {
        basicSalary: bs, houseAllowance: ha, transportAllowance: ta, overtimePay: op,
        benefitInKind: bik,
        grossPay: gross,
        nhif: nh, nssf: ns, paye: pa, otherDeductions: od,
        totalDeductions: deductions,
        netPay: gross - deductions,
        status:  status  !== undefined ? status  : undefined,
        payDate: payDate !== undefined ? payDate : undefined,
      },
      include: { employee: { select: EMPLOYEE_SELECT } },
    });

    res.json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
}

// ── DELETE /hr/payroll/:id ────────────────────────────────────────────────────

// Core delete — extracted so it can run as the `execute` step of an approved
// ApprovalRequest (see approvalRegistrations.js). Station-access is now
// covered by the approval engine's permission checks at request + approval
// time (see hrEmployeesController.deleteEmployeeCore's comment).
async function deletePayrollCore(id) {
  const rec = await prisma.payroll.findUnique({ where: { id } });
  if (!rec) throw Object.assign(new Error("Payroll record not found"), { status: 404 });
  await prisma.payroll.delete({ where: { id } });
  return { id };
}

// ── GET /hr/payroll/settings ──────────────────────────────────────────────────

async function getPayrollSettings(req, res, next) {
  try {
    const rawStation = await resolveStation(req);
    const accountId  = req.user?.accountId ?? null;
    const stationKey = rawStation || (accountId ? `_acct_${accountId}` : "_global_");

    let cfg = await prisma.stationConfig.findUnique({
      where: { stationId_section: { stationId: stationKey, section: "payroll" } },
    });
    // Non-global station with no own settings falls back to global defaults
    if (!cfg && stationKey !== "_global_") {
      cfg = await prisma.stationConfig.findUnique({
        where: { stationId_section: { stationId: "_global_", section: "payroll" } },
      });
    }
    const data = cfg ? JSON.parse(cfg.data) : {};
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// ── PUT /hr/payroll/settings ──────────────────────────────────────────────────

async function savePayrollSettings(req, res, next) {
  try {
    const rawStation = await resolveStation(req);
    const accountId  = req.user?.accountId ?? null;
    const stationId  = rawStation || (accountId ? `_acct_${accountId}` : "_global_");
    const cfg = await prisma.stationConfig.upsert({
      where:  { stationId_section: { stationId, section: "payroll" } },
      update: { data: JSON.stringify(req.body) },
      create: { stationId, section: "payroll", data: JSON.stringify(req.body) },
    });
    res.json({ success: true, data: JSON.parse(cfg.data) });
  } catch (err) { next(err); }
}

// ── Kenya statutory calculations (server-side) ────────────────────────────────

function _sha(g)  { return Math.round(g * 0.0275); }
function _nssf(g) {
  const t1 = Math.min(g, 6000) * 0.06;
  const t2 = Math.max(0, Math.min(g, 18000) - 6000) * 0.06;
  return Math.round(t1 + t2);
}
// bik (benefit in kind) adds to taxable income but NOT to cash gross, NSSF or SHA
function _paye(cashGross, nssf, bik = 0) {
  const t = (cashGross + bik) - nssf;
  let p = 0;
  if (t <= 24000)       p = t * 0.10;
  else if (t <= 32333)  p = 2400   + (t - 24000)  * 0.25;
  else if (t <= 500000) p = 4483   + (t - 32333)  * 0.30;
  else if (t <= 800000) p = 144642 + (t - 500000) * 0.325;
  else                   p = 242142 + (t - 800000) * 0.35;
  return Math.max(0, Math.round(p - 2400));
}

// ── POST /hr/payroll/run ──────────────────────────────────────────────────────

async function bulkRunPayroll(req, res, next) {
  try {
    const {
      month, dryRun = true,
      stationIds   = [], departmentIds = [], employeeIds = [],
      includeAttendance = false, includeLeave = false,
    } = req.body;

    if (!month || !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(422).json({ success: false, message: "month is required (YYYY-MM)" });
    }

    const scopeWhere  = await stationScopeWhere(req);
    const accountId   = req.user?.accountId ?? null;

    // Build employee station filter
    let stationFilter = {};
    if (scopeWhere.stationId && typeof scopeWhere.stationId === "string") {
      stationFilter = { stationId: scopeWhere.stationId };
    } else if (scopeWhere.stationId?.in) {
      stationFilter = { stationId: { in: scopeWhere.stationId.in } };
    } else if (accountId) {
      const ids = await getAccountStationIds(accountId);
      if (ids && ids.length > 0) {
        stationFilter = { stationId: { in: ids } };
      } else {
        stationFilter = { stationId: "__none__" };
      }
    }
    // SuperAdmin: no station filter (stationFilter stays {})

    const empWhere = { ...stationFilter, status: "Active" };

    // Layer user-selected scope on top of auth scope
    if (stationIds.length > 0) {
      if (typeof stationFilter.stationId === "string") {
        if (!stationIds.includes(stationFilter.stationId)) {
          return res.json({ success: true, data: [], meta: { total: 0, toCreate: 0, toSkip: 0, noSalary: 0 } });
        }
      } else {
        empWhere.stationId = { in: stationIds };
        delete empWhere.OR;
      }
    }
    if (departmentIds.length > 0) empWhere.departmentId = { in: departmentIds };
    if (employeeIds.length > 0)   empWhere.id            = { in: employeeIds };

    const employees = await prisma.employee.findMany({
      where: empWhere,
      include: {
        user:       { select: { id: true, name: true, email: true } },
        department: { select: { id: true, name: true } },
        jobTitle:   { select: { id: true, title: true } },
      },
      orderBy: [{ stationId: "asc" }, { employeeNumber: "asc" }],
    });

    if (!employees.length) {
      return res.status(422).json({ success: false, message: "No active employees found for selected scope" });
    }

    const empIds = employees.map(e => e.id);

    const existingRecs = await prisma.payroll.findMany({
      where: { month, employeeId: { in: empIds } },
      select: { employeeId: true },
    });
    const existingSet = new Set(existingRecs.map(r => r.employeeId));

    // Attendance: count absent days
    const attendanceMap = {};
    if (includeAttendance) {
      const [y, m] = month.split("-").map(Number);
      const recs = await prisma.attendance.findMany({
        where: { employeeId: { in: empIds }, date: { gte: new Date(y, m - 1, 1), lte: new Date(y, m, 0) } },
        select: { employeeId: true, status: true },
      });
      for (const r of recs) {
        if (!attendanceMap[r.employeeId]) attendanceMap[r.employeeId] = { absent: 0 };
        if (r.status === "Absent") attendanceMap[r.employeeId].absent++;
      }
    }

    // Leave: count unpaid leave days
    const leaveMap = {};
    if (includeLeave) {
      const [y, m] = month.split("-").map(Number);
      try {
        const leaves = await prisma.leaveRequest.findMany({
          where: {
            employeeId: { in: empIds }, status: "Approved",
            startDate: { lte: new Date(y, m, 0) }, endDate: { gte: new Date(y, m - 1, 1) },
          },
          include: { leaveType: { select: { isPaid: true } } },
        });
        for (const l of leaves) {
          if (l.leaveType?.isPaid === false && (l.days ?? 0) > 0) {
            if (!leaveMap[l.employeeId]) leaveMap[l.employeeId] = { unpaidDays: 0 };
            leaveMap[l.employeeId].unpaidDays += l.days;
          }
        }
      } catch { /* isPaid field may not exist in all schema versions */ }
    }

    const WORK_DAYS = 22;
    const results = employees.map(emp => {
      const rawBasic        = parseFloat(emp.basicSalary) || 0;
      const absentDays      = attendanceMap[emp.id]?.absent   ?? 0;
      const unpaidLeaveDays = leaveMap[emp.id]?.unpaidDays    ?? 0;
      const absenceDeduction = rawBasic > 0
        ? Math.round((rawBasic / WORK_DAYS) * (absentDays + unpaidLeaveDays))
        : 0;
      const basic  = Math.max(0, rawBasic - absenceDeduction);
      const sha    = _sha(basic);
      const nssf   = _nssf(basic);
      const paye   = _paye(basic, nssf);
      const totDed = sha + nssf + paye;
      return {
        employeeId: emp.id,
        employeeNumber: emp.employeeNumber ?? "—",
        name:       emp.user?.name ?? emp.name ?? "—",
        department: emp.department?.name ?? "—",
        jobTitle:   emp.jobTitle?.title  ?? "—",
        stationId:  emp.stationId,
        month,
        basicSalary: basic, houseAllowance: 0, transportAllowance: 0, overtimePay: 0,
        benefitInKind: 0,
        grossPay: basic, nhif: sha, nssf, paye, otherDeductions: 0,
        totalDeductions: totDed, netPay: Math.max(0, basic - totDed),
        absenceDeduction, absentDays, unpaidLeaveDays,
        noSalary: rawBasic === 0,
        willSkip:  existingSet.has(emp.id),
      };
    });

    if (dryRun) {
      return res.json({
        success: true, data: results,
        meta: {
          total:    results.length,
          toCreate: results.filter(r => !r.willSkip && !r.noSalary).length,
          toSkip:   results.filter(r => r.willSkip).length,
          noSalary: results.filter(r => r.noSalary && !r.willSkip).length,
        },
      });
    }

    // Batch create — 100 at a time to avoid timeout on large sets
    const toCreate = results.filter(r => !r.willSkip && !r.noSalary);
    const BATCH    = 100;
    let created = 0, failed = 0;
    for (let i = 0; i < toCreate.length; i += BATCH) {
      const settled = await Promise.allSettled(
        toCreate.slice(i, i + BATCH).map(r =>
          prisma.payroll.create({
            data: {
              stationId: r.stationId, employeeId: r.employeeId, month: r.month,
              basicSalary: r.basicSalary, houseAllowance: 0, transportAllowance: 0, overtimePay: 0,
              benefitInKind: 0,
              grossPay: r.grossPay, nhif: r.nhif, nssf: r.nssf, paye: r.paye, otherDeductions: 0,
              totalDeductions: r.totalDeductions, netPay: r.netPay, status: "pending",
            },
          })
        )
      );
      for (const s of settled) s.status === "fulfilled" ? created++ : failed++;
    }

    const skippedExisting = results.filter(r => r.willSkip).length;
    res.json({
      success: true,
      data: { created, skipped: skippedExisting, failed },
      message: `Payroll run complete: ${created} records created, ${skippedExisting} skipped (already exist)${failed ? `, ${failed} errors` : ""}`,
    });
  } catch (err) { next(err); }
}

// ── PUT /hr/payroll/bulk-status ───────────────────────────────────────────────

async function bulkUpdateStatus(req, res, next) {
  try {
    const { month, status, payDate, ids, stationIds = [], departmentIds = [] } = req.body;
    const VALID = ["pending", "processing", "paid"];
    if (!VALID.includes(status)) {
      return res.status(422).json({ success: false, message: "status must be pending, processing, or paid" });
    }
    if (!month && (!ids || !ids.length)) {
      return res.status(422).json({ success: false, message: "month or ids is required" });
    }

    const scopeWhere = await stationScopeWhere(req);
    const where = { ...scopeWhere };

    if (ids && ids.length) {
      where.id = { in: ids };
    } else {
      where.month = month;
      if (stationIds.length > 0) {
        if (typeof where.stationId === "string") {
          if (!stationIds.includes(where.stationId)) {
            return res.json({ success: true, data: { updated: 0 }, message: "0 records updated (out of scope)" });
          }
        } else {
          where.stationId = { in: stationIds };
        }
      }
      if (departmentIds.length > 0) {
        // updateMany can't filter by relation — resolve employee IDs first
        const emps = await prisma.employee.findMany({
          where: { departmentId: { in: departmentIds } },
          select: { id: true },
        });
        where.employeeId = { in: emps.map(e => e.id) };
      }
    }

    const result = await prisma.payroll.updateMany({
      where,
      data: {
        status,
        ...(payDate ? { payDate: new Date(payDate) } : {}),
      },
    });

    res.json({
      success: true,
      data: { updated: result.count },
      message: `${result.count} payroll record(s) updated to "${status}"`,
    });
  } catch (err) { next(err); }
}

// ── GET /hr/banks ─────────────────────────────────────────────────────────────

const KE_BANKS = [
  { code: "01", name: "Kenya Commercial Bank (KCB)" },
  { code: "02", name: "Standard Chartered Bank" },
  { code: "03", name: "Absa Bank Kenya" },
  { code: "07", name: "NCBA Bank" },
  { code: "10", name: "Prime Bank" },
  { code: "11", name: "Co-operative Bank of Kenya" },
  { code: "12", name: "National Bank of Kenya" },
  { code: "14", name: "Oriental Commercial Bank" },
  { code: "16", name: "Citibank N.A." },
  { code: "18", name: "Middle East Bank Kenya" },
  { code: "19", name: "Bank of Africa Kenya" },
  { code: "20", name: "Equity Bank" },
  { code: "23", name: "Consolidated Bank of Kenya" },
  { code: "25", name: "Credit Bank" },
  { code: "26", name: "Transnational Bank" },
  { code: "31", name: "I&M Bank" },
  { code: "35", name: "African Banking Corporation" },
  { code: "37", name: "Ecobank Kenya" },
  { code: "39", name: "Family Bank" },
  { code: "43", name: "Diamond Trust Bank (DTB)" },
  { code: "49", name: "Stanbic Bank Kenya" },
  { code: "51", name: "Gulf African Bank" },
  { code: "53", name: "Victoria Commercial Bank" },
  { code: "55", name: "First Community Bank" },
  { code: "57", name: "UBA Kenya Bank" },
  { code: "61", name: "Sidian Bank" },
  { code: "63", name: "Kingdom Bank" },
  { code: "70", name: "Access Bank Kenya" },
  { code: "72", name: "Salaam Bank" },
  { code: "74", name: "DIB Bank Kenya" },
];

function getBanks(req, res) {
  res.json({ success: true, data: KE_BANKS });
}

// ── GET /hr/banks/:code/branches ──────────────────────────────────────────────

function getBankBranches(req, res) {
  const { code } = req.params;
  const branches = KE_BANK_BRANCHES[code] || [];
  res.json({ success: true, data: branches });
}

// ── POST /hr/payroll/:id/send-payslip ────────────────────────────────────────

async function sendPayslip(req, res, next) {
  try {
    const { id } = req.params;
    const rec = await prisma.payroll.findUnique({
      where: { id },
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
    if (!rec) return res.status(404).json({ success: false, message: "Payroll record not found" });
    if (!await canAccessStation(req, rec.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const emp  = rec.employee;
    const name = emp?.user?.name || emp?.name || "Employee";
    const to   = emp?.user?.email || null;
    if (!to) return res.status(422).json({ success: false, message: "Employee has no email address" });

    const fmt = (n) => Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2 });

    // Fetch payroll settings to get employer KRA PIN
    let employerKraPin = "";
    try {
      const rawStation = rec.stationId || "_global_";
      const cfg = await prisma.stationConfig.findFirst({
        where: { OR: [{ stationId: rawStation, section: "payroll" }, { stationId: "_global_", section: "payroll" }] },
        orderBy: { stationId: "desc" }, // prefer station-specific over global
      });
      if (cfg) {
        const settings = JSON.parse(cfg.data || "{}");
        employerKraPin = settings.employerKraPin || "";
      }
    } catch { /* payroll settings optional */ }

    const payslipHtml = `
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Employee</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(name)}</td><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Emp #</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(emp.employeeNumber || "—")}</td></tr>
  <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Department</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(emp.department?.name || "—")}</td><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Job Title</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(emp.jobTitle?.title || "—")}</td></tr>
  <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Employee KRA PIN</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(emp.kraPin || "—")}</td><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Employer KRA PIN</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(employerKraPin || "—")}</td></tr>
  <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Month</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(rec.month)}</td><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Status</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(rec.status)}</td></tr>
</table>
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><td colspan="2" style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8">EARNINGS</td><td style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8;text-align:right">Amount (KES)</td></tr>
  <tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">Basic Salary</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.basicSalary)}</td></tr>
  ${rec.houseAllowance > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">House Allowance</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.houseAllowance)}</td></tr>` : ""}
  ${rec.transportAllowance > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">Transport Allowance</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.transportAllowance)}</td></tr>` : ""}
  ${rec.overtimePay > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">Overtime Pay</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.overtimePay)}</td></tr>` : ""}
  <tr><td colspan="2" style="background:#f0f4ff;font-weight:700;border:2px solid #aaa;padding:5px 8px">GROSS PAY</td><td style="background:#f0f4ff;font-weight:700;border:2px solid #aaa;padding:5px 8px;text-align:right">KES ${fmt(rec.grossPay)}</td></tr>
</table>
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><td colspan="2" style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8">DEDUCTIONS</td><td style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8;text-align:right">Amount (KES)</td></tr>
  ${rec.nhif > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">SHA (Social Health Authority)</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.nhif)}</td></tr>` : ""}
  ${rec.nssf > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">NSSF</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.nssf)}</td></tr>` : ""}
  ${rec.paye > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">PAYE Tax</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.paye)}</td></tr>` : ""}
  ${rec.otherDeductions > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">Other Deductions</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.otherDeductions)}</td></tr>` : ""}
  <tr><td colspan="2" style="background:#fff0f0;color:#b91c1c;font-weight:700;border:2px solid #aaa;padding:5px 8px">TOTAL DEDUCTIONS</td><td style="background:#fff0f0;color:#b91c1c;font-weight:700;border:2px solid #aaa;padding:5px 8px;text-align:right">KES ${fmt(rec.totalDeductions)}</td></tr>
</table>
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><td colspan="2" style="background:#1e3a5f;color:#fff;font-weight:700;font-size:14px;text-align:center;padding:10px;border:1px solid #1e3a5f">NET PAY: KES ${fmt(rec.netPay)}</td></tr>
</table>`;

    const result = await sendPayslipEmail({ to, name, month: rec.month, payslipHtml });
    if (result.dev) {
      return res.json({ success: true, message: `[DEV] Payslip email logged to console for ${to}`, dev: true });
    }
    if (!result.sent) {
      return res.status(500).json({ success: false, message: result.reason || "Failed to send email" });
    }
    res.json({ success: true, message: `Payslip sent to ${to}` });
  } catch (err) { next(err); }
}

function _esc(str) {
  return String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ── POST /hr/payroll/bulk-create ──────────────────────────────────────────────
// Accepts all computed+adjusted payroll rows from a single payroll run.
// Creates records in one transaction, skipping any that already exist.

async function bulkCreatePayroll(req, res, next) {
  try {
    const stationId = await resolveStation(req);
    const { month, rows, scope } = req.body;

    if (!month || !Array.isArray(rows) || !rows.length) {
      return res.status(422).json({ success: false, message: "month and rows[] are required" });
    }

    // Load existing records for this month to detect skips
    const scopeWhere = await stationScopeWhere(req);
    const existing = await prisma.payroll.findMany({
      where: { ...scopeWhere, month },
      select: { employeeId: true },
    });
    const existingSet = new Set(existing.map(r => r.employeeId));

    const submitter = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { name: true } });

    let created = 0, skipped = 0, failed = 0, totalNetPay = 0;
    const errors = [];
    let batchId = null;

    // Create the batch + all its records in a single transaction — the batch
    // groups these records so the Records view can show "the run this employee
    // was processed in" instead of one flat list of every payroll record ever.
    await prisma.$transaction(async (tx) => {
      const batch = await tx.payrollBatch.create({
        data: {
          stationId: stationId || null,
          month,
          scope: scope || "All Employees",
          status: "processed",
          submittedBy: req.user.sub,
          submittedByName: submitter?.name || "Unknown",
        },
      });
      batchId = batch.id;

      for (const row of rows) {
        if (row.noSalary) { skipped++; continue; }
        if (existingSet.has(row.employeeId)) { skipped++; continue; }

        const {
          employeeId,
          basicSalary    = row.basicSalary    ?? 0,
          houseAllowance = row.houseAllowance  ?? 0,
          transportAllowance = row.transportAllowance ?? 0,
          overtimePay    = row.overtimePay    ?? 0,
          benefitInKind  = row.benefitInKind  ?? 0,
          nhif           = row.nhif           ?? 0,
          nssf           = row.nssf           ?? 0,
          paye           = row.paye           ?? 0,
          otherDeductions = row.otherDeductions ?? 0,
        } = row;

        const gross      = basicSalary + houseAllowance + transportAllowance + overtimePay;
        const deductions = nhif + nssf + paye + otherDeductions;
        const net        = Math.max(0, gross - deductions);

        try {
          const emp = await tx.employee.findUnique({ where: { id: employeeId } });
          if (!emp) { skipped++; continue; }

          await tx.payroll.create({
            data: {
              stationId: stationId || emp.stationId,
              employeeId, month, batchId,
              basicSalary:        parseFloat(basicSalary),
              houseAllowance:     parseFloat(houseAllowance),
              transportAllowance: parseFloat(transportAllowance),
              overtimePay:        parseFloat(overtimePay),
              benefitInKind:      parseFloat(benefitInKind),
              grossPay:           gross,
              nhif:               parseFloat(nhif),
              nssf:               parseFloat(nssf),
              paye:               parseFloat(paye),
              otherDeductions:    parseFloat(otherDeductions),
              totalDeductions:    deductions,
              netPay:             net,
              status: "pending",
            },
          });
          created++;
          totalNetPay += net;
        } catch (e) {
          if (e.code === "P2002") { skipped++; }
          else { failed++; errors.push(`${row.name || employeeId}: ${e.message}`); }
        }
      }

      await tx.payrollBatch.update({ where: { id: batchId }, data: { recordCount: created, totalNetPay } });
    }, { timeout: 30_000 });

    res.status(201).json({
      success: true,
      message: `Payroll run complete: ${created} created, ${skipped} skipped, ${failed} failed`,
      data: { created, skipped, failed, month, batchId, errors: errors.slice(0, 10) },
    });
  } catch (err) { next(err); }
}

// ── GET /hr/payroll/batches ───────────────────────────────────────────────────

async function listPayrollBatches(req, res, next) {
  try {
    const { month, page = "1", limit = "25" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));

    const scopeWhere = await stationScopeWhere(req);
    const where = {};
    if (month) where.month = month;
    // stationScopeWhere returns a Payroll-shaped filter (stationId: ... or {in:[...]}).
    // A batch's stationId is nullable (multi-station "All Locations" runs), so only
    // apply the scope when it actually constrains to specific station(s).
    if (scopeWhere.stationId) where.stationId = scopeWhere.stationId;

    const [batches, total] = await prisma.$transaction([
      prisma.payrollBatch.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      prisma.payrollBatch.count({ where }),
    ]);

    res.json({ success: true, data: batches, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) { next(err); }
}

// ── GET /hr/payroll/batches/:id ───────────────────────────────────────────────

async function getPayrollBatch(req, res, next) {
  try {
    const batch = await prisma.payrollBatch.findUnique({ where: { id: req.params.id } });
    if (!batch) return res.status(404).json({ success: false, message: "Batch not found" });

    const records = await prisma.payroll.findMany({
      where: { batchId: batch.id },
      include: { employee: { select: EMPLOYEE_SELECT } },
      orderBy: { createdAt: "asc" },
    });

    res.json({ success: true, data: { ...batch, records } });
  } catch (err) { next(err); }
}

// ── POST /hr/payroll/bulk-send-payslips ──────────────────────────────────────

async function bulkSendPayslips(req, res, next) {
  try {
    const { month, employeeIds } = req.body;
    if (!month) return res.status(422).json({ success: false, message: "month is required" });

    const scopeWhere = await stationScopeWhere(req);
    const where = { ...scopeWhere, month };
    if (Array.isArray(employeeIds) && employeeIds.length) {
      where.employeeId = { in: employeeIds };
    }

    const records = await prisma.payroll.findMany({
      where,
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

    let sent = 0, failed = 0;
    const errors = [];

    for (const rec of records) {
      const emp  = rec.employee;
      const name = emp?.user?.name || emp?.name || "Employee";
      const to   = emp?.user?.email;
      if (!to) { failed++; errors.push(`${name}: no email`); continue; }

      const fmt = (n) => Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2 });
      const payslipHtml = `
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Employee</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(name)}</td><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Emp #</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(emp.employeeNumber || "—")}</td></tr>
  <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Department</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(emp.department?.name || "—")}</td><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Month</th><td style="border:1px solid #ddd;padding:5px 8px">${_esc(rec.month)}</td></tr>
</table>
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><td colspan="2" style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8">EARNINGS</td><td style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8;text-align:right">Amount (KES)</td></tr>
  <tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">Basic Salary</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.basicSalary)}</td></tr>
  ${rec.houseAllowance > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">House Allowance</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.houseAllowance)}</td></tr>` : ""}
  ${rec.transportAllowance > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">Transport Allowance</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.transportAllowance)}</td></tr>` : ""}
  ${rec.overtimePay > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">Overtime Pay</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.overtimePay)}</td></tr>` : ""}
  <tr><td colspan="2" style="background:#f0f4ff;font-weight:700;border:2px solid #aaa;padding:5px 8px">GROSS PAY</td><td style="background:#f0f4ff;font-weight:700;border:2px solid #aaa;padding:5px 8px;text-align:right">KES ${fmt(rec.grossPay)}</td></tr>
</table>
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><td colspan="2" style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8">DEDUCTIONS</td><td style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8;text-align:right">Amount (KES)</td></tr>
  ${rec.nhif > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">SHA (Social Health Authority)</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.nhif)}</td></tr>` : ""}
  ${rec.nssf > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">NSSF</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.nssf)}</td></tr>` : ""}
  ${rec.paye > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">PAYE Tax</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.paye)}</td></tr>` : ""}
  ${rec.otherDeductions > 0 ? `<tr><td colspan="2" style="border:1px solid #ddd;padding:5px 8px">Other Deductions</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(rec.otherDeductions)}</td></tr>` : ""}
  <tr><td colspan="2" style="background:#fff0f0;color:#b91c1c;font-weight:700;border:2px solid #aaa;padding:5px 8px">TOTAL DEDUCTIONS</td><td style="background:#fff0f0;color:#b91c1c;font-weight:700;border:2px solid #aaa;padding:5px 8px;text-align:right">KES ${fmt(rec.totalDeductions)}</td></tr>
</table>
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><td style="background:#1e3a5f;color:#fff;font-weight:700;font-size:14px;text-align:center;padding:10px;border:1px solid #1e3a5f">NET PAY: KES ${fmt(rec.netPay)}</td></tr>
</table>`;

      try {
        const result = await sendPayslipEmail({ to, name, month: rec.month, payslipHtml });
        if (result.sent || result.dev) sent++;
        else { failed++; errors.push(`${name}: ${result.reason || "send failed"}`); }
      } catch (e) {
        failed++;
        errors.push(`${name}: ${e.message}`);
      }
    }

    res.json({
      success: true,
      message: `Payslips sent: ${sent} sent, ${failed} failed`,
      sent, failed,
      errors: errors.slice(0, 10),
    });
  } catch (err) { next(err); }
}

module.exports = {
  listPayrolls, createPayroll, updatePayroll, deletePayrollCore,
  getPayrollSettings, savePayrollSettings,
  getBanks, getBankBranches,
  bulkRunPayroll, bulkCreatePayroll, bulkUpdateStatus, sendPayslip, bulkSendPayslips,
  listPayrollBatches, getPayrollBatch,
};
