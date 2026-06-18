"use strict";
const prisma = require("../config/prisma");
const { hasPermission } = require("../services/permissionService");

const ok  = (res, data, status = 200) => res.status(status).json({ success: true,  data });
const err = (res, msg, status = 500) => res.status(status).json({ success: false, error: msg });

async function resolveStation(req) {
  const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
  if (isAdmin) {
    const h = req.headers["x-station-id"];
    return h && h !== "global" ? h : null;
  }
  const user = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { homeLocation: true } });
  return user?.homeLocation ?? null;
}

// ── Report Templates ──────────────────────────────────────────────────────────

async function listTemplates(req, res) {
  try {
    const stationId = await resolveStation(req);
    const data = await prisma.reportTemplate.findMany({ where: { stationId }, orderBy: { createdAt: "desc" } });
    ok(res, data);
  } catch (e) { err(res, e.message); }
}

async function createTemplate(req, res) {
  try {
    const stationId = await resolveStation(req);
    const { name, module = "All", frequency = "daily", sections = "", status = "active" } = req.body;
    if (!name) return err(res, "name is required", 400);
    const r = await prisma.reportTemplate.create({ data: { stationId, name, module, frequency, sections, status } });
    ok(res, r, 201);
  } catch (e) { err(res, e.message); }
}

async function updateTemplate(req, res) {
  try {
    const fields = ["name", "module", "frequency", "sections", "status", "lastUsed"];
    const data = {};
    for (const f of fields) if (req.body[f] !== undefined) data[f] = req.body[f];
    const r = await prisma.reportTemplate.update({ where: { id: req.params.id }, data });
    ok(res, r);
  } catch (e) { err(res, e.message); }
}

async function deleteTemplate(req, res) {
  try {
    await prisma.reportTemplate.delete({ where: { id: req.params.id } });
    ok(res, { id: req.params.id });
  } catch (e) { err(res, e.message); }
}

// ── Generated Reports ─────────────────────────────────────────────────────────

async function listReports(req, res) {
  try {
    const stationId = await resolveStation(req);
    const { type, module, status } = req.query;
    const where = { stationId };
    if (type)   where.type   = type;
    if (module) where.module = module;
    if (status) where.status = status;
    const data = await prisma.generatedReport.findMany({ where, orderBy: { createdAt: "desc" } });
    // Shape createdAt into generatedAt string for frontend compatibility
    const shaped = data.map(r => ({
      ...r,
      generatedAt: r.createdAt.toISOString().slice(0, 16).replace("T", " "),
      generatedBy: r.generatedBy,
      fileSize: r.fileSize || "—",
    }));
    ok(res, shaped);
  } catch (e) { err(res, e.message); }
}

async function createReport(req, res) {
  try {
    const stationId = await resolveStation(req);
    const { title, type = "daily", module = "All", period, format = "PDF", status = "completed" } = req.body;
    if (!title || !period) return err(res, "title and period are required", 400);
    const generatedBy = req.user?.name || "System";
    const r = await prisma.generatedReport.create({
      data: { stationId, title, type, module, period, format, generatedBy, fileSize: "— KB", status },
    });
    ok(res, { ...r, generatedAt: r.createdAt.toISOString().slice(0, 16).replace("T", " ") }, 201);
  } catch (e) { err(res, e.message); }
}

async function updateReport(req, res) {
  try {
    const fields = ["title", "type", "module", "period", "format", "status", "fileSize"];
    const data = {};
    for (const f of fields) if (req.body[f] !== undefined) data[f] = req.body[f];
    const r = await prisma.generatedReport.update({ where: { id: req.params.id }, data });
    ok(res, { ...r, generatedAt: r.createdAt.toISOString().slice(0, 16).replace("T", " ") });
  } catch (e) { err(res, e.message); }
}

async function deleteReport(req, res) {
  try {
    await prisma.generatedReport.delete({ where: { id: req.params.id } });
    ok(res, { id: req.params.id });
  } catch (e) { err(res, e.message); }
}

// ── Scheduled Reports ─────────────────────────────────────────────────────────

async function listScheduled(req, res) {
  try {
    const stationId = await resolveStation(req);
    const { status } = req.query;
    const where = { stationId };
    if (status) where.status = status;
    const data = await prisma.scheduledReport.findMany({ where, orderBy: { createdAt: "desc" } });
    ok(res, data);
  } catch (e) { err(res, e.message); }
}

async function createScheduled(req, res) {
  try {
    const stationId = await resolveStation(req);
    const { name, type, frequency, modules = "All", recipients, status = "active" } = req.body;
    if (!name || !type || !frequency || !recipients) return err(res, "name, type, frequency, recipients are required", 400);
    const r = await prisma.scheduledReport.create({
      data: { stationId, name, type, frequency, modules, recipients, status },
    });
    ok(res, r, 201);
  } catch (e) { err(res, e.message); }
}

async function updateScheduled(req, res) {
  try {
    const fields = ["name", "type", "frequency", "modules", "recipients", "lastRun", "nextRun", "status"];
    const data = {};
    for (const f of fields) if (req.body[f] !== undefined) data[f] = req.body[f];
    const r = await prisma.scheduledReport.update({ where: { id: req.params.id }, data });
    ok(res, r);
  } catch (e) { err(res, e.message); }
}

async function deleteScheduled(req, res) {
  try {
    await prisma.scheduledReport.delete({ where: { id: req.params.id } });
    ok(res, { id: req.params.id });
  } catch (e) { err(res, e.message); }
}

// ── Custom Report Builder ─────────────────────────────────────────────────────

const MODULE_CONFIG = {
  Fuel: {
    model: "fuelSale", stationField: "stationId", dateField: "date", dateIsDateTime: true,
    available: ["date","fuelType","litres","pricePerLitre","amount","discount","netAmount","attendant","paymentMethod","paymentStatus","customer","receiptNo","pumpNumber"],
  },
  LPG: {
    model: "lpgSale", stationField: "stationId", dateField: "date", dateIsDateTime: true,
    available: ["date","receiptNo","customer","cylinderSize","quantity","unitPrice","discount","totalAmount","paymentMethod","paymentStatus","attendant","exchangeType"],
  },
  Water: {
    model: "waterProduction", stationField: "stationId", dateField: "date", dateIsDateTime: true,
    available: ["date","shift","litresProduced","litresWasted","netOutput","operator","status"],
  },
  Automotive: {
    model: "autoServiceRecord", stationField: "stationId", dateField: "date", dateIsDateTime: true,
    available: ["date","serviceNo","vehicleReg","vehicleMake","customerName","customerPhone","serviceType","technician","estimatedCost","actualCost","status"],
  },
  "Car Wash": {
    model: "carwashSale", stationField: "stationId", dateField: "date", dateIsDateTime: true,
    available: ["date","receiptNo","vehicleReg","washPackage","attendant","paymentMethod","amount","status"],
  },
  Business: {
    model: "bizSale", stationField: null, viaBusinessId: true, dateField: "date", dateIsDateTime: false,
    available: ["date","saleRef","subtotal","discount","taxAmount","totalAmount","paymentMethod","amountPaid","cashier","status"],
  },
  Inventory: {
    model: "bizStockMovement", stationField: null, viaBusinessId: true, dateField: "date", dateIsDateTime: false,
    available: ["date","productName","type","qty","before","after","reference","notes"],
  },
  "Finance Revenue": {
    model: "financeRevenue", stationField: "stationId", dateField: "date", dateIsDateTime: false,
    available: ["date","module","category","description","amount","paymentMethod","reference","status"],
  },
  "Finance Expenses": {
    model: "financeExpense", stationField: "stationId", dateField: "date", dateIsDateTime: false,
    available: ["date","module","category","vendor","description","amount","paymentMethod","approvedBy","status"],
  },
  HR: {
    model: "employee", stationField: "stationId", dateField: "startDate", dateIsDateTime: true,
    available: ["employeeNumber","employmentType","contractType","startDate","endDate","nationalId","gender","salaryGrade","basicSalary","status"],
  },
};

async function buildReport(req, res) {
  try {
    const { module, fields = [], dateFrom, dateTo } = req.body;
    const cfg = MODULE_CONFIG[module];
    if (!cfg) return err(res, `Unknown module: ${module}. Valid: ${Object.keys(MODULE_CONFIG).join(", ")}`, 400);

    const stationId = await resolveStation(req);

    // Sanitize requested fields to only those allowed for the module
    const safeFields = Array.isArray(fields) && fields.length > 0
      ? fields.filter(f => cfg.available.includes(f))
      : cfg.available;
    if (safeFields.length === 0) return err(res, "No valid fields selected", 400);

    // Build where clause
    const where = {};

    if (cfg.viaBusinessId) {
      const businesses = await prisma.bizBusiness.findMany({
        where: stationId ? { stationId } : {},
        select: { id: true },
      });
      where.businessId = { in: businesses.map(b => b.id) };
    } else if (cfg.stationField && stationId) {
      where[cfg.stationField] = stationId;
    }

    // Date range filter
    if (dateFrom || dateTo) {
      const dateWhere = {};
      if (cfg.dateIsDateTime) {
        if (dateFrom) dateWhere.gte = new Date(dateFrom + "T00:00:00");
        if (dateTo)   dateWhere.lte = new Date(dateTo   + "T23:59:59");
      } else {
        if (dateFrom) dateWhere.gte = dateFrom;
        if (dateTo)   dateWhere.lte = dateTo;
      }
      if (Object.keys(dateWhere).length) where[cfg.dateField] = dateWhere;
    }

    // Dynamic Prisma select
    const select = {};
    for (const f of safeFields) select[f] = true;

    const rows = await prisma[cfg.model].findMany({
      where,
      select,
      orderBy: { [cfg.dateField]: "desc" },
      take: 1000,
    });

    ok(res, { columns: safeFields, rows });
  } catch (e) { err(res, e.message); }
}

module.exports = {
  listTemplates, createTemplate, updateTemplate, deleteTemplate,
  listReports, createReport, updateReport, deleteReport,
  listScheduled, createScheduled, updateScheduled, deleteScheduled,
  buildReport,
};
