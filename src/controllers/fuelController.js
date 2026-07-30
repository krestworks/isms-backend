"use strict";
const prisma = require("../config/prisma");
const { resolveStation, stationScopeWhere, canAccessStation } = require("../middleware/station");
const inventorySync = require("../services/inventorySyncService");
const financeSync = require("../services/financeSyncService");
const { htmlToPdfBuffer } = require("../services/pdfService");
const { getBrandingForStation, wrapPrintHtml } = require("../utils/printDoc");
const { buildSaleReceiptHtml } = require("../utils/saleReceiptHtml");

const FUEL_TYPES    = ["Super", "Diesel", "Kerosene", "V-Power", "Jet A-1", "Heavy Fuel Oil"];
const TANK_STATUSES = ["operational", "low", "critical", "maintenance"];
const PAY_METHODS   = ["Cash", "M-Pesa", "Card", "Invoice", "Cheque"];

// Fuel tanks link to the central inventory 1:1 (tank <-> item, litres <-> qty).
// Pricing is best-effort from FuelProduct (keyed by stationId+fuelType) — a
// tank has no pricing of its own, so this just enriches the mirrored item.
async function syncTankToInventory(tank) {
  const product = await prisma.fuelProduct.findUnique({
    where: { stationId_fuelType: { stationId: tank.stationId, fuelType: tank.fuelType } },
  }).catch(() => null);
  return inventorySync.syncFromSource({
    sourceModule: "fuel", sourceId: tank.id, stationId: tank.stationId,
    name: tank.name, category: "fuel", unit: "litres",
    currentQty: tank.currentLevel, reorderLevel: product?.reorderLevel ?? Math.round(tank.capacity * 0.15),
    costPrice: product?.buyingPrice ?? 0, sellingPrice: product?.sellingPrice ?? 0, status: tank.status,
  });
}

function toISODay(dateStr) {
  // "2026-05-23" → "2026-05-23T00:00:00.000Z"
  return new Date(`${dateStr}T00:00:00.000Z`);
}

function receiptNo() {
  return `F-${Date.now().toString(36).toUpperCase()}`;
}

// ── TANKS ─────────────────────────────────────────────────────────────────────

async function listTanks(req, res, next) {
  try {
    const where = await stationScopeWhere(req);
    const tanks = await prisma.fuelTank.findMany({ where, orderBy: { name: "asc" } });
    res.json({ success: true, data: tanks });
  } catch (err) { next(err); }
}

async function createTank(req, res, next) {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(422).json({ success: false, message: "Station context required" });

    const { name, fuelType, capacity, currentLevel = 0, status = "operational" } = req.body;
    if (!name?.trim()) return res.status(422).json({ success: false, message: "Tank name is required" });
    if (!FUEL_TYPES.includes(fuelType)) return res.status(422).json({ success: false, message: `fuelType must be one of: ${FUEL_TYPES.join(", ")}` });
    if (!capacity || capacity <= 0) return res.status(422).json({ success: false, message: "Capacity must be > 0" });

    const exists = await prisma.fuelTank.findUnique({ where: { name_stationId: { name: name.trim(), stationId } } });
    if (exists) return res.status(409).json({ success: false, message: "A tank with this name already exists at this station" });

    const tank = await prisma.fuelTank.create({
      data: { stationId, name: name.trim(), fuelType, capacity: +capacity, currentLevel: +currentLevel, status },
    });
    await syncTankToInventory(tank);
    res.status(201).json({ success: true, message: "Tank created", data: tank });
  } catch (err) { next(err); }
}

async function updateTank(req, res, next) {
  try {
    const { name, fuelType, capacity, currentLevel, lastDipReading, status } = req.body;
    const tank = await prisma.fuelTank.findUnique({ where: { id: req.params.id } });
    if (!tank) return res.status(404).json({ success: false, message: "Tank not found" });
    if (!await canAccessStation(req, tank.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    if (fuelType && !FUEL_TYPES.includes(fuelType))
      return res.status(422).json({ success: false, message: `fuelType must be one of: ${FUEL_TYPES.join(", ")}` });
    if (status && !TANK_STATUSES.includes(status))
      return res.status(422).json({ success: false, message: `status must be one of: ${TANK_STATUSES.join(", ")}` });

    if (name && name.trim() !== tank.name) {
      const conflict = await prisma.fuelTank.findUnique({
        where: { name_stationId: { name: name.trim(), stationId: tank.stationId } },
      });
      if (conflict) return res.status(409).json({ success: false, message: "Tank name already taken at this station" });
    }

    const updated = await prisma.fuelTank.update({
      where: { id: req.params.id },
      data: {
        name:           name           ? name.trim()         : undefined,
        fuelType:       fuelType       || undefined,
        capacity:       capacity       != null ? +capacity   : undefined,
        currentLevel:   currentLevel   != null ? +currentLevel : undefined,
        lastDipReading: lastDipReading != null ? +lastDipReading : undefined,
        status:         status         || undefined,
      },
    });
    await syncTankToInventory(updated);
    res.json({ success: true, message: "Tank updated", data: updated });
  } catch (err) { next(err); }
}

// Core delete — extracted so it can run as the `execute` step of an approved
// ApprovalRequest (see approvalRegistrations.js).
async function deleteTankCore(id) {
  const tank = await prisma.fuelTank.findUnique({ where: { id } });
  if (!tank) throw Object.assign(new Error("Tank not found"), { status: 404 });

  const hasSales = await prisma.fuelSale.count({ where: { tankId: id } });
  if (hasSales > 0) throw Object.assign(new Error("Cannot delete a tank with recorded sales"), { status: 409 });

  await prisma.fuelTank.delete({ where: { id } });
  await inventorySync.deleteSource("fuel", id);
  return { id };
}

async function recordDip(req, res, next) {
  try {
    const { reading } = req.body;
    if (reading == null || reading < 0) return res.status(422).json({ success: false, message: "Invalid dip reading" });

    const tank = await prisma.fuelTank.findUnique({ where: { id: req.params.id } });
    if (!tank) return res.status(404).json({ success: false, message: "Tank not found" });
    if (!await canAccessStation(req, tank.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const newStatus = reading / tank.capacity < 0.1 ? "critical"
      : reading / tank.capacity < 0.2 ? "low"
      : "operational";

    const updated = await prisma.fuelTank.update({
      where: { id: req.params.id },
      data: { lastDipReading: +reading, currentLevel: +reading, status: newStatus },
    });
    await syncTankToInventory(updated);
    res.json({ success: true, message: "Dip reading recorded", data: updated });
  } catch (err) { next(err); }
}

// ── SALES ─────────────────────────────────────────────────────────────────────

async function listSales(req, res, next) {
  try {
    const { from, to, fuelType, paymentMethod } = req.query;
    const where = await stationScopeWhere(req);
    if (fuelType) where.fuelType = fuelType;
    if (paymentMethod) where.paymentMethod = paymentMethod;
    if (from || to) {
      where.date = {};
      if (from) where.date.gte = toISODay(from);
      if (to)   where.date.lte = new Date(`${to}T23:59:59.999Z`);
    }

    const sales = await prisma.fuelSale.findMany({
      where,
      include: { tank: { select: { id: true, name: true } } },
      orderBy: { date: "desc" },
    });
    res.json({ success: true, data: sales });
  } catch (err) { next(err); }
}

async function createSale(req, res, next) {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(422).json({ success: false, message: "Station context required" });

    const {
      tankId, pumpNumber, fuelType, litres, pricePerLitre,
      discount = 0, attendant, paymentMethod = "Cash", paymentStatus = "paid",
      customer, date,
    } = req.body;

    if (!fuelType || !litres || !pricePerLitre || !pumpNumber || !date)
      return res.status(422).json({ success: false, message: "fuelType, litres, pricePerLitre, pumpNumber, date are required" });

    // Stock validation: ensure the tank has enough fuel before recording the sale
    if (tankId) {
      const tank = await prisma.fuelTank.findUnique({ where: { id: tankId } });
      if (!tank) return res.status(404).json({ success: false, message: "Tank not found" });
      if (tank.status === "maintenance") {
        return res.status(422).json({ success: false, message: `Tank "${tank.name}" is under maintenance` });
      }
      if (tank.currentLevel < +litres) {
        return res.status(422).json({
          success: false,
          message: `Insufficient fuel: "${tank.name}" has ${tank.currentLevel.toFixed(2)}L available, sale requires ${(+litres).toFixed(2)}L`,
        });
      }
    }

    const amount    = +litres * +pricePerLitre;
    const netAmount = amount - +discount;

    const sale = await prisma.fuelSale.create({
      data: {
        stationId,
        tankId: tankId || null,
        pumpNumber: +pumpNumber,
        fuelType,
        litres: +litres,
        pricePerLitre: +pricePerLitre,
        amount,
        discount: +discount,
        netAmount,
        attendant: attendant?.trim() || null,
        paymentMethod,
        paymentStatus,
        customer: customer?.trim() || null,
        receiptNo: receiptNo(),
        date: toISODay(date),
      },
      include: { tank: { select: { id: true, name: true } } },
    });

    // Deduct from tank level
    if (tankId) {
      const updatedTank = await prisma.fuelTank.update({
        where: { id: tankId },
        data: { currentLevel: { decrement: +litres } },
      });
      await syncTankToInventory(updatedTank);
    }

    if (paymentStatus === "paid") {
      await financeSync.postRevenue({
        stationId, module: "Fuel", category: "Fuel Sales",
        description: `${fuelType} sale — ${sale.receiptNo}`, amount: netAmount,
        paymentMethod, reference: sale.receiptNo,
      });
    }

    res.status(201).json({ success: true, message: "Sale recorded", data: sale });
  } catch (err) { next(err); }
}

async function updateSale(req, res, next) {
  try {
    const sale = await prisma.fuelSale.findUnique({ where: { id: req.params.id } });
    if (!sale) return res.status(404).json({ success: false, message: "Sale not found" });
    if (!await canAccessStation(req, sale.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const { litres, pricePerLitre, discount, attendant, paymentMethod, paymentStatus, customer } = req.body;
    const newLitres = litres != null ? +litres : sale.litres;
    const newPpl    = pricePerLitre != null ? +pricePerLitre : sale.pricePerLitre;
    const newDisc   = discount != null ? +discount : sale.discount;
    const amount    = newLitres * newPpl;
    const netAmount = amount - newDisc;

    const updated = await prisma.fuelSale.update({
      where: { id: req.params.id },
      data: {
        litres: newLitres, pricePerLitre: newPpl, amount, discount: newDisc, netAmount,
        attendant: attendant !== undefined ? attendant?.trim() || null : undefined,
        paymentMethod: paymentMethod || undefined,
        paymentStatus: paymentStatus || undefined,
        customer: customer !== undefined ? customer?.trim() || null : undefined,
      },
      include: { tank: { select: { id: true, name: true } } },
    });
    res.json({ success: true, message: "Sale updated", data: updated });
  } catch (err) { next(err); }
}

// Core void logic — extracted so it can run either directly (legacy callers,
// none remain) or as the `execute` step of an approved ApprovalRequest
// (see approvalRegistrations.js). Soft-voids the sale (kept for the audit
// trail, matching LPG/Water/Business) and restores tank stock — it no
// longer hard-deletes the sale row.
async function voidSaleCore(saleId) {
  const sale = await prisma.fuelSale.findUnique({ where: { id: saleId } });
  if (!sale) throw Object.assign(new Error("Sale not found"), { status: 404 });
  if (sale.paymentStatus === "voided") throw Object.assign(new Error("Sale is already voided"), { status: 409 });

  const ops = [prisma.fuelSale.update({ where: { id: saleId }, data: { paymentStatus: "voided" } })];
  if (sale.tankId) {
    ops.push(prisma.fuelTank.update({ where: { id: sale.tankId }, data: { currentLevel: { increment: sale.litres } } }));
  }
  const [updated, updatedTank] = await prisma.$transaction(ops);
  if (updatedTank) await syncTankToInventory(updatedTank);
  await financeSync.reverseRevenue({ module: "Fuel", reference: sale.receiptNo });
  return updated;
}

async function downloadSaleReceiptPdf(req, res, next) {
  try {
    const sale = await prisma.fuelSale.findUnique({ where: { id: req.params.id } });
    if (!sale) return res.status(404).json({ success: false, message: "Sale not found" });
    if (!await canAccessStation(req, sale.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const branding = await getBrandingForStation(sale.stationId);
    const bodyHtml = buildSaleReceiptHtml({
      receiptNo: sale.receiptNo,
      date: sale.date,
      details: [
        { label: "Fuel Type", value: sale.fuelType },
        { label: "Pump Number", value: sale.pumpNumber },
        { label: "Litres", value: `${sale.litres.toLocaleString()} L` },
        { label: "Price/Litre", value: `KES ${sale.pricePerLitre.toLocaleString()}` },
        { label: "Attendant", value: sale.attendant },
        { label: "Customer", value: sale.customer },
      ],
      amountRows: [
        { label: "Amount", value: sale.amount },
        ...(sale.discount > 0 ? [{ label: "Discount", value: sale.discount, negative: true }] : []),
        { label: "TOTAL", value: sale.netAmount, emphasis: true },
      ],
      paymentMethod: sale.paymentMethod,
      paymentStatus: sale.paymentStatus,
    });
    const html = wrapPrintHtml({
      docTitle: "SALE RECEIPT", docRef: sale.receiptNo,
      docDate: new Date(sale.date).toLocaleDateString("en-GB"),
      branding, bodyHtml,
    });
    const pdf = await htmlToPdfBuffer(html);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="receipt-${sale.receiptNo}.pdf"`);
    res.send(pdf);
  } catch (err) { next(err); }
}

// ── DELIVERIES ────────────────────────────────────────────────────────────────

async function listDeliveries(req, res, next) {
  try {
    const { from, to } = req.query;
    const where = await stationScopeWhere(req);
    if (from || to) {
      where.date = {};
      if (from) where.date.gte = toISODay(from);
      if (to)   where.date.lte = new Date(`${to}T23:59:59.999Z`);
    }
    const deliveries = await prisma.fuelDelivery.findMany({
      where,
      include: { tank: { select: { id: true, name: true, fuelType: true } } },
      orderBy: { date: "desc" },
    });
    res.json({ success: true, data: deliveries });
  } catch (err) { next(err); }
}

async function createDelivery(req, res, next) {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(422).json({ success: false, message: "Station context required" });

    const { tankId, litres, supplier, deliveryNote, date } = req.body;
    if (!tankId || !litres || !date)
      return res.status(422).json({ success: false, message: "tankId, litres, date are required" });

    const tank = await prisma.fuelTank.findUnique({ where: { id: tankId } });
    if (!tank || tank.stationId !== stationId)
      return res.status(404).json({ success: false, message: "Tank not found" });

    const delivery = await prisma.fuelDelivery.create({
      data: {
        stationId, tankId, litres: +litres,
        supplier: supplier?.trim() || null,
        deliveryNote: deliveryNote?.trim() || null,
        date: toISODay(date),
        recordedBy: req.user.sub,
      },
      include: { tank: { select: { id: true, name: true, fuelType: true } } },
    });

    // Top up tank
    await prisma.fuelTank.update({
      where: { id: tankId },
      data: {
        currentLevel: { increment: +litres },
        lastDeliveryDate: toISODay(date),
        lastDeliveryAmount: +litres,
        status: "operational",
      },
    });

    res.status(201).json({ success: true, message: "Delivery recorded", data: delivery });
  } catch (err) { next(err); }
}

// ── RECONCILIATIONS ───────────────────────────────────────────────────────────

async function listReconciliations(req, res, next) {
  try {
    const { from, to } = req.query;
    const where = await stationScopeWhere(req);
    if (from || to) {
      where.date = {};
      if (from) where.date.gte = toISODay(from);
      if (to)   where.date.lte = new Date(`${to}T23:59:59.999Z`);
    }
    const records = await prisma.fuelReconciliation.findMany({
      where,
      include: { tank: { select: { id: true, name: true } } },
      orderBy: { date: "desc" },
    });
    res.json({ success: true, data: records });
  } catch (err) { next(err); }
}

async function createReconciliation(req, res, next) {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(422).json({ success: false, message: "Station context required" });

    const { fuelType, tankId, date, openingStock, deliveries: deliveryLitres = 0,
            expectedSales, actualSales, closingStockActual, notes } = req.body;

    if (!fuelType || !date || openingStock == null || expectedSales == null || actualSales == null || closingStockActual == null)
      return res.status(422).json({ success: false, message: "fuelType, date, openingStock, expectedSales, actualSales, closingStockActual are required" });

    const closingStockExpected = +openingStock + +deliveryLitres - +expectedSales;
    const variance             = +closingStockActual - closingStockExpected;
    const variancePct          = closingStockExpected !== 0 ? (variance / closingStockExpected) * 100 : 0;
    const status               = Math.abs(variancePct) < 0.1 ? "matched" : variance < 0 ? "under" : "over";

    const rec = await prisma.fuelReconciliation.create({
      data: {
        stationId, fuelType, tankId: tankId || null,
        date: toISODay(date),
        openingStock: +openingStock, deliveries: +deliveryLitres,
        expectedSales: +expectedSales, actualSales: +actualSales,
        closingStockExpected, closingStockActual: +closingStockActual,
        variance, variancePct, status,
        notes: notes?.trim() || null,
      },
      include: { tank: { select: { id: true, name: true } } },
    });
    res.status(201).json({ success: true, message: "Reconciliation saved", data: rec });
  } catch (err) { next(err); }
}

async function approveReconciliation(req, res, next) {
  try {
    const rec = await prisma.fuelReconciliation.findUnique({ where: { id: req.params.id } });
    if (!rec) return res.status(404).json({ success: false, message: "Reconciliation not found" });
    if (!await canAccessStation(req, rec.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const updated = await prisma.fuelReconciliation.update({
      where: { id: req.params.id },
      data: { approvedBy: req.user.sub, approvedAt: new Date() },
    });
    res.json({ success: true, message: "Reconciliation approved", data: updated });
  } catch (err) { next(err); }
}

// ── PRODUCTS (pricing / inventory config) ─────────────────────────────────────

async function listProducts(req, res, next) {
  try {
    const where = await stationScopeWhere(req);
    const products = await prisma.fuelProduct.findMany({ where, orderBy: { fuelType: "asc" } });
    res.json({ success: true, data: products });
  } catch (err) { next(err); }
}

async function upsertProduct(req, res, next) {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(422).json({ success: false, message: "Station context required" });

    const { fuelType, buyingPrice, markedPrice, sellingPrice, reorderLevel, supplier, supplierContact, isActive } = req.body;
    if (!fuelType || !FUEL_TYPES.includes(fuelType))
      return res.status(422).json({ success: false, message: `fuelType must be one of: ${FUEL_TYPES.join(", ")}` });

    const product = await prisma.fuelProduct.upsert({
      where: { stationId_fuelType: { stationId, fuelType } },
      update: {
        buyingPrice:     buyingPrice     != null ? +buyingPrice     : undefined,
        markedPrice:     markedPrice     != null ? +markedPrice     : undefined,
        sellingPrice:    sellingPrice    != null ? +sellingPrice    : undefined,
        reorderLevel:    reorderLevel    != null ? +reorderLevel    : undefined,
        supplier:        supplier        !== undefined ? supplier?.trim()        || null : undefined,
        supplierContact: supplierContact !== undefined ? supplierContact?.trim() || null : undefined,
        isActive:        isActive        !== undefined ? Boolean(isActive)              : undefined,
      },
      create: {
        stationId, fuelType,
        buyingPrice:     +(buyingPrice  ?? 0),
        markedPrice:     +(markedPrice  ?? 0),
        sellingPrice:    +(sellingPrice ?? 0),
        reorderLevel:    +(reorderLevel ?? 5000),
        supplier:        supplier?.trim()        || null,
        supplierContact: supplierContact?.trim() || null,
        isActive:        isActive !== undefined ? Boolean(isActive) : true,
      },
    });
    res.json({ success: true, message: "Product saved", data: product });
  } catch (err) { next(err); }
}

async function deleteProductCore(id) {
  const product = await prisma.fuelProduct.findUnique({ where: { id } });
  if (!product) throw Object.assign(new Error("Product not found"), { status: 404 });
  await prisma.fuelProduct.delete({ where: { id } });
  return { id };
}

// ── PUMPS ─────────────────────────────────────────────────────────────────────

async function listPumps(req, res, next) {
  try {
    const where = await stationScopeWhere(req);
    const [pumps, tanks] = await Promise.all([
      prisma.fuelPump.findMany({ where, orderBy: { pumpNumber: "asc" } }),
      prisma.fuelTank.findMany({ where }),
    ]);
    const tankMap = Object.fromEntries(tanks.map(t => [t.id, t]));
    const data = pumps.map(p => ({ ...p, tank: p.tankId ? (tankMap[p.tankId] ?? null) : null }));
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function createPump(req, res, next) {
  try {
    const stationId = await resolveStation(req);
    const { pumpNumber, name, tankId, nozzles, status } = req.body;
    if (!pumpNumber || !name) return res.status(400).json({ success: false, message: "Pump number and name are required" });
    const pump = await prisma.fuelPump.create({
      data: { stationId, pumpNumber: +pumpNumber, name, tankId: tankId || null, nozzles: +(nozzles ?? 1), status: status || "active" },
    });
    res.status(201).json({ success: true, message: "Pump created", data: pump });
  } catch (err) { next(err); }
}

async function updatePump(req, res, next) {
  try {
    const pump = await prisma.fuelPump.findUnique({ where: { id: req.params.id } });
    if (!pump) return res.status(404).json({ success: false, message: "Pump not found" });
    if (!await canAccessStation(req, pump.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { pumpNumber, name, tankId, nozzles, status } = req.body;
    const updated = await prisma.fuelPump.update({
      where: { id: req.params.id },
      data: {
        ...(pumpNumber !== undefined && { pumpNumber: +pumpNumber }),
        ...(name !== undefined && { name }),
        ...(tankId !== undefined && { tankId: tankId || null }),
        ...(nozzles !== undefined && { nozzles: +nozzles }),
        ...(status !== undefined && { status }),
      },
    });
    res.json({ success: true, message: "Pump updated", data: updated });
  } catch (err) { next(err); }
}

async function deletePumpCore(id) {
  const pump = await prisma.fuelPump.findUnique({ where: { id } });
  if (!pump) throw Object.assign(new Error("Pump not found"), { status: 404 });
  await prisma.fuelPump.delete({ where: { id } });
  return { id };
}

// ── MONTHLY REVENUE SUMMARY (dashboard chart) ─────────────────────────────────

async function getMonthlySummary(req, res, next) {
  try {
    const scopeWhere = await stationScopeWhere(req);
    const months = Math.min(parseInt(req.query.months ?? "6"), 12);

    const results = [];
    const now = new Date();

    for (let i = months - 1; i >= 0; i--) {
      const year  = now.getMonth() - i < 0
        ? now.getFullYear() - 1
        : now.getFullYear();
      const month = ((now.getMonth() - i) % 12 + 12) % 12;

      const from = new Date(Date.UTC(year, month, 1));
      const to   = new Date(Date.UTC(year, month + 1, 0, 23, 59, 59, 999));

      const agg = await prisma.fuelSale.aggregate({
        where: { ...scopeWhere, date: { gte: from, lte: to } },
        _sum: { netAmount: true, litres: true },
        _count: { id: true },
      });

      results.push({
        month: from.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }),
        fuel: Math.round(agg._sum.netAmount ?? 0),
        litres: Math.round(agg._sum.litres ?? 0),
        transactions: agg._count.id,
      });
    }

    res.json({ success: true, data: results });
  } catch (err) { next(err); }
}

// ── SUMMARY (dashboard) ───────────────────────────────────────────────────────

async function getSummary(req, res, next) {
  try {
    const scopeWhere = await stationScopeWhere(req);
    const today     = new Date().toISOString().split("T")[0];
    const from      = toISODay(today);
    const to        = new Date(`${today}T23:59:59.999Z`);

    const saleWhere = { ...scopeWhere, date: { gte: from, lte: to } };

    const [todaySales, tanks, criticalTanks] = await Promise.all([
      prisma.fuelSale.aggregate({
        where: saleWhere,
        _sum: { netAmount: true, litres: true },
        _count: { id: true },
      }),
      prisma.fuelTank.count({ where: scopeWhere }),
      prisma.fuelTank.count({ where: { ...scopeWhere, status: { in: ["low", "critical"] } } }),
    ]);

    res.json({
      success: true,
      data: {
        todayRevenue:   todaySales._sum.netAmount  ?? 0,
        todayLitres:    todaySales._sum.litres      ?? 0,
        todayTransactions: todaySales._count.id,
        totalTanks:     tanks,
        alertTanks:     criticalTanks,
      },
    });
  } catch (err) { next(err); }
}

module.exports = {
  listTanks, createTank, updateTank, deleteTankCore, recordDip,
  listSales, createSale, updateSale, voidSaleCore, downloadSaleReceiptPdf,
  listDeliveries, createDelivery,
  listReconciliations, createReconciliation, approveReconciliation,
  listProducts, upsertProduct, deleteProductCore,
  listPumps, createPump, updatePump, deletePumpCore,
  getSummary, getMonthlySummary,
};
