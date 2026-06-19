"use strict";
const prisma = require("../config/prisma");
const { resolveStation, canAccessStation, stationScopeWhere } = require("../middleware/station");
const { KE_BANK_BRANCHES } = require("../data/keBankBranches");

const EMPLOYEE_SELECT = {
  id: true,
  employeeNumber: true,
  stationId: true,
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
      nhif, nssf, paye, otherDeductions,
      status, payDate,
    } = req.body;

    const bs  = basicSalary        !== undefined ? parseFloat(basicSalary)        : rec.basicSalary;
    const ha  = houseAllowance     !== undefined ? parseFloat(houseAllowance)     : rec.houseAllowance;
    const ta  = transportAllowance !== undefined ? parseFloat(transportAllowance) : rec.transportAllowance;
    const op  = overtimePay        !== undefined ? parseFloat(overtimePay)        : rec.overtimePay;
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

async function deletePayroll(req, res, next) {
  try {
    const { id } = req.params;
    const rec = await prisma.payroll.findUnique({ where: { id } });
    if (!rec) return res.status(404).json({ success: false, message: "Payroll record not found" });
    if (!await canAccessStation(req, rec.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    await prisma.payroll.delete({ where: { id } });
    res.json({ success: true, data: { id } });
  } catch (err) {
    next(err);
  }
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

module.exports = { listPayrolls, createPayroll, updatePayroll, deletePayroll, getPayrollSettings, savePayrollSettings, getBanks, getBankBranches };
